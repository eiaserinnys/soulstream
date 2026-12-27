import { useReducer, useLayoutEffect, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Dialog, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle, Input, useDashboardStore, type AgentInfo } from "@seosoyoung/soul-ui";
import { createPersistentSessionsApi } from "../lib/persistent-sessions";
import { useModelPresetUnion } from "./agent-settings/model-preset-union";
import { TeamError, teamApi, type Team } from "./agent-teams-api";
import { TeamMembers, teamNeedsRepair } from "./TeamMembers";
import { TeamStartDialog } from "./TeamStartDialog";
import { SettingsField, SettingsListDetailFrame, SettingsListRow } from "./config/SettingsListDetail";
import { useLeaveGuard, usePublishSettingsDraft } from "./config/settings-draft";
import { busyButtonClassName } from "./config/busy-button";

const roleId = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/i;

export function AgentTeamsTab({ isAdmin, request = fetch }: { isAdmin: boolean; request?: typeof fetch }) {
  const { t } = useTranslation();
  const label = (key: string) => t("admin.teams." + key);
  const folders = useDashboardStore(state => state.catalog?.folders);
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [node, setNode] = useState("");
  const api = useMemo(() => teamApi(request, node || undefined), [request, node]);
  const models = useModelPresetUnion(node ? [node] : [], request);
  const [owners, setOwners] = useState<Record<string, string>>({});
  const [teams, setTeams] = useState<Team[]>();
  const [selected, select] = useState("");
  const [draft, edit] = useState<Team>();
  const [shared, share] = useState(false);
  const [detail, expand] = useState(false);
  const [dialog, open] = useState<"start" | "delete">();
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const [attempt, retry] = useState(0);
  const start = useRef<HTMLButtonElement>(null);
  const remove = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const name = useRef<HTMLInputElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const [detailRequest, focusDetail] = useReducer((n: number) => n + 1, 0);
  useLayoutEffect(() => {
    if (!detailRequest) return;
    const target = name.current ?? (back.current?.offsetWidth ? back.current : start.current);
    target?.focus();
  }, [detailRequest]);
  const leave = useLeaveGuard();
  const saved = teams?.find(team => team.id === selected);
  const team = draft ?? saved;
  const editable = team?.level === "edit" || team?.level === "manage";

  const [focusRequest, focusList] = useReducer((n: number) => n + 1, 0);
  useLayoutEffect(() => {
    if (!focusRequest) return;
    (list.current?.querySelector<HTMLButtonElement>('[aria-current="true"]') ??
      list.current?.querySelector("button"))?.focus();
  }, [focusRequest]);

  useEffect(() => {
    let active = true;
    const catalog = createPersistentSessionsApi(request);
    wait(true);
    Promise.all([
      teamApi(request).list(),
      catalog.list().then(async data => {
        const id = data.create_defaults.node_id;
        return { id, agents: id ? await catalog.listAgents(id) : [] };
      }),
      isAdmin ? request("/api/admin/users").then(async response => {
        if (!response.ok) throw new Error();
        const { users } = await response.json();
        return Object.fromEntries(users.map((u: { id: string; email: string; display_name: string }) =>
          [u.id, u.display_name || u.email]));
      }) : {},
    ]).then(([rows, choices, directory]) => {
      if (!active) return;
      setTeams(rows);
      setNode(choices.id ?? "");
      setAgents(choices.agents);
      setOwners(directory);
      select(previous => rows.some(row => row.id === previous) ? previous : rows[0]?.id ?? "");
      edit(undefined);
      fail("");
      if (attempt) { expand(false); focusList(); }
    }).catch(() => { if (active) fail("failed"); })
      .finally(() => { if (active) wait(false); });
    return () => { active = false; };
  }, [request, isAdmin, attempt]);

  function discard() {
    edit(undefined);
    fail("");
    if (!saved) expand(false);
  }

  const invalidRole = draft?.members.some(m => m.roleCardNodeId && !roleId.test(m.roleCardNodeId));
  const emptyPlace = draft?.members.some(m => !m.agentId &&
    !saved?.members.some(old => old.id === m.id && old.agentId === null));
  const problem = invalidRole ? label("invalidRole") : emptyPlace ? label("chooseAgent") : "";
  const saveBlocked = !draft?.name.trim() || !!problem;

  usePublishSettingsDraft(draft ? {
    changeCount: 1, summary: draft.name || label("new"), busy, saveBlocked,
    notice: problem ? { tone: "error", text: problem } : null, discard,
    async save() {
      if (busy || saveBlocked) return false;
      wait(true);
      try {
        const result = await api.save(draft, shared);
        setTeams(rows => draft.id ? rows!.map(row => row.id === result.id ? result : row) : [...rows!, result]);
        select(result.id);
        edit(undefined);
        fail("");
        focusDetail();
        return true;
      } catch (e) {
        fail(e instanceof TeamError && e.code === "DEFAULT_EXECUTION_NODE_UNSET" ? "node" :
          e instanceof TeamError && [404, 409].includes(e.status) ? "changed" : "saveFailed");
        return false;
      } finally { wait(false); }
    },
  } : null);

  async function destroy() {
    if (!saved || busy || !teams) return;
    wait(true);
    try {
      await api.remove(saved.id);
      const rows = teams.filter(row => row !== saved);
      select((rows[teams.indexOf(saved)] ?? rows.at(-1))?.id ?? "");
      setTeams(rows);
      expand(false);
      open(undefined);
      fail("");
      focusList();
    } catch (e) {
      if (e instanceof TeamError && e.status === 404) {
        open(undefined);
        fail("gone");
      } else fail("deleteFailed");
    }
    finally { wait(false); }
  }

  function choose(row?: Team, example?: Pick<Team, "name" | "description" | "members">) {
    leave(row?.name ?? label("new"), () => {
      fail("");
      select(row?.id ?? "");
      share(false);
      edit(row ? undefined : { id: "", name: "", description: "", level: "manage", revision: "",
        isOwn: true, ownerUserId: null, members: [], ...example });
      expand(true);
      focusDetail();
    });
  }

  const message = error && <div role="alert">{label(error)}{" "}
    {["failed", "changed", "gone"].includes(error) && <Button className={busyButtonClassName} aria-disabled={busy}
      onClick={() => { if (!busy) retry(n => n + 1); }}>{label("reload")}</Button>}
  </div>;
  if (!teams) return message || <p role="status">{label("loading")}</p>;
  const available = new Map(agents.map(agent => [agent.id, agent.name]));
  const showExample = !teams.length && available.has("card-lead") && available.has("builder");
  return <SettingsListDetailFrame fill detailOpen={detail} testId="agent-teams" list={
    <div ref={list} className="grid min-w-0 grid-cols-1 gap-3">
      <Button data-settings-open-detail="" onClick={() => choose()}>{label("new")}</Button>
      {showExample && <Button variant="outline" data-settings-open-detail="" onClick={() => choose(undefined, {
        name: label("exampleName"), description: label("exampleDescription"),
        members: ["card-lead", "researcher", "builder", "delivery"]
          .filter(id => available.has(id))
          .map(agentId => ({ agentId, agentName: available.get(agentId), isLead: agentId === "card-lead",
            modelPreset: null, roleCardNodeId: null })),
      })}>{label("example")}</Button>}
      {!teams.length && <p>{label("none")}</p>}
      {["mine", "shared", "others"].map(group => {
        const rows = teams.filter(row => (row.isOwn ? "mine" : !row.ownerUserId ? "shared" : "others") === group);
        return rows.length > 0 && <section key={group}>
          <h3 className="text-sm font-semibold">{label(group)}</h3>
          {rows.map(row => <SettingsListRow key={row.id} title={row.name} selected={selected === row.id}
            meta={[group === "others" && owners[row.ownerUserId!], teamNeedsRepair(row.members) && label("repair")]
              .filter(Boolean).join(" · ")} onSelect={() => choose(row)} />)}
        </section>;
      })}
    </div>
  }>
    {team && <div inert={busy && !!draft} className="grid min-w-0 gap-4 overflow-y-auto p-1 [overflow-wrap:anywhere]">
      <header className="flex flex-wrap items-center gap-2">
        <Button ref={back} variant="outline" className="lg:hidden" onClick={() => { expand(false); focusList(); }}>{label("back")}</Button>
        {!draft && team.level !== "view" && <Button ref={start} onClick={() => open("start")}>{t("admin.teamStart.start")}</Button>}
        {!draft && team.level === "manage" && <Button ref={remove} variant="outline" onClick={() => open("delete")}>{label("delete")}</Button>}
      </header>
      {!dialog && message}
      {editable ? <>
        <SettingsField label={label("name")}><Input ref={name} value={team.name} onChange={e => edit({ ...team, name: e.target.value })} /></SettingsField>
        <SettingsField label={label("description")}><Input value={team.description} onChange={e => edit({ ...team, description: e.target.value })} /></SettingsField>
        {!team.id && isAdmin && <label><input type="checkbox" checked={shared} onChange={e => share(e.target.checked)} /> {label("share")}</label>}
      </> : <><h3>{team.name}</h3><p>{team.description}</p></>}
      <TeamMembers members={team.members} agents={agents} models={models}
        onChange={editable ? members => edit({ ...team, members }) : undefined} />
      {dialog === "start" && <TeamStartDialog team={team} api={api} folders={folders ?? []} opener={start}
        close={() => open(undefined)} openCard={id => window.location.assign("/?card=" + encodeURIComponent(id))} />}
      {dialog === "delete" && <Dialog open onOpenChange={value => { if (!value && !busy) { open(undefined); fail(""); } }}>
        <DialogPopup className="approved-dialog" finalFocus={remove}>
          <DialogHeader className="pr-8"><DialogTitle>{label("delete")} · {team.name}</DialogTitle></DialogHeader>
          {message && <DialogPanel>{message}</DialogPanel>}
          <DialogFooter>
            <Button variant="outline" aria-disabled={busy} className={busyButtonClassName} onClick={() => { if (!busy) { open(undefined); fail(""); } }}>{t("admin.teamStart.close")}</Button>
            <Button aria-disabled={busy} className={busyButtonClassName} onClick={destroy}>{label("delete")}</Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>}
    </div>}
  </SettingsListDetailFrame>;
}
