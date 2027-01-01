import { readFolderPolicy, type FolderPolicy } from "../board/folder_policy.js";
import { PageAccess } from "../page/page_access.js";
import type { PostgresQuerySql } from "../runtime/postgres_query_adapter.js";
import { validateResult, type ItemLink, type ResultForm } from "./result_form.js";

export async function filterSummaryResult(
  sql: PostgresQuerySql,
  viewer: string | FolderPolicy | undefined,
  form: ResultForm,
  output: unknown,
) {
  const result = validateResult(form, output);
  if (result === null) return null;
  let policy: FolderPolicy | undefined;
  if (typeof viewer === "string") {
    const [user] = await sql<{ is_admin: boolean }[]>`
      SELECT is_admin FROM users WHERE id = ${viewer} AND NOT disabled
    `;
    if (!user) return null;
    policy = user.is_admin ? undefined : await readFolderPolicy(sql, viewer);
  } else {
    policy = viewer;
  }
  for (const [name, value] of Object.entries(result)) {
    if (typeof value === "object" && !await canViewLink(sql, policy, value)) delete result[name];
  }
  return result;
}

async function canViewLink(sql: PostgresQuerySql, policy: FolderPolicy | undefined, link: ItemLink) {
  if (link.kind === "page") {
    const access = { restricted: policy !== undefined, policy };
    return new PageAccess(sql).can(link.id, "view", access);
  }
  const [item] = await sql<{ folder_id: string | null }[]>`
    SELECT id AS folder_id FROM folders WHERE ${link.kind} = 'folder' AND id = ${link.id}
    UNION ALL SELECT folder_id FROM cards WHERE ${link.kind} = 'card' AND id = ${link.id}
    UNION ALL SELECT folder_id FROM markdown_documents WHERE ${link.kind} = 'document' AND id = ${link.id}
  `;
  return item !== undefined && (policy === undefined || policy.allows(item.folder_id, "view"));
}
