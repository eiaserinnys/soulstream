import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@seosoyoung/soul-ui";
import { readServerError } from "@seosoyoung/soul-ui/lib/server-http-error";
import { Check, CircleMinus, X } from "lucide-react";
import { V3ErrorNotice } from "../v3/V3ErrorNotice";
import { CatalogSelectionField } from "./CatalogSelectionField";
import { busyButtonClassName } from "./config/busy-button";
import { SettingFieldWidget, SettingSelectRow } from "./config/SettingFieldWidget";
import { SettingsGroupBox } from "./config/SettingsListDetail";

type Kind = "none" | "local_fs" | "s3";
type Local = { kind: "local_fs"; rootPath: string };
type S3 = { kind: "s3"; endpoint: string; region: string; bucket: string; forcePathStyle: boolean; accessKeyId: string; secretAccessKey?: string };
type Draft = { kind: "none" } | Local | S3;
type Profile = (Local | (Omit<S3, "secretAccessKey"> & { secretAccessKeyConfigured: boolean })) & { id: string };
type Settings = { value: { activeBackendId: string | null; backends: Profile[] }; version: number };
type Step = { step: "put" | "head" | "get" | "delete"; ok: boolean; error: { code: string } | null };
type Result = { ok: boolean; steps: Step[]; sameDeviceAsDatabase: boolean | null };
const endpoint = "/api/admin/settings/archive-storage";
const errors: Record<string, string> = {
  invalid_root: "invalidRoot", symlink_rejected: "symlinkRejected", marker_missing: "markerMissing", low_disk_space: "lowDiskSpace",
  auth_failed: "authFailed", invalid_endpoint: "invalidEndpoint", ssrf_blocked: "ssrfBlocked", http_not_allowed: "httpNotAllowed",
  not_found: "notFound", timeout: "timeout", hash_mismatch: "contentMismatch", size_mismatch: "contentMismatch", network: "network",
  archive_storage_invalid: "invalid", archive_storage_in_use: "inUse", archive_storage_conflict: "conflict", archive_storage_unavailable: "unavailable",
};
function draftFor(kind: Kind, settings: Settings): Draft {
  if (kind === "none") return { kind };
  const profile = settings.value.backends.filter(item => item.kind === kind).at(-1);
  if (kind === "local_fs") return { kind, rootPath: profile?.kind === "local_fs" ? profile.rootPath : "" };
  return profile?.kind === "s3"
    ? { kind, endpoint: profile.endpoint, region: profile.region, bucket: profile.bucket, forcePathStyle: profile.forcePathStyle, accessKeyId: profile.accessKeyId }
    : { kind, endpoint: "", region: "auto", bucket: "", forcePathStyle: true, accessKeyId: "" };
}
function initialDraft(settings: Settings): Draft {
  const active = settings.value.backends.find(item => item.id === settings.value.activeBackendId);
  return draftFor(active?.kind ?? "none", settings);
}
function payload(draft: Draft): Draft {
  if (draft.kind !== "s3" || draft.secretAccessKey) return draft;
  const { secretAccessKey: _secret, ...value } = draft;
  return value;
}

export function ArchiveStorageSection({ request = fetch, initialResult = null }: { request?: typeof fetch; initialResult?: Result | null }) {
  const { t } = useTranslation();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [draft, setDraft] = useState<Draft>({ kind: "none" });
  const [busy, setBusy] = useState<"load" | "save" | "check" | null>("load");
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(initialResult);
  const outcomeRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const retrying = useRef(false);
  const scrollOutcome = useRef(false);
  useLayoutEffect(() => {
    if (scrollOutcome.current && (result || error || message)) {
      outcomeRef.current?.scrollIntoView?.({ block: "nearest" });
      scrollOutcome.current = false;
    }
  }, [result, error, message]);
  useEffect(() => {
    if (!busy && retrying.current) {
      retrying.current = false;
      if (settings) triggerRef.current?.focus();
    }
  }, [busy, settings]);
  const errorText = (code?: string) => {
    const key = code && errors[code];
    return key === "conflict" || key === "unavailable" ? t(`admin.storage.${key}`) : t(`admin.storage.archive.${key ?? "failed"}`);
  };
  function accept(next: Settings) { setSettings(next); setDraft(initialDraft(next)); }
  async function load() {
    setBusy("load"); if (!retrying.current) setError(null); if (!initialResult) setResult(null); setMessage(null);
    try {
      const response = await request(endpoint, { credentials: "same-origin" });
      if (!response.ok) throw new Error();
      accept(await response.json() as Settings); setError(null);
      return true;
    } catch { setSettings(null); setError(t("admin.storage.loadError")); return false; }
    finally { setBusy(null); }
  }
  useEffect(() => { void load(); }, [request]);
  function edit(next: Draft) { setDraft(next); setResult(null); setError(null); setMessage(null); }
  async function submit(action: "save" | "check") {
    if (!settings || busy) return;
    scrollOutcome.current = true; setBusy(action); setError(null); setMessage(null); setResult(null);
    try {
      const response = await request(action === "check" ? `${endpoint}/check` : endpoint, {
        method: action === "check" ? "POST" : "PUT", credentials: "same-origin", headers: { "content-type": "application/json" },
        body: JSON.stringify({ value: payload(draft), ...(action === "save" ? { expectedVersion: settings.version } : {}) }),
      });
      const body = await response.json();
      if (!response.ok) {
        const { code } = readServerError(body);
        if (response.status === 409 && code === "archive_storage_conflict") {
          if (await load()) setMessage(errorText(code));
        } else if (code === "archive_storage_check_failed") {
          setResult(body.detail as Result);
        } else setError(errorText(code));
        return;
      }
      if (action === "check") setResult(body as Result);
      else { accept(body as Settings); setMessage(t("admin.storage.saved")); }
    } catch { setError(errorText()); }
    finally { setBusy(null); }
  }
  const options: { value: Kind; label: string }[] = [
    { value: "none", label: t("admin.storage.archive.none") },
    { value: "local_fs", label: t("admin.storage.archive.local") },
    { value: "s3", label: t("admin.storage.archive.s3") },
  ];
  const savedS3 = settings?.value.backends.filter(item => item.kind === "s3").at(-1);
  const fields = draft.kind === "local_fs" ? [
    { key: "rootPath", label: t("admin.storage.archive.rootPath"), description: t("admin.storage.archive.rootHint") },
  ] : draft.kind === "s3" ? [
    { key: "endpoint", label: "Endpoint", description: "" }, { key: "region", label: "Region", description: t("admin.storage.archive.regionHint") },
    { key: "bucket", label: "Bucket", description: "" }, { key: "forcePathStyle", label: "Path-style", description: "", bool: true },
    { key: "accessKeyId", label: "Access Key ID", description: "" },
    { key: "secretAccessKey", label: "Secret Access Key", description: savedS3?.kind === "s3" && savedS3.secretAccessKeyConfigured ? t("admin.storage.secretAccessKeyHint") : "", sensitive: true },
  ] : [];
  const failure = result?.steps.find(step => step.error)?.error;
  return <section aria-label={t("admin.storage.archive.title")} aria-busy={busy !== null}>
    <SettingsGroupBox title={t("admin.storage.archive.title")}>
      <div className="space-y-3">
        <p className="text-xs text-muted-foreground">{t("admin.storage.archive.description")}</p>
        <div className="config-box-rows">
          <SettingSelectRow label={t("admin.storage.archive.backend")}>{id => <CatalogSelectionField triggerId={id} label={t("admin.storage.archive.backend")} ariaLabel={t("admin.storage.archive.backend")}
            triggerRef={triggerRef} value={draft.kind} selectedLabel={settings ? options.find(option => option.value === draft.kind)?.label : busy === "load" ? t("admin.storage.archive.loading") : ""} options={options} disabled={!!busy || !settings}
            onValueChange={kind => settings && edit(draftFor(kind as Kind, settings))} />}</SettingSelectRow>
          {fields.map(field => <SettingFieldWidget key={field.key} field={{ key: field.key, field_name: field.key, label: field.label, description: field.description,
            value: null, value_type: field.bool ? "bool" : "str", sensitive: !!field.sensitive, hot_reloadable: true, read_only: !!busy || !settings }}
            value={String((draft as unknown as Record<string, unknown>)[field.key] ?? "")}
            onChange={value => edit({ ...draft, [field.key]: field.bool ? value === "true" : value } as Draft)} />)}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {settings && draft.kind !== "none" && <Button type="button" size="sm" variant="outline" className={busyButtonClassName} aria-disabled={!!busy || undefined} onClick={() => void submit("check")}>{busy === "check" ? t("admin.storage.archive.checking") : t("admin.storage.archive.check")}</Button>}
          <Button type="button" size="sm" className={busyButtonClassName} aria-disabled={!!busy || !settings || undefined} onClick={() => void submit("save")}>{busy === "save" ? t("admin.storage.archive.saving") : t("admin.storage.save")}</Button>
        </div>
        {(result || error || message) && <div ref={outcomeRef} className="space-y-3">
        {result && <div className="space-y-2" role="status">
          <div className="flex flex-wrap items-center gap-2">{result.steps.map(step => {
            const state = step.ok ? "success" : step.error ? "failure" : "skipped";
            const Icon = step.ok ? Check : step.error ? X : CircleMinus;
            return <span key={step.step} className="inline-flex items-center gap-1 break-keep text-xs text-muted-foreground"><Icon className="size-4" aria-hidden="true" />{t(`admin.storage.archive.steps.${step.step}`)}: {t(`admin.storage.archive.${state}`)}</span>;
          })}</div>
          {result.sameDeviceAsDatabase && <p className="text-xs text-muted-foreground">{t("admin.storage.archive.sameDevice")}</p>}
        </div>}
        {failure && <V3ErrorNotice message={errorText(failure.code)} />}
        {error && <V3ErrorNotice message={error} onRetry={!settings ? () => { retrying.current = true; void load(); } : undefined} retryLabel={t("admin.storage.archive.retry")} />}
        {message && <p role="status" className="text-xs text-muted-foreground">{message}</p>}
        </div>}
      </div>
    </SettingsGroupBox>
  </section>;
}
