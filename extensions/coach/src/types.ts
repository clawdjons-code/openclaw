export type SourceId = "openclaw" | "claude-code" | "codex" | "browser-ui";

export type NudgeKind = "act" | "research" | "escalate";

export type NudgeTarget = {
  sourceId: SourceId;
  sessionKey: string;
  agentId?: string;
};

export type NormalizedEvent =
  | {
      type: "tool_use";
      name: string;
      argsHash: string;
      ok?: boolean;
      target: NudgeTarget;
      ts: number;
    }
  | {
      type: "assistant_message";
      text: string;
      toolCountInTurn: number;
      target: NudgeTarget;
      ts: number;
    }
  | {
      type: "run_end";
      stopReason?: string;
      toolCountInTurn: number;
      target: NudgeTarget;
      ts: number;
    };

export type CoachSource = {
  id: SourceId;
  subscribe: (onEvent: (evt: NormalizedEvent) => void) => () => void;
};

export type CoachSink = {
  id: string;
  nudge: (target: NudgeTarget, text: string, kind: NudgeKind) => Promise<void> | void;
};

export type CoachLogger = {
  debug?: (msg: string) => void;
  info: (msg: string) => void;
  warn: (msg: string) => void;
  error: (msg: string) => void;
};

export type CoachThresholds = {
  loopWarn: number;
  loopCritical: number;
  shallowMinTools: number;
};

export type CoachNudgeTexts = {
  act: string;
  research: string;
  escalate: string;
};

export type CoachConfig = {
  enabled: boolean;
  dryRun: boolean;
  targetSessionKeys: string[] | "*";
  excludeSessionKeys: string[];
  cooldownMs: number;
  maxPerHour: number;
  thresholds: CoachThresholds;
  nudgeTexts: CoachNudgeTexts;
};

export type ToolCallRecord = {
  name: string;
  argsHash: string;
  ts: number;
};

export type CoachState = {
  sessionKey: string;
  agentId?: string;
  sourceId: SourceId;
  recentTools: ToolCallRecord[];
  lastAssistantSnippet: string;
  lastAssistantToolCount: number;
  lastActivityTs: number;
  lastNudgeKind?: NudgeKind;
  lastNudgeAt: number;
  cooldownUntil: number;
  nudgeTimestamps: number[];
  sameKindStreak: number;
};

export type NudgeDecision =
  | { fire: false; reason: string }
  | { fire: true; kind: NudgeKind; reason: string };
