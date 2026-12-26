import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, FrameLoading, Switch } from "@seosoyoung/soul-ui";
import { CardApiError, cardRequest } from "@seosoyoung/soul-ui/cards/card-api";
import { isRecord } from "../../../packages/wire-schema/src/json_record";
import type { SummaryPart, SummarySettingsValue } from "../../../packages/wire-schema/src/summary_settings";
import type { NodeModelPresetCatalog } from "../lib/use-node-model-preset-catalog";
import { NodeModelPresetSelect } from "./NodeModelPresetSelect";
import { ModelOrderList } from "./PersistentModelOrderList";
import { loadDefaultNodeModelPresets } from "./PersistentDefaultsSettingsForm";

export type SummarySettingsPayload = {
  value: SummarySettingsValue;
  version: number;
  source: "default" | "settings";
  updated_at: string | null;
  updated_by: string | null;
  selectable_preset_ids: string[];
};
type Translate = ReturnType<typeof useTranslation>["t"];

export interface SummarySettingsService {
  read(t: Translate): Promise<SummarySettingsPayload>;
  write(input: { value: SummarySettingsValue; expectedVersion: number }, t: Translate): Promise<SummarySettingsPayload>;
  presets(t: Translate): Promise<NodeModelPresetCatalog>;
}

export const SUMMARY_MODELS_MAX = 5;
const endpoint = "/api/admin/settings/summaries";
const defaultService: SummarySettingsService = {
  read: async (t) => {
    try { return await cardRequest(endpoint, "GET", undefined, undefined, t); }
    catch (error) {
      if (error instanceof CardApiError && error.status !== 403 && !error.hasServerMessage) {
        throw new Error(t("jobs.summary.loadError", { status: error.status }));
      }
      throw error;
    }
  },
  write: (input, t) => cardRequest(endpoint, "PUT", input, undefined, t),
  presets: loadDefaultNodeModelPresets,
};

const PARTS = [
  { key: "turn", titleKey: "jobs.summary.turn" },
  { key: "session", titleKey: "jobs.summary.session" },
] as const;
type PartKey = (typeof PARTS)[number]["key"];

const missingLabel = (id: string) => id;
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

function summaryIssueText(issue: unknown, t: Translate): string | undefined {
  if (!isRecord(issue) || !isRecord(issue.params)) return undefined;
  const { section, limit, model } = issue.params;
  const part = PARTS.find(({ key }) => key === section);
  if (!part) return undefined;
  const title = t(part.titleKey);
  switch (issue.code) {
    case "empty_enabled": return t("jobs.summary.emptyEnabled", { title });
    case "model_limit": return typeof limit === "number" ? t("jobs.summary.issue.modelLimit", { title, limit }) : undefined;
    case "model_missing": return typeof model === "string" ? t("jobs.summary.issue.modelMissing", { title, model }) : undefined;
    case "model_unsupported": return typeof model === "string" ? t("jobs.summary.issue.modelUnsupported", { title, model }) : undefined;
    case "model_duplicate": return typeof model === "string" ? t("jobs.summary.issue.modelDuplicate", { title, model }) : undefined;
  }
  return undefined;
}

function summarySaveError(error: unknown, t: Translate): string | string[] {
  if (error instanceof CardApiError && error.code === "SUMMARY_SETTINGS_INVALID" && error.issues?.length) {
    const messages = error.issues.map(issue => summaryIssueText(issue, t));
    if (messages.every(message => message !== undefined)) return messages;
  }
  return errorText(error);
}

/** 저장 전에 서버가 거절할 두 경우를 먼저 막는다: 켰는데 목록이 비었거나, 모델을 고르지 않은 칸이 있다. */
function draftProblem(value: SummarySettingsValue, t: Translate): string | null {
  for (const { key, titleKey } of PARTS) {
    const title = t(titleKey);
    const part = value[key];
    if (part.model_presets.some(id => id === "")) return t("jobs.summary.missingModel", { title });
    if (part.enabled && part.model_presets.length === 0) return t("jobs.summary.emptyEnabled", { title });
  }
  return null;
}

export function SummarySettingsForm({ service = defaultService, readOnly = false }: { service?: SummarySettingsService; readOnly?: boolean } = {}) {
  const { t } = useTranslation();
  const [payload, setPayload] = useState<SummarySettingsPayload | null>(null);
  const [draft, setDraft] = useState<SummarySettingsValue | null>(null);
  const [catalog, setCatalog] = useState<NodeModelPresetCatalog | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | string[] | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [pending, setPending] = useState(false);
  const [loading, setLoading] = useState(true);

  function refused(error: unknown) {
    if (!(error instanceof CardApiError) || error.status !== 403) return false;
    setPayload(null);
    setDraft(null);
    setCatalog(null);
    setConflict(false);
    setLoadError(t("admin.users.settingsPageDenied"));
    return true;
  }

  async function load() {
    setLoading(true); setLoadError(null); setError(null); setMessage(null);
    try {
      const [next, available] = await Promise.all([service.read(t), readOnly ? null : service.presets(t)]);
      setPayload(next); setDraft(next.value); setCatalog(available); setConflict(false);
    } catch (caught) {
      if (!refused(caught)) setLoadError(errorText(caught));
    } finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, [service, t, readOnly]);

  const selectable = useMemo(() => {
    if (!catalog || !payload) return null;
    const ids = new Set(payload.selectable_preset_ids);
    return { ...catalog, presets: catalog.presets.filter(preset => ids.has(preset.id)) };
  }, [catalog, payload]);
  const changed = Boolean(draft && payload && JSON.stringify(draft) !== JSON.stringify(payload.value));
  const ready = selectable?.status === "ready";

  function updatePart(key: PartKey, change: (part: SummaryPart) => SummaryPart) {
    setMessage(null); setError(null);
    setDraft(current => current && ({ ...current, [key]: change(current[key]) }));
  }
  function move(key: PartKey, index: number, delta: -1 | 1) {
    updatePart(key, part => {
      const model_presets = [...part.model_presets];
      [model_presets[index], model_presets[index + delta]] = [model_presets[index + delta]!, model_presets[index]!];
      return { ...part, model_presets };
    });
  }
  async function save() {
    if (readOnly || !draft || !payload || !ready || pending || !changed || conflict) return;
    const problem = draftProblem(draft, t);
    if (problem) { setError(problem); setMessage(null); return; }
    setPending(true); setError(null); setMessage(null);
    try {
      const next = await service.write({ value: draft, expectedVersion: payload.version }, t);
      setPayload(next); setDraft(next.value); setMessage(t("jobs.common.saved"));
    } catch (caught) {
      if (refused(caught)) return;
      if (caught instanceof CardApiError && caught.status === 409) setConflict(true);
      else setError(summarySaveError(caught, t));
    } finally { setPending(false); }
  }

  return <form className="space-y-4" aria-label={t("jobs.summary.title")} aria-busy={loading || pending} onSubmit={event => { event.preventDefault(); void save(); }}>
    {loading ? <FrameLoading inline label={t("jobs.common.loading")} /> : null}
    {loadError ? <p role="alert" data-v3-selectable-content="true" className="text-destructive-foreground">{loadError}</p> : null}
    {readOnly && payload ? <div className="space-y-8">
      {PARTS.map(({ key, titleKey }) => {
        const part = payload.value[key];
        return <section key={key} className="space-y-4">
          <h3 className="font-semibold">{t(titleKey)}</h3>
          <p className="flex justify-between gap-4 text-sm">{t("jobs.summary.enabled")}
            <span>{t(part.enabled ? "jobs.common.on" : "jobs.common.off")}</span>
          </p>
          <p className="text-sm text-muted-foreground">{t("jobs.summary.modelOrder")}</p>
          <ol className="list-inside list-decimal text-sm">{part.model_presets.map((id, index) =>
            <li key={index}>{id}</li>)}</ol>
        </section>;
      })}
    </div> : draft && payload && selectable ? <div className="space-y-8">
      {PARTS.map(({ key, titleKey }) => {
        const title = t(titleKey);
        const part = draft[key];
        return <section key={key} className="space-y-4" aria-label={title}>
          <h3 className="font-semibold">{title}</h3>
          <label className="flex items-center justify-between gap-4 text-sm">
            <span>{t("jobs.summary.enabled")}</span>
            <Switch aria-label={t("jobs.summary.enablePart", { title })} checked={part.enabled} disabled={pending || !ready} onCheckedChange={enabled => updatePart(key, current => ({ ...current, enabled }))}/>
          </label>
          {key === "session" ? <p className="text-sm text-muted-foreground">{t("jobs.summary.sessionHelp")}</p> : null}
          <p className="text-sm text-muted-foreground">{t("jobs.summary.modelOrder")}</p>
          <ModelOrderList
            disabled={pending || !ready}
            onMove={(index, delta) => move(key, index, delta)}
            onRemove={index => updatePart(key, current => ({ ...current, model_presets: current.model_presets.filter((_, i) => i !== index) }))}
            rows={part.model_presets.map((presetId, index) => {
              const position = { title, number: index + 1 };
              return {
                name: t("jobs.summary.modelNumber", position),
                labels: { up: t("jobs.summary.moveUp", position), down: t("jobs.summary.moveDown", position), remove: t("jobs.summary.removeModel", position) },
                selects: [<NodeModelPresetSelect key="model" nodeId={selectable.nodeId} value={presetId} label={t("jobs.summary.partModel", position)} labelClassName="sr-only" triggerClassName="v3-model-preset-trigger" modelPresetCatalog={selectable} missingPresetLabel={missingLabel} disabled={pending || !ready} onValueChange={next => updatePart(key, current => ({ ...current, model_presets: current.model_presets.map((id, i) => i === index ? next : id) }))}/>],
              };
            })}
          />
          <Button type="button" size="sm" variant="outline" aria-label={t("jobs.summary.addPartModel", { title })} disabled={pending || !ready || part.model_presets.length >= SUMMARY_MODELS_MAX} onClick={() => updatePart(key, current => ({ ...current, model_presets: [...current.model_presets, ""] }))}>{t("jobs.summary.addModel")}</Button>
        </section>;
      })}
    </div> : null}
    {conflict ? <p role="alert" data-v3-selectable-content="true" className="text-destructive-foreground">{t("jobs.common.conflict")}</p> : null}
    {Array.isArray(error)
      ? <ul role="alert" data-v3-selectable-content="true" className="text-destructive-foreground">{error.map((message, index) => <li key={index}>{message}</li>)}</ul>
      : error ? <p role="alert" data-v3-selectable-content="true" className="text-destructive-foreground">{error}</p> : null}
    {message ? <p role="status">{message}</p> : null}
    {!loading ? <div className="flex flex-wrap justify-end gap-2">
      <Button type="button" size="sm" variant="outline" disabled={pending || loading} onClick={() => void load()}>{t("jobs.common.reload")}</Button>
      {!readOnly && <Button type="submit" size="sm" disabled={!changed || !ready || pending || loading || conflict}>{pending ? t("jobs.common.saving") : t("jobs.common.save")}</Button>}
    </div> : null}
  </form>;
}
