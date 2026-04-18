import { describe, expect, test } from "vitest";
import {
  detectLoopLevel,
  detectProposedNotActed,
  detectShallow,
  evaluateTriggers,
} from "./signals.js";
import type { CoachState, CoachThresholds, ToolCallRecord } from "./types.js";

const DEFAULT_THRESHOLDS: CoachThresholds = {
  loopWarn: 10,
  loopCritical: 20,
  shallowMinTools: 2,
};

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

function repeat(name: string, argsHash: string, count: number): ToolCallRecord[] {
  return Array.from({ length: count }, (_, i) => ({ name, argsHash, ts: i }));
}

describe("detectProposedNotActed", () => {
  test("fires when an intent phrase appears with zero tool calls", () => {
    const state = makeState({ lastAssistantSnippet: "I'll run the tests now." });
    expect(detectProposedNotActed(state, 0)).toBe(true);
  });

  test("fires on 'let me' and 'going to'", () => {
    expect(
      detectProposedNotActed(makeState({ lastAssistantSnippet: "Let me list the files." }), 0),
    ).toBe(true);
    expect(
      detectProposedNotActed(
        makeState({ lastAssistantSnippet: "Next I'm going to fetch docs." }),
        0,
      ),
    ).toBe(true);
  });

  test("does not fire when the assistant actually took a tool action", () => {
    const state = makeState({ lastAssistantSnippet: "I'll run the tests now." });
    expect(detectProposedNotActed(state, 1)).toBe(false);
  });

  test("does not fire on plain narrative without intent cues", () => {
    const state = makeState({ lastAssistantSnippet: "The tests passed." });
    expect(detectProposedNotActed(state, 0)).toBe(false);
  });
});

describe("detectShallow", () => {
  test("fires when tool count is low, uncertainty is present, and no research tool ran", () => {
    const state = makeState({ lastAssistantSnippet: "This might be the problem." });
    expect(detectShallow(state, 0, DEFAULT_THRESHOLDS)).toBe(true);
  });

  test("does not fire if a research-shaped tool was used", () => {
    const state = makeState({
      lastAssistantSnippet: "This might be the problem.",
      recentTools: [{ name: "read_file", argsHash: "x", ts: 0 }],
    });
    expect(detectShallow(state, 0, DEFAULT_THRESHOLDS)).toBe(false);
  });

  test("does not fire when tool count meets the threshold", () => {
    const state = makeState({ lastAssistantSnippet: "This might be the problem." });
    expect(detectShallow(state, 2, DEFAULT_THRESHOLDS)).toBe(false);
  });

  test("does not fire when there is no uncertainty marker", () => {
    const state = makeState({ lastAssistantSnippet: "Done." });
    expect(detectShallow(state, 0, DEFAULT_THRESHOLDS)).toBe(false);
  });
});

describe("detectLoopLevel", () => {
  test("returns 'none' for an empty history", () => {
    expect(detectLoopLevel([], DEFAULT_THRESHOLDS)).toBe("none");
  });

  test("returns 'warning' at the warn threshold", () => {
    const history = repeat("poll", "A", DEFAULT_THRESHOLDS.loopWarn);
    expect(detectLoopLevel(history, DEFAULT_THRESHOLDS)).toBe("warning");
  });

  test("returns 'critical' at the critical threshold", () => {
    const history = repeat("poll", "A", DEFAULT_THRESHOLDS.loopCritical);
    expect(detectLoopLevel(history, DEFAULT_THRESHOLDS)).toBe("critical");
  });

  test("ignores streaks that are interrupted by a different tool call", () => {
    const history: ToolCallRecord[] = [
      ...repeat("poll", "A", DEFAULT_THRESHOLDS.loopWarn - 1),
      { name: "read_file", argsHash: "B", ts: 999 },
    ];
    expect(detectLoopLevel(history, DEFAULT_THRESHOLDS)).toBe("none");
  });

  test("only counts consecutive tail matches, not total occurrences", () => {
    const history: ToolCallRecord[] = [
      ...repeat("poll", "A", DEFAULT_THRESHOLDS.loopWarn),
      { name: "read_file", argsHash: "B", ts: 100 },
      { name: "poll", argsHash: "A", ts: 101 },
    ];
    expect(detectLoopLevel(history, DEFAULT_THRESHOLDS)).toBe("none");
  });
});

describe("evaluateTriggers", () => {
  test("prioritises critical loop over everything else", () => {
    const state = makeState({
      lastAssistantSnippet: "I'll do it.",
      recentTools: repeat("poll", "A", DEFAULT_THRESHOLDS.loopCritical),
    });
    const result = evaluateTriggers(state, 0, DEFAULT_THRESHOLDS);
    expect(result.kind).toBe("escalate");
  });

  test("picks warning loop before proposed-not-acted", () => {
    const state = makeState({
      lastAssistantSnippet: "I'll do it.",
      recentTools: repeat("poll", "A", DEFAULT_THRESHOLDS.loopWarn),
    });
    const result = evaluateTriggers(state, 0, DEFAULT_THRESHOLDS);
    expect(result.kind).toBe("research");
  });

  test("returns 'act' for proposed-not-acted on a clean state", () => {
    const state = makeState({ lastAssistantSnippet: "I'll list the files." });
    const result = evaluateTriggers(state, 0, DEFAULT_THRESHOLDS);
    expect(result.kind).toBe("act");
  });

  test("marks near-loop streaks as ambiguous without firing", () => {
    const nearCount = Math.max(1, Math.floor(DEFAULT_THRESHOLDS.loopWarn * 0.6));
    const state = makeState({
      lastAssistantSnippet: "just checking",
      recentTools: repeat("poll", "A", nearCount),
    });
    const result = evaluateTriggers(state, 1, DEFAULT_THRESHOLDS);
    expect(result.kind).toBeNull();
    if (result.kind === null) {
      expect(result.ambiguity).toBe("near-loop");
    }
  });

  test("returns no-trigger when nothing matches", () => {
    const state = makeState({ lastAssistantSnippet: "All good." });
    const result = evaluateTriggers(state, 3, DEFAULT_THRESHOLDS);
    expect(result.kind).toBeNull();
    if (result.kind === null) {
      expect(result.ambiguity).toBeUndefined();
    }
  });
});
