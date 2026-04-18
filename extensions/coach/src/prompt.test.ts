import { describe, expect, test } from "vitest";
import {
  buildFallbackPrompt,
  COACH_FALLBACK_SYSTEM_PROMPT,
  FALLBACK_TOKENS,
  parseFallbackResponse,
} from "./prompt.js";
import type { CoachState } from "./types.js";

function makeState(partial: Partial<CoachState> = {}): CoachState {
  return {
    sessionKey: "test",
    sourceId: "openclaw",
    recentTools: [],
    lastAssistantSnippet: "",
    lastAssistantToolCount: 0,
    lastActivityTs: 0,
    lastNudgeAt: 0,
    cooldownUntil: 0,
    nudgeTimestamps: [],
    sameKindStreak: 0,
    ...partial,
  };
}

describe("COACH_FALLBACK_SYSTEM_PROMPT", () => {
  test("lists all four tokens", () => {
    for (const token of FALLBACK_TOKENS) {
      expect(COACH_FALLBACK_SYSTEM_PROMPT).toContain(token);
    }
  });
});

describe("buildFallbackPrompt", () => {
  test("includes the ambiguity signal and the last-nudge description", () => {
    const state = makeState({
      lastAssistantSnippet: "I'll check the file.",
      recentTools: [{ name: "poll", argsHash: "A", ts: 0 }],
    });
    const prompt = buildFallbackPrompt({
      state,
      ambiguity: "near-loop",
      lastNudgeDescription: "research @ 30s ago",
    });
    expect(prompt).toContain("SIGNAL: near-loop");
    expect(prompt).toContain("LAST_NUDGE: research @ 30s ago");
    expect(prompt).toContain("I'll check the file.");
  });

  test("defaults last-nudge to 'never' when unspecified", () => {
    const prompt = buildFallbackPrompt({ state: makeState(), ambiguity: "test" });
    expect(prompt).toContain("LAST_NUDGE: never");
  });
});

describe("parseFallbackResponse", () => {
  test("maps the four tokens correctly", () => {
    expect(parseFallbackResponse("NUDGE_ACT")).toBe("act");
    expect(parseFallbackResponse("NUDGE_RESEARCH")).toBe("research");
    expect(parseFallbackResponse("NUDGE_ESCALATE")).toBe("escalate");
    expect(parseFallbackResponse("NOOP")).toBeNull();
  });

  test("is case-insensitive and trims whitespace", () => {
    expect(parseFallbackResponse("  nudge_act  ")).toBe("act");
  });

  test("only considers the first line", () => {
    expect(parseFallbackResponse("NUDGE_RESEARCH\nbecause the agent looks confused")).toBe(
      "research",
    );
  });

  test("rejects responses that exceed 12 words", () => {
    const long = ["NUDGE_ACT", ...Array.from({ length: 12 }, (_, i) => `w${i}`)].join(" ");
    expect(parseFallbackResponse(long)).toBeNull();
  });

  test("rejects unknown tokens", () => {
    expect(parseFallbackResponse("MAYBE")).toBeNull();
    expect(parseFallbackResponse("")).toBeNull();
  });
});
