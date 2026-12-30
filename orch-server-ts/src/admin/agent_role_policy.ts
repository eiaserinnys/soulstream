import { readProfileUsePolicy, readProfileUseResources } from "../session/profile_use_policy.js";
import { evaluateFolders, levels, readFolderPolicy, type Folder, type Grant } from "../board/folder_policy.js";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";

export async function readProfileResources(sql: LivePostgresSql) {
  return sql<Array<Folder & { name: string }>>`
    SELECT 'category:' || id AS id, name, 'category:' || parent_id AS parent_folder_id,
      'normal' AS kind, NULL::uuid AS home_user_id
    FROM categories WHERE kind='agent_profile'
    UNION ALL
    SELECT 'profile:' || agent_id, name, 'category:' || category_id, 'normal', NULL::uuid FROM agent_profiles`;
}

export async function readProfileGrants(sql: LivePostgresSql, roleIds: string[] | null = null) {
  return sql<Grant[]>`
    SELECT role_id, CASE resource_kind WHEN 'agent_category' THEN 'category:' || category_id
      WHEN 'agent_profile' THEN 'profile:' || agent_profile_id END AS resource_id, effect, level
    FROM role_entries WHERE resource_kind IN ('agent_profile_root','agent_category','agent_profile')
      AND (${roleIds}::uuid[] IS NULL OR role_id = ANY(${roleIds}::uuid[])) ORDER BY role_id`;
}

async function readRoleFolderGrants(tx: LivePostgresSql, roleIds: string[]) {
  return tx<Grant[]>`
    SELECT role_id,resource_id,effect,level FROM role_entries
    WHERE role_id = ANY(${roleIds}::uuid[]) AND resource_kind IN ('folder','folder_root') ORDER BY role_id`;
}

export async function readAgentRoleGrants(tx: LivePostgresSql, roleIds: string[]) {
  return {
    folders: await readRoleFolderGrants(tx, roleIds),
    profiles: await readProfileGrants(tx, roleIds),
  };
}

export class AgentOwnerCapConflict extends Error {}

export async function checkAgentRoleCap(
  tx: LivePostgresSql,
  principalId: string,
  roleIds: string[],
  previous?: Awaited<ReturnType<typeof readAgentRoleGrants>>,
) {
  if (roleIds.length === 0) return;
  const [agent] = await tx<{ name: string; agent_id: string; owner_id: string | null; is_admin: boolean | null }[]>`
    SELECT p.name,p.agent_id,u.id AS owner_id,u.is_admin
    FROM agent_profiles p LEFT JOIN users u ON u.id=p.owner_user_id AND NOT u.disabled
    WHERE p.principal_id=${principalId}`;
  if (!agent || agent.is_admin) return;
  const folders = await tx<Folder[]>`SELECT id,parent_folder_id, kind, home_user_id FROM folders`;
  const folderGrants = await readRoleFolderGrants(tx, roleIds);
  const ownerId = agent.owner_id;
  const ownerFolders = ownerId ? await readFolderPolicy(tx, ownerId) : undefined;
  const resources = await readProfileResources(tx);
  const grants = await readProfileGrants(tx);
  const ownerRoles = ownerId ? await tx<{ role_id: string }[]>`
    SELECT role_id FROM role_assignments WHERE principal_kind='user' AND principal_id=${ownerId}
    UNION SELECT a.role_id FROM role_assignments a JOIN group_members g ON a.principal_id=g.group_id
      WHERE a.principal_kind='group' AND g.user_id=${ownerId}` : [];
  const held = new Set(ownerRoles.map(row => row.role_id));
  const ownerProfiles = evaluateFolders(ownerId ?? "", resources, grants.filter(grant => held.has(grant.role_id)));

  for (const [nodes, entries, policy, previousEntries, rootLabel] of [
    [folders, folderGrants, ownerFolders, previous?.folders, "All folders"],
    [resources, grants.filter(grant => roleIds.includes(grant.role_id)), ownerProfiles, previous?.profiles, "All agent profiles"],
  ] as const) {
    for (const roleId of roleIds) {
      const role = evaluateFolders(principalId, nodes, entries.filter(entry => entry.role_id === roleId));
      const before = previousEntries && evaluateFolders(principalId, nodes, previousEntries.filter(entry => entry.role_id === roleId));
      for (const id of [null, ...role.visible.filter(Boolean)]) {
        const level = role.explain(id).level;
        const cap = policy?.explain(id).level ?? "none";
        // The live owner cap already limits existing grants. Check increases for the same role.
        const previousLevel = before?.explain(id).level ?? "none";
        if (levels.indexOf(level) > Math.max(levels.indexOf(cap), levels.indexOf(previousLevel)))
          throw new AgentOwnerCapConflict(`Role grants ${level} on ${id ?? rootLabel} to ${agent.name} (${agent.agent_id}), above the agent owner's ${cap} level`);
      }
    }
  }
}

export async function canManageProfile(sql: LivePostgresSql, email: string, agentId: string): Promise<boolean> {
  const [user] = await sql<{ id: string }[]>`
    SELECT id FROM users WHERE email = ${email} AND NOT disabled
  `;
  if (!user) return false;
  const resources = await readProfileUseResources(sql);
  const resourceId = "profile:" + agentId;
  if (!resources.some(resource => resource.id === resourceId)) return false;
  return (await readProfileUsePolicy(sql, resources, { kind: "user", id: user.id })).allows(resourceId, "manage");
}
