import { z } from "zod";

import type { AgentBackend, ModelCatalogConfig, ModelCatalogModel, ModelPreset } from "./index.js";
import { normalizePricedModelId } from "./inference_pricing.js";

export const MODEL_PROVIDER_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const UNKNOWN_MODEL_PROVIDER = "unknown";

export function isModelProviderId(value: unknown): value is string {
  return typeof value === "string" && MODEL_PROVIDER_ID_PATTERN.test(value);
}

/** A configured provider id. `unknown` is an attribution result, never a setting. */
export const ModelProviderIdSchema = z.string().regex(MODEL_PROVIDER_ID_PATTERN)
  .refine((id) => id !== UNKNOWN_MODEL_PROVIDER, "unknown is a reserved provider id");

const BACKEND_DEFAULT_PROVIDERS: ReadonlyArray<readonly [AgentBackend, string]> = [
  ["claude", "claude"],
  ["codex", "codex"],
  ["antigravity", "antigravity"],
];

export const BACKEND_DEFAULT_PROVIDER_IDS: readonly string[] =
  BACKEND_DEFAULT_PROVIDERS.map(([, provider]) => provider);

export function backendDefaultProvider(backend: string): string | undefined {
  return BACKEND_DEFAULT_PROVIDERS.find(([candidate]) => candidate === backend)?.[1];
}

export function defaultProviderBackend(provider: string): AgentBackend | undefined {
  return BACKEND_DEFAULT_PROVIDERS.find(([, candidate]) => candidate === provider)?.[0];
}

/**
 * Find the model row for a runtime model string, first exactly and then once
 * through the priced-id normalization (context suffix and trailing date).
 */
export function findModelRow(
  catalog: Pick<ModelCatalogConfig, "models">,
  model: string,
): ModelCatalogModel | undefined {
  const match = (candidate: string): ModelCatalogModel | undefined => catalog.models.find(
    (row) => row.model === candidate || row.aliases.includes(candidate),
  );
  const exact = match(model);
  if (exact !== undefined) return exact;
  const normalized = normalizePricedModelId(model);
  return normalized === model ? undefined : match(normalized);
}

/**
 * Usage-statistics provider for one preset: the explicit field, then the row of
 * the preset model, then the backend default, otherwise `unknown`.
 */
export function resolvePresetProvider(
  preset: Pick<ModelPreset, "provider" | "backend"> & { model?: string },
  catalog: Pick<ModelCatalogConfig, "models">,
): string {
  return preset.provider
    ?? (preset.model === undefined ? undefined : findModelRow(catalog, preset.model)?.provider)
    ?? backendDefaultProvider(preset.backend)
    ?? UNKNOWN_MODEL_PROVIDER;
}

/**
 * Usage-statistics provider for a runtime model string from catalogue data alone:
 * a preset running exactly that model, then a model row. `undefined` when the
 * catalogue does not know the string; callers keep their own backend fallback.
 */
export function findModelProvider(
  catalog: ModelCatalogConfig,
  model: string,
): string | undefined {
  const preset = catalog.presets.find((candidate) => candidate.model === model);
  if (preset !== undefined) return resolvePresetProvider(preset, catalog);
  return findModelRow(catalog, model)?.provider;
}
