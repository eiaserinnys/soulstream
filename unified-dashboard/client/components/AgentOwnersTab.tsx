import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Button, Dialog, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle,
  FrameLoading, Select, SelectItem, SelectPopup, SelectTrigger, SelectValue,
} from "@seosoyoung/soul-ui";
import { busyButtonClassName } from "./config/busy-button";
import { V3ErrorNotice } from "../v3/V3ErrorNotice";

type Agent = {
  id: string;
  kind: "profile" | "persistent_session";
  name: string;
  owner_user_id: string | null;
  owner_display_name: string | null;
  owner_disabled_at: string | null;
  version: number | null;
};
type AgentOwners = {
  agents: Agent[];
  users: { id: string; display_name: string | null; email: string }[];
};

type Person = { id: string; email: string; disabled: boolean };
type Handover = {
  id: string; user_id: string; email: string; display_name: string | null;
  started_at: string; ended_at: string | null; atom_state: string; atom_branches_pending: boolean;
};
type Decision = "given" | "kept" | "deleted";
type Item = {
  readers?: { name: string; folders: string[] }[];
  id: string; handover_id: string; kind: string; title: string; place: string;
  suggested_user_id: string | null; maker: string; made_via: string | null;
  decision: Decision | null; given_to_user_id: string | null; decided_by: string | null;
  decided_at: string | null; atom_follows_leaver: boolean; still_theirs: boolean; revision: string | null;
};
type Result = AgentOwners & { people: Person[]; handovers: Handover[]; items: Item[] };
const handoversPath = "/api/admin/handovers";
const transferable = ["home", "agent_profile", "persistent_session", "recurring_job", "card", "atom_branch"];
const branchErrors = new Map([
  ["person_off", "personOff"],
  ["no_account", "noAccount"],
  ["atom_write_required", "writeRequired"],
  ["recipient_branch_shared", "shared"],
  ["item_changed", "branchChanged"],
  ["instruction_key_required", "instructionKey"],
  ["parent_readable", "privacy"],
  ["privacy_unknown", "privacy"],
  ["parent_moved", "moved"],
  ["branch_moved", "moved"],
  ["branch_mapped", "mapped"],
  ["atom_refused", "refused"],
  ["disconnected", "offline"],
  ["unavailable", "offline"],
]);
const path = "/api/admin/agent-owners";

export function AgentOwnersTab({ request = fetch, onAtom }: { onAtom?: () => void; request?: typeof fetch }) {
  const { t, i18n } = useTranslation();
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Result | "error" | null>(null);
  const [action, setAction] = useState<{item: Item; decision: Decision} | null>(null);
  const [agent, setAgent] = useState<Agent | null>(null);
  const [recipient, setRecipient] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [accessError, setAccessError] = useState("");
  const [checking, setChecking] = useState<string | null>(null);
  const [checkFailed, setCheckFailed] = useState<string | null>(null);
  const select = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);

  useEffect(() => { list.current?.focus(); }, []);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        async function get(url: string) {
          const response = await request(url, { signal: controller.signal });
          if (!response.ok) throw new Error();
          return response.json();
        }
        const [owners, history, directory] = await Promise.all([
          get(path), get(handoversPath), get("/api/admin/users"),
        ]);
        if (!controller.signal.aborted) setResult({
          ...owners, ...history, people: directory.users,
          agents: owners.agents.filter((row: Agent) => !row.owner_user_id),
        });
      } catch {
        if (!controller.signal.aborted) setResult("error");
      }
    }
    void load();
    return () => controller.abort();
  }, [request, attempt]);

  const recipients = result && result !== "error" ? result.users.map(user => ({
    value: user.id,
    label: user.display_name ? user.display_name + " (" + user.email + ")" : user.email,
  })) : [];

  function reload() {
    setResult(null);
    setAttempt(previous => previous + 1);
  }

  const label = (key: string) => t("admin.handover." + key);
  const data = result && result !== "error" ? result : null;
  const unlisted = data?.people.filter(person => person.disabled &&
    !data.handovers.some(row => !row.ended_at && row.user_id === person.id)) ?? [];
  const person = (id: string | null) => data?.people.find(user => user.id === id)?.email ?? id;
  const give = agent !== null || action?.decision === "given";

  const branch = action?.item.kind === "atom_branch";
  const changedRow = error === "branchChanged" ? data?.handovers.find(row => row.id === action?.item.handover_id) : undefined;

  function refreshList() {
    returnFocus.current = list.current;
    setAgent(null);
    setAction(null);
    setError(null);
    reload();
  }

  async function checkAtom(row: Handover, button: HTMLButtonElement) {
    if (busy || !data) return;
    setBusy(true);
    setChecking(row.id);
    setCheckFailed(null);
    try {
      const response = await request(handoversPath, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: row.user_id }),
      });
      if (response.status === 409) {
        if (!action) list.current?.focus();
        return refreshList();
      }
      if (!response.ok) throw new Error();
      const history = await request(handoversPath);
      if (!history.ok) throw new Error();
      const updated = await history.json();
      setResult({ ...data, ...updated });
      if (action) {
        returnFocus.current = list.current;
        setAction(null);
        setError(null);
      } else {
        const details = button.closest("details");
        requestAnimationFrame(() => {
          if (!button.isConnected || !details?.open) {
            const summary = details?.querySelector("summary");
            (summary?.isConnected ? summary : list.current)?.focus();
          }
        });
      }
    } catch {
      setCheckFailed(row.id);
    } finally {
      setChecking(null);
      setBusy(false);
    }
  }

  function checkButton(row: Handover, inDialog = false) {
    return <>
      <Button autoFocus={inDialog} size="sm" variant="outline" className={busyButtonClassName}
        aria-disabled={busy || undefined} aria-busy={checking === row.id}
        onClick={event => checkAtom(row, event.currentTarget)}>
        {label(checking === row.id ? "checkingAtom" : "checkAtom")}
      </Button>
      {checkFailed === row.id && inDialog === !!action && <V3ErrorNotice message={label("checkFailed")} />}
    </>;
  }

  async function submit(userId?: string) {
    if (busy || (!action && !userId)) return;
    if (userId) list.current?.focus();
    setBusy(true);
    setError(null);
    try {
      const response = await request(handoversPath + (action ? "/decide" : ""), {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(action ? {
          item_id: action.item.id, revision: action.item.revision, decision: action.decision,
          ...(give ? { owner_user_id: recipient } : {}),
        } : { user_id: userId }),
      });
      if (action?.item.kind === "home" && response.status === 422) {
        const body = await response.json().catch(() => null);
        if (body?.reason === "home_access") {
          setAccessError([
            body.gained.length && label("homeGain") + " " + body.gained.join(", "),
            body.lost.length && label("homeLoss") + " " + body.lost.join(", "),
          ].filter(Boolean).join(" "));
          return setError("home_access");
        }
      }
      if (branch && !response.ok) {
        const body = await response.json().catch(() => null);
        return setError(branchErrors.get(body?.reason) ?? (response.status === 409 ? "changed" : "failed"));
      }
      if (response.status === 409) return setError("changed");
      if (response.status === 422 && give) return setError("denied");
      if (!response.ok) throw new Error();
      returnFocus.current = list.current;
      setAction(null);
      reload();
    } catch {
      setError("failed");
    } finally {
      setBusy(false);
    }
  }

  async function handOver() {
    if (agent === null || recipient === null || busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await request(path + "/hand-over", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: agent.id,
          kind: agent.kind,
          owner_user_id: recipient,
          ...(agent.kind === "profile" ? { expected_version: agent.version } : {}),
        }),
      });
      if (response.status === 409 || response.status === 422) {
        setError("changed");
        return;
      }
      if (!response.ok) throw new Error();
      returnFocus.current = list.current;
      setAgent(null);
      setResult(previous => previous && previous !== "error" ? {
        ...previous,
        agents: previous.agents.filter(row => row.id !== agent.id || row.kind !== agent.kind),
      } : previous);
    } catch {
      setError("failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div ref={list} tabIndex={0} className="space-y-2 outline-none focus-visible:ring-2 focus-visible:ring-ring">
      {result === null ? <FrameLoading /> : result === "error" ? (
        <>
          <V3ErrorNotice message={label("load")} />
          <Button size="sm" onClick={reload}>{t("admin.contradictions.retry")}</Button>
        </>
      ) : result.agents.length + result.handovers.length + unlisted.length === 0 ? <p>{label("empty")}</p> : (
        <>
          {!action && !agent && error && <>
            <V3ErrorNotice message={label(error)} />
            <Button size="sm" onClick={() => { setError(null); reload(); }}>{t("admin.agentOwners.refresh")}</Button>
          </>}
          {unlisted.map(user => (
            <div key={user.id} className="flex flex-wrap items-center justify-between gap-2 break-all">
              {user.email}
              <Button size="sm" variant="outline" disabled={busy} onClick={() => submit(user.id)}>{label("collect")}</Button>
            </div>
          ))}
          {result.handovers.map(row => {
            const items = result.items.filter(item => item.handover_id === row.id);
            const count = items.filter(item => !item.decision && item.still_theirs).length;
            const atom = row.atom_state === "waiting" || row.atom_state === "manual";
            return (
              <details key={row.id} open={count > 0 || !!row.atom_branches_pending || (!row.ended_at && row.atom_state === "manual")} className="break-words border-b py-2">
                <summary className="mb-2 cursor-pointer font-medium">
                  {row.display_name ? row.display_name + " (" + row.email + ")" : row.email}
                  {" · "}{new Date(row.started_at).toLocaleDateString(i18n.language)}
                  {" · "}{t("admin.handover.waitingCount", { count })}
                  {atom && <span className="block font-normal">{label((row.ended_at ? "back_" : "off_") + row.atom_state)}</span>}
                  {row.atom_branches_pending && <span className="block font-normal">{label("branchesPending")}</span>}
                </summary>
                {!row.ended_at && checkButton(row)}
                <ul className="divide-y">
                  {items.map(item => {
                    const canGive = transferable.includes(item.kind);
                    return (
                      <li key={item.id} className="space-y-2 py-3">
                        <div className="font-medium">{item.title}</div>
                        <div className="text-muted-foreground">
                          {[label(item.kind), (item.kind === "atom_branch" || item.place !== item.kind) && item.place,
                            item.kind === "atom_branch" ? null : item.maker === "not recorded" ? label("unknown") :
                              t("admin.handover.by", { maker: item.maker }),
                            item.made_via && label("via_" + item.made_via),
                            item.suggested_user_id && t("admin.handover.suggest", { name: person(item.suggested_user_id) }),
                          ].filter(Boolean).join(" · ")}
                        </div>
                        {item.atom_follows_leaver && (item.decision || item.still_theirs) && <p>{label("key")}{" "}
                          <Button variant="link" size="sm" className="underline" onClick={onAtom}>{t("settings.tabs.atom.label")}</Button>
                        </p>}
                        {item.decision ? <p>{[label(item.decision), person(item.given_to_user_id), person(item.decided_by),
                          item.decided_at && new Date(item.decided_at).toLocaleString(i18n.language)].filter(Boolean).join(" · ")}</p>
                          : !item.still_theirs ? <p>{label("gone")}</p> : <>
                            {!canGive && <p>{label("private")}</p>}
                            <div className="flex flex-wrap gap-2">
                              {(["given", "kept", "deleted"] as const).map(decision =>
                                (decision !== "given" || canGive) && (
                                  <Button key={decision} variant="outline" size="sm" onClick={event => {
                                    if (busy) return;
                                    setCheckFailed(null);
                                    returnFocus.current = event.currentTarget;
                                    setRecipient(null);
                                    setError(null);
                                    setAction({ item, decision });
                                  }}>{label("do_" + decision)}</Button>
                                ))}
                            </div>
                          </>}
                      </li>
                    );
                  })}
                </ul>
              </details>
            );
          })}
          {result.agents.length > 0 && <h3 className="font-medium">{label("ownerless")}</h3>}
        <ul className="space-y-2">
          {result.agents.map(row => (
            <li key={row.kind + ":" + row.id} className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 break-words">
                <div>{row.name}</div>
                <div style={{ font: "var(--v3-type-meta) var(--v3-font-family)" }}>
                  {[
                    t("admin.agentOwners." + row.kind),
                    row.owner_display_name ?? t("admin.agentOwners.noOwner"),
                    row.owner_disabled_at && t("admin.agentOwners.disabledOn", {
                      date: new Date(row.owner_disabled_at).toLocaleString(i18n.language),
                    }),
                  ].filter(Boolean).join(" · ")}
                </div>
              </div>
              <Button size="sm" variant="outline" onClick={event => {
                if (busy) return;
                setCheckFailed(null);
                returnFocus.current = event.currentTarget;
                setRecipient(null);
                setError(null);
                setAgent(row);
              }}>{t("admin.agentOwners.handTo")}</Button>
            </li>
          ))}
        </ul>
        </>
      )}
      <Dialog open={agent !== null || !!action}
        onOpenChangeComplete={open => {
          // Restore focus after the surrounding Settings dialog resumes its focus trap.
          if (!open) requestAnimationFrame(() => returnFocus.current?.focus());
        }}
        onOpenChange={open => {
          if (!open && !busy) { setAgent(null); setAction(null); setError(null); setCheckFailed(null); }
        }}>
        <DialogPopup initialFocus={give ? select : undefined} finalFocus={() => returnFocus.current}>
          <DialogHeader><DialogTitle className="break-words pr-6">{agent?.name ?? action?.item.title}</DialogTitle></DialogHeader>
          <DialogPanel className="space-y-2">
            {branch && <p>{label("branch_" + action.decision)}</p>}
            {action?.item.kind === "home" && <>
              <p>{label("home_" + action.decision)}</p>
              {action.decision !== "kept" && (action.item.readers?.length ? <>
                <p className="font-medium">{label("homeReaders")}</p>
                <ul className="space-y-2 break-words">
                  {action.item.readers.map(({ name, folders }, index) => (
                    <li key={index}>{name} · {folders.join(", ")}</li>
                  ))}
                </ul>
              </> : <p>{label("homeNobody")}</p>)}
            </>}
            {action && action.item.kind !== "home" && !branch && action.decision !== "given" && <p>{label("confirm_" + action.decision)}</p>}
            {give && (action?.item.kind ?? agent?.kind) === "persistent_session" && <p>{label("history")}</p>}
            {action?.item.kind === "recurring_job" && action.decision !== "deleted" && <p>{label("paused")}</p>}
            {give && (recipients.length > 0 ? (
              <Select items={recipients} value={recipient} onValueChange={value => { setRecipient(value); if (error === "home_access") setError(null); }} disabled={busy}>
                <SelectTrigger ref={select} aria-label={t("admin.agentOwners.chooseUser")}>
                  <SelectValue placeholder={t("admin.agentOwners.chooseUser")} />
                </SelectTrigger>
                <SelectPopup>
                  {recipients.map(user => (
                    <SelectItem key={user.value} value={user.value}>{user.label}</SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            ) : <p>{t("admin.agentOwners.noEnabledUsers")}</p>)}
            {error && <V3ErrorNotice message={error === "home_access" ? accessError : action ? label(error) : t("admin.agentOwners." + error)} />}
          </DialogPanel>
          <DialogFooter>
            {changedRow ? checkButton(changedRow, true) : error === "changed" ? (
              <Button size="sm" onClick={refreshList}>{t("admin.agentOwners.refresh")}</Button>
            ) : (
              <Button size="sm" className={busyButtonClassName} onClick={() => agent ? handOver() : submit()} aria-disabled={busy || undefined} disabled={give && recipient === null}>
                {action ? label("do_" + action.decision) : t("admin.agentOwners.confirm")}
              </Button>
            )}
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
