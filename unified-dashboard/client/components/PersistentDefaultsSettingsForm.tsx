import { useTranslation } from "react-i18next";
import { useEffect, useState } from "react";
import { Button, FrameLoading } from "@seosoyoung/soul-ui";
import { reasoningEffortLabel } from "@seosoyoung/soul-ui/lib/reasoning-effort";
import { CardApiError, cardRequest } from "@seosoyoung/soul-ui/cards/card-api";
import { fetchNodeModelPresets } from "@seosoyoung/soul-ui/shared/model-presets";
import { PERSISTENT_FALLBACK_MODELS_MAX, type PersistentModelSelection } from "../../../packages/wire-schema/src/persistent_session_settings";
import { createPersistentSessionsApi } from "../lib/persistent-sessions";
import type { NodeModelPresetCatalog } from "../lib/use-node-model-preset-catalog";
import { CatalogSelectionField } from "./CatalogSelectionField";
import { NodeModelPresetSelect } from "./NodeModelPresetSelect";
import { ModelOrderList } from "./PersistentModelOrderList";

type FallbackModel = Pick<PersistentModelSelection, "model_preset" | "reasoning_effort">;
export type PersistentDefaultsValue = {
  model_preset: string;
  /** Effort of the first-choice model; null follows the preset default. */
  reasoning_effort: string | null;
  fallback_models: FallbackModel[];
};
export type PersistentDefaultsPayload = { value: PersistentDefaultsValue; version: number; source: "catalog" | "settings" };
type Translate = ReturnType<typeof useTranslation>["t"];

export interface PersistentDefaultsSettingsService {
  read(t: Translate): Promise<PersistentDefaultsPayload>;
  write(input: { value: PersistentDefaultsValue; expectedVersion: number }, t: Translate): Promise<PersistentDefaultsPayload>;
  presets(t: Translate): Promise<NodeModelPresetCatalog>;
}
const endpoint = "/api/admin/settings/persistent-defaults";
/** 설정 화면이 모델 목록을 읽는 기본 실행 노드의 프리셋. 영구 세션 기본 모델과 요약 설정이 함께 쓴다. */
export async function loadDefaultNodeModelPresets(t: Translate): Promise<NodeModelPresetCatalog> {
  const { create_defaults } = await createPersistentSessionsApi(fetch, t).list();
  const nodeId = create_defaults?.node_id;
  if (!nodeId) throw new Error(t("jobs.defaults.missingDefaultNode"));
  const presets = await fetchNodeModelPresets(nodeId, t);
  return { nodeId, presets, status: "ready" };
}
const defaultService: PersistentDefaultsSettingsService = {
  read: async (t) => {
    try { return await cardRequest(endpoint, "GET", undefined, undefined, t); }
    catch (error) {
      if (error instanceof CardApiError && !error.hasServerMessage) {
        throw new Error(t("jobs.defaults.loadError", { status: error.status }));
      }
      throw error;
    }
  },
  write: (input, t) => cardRequest(endpoint, "PUT", input, undefined, t),
  presets: loadDefaultNodeModelPresets,
};
const missingLabel = (id: string) => id;
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

export function PersistentDefaultsSettingsForm({ service = defaultService }: { service?: PersistentDefaultsSettingsService } = {}) {
  const { t } = useTranslation();
  const [payload, setPayload] = useState<PersistentDefaultsPayload | null>(null);
  const [draft, setDraft] = useState<PersistentDefaultsValue | null>(null);
  const [catalog, setCatalog] = useState<NodeModelPresetCatalog | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [pending, setPending] = useState(false);
  const [loading, setLoading] = useState(true);

  async function load() {
    setLoading(true); setLoadError(null); setError(null); setMessage(null);
    try {
      const [next, available] = await Promise.all([service.read(t), service.presets(t)]);
      setPayload(next); setDraft(next.value); setCatalog(available); setConflict(false);
    } catch (caught) {
      setCatalog(null); setLoadError(errorText(caught));
    } finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, [service, t]);
  const changed = Boolean(draft && payload && JSON.stringify(draft) !== JSON.stringify(payload.value));
  const ready = catalog?.status === "ready";
  function updateRows(change: (rows: FallbackModel[]) => FallbackModel[]) {
    setMessage(null);
    setDraft(current => {
      if (!current) return current;
      const [first, ...fallback_models] = change([{ model_preset: current.model_preset, reasoning_effort: current.reasoning_effort }, ...current.fallback_models]);
      return { ...current, ...first!, fallback_models };
    });
  }
  function updateRow(index: number, patch: Partial<FallbackModel>) {
    updateRows(rows => rows.map((row, i) => i === index ? { ...row, ...patch } : row));
  }
  function move(index: number, delta: -1 | 1) {
    updateRows(rows => {
      const next = [...rows];
      [next[index], next[index + delta]] = [next[index + delta]!, next[index]!];
      return next;
    });
  }
  async function save() {
    if (!draft || !payload || !ready || pending || !changed || conflict) return;
    setPending(true); setError(null); setMessage(null);
    try {
      const next = await service.write({ value: draft, expectedVersion: payload.version }, t);
      setPayload(next); setDraft(next.value); setMessage(t("jobs.common.saved"));
    } catch (caught) {
      if (caught instanceof CardApiError && caught.status === 409) setConflict(true);
      else setError(errorText(caught));
    } finally { setPending(false); }
  }
  return <form className="space-y-4" aria-label={t("jobs.defaults.title")} aria-busy={loading || pending} onSubmit={event => { event.preventDefault(); void save(); }}>
    {loading ? <FrameLoading inline label={t("jobs.common.loading")} /> : null}
    {loadError ? <p role="alert" data-v3-selectable-content="true" className="text-destructive-foreground">{loadError}</p> : null}
    {draft && payload && catalog ? <>
      <p className="text-muted-foreground">{payload.source === "catalog" ? t("jobs.defaults.catalogSource") : t("jobs.defaults.savedSource")}</p>
      <ModelOrderList
        disabled={pending || !ready}
        minimum={1}
        onMove={move}
        onRemove={index => updateRows(rows => rows.filter((_, i) => i !== index))}
        rows={[{ model_preset: draft.model_preset, reasoning_effort: draft.reasoning_effort }, ...draft.fallback_models].map((item, index) => {
          const number = { number: index };
          const modelName = index ? t("jobs.defaults.fallbackModel", number) : t("jobs.common.defaultModel");
          return {
            name: index ? t("jobs.defaults.fallbackNumber", number) : t("jobs.defaults.primary"),
            labels: index
              ? { up: t("jobs.defaults.moveUp", number), down: t("jobs.defaults.moveDown", number), remove: t("jobs.defaults.removeFallback", number) }
              : { up: t("jobs.defaults.primaryMoveUp"), down: t("jobs.defaults.primaryMoveDown"), remove: t("jobs.defaults.primaryRemove") },
            selects: [
              <NodeModelPresetSelect key="model" nodeId={catalog.nodeId} value={item.model_preset} label={modelName} labelClassName="sr-only" triggerClassName="v3-model-preset-trigger" modelPresetCatalog={catalog} missingPresetLabel={missingLabel} disabled={pending || !ready} onValueChange={model_preset => updateRow(index, { model_preset, reasoning_effort: null })}/>,
              <DefaultsEffortField key="effort" catalog={catalog} modelPreset={item.model_preset} value={item.reasoning_effort} label={index ? t("jobs.defaults.fallbackEffort", number) : t("jobs.defaults.effort")} disabled={pending || !ready} onChange={reasoning_effort => updateRow(index, { reasoning_effort })}/>,
            ],
          };
        })}
      />
    </> : null}
    {conflict ? <p role="alert" data-v3-selectable-content="true" className="text-destructive-foreground">{t("jobs.common.conflict")}</p> : null}
    {error ? <p role="alert" data-v3-selectable-content="true" className="text-destructive-foreground">{error}</p> : null}
    {message ? <p role="status">{message}</p> : null}
    {!loading ? <div className="flex flex-wrap justify-end gap-2">
      {draft && payload && catalog ? <Button type="button" size="sm" variant="outline" disabled={pending || !ready || draft.fallback_models.length >= PERSISTENT_FALLBACK_MODELS_MAX} onClick={() => updateRows(rows => [...rows, { model_preset: "", reasoning_effort: null }])}>{t("jobs.defaults.addFallback")}</Button> : null}
      <Button type="button" size="sm" variant="outline" disabled={pending || loading} onClick={() => void load()}>{t("jobs.common.reload")}</Button>
      <Button type="submit" size="sm" disabled={!changed || !ready || pending || loading || conflict}>{pending ? t("jobs.common.saving") : t("jobs.common.save")}</Button>
    </div> : null}
  </form>;
}

/** The first choice and every fallback pick their effort the same way; empty follows the preset default. */
function DefaultsEffortField({ catalog, modelPreset, value, label, disabled, onChange }: {
  catalog: NodeModelPresetCatalog; modelPreset: string; value: string | null; label: string; disabled: boolean;
  onChange(value: string | null): void;
}) {
  const { t } = useTranslation();
  const efforts = catalog.presets.find(preset => preset.id === modelPreset)?.supported_efforts ?? [];
  const effortOptions = [...efforts];
  if (value && !effortOptions.includes(value)) effortOptions.unshift(value);
  return <CatalogSelectionField label={label} ariaLabel={label} labelClassName="sr-only" value={value ?? ""} selectedLabel={value ? reasoningEffortLabel(value) : t("sessions.default")} disabled={disabled} options={[{ value: "", label: t("sessions.default") }, ...effortOptions.map(effort => ({ value: effort, label: reasoningEffortLabel(effort) }))]} onValueChange={next => onChange(next || null)}/>;
}
