import { multiUserState } from "../settings/multi_user.js";
import { resolveAgentEffectivePermission } from "../session/agent_effective_permission.js";
import { singleRunPerson } from "../session/single_run_person.js";
import { AsyncLocalStorage } from "node:async_hooks";
import {
  folderPolicy, isBoardFolderAllowed, normalizeBoardAccess,
  type BoardAccess, type BoardAccessFolderRecord,
} from "../board/board_access.js";
import type { PostgresQuerySql } from "../runtime/postgres_query_adapter.js";

export type PageAction = "view" | "edit" | "manage";

export function pageAllowed(
  access: BoardAccess | undefined,
  folder: string | null,
  action: PageAction,
  folders: readonly BoardAccessFolderRecord[] = [],
) {
  if (!access) return false;
  if (access.restricted === false) return true;
  return access.restricted === true && folder !== null &&
    isBoardFolderAllowed(normalizeBoardAccess(access), folders.length ? folders : [{ id: folder }], folder, action);
}

// Carry the caller through the existing host operation and Yjs transaction.
// Internal service operations outside a dashboard or MCP call remain unscoped.
export const pageCall = new AsyncLocalStorage<{
  access: BoardAccess;
  email: string | null;
  creation?: { folder: string | null; id?: string };
}>();

export function readFolders() {
  const access = pageCall.getStore()?.access;
  if (!access?.restricted) return null;
  return (folderPolicy(access)?.visible ?? access.allowedFolderIds ?? [])
    .filter(id => pageAllowed(access, id, "view"));
}

export class PageAccess {
  constructor(private readonly sql: PostgresQuerySql) {}

  async folder(id: string) {
    const [row] = await this.sql<{folder_id: string | null}[]>`
      SELECT folder_id FROM pages WHERE id = ${id}`;
    return row?.folder_id;
  }

  async defaultHome(email: string | null, session?: string) {
    if (!(await multiUserState(this.sql)).enabled) return null;
    const normalized = email?.trim().toLowerCase() ?? null;
    const person = session
      ? singleRunPerson((await resolveAgentEffectivePermission(this.sql, session)).runPeople)
      : null;
    if (session && !person) return null;
    const [home] = await this.sql<{ id: string; email: string }[]>`
      SELECT f.id, u.email FROM folders f JOIN users u ON u.id=f.home_user_id
      WHERE u.id=COALESCE(${person}::uuid,
        (SELECT user_id FROM user_email_aliases WHERE email=${normalized}),
        (SELECT id FROM users WHERE email=${normalized}))`;
    return home ?? null;
  }

  async any() {
    const ids = readFolders();
    if (ids === null) return true;
    const policy = folderPolicy(pageCall.getStore()!.access);
    const homes = ids.filter(id => policy?.explain(id).ownHome);
    const rows = await this.sql`SELECT 1 FROM pages WHERE folder_id = ANY(${this.sql.array(ids)}::text[])
      OR id IN (SELECT project_page_id FROM folders WHERE home_user_id IS NOT NULL
        AND id = ANY(${this.sql.array(homes)}::text[])) LIMIT 1`;
    return rows.length > 0;
  }

  async can(id: string, action: PageAction, access = pageCall.getStore()?.access) {
    const folder = await this.folder(id);
    if (folder === undefined) return false;
    if (folder !== null || !access?.restricted || action === "manage") return pageAllowed(access, folder, action);
    const [home] = await this.sql<{id: string}[]>`
      SELECT id FROM folders WHERE project_page_id=${id} AND home_user_id IS NOT NULL`;
    return !!home && !!folderPolicy(access)?.explain(home.id).ownHome && pageAllowed(access, home.id, action);
  }

  async canReadContext(id: string) {
    const access = pageCall.getStore()?.access;
    const folder = await this.folder(id);
    if (folder === undefined) return false;
    if (pageAllowed(access, folder, "view")) return true;
    if (folder !== null) return false;
    const [owner] = await this.sql<{ id: string }[]>`
      SELECT id FROM folders WHERE project_page_id = ${id}`;
    return owner !== undefined && pageAllowed(access, owner.id, "view");
  }

  async move(id: string, destination: string) {
    const source = await this.folder(id);
    const access = pageCall.getStore()?.access;
    if (source === undefined || !pageAllowed(access, source, "manage") ||
        !pageAllowed(access, destination, "manage")) return false;
    const rows = await this.sql`
      UPDATE pages SET folder_id = ${destination}
      WHERE id = ${id} AND folder_id IS NOT DISTINCT FROM ${source}::text
        AND NOT EXISTS (SELECT 1 FROM folders WHERE project_page_id = ${id})
        AND EXISTS (SELECT 1 FROM folders WHERE id = ${destination})
      RETURNING id`;
    if (rows.length) return "moved";
    if (access?.restricted === false) {
      const [project] = await this.sql`SELECT 1 FROM folders WHERE project_page_id = ${id}`;
      return project ? "project" : "destination";
    }
    return false;
  }
}
