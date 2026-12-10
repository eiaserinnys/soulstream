import { withAliasPresets, type ModelCatalogConfig, type ModelPreset } from "@soulstream/model-catalog";

export type ModelCatalogSource = {
  snapshot(): ModelCatalogConfig;
  knownPresets?(): readonly ModelPreset[];
};

export function knownModelPresets(source: ModelCatalogSource): readonly ModelPreset[] {
  return source.knownPresets?.() ?? source.snapshot().presets;
}

/** The known presets plus one entry per family name, for checking ids a user saved in settings. */
export function knownModelPresetsAndAliases(source: ModelCatalogSource): readonly ModelPreset[] {
  return withAliasPresets(knownModelPresets(source), source.snapshot().preset_aliases);
}

export function knownModelCatalog(source: ModelCatalogSource): ModelCatalogConfig {
  return { ...source.snapshot(), presets: [...knownModelPresets(source)] };
}
