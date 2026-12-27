import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@seosoyoung/soul-ui";

const path = "/api/admin/atom/person-keys";
const reasons = ["disconnected", "server_changed", "no_link", "atom_person_off", "person_off", "duplicate", "not_admin_off"];
type Row = { user_id: string; name: string; updated_at: string; state: string };

export function AtomPersonalKeys({ request, connection }: { request: typeof fetch; connection: string }) {
  const { t } = useTranslation();
  const tr = (key: string) => t("settings.atom.personal." + key);
  const [rows, setRows] = useState<Row[] | null>();
  const [revision, setRevision] = useState(0);
  const [actions, setActions] = useState<Record<string, string>>({});

  function reload() {
    setRows(undefined);
    setRevision(value => value + 1);
  }

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        const response = await request(path, { signal });
        if (!response.ok) throw Error();
        const data: Row[] = await response.json();
        if (!Array.isArray(data)) throw Error();
        if (!signal.aborted) setRows(data.sort((a, b) => Number(b.state === "admin_off") - Number(a.state === "admin_off")));
      } catch {
        if (!signal.aborted) setRows(null);
      }
    }
    void load();
    return () => controller.abort();
  }, [request, revision]);

  async function reissue(id: string) {
    const mark = (value: string) => setActions(previous => ({ ...previous, [id]: value }));
    mark("busy");
    try {
      const response = await request(path + "/" + encodeURIComponent(id) + "/reissue", { method: "POST" });
      if (response.status === 200 && (await response.json()).result === true) {
        mark("");
        reload();
        return;
      }
      const reason = response.status === 409 && (await response.json()).reason;
      mark(reasons.includes(reason) ? reason : "unavailable");
    } catch {
      mark("unavailable");
    }
  }

  return <section className="space-y-2" aria-label={tr("title")}>
    <h3 className="font-semibold">{tr("title")}</h3>
    <p>{tr("intro")}</p>
    {rows === undefined && <p role="status">{t("settings.atom.loading")}</p>}
    {rows === null && <>
      <p role="alert" className="text-destructive-foreground">{tr("failed")}</p>
      <Button onClick={reload}>{t("settings.atom.retry")}</Button>
    </>}
    {rows?.length === 0 && <p>{tr("empty")}</p>}
    {connection !== "connected" && rows?.some(row => row.state === "admin_off") && <p>{tr("hint." + connection)}</p>}
    {rows && rows.length > 0 && <ul className="space-y-2">
      {rows.map(row => {
        const stopped = row.state === "admin_off";
        const action = actions[row.user_id];
        return <li key={row.user_id} className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-0 grow basis-64 break-words">
              <div className="font-medium">{row.name}</div>
              <p>{tr("state." + row.state)}</p>
              {stopped && <p>{tr("changed")} <time dateTime={row.updated_at}>{new Date(row.updated_at).toLocaleString()}</time></p>}
            </div>
            {stopped && <Button variant="outline" disabled={connection !== "connected" || action === "busy"}
              onClick={() => void reissue(row.user_id)}>{tr(action === "busy" ? "busy" : "make")}</Button>}
          </div>
          {stopped && action && action !== "busy" && <p role="alert" className="text-destructive-foreground">
            {tr("error." + action)} {action === "not_admin_off" && <Button onClick={reload}>{t("settings.atom.retry")}</Button>}
          </p>}
        </li>;
      })}
    </ul>}
  </section>;
}
