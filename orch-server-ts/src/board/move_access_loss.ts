import type { PostgresQuerySql } from "../runtime/postgres_query_adapter.js";
import { evaluateFolders, levels, type Grant, type Folder, type Level } from "./folder_policy.js";

export type MoveAccessSubject = {
  folderId: string | null;
};

export type MoveAccessLoss = {
  userId: string;
  name: string;
  level: Exclude<Level, "none">;
};

export async function findMoveAccessLoss(
  sql: PostgresQuerySql,
  subjects: readonly MoveAccessSubject[],
  destination: string | null,
  reparentedFolderId?: string,
): Promise<MoveAccessLoss[]> {
  const users = await sql<{ id: string; name: string }[]>`
    SELECT id, coalesce(nullif(display_name, ''), email) AS name
    FROM users WHERE NOT is_admin AND NOT disabled ORDER BY name, id
  `;
  if (!users.length || !subjects.length) return [];

  const folders = await sql<Folder[]>`
    SELECT id, parent_folder_id, kind, home_user_id FROM folders
  `;
  const relocated = reparentedFolderId
    ? folders.map(folder => folder.id === reparentedFolderId
      ? { ...folder, parent_folder_id: destination }
      : folder)
    : folders;
  if (reparentedFolderId) {
    const subtree = new Set([reparentedFolderId]);
    let size = 0;
    while (size !== subtree.size) {
      size = subtree.size;
      for (const folder of folders) {
        if (folder.parent_folder_id !== null && subtree.has(folder.parent_folder_id)) subtree.add(folder.id);
      }
    }
    subjects = [...subtree].map(folderId => ({ folderId }));
    const parents = new Map(folders.map(folder => [folder.id, folder.parent_folder_id]));
    for (let parent = destination; parent !== null; parent = parents.get(parent) ?? null) {
      if (parent === reparentedFolderId) throw new Error("Cannot move a folder into itself or its descendants");
    }
  }

  const ids = sql.array(users.map(user => user.id));
  const entries = await sql<(Grant & { user_id: string })[]>`
    WITH memberships AS (
      SELECT principal_id AS user_id, role_id FROM role_assignments
      WHERE principal_kind='user' AND principal_id=ANY(${ids}::uuid[])
      UNION
      SELECT g.user_id, a.role_id FROM role_assignments a JOIN group_members g ON g.group_id=a.principal_id
      WHERE principal_kind='group' AND g.user_id=ANY(${ids}::uuid[])
    )
    SELECT m.user_id,e.role_id,e.resource_id,e.effect,e.level
    FROM memberships m JOIN role_entries e USING(role_id)
    WHERE e.resource_kind IN ('folder','folder_root') ORDER BY e.role_id`;
  const byUser = new Map<string, Grant[]>();
  for (const entry of entries) {
    const group = byUser.get(entry.user_id) ?? [];
    group.push(entry);
    byUser.set(entry.user_id, group);
  }
  const losses: MoveAccessLoss[] = [];
  for (const user of users) {
    const grants = byUser.get(user.id) ?? [];
    const before = evaluateFolders(user.id, folders, grants);
    const after = reparentedFolderId ? evaluateFolders(user.id, relocated, grants) : before;
    let highest: Level = "none";
    for (const subject of subjects) {
      const previous = before.explain(subject.folderId).level;
      const next = reparentedFolderId ? subject.folderId : destination;
      if (!after.allows(next, "view") && levels.indexOf(previous) > levels.indexOf(highest)) {
        highest = previous;
      }
    }
    if (highest !== "none") losses.push({ userId: user.id, name: user.name, level: highest });
  }
  return losses;
}

export class MoveAccessLossError extends Error {
  readonly statusCode = 409;
  readonly code = "ACCESS_LOSS";
  get details() { return { people: this.people }; }

  constructor(readonly people: readonly MoveAccessLoss[]) {
    super("Moving will remove access for one or more people.");
  }
}

export async function confirmMoveAccessLoss(
  sql: PostgresQuerySql,
  subjects: readonly MoveAccessSubject[],
  destination: string | null,
  confirmed: boolean | undefined,
  reparentedFolderId?: string,
): Promise<string | undefined> {
  const people = await findMoveAccessLoss(sql, subjects, destination, reparentedFolderId);
  if (!people.length) return;
  if (confirmed !== true) throw new MoveAccessLossError(people);
  return "Access lost: " + people.map(({ name, userId, level }) => `${name} (${userId}, ${level})`).join(", ");
}
