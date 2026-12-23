import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@seosoyoung/soul-ui";
import { inputClassName } from "./AgentAtomContextFields";
import { SettingSelectRow } from "./config/SettingFieldWidget";

type Folder = { id: string; name: string };
type Person = { id: string; email: string; displayName: string | null };
type Entry = { role_id: string; resource_id: string | null; effect?: string; level?: string };
type Explanation = {
  level: string;
  allowed?: boolean;
  adminSkipsEvaluation?: boolean;
  disabled?: boolean;
  decidingEntry: Entry | null;
  entryFolders?: Folder[];
  entryRoles?: Folder[];
  decidingTerm?: string;
  decidingSessionId?: string;
  unavailable?: string;
  terms?: { kind: string; sessionId?: string; email?: string; level: string; decidingEntry: Entry | null }[];
  invokerChain?: { sessionId: string; userId?: string }[];
  roles?: { id: string; name: string; nearestEntry: Entry | null }[];
};
type Reach = { id: string; level: string }[];

function useAccessData<T>(request: typeof fetch, url: string | null) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ url: string; attempt: number; data?: T; error?: boolean }>();
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await request(url, { signal: controller.signal });
        if (!response.ok) throw new Error("Request failed");
        const data: T = await response.json();
        if (!controller.signal.aborted) setResult({ url, attempt, data });
      } catch {
        if (!controller.signal.aborted) setResult({ url, attempt, error: true });
      }
    })();
    return () => controller.abort();
  }, [request, url, attempt]);
  const current = result?.url === url && result.attempt === attempt ? result : undefined;
  return { ...current, loading: Boolean(url && !current), retry: () => setAttempt(value => value + 1) };
}

export function AccessExplainTab({ request = fetch }: { request?: typeof fetch }) {
  const { t } = useTranslation();
  const [userId, setUserId] = useState("");
  const [agentProfileId, setAgentProfileId] = useState("");
  const [sessionId, setSessionId] = useState("");
  const [folderId, setFolderId] = useState("");
  const [profileItemId, setProfileItemId] = useState("");
  const catalog = useAccessData<{ users: Person[]; folders: Folder[] }>(request, "/api/admin/users");
  const subjects = useAccessData<{ agentProfiles: Folder[]; sessions: Folder[] }>(request, "/api/admin/access/subjects");
  const subjectKey = agentProfileId ? "agentProfileId" : sessionId ? "sessionId" : "userId";
  const subjectId = agentProfileId || sessionId || userId;
  const userQuery = new URLSearchParams({ userId });
  const folderQuery = new URLSearchParams({ folderId });
  const targetKey = profileItemId ? "profileItemId" : "folderId";
  const targetId = profileItemId || folderId;
  const explanation = useAccessData<Explanation>(request, subjectId && targetId
    ? `/api/admin/access/explain?${new URLSearchParams({ [subjectKey]: subjectId, [targetKey]: targetId })}` : null);
  const folders = useAccessData<{ folders: (Reach[number] & Folder)[] }>(request, userId ? `/api/admin/access/reach?${userQuery}` : null);
  const users = useAccessData<{ users: Reach; agentProfiles?: (Folder & Reach[number])[] }>(request, folderId ? `/api/admin/access/reach?${folderQuery}` : null);
  const adminLabel = (key: string) => t("admin.accessExplain." + key);
  const label = (key: string) => t("settings.accessExplain." + key);
  const folderName = (id: string) => explanation.data?.entryFolders?.find(folder => folder.id === id)?.name
    ?? catalog.data?.folders.find(folder => folder.id === id)?.name ?? id;
  const personName = (person: Person) => person.displayName ? `${person.displayName} (${person.email})` : person.email;
  const userName = (id: string) => {
    const person = catalog.data?.users.find(user => user.id === id);
    return person ? personName(person) : id;
  };
  const entryText = (entry: Entry) =>
    `${entry.resource_id === null ? label("allFolders") : folderName(entry.resource_id)} · ${label(entry.effect === "deny" ? "deny" : entry.level ?? "none")}`;
  function status(result: { loading: boolean; error?: boolean; retry(): void }) {
    if (result.loading) return <div role="status" aria-label={label("loading")}><div className="v3-run-skeleton v3-run-skeleton--title" /></div>;
    if (result.error) return <div role="alert" className="space-y-2">
      <p className="text-destructive-foreground">{label("error")}</p>
      <Button variant="outline" onClick={result.retry}>{label("retry")}</Button>
    </div>;
  }
  function reachList<T extends Reach[number]>(entries: T[], name: (entry: T) => string) {
    return entries.length ? <ul className="space-y-2">
      {entries.map(entry => <li className="break-words" key={entry.id}>
        {name(entry)} · {label(entry.level)}
      </li>)}
    </ul> : <p>{label("empty")}</p>;
  }
  const answer = explanation.data;
  const delegated = answer?.terms?.some(term => term.sessionId && term.sessionId !== sessionId);
  function sessionSource(id?: string) {
    if (!delegated || !id) return "";
    const name = subjects.data?.sessions.find(session => session.id === id)?.name ?? id;
    const key = id === sessionId ? "currentSessionSource" : "parentSessionSource";
    return " · " + t("admin.accessExplain." + key, { name });
  }
  return <div className="space-y-4 min-w-0">
    <SettingSelectRow label={label("person")}>{id => <select id={id} className={inputClassName}
      value={userId} onChange={event => { setUserId(event.target.value); setAgentProfileId(""); setSessionId(""); }} disabled={!catalog.data}>
      <option value="">{label("pickPerson")}</option>
      {catalog.data?.users.filter(user => user.id).map(user =>
        <option key={user.id} value={user.id}>{personName(user)}</option>)}
    </select>}</SettingSelectRow>
    <SettingSelectRow label={adminLabel("agentProfile")}>{id => <select id={id} className={inputClassName}
      value={agentProfileId} disabled={!subjects.data}
      onChange={event => { setAgentProfileId(event.target.value); setUserId(""); setSessionId(""); }}>
      <option value="">{adminLabel("pickAgentProfile")}</option>
      {subjects.data?.agentProfiles.map(profile => <option key={profile.id} value={profile.id}>{profile.name}</option>)}
    </select>}</SettingSelectRow>
    <SettingSelectRow label={adminLabel("session")}>{id => <select id={id} className={inputClassName}
      value={sessionId} disabled={!subjects.data}
      onChange={event => { setSessionId(event.target.value); setUserId(""); setAgentProfileId(""); }}>
      <option value="">{adminLabel("pickSession")}</option>
      {subjects.data?.sessions.map(session => <option key={session.id} value={session.id}>{session.name}</option>)}
    </select>}</SettingSelectRow>
    {status(subjects)}
    <SettingSelectRow label={label("folder")}>{id => <select id={id} className={inputClassName}
      value={folderId} onChange={event => { setFolderId(event.target.value); setProfileItemId(""); }} disabled={!catalog.data}>
      <option value="">{label("pickFolder")}</option>
      {catalog.data?.folders.map(folder =>
        <option key={folder.id} value={folder.id}>{folder.name}</option>)}
    </select>}</SettingSelectRow>
    <SettingSelectRow label={adminLabel("profileItem")}>{id => <select id={id} className={inputClassName}
      value={profileItemId} disabled={!subjects.data}
      onChange={event => { setProfileItemId(event.target.value); setFolderId(""); }}>
      <option value="">{adminLabel("pickAgentProfile")}</option>
      {subjects.data?.agentProfiles.map(profile => <option key={profile.id} value={profile.id}>{profile.name}</option>)}
    </select>}</SettingSelectRow>
    {status(catalog)}
    {subjectId && targetId && <section className="space-y-2 break-words" data-v3-selectable-content="true">
      <h3 className="font-medium">{label("answer")}</h3>
      {status(explanation)}
      {answer && <>
        <p>{typeof answer.allowed === "boolean"
          ? adminLabel(answer.allowed ? "canUse" : "cannotUse")
          : label(answer.level)}</p>
        {answer.adminSkipsEvaluation && <p>{label("adminSkipsEvaluation")}</p>}
        {answer.disabled && <p>{label("disabled")}</p>}
        {answer.unavailable && answer.decidingTerm === "owner"
          ? <p>{adminLabel(answer.unavailable === "disabled" ? "ownerDisabled" : "ownerMissing")}{sessionSource(answer.decidingSessionId)}</p>
          : answer.decidingTerm && answer.level !== "manage" &&
            <p><strong>{adminLabel("limitsAccess")}</strong>{" "}{adminLabel(answer.decidingTerm)}{sessionSource(answer.decidingSessionId)}</p>}
        {answer.terms && <ul className="space-y-2">
          {answer.terms.map((term, index) => <li key={index}>
            {adminLabel(term.kind)}{sessionSource(term.sessionId)}{term.email ? " · " + term.email : ""} · {label(term.level)}
            {term.decidingEntry && <> · {[
              answer.entryRoles?.find(role => role.id === term.decidingEntry?.role_id)?.name,
              entryText(term.decidingEntry),
            ].filter(Boolean).join(" · ")}</>}
          </li>)}
        </ul>}
        {answer.invokerChain && <p>{adminLabel("invokerChain")}{" "}
          {answer.invokerChain.map(link => link.userId ? userName(link.userId) : link.sessionId).join(" → ")}
        </p>}
        {answer.roles && answer.decidingEntry && <p><strong>{label("decidingEntry")}</strong>{" "}
          {answer.roles.find(role => role.id === answer.decidingEntry?.role_id)?.name} · {entryText(answer.decidingEntry)}
        </p>}
        {Boolean(answer.roles?.length) && <ul className="space-y-2">
          {answer.roles?.map(role => <li key={role.id}>{role.name} · {role.nearestEntry
            ? entryText(role.nearestEntry) : label("noEntry")}</li>)}
        </ul>}
      </>}
    </section>}
    {userId && <section className="space-y-2" data-v3-selectable-content="true">
      <h3 className="font-medium">{label("folderReach")}</h3>
      {status(folders)}
      {folders.data && reachList(folders.data.folders, folder => folder.name)}
    </section>}
    {folderId && <section className="space-y-2" data-v3-selectable-content="true">
      <h3 className="font-medium">{label("userReach")}</h3>
      {status(users)}
      {users.data && reachList(users.data.users, user => userName(user.id))}
      {Boolean(users.data?.agentProfiles?.length) && <>
        <h3 className="font-medium">{adminLabel("agentReach")}</h3>
        {reachList(users.data?.agentProfiles ?? [], profile => profile.name)}
      </>}
    </section>}
  </div>;
}
