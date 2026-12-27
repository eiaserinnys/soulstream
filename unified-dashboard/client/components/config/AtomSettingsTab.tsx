import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@seosoyoung/soul-ui";
import { inputClassName } from "../AgentAtomContextFields";
import { SettingSelectRow } from "./SettingFieldWidget";
import { AtomPermissionImport } from "./AtomPermissionImport";
import { AtomAutoSyncControl, type AtomAutoSyncStatus } from "./AtomAutoSyncControl";
import { AtomPermissionSync } from "./AtomPermissionSync";
import { AtomPersonalKeys } from "./AtomPersonalKeys";
import { AtomProfileKeys, type AtomGroup, type AtomPerson, type AtomProfile } from "./AtomProfileKeys";

const path = "/api/admin/atom";
type Branch = { id: string; title: string; hasChildren: boolean };
type Mapping = { branchId: string; branchTitle: string; folderId: string };
type Connection = {
  enabled: boolean;
  version: number | null;
  state: "disconnected" | "connected" | "unavailable" | "server_changed";
  issuer?: "none" | "same" | "different";
  folders?: { id: string; name: string }[];
  mappings?: Mapping[];
  importDecision?: "imported" | "skipped" | null;
  handoverPending?: boolean;
  lastSyncAt?: string | null;
  autoSync?: AtomAutoSyncStatus | null;
  profiles?: AtomProfile[];
  people?: AtomPerson[];
  groups?: AtomGroup[];
};

export function AtomSettingsTab({ request = fetch }: { request?: typeof fetch }) {
  const { t } = useTranslation();
  const [connection, setConnection] = useState<Connection>();
  const [emptyImport, setEmptyImport] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [folderId, setFolderId] = useState("");
  const [branchId, setBranchId] = useState("");
  const [parents, setParents] = useState<Branch[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [branchStatus, setBranchStatus] = useState<"loading" | "error" | "ready">("loading");
  const [branchRetry, setBranchRetry] = useState(0);
  const [editing, setEditing] = useState<string>();
  const [replacingKey, setReplacingKey] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [syncViewVersion, setSyncViewVersion] = useState<number | null>(null);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await request(path, { signal });
      if (!response.ok) throw new Error();
      const data: Connection = await response.json();
      if (!signal?.aborted) {
        setConnection(data);
        setSyncViewVersion(data.version);
      }
    } catch {
      if (!signal?.aborted) setError("load");
    }
  }, [request]);

  /** Refresh mutation data after sync while keeping the result on screen. */
  async function refreshProfiles() {
    const response = await request(path).catch(() => undefined);
    if (!response?.ok) return;
    const { version, handoverPending, profiles, autoSync, lastSyncAt }: Connection = await response.json();
    setConnection(current => current && { ...current, version, handoverPending, profiles, autoSync, lastSyncAt });
  }

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [refresh]);

  const available = connection?.state === "connected";
  const version = connection?.version ?? null;
  const parent = parents.at(-1);

  useEffect(() => {
    if (!connection?.autoSync?.enabled) return;
    const controller = new AbortController();
    const timer = setInterval(async () => {
      const response = await request(path + "/auto-sync", { signal: controller.signal }).catch(() => undefined);
      if (!response?.ok || controller.signal.aborted) return;
      const autoSync: AtomAutoSyncStatus | null = await response.json().catch(() => null);
      if (!autoSync || controller.signal.aborted) return;
      setConnection(current => current && { ...current, autoSync, lastSyncAt: autoSync.lastSyncAt });
    }, 15_000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [request, connection?.autoSync?.enabled]);

  useEffect(() => {
    if (!available) return;
    const controller = new AbortController();
    setBranchStatus("loading");
    setBranches([]);
    const query = parent ? `?parent=${encodeURIComponent(parent.id)}` : "";
    void (async () => {
      try {
        const response = await request(path + "/branches" + query, { signal: controller.signal });
        if (!response.ok) throw new Error();
        const data: Branch[] = await response.json();
        if (!controller.signal.aborted) {
          setBranches(data);
          setBranchStatus("ready");
        }
      } catch {
        if (!controller.signal.aborted) setBranchStatus("error");
      }
    })();
    return () => controller.abort();
  }, [available, version, parent, branchRetry, request]);

  async function mutate(endpoint: string, method: string, fields = {}) {
    if (!connection || busy) return false;
    setBusy(true);
    setError("");
    try {
      const response = await request(path + endpoint, {
        method, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version: connection.version, ...fields }),
      });
      if (!response.ok) {
        const { code } = await response.json();
        const known = ["refused", "unavailable", "stale_version", "folder_missing", "branch_missing", "branch_taken", "mapping_missing", "profile_missing", "follow_missing", "sync_required", "no_mappings"];
        setError(known.includes(code) ? code : "save");
        if (response.status === 409) await refresh();
        return false;
      }
      await refresh();
      return true;
    } catch {
      setError("save");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function saveKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const key = new FormData(event.currentTarget).get("atomKey");
    event.currentTarget.reset();
    if (await mutate("/connection", "PUT", { key })) {
      resetMapping();
      setReplacingKey(false);
    }
  }

  function resetMapping() {
    setFolderId("");
    setBranchId("");
    setParents([]);
    setEditing(undefined);
  }

  async function saveMapping(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (selectedBranch && await mutate("/mapping", "PUT", {
      folderId, branchId, ancestorIds: parents.map(({ id }) => id), previousBranchId: editing,
    })) resetMapping();
  }

  const enteringKey = version === null || replacingKey || connection?.state === "server_changed";
  const folders = connection?.folders ?? [];
  const mappings = connection?.mappings ?? [];
  const offlineMapping = !available && connection?.autoSync?.enabled
    ? mappings.find(row => row.branchId === editing) : undefined;
  const selectedBranch = offlineMapping ? { id: offlineMapping.branchId, title: offlineMapping.branchTitle, hasChildren: false }
    : branches.find(branch => branch.id === branchId);
  const taken = new Set(mappings.filter(row => row.branchId !== editing).map(row => row.branchId));
  const state = connection?.enabled ? connection.state : "disabled";

  return <div className="min-w-0 space-y-4">
    <section aria-label={t("settings.atom.connection")}>
      <h3 className="font-semibold">{t("settings.atom.connection")}</h3>
      {error && <p role="alert" className="text-destructive-foreground">{t(`settings.atom.error.${error}`)}</p>}
      {!connection && !error && <p role="status">{t("settings.atom.loading")}</p>}
      {error === "load" && <Button onClick={() => { setError(""); void refresh(); }}>{t("settings.atom.retry")}</Button>}
      {connection && <div className="space-y-2">
        <p role="status">{t(`settings.atom.state.${state}`)}</p>
        {connection.state === "disconnected" && connection.enabled && <>
          <p>{t("settings.atom.intro")}</p>
          <a className="underline" href="https://github.com/eiaserinnys/soulstream/blob/main/docs/guide/configuration.md#connect-an-existing-atom-installation">{t("settings.atom.guide")}</a>
        </>}
        {connection.issuer && connection.issuer !== "same" && <p>{t(`settings.atom.issuer.${connection.issuer}`)}</p>}
        {connection.enabled && enteringKey && <form className="space-y-2" onSubmit={saveKey}>
          {connection.state === "server_changed" && <p>{t("settings.atom.serverChangedDetail")}</p>}
          <SettingSelectRow label={t("settings.atom.key")}>{id =>
            <input id={id} name="atomKey" type="password" autoComplete="off" required autoFocus={replacingKey} maxLength={1024} className={inputClassName} />
          }</SettingSelectRow>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy}>{t(version === null ? "settings.atom.connect" : "settings.atom.replace")}</Button>
            {replacingKey && <Button type="button" variant="outline" onClick={() => setReplacingKey(false)}>{t("settings.atom.cancel")}</Button>}
          </div>
        </form>}
        <div className="flex flex-wrap gap-2">
        {connection.enabled && !enteringKey &&
          <Button variant="outline" disabled={busy} onClick={() => setReplacingKey(true)}>{t("settings.atom.replaceAction")}</Button>}
        {version !== null && (!confirmDisconnect ?
          <Button variant="outline" disabled={busy} onClick={() => setConfirmDisconnect(true)}>{t("settings.atom.disconnect")}</Button> :
          <div className="space-y-2">
            <p>{t("settings.atom.disconnectDetail")}</p>
            <div className="flex flex-wrap gap-2">
              <Button disabled={busy} onClick={async () => {
                if (await mutate("/connection", "DELETE")) {
                  resetMapping();
                  setReplacingKey(false);
                  setConfirmDisconnect(false);
                }
              }}>{t("settings.atom.disconnect")}</Button>
              <Button variant="outline" disabled={busy} onClick={() => setConfirmDisconnect(false)}>{t("settings.atom.cancel")}</Button>
            </div>
          </div>)}
        {connection.state === "unavailable" &&
          <Button variant="outline" disabled={busy} onClick={() => { setError(""); void refresh(); }}>{t("settings.atom.retry")}</Button>}
        </div>
      </div>}
    </section>
    {(available || mappings.length > 0) && <section className="space-y-2" aria-label={t("settings.atom.mappings")}>
      <h3 className="font-semibold">{t("settings.atom.mappings")}</h3>
      <ul className="space-y-2">
        {mappings.map(row => <li key={row.branchId} className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1 break-words">
            <div>{folders.find(folder => folder.id === row.folderId)?.name ?? t("settings.atom.error.folder_missing")}</div>
            <div>{row.branchTitle}</div>
          </div>
          <Button variant="outline" disabled={busy || (!available && !connection?.autoSync?.enabled)} onClick={() => {
            setEditing(row.branchId);
            setFolderId(row.folderId);
            setBranchId(available ? "" : row.branchId);
            setParents([]);
          }}>{t("settings.atom.change")}</Button>
          <Button variant="outline" disabled={busy} onClick={async () => {
            if (await mutate("/mapping", "DELETE", { branchId: row.branchId }) && editing === row.branchId) resetMapping();
          }}>{t("settings.atom.remove")}</Button>
        </li>)}
      </ul>
      {(available || offlineMapping) && <form className="space-y-2" onSubmit={saveMapping}>
        <SettingSelectRow label={t("settings.atom.folder")}>{id =>
          <select id={id} required value={folderId} onChange={event => setFolderId(event.target.value)} className={inputClassName}>
            <option value="">{t("settings.atom.pickFolder")}</option>
            {folders.map(folder => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
          </select>
        }</SettingSelectRow>
        {!offlineMapping && <SettingSelectRow label={t("settings.atom.branch")}>{id =>
          <select id={id} required disabled={branchStatus !== "ready"} value={branchId} onChange={event => setBranchId(event.target.value)} className={inputClassName}>
            <option value="">{t("settings.atom.pickBranch")}</option>
            {branches.map(branch => <option key={branch.id} value={branch.id} disabled={taken.has(branch.id) && !branch.hasChildren}>
              {taken.has(branch.id) ? t("settings.atom.taken", { title: branch.title }) : branch.title}
            </option>)}
          </select>
        }</SettingSelectRow>}
        {!offlineMapping && branchStatus === "loading" && <p role="status">{t("settings.atom.loading")}</p>}
        {!offlineMapping && branchStatus === "error" && <div className="space-y-2">
          <p role="alert">{t("settings.atom.error.branch_load")}</p>
          <Button type="button" variant="outline" onClick={() => setBranchRetry(value => value + 1)}>{t("settings.atom.retry")}</Button>
        </div>}
        {parent && <p>{parents.map(branch => branch.title).join(" / ")}</p>}
        <div className="flex flex-wrap gap-2">
          {parent && <Button type="button" variant="outline" onClick={() => {
            setBranchId(parent.id);
            setParents(current => current.slice(0, -1));
          }}>{t("settings.atom.parentBranch")}</Button>}
          {selectedBranch?.hasChildren && <Button type="button" variant="outline" onClick={() => {
            setParents(current => [...current, selectedBranch]);
            setBranchId("");
          }}>{t("settings.atom.openBranch")}</Button>}
          <Button type="submit" disabled={busy || !folderId || !selectedBranch || (!offlineMapping && branchStatus !== "ready") || taken.has(branchId)}>
            {t(editing ? "settings.atom.saveMapping" : "settings.atom.addMapping")}
          </Button>
          {editing && <Button type="button" variant="outline" onClick={resetMapping}>{t("settings.atom.cancel")}</Button>}
        </div>
      </form>}
    </section>}
    {connection?.profiles && connection.profiles.length > 0 &&
      <AtomProfileKeys profiles={connection.profiles} people={connection.people} groups={connection.groups}
        busy={busy} save={choice => mutate("/profile-key", "PUT", choice)} />}
    {connection && <AtomPersonalKeys key={state + ":" + version} connection={state} request={request} />}
    {available && connection.issuer === "same" && version !== null && mappings.length > 0 && !enteringKey &&
      connection.importDecision === null && <AtomPermissionImport key={version} request={request} version={version}
        done={async empty => {
          setEmptyImport(Boolean(empty));
          await refresh();
        }} branches={new Map(mappings.map(row => [row.branchId, row.branchTitle]))} />}
    {connection?.enabled && version !== null && !enteringKey && connection.importDecision !== null &&
      <>
        {connection.importDecision && <p role="status">{t("settings.atom.import." +
          (connection.importDecision === "imported" && emptyImport ? "empty" : connection.importDecision))}</p>}
        <AtomPermissionSync key={syncViewVersion} request={request} lastSyncAt={connection.lastSyncAt} allowTakeover={!connection.handoverPending} onApplied={refreshProfiles}>
          <AtomAutoSyncControl status={connection.autoSync} busy={busy} hasMappings={mappings.length > 0}
            onChange={enabled => void mutate("/auto-sync", "PUT", { enabled })} />
        </AtomPermissionSync>
      </>}
  </div>;
}
