import type { PostgresQuerySql } from "../runtime/postgres_query_adapter.js";
import { evaluateFolders, levels, readFolderGrants, type Level } from "./folder_policy.js";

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

  const folders = await sql<{ id: string; parent_folder_id: string | null }[]>`
    SELECT id, parent_folder_id FROM folders
  `;
  const relocated = reparentedFolderId
    ? folders.map(folder => folder.id === reparentedFolderId
      ? { ...folder, parent_folder_id: destination }
      : folder)
    : folders;
  if (reparentedFolderId) {
    const parents = new Map(folders.map(folder => [folder.id, folder.parent_folder_id]));
    for (let parent = destination; parent !== null; parent = parents.get(parent) ?? null) {
      if (parent === reparentedFolderId) throw new Error("Cannot move a folder into itself or its descendants");
    }
  }

  const losses: MoveAccessLoss[] = [];
  for (const user of users) {
    const grants = await readFolderGrants(sql, user.id);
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
