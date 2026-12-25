import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle, FrameLoading } from "@seosoyoung/soul-ui";
import "./owned-agents.css";

interface ConnectedApp {
  id: string;
  name: string;
  connectedAt: string;
  expiresAt: string;
}

const endpoint = "/api/oauth/connected-apps";
const guide = "https://github.com/eiaserinnys/soulstream/blob/main/docs/guide/agents-and-tools.md#connected-apps";

export function ConnectedAppsTab({ request = fetch }: { request?: typeof fetch }) {
  const { t, i18n } = useTranslation();
  const [apps, setApps] = useState<ConnectedApp[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState<ConnectedApp | null>(null);
  const [busy, setBusy] = useState(false);
  const [disconnectError, setDisconnectError] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const description = useRef<HTMLParagraphElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  const load = useCallback(async (signal: AbortSignal) => {
    try {
      const response = await request(endpoint, { signal });
      if (!response.ok) throw new Error("Connected apps request failed");
      const result: { apps: ConnectedApp[] } = await response.json();
      if (signal.aborted) return;
      setApps(result.apps);
      setState("ready");
    } catch {
      if (!signal.aborted) setState("error");
    }
  }, [request]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, revision]);

  async function disconnect() {
    if (!selected || busy) return;
    setBusy(true);
    setDisconnectError(false);
    try {
      const response = await request(`${endpoint}/${encodeURIComponent(selected.id)}`, { method: "DELETE" });
      if (!response.ok && response.status !== 404) throw new Error("Disconnect failed");
      trigger.current = null;
      setApps(current => current.filter(app => app.id !== selected.id));
      setSelected(null);
    } catch {
      setDisconnectError(true);
    } finally {
      setBusy(false);
    }
  }

  function date(value: string) {
    return new Date(value).toLocaleString(i18n.language, { dateStyle: "medium", timeStyle: "short" });
  }

  return <div className="owned-agents">
    <p ref={description} tabIndex={-1}>{t("settings.connectedApps.nameSource")}</p>
    {state === "loading" && <FrameLoading inline label={t("settings.connectedApps.loading")} />}
    {state === "error" && <div role="alert">
      <p className="text-destructive-foreground">{t("settings.connectedApps.loadError")}</p>
      <Button variant="outline" onClick={() => { setState("loading"); setRevision(value => value + 1); }}>{t("settings.connectedApps.retry")}</Button>
    </div>}
    {state === "ready" && apps.length === 0 && <p>{t("settings.connectedApps.empty")} <a className="underline" href={guide} target="_blank" rel="noreferrer">{t("settings.connectedApps.guide")}</a></p>}
    {apps.map(app => <div key={app.id} className="owned-agents-block">
      <div className="owned-agents-key-row">
        <div>
          <p className="owned-agents-token" data-v3-selectable-content="true">{app.name}</p>
          <p className="owned-agents-meta">{t("settings.connectedApps.connected", { date: date(app.connectedAt) })}</p>
          <p className="owned-agents-meta">{t("settings.connectedApps.expires", { date: date(app.expiresAt) })}</p>
        </div>
        <Button variant="outline" aria-label={t("settings.connectedApps.disconnectNamed", { name: app.name })}
          onClick={event => { trigger.current = event.currentTarget; setDisconnectError(false); setSelected(app); }}>
          {t("settings.connectedApps.disconnect")}
        </Button>
      </div>
    </div>)}
    <Dialog open={selected !== null} onOpenChange={open => { if (!open && !busy) setSelected(null); }}>
      <DialogPopup className="approved-dialog" initialFocus={cancel} finalFocus={() => trigger.current ?? description.current} closeProps={{ disabled: busy }}>
        <DialogHeader>
          <DialogTitle>{t("settings.connectedApps.confirmTitle")}</DialogTitle>
          <DialogDescription className="owned-agents-token">{t("settings.connectedApps.confirmBody", { name: selected?.name })}</DialogDescription>
        </DialogHeader>
        {disconnectError && <DialogPanel><p role="alert" className="text-destructive-foreground">{t("settings.connectedApps.disconnectError")}</p></DialogPanel>}
        <DialogFooter>
          <Button ref={cancel} variant="outline" disabled={busy} onClick={() => setSelected(null)}>{t("settings.connectedApps.cancel")}</Button>
          <Button variant="destructive" disabled={busy} onClick={() => void disconnect()}>{t("settings.connectedApps.disconnect")}</Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  </div>;
}
