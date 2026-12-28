import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Dialog, DialogPopup, DialogTitle, DialogHeader, DialogDescription,
  DialogFooter, DialogPanel, Button, Switch, FrameLoading,
} from "@seosoyoung/soul-ui";

type State = {
  enabled: boolean;
  version: number;
  people: {id: string; email: string; displayName: string | null; homeFolderId: string | null; mainPasId: string | null}[];
};
const endpoint = "/api/admin/multi-user";

export function MultiUserSection({request, onSaved}: {request: typeof fetch; onSaved?: (enabled: boolean) => void}) {
  const { t } = useTranslation();
  const [data, setData] = useState<State>();
  const [attempt, retry] = useState(0);
  const [target, setTarget] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    void request(endpoint, {signal: controller.signal}).then(async response => {
      if (!response.ok) throw new Error();
      const state: State = await response.json();
      if (!Array.isArray(state.people) || typeof state.enabled !== "boolean" || !Number.isInteger(state.version)) throw new Error();
      if (!controller.signal.aborted) setData(state);
    }).catch(() => { if (!controller.signal.aborted) setError(t("admin.multi.failed")); });
    return () => controller.abort();
  }, [request, attempt, t]);

  async function save(enabled: boolean) {
    if (busy || !data) return;
    setBusy(true);
    setError("");
    try {
      const response = await request(endpoint, {method:"PUT", headers:{"Content-Type":"application/json"},
        body: JSON.stringify({enabled, expectedVersion: data.version})});
      const result = await response.json();
      if (!response.ok) {
        if (result.code === "VERSION_CONFLICT") {
          setError(t("admin.multi.conflict"));
          const latest = await request(endpoint);
          if (latest.ok) {
            const current = await latest.json();
            setData(current);
            onSaved?.(current.enabled);
            setTarget(null);
          }
        } else setError(result.code === "LEGACY_SERVICE_ACCESS_ENABLED" ? t("admin.multi.legacy")
          : result.code === "PERSON_REQUIRED" ? t("admin.multi.person") : t("admin.multi.failed"));
        return;
      }
      setData(result);
      onSaved?.(result.enabled);
      setTarget(null);
    } catch {
      setError(t("admin.multi.failed"));
    } finally {
      setBusy(false);
    }
  }

  if (!data) return error ? <div role="alert">{error} <Button onClick={() => retry(attempt+1)}>{t("admin.users.retry")}</Button></div>
    : <FrameLoading inline label={t("jobs.common.loading")} />;
  const missing = data.people.filter(person => !person.homeFolderId);
  const failure = error && <p role="alert" className="text-sm text-destructive-foreground">{error}</p>;
  return <section className="min-w-0 space-y-2 rounded-floor border border-border p-3 text-sm" data-v3-selectable-content="true">
    <div className="flex items-center justify-between gap-2">
      <h3 className="font-semibold" id="multi-user-label">{t("admin.multi.title")}</h3>
      <Switch ref={trigger} aria-labelledby="multi-user-label" checked={data.enabled} disabled={busy}
        onCheckedChange={value => { setError(""); setTarget(value); }}/>
    </div>
    {data.enabled && <>
      <p>{t("admin.multi.counts", {total:data.people.length, homes:data.people.length-missing.length,
        assistants:data.people.filter(person => person.mainPasId).length})}</p>
      {missing.length > 0 && <div className="space-y-2">
        <p>{t("admin.multi.missing")}</p>
        <ul>{missing.map(person => <li key={person.id} className="[overflow-wrap:anywhere]">{person.displayName || person.email}</li>)}</ul>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void save(true)}>{t("persistent.retry")}</Button>
      </div>}
    </>}
    {target === null && failure}
    <Dialog open={target !== null} onOpenChange={open => { if (!open && !busy) { setTarget(null); setError(""); } }}>
      <DialogPopup role="alertdialog" showCloseButton={false} finalFocus={trigger}>
        <DialogHeader>
          <DialogTitle>{t("admin.multi.title")}</DialogTitle>
        </DialogHeader>
        <DialogPanel className="space-y-2" data-v3-selectable-content="true">
          <DialogDescription>{target ? t("admin.multi.enable") : t("admin.multi.disable")}</DialogDescription>
          {failure}
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => { setTarget(null); setError(""); }}>{t("admin.multi.cancel")}</Button>
          <Button disabled={busy} onClick={() => target !== null && void save(target)}>
            {error ? t("persistent.retry") : target ? t("admin.multi.on") : t("admin.multi.off")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  </section>;
}
