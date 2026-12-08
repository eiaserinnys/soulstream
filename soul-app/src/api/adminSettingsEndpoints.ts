import type { OrchestrationPolicy, OrchestrationSettings } from '../../../packages/wire-schema/src/card_orchestration';
import type { PersistentModelSelection } from '../../../packages/wire-schema/src/persistent_session_settings';
import type { ApiRequestContext } from './clientCore';

export type PersistentDefaultModel = Pick<PersistentModelSelection, 'model_preset' | 'reasoning_effort'>;
export type PersistentDefaultsValue = PersistentDefaultModel & { fallback_models: PersistentDefaultModel[] };
export interface PersistentDefaultsPayload { value: PersistentDefaultsValue; version: number; source: 'catalog' | 'settings' }

export type SummaryPart = { enabled: boolean; model_presets: string[] };
export type SummarySettingsValue = { turn: SummaryPart; session: SummaryPart };
export interface SummarySettingsPayload { value: SummarySettingsValue; version: number; selectable_preset_ids: string[] }

export interface CardDispatchValue {
  nodeConcurrency: Record<string, number>;
  reviewMeetsDependency: boolean;
  startReleasedDependents: boolean;
}
export type CardDispatchSettings = Pick<CardDispatchValue, 'nodeConcurrency'> & Partial<CardDispatchValue> & { version: number };

export interface CardOrchestrationPayload {
  settings: OrchestrationSettings;
  status?: { state?: string; reason?: string | null };
}

export function createAdminSettingsEndpoints({ base, authFetch, readJson }: ApiRequestContext) {
  const read = <T>(path: string, op: string): Promise<T> =>
    authFetch(`${base}${path}`).then((response) => readJson<T>(response, op));
  const write = <T>(path: string, op: string, input: object): Promise<T> =>
    authFetch(`${base}${path}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) })
      .then((response) => readJson<T>(response, op));
  const defaults = '/api/admin/settings/persistent-defaults';
  const summaries = '/api/admin/settings/summaries';
  const dispatch = '/api/settings/card-dispatch';
  const orchestration = '/api/settings/card-orchestration';
  return {
    getPersistentDefaults: () => read<PersistentDefaultsPayload>(defaults, 'getPersistentDefaults'),
    updatePersistentDefaults: (input: { value: PersistentDefaultsValue; expectedVersion: number }) =>
      write<PersistentDefaultsPayload>(defaults, 'updatePersistentDefaults', input),
    getSummarySettings: () => read<SummarySettingsPayload>(summaries, 'getSummarySettings'),
    updateSummarySettings: (input: { value: SummarySettingsValue; expectedVersion: number }) =>
      write<SummarySettingsPayload>(summaries, 'updateSummarySettings', input),
    getCardDispatchSettings: () => read<{ settings: CardDispatchSettings }>(dispatch, 'getCardDispatchSettings'),
    updateCardDispatchSettings: (input: CardDispatchValue & { expectedVersion: number }) =>
      write<{ settings: CardDispatchSettings }>(dispatch, 'updateCardDispatchSettings', input),
    getCardOrchestrationSettings: () => read<CardOrchestrationPayload>(orchestration, 'getCardOrchestrationSettings'),
    updateCardOrchestrationSettings: (input: { expectedVersion: number; policy: OrchestrationPolicy }) =>
      write<CardOrchestrationPayload>(orchestration, 'updateCardOrchestrationSettings', input),
  };
}
