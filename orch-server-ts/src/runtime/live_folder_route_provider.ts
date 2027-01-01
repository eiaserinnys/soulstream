import { multiUserState } from "../settings/multi_user.js";
import type { CatalogSessionAssignment } from "@soulstream/wire-schema/catalog";
import {
  type FolderRecord,
  type FolderRouteProvider,
} from "../folders/folder_routes.js";
import type { PublicStatusFolderCountsProvider } from "../public/public_status_routes.js";
import type { LiveDbSqlResolver } from "./live_db_sql.js";
import {
  coercedNumberOrUndefined,
  nonEmptyStringOrNull,
  recordOrEmptyFromJson,
  timestampTextOrUndefined,
} from "../http/input_helpers.js";

export type LiveFolderProvider = FolderRouteProvider &
  Pick<PublicStatusFolderCountsProvider, "getFolderCounts" | "listFolders"> & {
    findSessionFolderId: (sessionId: string) => Promise<string | null | undefined>;
    listSessionAssignmentsByIds: (
      sessionIds: readonly string[],
    ) => Promise<Record<string, CatalogSessionAssignment>>;
    listBoardItemIdsForSessionDeletion: (sessionId: string) => Promise<string[]>;
  };

export function createLiveFolderProvider(
  sqlResolver: LiveDbSqlResolver,
): LiveFolderProvider {
  return {
    async multiUserEnabled() {
      return (await multiUserState(await sqlResolver.resolveSql())).enabled;
    },
    async findHomeFolderId(email) {
      const sql = await sqlResolver.resolveSql();
      const normalized = email.trim().toLowerCase();
      const [home] = await sql`
        SELECT id FROM folders WHERE kind='home' AND home_user_id=COALESCE(
          (SELECT user_id FROM user_email_aliases WHERE email=${normalized}),
          (SELECT id FROM users WHERE email=${normalized}))`;
      return home ? String(home.id) : null;
    },
    async listFolders() {
      const sql = await sqlResolver.resolveSql();
      const rows = await sql`
        SELECT * FROM folder_get_all()
      `;
      return rows.flatMap(serializeFolderRow);
    },
    async listSessionAssignments(includeSessions = true, viewer) {
      if (!includeSessions) return {};
      const sql = await sqlResolver.resolveSql();
      const rows = await sql`
        SELECT session_id, folder_id, display_name FROM sessions
        WHERE (${viewer ?? null}::text IS NULL OR NOT summary_run OR agent_owner_user_id::text = ${viewer ?? null})
      `;
      return Object.fromEntries(rows.flatMap(sessionAssignmentEntry));
    },
    async findSessionFolderId(sessionId) {
      const sql = await sqlResolver.resolveSql();
      const rows = await sql`
        SELECT folder_id FROM sessions
        WHERE session_id = ${sessionId}
        LIMIT 1
      `;
      if (rows.length === 0) return undefined;
      return nonEmptyStringOrNull(rows[0]?.folder_id ?? rows[0]?.folderId);
    },
    async listSessionAssignmentsByIds(sessionIds) {
      if (sessionIds.length === 0) return {};
      const sql = await sqlResolver.resolveSql();
      const rows = await sql`
        SELECT session_id, folder_id, display_name
        FROM sessions
        WHERE session_id = ANY(${[...sessionIds]}::text[])
      `;
      return Object.fromEntries(rows.flatMap(sessionAssignmentEntry));
    },
    async listProjectPageStates(pageIds) {
      if (pageIds.length === 0) return [];
      const sql = await sqlResolver.resolveSql();
      const rows = await sql`
        SELECT id, version, (metadata->'starred' = 'true'::jsonb) AS starred FROM pages
        WHERE id = ANY(${[...pageIds]}::text[])
      `;
      return rows.flatMap((row) => {
        const pageId = nonEmptyStringOrNull(row.id);
        return pageId === null ? [] : [{
          pageId,
          starred: row.starred === true,
          version: coercedNumberOrUndefined(row.version) ?? null,
        }];
      });
    },
    async listBoardItemIdsForSessionDeletion(sessionId) {
      const sql = await sqlResolver.resolveSql();
      const rows = await sql`
        SELECT id
        FROM board_items
        WHERE item_type = 'session' AND item_id = ${sessionId}
      `;
      return rows.flatMap((row) => {
        const id = nonEmptyStringOrNull(row.id);
        return id === null ? [] : [id];
      });
    },
    async getFolderCounts() {
      const sql = await sqlResolver.resolveSql();
      const rows = await sql`
        SELECT folder_id, COUNT(*)::int AS count
        FROM sessions
        WHERE NOT summary_run
        GROUP BY folder_id
      `;
      return new Map(
        rows.map((row) => [
          nonEmptyStringOrNull(row.folder_id ?? row.folderId),
          coercedNumberOrUndefined(row.count) ?? 0,
        ]),
      );
    },
  };
}

function serializeFolderRow(row: Record<string, unknown>): FolderRecord[] {
  const id = nonEmptyStringOrNull(row.id);
  if (id === null) return [];
  const folder: FolderRecord = {
    id,
    // Ordinary folders keep their existing shared event shape.
    ...(row.kind && row.kind !== "normal" ? { kind: row.kind } : {}),
    name: String(row.name ?? ""),
    sortOrder: coercedNumberOrUndefined(row.sort_order ?? row.sortOrder) ?? 0,
    parentFolderId: nonEmptyStringOrNull(row.parent_folder_id ?? row.parentFolderId),
    projectPageId: nonEmptyStringOrNull(row.project_page_id ?? row.projectPageId),
    settings: recordOrEmptyFromJson(row.settings),
    archived: Boolean(row.archived),
    status: row.status, version: Number(row.version),
  };
  const createdAt = timestampTextOrUndefined(row.created_at ?? row.createdAt);
  if (createdAt !== undefined) folder.createdAt = createdAt;
  const updatedAt = timestampTextOrUndefined(row.updated_at ?? row.updatedAt);
  if (updatedAt !== undefined) folder.updatedAt = updatedAt;
  return [folder];
}

function sessionAssignmentEntry(
  row: Record<string, unknown>,
): Array<[string, CatalogSessionAssignment]> {
  const sessionId = nonEmptyStringOrNull(row.session_id ?? row.sessionId);
  if (sessionId === null) return [];
  return [[sessionId, {
    folderId: nonEmptyStringOrNull(row.folder_id ?? row.folderId),
    displayName: nonEmptyStringOrNull(row.display_name ?? row.displayName),
  }]];
}
