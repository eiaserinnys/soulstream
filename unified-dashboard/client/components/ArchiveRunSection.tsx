import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Input } from "@seosoyoung/soul-ui";
import { readServerError } from "@seosoyoung/soul-ui/lib/server-http-error";
import { Check, CircleMinus, X } from "lucide-react";
import { clockOptions } from "@soulstream/i18n";
import { V3ErrorNotice } from "../v3/V3ErrorNotice";
import { CatalogSelectionField } from "./CatalogSelectionField";
import { busyButtonClassName } from "./config/busy-button";
import { SettingFieldWidget, SettingSelectRow, type SettingField } from "./config/SettingFieldWidget";
import { SettingsAlert, SettingsGroupBox } from "./config/SettingsListDetail";

export type ArchiveRunMode = "off" | "internal" | "external";
export type ArchiveRunSettings = { mode: ArchiveRunMode; retentionDays: number; runAt: string };
export type ArchiveRunSettingsView = { value: ArchiveRunSettings; version: number };
export type ArchiveRunView = {
  id: number;
  trigger: string;
  status: string;
  startedAt: string | null;
  finishedAt: string | null;
  summary: unknown;
  errorCode: string | null;
};
export type ArchiveRunStatusView = {
  settings: ArchiveRunSettingsView;
  running: boolean;
  nextRunAt: string | null;
  recentRuns: ArchiveRunView[];
  lastVerify: ArchiveRunView | null;
  totals: { sessions: number; parts: number; compressedBytes: number; thawedSessions: number };
};

type Draft = { mode: ArchiveRunMode; retentionDays: string; runAt: string };
const settingsEndpoint = "/api/admin/settings/archive-run";
const statusEndpoint = "/api/admin/archive/status";
const staleVerifyMs = 8 * 24 * 60 * 60 * 1000;
const runStates = new Set(["running", "succeeded", "skipped", "failed", "interrupted"]);
const triggers = new Set(["schedule", "api", "cli"]);
const runErrorCodes = new Set(["storage_disabled", "storage_unavailable", "storage_failed", "run_failed"]);
const verifyErrorCodes = new Set(["archive_mismatch", "storage_unavailable"]);

function draftFrom(view: ArchiveRunSettingsView): Draft {
  return { mode: view.value.mode, retentionDays: String(view.value.retentionDays), runAt: view.value.runAt };
}
function minuteOptions(): Intl.DateTimeFormatOptions {
  return { year: "numeric", month: "numeric", day: "numeric", ...clockOptions() };
}
function formatTime(value: string | null, locale: string | undefined, fallback: string): string {
  if (!value) return fallback;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString(locale, minuteOptions()) : fallback;
}
function formatBytes(bytes: number, locale: string | undefined): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  const text = unit === 0 ? String(Math.round(value)) : value.toFixed(1);
  return `${Number(text).toLocaleString(locale, { maximumFractionDigits: 1 })} ${units[unit]}`;
}
function runCounts(summary: unknown): { archived: number; failed: number; compressedBytes: number } {
  const record = typeof summary === "object" && summary !== null ? summary as Record<string, unknown> : {};
  const count = (key: string) => typeof record[key] === "number" ? record[key] as number : 0;
  return { archived: count("archived"), failed: count("failed"), compressedBytes: count("compressedBytes") };
}
function readOnlyField(key: string, label: string, description = ""): SettingField {
  return { key, field_name: key, label, description, value: "", value_type: "str", sensitive: false, hot_reloadable: true, read_only: true, read_only_display: true };
}

export function ArchiveRunSection({ request = fetch }: { request?: typeof fetch }) {
  const [statusToken, setStatusToken] = useState(0);
  return <>
    <ArchiveRunSettings request={request} onSaved={() => setStatusToken(token => token + 1)} />
    <ArchiveRunStatus request={request} reloadToken={statusToken} />
  </>;
}

function ArchiveRunSettings({ request, onSaved }: { request: typeof fetch; onSaved(): void }) {
  const { t, i18n } = useTranslation();
  const runAtId = useId();
  const [settings, setSettings] = useState<ArchiveRunSettingsView | null>(null);
  const [draft, setDraft] = useState<Draft>({ mode: "off", retentionDays: "", runAt: "" });
  const [busy, setBusy] = useState<"load" | "save" | null>("load");
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [invalidRange, setInvalidRange] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  const retrying = useRef(false);
  useEffect(() => {
    if (!busy && retrying.current) {
      retrying.current = false;
      if (settings) triggerRef.current?.focus();
    }
  }, [busy, settings]);
  function accept(view: ArchiveRunSettingsView) { setSettings(view); setDraft(draftFrom(view)); }
  function saveErrorText(code?: string) {
    const key = code === "archive_run_conflict" ? "saveConflict" : code === "archive_run_unavailable" ? "saveUnavailable" : "saveFailed";
    return t(`admin.storage.archive.run.${key}`);
  }
  async function load(keepDraft = false) {
    setBusy("load"); if (!retrying.current) setError(null); setMessage(null); setInvalidRange(false);
    try {
      const response = await request(settingsEndpoint, { credentials: "same-origin" });
      if (!response.ok) throw new Error();
      const view = await response.json() as ArchiveRunSettingsView;
      if (keepDraft) setSettings(view); else accept(view);
      setError(null);
      return true;
    } catch {
      if (!keepDraft) { setSettings(null); setError(t("admin.storage.loadError")); }
      return false;
    } finally { setBusy(null); }
  }
  useEffect(() => { void load(); }, [request]);
  function edit(next: Draft) { setDraft(next); setError(null); setMessage(null); setInvalidRange(false); }
  async function submit() {
    if (!settings || busy) return;
    setBusy("save"); setError(null); setMessage(null); setInvalidRange(false);
    try {
      const response = await request(settingsEndpoint, { method: "PUT", credentials: "same-origin", headers: { "content-type": "application/json" },
        body: JSON.stringify({ value: { mode: draft.mode, retentionDays: Number(draft.retentionDays), runAt: draft.runAt }, expectedVersion: settings.version }) });
      const body = await response.json();
      if (!response.ok) {
        const { code } = readServerError(body);
        if (response.status === 400 && code === "archive_run_invalid") { setInvalidRange(true); return; }
        if (response.status === 409 && code === "archive_run_conflict") {
          if (await load(true)) setError(saveErrorText(code));
        } else setError(saveErrorText(code));
        saveRef.current?.focus();
        return;
      }
      accept(body as ArchiveRunSettingsView); setMessage(t("admin.storage.archive.run.saved")); onSaved();
    } catch { setError(saveErrorText()); saveRef.current?.focus(); }
    finally { setBusy(null); }
  }
  const options: { value: ArchiveRunMode; label: string }[] = [
    { value: "off", label: t("admin.storage.archive.run.modes.off") },
    { value: "internal", label: t("admin.storage.archive.run.modes.internal") },
    { value: "external", label: t("admin.storage.archive.run.modes.external") },
  ];
  const readOnly = !!busy || !settings;
  return <section aria-label={t("admin.storage.archive.run.title")} aria-busy={busy !== null}>
    <SettingsGroupBox title={t("admin.storage.archive.run.title")}>
      <div className="space-y-3">
        <div className="config-box-rows">
          <SettingSelectRow label={t("admin.storage.archive.run.mode")}>{id => <CatalogSelectionField triggerId={id} label={t("admin.storage.archive.run.mode")} ariaLabel={t("admin.storage.archive.run.mode")}
            triggerRef={triggerRef} value={draft.mode} selectedLabel={settings ? options.find(option => option.value === draft.mode)?.label : busy === "load" ? t("admin.storage.archive.loading") : ""} options={options} disabled={!!busy || !settings}
            onValueChange={mode => edit({ ...draft, mode: mode as ArchiveRunMode })} />}</SettingSelectRow>
          {draft.mode === "internal" && <SettingFieldWidget controlId={runAtId} field={{ key: "runAt", field_name: "runAt", label: t("admin.storage.archive.run.runAt"), description: t("admin.storage.archive.run.runAtHint"),
            value: "", value_type: "str", sensitive: false, hot_reloadable: true, read_only: readOnly }} value={draft.runAt} onChange={() => undefined}
            controlSlot={<Input id={runAtId} type="time" className="min-w-0 dark:scheme-dark" aria-label={t("admin.storage.archive.run.runAt")} lang={i18n.resolvedLanguage}
              value={draft.runAt} disabled={readOnly} onChange={event => edit({ ...draft, runAt: event.target.value })} />} />}
          <SettingFieldWidget field={{ key: "retentionDays", field_name: "retentionDays", label: t("admin.storage.archive.run.retentionDays"), description: "",
            value: "", value_type: "int", sensitive: false, hot_reloadable: true, read_only: readOnly }} value={draft.retentionDays}
            onChange={value => edit({ ...draft, retentionDays: value })}
            statusSlot={invalidRange ? <p role="alert" className="text-xs text-destructive-foreground">{t("admin.storage.archive.run.saveInvalidRange")}</p> : undefined} />
          {draft.mode === "external" && <>
            <SettingFieldWidget field={readOnlyField("command", t("admin.storage.archive.run.command"), t("admin.storage.archive.run.commandHint"))} value="" onChange={() => undefined}
              controlSlot={<code translate="no" data-v3-selectable-content="true" className="whitespace-nowrap">pnpm run archive:run</code>} />
            <SettingFieldWidget field={readOnlyField("api", t("admin.storage.archive.run.api"))} value="" onChange={() => undefined}
              controlSlot={<code translate="no" data-v3-selectable-content="true" className="whitespace-nowrap">POST /api/admin/archive/runs</code>} />
          </>}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button ref={saveRef} type="button" size="sm" className={busyButtonClassName} aria-disabled={!!busy || !settings || undefined} onClick={() => void submit()}>{busy === "save" ? t("admin.storage.archive.run.saving") : t("admin.storage.save")}</Button>
        </div>
        {error && <V3ErrorNotice message={error} onRetry={!settings ? () => { retrying.current = true; void load(); } : undefined} retryLabel={t("admin.storage.archive.retry")} />}
        {message && <p role="status" className="text-xs text-muted-foreground">{message}</p>}
      </div>
    </SettingsGroupBox>
  </section>;
}

function ArchiveRunStatus({ request, reloadToken }: { request: typeof fetch; reloadToken: number }) {
  const { t, i18n } = useTranslation();
  const [status, setStatus] = useState<ArchiveRunStatusView | null>(null);
  const [busy, setBusy] = useState<"load" | null>("load");
  const [error, setError] = useState<string | null>(null);
  const locale = i18n.resolvedLanguage;
  const stateText = (state: string) => runStates.has(state) ? t(`admin.storage.archive.run.status.state.${state}`) : state;
  const triggerText = (trigger: string) => triggers.has(trigger) ? t(`admin.storage.archive.run.status.trigger.${trigger}`) : trigger;
  const errorText = (code: string | null) => t(`admin.storage.archive.run.status.error.${code && runErrorCodes.has(code) ? code : "unknown"}`);
  const verifyErrorText = (code: string | null) => t(`admin.storage.archive.run.status.verifyError.${code && verifyErrorCodes.has(code) ? code : "unknown"}`);
  async function load() {
    setBusy("load"); setError(null);
    try {
      const response = await request(statusEndpoint, { credentials: "same-origin" });
      if (!response.ok) throw new Error();
      setStatus(await response.json() as ArchiveRunStatusView);
      setError(null);
    } catch { setStatus(null); setError(t("admin.storage.archive.run.status.loadError")); }
    finally { setBusy(null); }
  }
  useEffect(() => { void load(); }, [request, reloadToken]);
  const noTime = t("admin.storage.archive.run.status.noTime");
  const lastVerify = status?.lastVerify ?? null;
  const verifyAt = lastVerify ? Date.parse(lastVerify.finishedAt ?? lastVerify.startedAt ?? "") : Number.NaN;
  const staleVerify = status !== null && status.settings.value.mode !== "off" && Number.isFinite(verifyAt) && Date.now() - verifyAt > staleVerifyMs;
  const latest = status?.recentRuns[0];
  const failedRun = latest?.status === "failed" ? latest : null;
  const failedVerify = lastVerify?.status === "failed" ? lastVerify : null;
  const recentRuns = status?.recentRuns ?? [];
  return <section aria-label={t("admin.storage.archive.run.status.title")} aria-busy={busy !== null}>
    <SettingsGroupBox title={t("admin.storage.archive.run.status.title")}>
      {!status ? <div className="space-y-3">
        {error ? <V3ErrorNotice message={error} onRetry={() => void load()} retryLabel={t("admin.storage.archive.retry")} /> : <p role="status" className="text-xs text-muted-foreground">{t("admin.storage.archive.loading")}</p>}
      </div> : <div className="space-y-3">
        <div className="config-box-rows">
          {status.running && <ReadOnlyRow label={t("admin.storage.archive.run.status.running")} value={t("admin.storage.archive.run.status.yes")} />}
          <ReadOnlyRow label={t("admin.storage.archive.run.status.nextRun")} value={status.nextRunAt ? formatTime(status.nextRunAt, locale, noTime) : t("admin.storage.archive.run.status.noSchedule")} />
          <ReadOnlyRow label={t("admin.storage.archive.run.status.sessions")} value={t("admin.storage.archive.run.status.count", { count: status.totals.sessions.toLocaleString(locale) })} />
          <ReadOnlyRow label={t("admin.storage.archive.run.status.compressed")} value={formatBytes(status.totals.compressedBytes, locale)} />
          <ReadOnlyRow label={t("admin.storage.archive.run.status.thawed")} value={t("admin.storage.archive.run.status.count", { count: status.totals.thawedSessions.toLocaleString(locale) })} />
          <ReadOnlyRow label={t("admin.storage.archive.run.status.lastVerify")} value={lastVerify ? `${formatTime(lastVerify.finishedAt ?? lastVerify.startedAt, locale, noTime)} · ${stateText(lastVerify.status)}` : t("admin.storage.archive.run.status.neverVerified")} />
        </div>
        {staleVerify && <SettingsAlert>{t("admin.storage.archive.run.status.verifyStale")}</SettingsAlert>}
        {failedRun && <V3ErrorNotice message={errorText(failedRun.errorCode)} />}
        {failedVerify && <V3ErrorNotice message={verifyErrorText(failedVerify.errorCode)} />}
        <div className="space-y-2">
          <p className="text-sm font-medium">{t("admin.storage.archive.run.status.recent")}</p>
          {recentRuns.length === 0 ? <p className="text-xs text-muted-foreground">{t("admin.storage.archive.run.status.empty")}</p> : <div className="config-box-rows">
            {recentRuns.map(run => <RunRow key={run.id} run={run} locale={locale} stateText={stateText} triggerText={triggerText} />)}
          </div>}
        </div>
      </div>}
    </SettingsGroupBox>
  </section>;
}

function ReadOnlyRow({ label, value }: { label: string; value: string }) {
  return <SettingFieldWidget field={readOnlyField(label, label)} value={value} onChange={() => undefined} />;
}

function RunRow({ run, locale, stateText, triggerText }: { run: ArchiveRunView; locale: string | undefined; stateText(state: string): string; triggerText(trigger: string): string }) {
  const { t } = useTranslation();
  const counts = runCounts(run.summary);
  const Icon = run.status === "succeeded" ? Check : run.status === "failed" ? X : CircleMinus;
  const parts: string[] = [];
  if (counts.archived > 0) parts.push(t("admin.storage.archive.run.status.summaryArchived", { count: counts.archived.toLocaleString(locale) }));
  if (counts.failed > 0) parts.push(t("admin.storage.archive.run.status.summaryFailed", { count: counts.failed.toLocaleString(locale) }));
  if (counts.compressedBytes > 0) parts.push(t("admin.storage.archive.run.status.summaryCompressed", { size: formatBytes(counts.compressedBytes, locale) }));
  const label = formatTime(run.startedAt ?? run.finishedAt, locale, t("admin.storage.archive.run.status.noTime"));
  return <SettingFieldWidget field={readOnlyField(`run-${run.id}`, label)} value="" onChange={() => undefined}
    controlSlot={<div className="persistent-settings-read-only-value flex flex-wrap items-center gap-x-1.5 gap-y-0.5 break-keep" data-v3-selectable-content="true">
      <Icon className="size-4 shrink-0" aria-hidden="true" />
      <span>{stateText(run.status)}</span>
      <span>·</span>
      <span>{triggerText(run.trigger)}</span>
      {parts.length > 0 && <span>· {parts.join(" · ")}</span>}
    </div>} />;
}
