// Narrow plugin-sdk surface for the bundled coach plugin.
// Keep this list additive and scoped to symbols used under extensions/coach.

export type { AgentEventPayload, AgentEventStream } from "../infra/agent-events.js";
export { onAgentEvent } from "../infra/agent-events.js";
export { enqueueSystemEvent } from "../infra/system-events.js";
export { requestHeartbeatNow } from "../infra/heartbeat-wake.js";
export type { SessionTranscriptUpdate } from "../sessions/transcript-events.js";
export { onSessionTranscriptUpdate } from "../sessions/transcript-events.js";
export type { InputProvenance, InputProvenanceKind } from "../sessions/input-provenance.js";
export { INPUT_PROVENANCE_KIND_VALUES } from "../sessions/input-provenance.js";
export { emptyPluginConfigSchema } from "../plugins/config-schema.js";
export type {
  OpenClawPluginApi,
  OpenClawPluginService,
  OpenClawPluginServiceContext,
} from "../plugins/types.js";
