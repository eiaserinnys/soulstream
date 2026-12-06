import { describe, expect, it } from "vitest";
import { makePersistentSummaryConfig } from "../src/turn-summary/persistent_summary_config.js";
import type { TurnSummaryConfig, TurnSummaryStage } from "../src/turn-summary/turn_summary_config.js";
import { sampleModelCatalogStore } from "./helpers/model_catalog.js";

const catalog = sampleModelCatalogStore().snapshot();
const stage = (id: string): TurnSummaryStage => {
  const preset = catalog.presets.find((item) => item.id === id)!;
  return {
    backend: preset.backend as TurnSummaryStage["backend"], model: preset.model,
    ...(preset.backend === "claude" && preset.supported_efforts === undefined ? { omitReasoningEffort: true as const } : {}),
  };
};
const turnStages = [stage("claude-nova"), stage("gemini-4-lima")];
const sessionStages = [stage("codex-6-oscar"), stage("claude-tango")];
const config = { turnEnabled: false, sessionEnabled: false, provider: "openai-api", turnStages, sessionStages } as unknown as TurnSummaryConfig;

describe("persistent summary config", () => {
  it("preserves enabled settings", () => {
    const enabled = { ...config, turnEnabled: true, sessionEnabled: true };
    expect(makePersistentSummaryConfig(enabled, "claude-sigma", catalog)).toBe(enabled);
  });
  it.each([
    ["claude-sigma", "claude-tango"],
    ["codex-6.2-quebec", "codex-6.1-romeo"],
    ["gemini-4-papa", "gemini-4-november"],
  ])("uses the same provider first for %s", (session, handoff) => {
    const result = makePersistentSummaryConfig(config, session, catalog);
    expect(result).toMatchObject({ turnEnabled: true, sessionEnabled: true, provider: "codex", fallbackOnAnyError: ["turn", "session"] });
    expect(result.turnStages).toEqual([stage(handoff), ...turnStages.filter((s) => s.model !== stage(handoff).model || s.backend !== stage(handoff).backend)]);
    expect(result.sessionStages).toEqual([stage(handoff), ...sessionStages.filter((s) => s.model !== stage(handoff).model || s.backend !== stage(handoff).backend)]);
  });
  it("uses only configured stages when the provider has no default", () => {
    const result = makePersistentSummaryConfig(config, "deepseek-uniform-4.1", catalog);
    expect(result.turnStages).toEqual(turnStages);
    expect(result.sessionStages).toEqual(sessionStages);
    const empty = makePersistentSummaryConfig({ ...config, turnStages: [], sessionStages: [] }, "deepseek-uniform-4.1", catalog);
    expect(empty.turnStages).toEqual([]);
    expect(empty.sessionStages).toEqual([]);
  });
  it("preserves the catalog's reasoning-effort policy for the handoff preset", () => {
    const withHandoff = { ...catalog, task_defaults: { ...catalog.task_defaults,
      persistent_handoff_summary: { ...catalog.task_defaults.persistent_handoff_summary, claude: "claude-nova" } } };
    const result = makePersistentSummaryConfig(config, "claude-sigma", withHandoff);
    expect(result.turnStages[0]).toEqual({ backend: "claude", model: "model-nova", omitReasoningEffort: true });
  });
  it("preserves the enabled session section when only turn summaries are disabled", () => {
    const result = makePersistentSummaryConfig({ ...config, sessionEnabled: true }, "claude-sigma", catalog);
    expect(result.sessionStages).toBe(sessionStages);
    expect(result.fallbackOnAnyError).toEqual(["turn"]);
    expect(result.turnStages).toEqual([stage("claude-tango"), ...turnStages]);
  });
  it("only changes the disabled section", () => {
    const result = makePersistentSummaryConfig({ ...config, turnEnabled: true }, "claude-sigma", catalog);
    expect(result.turnStages).toBe(turnStages);
    expect(result.fallbackOnAnyError).toEqual(["session"]);
    expect(result.sessionStages).toEqual([stage("claude-tango"), stage("codex-6-oscar")]);
  });
});
