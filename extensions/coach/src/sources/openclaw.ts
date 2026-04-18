import { createHash } from "node:crypto";
import {
  onAgentEvent,
  onSessionTranscriptUpdate,
  type AgentEventPayload,
  type SessionTranscriptUpdate,
} from "../../api.js";
import type { CoachSource, NormalizedEvent, NudgeTarget } from "../types.js";

/**
 * Tracks per-run turn boundaries so we can attach a `toolCountInTurn` to
 * assistant/run-end events without re-reading transcripts. A new turn begins
 * on assistant_message and ends on run_end.
 */
type RunTurnState = {
  sessionKey: string;
  toolCountInTurn: number;
};

export function createOpenclawCoachSource(): CoachSource {
  return {
    id: "openclaw",
    subscribe(onEvent) {
      const turnStateByRun = new Map<string, RunTurnState>();

      const handleAgentEvent = (payload: AgentEventPayload) => {
        const sessionKey = payload.sessionKey;
        if (!sessionKey) return;
        const target: NudgeTarget = { sourceId: "openclaw", sessionKey };

        const turnState = getOrCreateTurn(turnStateByRun, payload.runId, sessionKey);

        if (payload.stream === "tool") {
          const name = resolveToolName(payload.data);
          if (!name) return;
          const argsHash = hashArgs(payload.data);
          turnState.toolCountInTurn++;
          onEvent({
            type: "tool_use",
            name,
            argsHash,
            target,
            ts: payload.ts,
          });
          return;
        }

        if (payload.stream === "assistant") {
          const text = resolveAssistantText(payload.data);
          if (typeof text !== "string") return;
          onEvent({
            type: "assistant_message",
            text,
            toolCountInTurn: turnState.toolCountInTurn,
            target,
            ts: payload.ts,
          });
          return;
        }

        if (payload.stream === "lifecycle") {
          const kind = resolveString(payload.data, "kind") ?? resolveString(payload.data, "event");
          if (kind === "run_start" || kind === "turn_start") {
            turnState.toolCountInTurn = 0;
            return;
          }
          if (kind === "run_end" || kind === "turn_end" || kind === "agent_end") {
            const stopReason = resolveString(payload.data, "stopReason");
            const emitted: NormalizedEvent = {
              type: "run_end",
              toolCountInTurn: turnState.toolCountInTurn,
              target,
              ts: payload.ts,
              ...(stopReason ? { stopReason } : {}),
            };
            onEvent(emitted);
            turnStateByRun.delete(payload.runId);
            return;
          }
        }
      };

      const handleTranscriptUpdate = (update: SessionTranscriptUpdate) => {
        const sessionKey = update.sessionKey;
        if (!sessionKey) return;
        const message = update.message as
          | { role?: unknown; content?: unknown; stopReason?: unknown }
          | undefined;
        if (!message || message.role !== "assistant") return;
        const text = resolveAssistantTextFromTranscript(message);
        if (typeof text !== "string" || !text) return;

        // Transcript updates arrive without a runId, so we can only surface
        // them as the latest assistant message for the session.
        const target: NudgeTarget = { sourceId: "openclaw", sessionKey };
        const toolCountInTurn = latestTurnToolCount(turnStateByRun, sessionKey);
        onEvent({
          type: "assistant_message",
          text,
          toolCountInTurn,
          target,
          ts: Date.now(),
        });
      };

      const unsubscribeAgent = onAgentEvent(handleAgentEvent);
      const unsubscribeTranscript = onSessionTranscriptUpdate(handleTranscriptUpdate);
      return () => {
        unsubscribeAgent();
        unsubscribeTranscript();
        turnStateByRun.clear();
      };
    },
  };
}

function getOrCreateTurn(
  map: Map<string, RunTurnState>,
  runId: string,
  sessionKey: string,
): RunTurnState {
  const existing = map.get(runId);
  if (existing) {
    return existing;
  }
  const fresh: RunTurnState = { sessionKey, toolCountInTurn: 0 };
  map.set(runId, fresh);
  return fresh;
}

function resolveString(data: Record<string, unknown>, key: string): string | undefined {
  const value = data[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function resolveToolName(data: Record<string, unknown>): string | undefined {
  return (
    resolveString(data, "name") ??
    resolveString(data, "toolName") ??
    resolveString(data, "tool") ??
    undefined
  );
}

function hashArgs(data: Record<string, unknown>): string {
  const candidate =
    (data.input as unknown) ??
    (data.arguments as unknown) ??
    (data.params as unknown) ??
    (data.args as unknown) ??
    null;
  if (candidate === null || candidate === undefined) {
    return "0";
  }
  try {
    const json = JSON.stringify(candidate);
    return createHash("sha1").update(json).digest("hex").slice(0, 12);
  } catch {
    return "unhashable";
  }
}

function resolveAssistantText(data: Record<string, unknown>): string | undefined {
  const direct = resolveString(data, "text") ?? resolveString(data, "content");
  if (direct) return direct;
  const delta = resolveString(data, "delta");
  if (delta) return delta;
  const messageField = data.message;
  if (messageField && typeof messageField === "object") {
    return resolveAssistantTextFromTranscript(messageField as Record<string, unknown>);
  }
  return undefined;
}

function resolveAssistantTextFromTranscript(message: Record<string, unknown>): string | undefined {
  const content = message.content;
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const entry of content) {
      if (!entry || typeof entry !== "object") continue;
      const typed = entry as { type?: unknown; text?: unknown };
      if ((typed.type === "text" || typed.type === undefined) && typeof typed.text === "string") {
        parts.push(typed.text);
      }
    }
    const joined = parts.join("\n").trim();
    return joined || undefined;
  }
  return undefined;
}

function latestTurnToolCount(map: Map<string, RunTurnState>, sessionKey: string): number {
  let count = 0;
  for (const turn of map.values()) {
    if (turn.sessionKey === sessionKey && turn.toolCountInTurn > count) {
      count = turn.toolCountInTurn;
    }
  }
  return count;
}
