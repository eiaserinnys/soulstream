import { browserStars, projectStars } from "./person_stars.js";
import type { LiveDbSqlResolver } from "../runtime/live_db_sql.js";
import { serializeCardRow } from "../folders/folder_contracts.js";
import { serializeSessionRow } from "../runtime/live_session_serialization.js";
import type { PlannerReadProvider, PlannerPageInput, PlannerTodayDto, PlannerFolderDetailDto } from "./planner_contract.js";
import { blockDto, pageDto, decodeCursor, decodeStarredFolderCursor, sliceRows } from "./planner_repository_reads.js";
import { loadPlannerFolders } from "./planner_aggregate_query.js";
import { moveStarredFolderOrder } from "./planner_starred_page_order.js";
import { projectCardActivity } from "../cards/card_latest_activity.js";

export class PlannerRepository implements PlannerReadProvider {
  constructor(private readonly resolver: LiveDbSqlResolver) {}
  async moveStarredFolder(input: { pageId: string; beforePageId: string | null }) {
    return moveStarredFolderOrder(this.resolver, input);
  }
  async getStarredFolders(input: PlannerPageInput) {
    const sql = await this.resolver.resolveSql();
    const cursor = decodeStarredFolderCursor(input.cursor);
    const viewer = browserStars.getStore();
    const rows = viewer ? await sql`
      SELECT * FROM (${projectStars(sql,viewer)}) stars
      WHERE position IS NOT NULL AND (${cursor?.position ?? null}::bigint IS NULL
        OR (position::bigint,page_id) > (${cursor?.position ?? null}::bigint,${cursor?.second ?? ""}))
      ORDER BY position::bigint,page_id LIMIT ${input.limit+1}
    ` : await sql`
      SELECT f.id, p.id AS page_id, o.position::text AS position
      FROM planner_starred_page_order o JOIN pages p ON p.id = o.page_id
      JOIN folders f ON f.project_page_id = p.id
      WHERE NOT f.archived AND NOT p.archived
        AND f.id NOT IN ('claude', 'llm') AND p.metadata->'starred' = 'true'::jsonb
        AND (${cursor?.position ?? null}::bigint IS NULL OR (o.position, p.id) > (${cursor?.position ?? null}::bigint, ${cursor?.second ?? ""}))
      ORDER BY o.position, p.id LIMIT ${input.limit + 1}
    `;
    const slice = sliceRows(rows, input.limit, "starred-folder", r => [String(r.position), String(r.page_id)], r => String(r.id));
    const items = await loadPlannerFolders(sql, slice.items);
    if (viewer) for (const item of items) item.page.metadata = {...item.page.metadata, starred:true};
    return { items, nextCursor: slice.nextCursor };
  }
  async getToday(): Promise<PlannerTodayDto> {
    const sql = await this.resolver.resolveSql();
    const review = await sql`SELECT session_id FROM sessions WHERE review_state = 'needs_review'
      ORDER BY updated_at DESC, session_id DESC LIMIT 50`;
    const cards = await projectCardActivity(sql, await sql`SELECT c.* FROM cards c JOIN folders f ON f.id=c.folder_id
      WHERE NOT c.archived AND NOT f.archived AND c.status IN ('review','running','queued','blocked')
      ORDER BY (CASE WHEN c.status='queued' THEN c.queue_position_key END) COLLATE "C" NULLS LAST,c.status_changed_at DESC,c.id`);
    const byStatus = (status: string) => cards.filter(c=>c.status === status).map(serializeCardRow);
    return { attention: cards.filter(c=>c.status === 'review' || c.status === 'blocked').map(serializeCardRow),
      running: byStatus('running'), queued: byStatus('queued'),
      reviewSessionIds: review.map(r => String(r.session_id)) };
  }
  async getFolder(folderId: string, input: { limit: number; includeCompleted?: boolean }): Promise<PlannerFolderDetailDto | null> {
    const sql = await this.resolver.resolveSql();
    const [row] = await sql`SELECT to_jsonb(f) AS folder, to_jsonb(p) - 'snapshot' - 'state_vector' AS page
      FROM folders f JOIN pages p ON p.id = f.project_page_id WHERE f.id = ${folderId}`;
    if (!row) return null;
    const page = pageDto(row.page as Record<string, unknown>);
    const blocks = await sql`SELECT * FROM blocks WHERE page_id = ${page.id} ORDER BY position_key, id`;
    const cards = await projectCardActivity(sql, await sql`SELECT * FROM cards WHERE folder_id = ${folderId} AND NOT archived
      AND (${input.includeCompleted ?? true} OR status <> 'done') ORDER BY position_key COLLATE "C", id`);
    return { folder: serializeCardRow(row.folder as Record<string, unknown>), page, blocks: blocks.map(blockDto),
      cards: cards.map(serializeCardRow), subfolders: await this.getSubfolders(folderId, input),
      sessions: await this.getSessions(folderId, input) };
  }
  async getSubfolders(folderId: string, input: PlannerPageInput) {
    const sql = await this.resolver.resolveSql();
    const c = input.cursor ? decodeCursor(input.cursor, "subfolder") : null;
    const rows = await sql`SELECT * FROM folders WHERE parent_folder_id = ${folderId} AND NOT archived
      AND id NOT IN ('claude', 'llm') AND (${c?.first ?? null}::integer IS NULL OR (sort_order, id) > (${c?.first ?? null}::integer, ${c?.second ?? ""}))
      ORDER BY sort_order, id LIMIT ${input.limit + 1}`;
    return sliceRows(rows, input.limit, "subfolder", r => [String(r.sort_order), String(r.id)], serializeCardRow);
  }
  async getSessions(folderId: string, input: PlannerPageInput) {
    const sql = await this.resolver.resolveSql();
    const c = input.cursor ? decodeCursor(input.cursor, "session") : null;
    const rows = await sql`SELECT s.*, EXISTS (
        SELECT 1 FROM session_event_archives a
        WHERE a.session_id = s.session_id AND a.state IN ('committed', 'thawed')
      ) AS history_archived,
      to_char(s.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_cursor
      FROM sessions s WHERE (s.folder_id = ${folderId} OR EXISTS (
        SELECT 1 FROM folders f JOIN blocks b ON b.page_id = f.project_page_id
        WHERE f.id = ${folderId} AND b.block_type = 'session_ref' AND b.properties->>'sessionId' = s.session_id
      )) AND (${c?.first ?? null}::text IS NULL OR (s.updated_at, s.session_id) < (${c?.first ?? null}::timestamptz, ${c?.second ?? ""}))
      ORDER BY s.updated_at DESC, s.session_id DESC LIMIT ${input.limit + 1}`;
    return sliceRows(rows, input.limit, "session", r => [String(r.updated_cursor), String(r.session_id)], r => ({
      ...serializeSessionRow(r), agentSessionId: String(r.session_id), status: String(r.status), eventCount: 0 }));
  }
}
