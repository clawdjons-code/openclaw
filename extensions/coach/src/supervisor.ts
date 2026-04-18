import { evaluateTriggers } from "./signals.js";
import type {
  CoachConfig,
  CoachLogger,
  CoachSink,
  CoachSource,
  CoachState,
  NormalizedEvent,
  NudgeKind,
  NudgeTarget,
} from "./types.js";

const RECENT_TOOLS_WINDOW = 32;
const ASSISTANT_SNIPPET_MAX_CHARS = 600;
const ONE_HOUR_MS = 60 * 60 * 1000;
const MAX_BACKOFF_MS = 5 * 60 * 1000;

export type FallbackDecider = (input: {
  state: CoachState;
  ambiguity: string;
}) => Promise<NudgeKind | null> | NudgeKind | null;

export type CoachSupervisorOptions = {
  config: CoachConfig;
  sources: CoachSource[];
  sinks: CoachSink[];
  logger: CoachLogger;
  fallback?: FallbackDecider;
  now?: () => number;
};

export class CoachSupervisor {
  private readonly config: CoachConfig;
  private readonly sources: CoachSource[];
  private readonly sinks: CoachSink[];
  private readonly logger: CoachLogger;
  private readonly fallback?: FallbackDecider;
  private readonly now: () => number;
  private readonly stateBySession = new Map<string, CoachState>();
  private readonly ingestQueues = new Map<string, Promise<void>>();
  private readonly disposers: Array<() => void> = [];
  private started = false;

  constructor(opts: CoachSupervisorOptions) {
    this.config = opts.config;
    this.sources = opts.sources;
    this.sinks = opts.sinks;
    this.logger = opts.logger;
    this.fallback = opts.fallback;
    this.now = opts.now ?? (() => Date.now());
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    for (const source of this.sources) {
      const unsubscribe = source.subscribe((evt) => {
        this.enqueueIngest(evt);
      });
      this.disposers.push(unsubscribe);
    }
  }

  // Serializes ingest calls per sessionKey so async fallback deciders and
  // downstream sinks do not race on shared state (for example cooldown).
  private enqueueIngest(evt: NormalizedEvent): void {
    const key = evt.target.sessionKey || "__default__";
    const prev = this.ingestQueues.get(key) ?? Promise.resolve();
    const next = prev
      .catch(() => undefined)
      .then(() => this.ingest(evt))
      .catch((err) => {
        this.logger.error(`coach: ingest failed: ${formatError(err)}`);
      })
      .finally(() => {
        if (this.ingestQueues.get(key) === next) {
          this.ingestQueues.delete(key);
        }
      });
    this.ingestQueues.set(key, next);
  }

  stop(): void {
    while (this.disposers.length > 0) {
      const dispose = this.disposers.pop();
      try {
        dispose?.();
      } catch (err) {
        this.logger.warn(`coach: dispose failed: ${formatError(err)}`);
      }
    }
    this.stateBySession.clear();
    this.started = false;
  }

  async ingest(evt: NormalizedEvent): Promise<void> {
    const sessionKey = evt.target.sessionKey;
    if (!this.isSessionEligible(sessionKey)) {
      return;
    }
    const state = this.getOrCreateState(evt.target);
    state.lastActivityTs = evt.ts;

    switch (evt.type) {
      case "tool_use": {
        pushWithWindow(state.recentTools, { name: evt.name, argsHash: evt.argsHash, ts: evt.ts });
        await this.evaluate(state, /*toolCountInTurn*/ -1);
        return;
      }
      case "assistant_message": {
        state.lastAssistantSnippet = evt.text.slice(0, ASSISTANT_SNIPPET_MAX_CHARS);
        state.lastAssistantToolCount = evt.toolCountInTurn;
        return;
      }
      case "run_end": {
        state.lastAssistantToolCount = evt.toolCountInTurn;
        await this.evaluate(state, evt.toolCountInTurn);
        return;
      }
    }
  }

  private async evaluate(state: CoachState, toolCountInTurn: number): Promise<void> {
    // Skip trigger evaluation entirely while cooled down so we don't spam the
    // fallback LLM decider on every incoming event.
    if (this.now() < state.cooldownUntil) {
      return;
    }

    const resolvedTurnCount = toolCountInTurn >= 0 ? toolCountInTurn : state.lastAssistantToolCount;
    const trigger = evaluateTriggers(state, resolvedTurnCount, this.config.thresholds);

    if (!trigger.kind) {
      if (trigger.ambiguity && this.fallback) {
        const fallbackKind = await this.fallback({ state, ambiguity: trigger.ambiguity });
        if (fallbackKind) {
          await this.maybeNudge(state, fallbackKind, `fallback:${trigger.ambiguity}`);
        }
      }
      return;
    }

    await this.maybeNudge(state, trigger.kind, trigger.reason);
  }

  private async maybeNudge(state: CoachState, kind: NudgeKind, reason: string): Promise<void> {
    const now = this.now();
    if (now < state.cooldownUntil) {
      this.logger.debug?.(
        `coach: skip ${kind} for ${state.sessionKey} (cooldown, ${state.cooldownUntil - now}ms left)`,
      );
      return;
    }
    state.nudgeTimestamps = state.nudgeTimestamps.filter((ts) => now - ts < ONE_HOUR_MS);
    if (state.nudgeTimestamps.length >= this.config.maxPerHour) {
      this.logger.info(
        `coach: hourly cap reached for ${state.sessionKey} (${state.nudgeTimestamps.length}/${this.config.maxPerHour})`,
      );
      return;
    }

    const text = this.config.nudgeTexts[kind];
    if (this.config.dryRun) {
      this.logger.info(
        `coach: [dry-run] ${kind} for ${state.sessionKey} reason=${reason} text="${text}"`,
      );
    } else {
      for (const sink of this.sinks) {
        try {
          await sink.nudge(toTarget(state), text, kind);
        } catch (err) {
          this.logger.warn(`coach: sink ${sink.id} failed: ${formatError(err)}`);
        }
      }
      this.logger.info(
        `coach: nudge ${kind} -> ${state.sessionKey} reason=${reason} text="${text}"`,
      );
    }

    state.nudgeTimestamps.push(now);
    state.lastNudgeAt = now;
    if (state.lastNudgeKind === kind) {
      state.sameKindStreak++;
    } else {
      state.sameKindStreak = 1;
      state.lastNudgeKind = kind;
    }
    const backoff = Math.min(
      this.config.cooldownMs * 2 ** (state.sameKindStreak - 1),
      MAX_BACKOFF_MS,
    );
    state.cooldownUntil = now + backoff;
  }

  private isSessionEligible(sessionKey: string): boolean {
    if (!this.config.enabled) return false;
    if (!sessionKey) return false;
    if (this.config.excludeSessionKeys.includes(sessionKey)) return false;
    if (this.config.targetSessionKeys === "*") return true;
    return this.config.targetSessionKeys.includes(sessionKey);
  }

  private getOrCreateState(target: NudgeTarget): CoachState {
    const existing = this.stateBySession.get(target.sessionKey);
    if (existing) {
      if (!existing.agentId && target.agentId) existing.agentId = target.agentId;
      return existing;
    }
    const fresh: CoachState = {
      sessionKey: target.sessionKey,
      agentId: target.agentId,
      sourceId: target.sourceId,
      recentTools: [],
      lastAssistantSnippet: "",
      lastAssistantToolCount: 0,
      lastActivityTs: this.now(),
      lastNudgeAt: 0,
      cooldownUntil: 0,
      nudgeTimestamps: [],
      sameKindStreak: 0,
    };
    this.stateBySession.set(target.sessionKey, fresh);
    return fresh;
  }

  // Exposed for tests.
  getStateForTest(sessionKey: string): CoachState | undefined {
    return this.stateBySession.get(sessionKey);
  }

  // Resolves once every pending per-session ingest queue has drained.
  async waitForIdle(): Promise<void> {
    while (this.ingestQueues.size > 0) {
      const pending = Array.from(this.ingestQueues.values());
      await Promise.allSettled(pending);
    }
  }
}

function pushWithWindow<T>(buf: T[], item: T, window = RECENT_TOOLS_WINDOW): void {
  buf.push(item);
  if (buf.length > window) {
    buf.splice(0, buf.length - window);
  }
}

function toTarget(state: CoachState): NudgeTarget {
  const base: NudgeTarget = { sourceId: state.sourceId, sessionKey: state.sessionKey };
  if (state.agentId) {
    return { ...base, agentId: state.agentId };
  }
  return base;
}

function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
