import type { AgentProfile } from "@soulstream/agent-profile-contract";
import {
  UNKNOWN_MODEL_PROVIDER,
  backendDefaultProvider,
  findModelProvider,
  resolvePresetProvider,
  type ModelCatalogConfig,
} from "@soulstream/model-catalog";

/**
 * Usage attribution comes from catalogue data first: the recorded preset, then
 * the runtime model string (preset model or model-row alias). Backend family
 * rules only cover strings the catalogue does not know.
 */
export function usageProviderForExecution(
  backend: AgentProfile["backend"],
  model: string | null,
  presetId: string | null | undefined,
  catalog: ModelCatalogConfig | undefined,
): string {
  if (catalog && presetId) {
    const preset = catalog.presets.find((candidate) => candidate.id === presetId);
    if (preset) return resolvePresetProvider(preset, catalog);
  }
  if (catalog && model) {
    const provider = findModelProvider(catalog, model);
    if (provider !== undefined) return provider;
  }
  if (backend === "claude" && !model?.startsWith("claude-")) return UNKNOWN_MODEL_PROVIDER;
  return backendDefaultProvider(backend) ?? UNKNOWN_MODEL_PROVIDER;
}

/**
 * Pool targeting follows the resolved provider and endpoint, not the model
 * spelling: official presets can use aliases that the usage provider classifier
 * reports as `unknown`. Other providers and any ANTHROPIC_BASE_URL override stay
 * on their env path.
 */
export function isClaudeAccountPoolTarget(
  backend: AgentProfile["backend"],
  provider: string,
  profileEnv: Record<string, string> | undefined,
): boolean {
  return backend === "claude"
    && (provider === backendDefaultProvider("claude") || provider === UNKNOWN_MODEL_PROVIDER)
    && profileEnv?.ANTHROPIC_BASE_URL === undefined;
}
