import { asRecord } from './json_record';

export type ModelCatalogPayload = {
  value: Record<string, unknown> | null;
  version: number;
};

export type DiscoveredModel = {
  id: string; label: string; backend: string; model: string;
  supported_efforts?: string[]; default_effort?: string; nodes: string[];
};

export type CatalogDocument = Record<string, unknown>;
export type CatalogList = 'presets' | 'models' | 'preset_aliases';

export const RATE_KEYS = ['input', 'cache_read', 'cache_write_5m', 'cache_write_1h', 'output'] as const;
export const TASK_KEYS = ['turn_summary', 'turn_story', 'instruction_extraction'] as const;
export const SNAPSHOT_KEYS = ['currency', 'unit', 'as_of', 'checked_at', 'model_mapping_version'] as const;

export const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
export const text = (value: unknown): string => value === undefined || value === null ? '' : String(value);
export const strings = (value: unknown): string[] => list(value).filter((item): item is string => typeof item === 'string' && item !== '');
export const rowsOf = (document: CatalogDocument, name: CatalogList) => list(document[name]).map(row => asRecord(row) ?? {});
export const unique = (values: readonly string[]) => [...new Set(values)];

/** 노드가 찾은 모델 중 같은 id나 같은 backend와 model인 프리셋이 아직 없는 것. */
export function modelsWithoutPreset(models: readonly DiscoveredModel[], document: CatalogDocument): DiscoveredModel[] {
  const presets = rowsOf(document, 'presets');
  return models.filter(model => !presets.some(preset => preset.id === model.id || (preset.backend === model.backend && preset.model === model.model)));
}
