import { loadAtomPublicUrl } from "../../../../packages/soul-ui/src/hooks/useAtomPublicUrl";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FrameLoading } from "../../../../packages/soul-ui/src/components/FrameLoading";
import { Button } from "../../../../packages/soul-ui/src/components/ui/button";
import { Input } from "../../../../packages/soul-ui/src/components/ui/input";
import { readServerError, ServerHttpError } from "../../../../packages/soul-ui/src/lib/server-http-error";
import { busyButtonClassName } from "../config/busy-button";
import { SettingsField, SettingsMultilineField } from "../config/SettingsListDetail";
import { useRequestFocus } from "../node-placement/useRequestFocus";

type Kind = "publish-origins" | "skill-catalogs" | "system-timezone";
type Value = { origins: string[] } | { skillCatalogNodeId: string | null; domainCatalogNodeId: string | null } | { timezone: string };
type Payload = { value: Value | null; version: number };
type FieldErrors = Record<number, string[]>;
const toFields = (kind: Kind, value: Value | null): string[] => kind === "publish-origins"
  ? [(value && "origins" in value ? value.origins : []).join("\n")]
  : kind === "system-timezone" ? [value && "timezone" in value ? value.timezone : ""]
  : [value && "skillCatalogNodeId" in value ? value.skillCatalogNodeId ?? "" : "", value && "domainCatalogNodeId" in value ? value.domainCatalogNodeId ?? "" : ""];

export function InstallationSettingsTab({ request = fetch }: { request?: typeof fetch }) {
  return <div className="space-y-8" data-testid="installation-settings-tab">
    <InstallationSection kind="publish-origins" request={request} />
    <InstallationSection kind="skill-catalogs" request={request} />
    <InstallationSection kind="system-timezone" request={request} />
  </div>;
}
function InstallationSection({ kind, request }: { kind: Kind; request: typeof fetch }) {
  const { t } = useTranslation();
  const fieldId = useId();
  const [payload, setPayload] = useState<Payload | null>(null);
  const [fields, setFields] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [conflict, setConflict] = useState(false);
  const [saved, setSaved] = useState(false);
  const fieldRef = useRef<HTMLTextAreaElement | HTMLInputElement>(null);
  const domainRef = useRef<HTMLInputElement>(null);
  const focusIndex = useRef(0);
  const reloadRef = useRef<HTMLButtonElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const focusAfter = useRequestFocus({ busy: loading || pending, field: fieldRef, reload: reloadRef, save: saveRef, form: formRef,
    getField: () => focusIndex.current === 1 ? domainRef.current : fieldRef.current });
  const title = t(kind === "publish-origins" ? "admin.installation.originsTitle" : kind === "skill-catalogs" ? "admin.installation.catalogsTitle" : "admin.installation.timezoneTitle");
  const endpoint = `/api/admin/settings/${kind}`;
  async function send(init: RequestInit = {}): Promise<Payload> {
    const response = await request(endpoint, { credentials: "same-origin", ...init });
    if (!response.ok) throw new ServerHttpError(response.status, readServerError(await response.json().catch(() => null)));
    return await response.json() as Payload;
  }
  async function load() {
    setLoading(true); setPayload(null); setError(null); setFieldErrors({}); setConflict(false); setSaved(false);
    try { const next = await send(); setPayload(next); setFields(toFields(kind, next.value)); }
    catch (caught) { setError(caught instanceof ServerHttpError ? caught.failure.message ?? t("admin.installation.loadError") : t("admin.installation.loadError")); }
    finally { setLoading(false); setLoaded(true); }
  }
  useEffect(() => { void load(); }, [request]);
  const changed = Boolean(payload && JSON.stringify(fields) !== JSON.stringify(toFields(kind, payload.value)));
  async function save() {
    if (!payload || !changed || pending || conflict) return;
    const lines = fields[0].split("\n").map((line, index) => ({ value: line.trim(), number: index + 1 })).filter(line => line.value);
    const value: Value = kind === "publish-origins" ? { origins: lines.map(line => line.value) }
      : kind === "system-timezone" ? { timezone: fields[0].trim() }
      : { skillCatalogNodeId: fields[0].trim() || null, domainCatalogNodeId: fields[1].trim() || null };
    setPending(true); setError(null); setFieldErrors({}); setSaved(false); focusIndex.current = 0;
    let focus: "field" | "reload" = "field";
    try {
      const next = await send({ method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ value, expectedVersion: payload.version }) });
      setPayload(next); setFields(toFields(kind, next.value)); setSaved(true);
      if (kind === "publish-origins" || kind === "system-timezone") void loadAtomPublicUrl();
    } catch (caught) {
      if (caught instanceof ServerHttpError && caught.status === 409) { setConflict(true); focus = "reload"; }
      else if (caught instanceof ServerHttpError && caught.status === 422) {
        const next: FieldErrors = {};
        let unknown = false;
        for (const issue of caught.failure.issues ?? []) {
          const path = typeof issue === "object" && issue !== null && "path" in issue ? issue.path : null;
          if (!Array.isArray(path)) { unknown = true; continue; }
          const index = kind === "publish-origins" && path[0] === "origins" && /^\d+$/.test(String(path[1])) ? 0
            : kind === "system-timezone" && path[0] === "timezone" ? 0
            : kind === "skill-catalogs" && path[0] === "skillCatalogNodeId" ? 0
              : kind === "skill-catalogs" && path[0] === "domainCatalogNodeId" ? 1 : -1;
          const line = index === 0 && kind === "publish-origins" ? lines[Number(path[1])]?.number : undefined;
          if (index < 0 || (kind === "publish-origins" && line === undefined)) { unknown = true; continue; }
          (next[index] ??= []).push(kind === "publish-origins" ? t("admin.installation.invalidOriginLine", { line }) : kind === "system-timezone" ? t("admin.installation.invalidTimezone") : t("admin.installation.invalidCatalog"));
        }
        setFieldErrors(next);
        const first = Object.keys(next).map(Number).sort()[0];
        if (first !== undefined) focusIndex.current = first;
        if (unknown || first === undefined) setError(t("admin.installation.invalid"));
      } else setError(t("admin.installation.saveError"));
    } finally { setPending(false); focusAfter(focus); }
  }
  const edit = (index: number, value: string) => { setFields(previous => previous.map((item, i) => i === index ? value : item)); setFieldErrors(previous => { const next = { ...previous }; delete next[index]; return next; }); setError(null); setSaved(false); };
  const errorId = (index: number) => `${fieldId}-error-${index}`;
  const errorMessage = (index: number) => fieldErrors[index]?.length ? <p id={errorId(index)} role="alert" data-v3-selectable-content="true" className="text-destructive-foreground break-words">{fieldErrors[index].join(" ")}</p> : null;
  return <section className="space-y-4" aria-label={title}>
    <div className="space-y-1"><h3 className="font-semibold text-foreground">{title}</h3>
      <p className="text-sm text-muted-foreground">{t(kind === "publish-origins" ? "admin.installation.originsDescription" : kind === "skill-catalogs" ? "admin.installation.catalogsDescription" : "admin.installation.timezoneDescription")}</p></div>
    <form ref={formRef} className="space-y-4" aria-busy={loading || pending} onSubmit={event => { event.preventDefault(); void save(); }}>
      {loading ? <FrameLoading inline label={t("jobs.common.loading")} /> : null}
      {payload && kind === "publish-origins" ? <div className="space-y-2">
        <SettingsMultilineField textareaRef={fieldRef as React.RefObject<HTMLTextAreaElement>} label={title} labelHidden rows={4} placeholder="https://pages.example.test" value={fields[0] ?? ""} onChange={value => edit(0, value)} disabled={pending} ariaInvalid={Boolean(fieldErrors[0]?.length)} ariaDescribedBy={fieldErrors[0]?.length ? errorId(0) : undefined} />
        {errorMessage(0)}
      </div> : null}
      {payload && kind === "skill-catalogs" ? ["skillId", "domainId"].map((key, index) => <div className="space-y-2" key={key}>
        <SettingsField label={t(`admin.installation.${key}`)}>
          <Input ref={index === 0 ? fieldRef as React.RefObject<HTMLInputElement> : domainRef} aria-label={t(`admin.installation.${key}`)} placeholder="11111111-1111-4111-8111-111111111111" value={fields[index] ?? ""} onChange={event => edit(index, event.target.value)} disabled={pending} aria-invalid={Boolean(fieldErrors[index]?.length)} aria-describedby={fieldErrors[index]?.length ? errorId(index) : undefined} />
        </SettingsField>
        {errorMessage(index)}
      </div>) : null}
      {payload && kind === "system-timezone" ? <div className="space-y-2">
        <SettingsField label={title} hideLabel>
          <Input ref={fieldRef as React.RefObject<HTMLInputElement>} aria-label={title} placeholder="America/New_York" value={fields[0] ?? ""} onChange={event => edit(0, event.target.value)} disabled={pending} aria-invalid={Boolean(fieldErrors[0]?.length)} aria-describedby={fieldErrors[0]?.length ? errorId(0) : undefined} />
        </SettingsField>
        {errorMessage(0)}
        {payload.value === null ? <p className="text-sm text-foreground">{t("admin.installation.timezoneDefault")}</p> : null}
      </div> : null}
      {conflict ? <p role="alert" data-v3-selectable-content="true" className="text-destructive-foreground">{t("jobs.common.conflict")}</p> : null}
      {error ? <p role="alert" data-v3-selectable-content="true" className="text-destructive-foreground break-words">{error}</p> : null}
      {saved ? <p role="status">{t("jobs.common.saved")}</p> : null}
      {loaded ? <div className="flex flex-wrap justify-end gap-2">
        <Button ref={reloadRef} type="button" size="sm" variant="outline" className={busyButtonClassName} aria-disabled={loading || pending || undefined} onClick={() => { if (!loading && !pending) { focusIndex.current = 0; focusAfter("field"); void load(); } }}>{t("jobs.common.reload")}</Button>
        {payload ? <Button ref={saveRef} type="submit" size="sm" className={busyButtonClassName} disabled={!pending && (!changed || conflict)} aria-disabled={pending || undefined}>{pending ? t("jobs.common.saving") : t("jobs.common.save")}</Button> : null}
      </div> : null}
    </form>
  </section>;
}
