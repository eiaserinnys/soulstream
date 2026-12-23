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

export async function readContradictions(sql: LivePostgresSql) {
  const folders = await sql<Array<Folder & { name: string }>>`SELECT id, name, parent_folder_id FROM folders`;
  const profiles = await readProfileResources(sql);
  const profileGrants = await readProfileGrants(sql);
  const roles = await sql<Array<{ id: string; name: string }>>`SELECT id, name FROM roles`;
  const grants = await sql<Grant[]>`SELECT role_id, resource_id, effect, level FROM role_entries WHERE resource_kind IN ('folder', 'folder_root') ORDER BY role_id`;
  const assignments = await sql<Array<Assignment & { id: string; email: string }>>`
    WITH sources AS (
      SELECT principal_id AS user_id, role_id, true AS direct FROM role_assignments WHERE principal_kind='user'
      UNION ALL
      SELECT g.user_id, a.role_id, false FROM role_assignments a JOIN group_members g ON a.principal_id=g.group_id
      WHERE a.principal_kind='group'
    )
    SELECT u.id, u.email, s.role_id AS "roleId", bool_or(s.direct) AS direct,
      bool_or(NOT s.direct) AS "viaGroup"
    FROM sources s JOIN users u ON u.id=s.user_id JOIN roles r ON r.id=s.role_id
    WHERE NOT u.is_admin AND NOT u.disabled AND r.system_key IS DISTINCT FROM 'admin'
    GROUP BY u.id, u.email, s.role_id
    UNION ALL
    SELECT p.principal_id, p.name, a.role_id, true, false
    FROM agent_profiles p JOIN role_assignments a ON a.principal_id=p.principal_id
    JOIN roles r ON r.id=a.role_id WHERE a.principal_kind='agent_profile' AND r.system_key IS DISTINCT FROM 'admin'
    ORDER BY email, "roleId"`;
  const people = new Map<string, typeof assignments>();
  for (const assignment of assignments) {
    const rows = people.get(assignment.id) ?? [];
    rows.push(assignment);
    people.set(assignment.id, rows);
  }
  const roleNames = new Map(roles.map(role => [role.id, role.name]));
  const folderNames = new Map([...folders, ...profiles].map(folder => [folder.id, folder.name]));
  return [...people.values()].flatMap(rows => {
    const { id, email } = rows[0]!;
    const held = new Set(rows.map(row => row.roleId));
    const conflicts = [
      ...findContradictions({ id, email }, folders, grants.filter(grant => held.has(grant.role_id)), rows),
      ...findContradictions({ id, email }, profiles, profileGrants.filter(grant => held.has(grant.role_id)), [], true).map(conflict => ({ ...conflict, profileScope: true })),
    ];
    return conflicts.map(conflict => ({
        ...conflict,
        roleName: roleNames.get(conflict.roleId),
        winnerRoleName: conflict.winner && roleNames.get(conflict.winner.role_id),
        folderName: conflict.entry?.resource_id && folderNames.get(conflict.entry.resource_id),
        winnerFolderName: conflict.winner?.resource_id && folderNames.get(conflict.winner.resource_id),
      }));
  });
}

export type NamedConflict = Awaited<ReturnType<typeof readContradictions>>[number];
