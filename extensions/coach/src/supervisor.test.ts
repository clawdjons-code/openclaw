import { beforeEach, describe, expect, test, vi } from "vitest";
import { CoachSupervisor } from "./supervisor.js";
import type {
  CoachConfig,
  CoachLogger,
  CoachSink,
  CoachSource,
  NormalizedEvent,
  NudgeKind,
  NudgeTarget,
} from "./types.js";

function makeConfig(partial: Partial<CoachConfig> = {}): CoachConfig {
  return {
    enabled: true,
    dryRun: false,
    targetSessionKeys: "*",
    excludeSessionKeys: ["coach"],
    cooldownMs: 1_000,
    maxPerHour: 20,
    thresholds: {
      loopWarn: 5,
      loopCritical: 10,
      shallowMinTools: 2,
    },
    nudgeTexts: {
      act: "ok do that",
      research: "do more research and think harder",
      escalate: "escalate",
    },
    ...partial,
  };
}

function createManualSource(): {
  source: CoachSource;
  emit: (evt: NormalizedEvent) => void;
} {
  let listener: ((evt: NormalizedEvent) => void) | null = null;
  const source: CoachSource = {
    id: "openclaw",
    subscribe(onEvent) {
      listener = onEvent;
      return () => {
        listener = null;
      };
    },
  };
  return {
    source,
    emit(evt) {
      listener?.(evt);
    },
  };
}

function createRecordingSink(): CoachSink & {
  calls: Array<{ target: NudgeTarget; text: string; kind: NudgeKind }>;
} {
  const calls: Array<{ target: NudgeTarget; text: string; kind: NudgeKind }> = [];
  return {
    id: "recording",
    async nudge(target, text, kind) {
      calls.push({ target, text, kind });
    },
    calls,
  };
}

function createSilentLogger(): CoachLogger {
  return {
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
  };
}

const TARGET: NudgeTarget = { sourceId: "openclaw", sessionKey: "smoke" };

describe("CoachSupervisor", () => {
  let clock = 0;
  const now = () => clock;

  beforeEach(() => {
    clock = 10_000;
  });

  test("fires a NUDGE_ACT when an intent phrase is followed by a zero-tool run end", async () => {
    const { source, emit } = createManualSource();
    const sink = createRecordingSink();
    const supervisor = new CoachSupervisor({
      config: makeConfig(),
      sources: [source],
      sinks: [sink],
      logger: createSilentLogger(),
      now,
    });
    supervisor.start();
    emit({
      type: "assistant_message",
      text: "I'll run the tests now.",
      toolCountInTurn: 0,
      target: TARGET,
      ts: clock,
    });
    clock += 10;
    emit({ type: "run_end", toolCountInTurn: 0, target: TARGET, ts: clock });

    await supervisor.waitForIdle();
    expect(sink.calls).toHaveLength(1);
    expect(sink.calls[0]?.kind).toBe("act");
    expect(sink.calls[0]?.text).toBe("ok do that");
  });

  test("ignores proposed-not-acted when the agent already acted", async () => {
    const { source, emit } = createManualSource();
    const sink = createRecordingSink();
    const supervisor = new CoachSupervisor({
      config: makeConfig(),
      sources: [source],
      sinks: [sink],
      logger: createSilentLogger(),
      now,
    });
    supervisor.start();
    emit({
      type: "assistant_message",
      text: "I'll run the tests now.",
      toolCountInTurn: 2,
      target: TARGET,
      ts: clock,
    });
    emit({ type: "run_end", toolCountInTurn: 2, target: TARGET, ts: clock + 5 });
    await supervisor.waitForIdle();
    expect(sink.calls).toHaveLength(0);
  });

  test("fires research at the warn threshold and escalates past the critical threshold", async () => {
    const { source, emit } = createManualSource();
    const sink = createRecordingSink();
    // Tiny cooldown so we can observe both kinds fire in a single test; the
    // cooldown behaviour has its own dedicated test below.
    const supervisor = new CoachSupervisor({
      config: makeConfig({ cooldownMs: 1 }),
      sources: [source],
      sinks: [sink],
      logger: createSilentLogger(),
      now,
    });
    supervisor.start();
    // Emit 15 identical calls; advance the clock between events so each one
    // re-enters the evaluator with a fresh cooldown window.
    for (let i = 0; i < 15; i++) {
      clock += 10;
      emit({
        type: "tool_use",
        name: "poll",
        argsHash: "same",
        target: TARGET,
        ts: clock,
      });
      await supervisor.waitForIdle();
    }
    const kinds = sink.calls.map((c) => c.kind);
    expect(kinds).toContain("research");
    expect(kinds).toContain("escalate");
    // The final nudge must be escalate once the tail streak passed the critical
    // threshold; research would be wrong for a confirmed critical loop.
    expect(kinds.at(-1)).toBe("escalate");
  });

  test("cooldown blocks a repeat nudge within the window", async () => {
    const { source, emit } = createManualSource();
    const sink = createRecordingSink();
    const config = makeConfig({ cooldownMs: 60_000 });
    const supervisor = new CoachSupervisor({
      config,
      sources: [source],
      sinks: [sink],
      logger: createSilentLogger(),
      now,
    });
    supervisor.start();

    emit({
      type: "assistant_message",
      text: "I'll list the files.",
      toolCountInTurn: 0,
      target: TARGET,
      ts: clock,
    });
    emit({ type: "run_end", toolCountInTurn: 0, target: TARGET, ts: clock + 1 });
    await supervisor.waitForIdle();
    expect(sink.calls).toHaveLength(1);

    // Second trigger within cooldown window — should NOT fire.
    clock += 5_000;
    emit({
      type: "assistant_message",
      text: "Let me then read the config.",
      toolCountInTurn: 0,
      target: TARGET,
      ts: clock,
    });
    emit({ type: "run_end", toolCountInTurn: 0, target: TARGET, ts: clock + 1 });
    await supervisor.waitForIdle();
    expect(sink.calls).toHaveLength(1);

    // After cooldown elapses — should fire again.
    clock += 120_000;
    emit({
      type: "assistant_message",
      text: "I'll check the logs next.",
      toolCountInTurn: 0,
      target: TARGET,
      ts: clock,
    });
    emit({ type: "run_end", toolCountInTurn: 0, target: TARGET, ts: clock + 1 });
    await supervisor.waitForIdle();
    expect(sink.calls).toHaveLength(2);
  });

  test("hourly cap blocks further nudges once reached", async () => {
    const { source, emit } = createManualSource();
    const sink = createRecordingSink();
    const supervisor = new CoachSupervisor({
      config: makeConfig({ cooldownMs: 10, maxPerHour: 2 }),
      sources: [source],
      sinks: [sink],
      logger: createSilentLogger(),
      now,
    });
    supervisor.start();
    for (let i = 0; i < 5; i++) {
      clock += 200;
      emit({
        type: "assistant_message",
        text: "I'll do the next thing.",
        toolCountInTurn: 0,
        target: TARGET,
        ts: clock,
      });
      emit({ type: "run_end", toolCountInTurn: 0, target: TARGET, ts: clock + 1 });
      await supervisor.waitForIdle();
    }
    expect(sink.calls.length).toBeLessThanOrEqual(2);
  });

  test("dry-run mode skips sink calls but still advances cooldown", async () => {
    const { source, emit } = createManualSource();
    const sink = createRecordingSink();
    const supervisor = new CoachSupervisor({
      config: makeConfig({ dryRun: true }),
      sources: [source],
      sinks: [sink],
      logger: createSilentLogger(),
      now,
    });
    supervisor.start();
    emit({
      type: "assistant_message",
      text: "I'll run the tests now.",
      toolCountInTurn: 0,
      target: TARGET,
      ts: clock,
    });
    emit({ type: "run_end", toolCountInTurn: 0, target: TARGET, ts: clock + 1 });
    await supervisor.waitForIdle();
    expect(sink.calls).toHaveLength(0);
    const state = supervisor.getStateForTest(TARGET.sessionKey);
    expect(state?.cooldownUntil).toBeGreaterThan(clock);
  });

  test("excluded session keys are ignored even when targetSessionKeys=*", async () => {
    const { source, emit } = createManualSource();
    const sink = createRecordingSink();
    const supervisor = new CoachSupervisor({
      config: makeConfig({ excludeSessionKeys: ["smoke"] }),
      sources: [source],
      sinks: [sink],
      logger: createSilentLogger(),
      now,
    });
    supervisor.start();
    emit({
      type: "assistant_message",
      text: "I'll run the tests now.",
      toolCountInTurn: 0,
      target: TARGET,
      ts: clock,
    });
    emit({ type: "run_end", toolCountInTurn: 0, target: TARGET, ts: clock + 1 });
    await supervisor.waitForIdle();
    expect(sink.calls).toHaveLength(0);
  });

  test("fallback decider is invoked only on ambiguous signals", async () => {
    const { source, emit } = createManualSource();
    const sink = createRecordingSink();
    const fallback = vi.fn().mockResolvedValue("research" as NudgeKind);
    const supervisor = new CoachSupervisor({
      config: makeConfig(),
      sources: [source],
      sinks: [sink],
      logger: createSilentLogger(),
      fallback,
      now,
    });
    supervisor.start();

    // Near-loop: loopWarn=5, near threshold is ceil(5*0.6)=3, so 3 repeats with toolCountInTurn=1.
    for (let i = 0; i < 3; i++) {
      emit({
        type: "tool_use",
        name: "poll",
        argsHash: "same",
        target: TARGET,
        ts: clock + i,
      });
    }
    // Trigger the evaluation with a trailing run_end that carries a turn tool count.
    emit({ type: "run_end", toolCountInTurn: 1, target: TARGET, ts: clock + 10 });
    await supervisor.waitForIdle();
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(sink.calls[0]?.kind).toBe("research");
  });

  test("fallback returning null means no nudge", async () => {
    const { source, emit } = createManualSource();
    const sink = createRecordingSink();
    const fallback = vi.fn().mockResolvedValue(null);
    const supervisor = new CoachSupervisor({
      config: makeConfig(),
      sources: [source],
      sinks: [sink],
      logger: createSilentLogger(),
      fallback,
      now,
    });
    supervisor.start();
    for (let i = 0; i < 3; i++) {
      emit({
        type: "tool_use",
        name: "poll",
        argsHash: "same",
        target: TARGET,
        ts: clock + i,
      });
    }
    emit({ type: "run_end", toolCountInTurn: 1, target: TARGET, ts: clock + 10 });
    await supervisor.waitForIdle();
    expect(fallback).toHaveBeenCalled();
    expect(sink.calls).toHaveLength(0);
  });

  test("stop() unsubscribes sources and clears state", async () => {
    const unsub = vi.fn();
    const source: CoachSource = {
      id: "openclaw",
      subscribe: () => unsub,
    };
    const supervisor = new CoachSupervisor({
      config: makeConfig(),
      sources: [source],
      sinks: [createRecordingSink()],
      logger: createSilentLogger(),
      now,
    });
    supervisor.start();
    supervisor.stop();
    expect(unsub).toHaveBeenCalledTimes(1);
  });
});
