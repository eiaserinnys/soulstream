import { useEffect, useLayoutEffect, useRef, useState } from "react";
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

  const section = useRef<HTMLElement>(null);
  const restoreId = useRef<string | undefined>(undefined);

  function reload() {
    // Move focus before removing the active row or retry button.
    const active = document.activeElement;
    if (section.current?.contains(active)) {
      const row = active?.closest<HTMLElement>("[data-person-id]");
      if (row) restoreId.current = row.dataset.personId;
      section.current.focus({ preventScroll: true });
    }
    setRows(undefined);
    setRevision(value => value + 1);
  }

  useLayoutEffect(() => {
    if (!rows || !restoreId.current) return;
    const id = restoreId.current;
    restoreId.current = undefined;
    // Respect keyboard navigation away from the section during the request.
    if (document.activeElement !== section.current) return;
    const items = section.current?.querySelectorAll<HTMLElement>("[data-person-id]");
    Array.from(items ?? []).find(item => item.dataset.personId === id)?.querySelector("button")?.focus();
  }, [rows]);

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
    if (actions[id] === "busy") return;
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

  return <section ref={section} tabIndex={-1} className="space-y-2 outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={tr("title")}>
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
        return <li key={row.user_id} data-person-id={row.user_id} className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-0 grow basis-64 break-words">
              <div className="font-medium">{row.name}</div>
              <p>{tr("state." + row.state)}</p>
              {stopped && <p>{tr("changed")} <time dateTime={row.updated_at}>{new Date(row.updated_at).toLocaleString()}</time></p>}
            </div>
            {stopped && <Button variant="outline" disabled={connection !== "connected"}
              aria-disabled={action === "busy" || undefined} className="aria-disabled:cursor-wait aria-disabled:opacity-64"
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
