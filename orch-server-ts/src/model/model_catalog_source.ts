import type { ModelCatalogConfig, ModelPreset } from "@soulstream/model-catalog";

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
