import { BackendRules } from "./BackendRules";
import type { Rule } from "./backend-rules";
import { useTranslation } from "react-i18next";
import { CatalogSelectionField } from "./CatalogSelectionField";
import { useEffect, useRef, useState } from "react";
import { Button, Checkbox, Input } from "@seosoyoung/soul-ui";

import { checkContradictionResponse, ContradictionDialog, ContradictionWarning } from "./ContradictionsTab";

type Named = { id: string; name: string };
type GrantTeam = Named & { ownerUserId: string | null; isOwn: boolean };
type TeamGrant = { agentTeamId: string; level: string; effect: "allow" };
type Resource =
  | { folderId: string | null }
  | { kind: "agent_profile_root" }
  | { kind: "agent_category"; categoryId: string }
  | { kind: "agent_profile"; agentProfileId: string };
type Entry = Resource & ({ effect?: "allow"; level: string } | { effect: "deny" });
type Agent = Named & { agentId: string; categoryId: string | null; builtInAdmin?: boolean };
type Category = Named & { parentId: string | null };
function resourceKey(resource: Resource) {
  if ("folderId" in resource) return "folder:" + (resource.folderId ?? "");
  if (resource.kind === "agent_category") return "category:" + resource.categoryId;
  if (resource.kind === "agent_profile") return "profile:" + resource.agentProfileId;
  return resource.kind;
}

export interface Catalog {
  settingsPages?: string[];
  roles: (Named & { systemKey?: string | null; teamEntries?: TeamGrant[]; entries: Entry[]; backendEntries?: Rule[]; settingsEntries?: { settingsId: string }[] })[];
  groups: (Named & { memberIds: string[] })[];
  agents?: Agent[];
  categories?: Category[];
  assignments: { principalKind: string; principalId: string; roleId: string }[];
}
export async function saveAssignments(
  request: typeof fetch,
  principalKind: "user" | "group" | "agent_profile",
  principalId: string,
  roleIds: string[],
  fallback: string,
  confirmContradictions = false,
) {
  const res = await request("/api/admin/role-assignments", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ principalId, principalKind, roleIds, confirmContradictions }),
  });
  if (!res.ok) {
    checkContradictionResponse(res.status, await res.json().catch(() => null));
    throw new Error(fallback);
  }
}

export function RolesAndGroups({
  catalog, unavailable, onOpenAccessExplain,
  folders,
  users,
  request,
  reload,
}: {
  catalog: Catalog; unavailable?: boolean; onOpenAccessExplain?: () => void;
  folders: Named[];
  users: { email: string; id: string }[];
  request: typeof fetch;
  reload: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [group, setGroup] = useState(false);
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [teams, setTeams] = useState<GrantTeam[] | null>();
  const [grants, setGrants] = useState<TeamGrant[]>([]);
  const originalGrants = useRef<TeamGrant[]>([]);
  useEffect(() => {
    let active = true;
    setTeams(undefined);
    void request("/api/agent-teams").then(async response => {
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (active) setTeams(Array.isArray(data.teams) ? data.teams : null);
    }).catch(() => { if (active) setTeams(null); });
    return () => { active = false; };
  }, [request]);
  const [pages, setPages] = useState<string[]>([]);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [rules,setRules]=useState<Rule[]>([]);
  const [codexErrorKey,setCodexErrorKey]=useState<string>();
  const [codexError,setCodexError]=useState("");
  const [incomplete,setIncomplete]=useState(false);
  const [members, setMembers] = useState<string[]>([]);
  const [agentMembers, setAgentMembers] = useState<string[]>([]);
  const [adminAgentId, setAdminAgentId] = useState("");
  const [roles, setRoles] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  // A role that was just created is absent from the catalog until the reload after its save ends.
  const missing = !group && !!id && (incomplete || (!busy && !catalog.roles.some(role => role.id === id)));
  const [error, setError] = useState("");
  const saveButton = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [warning, setWarning] = useState<ContradictionWarning | null>(null);
  const adminAgents = catalog.agents?.filter(agent => agent.builtInAdmin) ?? [];
  const adminAgent = adminAgents.find(agent => agent.id === adminAgentId);

  async function narrowAgent() {
    if (!adminAgent) return;
    setBusy(true);
    setError("");
    try {
      const response = await request("/api/admin/role-assignments", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          principalKind: "agent_profile", principalId: adminAgent.id, removeBuiltInAdmin: true,
        }),
      });
      if (!response.ok) throw new Error();
      await reload();
      setAdminAgentId("");
      heading.current?.focus();
    } catch {
      setError(t("admin.users.saveChangesError"));
    } finally {
      setBusy(false);
    }
  }
  function select(isGroup: boolean, key: string) {
    const item = (isGroup ? catalog.groups : catalog.roles).find(
      (r) => r.id === key,
    );
    setGroup(isGroup);
    setId(key);
    setName(item?.name ?? "");
    setError("");
    originalGrants.current = item && "entries" in item ? item.teamEntries ?? [] : [];
    setGrants(originalGrants.current);
    setPages(item && "entries" in item ? item.settingsEntries?.map(e => e.settingsId) ?? [] : []);
    setEntries(item && "entries" in item ? item.entries ?? [] : []);
    setIncomplete(!!key && !isGroup && (!item || !("entries" in item) ||
      !Array.isArray(item.entries) || !Array.isArray(item.backendEntries)));
    setRules(item && "backendEntries" in item ? item.backendEntries ?? [] : []);
    setCodexError("");
    setAgentMembers(catalog.assignments.filter(a => a.principalKind === "agent_profile" && a.roleId === key).map(a => a.principalId));
    setMembers(item && "memberIds" in item ? item.memberIds : []);
    setRoles(
      catalog.assignments
        .filter((a) => a.principalKind === "group" && a.principalId === key)
        .map((a) => a.roleId),
    );
  }
  async function save(confirmContradictions = false) {
    if (missing || unavailable) return;
    setBusy(true);
    setError("");
    setCodexError("");
    try {
      const result = await request(
        group ? "/api/admin/groups" : "/api/admin/roles",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: id || undefined,
            name,
            ...(group ? { memberIds: members, roleIds: roles } : {
              entries: [
                ...entries, ...rules,
                ...pages.map(settingsId => ({ kind: "settings_tab", settingsId, level: "view", effect: "allow" })),
              ],
              replaceSettingsEntries: catalog.settingsPages ? true : undefined,
              replaceBackendEntries: true,
              replaceAgentEntries: true, agentPrincipalIds: agentMembers,
            }),
            confirmContradictions,
          }),
        },
      );
      const data = await result.json();
      if (result.status === 409 && data.code === "codex_identity_unavailable") {
        setWarning(null);
        setCodexErrorKey(data.accountKey);
        setCodexError(data.detail);
        if (!rules.some(r => r.kind === "backend_account" && r.backendId === "codex")) setError(data.detail);
        return;
      }
      checkContradictionResponse(result.status, data);
      if (!result.ok) throw new Error(result.status === 409 && typeof data.detail === "string" ? data.detail : t("admin.users.saveChangesError"));
      setId(data.id);
      if (!group && Array.isArray(data.backendEntries)) setRules(data.backendEntries);
      setWarning(null);
      const previous = originalGrants.current;
      if (!group && teams && (grants.length !== previous.length || grants.some(grant =>
        !previous.some(old => old.agentTeamId === grant.agentTeamId && old.level === grant.level)))) {
        try {
          const response = await request("/api/admin/roles", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id: data.id, name, entries: [], replaceTeamEntries: true, teamEntries: grants }),
          });
          if (!response.ok) throw new Error();
          originalGrants.current = grants;
        } catch {
          setError(t("admin.users.teamSaveFailed"));
        }
      }
      await reload();
    } catch (e) {
      if (e instanceof ContradictionWarning) setWarning(e);
      else {
        setWarning(null);
        setError(e instanceof Error ? e.message : t("admin.users.saveChangesError"));
      }
    } finally {
      setBusy(false);
    }
  }
  function choices(
    title: string,
    items: Named[],
    selected: string[],
    change: (next: string[]) => void,
    description?: string,
  ) {
    return (
      <fieldset className="space-y-2">
        <legend className="font-medium">{title}</legend>
        {description && <p className="text-muted-foreground">{description}</p>}
        {items.map((item) => (
          <label className="flex items-center gap-2" key={item.id}>
            <Checkbox
              checked={selected.includes(item.id)}
              onCheckedChange={(checked) =>
                change(
                  checked
                    ? [...selected, item.id]
                    : selected.filter((key) => key !== item.id),
                )
              }
            />
            {item.name}
          </label>
        ))}
      </fieldset>
    );
  }
  const memberAssignments = catalog.assignments.filter(a => a.roleId === id);
  const people = users.filter(user => memberAssignments.some(a => a.principalKind === "user" && a.principalId === user.id));
  const groups = catalog.groups.filter(item => memberAssignments.some(a => a.principalKind === "group" && a.principalId === item.id));
  const resources: Array<{ name: string; resource: Resource; root?: boolean }> = [
    { name: t("admin.users.root"), resource: { folderId: null }, root: true },
    ...folders.map(f => ({ name: f.name, resource: { folderId: f.id } })),
    { name: t("admin.users.allAgentProfiles"), resource: { kind: "agent_profile_root" }, root: true },
    ...(catalog.categories ?? []).map(c => ({
      name: t("admin.users.categoryEntry", { name: c.name }),
      resource: { kind: "agent_category" as const, categoryId: c.id },
    })),
    ...(catalog.agents ?? []).map(a => ({
      name: t("admin.users.profileEntry", { name: a.name }),
      resource: { kind: "agent_profile" as const, agentProfileId: a.agentId },
    })),
  ];
  return (
    <section className="space-y-4 rounded-floor border border-border p-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h3 ref={heading} tabIndex={-1} className="mr-auto font-semibold">{t("admin.users.titleRoles")}</h3>
        {[false, true].map((g) => (
          <Button
            key={String(g)}
            size="sm"
            disabled={busy}
            variant={g === group ? "default" : "outline"}
            onClick={() => select(g, "")}
          >
            {t(g ? "admin.users.groups" : "admin.users.roles")}
          </Button>
        ))}
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <CatalogSelectionField
          className="min-w-0"
          labelClassName="sr-only"
          label={t("admin.users.choose")}
          ariaLabel={t("admin.users.choose")}
          value={id}
          disabled={busy}
          selectedLabel={
            (group ? catalog.groups : catalog.roles).find((r) => r.id === id)
              ?.name ??
            t(group ? "admin.users.newGroup" : "admin.users.newRole")
          }
          options={[
            {
              value: "",
              label: t(group ? "admin.users.newGroup" : "admin.users.newRole"),
            },
            ...(group ? catalog.groups : catalog.roles).map((r) => ({
              value: r.id,
              label: r.name,
            })),
          ]}
          onValueChange={(key) => select(group, key)}
        />
        <Input
          placeholder={t(
            group ? "admin.users.groupName" : "admin.users.roleName",
          )}
          aria-label={t("admin.users.name")}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      {group ? (
        <div className="grid gap-4 sm:grid-cols-2">
          {choices(
            t("admin.users.members"),
            users.map((u) => ({ id: u.id, name: u.email })),
            members,
            setMembers,
          )}
          {choices(t("admin.users.assigned"), catalog.roles, roles, setRoles)}
        </div>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            {(people.length > 0 || groups.length > 0) && (
              <div>
                <h4 className="font-medium">{t("admin.users.members")}</h4>
                <ul className="[overflow-wrap:anywhere]">
                  {people.map(person => <li key={person.id}>{person.email}</li>)}
                  {groups.map(item => <li key={item.id}>{item.name}</li>)}
                </ul>
              </div>
            )}
            {(catalog.agents?.length ?? 0) > 0 && choices(t("admin.users.agentMembers"), catalog.agents ?? [], agentMembers, setAgentMembers)}
          </div>
          <fieldset className="grid min-w-0 gap-3">
            <legend>{t("admin.users.agentTeams")}</legend>
            {teams === null && <p role="status">{t("admin.users.teamLoadFailed")}</p>}
            {teams?.map(team => {
              const level = grants.find(entry => entry.agentTeamId === team.id)?.level ?? "none";
              const owner = team.isOwn ? t("admin.teams.mine") : team.ownerUserId
                ? users.find(user => user.id === team.ownerUserId)?.email ?? team.ownerUserId
                : t("admin.teams.shared");
              const duplicate = teams.some(other => other.id !== team.id &&
                other.name === team.name && other.ownerUserId === team.ownerUserId);
              const label = [team.name, owner, ...(duplicate ? [team.id] : [])].join(" · ");
              return <CatalogSelectionField key={team.id} label={label} ariaLabel={label}
                value={level} disabled={busy} selectedLabel={t("admin.users.levels." + level)}
                options={["none", "view", "use", "edit", "manage"].map(value => ({
                  value, label: t("admin.users.levels." + value),
                }))}
                onValueChange={value => setGrants(current => {
                  const rest = current.filter(entry => entry.agentTeamId !== team.id);
                  return value === "none" ? rest : [...rest, { agentTeamId: team.id, effect: "allow", level: value }];
                })} />;
            })}
          </fieldset>
          {catalog.settingsPages && choices(
            t("admin.users.settingsPages"),
            catalog.settingsPages.map(id => ({ id, name: t(`settings.tabs.${id}.label`) })),
            pages, setPages, t("admin.users.settingsPagesHint", {
              audit: t("settings.tabs.audit_log.label"),
              conflicts: t("settings.tabs.contradictions.label"),
              explain: t("settings.tabs.access_explain.label"),
            }),
          )}
          {adminAgents.length > 0 && (
            <div className="space-y-2">
              <CatalogSelectionField
                label={t("admin.users.agentBuiltInAdmin")}
                ariaLabel={t("admin.users.agentBuiltInAdmin")}
                value={adminAgent?.id ?? ""}
                selectedLabel={adminAgent?.name ?? t("admin.users.choose")}
                options={[
                  { value: "", label: t("admin.users.choose") },
                  ...adminAgents.map(agent => ({ value: agent.id, label: agent.name })),
                ]}
                disabled={busy}
                onValueChange={setAdminAgentId}
              />
              {adminAgent && (
                <>
                  <p className="text-muted-foreground">{t("admin.users.agentAssignedRolesOnly")}</p>
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => void narrowAgent()}>
                    {t("admin.users.removeAgentBuiltInAdmin")}
                  </Button>
                </>
              )}
            </div>
          )}
          <p className="text-muted-foreground">
            {t("admin.users.inheritHint")}
          </p>
          <div className="max-h-64 divide-y divide-border overflow-auto">
            {resources.map(
              (f) => {
                const key = resourceKey(f.resource);
                const entry = entries.find(e => resourceKey(e) === key);
                const value = entry?.effect === "deny" ? "deny" : entry?.level ?? "";
                const options = [
                  {
                    value: "",
                    label: t(
                      f.root ? "admin.users.noEntry" : "admin.users.inherit",
                    ),
                  },
                  ...["none", "view", "use", "edit", "manage", ...(f.root ? [] : ["deny"])].map((level) => ({
                    value: level,
                    label: t("admin.users.levels." + level),
                  })),
                ];
                return (
                  <div
                    className="flex items-center justify-between gap-2 py-2"
                    key={key}
                  >
                    <span className="truncate">{f.name}</span>
                    <CatalogSelectionField
                      labelClassName="sr-only"
                      label={f.name}
                      ariaLabel={f.name}
                      value={value}
                      options={options}
                      selectedLabel={
                        options.find((o) => o.value === value)?.label
                      }
                      onValueChange={(level) => {
                        setEntries((prev) => [
                          ...prev.filter(e => resourceKey(e) !== key),
                          ...(level === "deny" && !f.root
                            ? [{ ...f.resource, effect: "deny" as const }]
                            : level ? [{ ...f.resource, level }] : []),
                        ]);
                      }}
                    />
                  </div>
                );
              },
            )}
          </div>
          {missing ? <p role="alert">{t("admin.backendRules.missing")}</p> : (
            <BackendRules key={id} fresh={!id} rules={rules} change={setRules}
              request={request} explain={onOpenAccessExplain} codexError={codexError} codexErrorKey={codexErrorKey} />
          )}
        </>
      )}
      {error && (
        <div role="alert" className="text-destructive-foreground">
          {error}
        </div>
      )}
      <Button
        size="sm"
        ref={saveButton}
        disabled={busy || unavailable || missing || !name.trim()}
        onClick={() => void save()}
      >
        {t(group ? "admin.users.saveGroup" : "admin.users.saveRole")}
      </Button>
      <ContradictionDialog returnFocus={saveButton} warning={warning} busy={busy} onChange={() => setWarning(null)} onConfirm={() => void save(true)} />
    </section>
  );
}
