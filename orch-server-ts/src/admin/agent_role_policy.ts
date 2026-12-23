import { evaluateFolders, levels, readFolderPolicy, type Folder, type Grant } from "../board/folder_policy.js";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";

export async function readProfileResources(sql: LivePostgresSql) {
  return sql<Array<Folder & { name: string }>>`
    SELECT 'category:' || id AS id, name, 'category:' || parent_id AS parent_folder_id
    FROM categories WHERE kind='agent_profile'
    UNION ALL
    SELECT 'profile:' || agent_id, name, 'category:' || category_id FROM agent_profiles`;
}

export async function readProfileGrants(sql: LivePostgresSql) {
  return sql<Grant[]>`
    SELECT role_id, CASE resource_kind WHEN 'agent_category' THEN 'category:' || category_id
      WHEN 'agent_profile' THEN 'profile:' || agent_profile_id END AS resource_id, effect, level
    FROM role_entries WHERE resource_kind IN ('agent_profile_root','agent_category','agent_profile') ORDER BY role_id`;
}

export class AgentOwnerCapConflict extends Error {}

export async function checkAgentRoleCap(tx: LivePostgresSql, principalId: string, roleIds: string[]) {
  const [owner] = await tx<{ id: string; is_admin: boolean }[]>`
    SELECT u.id,u.is_admin FROM agent_profiles p JOIN users u ON u.id=p.owner_user_id
    WHERE p.principal_id=${principalId} AND NOT u.disabled`;
  if (owner?.is_admin || roleIds.length === 0) return;
  const folders = await tx<Folder[]>`SELECT id,parent_folder_id FROM folders`;
  const folderGrants = await tx<Grant[]>`
    SELECT role_id,resource_id,effect,level FROM role_entries
    WHERE role_id = ANY(${roleIds}::uuid[]) AND resource_kind IN ('folder','folder_root') ORDER BY role_id`;
  const ownerFolders = owner && await readFolderPolicy(tx, owner.id);
  const resources = await readProfileResources(tx);
  const grants = await readProfileGrants(tx);
  const ownerRoles = owner ? await tx<{ role_id: string }[]>`
    SELECT role_id FROM role_assignments WHERE principal_kind='user' AND principal_id=${owner.id}
    UNION SELECT a.role_id FROM role_assignments a JOIN group_members g ON a.principal_id=g.group_id
      WHERE a.principal_kind='group' AND g.user_id=${owner.id}` : [];
  const held = new Set(ownerRoles.map(row => row.role_id));
  const ownerProfiles = evaluateFolders(owner?.id ?? "", resources, grants.filter(grant => held.has(grant.role_id)));

  for (const [nodes, entries, policy, rootLabel] of [
    [folders, folderGrants, ownerFolders, "All folders"],
    [resources, grants.filter(grant => roleIds.includes(grant.role_id)), ownerProfiles, "All agent profiles"],
  ] as const) {
    for (const roleId of roleIds) {
      const role = evaluateFolders(principalId, nodes, entries.filter(entry => entry.role_id === roleId));
      for (const id of [null, ...role.visible.filter(Boolean)]) {
        const level = role.explain(id).level;
        const cap = policy?.explain(id).level ?? "none";
        if (levels.indexOf(level) > levels.indexOf(cap))
          throw new AgentOwnerCapConflict(`Role grants ${level} on ${id ?? rootLabel}, above the agent owner's ${cap} level`);
      }
    }
  }
}
