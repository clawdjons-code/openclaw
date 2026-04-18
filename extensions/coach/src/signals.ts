import type { CoachState, CoachThresholds, NudgeKind, ToolCallRecord } from "./types.js";

const INTENT_RE =
  /\b(I['\u2019]ll|I will|let me|next I['\u2019]ll|I['\u2019]m going to|going to|I plan to|I['\u2019]m about to)\b/i;
const UNCERTAINTY_RE = /\b(might|probably|I think|not sure|maybe|perhaps|likely)\b/i;
const RESEARCH_TOOL_RE = /\b(read|grep|search|glob|find|fetch|web|docs|inspect|list)/i;

export function detectProposedNotActed(state: CoachState, toolCountInTurn: number): boolean {
  if (toolCountInTurn > 0) {
    return false;
  }
  return INTENT_RE.test(state.lastAssistantSnippet);
}

export function detectShallow(
  state: CoachState,
  toolCountInTurn: number,
  thresholds: CoachThresholds,
): boolean {
  if (toolCountInTurn >= thresholds.shallowMinTools) {
    return false;
  }
  if (!UNCERTAINTY_RE.test(state.lastAssistantSnippet)) {
    return false;
  }
  const usedResearch = state.recentTools.some((t) => RESEARCH_TOOL_RE.test(t.name));
  return !usedResearch;
}

/**
 * Detects repeated tool invocations. Counts the length of the consecutive run
 * ending at the most recent entry that shares both name and argsHash.
 * Self-contained on purpose so the extension does not depend on core session
 * state types.
 */
export function detectLoopLevel(
  history: readonly ToolCallRecord[],
  thresholds: CoachThresholds,
): "none" | "warning" | "critical" {
  if (history.length === 0) {
    return "none";
  }
  const last = history[history.length - 1];
  if (!last) {
    return "none";
  }
  let streak = 1;
  for (let i = history.length - 2; i >= 0; i--) {
    const entry = history[i];
    if (!entry) break;
    if (entry.name === last.name && entry.argsHash === last.argsHash) {
      streak++;
    } else {
      break;
    }
  }
  if (streak >= thresholds.loopCritical) return "critical";
  if (streak >= thresholds.loopWarn) return "warning";
  return "none";
}

export type TriggerResult =
  | { kind: NudgeKind; confidence: "high"; reason: string }
  | { kind: null; ambiguity?: "proposed-not-acted-mixed" | "near-loop"; reason: string };

export function evaluateTriggers(
  state: CoachState,
  toolCountInTurn: number,
  thresholds: CoachThresholds,
): TriggerResult {
  const loop = detectLoopLevel(state.recentTools, thresholds);
  if (loop === "critical") {
    return { kind: "escalate", confidence: "high", reason: "loop-critical" };
  }
  if (loop === "warning") {
    return { kind: "research", confidence: "high", reason: "loop-warning" };
  }
  if (detectProposedNotActed(state, toolCountInTurn)) {
    return { kind: "act", confidence: "high", reason: "proposed-not-acted" };
  }
  if (detectShallow(state, toolCountInTurn, thresholds)) {
    return { kind: "research", confidence: "high", reason: "shallow" };
  }

  const lastToolStreak = countTailStreak(state.recentTools);
  const nearLoopLow = Math.max(1, Math.floor(thresholds.loopWarn * 0.6));
  if (lastToolStreak >= nearLoopLow && lastToolStreak < thresholds.loopWarn) {
    return { kind: null, ambiguity: "near-loop", reason: "near-loop" };
  }
  if (INTENT_RE.test(state.lastAssistantSnippet) && toolCountInTurn <= 1) {
    return { kind: null, ambiguity: "proposed-not-acted-mixed", reason: "mixed-intent" };
  }
  return { kind: null, reason: "no-trigger" };
}

function countTailStreak(history: readonly ToolCallRecord[]): number {
  if (history.length === 0) return 0;
  const last = history[history.length - 1];
  if (!last) return 0;
  let streak = 1;
  for (let i = history.length - 2; i >= 0; i--) {
    const entry = history[i];
    if (!entry) break;
    if (entry.name === last.name && entry.argsHash === last.argsHash) {
      streak++;
    } else {
      break;
    }
  }
  return streak;
}

export function summarizeForPrompt(state: CoachState, maxChars = 400): string {
  const snippet = state.lastAssistantSnippet.slice(0, maxChars);
  const tools = state.recentTools
    .slice(-8)
    .map((t) => t.name)
    .join(" \u2192 ");
  return `tools: ${tools || "(none)"}\nassistant: ${snippet}`;
}
