import { evaluateFolders, readFolderGrants, type Folder, type Level } from "../board/folder_policy.js";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";

type Access = "none" | "read" | "write";
type Person = { id: string; email: string; display_name: string | null; is_admin: boolean };
type Mapping = { branchId: string; branchTitle: string; folderId: string; folderName: string };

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
    const [connection] = await tx<{ version: number; server_url: string; admin_key: string }[]>`
      SELECT version, server_url, admin_key FROM atom_connection`;
    const mappings = await tx<Mapping[]>`
      SELECT m.atom_node_id AS "branchId", m.atom_node_title AS "branchTitle",
        f.id AS "folderId", f.name AS "folderName"
      FROM atom_branch_mappings m JOIN folders f ON f.id = m.folder_id
      ORDER BY m.atom_node_id`;
    const folders = await tx<Folder[]>`SELECT id, parent_folder_id FROM folders`;
    const users = await tx<Person[]>`
      SELECT id, lower(email) AS email, display_name, is_admin FROM users WHERE NOT disabled ORDER BY id`;

    const people = [];
    for (const user of users) {
      const grants: { node_id: string; level: Access }[] = [];
      if (!user.is_admin) {
        const policy = evaluateFolders(user.id, folders, await readFolderGrants(tx, user.id));
        const levels = new Map(mappings.map(mapping =>
          [mapping.branchId, atomAccess[policy.explain(mapping.folderId).level]]));
        for (const [node_id, level] of levels) {
          const inheritsAccess = ancestors.get(node_id)?.some(id => {
            const ancestorLevel = levels.get(id);
            return ancestorLevel === "read" || ancestorLevel === "write";
          });
          if (level !== "none" || inheritsAccess) grants.push({ node_id, level });
        }
      }
      people.push({
        issuer, subject: user.id, email: user.email,
        name: user.display_name ?? user.email, admin: user.is_admin, grants,
        ...(takeOverSubjects.has(user.id) && { take_over: true as const }),
      });
    }
    return { connection, mappings, description: { people, keys: [] } };
  });
}
