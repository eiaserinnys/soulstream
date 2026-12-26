import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@seosoyoung/soul-ui";
import { inputClassName } from "./AgentAtomContextFields";
import { SettingSelectRow } from "./config/SettingFieldWidget";

import { fetchUsageSummary } from "../lib/usage-summary";
import { CENTRAL_CLAUDE_TARGET, getClaudeAccounts } from "../lib/claude-auth-api";
import type { AccountScope } from "../../../packages/wire-schema/src/account_scope";

const backendNames = { claude: "Claude", codex: "Codex", antigravity: "Antigravity" };
type Backend = keyof typeof backendNames;
type Account = { backend: Backend; key: string; label: string | null };
type Source = { role_name: string; group_name: string | null };
type Rule = Source & {
  account_key: string | null; account_label: string | null; backend_id: Backend | null;
  level: "use" | "manage"; effect: "allow" | "deny";
};
type Decision = {
  staleCodex?: { node: string; state: "unknown" | "different" };
  allowed: boolean; deciding: Rule | null; scope: AccountScope; admin?: boolean;
  disabled?: boolean; unavailable?: string; singleAccountOnly?: boolean; accountRules?: Rule[];
  roles?: (Source & { rule: Rule | null; decided: boolean; overridden: boolean })[];
};
type BackendAnswer = Decision & {
  noCommon?: boolean;
  sandbox?: { computers: string[]; adminOnly: boolean };
  terms?: (Decision & { kind: string; principalId: string; email?: string; name?: string; limits: boolean })[];
};

async function centralAccounts(request: typeof fetch) {
  return getClaudeAccounts(request, CENTRAL_CLAUDE_TARGET);
}

type Folder = { id: string; name: string };
type Person = { id: string; email: string; displayName: string | null };
type Entry = { role_id: string; resource_id: string | null; effect?: string; level?: string };
type Explanation = {
  level: string;
  allowed?: boolean;
  adminSkipsEvaluation?: boolean;
  disabled?: boolean;
  ownHome?: boolean;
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

function useAccessData<T>(request: typeof fetch, url: string | null, load?: (request: typeof fetch) => Promise<T>) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ url: string; attempt: number; data?: T; error?: boolean }>();
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const fetchWithSignal: typeof fetch = (input, init) => request(input, { ...init, signal: controller.signal });
        const data: T = load ? await load(fetchWithSignal) : await fetchWithSignal(url).then(response => {
          if (!response.ok) throw new Error("Request failed");
          return response.json();
        });
        if (!controller.signal.aborted) setResult({ url, attempt, data });
      } catch {
        if (!controller.signal.aborted) setResult({ url, attempt, error: true });
      }
    })();
    return () => controller.abort();
  }, [request, url, attempt, load]);
  const current = result?.url === url && result.attempt === attempt ? result : undefined;
  return { ...current, loading: Boolean(url && !current), retry: () => setAttempt(value => value + 1) };
}

export function AccessExplainTab({ request = fetch }: { request?: typeof fetch }) {
  const { t } = useTranslation();
  const [denied, setDenied] = useState(false);
  const checkedRequest = useCallback<typeof fetch>(async (input, init) => {
    const response = await request(input, init);
    if (!init?.signal?.aborted && response.status === 403 && String(input).startsWith("/api/admin/access/")) {
      setDenied(true);
    }
    return response;
  }, [request]);

  // Unmount the entire query form, including the previously loaded subjects and results.
  if (denied) return <div role="alert" className="space-y-2">
    <p className="text-destructive-foreground">{t("admin.users.settingsPageDenied")}</p>
    <Button variant="outline" onClick={() => setDenied(false)}>{t("settings.accessExplain.retry")}</Button>
  </div>;
  return <AccessExplainForm request={checkedRequest} />;
}

function AccessExplainForm({ request }: { request: typeof fetch }) {
  const { t } = useTranslation();
  const [userId, setUserId] = useState("");
  const [agentProfileId, setAgentProfileId] = useState("");
  const [sessionId, setSessionId] = useState("");
  const [folderId, setFolderId] = useState("");
  const [profileItemId, setProfileItemId] = useState("");
  const [backend, setBackend] = useState<Backend | "">("");
  const [account, setAccount] = useState("");
  const [action, setAction] = useState("use");
  const [settingsId, setSettingsId] = useState("");
  function chooseBackend(value: Backend | "") {
    setSettingsId("");
    setBackend(value);
    setAccount("");
    if (value) {
      setFolderId("");
      setProfileItemId("");
    }
  }
  const usage = useAccessData(request, backend ? "usage" : null, fetchUsageSummary);
  const central = useAccessData(request, backend === "claude" ? "central" : null, centralAccounts);
  const subjects = useAccessData<{ users: Person[]; folders: Folder[]; settingsPages?: string[]; agentProfiles: Folder[]; sessions: Folder[]; savedAccounts?: Account[] }>(request, "/api/admin/access/subjects");
  const accounts = new Map<string, string>();
  for (const item of subjects.data?.savedAccounts ?? []) {
    if (item.backend === backend) accounts.set(item.key.toLowerCase(), item.label || item.key);
  }
  for (const item of central.data?.accounts ?? []) accounts.set(item.id.toLowerCase(), item.email || item.id);
  for (const node of usage.data?.nodes ?? []) {
    if (backend === "claude") {
      for (const item of node.providers.claude?.accounts ?? []) accounts.set(item.id.toLowerCase(), item.email || item.id);
    } else if (backend && node.providers[backend]?.status === "auto") {
      accounts.set("node:" + node.nodeId.toLowerCase(), node.nodeId);
    }
  }
  const subjectKey = agentProfileId ? "agentProfileId" : sessionId ? "sessionId" : "userId";
  const subjectId = agentProfileId || sessionId || userId;
  const userQuery = new URLSearchParams({ userId });
  const folderQuery = new URLSearchParams({ folderId });
  const targetKey = profileItemId ? "profileItemId" : "folderId";
  const targetId = profileItemId || folderId;
  const backendQuery = new URLSearchParams({ [subjectKey]: subjectId, backendId: backend, action });
  if (account === "custom") backendQuery.set("customEndpoint", "1");
  else if (account) backendQuery.set("accountKey", account);
  const settingsResult = useAccessData<{
    allowed: boolean; disabled: boolean; admin: boolean;
    grants: { roleName: string; groupName: string | null }[];
  }>(request, userId && settingsId
    ? "/api/admin/access/explain?" + new URLSearchParams({ userId, settingsId }) : null);
  const backendResult = useAccessData<BackendAnswer>(request, subjectId && backend
    ? "/api/admin/access/explain?" + backendQuery : null);
  const explanation = useAccessData<Explanation>(request, subjectId && targetId
    ? `/api/admin/access/explain?${new URLSearchParams({ [subjectKey]: subjectId, [targetKey]: targetId })}` : null);
  const folders = useAccessData<{ folders: (Reach[number] & Folder)[] }>(request, userId ? `/api/admin/access/reach?${userQuery}` : null);
  const users = useAccessData<{ users: Reach; agentProfiles?: (Folder & Reach[number])[] }>(request, folderId ? `/api/admin/access/reach?${folderQuery}` : null);
  const adminLabel = (key: string) => t("admin.accessExplain." + key);
  const label = (key: string) => t("settings.accessExplain." + key);
  const folderName = (id: string) => explanation.data?.entryFolders?.find(folder => folder.id === id)?.name
    ?? subjects.data?.folders.find(folder => folder.id === id)?.name ?? id;
  const personName = (person: Person) => person.displayName ? `${person.displayName} (${person.email})` : person.email;
  const userName = (id: string) => {
    const person = subjects.data?.users.find(user => user.id === id);
    return person ? personName(person) : id;
  };
  const entryText = (entry: Entry) =>
    `${entry.resource_id === null ? label("allFolders") : folderName(entry.resource_id)} · ${label(entry.effect === "deny" ? "deny" : entry.level ?? "none")}`;
  function status(result: { loading: boolean; error?: boolean; retry(): void }, source?: string) {
    if (result.loading) return <div role="status" aria-label={label("loading")}><div className="v3-run-skeleton v3-run-skeleton--title" /></div>;
    if (result.error) return <div role="alert" className="space-y-2">
      <p className="text-destructive-foreground">{source && source + " · "}{label("error")}</p>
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
      value={userId} onChange={event => { setUserId(event.target.value); setAgentProfileId(""); setSessionId(""); }} disabled={!subjects.data}>
      <option value="">{label("pickPerson")}</option>
      {subjects.data?.users.filter(user => user.id).map(user =>
        <option key={user.id} value={user.id}>{personName(user)}</option>)}
    </select>}</SettingSelectRow>
    <SettingSelectRow label={adminLabel("agentProfile")}>{id => <select id={id} className={inputClassName}
      value={agentProfileId} disabled={!subjects.data}
      onChange={event => { setAgentProfileId(event.target.value); setUserId(""); setSettingsId(""); setSessionId(""); }}>
      <option value="">{adminLabel("pickAgentProfile")}</option>
      {subjects.data?.agentProfiles.map(profile => <option key={profile.id} value={profile.id}>{profile.name}</option>)}
    </select>}</SettingSelectRow>
    <SettingSelectRow label={adminLabel("session")}>{id => <select id={id} className={inputClassName}
      value={sessionId} disabled={!subjects.data}
      onChange={event => { setSessionId(event.target.value); setUserId(""); setSettingsId(""); setAgentProfileId(""); }}>
      <option value="">{adminLabel("pickSession")}</option>
      {subjects.data?.sessions.map(session => <option key={session.id} value={session.id}>{session.name}</option>)}
    </select>}</SettingSelectRow>
    {status(subjects)}
    <SettingSelectRow label={label("folder")}>{id => <select id={id} className={inputClassName}
      value={folderId} onChange={event => { chooseBackend(""); setFolderId(event.target.value); setProfileItemId(""); }} disabled={!subjects.data}>
      <option value="">{label("pickFolder")}</option>
      {subjects.data?.folders.map(folder =>
        <option key={folder.id} value={folder.id}>{folder.name}</option>)}
    </select>}</SettingSelectRow>
    <SettingSelectRow label={adminLabel("profileItem")}>{id => <select id={id} className={inputClassName}
      value={profileItemId} disabled={!subjects.data}
      onChange={event => { chooseBackend(""); setProfileItemId(event.target.value); setFolderId(""); }}>
      <option value="">{adminLabel("pickAgentProfile")}</option>
      {subjects.data?.agentProfiles.map(profile => <option key={profile.id} value={profile.id}>{profile.name}</option>)}
    </select>}</SettingSelectRow>
    <SettingSelectRow label={adminLabel("backend")}>{id => <select id={id} className={inputClassName}
      value={backend} onChange={event => chooseBackend(event.target.value as Backend | "")}>
      <option value="">{adminLabel("pickBackend")}</option>
      {Object.entries(backendNames).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
    </select>}</SettingSelectRow>
    {backend && <>
      <SettingSelectRow label={adminLabel("account")}>{id => <select id={id} className={inputClassName}
        value={account} onChange={event => setAccount(event.target.value)}>
        <option value="">{adminLabel("allAccounts")}</option>
        {backend === "claude" && action === "use" && <option value="custom">{adminLabel("custom")}</option>}
        {[...accounts].map(([key, name]) => <option key={key} value={key}>{name}</option>)}
      </select>}</SettingSelectRow>
      <SettingSelectRow label={adminLabel("action")}>{id => <select id={id} className={inputClassName}
        value={action} onChange={event => {
          if (account === "custom") setAccount("");
          setAction(event.target.value);
        }}>
        <option value="use">{label("use")}</option>
        <option value="manage">{adminLabel("setup")}</option>
      </select>}</SettingSelectRow>
      {status(usage, adminLabel("usageSource"))}
      {status(central, adminLabel("centralSource"))}
    </>}
    {userId && subjects.data?.settingsPages && <SettingSelectRow label={t("admin.users.settingsPages")}>{id =>
      <select id={id} className={inputClassName} value={settingsId} onChange={event => {
        chooseBackend(""); setFolderId(""); setProfileItemId(""); setSettingsId(event.target.value);
      }}>
        <option value="">{adminLabel("pickSettingsPage")}</option>
        {subjects.data?.settingsPages?.map(page =>
          <option key={page} value={page}>{t(`settings.tabs.${page}.label`)}</option>)}
      </select>}
    </SettingSelectRow>}
    {userId && settingsId && <section className="space-y-2 break-words" data-v3-selectable-content="true">
      <h3 className="font-medium">{label("answer")}</h3>
      {status(settingsResult)}
      {settingsResult.data && <>
        <strong>{adminLabel(settingsResult.data.allowed ? "allowed" : "denied")}</strong>
        {settingsResult.data.disabled ? <p>{label("disabled")}</p>
          : settingsResult.data.admin && <p>{label("adminSkipsEvaluation")}</p>}
        {settingsResult.data.grants.map(({ roleName, groupName }) =>
          <p key={JSON.stringify([roleName, groupName])}>{roleName} · {groupName ? t("admin.accessExplain.viaGroup", { name: groupName }) : adminLabel("direct")}</p>)}
      </>}
    </section>}
    {subjectId && backend && <section className="space-y-3 break-words" data-v3-selectable-content="true">
      <h3 className="font-medium">{label("answer")}</h3>
      {status(backendResult)}
      {backendResult.data && <BackendResult answer={backendResult.data} accounts={accounts} whole={!account} />}
    </section>}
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
        {answer.ownHome && <p><strong>{label("ownHome")}</strong></p>}
        {answer.roles && answer.decidingEntry && <p><strong>{label("decidingEntry")}</strong>{" "}
          {answer.roles.find(role => role.id === answer.decidingEntry?.role_id)?.name} · {entryText(answer.decidingEntry)}
        </p>}
        {Boolean(answer.roles?.length) && <ul className="space-y-2">
          {answer.roles?.map(role => <li key={role.id}>{role.name} · {role.nearestEntry
            ? entryText(role.nearestEntry) : label("noEntry")}</li>)}
        </ul>}
      </>}
    </section>}
    {userId && !backend && <section className="space-y-2" data-v3-selectable-content="true">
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

function BackendResult({answer, accounts, whole}: {answer: BackendAnswer; accounts: Map<string, string>; whole: boolean}) {
  const { t } = useTranslation();
  const label = (key: string) => t("admin.accessExplain." + key);
  const settings = (key: string) => t("settings.accessExplain." + key);
  const name = (key: string) => accounts.get(key) ?? key;
  const source = (role: Source) => role.role_name + " · " +
    (role.group_name ? t("admin.accessExplain.viaGroup", { name: role.group_name }) : label("direct"));
  function ruleText(rule: Rule) {
    const target = rule.account_key ? accounts.get(rule.account_key) || rule.account_label || rule.account_key
      : rule.backend_id ? backendNames[rule.backend_id] : label("allBackends");
    return [rule.effect === "deny" ? settings("deny") : label("allow"),
      rule.level === "manage" ? label("setup") : settings("use"), target].join(" · ");
  }
  function reason(result: Decision) {
    if (result.unavailable === "missing") return label("missing");
    if (result.disabled || result.unavailable === "disabled") return settings("disabled");
    if (result.admin) return settings("adminSkipsEvaluation");
    if (result.singleAccountOnly) return label("singleOnly");
    if (result.deciding) return source(result.deciding) + " · " + ruleText(result.deciding);
    if (result.staleCodex) return result.staleCodex.state === "different"
      ? t("admin.accessExplain.staleCodex", { node: result.staleCodex.node })
      : t("admin.backendRules.unknown");
    return label("nothing");
  }
  function coverage(scope: AccountScope) {
    if (scope.kind === "all") return label("allAccounts");
    if (scope.kind === "all_except") return label("except") + " · " + scope.deniedAccountIds.map(name).join(", ");
    return scope.accountIds.length ? label("only") + " · " + scope.accountIds.map(name).join(", ") : label("none");
  }
  function additionalRules(result: Decision) {
    return result.accountRules?.map(rule => rule.account_key !== result.deciding?.account_key &&
      <p key={rule.account_key}>{source(rule)} · {ruleText(rule)}</p>);
  }
  const verdict = (result: Decision) => label(result.allowed ? "allowed" : "denied");
  const sandbox = answer.sandbox;
  return <>
    <div className="space-y-2 rounded-floor border border-border p-3" aria-live="polite">
      <strong className={answer.allowed ? "text-foreground" : "text-destructive-foreground"}>{verdict(answer)}</strong>
      {whole && <p>{coverage(answer.scope)}</p>}
      <p>{answer.noCommon ? label("noCommon") : reason(answer)}</p>
      {sandbox && <p>{label("sandbox")} · {sandbox.adminOnly ? label("adminOnly")
        : sandbox.computers.join(", ") || label("noComputer")}</p>}
    </div>
    {answer.terms ? <>
      <h3 className="font-medium">{label("involved")}</h3>
      <ul className="space-y-2">{answer.terms.map((term, index) => <li key={index}>
        <strong>{label(term.kind)} · {term.email || term.name || term.principalId}</strong> · {verdict(term)}
        {term.limits && <strong> · {label("limiting")}</strong>}
        <p>{reason(term)}</p>
        {whole && <><p>{coverage(term.scope)}</p>{additionalRules(term)}</>}
      </li>)}</ul>
    </> : <>
      <h3 className="font-medium">{label("checked")}</h3>
      <ul className="space-y-2">{answer.roles?.map((role, index) => <li key={index}>
        <strong>{source(role)}</strong> · {role.rule ? ruleText(role.rule) : settings("noEntry")}
        {role.decided && <strong> · {label("decided")}</strong>}
        {role.overridden && <span> · {label("overridden")}</span>}
      </li>)}</ul>
      {!answer.roles?.length && <p>{settings("empty")}</p>}
      {answer.accountRules?.map(rule => !answer.roles?.some(role => role.rule?.account_key === rule.account_key && role.decided) &&
        <p key={rule.account_key}>{source(rule)} · {ruleText(rule)}</p>)}
    </>}
  </>;
}
