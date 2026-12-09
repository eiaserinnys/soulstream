import type { DiscoveredModel, ModelCatalogPayload } from '../../../packages/wire-schema/src/model_catalog_document';
import { ApiHttpError } from '../api/clientCore';

// 가상 값만 쓴다. `?state=`로 장면을 고른다.
const state = () => new URLSearchParams(window.location.search).get('state');
const never = () => new Promise<never>(() => {});
const later = () => new Promise(resolve => setTimeout(resolve, 2500));
const failure = (status: number, code: string, message: string) =>
  new ApiHttpError(`공개 예시 ${status}`, status, JSON.stringify({ detail: { error: { code, message } } }));

const rates = (input: number, cacheRead: number | null, write5m: number | null, write1h: number | null, output: number) =>
  ({ input, cache_read: cacheRead, cache_write_5m: write5m, cache_write_1h: write1h, output });

const sample = () => ({
  schema_version: 1,
  groups: ['공개 예시 그룹'],
  presets: [
    { id: 'example-large', label: '예시 대형 모델', backend: 'claude', model: 'example-model-large', provider: 'example-provider',
      supported_efforts: ['low', 'medium', 'high'], default_effort: 'medium', context_window: 200000, trusted_execution: true },
    { id: 'example-fast', label: '', backend: 'codex', model: 'example-model-fast' },
    { id: 'example-grouped', label: '예시 그룹 모델', backend: 'opencode', model: 'example-model-grouped', group: '공개 예시 그룹' },
  ],
  models: [
    { provider: 'example-provider', model: 'example-model-large', display_name: 'Example Large', rates: rates(3, 0.3, 3.75, 6, 15) },
    { provider: 'example-provider', model: 'example-model-fast', display_name: 'Example Fast', rates: rates(0.25, 0.025, null, null, 1.25) },
    { provider: 'example-provider', model: 'example-model-grouped', rates: null },
  ],
  price_snapshot: { currency: 'USD', unit: 'per_million_tokens', as_of: '2026-10-01', checked_at: '2026-10-02', model_mapping_version: 'example' },
  persistent_defaults: { model_preset: 'example-large' },
  task_defaults: { turn_summary: { model_preset: 'example-fast' }, turn_story: { model_preset: 'example-large' }, instruction_extraction: { model_preset: '' } },
});

const groupedSample = () => {
  const base = sample();
  return { ...base, groups: ['공개 예시 첫 그룹', ...base.groups], presets: base.presets.map(preset => ({ group: '공개 예시 첫 그룹', ...preset })) };
};

const found: DiscoveredModel[] = [
  { id: 'example-found', label: '예시 발견 모델', backend: 'claude', model: 'example-model-found', nodes: ['public-node', 'public-node-1'] },
  { id: 'example-found-mini', label: 'Example Found Mini', backend: 'codex', model: 'example-model-found-mini', nodes: ['public-node'] },
  { id: 'example-large', label: '이미 있는 모델', backend: 'claude', model: 'example-model-large', nodes: ['public-node'] },
];

const token = 'public-example-segment-without-any-break-'.repeat(3);
const longSample = () => {
  const base = sample();
  return { ...base,
    groups: [`아주 긴 그룹 이름 ${token}`],
    presets: [
      { ...base.presets[0], label: `아주 긴 프리셋 이름 ${'공개 예시 모델 '.repeat(8).trim()}`, id: `${token}preset`, model: `${token}model`, provider: `${token}provider`, group: `아주 긴 그룹 이름 ${token}`, context_window: 999999999999 },
      ...base.presets.slice(1),
    ],
    models: [{ provider: 'example-provider', model: `${token}model`, display_name: `Example ${token}`, rates: rates(123456789.125, 123456789.125, 123456789.125, 123456789.125, 123456789.125) }, ...base.models.slice(1)],
    price_snapshot: { ...base.price_snapshot, unit: `${token}unit` },
    persistent_defaults: { model_preset: `${token}preset` },
  };
};
const longFound = (): DiscoveredModel[] => [{ id: 'long', label: `아주 긴 발견 모델 이름 ${token}`, backend: 'claude', model: `${token}found`, nodes: [`${token}node`, 'public-node'] }];

let catalogFailures = 0;
let discoveredFailures = 0;

export const modelCatalogFixtures = {
  getModelCatalog: async (): Promise<ModelCatalogPayload> => {
    if (state() === 'catalog-loading') return never();
    if (state() === 'catalog-slow') await later();
    if (state() === 'catalog-error' && catalogFailures++ === 0) throw failure(503, 'MODEL_CATALOG_UNAVAILABLE', '모델 카탈로그 저장소에 연결하지 못했습니다.');
    if (state() === 'catalog-empty') return { value: null, version: 0 };
    return { value: state() === 'catalog-long' ? longSample() : state() === 'catalog-grouped' ? groupedSample() : sample(), version: 3 };
  },
  listDiscoveredModels: async (): Promise<{ models: DiscoveredModel[] }> => {
    if (state() === 'catalog-loading' || state() === 'discovered-loading') return never();
    if (state() === 'catalog-slow') await later();
    if (state() === 'discovered-error' && discoveredFailures++ === 0) throw failure(503, 'DISCOVERY_UNAVAILABLE', 'Unavailable');
    return { models: state() === 'discovered-empty' ? [] : state() === 'catalog-long' ? longFound() : found };
  },
};
