import { loadAtomPublicUrl } from "../../../../packages/soul-ui/src/hooks/useAtomPublicUrl";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FrameLoading } from "../../../../packages/soul-ui/src/components/FrameLoading";
import { Button } from "../../../../packages/soul-ui/src/components/ui/button";
import { Input, inputControlClassName, inputFieldClassName } from "../../../../packages/soul-ui/src/components/ui/input";
import { readServerError, ServerHttpError } from "../../../../packages/soul-ui/src/lib/server-http-error";
import { busyButtonClassName } from "../config/busy-button";
import { useRequestFocus } from "../node-placement/useRequestFocus";

type Kind = "publish-origins" | "skill-catalogs";
type Value = { origins: string[] } | { skillCatalogNodeId: string | null; domainCatalogNodeId: string | null };
type Payload = { value: Value | null; version: number };
const toFields = (kind: Kind, value: Value | null): string[] => kind === "publish-origins"
  ? [(value && "origins" in value ? value.origins : []).join("\n")]
  : [value && "skillCatalogNodeId" in value ? value.skillCatalogNodeId ?? "" : "", value && "domainCatalogNodeId" in value ? value.domainCatalogNodeId ?? "" : ""];

export function InstallationSettingsTab({ request = fetch }: { request?: typeof fetch }) {
  return <div className="space-y-8" data-testid="installation-settings-tab">
    <InstallationSection kind="publish-origins" request={request} />
    <InstallationSection kind="skill-catalogs" request={request} />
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
  const [conflict, setConflict] = useState(false);
  const [saved, setSaved] = useState(false);
  const fieldRef = useRef<HTMLTextAreaElement | HTMLInputElement>(null);
  const reloadRef = useRef<HTMLButtonElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const focusAfter = useRequestFocus({ busy: loading || pending, field: fieldRef, reload: reloadRef, save: saveRef, form: formRef });
  const title = t(kind === "publish-origins" ? "admin.installation.originsTitle" : "admin.installation.catalogsTitle");
  const endpoint = `/api/admin/settings/${kind}`;
  async function send(init: RequestInit = {}): Promise<Payload> {
    const response = await request(endpoint, { credentials: "same-origin", ...init });
    if (!response.ok) throw new ServerHttpError(response.status, readServerError(await response.json().catch(() => null)));
    return await response.json() as Payload;
  }
  async function load() {
    setLoading(true); setPayload(null); setError(null); setConflict(false); setSaved(false);
    try { const next = await send(); setPayload(next); setFields(toFields(kind, next.value)); }
    catch (caught) { setError(caught instanceof ServerHttpError ? caught.failure.message ?? t("admin.installation.loadError") : t("admin.installation.loadError")); }
    finally { setLoading(false); setLoaded(true); }
  }
  useEffect(() => { void load(); }, [request]);
  const changed = Boolean(payload && JSON.stringify(fields) !== JSON.stringify(toFields(kind, payload.value)));
  async function save() {
    if (!payload || !changed || pending || conflict) return;
    const value: Value = kind === "publish-origins" ? { origins: fields[0].split("\n").map(line => line.trim()).filter(Boolean) }
      : { skillCatalogNodeId: fields[0].trim() || null, domainCatalogNodeId: fields[1].trim() || null };
    setPending(true); setError(null); setSaved(false);
    let focus: "field" | "reload" = "field";
    try {
      const next = await send({ method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ value, expectedVersion: payload.version }) });
      setPayload(next); setFields(toFields(kind, next.value)); setSaved(true);
      if (kind === "publish-origins") void loadAtomPublicUrl();
    } catch (caught) {
      if (caught instanceof ServerHttpError && caught.status === 409) { setConflict(true); focus = "reload"; }
      else setError(caught instanceof ServerHttpError && caught.status === 422 ? t("admin.installation.invalid") : t("admin.installation.saveError"));
    } finally { setPending(false); focusAfter(focus); }
  }
  const edit = (index: number, value: string) => { setFields(previous => previous.map((item, i) => i === index ? value : item)); setError(null); setSaved(false); };
  return <section className="space-y-4" aria-label={title}>
    <div className="space-y-1"><h3 className="font-semibold">{title}</h3>
      <p className="text-sm text-muted-foreground">{t(kind === "publish-origins" ? "admin.installation.originsDescription" : "admin.installation.catalogsDescription")}</p></div>
    <form ref={formRef} className="space-y-4" aria-busy={loading || pending} onSubmit={event => { event.preventDefault(); void save(); }}>
      {loading ? <FrameLoading inline label={t("jobs.common.loading")} /> : null}
      {payload && kind === "publish-origins" ? <span className={inputControlClassName} data-slot="input-control"><textarea ref={fieldRef as React.RefObject<HTMLTextAreaElement>} className={`${inputFieldClassName} block resize-none py-2`} rows={4} aria-label={title} value={fields[0] ?? ""} onChange={event => edit(0, event.target.value)} disabled={pending} /></span> : null}
      {payload && kind === "skill-catalogs" ? ["skillId", "domainId"].map((key, index) => <div className="space-y-2" key={key}>
        <label htmlFor={`${fieldId}-${index}`}>{t(`admin.installation.${key}`)}</label>
        <Input id={`${fieldId}-${index}`} ref={index === 0 ? fieldRef as React.RefObject<HTMLInputElement> : undefined} value={fields[index] ?? ""} onChange={event => edit(index, event.target.value)} disabled={pending} />
      </div>) : null}
      {conflict ? <p role="alert" className="text-destructive-foreground">{t("jobs.common.conflict")}</p> : null}
      {error ? <p role="alert" data-v3-selectable-content="true" className="text-destructive-foreground break-words">{error}</p> : null}
      {saved ? <p role="status">{t("jobs.common.saved")}</p> : null}
      {loaded ? <div className="flex flex-wrap justify-end gap-2">
        <Button ref={reloadRef} type="button" size="sm" variant="outline" className={busyButtonClassName} aria-disabled={loading || pending || undefined} onClick={() => { if (!loading && !pending) { focusAfter("field"); void load(); } }}>{t("jobs.common.reload")}</Button>
        {payload ? <Button ref={saveRef} type="submit" size="sm" className={busyButtonClassName} disabled={!pending && (!changed || conflict)} aria-disabled={pending || undefined}>{pending ? t("jobs.common.saving") : t("jobs.common.save")}</Button> : null}
      </div> : null}
    </form>
  </section>;
}
