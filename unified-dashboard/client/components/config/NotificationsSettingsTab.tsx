import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, FrameLoading, Switch, readNotificationDevice, writeNotificationDevice } from "@seosoyoung/soul-ui";

const endpoint = "/api/user/preferences/notifications";
const groups = {
  shared: ["need_to_intervene", "ready_for_review", "errors_and_auth", "session_complete"],
  browserOnly: ["activity_updates"],
} as const;
type Preferences = { categories: Record<(typeof groups)[keyof typeof groups][number], boolean>; mutedFolderIds: string[] };
type Folder = { id: string; name: string };

function Toggle({ label, checked, disabled, failed, change }: {
  label: string; checked: boolean; disabled: boolean; failed?: boolean; change(value: boolean): void;
}) {
  const id = useId();
  const { t } = useTranslation();
  return <div className="text-sm">
    <label className="flex select-none items-center justify-between gap-4">
      <span id={id} className="min-w-0 break-words">{label}</span>
      <Switch aria-labelledby={id} checked={checked} disabled={disabled} onCheckedChange={change} />
    </label>
    {failed && <p role="alert">{t("settings.notifications.saveError")}</p>}
  </div>;
}

function permission() {
  return typeof Notification === "undefined" ? "unsupported" : Notification.permission;
}

function BrowserControls({ email }: { email: string }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState(permission);
  const [device, setDevice] = useState(() => readNotificationDevice(email));
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const refresh = () => {
      setStatus(permission());
      setDevice(readNotificationDevice(email));
    };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [email]);

  function save(next: typeof device) {
    try {
      writeNotificationDevice(email, next);
      setDevice(next);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }

  async function act() {
    setFailed(false);
    try {
      if (status === "default") setStatus(await Notification.requestPermission());
      else new Notification(t("settings.notifications.testTitle"), { silent: device.silent });
    } catch {
      setFailed(true);
    }
  }

  return <section className="space-y-4 text-sm">
    <h3 className="font-semibold">{t("settings.notifications.browser")}</h3>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-muted-foreground">{t(`settings.notifications.${status}`)}</span>
      {(status === "default" || status === "granted") &&
        <Button type="button" variant="outline" disabled={status === "granted" && !device.browserEnabled} onClick={act}>
          {t(status === "default" ? "settings.notifications.allow" : "settings.notifications.test")}
        </Button>}
    </div>
    {status !== "unsupported" && <>
      <Toggle label={t("settings.notifications.enabled")} checked={device.browserEnabled} disabled={false}
        change={browserEnabled => save({ ...device, browserEnabled })} />
      <Toggle label={t("settings.notifications.silent")} checked={device.silent} disabled={!device.browserEnabled}
        change={silent => save({ ...device, silent })} />
    </>}
    {failed && <p role="alert">{t("settings.notifications.deviceError")}</p>}
  </section>;
}

export function NotificationsSettingsTab({ email, request = fetch }: { email: string | null; request?: typeof fetch }) {
  const { t } = useTranslation();
  const [prefs, setPrefs] = useState<Preferences>();
  const [folders, setFolders] = useState<Folder[]>();
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [failedRow, setFailedRow] = useState<string>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load(url: string) {
      const response = await request(url, { signal });
      if (!response.ok) throw Error();
      return response.json();
    }
    setLoadError(false);
    setFailedRow(undefined);
    setPrefs(undefined);
    setFolders(undefined);
    const failed = () => { if (!signal.aborted) setLoadError(true); };
    load(endpoint).then(data => { if (!signal.aborted) setPrefs(data); }).catch(failed);
    load("/api/folders?sessions=false").then(data => { if (!signal.aborted) setFolders(data.folders); }).catch(failed);
    return () => controller.abort();
  }, [request, attempt]);

  async function save(row: string, patch: { categories: Partial<Preferences["categories"]> } | Pick<Preferences, "mutedFolderIds">) {
    if (busy) return;
    setBusy(true);
    setFailedRow(undefined);
    try {
      const response = await request(endpoint, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch),
      });
      if (!response.ok) throw Error();
      setPrefs(await response.json());
    } catch {
      setFailedRow(row);
    } finally {
      setBusy(false);
    }
  }

  return <div className="config-appearance">
    {email && <BrowserControls email={email} />}
    {loadError && <div role="alert" className="space-y-2 text-sm">
      <p>{t("settings.notifications.loadError")}</p>
      <Button type="button" disabled={busy} onClick={() => setAttempt(n => n + 1)}>{t("ui.common.retry")}</Button>
    </div>}
    {!loadError && (!prefs || !folders) && <FrameLoading label={t("settings.notifications.loading")} />}
    {prefs && Object.entries(groups).map(([group, categories]) => <section key={group} className="space-y-4 text-sm">
      <h3 className="font-semibold">{t(`settings.notifications.${group}`)}</h3>
      {categories.map(category => <Toggle key={category} label={t(`settings.notifications.${category}`)}
        checked={prefs.categories[category]} disabled={busy} failed={failedRow === category}
        change={enabled => save(category, { categories: { [category]: enabled } })} />)}
    </section>)}
    {prefs && folders && <section className="space-y-4 text-sm">
      <h3 className="font-semibold">{t("settings.notifications.mute")}</h3>
      {!folders.length && <p className="text-muted-foreground">{t("settings.notifications.empty")}</p>}
      {folders.map(folder => <Toggle key={folder.id} label={folder.name} checked={prefs.mutedFolderIds.includes(folder.id)}
        disabled={busy} failed={failedRow === folder.id} change={mute => save(folder.id, { mutedFolderIds: mute
          ? [...prefs.mutedFolderIds, folder.id] : prefs.mutedFolderIds.filter(id => id !== folder.id) })} />)}
    </section>}
  </div>;
}
