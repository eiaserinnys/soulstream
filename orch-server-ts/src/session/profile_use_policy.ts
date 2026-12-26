import { evaluateFolders, type Folder, type Grant, type FolderPolicy, readFolderGrants } from "../board/folder_policy.js";

import { isRecord } from "@soulstream/wire-schema/json-record";

type Query = Parameters<typeof readFolderGrants>[0];

export type ProfileUseTerm = {
  admin: boolean;
  policy?: FolderPolicy;
};

type ProfileUseResource = Folder & { aliases: unknown };

export async function readProfileUseResources(sql: Query): Promise<ProfileUseResource[]> {
  return await sql<ProfileUseResource[]>`
    SELECT 'category:' || id AS id, 'category:' || parent_id AS parent_folder_id, NULL::jsonb AS aliases,
      'normal' AS kind, NULL::uuid AS home_user_id
    FROM categories WHERE kind = 'agent_profile'
    UNION ALL
    SELECT 'profile:' || agent_id, 'category:' || category_id, aliases, 'normal', NULL::uuid FROM agent_profiles ORDER BY id
  `;
}

export async function readProfileUsePolicy(
  sql: Query,
  resources: ProfileUseResource[],
  principal: { kind: "user" | "agent_profile"; id: string },
): Promise<FolderPolicy> {
  const grants = await sql<Grant[]>`
    SELECT e.role_id, COALESCE('category:' || e.category_id, 'profile:' || e.agent_profile_id) AS resource_id,
      e.effect, e.level
    FROM role_entries e
    WHERE e.resource_kind IN ('agent_profile_root', 'agent_category', 'agent_profile') AND e.role_id IN (
      SELECT role_id FROM role_assignments
      WHERE principal_kind = ${principal.kind} AND principal_id = ${principal.id}
      UNION
      SELECT a.role_id FROM role_assignments a JOIN group_members g ON g.group_id = a.principal_id
      WHERE ${principal.kind} = 'user' AND a.principal_kind = 'group' AND g.user_id = ${principal.id}
    ) ORDER BY e.role_id
  `;
  const policy = evaluateFolders(principal.id, resources, grants);
  const known = new Set(resources.map(resource => resource.id));
  const aliases = new Map<string, string>();
  for (const resource of resources) {
    if (!Array.isArray(resource.aliases)) continue;
    for (const alias of resource.aliases) {
      const name = typeof alias === "string" ? alias : isRecord(alias) ? alias.id : undefined;
      if (typeof name !== "string" || !name) continue;
      const id = "profile:" + name;
      if (!aliases.has(id)) aliases.set(id, resource.id);
    }
  }
  return {
    ...policy,
    // Profiles advertised only by a legacy node inherit the root grant.
    allows: (id, action) => policy.allows(id !== null && known.has(id) ? id : aliases.get(id ?? "") ?? null, action),
  };
}

export function canUseProfile(terms: ProfileUseTerm[], agentId: string): boolean {
  return terms.length > 0 && terms.every(({ admin, policy }) =>
    admin || policy?.allows("profile:" + agentId, "use") === true,
  );
}
