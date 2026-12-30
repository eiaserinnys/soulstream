import { readCardOpen, readCardLookups } from "./card_open.js";
import type { Presets } from "../card_policy.js";
import { cardNowHistoryLatest, nowHistoryQuery, projectNowHistory } from "../card_now_history.js";
import type { FolderActorParams, CardMutationSnapshot, CardRow, FolderRow, FolderSnapshot, FolderOperationRow, FolderOperationTargetKind, ProjectedCard, SqlClient, RepositorySql } from "./card_types.js";
import { normalizeOperation } from "./card_models.js";
import { projectCardActivity, cardActivityQuery, projectActivityRows } from "../card_latest_activity.js";
import { completedCardCursor, pagedCardCursor, type CompletedCardQuery, type PagedCardQuery } from "../completed_card_query.js";
import { projectCardAttachmentRows, projectCardQuestionRows } from "../card_attachment_projection.js";
import { readCardDependencies } from "../card_dependencies.js";
import { setTimeout as sleep } from "node:timers/promises";
import { isRetryableTransactionError } from "../../node/event_ingress_retry_policy.js";

export type CardAccessMeta = {created_by_user_id?:string} & Pick<CardRow, "id" | "folder_id" | "assignee_session_id" | "node_id">;
export type CardPrimarySession = { session_id: string; node_id: string | null };

const TRANSACTION_RETRY_DELAYS_MS = [25, 75, 150];

export class CardRepositoryRead {
  constructor(
    protected readonly sql: SqlClient,
    private readonly corsAllowedOrigins: readonly string[] = [],
  ) {}
  async transaction<T>(callback: (sql: RepositorySql) => Promise<T>): Promise<T> {
    for (const delayMs of TRANSACTION_RETRY_DELAYS_MS) {
      try {
        return await this.sql.begin(callback);
      } catch (error) {
        if (!isRetryableTransactionError(error)) throw error;
        await sleep(delayMs);
      }
    }
    return await this.sql.begin(callback);
  }
  async getFolder(folderId: string): Promise<FolderRow | null> {
    return (await this.sql<FolderRow[]>`SELECT * FROM folders WHERE id=${folderId}`)[0] ?? null;
  }
  async getFolderForUpdateTx(sql: RepositorySql, folderId: string): Promise<FolderRow> {
    const folder=(await sql<FolderRow[]>`SELECT * FROM folders WHERE id=${folderId} FOR UPDATE`)[0];
    if (!folder) throw Object.assign(new Error("Folder not found"),{ statusCode:404 });
    return folder;
  }
  async getSnapshot(folderId: string, includeCompleted = true, allowedFolderIds: readonly string[] | null = null): Promise<FolderSnapshot | null> {
    const folder = await this.getFolder(folderId);
    if (!folder) return null;
    return { folder, cards: await this.projectCards(await this.listCards({ folderId, includeArchived: true, includeCompleted }), allowedFolderIds) };
  }
  /**
   * One-card answer for a mutation. Folder-target operations read no card at all;
   * a card target is projected only when it still lives in that folder.
   */
  async getMutationSnapshot(folderId: string, targetKind: FolderOperationTargetKind, targetId: string): Promise<CardMutationSnapshot | null> {
    const folder = await this.getFolder(folderId);
    if (!folder) return null;
    if (targetKind !== "card") return { folder, card: null };
    const card = await this.getCard(targetId);
    if (!card || card.folder_id !== folderId) return { folder, card: null };
    return { folder, card: (await this.projectCards([card]))[0] as ProjectedCard };
  }
  async listFolders(params: { visibleIds?:readonly string[]|null; folderId: string | null; includeArchived?: boolean; limit?: number; offset?: number }) {
    return await this.sql<FolderRow[]>`SELECT * FROM folders
      WHERE parent_folder_id IS NOT DISTINCT FROM ${params.folderId}
        AND (${params.visibleIds ?? null}::text[] IS NULL OR id=ANY(${params.visibleIds ?? null}::text[]))
        AND (${params.includeArchived ?? false} OR archived=FALSE) AND id NOT IN ('claude','llm')
      ORDER BY sort_order,name,id LIMIT ${params.limit ?? 100} OFFSET ${params.offset ?? 0}`;
  }
  async listCards(params: { folderId?: string | null; status?: string | null; includeArchived?: boolean; includeCompleted?: boolean; allowedFolderIds?: readonly string[] | null; order?: "position" | "status_changed" } = {}) {
    const folderId = params.folderId ?? null, status = params.status ?? null, allowed = params.allowedFolderIds ?? null;
    const includeArchived = params.includeArchived ?? false, includeCompleted = params.includeCompleted ?? true;
    if (params.order === "status_changed") return await this.sql<CardRow[]>`SELECT * FROM cards
      WHERE (${folderId}::text IS NULL OR folder_id=${folderId})
        AND (${status}::text IS NULL OR status=${status})
        AND (${includeArchived} OR archived=FALSE)
        AND (${includeCompleted} OR status <> 'done')
        AND (${allowed}::text[] IS NULL OR folder_id=ANY(${allowed}::text[]))
      ORDER BY status_changed_at DESC,id COLLATE "C" DESC`;
    return await this.sql<CardRow[]>`SELECT * FROM cards
      WHERE (${folderId}::text IS NULL OR folder_id=${folderId})
        AND (${status}::text IS NULL OR status=${status})
        AND (${includeArchived} OR archived=FALSE)
        AND (${includeCompleted} OR status <> 'done')
        AND (${allowed}::text[] IS NULL OR folder_id=ANY(${allowed}::text[]))
      ORDER BY folder_id COLLATE "C",position_key COLLATE "C",id`;
  }
  async listCompletedCards(params: CompletedCardQuery) {
    const rows = await this.sql<(CardRow & { cursor_time: string })[]>`SELECT cards.*,completed_at::text AS cursor_time FROM cards
      WHERE status='done' AND archived=FALSE AND completed_at IS NOT NULL
        AND (${params.folderId ?? null}::text IS NULL OR folder_id=${params.folderId ?? null})
        AND (${params.allowedFolderIds ?? null}::text[] IS NULL OR folder_id=ANY(${params.allowedFolderIds ?? null}::text[]))
        AND (${params.completedFrom ?? null}::timestamptz IS NULL OR completed_at >= ${params.completedFrom ?? null}::timestamptz)
        AND (${params.completedBefore ?? null}::timestamptz IS NULL OR completed_at < ${params.completedBefore ?? null}::timestamptz)
        AND (${params.q ?? ""} = '' OR strpos(lower(title),lower(${params.q ?? ""})) > 0 OR strpos(lower(request),lower(${params.q ?? ""})) > 0)
        AND (${params.after?.time ?? null}::text::timestamptz IS NULL OR (completed_at,id COLLATE "C") < (${params.after?.time ?? null}::text::timestamptz,${params.after?.id ?? null}::text COLLATE "C"))
      ORDER BY completed_at DESC,id COLLATE "C" DESC LIMIT ${params.limit + 1}`;
    const page = rows.slice(0,params.limit), last = page.at(-1);
    const nextCursor = rows.length > params.limit && last ? completedCardCursor(last.cursor_time,last.id) : null;
    const cards = page.map(({ cursor_time: _cursorTime, ...card }) => card as CardRow);
    return { cards: await this.projectCards(cards,params.allowedFolderIds), nextCursor };
  }
  async listPagedCards(params: PagedCardQuery) {
    // PostgreSQL does not allow a SELECT alias in WHERE, so the ranked rows are filtered one level out.
    const rows = await this.sql<(CardRow & { status_rank: number; cursor_time: string })[]>`SELECT * FROM (
      SELECT cards.*,
        CASE status WHEN 'todo' THEN 1 WHEN 'queued' THEN 2 WHEN 'running' THEN 3 WHEN 'blocked' THEN 4
          WHEN 'supervisor_review' THEN 5 WHEN 'review' THEN 5 WHEN 'on_hold' THEN 6 WHEN 'done' THEN 7 WHEN 'cancelled' THEN 8 ELSE 9 END AS status_rank,
        status_changed_at::text AS cursor_time
      FROM cards
      WHERE archived=FALSE
        AND (${params.folderId ?? null}::text IS NULL OR folder_id=${params.folderId ?? null})
        AND (${params.status ?? null}::text IS NULL OR status=${params.status ?? null})
        AND (${params.statuses ?? null}::text[] IS NULL OR status=ANY(${params.statuses ?? null}::text[]))
        AND (${params.allowedFolderIds ?? null}::text[] IS NULL OR folder_id=ANY(${params.allowedFolderIds ?? null}::text[]))
        AND (${params.includeClosed} OR status NOT IN ('done','cancelled'))
        AND (${params.q ?? ""} = '' OR strpos(lower(title),lower(${params.q ?? ""})) > 0
          OR strpos(lower(request),lower(${params.q ?? ""})) > 0
          OR strpos('#' || COALESCE(number::text,''),lower(${params.q ?? ""})) > 0)
    ) ranked
    WHERE (${params.after?.rank ?? null}::int IS NULL OR status_rank > ${params.after?.rank ?? null}::int
      OR (status_rank = ${params.after?.rank ?? null}::int
        AND (status_changed_at,id COLLATE "C") < (${params.after?.time ?? null}::text::timestamptz,${params.after?.id ?? null}::text COLLATE "C")))
    ORDER BY status_rank ASC,status_changed_at DESC,id COLLATE "C" DESC LIMIT ${params.limit + 1}`;
    const page = rows.slice(0,params.limit), last = page.at(-1);
    const nextCursor = rows.length > params.limit && last ? pagedCardCursor(Number(last.status_rank),last.cursor_time,last.id) : null;
    const cards = page.map(({ status_rank: _statusRank, cursor_time: _cursorTime, ...card }) => card as CardRow);
    return { cards: await this.projectCards(cards,params.allowedFolderIds), nextCursor };
  }
  detachedSessionsQuery(cardId:string) {
    return this.sql<Record<string,unknown>[]>
      `SELECT s.session_id,s.card_id,s.display_name,s.node_id,s.agent_id,s.status,s.created_at,s.caller_session_id,s.updated_at
        FROM sessions s JOIN card_detached_sessions d ON d.session_id=s.session_id WHERE d.card_id=${cardId}
        ORDER BY d.detached_at,s.session_id`;
  }

  async openCard(id: string, allowed: readonly string[] | null, actor?: FolderActorParams,
    presets?: Presets, authorize?: (folderId: string) => boolean) {
    const sql = this.sql;
    const open = await readCardOpen(sql,id,allowed,sql<CardRow[]>`SELECT * FROM cards WHERE id=${id}`,{
      reports: this.reportsQuery(id), questions: this.questionsQuery(id), comments: this.commentsQuery(id),
      sessions: this.sessionsQuery(id), descendants: this.descendantsQuery(id), detached: this.detachedSessionsQuery(id),
      notes: this.notesQuery(id), history: nowHistoryQuery(sql,id), status: this.statusHistoryQuery(id),
      activity: cardActivityQuery(sql,[id]),
    },actor,presets);
    if (!open) return null;
    const { card, rows, dependencies, links } = open;
    const detach = authorize?.(card.folder_id);
    const { reports, comments, notes, questions } = rows;
    const lookups = await readCardLookups(sql,id,[card,...reports,...comments,...notes],questions,
      this.corsAllowedOrigins,detach ? card : undefined);
    const [projected,...sources] = lookups.projected;
    const [active] = projectActivityRows([projected as CardRow],rows.activity);
    const current = Object.assign(active!, { links }, dependencies ? { dependsOn: dependencies } : {});
    const history = projectNowHistory(id,rows.history);
    const detail = {
      card: current, reports: sources.slice(0,reports.length), questions: lookups.questions(questions),
      comments: sources.slice(reports.length,reports.length+comments.length),
      notes: sources.slice(reports.length+comments.length),
      sessions: rows.sessions, descendantSessions: rows.descendants, detachedSessions: rows.detached,
      nowHistory: history.items, nowHistoryTotal: history.total, nowHistoryCursor: history.cursor,
      statusHistory: buildStatusHistory(rows.status),
    };
    return { detail, detachAgents: lookups.detachAgents, transitions: open.allowedTransitions(current) };
  }
  async getCard(cardId: string): Promise<CardRow | null> {
    return (await this.sql<CardRow[]>`SELECT * FROM cards WHERE id=${cardId}`)[0] ?? null;
  }
  async getCardAccessMeta(cardId: string): Promise<CardAccessMeta | null> {
    return (await this.sql<CardAccessMeta[]>`SELECT id,folder_id,assignee_session_id,node_id,created_by_user_id FROM cards WHERE id=${cardId}`)[0] ?? null;
  }
  async projectCards(cards: readonly CardRow[], allowedFolderIds: readonly string[] | null = null) {
    const [withActivity, projected, dependencies] = await Promise.all([
      projectCardActivity(this.sql, cards),
      projectCardAttachmentRows(this.sql, cards, undefined, this.corsAllowedOrigins),
      readCardDependencies(this.sql, cards.map(card => card.id), allowedFolderIds),
    ]);
    return projected.map((card, index) => {
      const { dependsOn: _previous, ...rest } = card;
      return { ...rest, latest_activity: withActivity[index]!.latest_activity,
        ...(dependencies.has(card.id) ? { dependsOn: dependencies.get(card.id)! } : {}) } as (typeof withActivity)[number];
    });
  }
  private reportsQuery(cardId: string) {
    return this.sql<Record<string, unknown>[]>`SELECT * FROM card_reports WHERE card_id=${cardId} ORDER BY created_at DESC,id DESC`;
  }
  async listReports(cardId: string) {
    const rows = await this.reportsQuery(cardId);
    return this.projectSourceRows(cardId, rows);
  }
  private questionsQuery(cardId: string) {
    return this.sql<Record<string, unknown>[]>`SELECT * FROM card_questions WHERE card_id=${cardId} ORDER BY asked_at,id`;
  }
  async listQuestions(cardId: string) {
    const rows = await this.questionsQuery(cardId);
    return projectCardQuestionRows(this.sql, rows, cardId);
  }
  private commentsQuery(cardId: string) {
    return this.sql<Record<string, unknown>[]>`SELECT * FROM card_comments WHERE card_id=${cardId} AND kind<>'note' ORDER BY created_at,id`;
  }
  async listComments(cardId: string) {
    const rows = await this.commentsQuery(cardId);
    return this.projectSourceRows(cardId, rows);
  }
  async listCardNotes(cardId: string, limit=20, before?:string) {
    const cursor=before === undefined ? null : (await this.sql<{id:string;created_at:Date}[]>`
      SELECT id,created_at FROM card_comments WHERE card_id=${cardId} AND id=${before} AND kind='note'
    `)[0] ?? null;
    if (before !== undefined && !cursor)
      throw Object.assign(new Error("이 카드의 노트 커서를 지정하세요"),{statusCode:422,code:"INVALID_CARD_REQUEST"});
    const rows=await this.sql<Record<string,unknown>[]>`SELECT * FROM card_comments
      WHERE card_id=${cardId} AND kind='note'
        AND (${cursor?.id ?? null}::text IS NULL OR (created_at,id)<(${cursor?.created_at ?? null}::timestamptz,${cursor?.id ?? null}::text))
      ORDER BY created_at DESC,id DESC LIMIT ${limit+1}`;
    const hasMore=rows.length>limit;
    const notes=await this.projectSourceRows(cardId, rows.slice(0,limit));
    return {notes,nextCursor:hasMore && notes.length>0 ? String(notes.at(-1)!.id) : null};
  }
  private notesQuery(cardId: string) {
    return this.sql<Record<string,unknown>[]>`SELECT * FROM card_comments
      WHERE card_id=${cardId} AND kind='note' ORDER BY created_at,id`;
  }
  async listAllCardNotes(cardId:string) {
    const rows = await this.notesQuery(cardId);
    return this.projectSourceRows(cardId, rows);
  }
  listCardNowHistory(cardId:string) { return cardNowHistoryLatest(this.sql,cardId); }
  private statusHistoryQuery(cardId: string) {
    return this.sql<StatusHistorySourceRow[]>`SELECT payload_json,actor_kind,actor_session_id,created_at FROM folder_operations
      WHERE target_kind='card' AND target_id=${cardId} AND jsonb_typeof(payload_json->'status')='string'
      ORDER BY created_at DESC,id DESC LIMIT 20`;
  }
  /** 상태가 바뀐 기록만, nowHistory와 같은 정렬과 개수로 돌려준다. */
  async listCardStatusHistory(cardId:string) {
    const rows=await this.statusHistoryQuery(cardId);
    return buildStatusHistory(rows);
  }
  async listConfirmedItemsSinceLastCommentDelivery(cardId:string, throughAt:Date) {
    const rows=await this.sql<{item_id:number}[]>`SELECT DISTINCT (o.payload_json->>'item_id')::integer AS item_id
      FROM folder_operations o
      WHERE o.target_kind='card' AND o.target_id=${cardId}
        AND o.operation_type='confirm_card_item'
        AND o.payload_json->>'confirmed'='true'
        AND o.created_at > COALESCE(
          (SELECT MAX(delivered_at) FROM card_comments
           WHERE card_id=${cardId} AND author_kind='user' AND kind IN ('comment','spoken')),
          '-infinity'::timestamptz)
        AND o.created_at <= ${throughAt}
      ORDER BY item_id`;
    return rows.map(row=>row.item_id);
  }
  async getComment(cardId: string, commentId: string) {
    const row = (await this.sql<Record<string, unknown>[]>`SELECT * FROM card_comments WHERE card_id=${cardId} AND id=${commentId}`)[0] ?? null;
    return row ? (await this.projectSourceRows(cardId, [row]))[0]! : null;
  }
  async markCommentDelivered(cardId: string, commentId: string) {
    const rows = await this.sql`UPDATE card_comments SET delivered_at=NOW()
      WHERE card_id=${cardId} AND id=${commentId} AND delivered_at IS NULL RETURNING id`;
    return rows.length > 0;
  }
  private sessionsQuery(cardId: string) {
    return this.sql<Record<string, unknown>[]>`WITH target AS (SELECT ${cardId}::text AS card_id)
      SELECT s.session_id,s.card_id,s.display_name,s.node_id,s.agent_id,s.status,s.created_at,s.caller_session_id,s.updated_at
      FROM sessions s WHERE s.card_id=(SELECT card_id FROM target)
      UNION
      SELECT s.session_id,s.card_id,s.display_name,s.node_id,s.agent_id,s.status,s.created_at,s.caller_session_id,s.updated_at
      FROM cards c JOIN sessions s ON s.session_id=c.assignee_session_id
      WHERE c.id=(SELECT card_id FROM target) AND c.assignee_kind='session'
      ORDER BY created_at,session_id`;
  }
  async listSessions(cardId: string) {
    return await this.sessionsQuery(cardId);
  }
  async getCardPrimarySession(cardId: string): Promise<CardPrimarySession | null> {
    return (await this.sql<CardPrimarySession[]>`WITH target AS (SELECT ${cardId}::text AS card_id)
      SELECT session_id,node_id FROM (
        SELECT s.session_id,s.node_id,s.created_at FROM sessions s WHERE s.card_id=(SELECT card_id FROM target)
        UNION
        SELECT s.session_id,s.node_id,s.created_at FROM cards c JOIN sessions s ON s.session_id=c.assignee_session_id
        WHERE c.id=(SELECT card_id FROM target) AND c.assignee_kind='session'
      ) linked
      ORDER BY created_at,session_id LIMIT 1`)[0] ?? null;
  }
  private descendantsQuery(cardId: string) {
    return this.sql<Record<string, unknown>[]>`WITH RECURSIVE seed AS (
      SELECT s.session_id FROM sessions s WHERE s.card_id=${cardId}
      UNION
      SELECT s.session_id FROM cards c JOIN sessions s ON s.session_id=c.assignee_session_id
      WHERE c.id=${cardId} AND c.assignee_kind='session' AND s.card_id IS NULL
    ), tree AS (
      SELECT s.session_id, 0 AS depth, ARRAY[s.session_id] AS visited
      FROM seed s
      WHERE NOT EXISTS (SELECT 1 FROM cards other WHERE other.assignee_session_id=s.session_id AND other.id<>${cardId})
      UNION ALL
      SELECT child.session_id, parent.depth + 1, parent.visited || child.session_id
      FROM tree parent JOIN sessions child ON child.caller_session_id=parent.session_id
      WHERE parent.depth < 64 AND NOT (child.session_id=ANY(parent.visited))
        AND (child.card_id IS NULL OR child.card_id=${cardId})
        AND NOT EXISTS (SELECT 1 FROM cards other WHERE other.assignee_session_id=child.session_id
          AND other.id<>${cardId})
    )
    SELECT DISTINCT s.session_id,s.card_id,s.display_name,s.node_id,s.agent_id,s.status,s.created_at,s.caller_session_id,s.updated_at
    FROM tree JOIN sessions s USING(session_id)
    WHERE s.card_id IS DISTINCT FROM ${cardId}
      AND NOT EXISTS (SELECT 1 FROM cards c WHERE c.id=${cardId} AND c.assignee_kind='session' AND c.assignee_session_id=s.session_id)
    ORDER BY s.created_at,s.session_id`;
  }
  async listDescendantSessions(cardId: string) {
    return await this.descendantsQuery(cardId);
  }
  async getOperationByIdempotencyKey(key: string): Promise<FolderOperationRow | null> {
    const row=(await this.sql<FolderOperationRow[]>`SELECT * FROM folder_operations WHERE idempotency_key=${key}`)[0];
    return row ? normalizeOperation(row) : null;
  }
  async listOperations(folderId: string, limit=50, offset=0) {
    // Check reservations contain private routing data. Exclude them before paginating HTTP and MCP history.
    return (await this.sql<FolderOperationRow[]>`SELECT * FROM folder_operations WHERE folder_id=${folderId}
      AND operation_type <> 'team_check'
      ORDER BY created_at DESC,id DESC LIMIT ${limit} OFFSET ${offset}`).map(normalizeOperation);
  }

  private async projectSourceRows(cardId: string, rows: Record<string, unknown>[]) {
    return projectCardAttachmentRows(this.sql, rows, cardId, this.corsAllowedOrigins);
  }
}

export type StatusHistorySourceRow = { payload_json:Record<string,unknown>;actor_kind:string;actor_session_id:string | null;created_at:Date };
/** 최신순으로 읽은 행을 오래된 순으로 뒤집고, 상태가 적힌 행만 남긴다. */
export function buildStatusHistory(rows:readonly StatusHistorySourceRow[]) {
  return rows.filter(row=>typeof row.payload_json.status==="string").slice().reverse().map(row=>({
    status:row.payload_json.status as string,
    at:row.created_at.toISOString(),
    actorKind:row.actor_kind,
    sessionId:row.actor_session_id,
  }));
}
