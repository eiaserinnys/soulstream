import { personalPageFlags, projectStars } from "./person_stars.js";
import type { LiveDbSqlResolver } from "../runtime/live_db_sql.js";
import { serializeCardRow } from "../folders/folder_contracts.js";
import { serializeSessionRow } from "../runtime/live_session_serialization.js";
import type {
  PlannerReader,
  PlannerReadProvider,
  PlannerPageInput,
  PlannerTodayDto,
  PlannerFolderDetailDto,
} from "./planner_contract.js";
import {
  blockDto,
  pageDto,
  decodeCursor,
  decodeStarredFolderCursor,
  sliceRows,
} from "./planner_repository_reads.js";
import { loadPlannerFolders } from "./planner_aggregate_query.js";
import { moveStarredFolderOrder } from "./planner_starred_page_order.js";
import { projectCardActivity } from "../cards/card_latest_activity.js";

export class PlannerRepository implements PlannerReadProvider {
  constructor(private readonly resolver: LiveDbSqlResolver) {}
  async moveStarredFolder(input: { pageId: string; beforePageId: string | null }) {
    return moveStarredFolderOrder(this.resolver, input);
  }
  async getStarredFolders(input: PlannerPageInput, reader: PlannerReader) {
    const sql = await this.resolver.resolveSql();
    const cursor = decodeStarredFolderCursor(input.cursor);
    const viewer = reader.viewer;
    const rows = viewer
      ? await sql`
      SELECT * FROM (${projectStars(sql, viewer)}) stars
      WHERE position IS NOT NULL AND (${cursor?.position ?? null}::bigint IS NULL
        OR (position::bigint,page_id) > (${cursor?.position ?? null}::bigint,${cursor?.second ?? ""}))
      ORDER BY position::bigint,page_id LIMIT ${input.limit + 1}
    `
      : await sql`
      SELECT f.id, p.id AS page_id, o.position::text AS position
      FROM planner_starred_page_order o JOIN pages p ON p.id = o.page_id
      JOIN folders f ON f.project_page_id = p.id
      WHERE (${reader.visible}::text[] IS NULL OR f.id=ANY(${reader.visible}::text[])) AND NOT f.archived AND NOT p.archived
        AND f.id NOT IN ('claude', 'llm') AND p.metadata->'starred' = 'true'::jsonb
        AND (${cursor?.position ?? null}::bigint IS NULL OR (o.position, p.id) > (${cursor?.position ?? null}::bigint, ${cursor?.second ?? ""}))
      ORDER BY o.position, p.id LIMIT ${input.limit + 1}
    `;
    const slice = sliceRows(
      rows,
      input.limit,
      "starred-folder",
      (r) => [String(r.position), String(r.page_id)],
      (r) => String(r.id),
    );
    const items = await loadPlannerFolders(sql, slice.items);
    if (viewer || reader.visible)
      for (const item of items) {
        Object.assign(item, await projectPage(reader, item.page));
        item.page.metadata.starred = true;
        item.folder = folderDto(item.folder, reader, [item.page.id]);
      }
    return { items, nextCursor: slice.nextCursor };
  }
  async getToday(reader: PlannerReader): Promise<PlannerTodayDto> {
    const sql = await this.resolver.resolveSql();
    const review =
      await sql`SELECT session_id FROM sessions WHERE review_state = 'needs_review' AND (${reader.sessions}::text[] IS NULL OR COALESCE(folder_id,'')=ANY(${reader.sessions}::text[]))
      AND (${reader.summaryViewer ?? null}::text IS NULL OR NOT summary_run OR agent_owner_user_id::text = ${reader.summaryViewer ?? null})
      ORDER BY updated_at DESC, session_id DESC LIMIT 50`;
    const cards = await projectCardActivity(
      sql,
      await sql`SELECT c.* FROM cards c JOIN folders f ON f.id=c.folder_id
      WHERE (${reader.visible}::text[] IS NULL OR c.folder_id=ANY(${reader.visible}::text[])) AND NOT c.archived AND NOT f.archived AND c.status IN ('review','running','queued','blocked')
      ORDER BY (CASE WHEN c.status='queued' THEN c.queue_position_key END) COLLATE "C" NULLS LAST,c.status_changed_at DESC,c.id`,
    );
    const byStatus = (status: string) => cards.filter((c) => c.status === status).map(serializeCardRow);
    return {
      attention: cards.filter((c) => c.status === "review" || c.status === "blocked").map(serializeCardRow),
      running: byStatus("running"),
      queued: byStatus("queued"),
      reviewSessionIds: review.map((r) => String(r.session_id)),
    };
  }
  async getFolder(
    folderId: string,
    input: { limit: number; includeCompleted?: boolean },
    reader: PlannerReader,
  ): Promise<PlannerFolderDetailDto | null> {
    const sql = await this.resolver.resolveSql();
    if (reader.visible && !reader.visible.includes(folderId)) return null;
    const [row] = await sql`SELECT to_jsonb(f) AS folder, to_jsonb(p) - 'snapshot' - 'state_vector' AS page
      FROM folders f JOIN pages p ON p.id = f.project_page_id WHERE f.id = ${folderId}`;
    if (!row) return null;
    const page = pageDto(row.page as Record<string, unknown>);
    const permissions = await projectPage(reader, page);
    const blocks = !permissions.canOpenPage
      ? []
      : await sql`SELECT b.* FROM blocks b WHERE b.page_id = ${page.id}
      AND (b.block_type <> 'session_ref' OR ${reader.sessions}::text[] IS NULL OR EXISTS (
        SELECT 1 FROM sessions s WHERE s.session_id=b.properties->>'sessionId'
          AND COALESCE(s.folder_id,'')=ANY(${reader.sessions}::text[])
          AND (${reader.summaryViewer ?? null}::text IS NULL OR NOT s.summary_run OR s.agent_owner_user_id::text = ${reader.summaryViewer ?? null})
      )) ORDER BY b.position_key, b.id`;
    const cards = await projectCardActivity(
      sql,
      await sql`SELECT * FROM cards WHERE folder_id = ${folderId} AND NOT archived
      AND (${input.includeCompleted ?? true} OR status <> 'done') ORDER BY position_key COLLATE "C", id`,
    );
    const stars = reader.viewer ? await personalPageFlags(sql, reader.viewer) : [];
    if (reader.viewer) page.metadata.starred = stars.includes(page.id);
    return {
      folder: folderDto(row.folder as Record<string, unknown>, reader, stars),
      page,
      ...((reader.viewer || reader.visible) && permissions),
      blocks: blocks.map(blockDto),
      cards: cards.map(serializeCardRow),
      subfolders: await this.getSubfolders(folderId, input, reader),
      sessions: await this.getSessions(folderId, input, reader),
    };
  }
  async getSubfolders(folderId: string, input: PlannerPageInput, reader: PlannerReader) {
    const sql = await this.resolver.resolveSql();
    if (reader.visible && !reader.visible.includes(folderId)) return { items: [], nextCursor: null };
    const c = input.cursor ? decodeCursor(input.cursor, "subfolder") : null;
    const stars = reader.viewer ? await personalPageFlags(sql, reader.viewer) : [];
    const rows = await sql`SELECT * FROM folders WHERE parent_folder_id = ${folderId} AND NOT archived
      AND (${reader.visible}::text[] IS NULL OR id=ANY(${reader.visible}::text[])) AND id NOT IN ('claude', 'llm') AND (${c?.first ?? null}::integer IS NULL OR (sort_order, id) > (${c?.first ?? null}::integer, ${c?.second ?? ""}))
      ORDER BY sort_order, id LIMIT ${input.limit + 1}`;
    return sliceRows(
      rows,
      input.limit,
      "subfolder",
      (r) => [String(r.sort_order), String(r.id)],
      (r) => folderDto(r, reader, stars),
    );
  }
  async getSessions(folderId: string, input: PlannerPageInput, reader: PlannerReader) {
    const sql = await this.resolver.resolveSql();
    if (reader.visible && !reader.visible.includes(folderId)) return { items: [], nextCursor: null };
    const c = input.cursor ? decodeCursor(input.cursor, "session") : null;
    const [project] = await sql`SELECT project_page_id FROM folders WHERE id=${folderId}`;
    const refs =
      project?.project_page_id && (await reader.can(String(project.project_page_id), "view"))
        ? String(project.project_page_id)
        : null;
    const rows = await sql`SELECT s.*, EXISTS (
        SELECT 1 FROM session_event_archives a
        WHERE a.session_id = s.session_id AND a.state IN ('committed', 'thawed')
      ) AS history_archived,
      to_char(s.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_cursor
      FROM sessions s WHERE (${reader.sessions}::text[] IS NULL OR COALESCE(s.folder_id,'')=ANY(${reader.sessions}::text[])) AND (s.folder_id = ${folderId} OR EXISTS (
        SELECT 1 FROM folders f JOIN blocks b ON b.page_id = f.project_page_id
        WHERE f.id = ${folderId} AND b.page_id=${refs} AND b.block_type = 'session_ref' AND b.properties->>'sessionId' = s.session_id

      )) AND (${reader.summaryViewer ?? null}::text IS NULL OR NOT s.summary_run OR s.agent_owner_user_id::text = ${reader.summaryViewer ?? null}) AND (${c?.first ?? null}::text IS NULL OR (s.updated_at, s.session_id) < (${c?.first ?? null}::timestamptz, ${c?.second ?? ""}))
      ORDER BY s.updated_at DESC, s.session_id DESC LIMIT ${input.limit + 1}`;
    return sliceRows(
      rows,
      input.limit,
      "session",
      (r) => [String(r.updated_cursor), String(r.session_id)],
      (r) => ({
        ...serializeSessionRow(r),
        agentSessionId: String(r.session_id),
        status: String(r.status),
        eventCount: 0,
      }),
    );
  }
}

async function projectPage(reader: PlannerReader, page: PlannerFolderDetailDto["page"]) {
  const canOpenPage = await reader.can(page.id, "view");
  const canEditPage = canOpenPage && (await reader.can(page.id, "edit"));
  if (!canOpenPage) page.metadata = {};
  return { canOpenPage, canEditPage };
}

function folderDto(row: Record<string, unknown>, reader: PlannerReader, stars: unknown[]) {
  const folder = serializeCardRow(row);
  if (!reader.viewer && !reader.visible) return folder;
  const {
    id,
    name,
    parentFolderId,
    projectPageId,
    settings,
    archived,
    status,
    version,
    sortOrder,
    createdAt,
    updatedAt,
  } = folder;
  return {
    id,
    name,
    parentFolderId: reader.visible && !reader.visible.includes(String(parentFolderId)) ? null : parentFolderId,
    projectPageId,
    settings,
    archived,
    status,
    version,
    sortOrder,
    createdAt,
    updatedAt,
    starred: stars.includes(projectPageId),
  };
}
