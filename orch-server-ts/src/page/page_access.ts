import { AsyncLocalStorage } from "node:async_hooks";
import {
  folderPolicy, isBoardFolderAllowed, normalizeBoardAccess,
  type BoardAccess, type BoardAccessFolderRecord,
} from "../board/board_access.js";
import type { PageReadQuerySql } from "./page_repository_reads.js";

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
  constructor(private readonly sql: PageReadQuerySql) {}

  async folder(id: string) {
    const [row] = await this.sql<{folder_id: string | null}[]>`
      SELECT folder_id FROM pages WHERE id = ${id}`;
    return row?.folder_id;
  }

  async any() {
    const ids = readFolders();
    if (ids === null) return true;
    const rows = await this.sql`SELECT 1 FROM pages WHERE folder_id = ANY(${this.sql.array(ids)}::text[]) LIMIT 1`;
    return rows.length > 0;
  }

  async can(id: string, action: PageAction, access = pageCall.getStore()?.access) {
    const folder = await this.folder(id);
    return folder !== undefined && pageAllowed(access, folder, action);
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
