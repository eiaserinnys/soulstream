import { MODEL_REASONING_EFFORTS, type ModelPreset, type ReasoningEffort } from "@soulstream/model-catalog";
import { parseStaticPreset, type StaticModelPreset } from "./model_preset_availability.js";

export type AdvertisedModelPresetLists = readonly (readonly unknown[])[];

export function mergeKnownPresets(
  documentPresets: readonly ModelPreset[],
  advertisedLists: AdvertisedModelPresetLists,
): readonly ModelPreset[] {
  const known = new Map(documentPresets.map((preset) => [preset.id, preset]));
  for (const value of advertisedLists.flat()) {
    const advertised = parseStaticPreset(value);
    if (advertised && advertised.alias_of === undefined && !known.has(advertised.id)) known.set(advertised.id, toModelPreset(advertised));
  }
  return [...known.values()];
}

function toModelPreset(advertised: StaticModelPreset): ModelPreset {
  const [first, ...rest] = (advertised.supported_efforts ?? []).filter(isReasoningEffort);
  const defaultEffort = advertised.default_effort;
  return {
    id: advertised.id,
    label: advertised.label,
    backend: advertised.backend,
    model: advertised.model ?? advertised.id,
    ...(first ? { supported_efforts: [first, ...rest] } : {}),
    ...(defaultEffort !== undefined && isReasoningEffort(defaultEffort) ? { default_effort: defaultEffort } : {}),
  };
}

function isReasoningEffort(value: string): value is ReasoningEffort {
  return (MODEL_REASONING_EFFORTS as readonly string[]).includes(value);
}
