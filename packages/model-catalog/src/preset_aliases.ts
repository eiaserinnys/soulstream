import { z } from "zod";

import type { ModelCatalogConfig, ModelPreset } from "./index.js";

export const ModelPresetAliasSchema = z.object({
  id: z.string().trim().min(1, "preset alias id required"),
  target: z.string().trim().min(1, "preset alias target required"),
  label: z.string().trim().min(1, "preset alias label required"),
  /** The model name this alias used to run; its presence marks the alias as retired. */
  retired_model: z.string().trim().min(1).optional(),
});
export type ModelPresetAlias = z.infer<typeof ModelPresetAliasSchema>;

type PresetAliasIdentity = { readonly id?: unknown; readonly retired_model?: unknown };

/** Whether `presetId` names a retired alias: an alias that carries `retired_model`. */
export function isRetiredPresetId(
  aliases: readonly PresetAliasIdentity[] | undefined,
  presetId: string,
): boolean {
  return aliases?.some((alias) =>
    alias.id === presetId
    && typeof alias.retired_model === "string"
    && alias.retired_model.trim().length > 0
  ) ?? false;
}

type PresetIdentity = Pick<ModelPreset, "id">;

/** The preset id an alias stands for; any other id is returned unchanged. */
export function canonicalPresetId(
  aliases: readonly ModelPresetAlias[] | undefined,
  presetId: string,
): string {
  return aliases?.find((alias) => alias.id === presetId)?.target ?? presetId;
}

/** The one place a preset is found by its own id or by an alias that points at it. */
export function findModelPreset<T extends PresetIdentity>(
  presets: readonly T[],
  aliases: readonly ModelPresetAlias[] | undefined,
  presetId: string,
): T | undefined {
  const direct = presets.find((preset) => preset.id === presetId);
  if (direct) return direct;
  const target = aliases?.find((alias) => alias.id === presetId)?.target;
  return target === undefined ? undefined : presets.find((preset) => preset.id === target);
}

/** The presets plus one entry per alias, so a reference to an alias reads as a known preset. */
export function withAliasPresets<T extends PresetIdentity & { label?: string }>(
  presets: readonly T[],
  aliases: readonly ModelPresetAlias[] | undefined,
  lookup: readonly T[] = presets,
): T[] {
  const present = new Set(presets.map((preset) => preset.id));
  const entries = (aliases ?? []).flatMap((alias) => {
    if (present.has(alias.id)) return [];
    const target = lookup.find((preset) => preset.id === alias.target);
    return target ? [{ ...target, id: alias.id, label: alias.label }] : [];
  });
  return [...presets, ...entries];
}

export function presetAliasIssues(
  catalog: Pick<ModelCatalogConfig, "presets" | "preset_aliases">,
): { path: (string | number)[]; message: string }[] {
  const issues: { path: (string | number)[]; message: string }[] = [];
  const presetIds = new Set(catalog.presets.map((preset) => preset.id));
  const seen = new Set<string>();
  for (const [index, alias] of (catalog.preset_aliases ?? []).entries()) {
    const at = (field: keyof ModelPresetAlias) => ["preset_aliases", index, field];
    if (alias.id === "default") issues.push({ path: at("id"), message: "default is a reserved model preset id" });
    else if (presetIds.has(alias.id)) issues.push({ path: at("id"), message: `Alias id collides with model preset id: ${alias.id}` });
    else if (seen.has(alias.id)) issues.push({ path: at("id"), message: `Duplicate preset alias id: ${alias.id}` });
    seen.add(alias.id);
    if (!presetIds.has(alias.target)) {
      issues.push({ path: at("target"), message: `Preset alias ${alias.id}: target "${alias.target}" is not a model preset id` });
    }
  }
  return issues;
}
