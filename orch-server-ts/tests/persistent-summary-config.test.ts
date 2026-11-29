import { describe, expect, it } from "vitest";
import { makePersistentSummaryConfig } from "../src/turn-summary/persistent_summary_config.js";
import type { TurnSummaryConfig, TurnSummaryStage } from "../src/turn-summary/turn_summary_config.js";
import { repositoryModelCatalog } from "./helpers/model_catalog.js";

const catalog = repositoryModelCatalog().snapshot();
const stage = (id: string): TurnSummaryStage => {
  const preset = catalog.presets.find((item) => item.id === id)!;
  return {
    backend: preset.backend as TurnSummaryStage["backend"], model: preset.model,
    ...(preset.backend === "claude" && preset.supported_efforts === undefined ? { omitReasoningEffort: true as const } : {}),
  };
};
const turnStages = [stage("claude-haiku"), stage("gemini-4-carbon")];
const sessionStages = [stage("codex-6-luna"), stage("claude-sonnet")];
const config = { turnEnabled: false, sessionEnabled: false, provider: "openai-api", turnStages, sessionStages } as unknown as TurnSummaryConfig;

describe("persistent summary config", () => {
  it("preserves enabled settings", () => {
    const enabled = { ...config, turnEnabled: true, sessionEnabled: true };
    expect(makePersistentSummaryConfig(enabled, "claude-opus", catalog)).toBe(enabled);
  });
  it.each([
    ["claude-opus", "claude-sonnet"],
    ["codex-6.2-sol", "codex-6.1-terra"],
    ["gemini-4-neon", "gemini-4-hydrogen"],
  ])("uses the same provider first for %s", (session, handoff) => {
    const result = makePersistentSummaryConfig(config, session, catalog);
    expect(result).toMatchObject({ turnEnabled: true, sessionEnabled: true, provider: "codex", fallbackOnAnyError: ["turn", "session"] });
    expect(result.turnStages).toEqual([stage(handoff), ...turnStages.filter((s) => s.model !== stage(handoff).model || s.backend !== stage(handoff).backend)]);
    expect(result.sessionStages).toEqual([stage(handoff), ...sessionStages.filter((s) => s.model !== stage(handoff).model || s.backend !== stage(handoff).backend)]);
  });
  it("uses only configured stages when the provider has no default", () => {
    const result = makePersistentSummaryConfig(config, "deepseek-flash-4.1", catalog);
    expect(result.turnStages).toEqual(turnStages);
    expect(result.sessionStages).toEqual(sessionStages);
    const empty = makePersistentSummaryConfig({ ...config, turnStages: [], sessionStages: [] }, "deepseek-flash-4.1", catalog);
    expect(empty.turnStages).toEqual([]);
    expect(empty.sessionStages).toEqual([]);
  });
  it("preserves the catalog's reasoning-effort policy for the handoff preset", () => {
    const withHandoff = { ...catalog, task_defaults: { ...catalog.task_defaults,
      persistent_handoff_summary: { ...catalog.task_defaults.persistent_handoff_summary, claude: "claude-haiku" } } };
    const result = makePersistentSummaryConfig(config, "claude-opus", withHandoff);
    expect(result.turnStages[0]).toEqual({ backend: "claude", model: "haiku", omitReasoningEffort: true });
  });
  it("preserves the enabled session section when only turn summaries are disabled", () => {
    const result = makePersistentSummaryConfig({ ...config, sessionEnabled: true }, "claude-opus", catalog);
    expect(result.sessionStages).toBe(sessionStages);
    expect(result.fallbackOnAnyError).toEqual(["turn"]);
    expect(result.turnStages).toEqual([stage("claude-sonnet"), ...turnStages]);
  });
  it("only changes the disabled section", () => {
    const result = makePersistentSummaryConfig({ ...config, turnEnabled: true }, "claude-opus", catalog);
    expect(result.turnStages).toBe(turnStages);
    expect(result.fallbackOnAnyError).toEqual(["session"]);
    expect(result.sessionStages).toEqual([stage("claude-sonnet"), stage("codex-6-luna")]);
  });
});
