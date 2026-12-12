import { MODEL_REASONING_EFFORTS, type AgentBackend, type ModelCatalogConfig, type ModelPreset, type ReasoningEffort } from "./index.js";

export type DiscoveredModel = {
  backend: AgentBackend;
  model: string;
  aliases?: readonly string[];
  label?: string;
  supported_efforts?: readonly string[];
  default_effort?: string;
};

export function mergeDiscoveredModels(
  catalog: ModelCatalogConfig,
  discovered: readonly DiscoveredModel[],
): ModelCatalogConfig {
  const takenIds = new Set(["default", ...catalog.presets.map((preset) => preset.id), ...(catalog.preset_aliases ?? []).map((alias) => alias.id)]);
  const automatic: ModelPreset[] = [];
  for (const found of discovered) {
    if (found.backend === "claude" && found.model === "default") continue;
    if (catalog.presets.some((preset) => runsDiscoveredModel(preset, found))) continue;
    const id = automaticPresetId(found);
    if (!id || takenIds.has(id)) continue;
    takenIds.add(id);
    automatic.push(automaticPreset(id, found));
  }
  return { ...catalog, presets: [...catalog.presets, ...automatic] };
}

function runsDiscoveredModel(preset: ModelPreset, found: DiscoveredModel): boolean {
  return preset.backend === found.backend
    && preset.env?.ANTHROPIC_BASE_URL === undefined
    && [found.model, ...(found.aliases ?? [])].includes(preset.model);
}

function automaticPresetId({ backend, model }: DiscoveredModel): string {
  const name = backend === "claude" ? `claude-${model.replace(/^claude-/, "")}`
    : backend === "codex" ? `codex-${model.replace(/^gpt-/, "")}`
    : model;
  return name.toLowerCase().replace(/[^a-z0-9.-]+/g, "-").replace(/^-+|-+$/g, "");
}

function automaticPreset(id: string, found: DiscoveredModel): ModelPreset {
  const efforts = (found.supported_efforts ?? []).filter(isReasoningEffort);
  const [first, ...rest] = efforts;
  const defaultEffort = efforts.find((effort) => effort === found.default_effort);
  return {
    id,
    label: found.label ?? found.model,
    backend: found.backend,
    model: found.model,
    ...(first ? { supported_efforts: [first, ...rest] } : {}),
    ...(defaultEffort ? { default_effort: defaultEffort } : {}),
  };
}

function isReasoningEffort(value: string): value is ReasoningEffort {
  return (MODEL_REASONING_EFFORTS as readonly string[]).includes(value);
}
