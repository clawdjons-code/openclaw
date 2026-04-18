import { enqueueSystemEvent, requestHeartbeatNow } from "../../api.js";
import type { CoachLogger, CoachSink, NudgeKind, NudgeTarget } from "../types.js";

/**
 * v1 sink: delivers nudges via the session-event queue (auto-prefixed to the
 * session's next prompt) and wakes an idle session immediately via heartbeat.
 *
 * Tags each nudge with a contextKey so duplicates collapse sensibly, and
 * prefixes the text so it reads as a coach-authored message in the target
 * transcript's next turn.
 *
 * Follow-up: a ChatSendSink that injects a user-role transcript message with
 * inter_session provenance lives in a future milestone. The CoachSink
 * interface accommodates both without changing the supervisor.
 */
export function createOpenclawCoachSink(logger: CoachLogger): CoachSink {
  return {
    id: "openclaw-system-event",
    async nudge(target: NudgeTarget, text: string, kind: NudgeKind) {
      const prefixed = `[coach] ${text}`;
      const enqueued = enqueueSystemEvent(prefixed, {
        sessionKey: target.sessionKey,
        contextKey: `coach:${kind}`,
      });
      if (!enqueued) {
        logger.debug?.(`coach: duplicate nudge suppressed for ${target.sessionKey} (kind=${kind})`);
        return;
      }
      try {
        await requestHeartbeatNow({
          reason: "coach-nudge",
          ...(target.agentId ? { agentId: target.agentId } : {}),
          sessionKey: target.sessionKey,
        });
      } catch (err) {
        logger.warn(
          `coach: heartbeat wake failed for ${target.sessionKey}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    },
  };
}
