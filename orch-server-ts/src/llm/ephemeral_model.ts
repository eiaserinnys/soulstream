import { findModelPreset, type ModelCatalogConfig } from "@soulstream/model-catalog";

export const EPHEMERAL_LLM_BACKENDS = ["codex", "antigravity", "claude"] as const;
export type EphemeralLlmBackend = (typeof EPHEMERAL_LLM_BACKENDS)[number];

export type EphemeralModelCatalog = Pick<ModelCatalogConfig, "presets" | "preset_aliases">;

export function resolveEphemeralModel(
  catalog: EphemeralModelCatalog,
  backend: EphemeralLlmBackend,
  model: string,
): string {
  const preset = findModelPreset(catalog.presets, catalog.preset_aliases, model);
  return preset?.backend === backend ? preset.model : model;
}
