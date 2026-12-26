import { readProfileGrants, readProfileResources } from "./agent_role_policy.js";
import { evaluateFolders, levels, type Folder, type Grant } from "../board/folder_policy.js";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";

type Assignment = { roleId: string; direct: boolean; viaGroup: boolean };
type Person = { id: string; email: string };
type Kind = "deny" | "same-role-deny" | "shadowed-none" | "no-effect" | "duplicate-assignment";
type Conflict = {
  key: string;
  kind: Kind;
  person: Person;
  entry: Grant | null;
  winner: Grant | null;
  roleId: string;
};

export function findContradictions(
  person: Person,
  folders: Folder[],
  grants: Grant[],
  assignments: Assignment[],
  profileScope = false,
): Conflict[] {
  const policy = evaluateFolders(person.id, folders, grants);
  const conflicts: Conflict[] = [];
  function add(kind: Kind, roleId: string, entry: Grant | null, winner: Grant | null) {
    const key = JSON.stringify([person.id, kind, roleId, entry, winner, ...(profileScope ? ["agent_profile"] : [])]);
    conflicts.push({ key, kind, person, roleId, entry, winner });
  }
  const folderIds = new Set(folders.map(folder => folder.id));
  for (const entry of grants) {
    if (entry.effect === "deny" || (entry.resource_id !== null && !folderIds.has(entry.resource_id))) continue;
    const { decidingEntry: winner, denyingEntries } = policy.explain(entry.resource_id);
    if (!winner) continue;
    if (winner.effect === "deny" && entry.level !== "none") {
      const sameRoleDeny = denyingEntries.find(deny => deny.role_id === entry.role_id);
      add(sameRoleDeny ? "same-role-deny" : "deny", entry.role_id, entry, sameRoleDeny ?? winner);
    } else if (winner.effect !== "deny" && winner.role_id !== entry.role_id &&
      levels.indexOf(winner.level) > levels.indexOf(entry.level)) {
      add(entry.level === "none" ? "shadowed-none" : "no-effect", entry.role_id, entry, winner);
    }
  }
  for (const assignment of assignments) {
    if (assignment.direct && assignment.viaGroup) {
      add("duplicate-assignment", assignment.roleId, null, null);
    }
  }
  return conflicts;
}

type BackendRule = {
  role_id: string;
  backend_id: string;
  account_key: string | null;
  account_label: string | null;
  effect: "allow" | "deny";
  level: "manage" | "use";
};
export function findBackendContradictions(
  { id, email }: Person,
  backendRules: BackendRule[],
  rows: { roleId: string; groups: string[] | null }[],
  roleNames: Map<string, string>,
) {
  const held = new Set(rows.map((row) => row.roleId));
  const rules = backendRules.filter((rule) => held.has(rule.role_id));
  const groups = (role: string) => rows.find((row) => row.roleId === role)?.groups ?? [];
  const label = (rule: (typeof rules)[number]) => rule.account_label || rule.account_key || rule.backend_id;
  return rules
    .filter((rule) => rule.effect === "allow")
    .flatMap((entry) =>
      rules
        .filter(
          (winner) =>
            winner.effect === "deny" &&
            winner.level === entry.level &&
            winner.backend_id === entry.backend_id &&
            (!winner.account_key || winner.account_key.toLowerCase() === entry.account_key?.toLowerCase()),
        )
        .map((winner) => ({
          key: JSON.stringify([id, "backend", entry, winner]),
          kind: entry.role_id === winner.role_id ? ("same-role-deny" as const) : ("deny" as const),
          person: { id, email },
          entry,
          winner,
          roleId: entry.role_id,
          action: entry.level,
          roleName: roleNames.get(entry.role_id),
          winnerRoleName: roleNames.get(winner.role_id),
          groupNames: groups(entry.role_id),
          winnerGroupNames: groups(winner.role_id),
          folderName: label(entry),
          winnerFolderName: label(winner),
        })),
    );
}

export async function readContradictions(sql: LivePostgresSql) {
  const folders = await sql<Array<Folder & { name: string }>>`SELECT id, name, parent_folder_id, kind, home_user_id FROM folders`;
  const profiles = await readProfileResources(sql);
  const profileGrants = await readProfileGrants(sql);
  const roles = await sql<Array<{ id: string; name: string }>>`SELECT id, name FROM roles`;
  const grants = await sql<
    Grant[]
  >`SELECT role_id, resource_id, effect, level FROM role_entries WHERE resource_kind IN ('folder', 'folder_root') ORDER BY role_id`;
  const backendRules = await sql<
    BackendRule[]
  >`SELECT role_id, backend_id, account_key, account_label, effect, level
      FROM role_entries WHERE resource_kind IN ('backend','backend_account') ORDER BY id`;
  const assignments = await sql<Array<Assignment & { id: string; email: string; groups: string[] | null }>>`
    WITH sources AS (
      SELECT principal_id AS user_id, role_id, true AS direct, NULL::text AS group_name FROM role_assignments WHERE principal_kind='user'
      UNION ALL
      SELECT g.user_id, a.role_id, false, team.name FROM role_assignments a JOIN group_members g ON a.principal_id=g.group_id
      JOIN groups team ON team.id=g.group_id WHERE a.principal_kind='group'
    )
    SELECT u.id, u.email, s.role_id AS "roleId", bool_or(s.direct) AS direct,
      bool_or(NOT s.direct) AS "viaGroup", array_agg(s.group_name ORDER BY s.group_name) FILTER (WHERE NOT s.direct) AS groups
    FROM sources s JOIN users u ON u.id=s.user_id JOIN roles r ON r.id=s.role_id
    WHERE NOT u.is_admin AND NOT u.disabled AND r.system_key IS DISTINCT FROM 'admin'
    GROUP BY u.id, u.email, s.role_id
    UNION ALL
    SELECT p.principal_id, p.name, a.role_id, true, false, NULL
    FROM agent_profiles p JOIN role_assignments a ON a.principal_id=p.principal_id
    JOIN roles r ON r.id=a.role_id WHERE a.principal_kind='agent_profile' AND r.system_key IS DISTINCT FROM 'admin'
    ORDER BY email, "roleId"`;
  const people = new Map<string, typeof assignments>();
  for (const assignment of assignments) {
    const rows = people.get(assignment.id) ?? [];
    rows.push(assignment);
    people.set(assignment.id, rows);
  }
  const roleNames = new Map(roles.map((role) => [role.id, role.name]));
  const folderNames = new Map([...folders, ...profiles].map((folder) => [folder.id, folder.name]));
  return [...people.values()].flatMap((rows) => {
    const { id, email } = rows[0]!;
    const held = new Set(rows.map((row) => row.roleId));
    const conflicts = [
      ...findContradictions(
        { id, email },
        folders,
        grants.filter((grant) => held.has(grant.role_id)),
        rows,
      ),
      ...findContradictions(
        { id, email },
        profiles,
        profileGrants.filter((grant) => held.has(grant.role_id)),
        [],
        true,
      ).map((conflict) => ({ ...conflict, profileScope: true })),
    ];
    const backendConflicts = findBackendContradictions({ id, email }, backendRules, rows, roleNames);
    return [
      ...backendConflicts,
      ...conflicts.map((conflict) => ({
        ...conflict,
        roleName: roleNames.get(conflict.roleId),
        winnerRoleName: conflict.winner && roleNames.get(conflict.winner.role_id),
        folderName: conflict.entry?.resource_id && folderNames.get(conflict.entry.resource_id),
        winnerFolderName: conflict.winner?.resource_id && folderNames.get(conflict.winner.resource_id),
      })),
    ];
  });
}

export type NamedConflict = Awaited<ReturnType<typeof readContradictions>>[number];
