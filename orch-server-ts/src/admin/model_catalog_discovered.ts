import { parseStaticPreset } from "../model/model_preset_availability.js";
import type { NodeConnectionSnapshot } from "../node/registry_types.js";
import type { ModelCatalogConfig } from "@soulstream/model-catalog";

export function discoveredModels(document: ModelCatalogConfig, nodes: readonly NodeConnectionSnapshot[]) {
  const stored = new Set(document.presets.map(preset => preset.id));
  const models = new Map<string, { id: string; label: string; backend: string; model: string; supported_efforts?: readonly string[]; default_effort?: string; nodes: string[] }>();
  for (const node of nodes) {
    for (const value of node.modelPresets ?? []) {
      const preset = parseStaticPreset(value);
      if (!preset?.model || stored.has(preset.id)) continue;
      const existing = models.get(preset.id);
      if (existing) {
        if (!existing.nodes.includes(node.nodeId)) existing.nodes.push(node.nodeId);
      } else {
        models.set(preset.id, { id: preset.id, label: preset.label, backend: preset.backend, model: preset.model,
          ...(preset.supported_efforts ? { supported_efforts: preset.supported_efforts } : {}),
          ...(preset.default_effort !== undefined ? { default_effort: preset.default_effort } : {}), nodes: [node.nodeId] });
      }
    }
  }
  return [...models.values()].sort((a, b) => a.backend.localeCompare(b.backend) || a.id.localeCompare(b.id));
}
