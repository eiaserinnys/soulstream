import { withAliasPresets } from "./preset_aliases.js";
import type { CatalogDefaultChoice, ModelCatalogConfig, ModelPreset, ReasoningEffort } from "./index.js";

export type KnownModelPreset = Pick<ModelPreset, "id" | "backend" | "supported_efforts">;
export type ModelCatalogReferenceIssue = { path: (string | number)[]; message: string };

/** Shared cross-field rules for catalogue defaults and administrator settings. */
export function persistentDefaultsIssues(
  defaults: CatalogDefaultChoice,
  presets: readonly KnownModelPreset[],
): ModelCatalogReferenceIssue[] {
  const issues: ModelCatalogReferenceIssue[] = [];
  const seen = new Set<string>();
  const candidates = [{ model_preset: defaults.model_preset, reasoning_effort: defaults.reasoning_effort ?? null }, ...defaults.fallback_models];
  for (const [index, candidate] of candidates.entries()) {
    if (candidate.model_preset === undefined) continue;
    const path = index === 0 ? ["model_preset"] : ["fallback_models", index - 1, "model_preset"];
    const preset = presets.find((entry) => entry.id === candidate.model_preset);
    if (!preset) {
      const field = index === 0 ? "persistent_defaults.model_preset" : `persistent_defaults.fallback_models[${index - 1}]`;
      issues.push({ path, message: `${field} "${candidate.model_preset}" is not a known model preset` });
    }
    if (seen.has(candidate.model_preset)) issues.push({ path, message: `Duplicate model preset: ${candidate.model_preset}` });
    seen.add(candidate.model_preset);
    if (candidate.reasoning_effort !== null && preset && !preset.supported_efforts?.includes(candidate.reasoning_effort as ReasoningEffort)) {
      const effortPath = index === 0 ? ["reasoning_effort"] : ["fallback_models", index - 1, "reasoning_effort"];
      issues.push({ path: effortPath, message: `Unsupported reasoning effort for ${candidate.model_preset}` });
    }
  }
  return issues;
}

export function modelCatalogReferenceIssues(
  catalog: ModelCatalogConfig,
  knownPresetList: readonly KnownModelPreset[],
): ModelCatalogReferenceIssue[] {
  const issues: ModelCatalogReferenceIssue[] = [];
  const knownPresets = withAliasPresets(knownPresetList, catalog.preset_aliases, [...knownPresetList, ...catalog.presets]);
  const presetIds = new Set(knownPresets.map((preset) => preset.id));
  for (const section of ["turn", "session"] as const) {
    for (const [index, presetId] of (catalog.summary_defaults?.[section].model_presets ?? []).entries()) {
      if (presetIds.has(presetId)) continue;
      issues.push({
        path: ["summary_defaults", section, "model_presets", index],
        message: `summary_defaults.${section}.model_presets "${presetId}" is not a known model preset`,
      });
    }
  }
  const { turn_summary_preferred: preferred, persistent_handoff_summary: handoff, ...singlePresetTasks } = catalog.task_defaults;
  for (const [index, presetId] of (preferred?.model_presets ?? []).entries()) {
    if (presetIds.has(presetId)) continue;
    issues.push({
      path: ["task_defaults", "turn_summary_preferred", "model_presets", index],
      message: `task_defaults.turn_summary_preferred.model_presets "${presetId}" is not a known model preset`,
    });
  }
  for (const [provider, presetId] of Object.entries(handoff ?? {})) {
    if (presetIds.has(presetId)) continue;
    issues.push({ path: ["task_defaults", "persistent_handoff_summary", provider], message: "Unknown handoff preset: " + presetId });
  }
  for (const [task, value] of Object.entries(singlePresetTasks)) {
    if (value.model_preset === undefined || presetIds.has(value.model_preset)) continue;
    issues.push({
      path: ["task_defaults", task, "model_preset"],
      message: `task_defaults.${task}.model_preset "${value.model_preset}" is not a known model preset`,
    });
  }
  for (const issue of persistentDefaultsIssues(catalog.persistent_defaults, knownPresets)) {
    issues.push({ path: ["persistent_defaults", ...issue.path], message: issue.message });
  }
  return issues;
}
