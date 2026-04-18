import { summarizeForPrompt } from "./signals.js";
import type { CoachState, NudgeKind } from "./types.js";

export type FallbackPromptInput = {
  state: CoachState;
  ambiguity: string;
  lastNudgeDescription?: string;
};

export const COACH_FALLBACK_SYSTEM_PROMPT = [
  "You are a coach. Reply with exactly one token:",
  "  NUDGE_ACT | NUDGE_RESEARCH | NUDGE_ESCALATE | NOOP",
  "Default to NOOP. Never explain. Never exceed 12 words.",
].join("\n");

export function buildFallbackPrompt(input: FallbackPromptInput): string {
  const lastNudge = input.lastNudgeDescription ?? "never";
  return [
    `SIGNAL: ${input.ambiguity}`,
    summarizeForPrompt(input.state),
    `STREAK: ${countTailStreakFromState(input.state)}`,
    `LAST_NUDGE: ${lastNudge}`,
  ].join("\n");
}

export const FALLBACK_TOKENS = ["NUDGE_ACT", "NUDGE_RESEARCH", "NUDGE_ESCALATE", "NOOP"] as const;
export type FallbackToken = (typeof FALLBACK_TOKENS)[number];

export function parseFallbackResponse(raw: string): NudgeKind | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().toUpperCase();
  const firstLine = cleaned.split(/\r?\n/, 1)[0]?.trim() ?? "";
  if (!firstLine) return null;
  const wordCount = firstLine.split(/\s+/).filter(Boolean).length;
  if (wordCount > 12) return null;
  const token = firstLine.split(/\s+/, 1)[0];
  switch (token) {
    case "NUDGE_ACT":
      return "act";
    case "NUDGE_RESEARCH":
      return "research";
    case "NUDGE_ESCALATE":
      return "escalate";
    case "NOOP":
    default:
      return null;
  }
}

function countTailStreakFromState(state: CoachState): number {
  const history = state.recentTools;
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
