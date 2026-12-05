import type { ModelCatalogConfig, ModelPreset } from "@soulstream/model-catalog";

/**
 * Read-only view of the repository's model catalogue. The file store's
 * `snapshot()` satisfies it; composition takes this, never a path or a copy.
 */
export type ModelCatalogSource = {
  snapshot(): ModelCatalogConfig;
  knownPresets?(): readonly ModelPreset[];
};

export function knownModelPresets(source: ModelCatalogSource): readonly ModelPreset[] {
  return source.knownPresets?.() ?? source.snapshot().presets;
}

export function knownModelCatalog(source: ModelCatalogSource): ModelCatalogConfig {
  return { ...source.snapshot(), presets: [...knownModelPresets(source)] };
}
