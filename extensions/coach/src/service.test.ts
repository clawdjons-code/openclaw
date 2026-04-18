import { describe, expect, test } from "vitest";
import { DEFAULT_COACH_CONFIG, resolveCoachConfig } from "./service.js";

describe("resolveCoachConfig", () => {
  test("returns the defaults for undefined input", () => {
    expect(resolveCoachConfig(undefined)).toEqual(DEFAULT_COACH_CONFIG);
  });

  test("merges enabled and dryRun overrides", () => {
    const cfg = resolveCoachConfig({ enabled: true, dryRun: true });
    expect(cfg.enabled).toBe(true);
    expect(cfg.dryRun).toBe(true);
  });

  test("accepts custom targetSessionKeys array", () => {
    const cfg = resolveCoachConfig({ targetSessionKeys: ["alpha", "beta"] });
    expect(cfg.targetSessionKeys).toEqual(["alpha", "beta"]);
  });

  test("keeps '*' when targetSessionKeys is not an array", () => {
    const cfg = resolveCoachConfig({ targetSessionKeys: "whatever" });
    expect(cfg.targetSessionKeys).toBe("*");
  });

  test("merges threshold overrides without dropping defaults", () => {
    const cfg = resolveCoachConfig({ thresholds: { loopWarn: 3 } });
    expect(cfg.thresholds.loopWarn).toBe(3);
    expect(cfg.thresholds.loopCritical).toBe(DEFAULT_COACH_CONFIG.thresholds.loopCritical);
    expect(cfg.thresholds.shallowMinTools).toBe(DEFAULT_COACH_CONFIG.thresholds.shallowMinTools);
  });

  test("merges nudge-text overrides", () => {
    const cfg = resolveCoachConfig({ nudgeTexts: { act: "please proceed" } });
    expect(cfg.nudgeTexts.act).toBe("please proceed");
    expect(cfg.nudgeTexts.research).toBe(DEFAULT_COACH_CONFIG.nudgeTexts.research);
  });

  test("rejects non-positive cooldown / maxPerHour", () => {
    const cfg = resolveCoachConfig({ cooldownMs: 0, maxPerHour: -5 });
    expect(cfg.cooldownMs).toBe(DEFAULT_COACH_CONFIG.cooldownMs);
    expect(cfg.maxPerHour).toBe(DEFAULT_COACH_CONFIG.maxPerHour);
  });
});
