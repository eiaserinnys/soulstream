import { evaluateFolders, readFolderGrants, readGroupFolderGrants, type Folder, type FolderPolicy, type Grant, type Level } from "../board/folder_policy.js";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";

import { readAtomProfiles, type AtomProfile } from "./atom_profile_keys.js";

type Access = "none" | "read" | "write";
type Person = { id: string; email: string; display_name: string | null; is_admin: boolean };
type Mapping = { branchId: string; branchTitle: string; folderId: string; folderName: string };

export type AtomKeyDescription = {
  agent_id: string; name: string; scope: "write"; access_scope: "all" | "branches";
  grants: { node_id: string; level: Access }[];
};

const atomAccess: Record<Level, Access> = {
  none: "none", view: "read", use: "read", edit: "write", manage: "write",
};

export async function readAtomPermissionSnapshot(
  sql: LivePostgresSql,
  issuer: string,
  ancestors: ReadonlyMap<string, readonly string[]>,
  takeOverSubjects: ReadonlySet<string>,
) {
  if (!sql.begin) throw new Error("Atom permission descriptions require database transactions");
  return sql.begin(async tx => {
    await tx`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`;
    return readAtomPermissionSnapshotInTransaction(tx, issuer, ancestors, takeOverSubjects);
  });
}

export async function readAtomPermissionSnapshotInTransaction(
  tx: LivePostgresSql,
  issuer: string,
  ancestors: ReadonlyMap<string, readonly string[]>,
  takeOverSubjects: ReadonlySet<string>,
  replaceGrants?: (userId: string, grants: Grant[]) => Grant[],
) {
  const [connection] = await tx<{ version: number; server_url: string; admin_key: string; import_decision: string | null }[]>`
    SELECT version, server_url, admin_key, import_decision FROM atom_connection`;
  const mappings = await tx<Mapping[]>`
    SELECT m.atom_node_id AS "branchId", m.atom_node_title AS "branchTitle",
      f.id AS "folderId", f.name AS "folderName"
    FROM atom_branch_mappings m JOIN folders f ON f.id = m.folder_id
    ORDER BY m.atom_node_id`;
  const folders = await tx<Folder[]>`SELECT id, parent_folder_id, kind, home_user_id FROM folders`;
  const users = await tx<Person[]>`
    SELECT id, lower(email) AS email, display_name, is_admin FROM users WHERE NOT disabled ORDER BY id`;

  async function folderGrants(userId: string) {
    const grants = await readFolderGrants(tx, userId);
    return replaceGrants?.(userId, grants) ?? grants;
  }
  const skills = await tx<{ atom_node_id: string; user_id: string }[]>`
    SELECT atom_node_id,user_id FROM atom_skill_branches WHERE user_id IS NOT NULL ORDER BY atom_node_id`;
  const handovers = await tx<{ grant_snapshot: {
    id: string; node_id: string; subject: "user"; subject_id: string; level: Access;
  } }[]>`
    SELECT grant_snapshot FROM atom_import_handovers
    WHERE kind = 'grant' AND grant_snapshot IS NOT NULL ORDER BY atom_id`;
  const people: {
    issuer: string; subject: string; email: string; name: string; admin: boolean;
    grants: ReturnType<typeof describeAtomFolderGrants>; take_over?: true;
  }[] = [];
  for (const user of users) {
    const grants = user.is_admin ? [] : describeAtomFolderGrants(
      mappings, ancestors, evaluateFolders(user.id, folders, await folderGrants(user.id)),
    );
    people.push({
      issuer, subject: user.id, email: user.email,
      name: user.display_name ?? user.email, admin: user.is_admin, grants,
      ...(!handovers.length && takeOverSubjects.has(user.id) && { take_over: true as const }),
    });
  }

  /** The person's own result, or what the group's roles give by themselves. */
  async function keyAccess({ follow }: AtomProfile): Promise<{ wholeTree: boolean; grants: ReturnType<typeof describeAtomFolderGrants> }> {
    if (follow.state !== "ok" || !follow.id) return { wholeTree: false, grants: [] };
    if (follow.kind === "user") {
      const person = people.find(person => person.subject === follow.id);
      return { wholeTree: person?.admin ?? false, grants: person?.grants ?? [] };
    }
    const policy = evaluateFolders(follow.id, folders, await readGroupFolderGrants(tx, follow.id));
    return { wholeTree: false, grants: describeAtomFolderGrants(mappings, ancestors, policy) };
  }
  const profiles = [];
  for (const profile of await readAtomProfiles(tx)) {
    if (profile.follow.state !== "ok" && profile.enabled) continue;
    if (profile.enabled || profile.serverId) profiles.push({ ...profile, ...await keyAccess(profile) });
  }
  // Profile keys follow folder permissions only. Keep private grants on people.
  for (const row of skills) {
    if (!ancestors.has(row.atom_node_id)) continue;
    const person = people.find(p => p.subject === row.user_id);
    if (person && !person.admin) {
      person.grants = [...person.grants, { node_id: row.atom_node_id, level: "write" }];
    }
  }
  return { connection, mappings, profiles, description: { people, keys: [] as AtomKeyDescription[],
    ...(handovers.length && { adopt: handovers.map(row => row.grant_snapshot) }),
  } };
}

export function describeAtomFolderGrants(
  mappings: { branchId: string; folderId: string }[],
  ancestors: ReadonlyMap<string, readonly string[]>,
  policy: FolderPolicy,
) {
  const grants: { node_id: string; level: Access }[] = [];
  const levels = new Map(mappings.map(mapping =>
    [mapping.branchId, atomAccess[policy.explain(mapping.folderId).level]]));
  for (const [node_id, level] of levels) {
    const inheritsAccess = ancestors.get(node_id)?.some(id => {
      const ancestorLevel = levels.get(id);
      return ancestorLevel === "read" || ancestorLevel === "write";
    });
    if (level !== "none" || inheritsAccess) grants.push({ node_id, level });
  }
  return grants;
}
