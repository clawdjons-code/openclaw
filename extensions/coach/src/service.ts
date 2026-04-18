import type { OpenClawPluginService } from "../api.js";
import { createOpenclawCoachSink } from "./sinks/openclaw.js";
import { createOpenclawCoachSource } from "./sources/openclaw.js";
import { CoachSupervisor } from "./supervisor.js";
import type { CoachConfig } from "./types.js";

export const DEFAULT_COACH_CONFIG: CoachConfig = {
  enabled: false,
  dryRun: false,
  targetSessionKeys: "*",
  excludeSessionKeys: ["coach", "main:control"],
  cooldownMs: 45_000,
  maxPerHour: 20,
  thresholds: {
    loopWarn: 10,
    loopCritical: 20,
    shallowMinTools: 2,
  },
  nudgeTexts: {
    act: "ok do that",
    research: "do more research and think harder",
    escalate: "let me bring your issue to another agent, see what they advise, and get back to you",
  },
};

export function resolveCoachConfig(raw: unknown): CoachConfig {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_COACH_CONFIG };
  }
  const r = raw as Record<string, unknown>;
  const thresholds = {
    ...DEFAULT_COACH_CONFIG.thresholds,
    ...(isObject(r.thresholds) ? (r.thresholds as Partial<CoachConfig["thresholds"]>) : {}),
  };
  const nudgeTexts = {
    ...DEFAULT_COACH_CONFIG.nudgeTexts,
    ...(isObject(r.nudgeTexts) ? (r.nudgeTexts as Partial<CoachConfig["nudgeTexts"]>) : {}),
  };
  const targets = r.targetSessionKeys;
  const resolvedTargets: CoachConfig["targetSessionKeys"] = Array.isArray(targets)
    ? (targets.filter((v) => typeof v === "string") as string[])
    : "*";
  const excluded = Array.isArray(r.excludeSessionKeys)
    ? (r.excludeSessionKeys.filter((v) => typeof v === "string") as string[])
    : DEFAULT_COACH_CONFIG.excludeSessionKeys;

  return {
    enabled: typeof r.enabled === "boolean" ? r.enabled : DEFAULT_COACH_CONFIG.enabled,
    dryRun: typeof r.dryRun === "boolean" ? r.dryRun : DEFAULT_COACH_CONFIG.dryRun,
    targetSessionKeys: resolvedTargets,
    excludeSessionKeys: excluded,
    cooldownMs:
      typeof r.cooldownMs === "number" && r.cooldownMs > 0
        ? r.cooldownMs
        : DEFAULT_COACH_CONFIG.cooldownMs,
    maxPerHour:
      typeof r.maxPerHour === "number" && r.maxPerHour > 0
        ? r.maxPerHour
        : DEFAULT_COACH_CONFIG.maxPerHour,
    thresholds,
    nudgeTexts,
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function createCoachService(opts: {
  pluginConfig?: Record<string, unknown>;
}): OpenClawPluginService {
  let supervisor: CoachSupervisor | null = null;
  return {
    id: "coach",
    async start(ctx) {
      const config = resolveCoachConfig(opts.pluginConfig);
      if (!config.enabled) {
        ctx.logger.info("coach: disabled (set extensions.coach.enabled=true to activate)");
        return;
      }
      const logger = ctx.logger;
      const source = createOpenclawCoachSource();
      const sink = createOpenclawCoachSink(logger);
      supervisor = new CoachSupervisor({
        config,
        sources: [source],
        sinks: [sink],
        logger,
      });
      supervisor.start();
      logger.info(
        `coach: started (dryRun=${config.dryRun}, targets=${
          Array.isArray(config.targetSessionKeys)
            ? config.targetSessionKeys.join(",") || "(none)"
            : "all"
        })`,
      );
    },
    async stop() {
      supervisor?.stop();
      supervisor = null;
    },
  };
}
