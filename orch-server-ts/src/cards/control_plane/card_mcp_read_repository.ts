import { readCardDependencies } from "../card_dependencies.js";
import { parseCardSearchQuery } from "@soulstream/search-contract";
import { MCP_SEARCH_TIMEOUT_MS, withSearchDeadline } from "../../search/team_deadline.js";
import type { CardRow, FolderActorParams, RepositorySql, SqlClient } from "./card_types.js";
import { createHash } from "node:crypto";
import { readCardOpen } from "./card_open.js";
import type { Presets, transitionsFromFacts } from "../card_policy.js";

export const CARD_MCP_READ_KINDS = [
  "request", "brief", "attachments", "comments", "notes", "reports", "sessions", "now_history", "questions_history",
] as const;
export type CardMcpReadKind = (typeof CARD_MCP_READ_KINDS)[number];
export type CardMcpCursorPosition = { timestamp: string; id: string } | { offset: number };

export interface CardMcpListQuery {
  folderId: string | null;
  status: string | null;
  limit: number;
  all: boolean;
  allowedFolderIds: readonly string[] | null;
  after: { folderId: string; positionKey: string; id: string } | null;
}

export interface CardMcpSearchQuery {
  query: string;
  folderId: string | null;
  status: string | null;
  limit: number;
  allowedFolderIds: readonly string[] | null;
  matchMode?: "indexed" | "substring";
  archiveScope?: "card_only" | "card_and_folder";
  includeArchived?: boolean;
  allowPureNumberArchiveBypass?: boolean;
  statuses?: readonly string[];
  includeClosed?: boolean;
  deadlineAt?: number;
  signal?: AbortSignal;
}

export interface CardMcpListRow extends Record<string, unknown> {
  id: string;
  number: number | null;
  folder_id: string;
  position_key: string;
  title: string;
  status: string;
  assignee_kind: string | null;
  assignee_agent_id: string | null;
  assignee_session_id: string | null;
  assignee_user_id: string | null;
  updated_at: Date;
}

export interface CardMcpSearchRow extends Record<string, unknown> {
  id: string;
  number: number | null;
  folder_id: string;
  title: string;
  status: string;
  now: unknown;
  assignee_kind: string | null;
  assignee_agent_id: string | null;
  assignee_session_id: string | null;
  assignee_user_id: string | null;
  updated_at: Date | string;
  folder_name: string;
  archived: boolean;
  exact_number_pin: boolean;
  match_source: string;
  snippet_text: string;
}

export interface CardMcpCurrent {
  card: Record<string, unknown>;
  attachmentRefs: unknown;
  available: {
    request: boolean; brief: boolean; attachments: boolean;
    comments: number; notes: number; reports: number; sessions: number; now_history: number;
  };
  fingerprints: Record<string, string>;
}

interface PageRequest {
  previous?: Record<string,string>;
  actor: FolderActorParams;
  presets?: Presets;
  include: CardMcpReadKind[];
  limit: number;
  textLimit: number;
  cursors: Map<string, CardMcpCursorPosition>;
}
export interface CardMcpSnapshot {
  sql: RepositorySql;
  current: CardMcpCurrent;
  transitions?: ReturnType<typeof transitionsFromFacts>;
  pages?: Map<string, CardMcpSectionPage>;
}
export type CardMcpSectionPage =
  | { kind: "text"; text: string; nextOffset: number | null; truncated: boolean }
  | { kind: "items"; items: Record<string, unknown>[]; next: { timestamp: string; id: string } | { offset: number } | null; truncated: boolean };

interface RecordCursorRow extends Record<string, unknown> { cursor_time: string; cursor_id: string }
const SYSTEM_FOLDER_IDS = ["claude", "llm"] as const;

function httpError(statusCode: number, message: string, code?: string): Error {
  return Object.assign(new Error(message), { statusCode, ...(code ? { code } : {}) });
}

export class CardMcpReadRepository {
  constructor(private readonly sql: SqlClient) {}

  async listCards(query: CardMcpListQuery): Promise<{ rows: CardMcpListRow[]; truncated: boolean }> {
    if (query.folderId && SYSTEM_FOLDER_IDS.includes(query.folderId as (typeof SYSTEM_FOLDER_IDS)[number]))
      return { rows: [], truncated: false };
    if (query.folderId && query.allowedFolderIds !== null && !query.allowedFolderIds.includes(query.folderId))
      throw httpError(403, "Folder access denied", "FOLDER_ACCESS_DENIED");

    const rows = await this.sql<CardMcpListRow[]>`
      SELECT id,number,folder_id,position_key,title,status,assignee_kind,assignee_agent_id,
        assignee_session_id,assignee_user_id,updated_at
      FROM cards
      WHERE archived=FALSE AND folder_id NOT IN ('claude','llm')
        AND (${query.folderId}::text IS NULL OR folder_id=${query.folderId})
        AND (${query.status}::text IS NULL OR status=${query.status})
        AND (${query.allowedFolderIds}::text[] IS NULL OR folder_id=ANY(${query.allowedFolderIds}::text[]))
        AND (${query.after?.folderId ?? null}::text IS NULL OR
          (folder_id COLLATE "C",position_key COLLATE "C",id COLLATE "C") >
          (${query.after?.folderId ?? null}::text COLLATE "C",${query.after?.positionKey ?? null}::text COLLATE "C",
           ${query.after?.id ?? null}::text COLLATE "C"))
      ORDER BY folder_id COLLATE "C",position_key COLLATE "C",id COLLATE "C"
      LIMIT ${query.all ? null : query.limit + 1}
    `;
    const truncated = !query.all && rows.length > query.limit;
    const page = truncated ? rows.slice(0, query.limit) : rows;
    const dependencies = await readCardDependencies(this.sql, page.map(row => row.id), query.allowedFolderIds);
    return { rows: page.map(row => ({ ...row, ...(dependencies.has(row.id) ? { dependsOn: dependencies.get(row.id)! } : {}) })), truncated };
  }

  async listSearchFolders(deadlineAt: number) {
    return withSearchDeadline<{ id: string; parentFolderId: string | null }[], RepositorySql>(
      this.sql, deadlineAt, undefined, (tx) => tx<{ id: string; parentFolderId: string | null }[]>`
        SELECT id, parent_folder_id AS "parentFolderId" FROM folders
      `,
    );
  }

  async searchCards(query: CardMcpSearchQuery): Promise<{ rows: CardMcpSearchRow[]; truncated: boolean }> {
    if (query.folderId && SYSTEM_FOLDER_IDS.includes(query.folderId as (typeof SYSTEM_FOLDER_IDS)[number]))
      return { rows: [], truncated: false };
    if (query.folderId && query.allowedFolderIds !== null && !query.allowedFolderIds.includes(query.folderId))
      throw httpError(403, "Folder access denied", "FOLDER_ACCESS_DENIED");

    query.signal?.throwIfAborted();
    const parsed = parseCardSearchQuery(query.query);
    if (!parsed) return { rows: [], truncated: false };

    const indexed = query.matchMode === "indexed";
    const folderArchive = query.archiveScope === "card_and_folder";
    const bypass = query.includeArchived === undefined && query.allowPureNumberArchiveBypass === true;
    const params = [
      parsed.tokens, parsed.exactNumber, query.folderId, query.statuses ?? (query.status ? [query.status] : null),
      query.allowedFolderIds, query.includeArchived === true, folderArchive, bypass,
      query.includeClosed !== false, query.limit + 1,
    ];
    // The SQL builder interpolates only fixed fragments. Route values stay bound by the tagged adapter.
    const parts = cardSearchSql(indexed).split(/\$(\d+)/);
    const strings = parts.filter((_, i) => i % 2 === 0);
    const values = parts.filter((_, i) => i % 2 === 1).map((key) => params[Number(key) - 1]);
    const template = Object.assign(strings, { raw: strings });
    return withSearchDeadline(this.sql, query.deadlineAt ?? Date.now() + MCP_SEARCH_TIMEOUT_MS, query.signal, async (tx: RepositorySql, runQuery) => {
      const rows = await runQuery(() => tx<CardMcpSearchRow[]>(template, ...values));
      query.signal?.throwIfAborted();
      const truncated = rows.length > query.limit;
      const page = truncated ? rows.slice(0, query.limit) : rows;
      const dependencies = await readCardDependencies(tx, page.map(row => row.id), query.allowedFolderIds, query.signal);
      return { rows: page.map(row => ({ ...row, ...(dependencies.has(row.id) ? { dependsOn: dependencies.get(row.id)! } : {}) })), truncated };
    });
  }

  async withCardSnapshot<T>(
    cardId: string,
    allowedFolderIds: readonly string[] | null,
    read: (snapshot: CardMcpSnapshot) => Promise<T>,
    request?: PageRequest,
  ): Promise<T> {
    // A planned read captures all requested pages with their fingerprints in one statement.
    // Arbitrary callbacks may still issue their own queries and need the transaction.
    if (request) return read(await this.snapshot(this.sql,cardId,allowedFolderIds,request));
    return this.sql.begin(async transaction => {
      await transaction`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`;
      return read(await this.snapshot(transaction,cardId,allowedFolderIds));
    });
  }

  async readQuestionPage(sql: RepositorySql, cardId: string, limit: number, cursor: { timestamp: string; id: string } | null) {
    return this.recordPage(limit,await this.questionQuery(sql,cardId,limit,cursor));
  }

  private questionQuery(sql: RepositorySql, cardId: string, limit: number, cursor: { timestamp: string; id: string } | null) {
    return sql<RecordCursorRow[]>`
      SELECT id,card_id,session_id,text,options,asked_at,answer,answered_at,answered_by,
        title,kind,attachments,selected_option,revision,revised_at,
        asked_at::text AS cursor_time,id AS cursor_id
      FROM card_questions
      WHERE card_id=${cardId} AND answer IS NULL AND withdrawn_at IS NULL
        AND (${cursor?.timestamp ?? null}::text IS NULL OR
          (asked_at,id COLLATE "C") < (${cursor?.timestamp ?? null}::text::timestamptz,${cursor?.id ?? null}::text COLLATE "C"))
      ORDER BY asked_at DESC,id COLLATE "C" DESC LIMIT ${limit + 1}
    `;
  }

  private sectionQuery(
    sql: RepositorySql, cardId: string, kind: CardMcpReadKind, limit: number, textLimit: number,
    cursor: CardMcpCursorPosition | null,
  ) {
    const offset = cursor && "offset" in cursor ? cursor.offset : 0;
    if (kind === "request") return sql<{ text: string }[]>`SELECT request AS text FROM cards WHERE id=${cardId}`;
    if (kind === "brief") return sql<{ text: string; total: number }[]>`
            SELECT substr(brief,${offset + 1}::int,${textLimit}::int) AS text,char_length(brief)::int AS total
            FROM cards WHERE id=${cardId}
          `;
    if (kind === "attachments") return sql<{ item: unknown }[]>`
        SELECT attachment AS item
        FROM cards c
        CROSS JOIN LATERAL jsonb_array_elements(c.attachments) WITH ORDINALITY AS attachments(attachment,ordinality)
        WHERE c.id=${cardId} AND ordinality > ${offset}
        ORDER BY ordinality LIMIT ${limit + 1}
      `;
    const afterTime = cursor && "timestamp" in cursor ? cursor.timestamp : null;
    const afterId = cursor && "timestamp" in cursor ? cursor.id : null;
    if (kind === "comments" || kind === "notes") {
      const notesOnly = kind === "notes";
      return sql<RecordCursorRow[]>`
        SELECT id,card_id,author_kind,author_id,session_id,kind,body,item_id,question_id,delivered_at,created_at,attachment_refs,
          created_at::text AS cursor_time,id AS cursor_id
        FROM card_comments
        WHERE card_id=${cardId} AND (${notesOnly}::boolean AND kind='note' OR NOT ${notesOnly}::boolean AND kind<>'note')
          AND (${afterTime}::text IS NULL OR
            (created_at,id COLLATE "C") < (${afterTime}::text::timestamptz,${afterId}::text COLLATE "C"))
        ORDER BY created_at DESC,id COLLATE "C" DESC LIMIT ${limit + 1}
      `;
    }
    if (kind === "reports") {
      return sql<RecordCursorRow[]>`
        SELECT id,card_id,title,format,body,session_id,created_at,attachment_refs,created_at::text AS cursor_time,id AS cursor_id
        FROM card_reports
        WHERE card_id=${cardId}
          AND (${afterTime}::text IS NULL OR
            (created_at,id COLLATE "C") < (${afterTime}::text::timestamptz,${afterId}::text COLLATE "C"))
        ORDER BY created_at DESC,id COLLATE "C" DESC LIMIT ${limit + 1}
      `;
    }
    if (kind === "questions_history") {
      return sql<RecordCursorRow[]>`
        SELECT id,card_id,session_id,text,options,answer,asked_at,answered_at,answered_by,
          withdrawn_at,withdrawn_by_session_id,withdrawal_reason,
          title,kind,attachments,selected_option,revision,revised_at,
          asked_at::text AS cursor_time,id AS cursor_id
        FROM card_questions
        WHERE card_id=${cardId}
          AND (${afterTime}::text IS NULL OR
            (asked_at,id COLLATE "C") < (${afterTime}::text::timestamptz,${afterId}::text COLLATE "C"))
        ORDER BY asked_at DESC,id COLLATE "C" DESC LIMIT ${limit + 1}
      `;
    }
    if (kind === "sessions") {
      return sql<RecordCursorRow[]>`
        SELECT session_id,card_id,display_name,node_id,agent_id,status,created_at,caller_session_id,updated_at,
          created_at::text AS cursor_time,session_id AS cursor_id
        FROM sessions
        WHERE card_id=${cardId}
          AND (${afterTime}::text IS NULL OR
            (created_at,session_id COLLATE "C") < (${afterTime}::text::timestamptz,${afterId}::text COLLATE "C"))
        ORDER BY created_at DESC,session_id COLLATE "C" DESC LIMIT ${limit + 1}
      `;
    }
    return sql<RecordCursorRow[]>`
      SELECT id,payload_json->>'text' AS text,payload_json->>'turn' AS turn,payload_json->'ask' AS ask,payload_json->'system' AS system,
        created_at AS at,created_at::text AS cursor_time,id AS cursor_id
      FROM folder_operations
      WHERE target_kind='card' AND target_id=${cardId} AND operation_type='update_card_now'
        AND (${afterTime}::text IS NULL OR
          (created_at,id COLLATE "C") < (${afterTime}::text::timestamptz,${afterId}::text COLLATE "C"))
      ORDER BY created_at DESC,id COLLATE "C" DESC LIMIT ${limit + 1}
    `;
  }

  private currentQuery(sql: RepositorySql, cardId: string) {
    return sql<{
      id: string; number: number | null; folder_id: string; title: string; status: string; archived: boolean; version: number;
      assignee_kind: string | null; assignee_agent_id: string | null; assignee_session_id: string | null; assignee_user_id: string | null;
      review_session_id: string | null; now: unknown; items: unknown; close_when: string; attachment_refs: unknown; blocked_kind: string | null; blocked_detail: string | null;
      request_available: boolean; brief_available: boolean; attachments_available: boolean;
      comments_count: number; notes_count: number; reports_count: number; sessions_count: number; now_history_count: number;
      outcome: string | null; fp_card: string; fp_request: string; fp_brief: string; fp_attachments: string; fp_questions: string;
      fp_questions_history: string; fp_comments: string; fp_notes: string; fp_reports: string; fp_sessions: string;
      fp_now_history: string;
    }[]>`
      SELECT c.id,c.number,c.folder_id,c.title,c.status,c.archived,c.version,c.outcome,
        c.assignee_kind,c.assignee_agent_id,c.assignee_session_id,c.assignee_user_id,c.now,c.items,c.review_session_id,c.close_when,c.attachment_refs,c.blocked_kind,c.blocked_detail,
        (c.request<>'') AS request_available,(c.brief<>'') AS brief_available,
        (c.attachments<>'[]'::jsonb) AS attachments_available,
        (SELECT count(*)::int FROM card_comments WHERE card_id=c.id AND kind<>'note') AS comments_count,
        (SELECT count(*)::int FROM card_comments WHERE card_id=c.id AND kind='note') AS notes_count,
        (SELECT count(*)::int FROM card_reports WHERE card_id=c.id) AS reports_count,
        (SELECT count(*)::int FROM sessions WHERE card_id=c.id) AS sessions_count,
        (SELECT count(*)::int FROM folder_operations WHERE target_kind='card' AND target_id=c.id AND operation_type='update_card_now') AS now_history_count,
        md5(jsonb_build_object(
          'id',c.id,'number',c.number,'folder_id',c.folder_id,'title',c.title,'status',c.status,'archived',c.archived,
          'version',c.version,'assignee_kind',c.assignee_kind,'assignee_agent_id',c.assignee_agent_id,
          'assignee_session_id',c.assignee_session_id,'assignee_user_id',c.assignee_user_id,'now',c.now,'items',c.items,
          'review_session_id',c.review_session_id,'close_when',c.close_when,'attachment_refs',c.attachment_refs,
          'blocked_kind',c.blocked_kind,'blocked_detail',c.blocked_detail
        )::text) AS fp_card,
        md5(jsonb_build_object('request',c.request,'attachment_refs',c.attachment_refs)::text) AS fp_request,
        md5(c.brief) AS fp_brief,md5(c.attachments::text) AS fp_attachments,
        md5(COALESCE((SELECT jsonb_agg(jsonb_build_object('id',q.id,'card_id',q.card_id,'session_id',q.session_id,
          'text',q.text,'options',q.options,'answer',q.answer,'asked_at',q.asked_at,
          'answered_at',q.answered_at,'answered_by',q.answered_by,
          'title',q.title,'kind',q.kind,'attachments',q.attachments,'selected_option',q.selected_option,
          'revision',q.revision,'revised_at',q.revised_at) ORDER BY q.id COLLATE "C")::text
          FROM card_questions q WHERE q.card_id=c.id AND q.answer IS NULL AND q.withdrawn_at IS NULL),'[]')) AS fp_questions,
        md5(COALESCE((SELECT jsonb_agg(jsonb_build_object('id',q.id,'card_id',q.card_id,'session_id',q.session_id,
          'text',q.text,'options',q.options,'answer',q.answer,'asked_at',q.asked_at,'answered_at',q.answered_at,
          'answered_by',q.answered_by,'withdrawn_at',q.withdrawn_at,'withdrawn_by_session_id',q.withdrawn_by_session_id,
          'withdrawal_reason',q.withdrawal_reason,
          'title',q.title,'kind',q.kind,'attachments',q.attachments,'selected_option',q.selected_option,
          'revision',q.revision,'revised_at',q.revised_at) ORDER BY q.id COLLATE "C")::text
          FROM card_questions q WHERE q.card_id=c.id),'[]')) AS fp_questions_history,
        md5(COALESCE((SELECT jsonb_agg(jsonb_build_object('id',cc.id,'card_id',cc.card_id,'author_kind',cc.author_kind,
          'author_id',cc.author_id,'session_id',cc.session_id,'kind',cc.kind,'body',cc.body,'item_id',cc.item_id,
          'question_id',cc.question_id,
          'delivered_at',cc.delivered_at,'created_at',cc.created_at,'attachment_refs',cc.attachment_refs) ORDER BY cc.id COLLATE "C")::text
          FROM card_comments cc WHERE cc.card_id=c.id AND cc.kind<>'note'),'[]')) AS fp_comments,
        md5(COALESCE((SELECT jsonb_agg(jsonb_build_object('id',cc.id,'card_id',cc.card_id,'author_kind',cc.author_kind,
          'author_id',cc.author_id,'session_id',cc.session_id,'kind',cc.kind,'body',cc.body,'item_id',cc.item_id,
          'delivered_at',cc.delivered_at,'created_at',cc.created_at,'attachment_refs',cc.attachment_refs) ORDER BY cc.id COLLATE "C")::text
          FROM card_comments cc WHERE cc.card_id=c.id AND cc.kind='note'),'[]')) AS fp_notes,
        md5(COALESCE((SELECT jsonb_agg(jsonb_build_object('id',r.id,'card_id',r.card_id,'title',r.title,'format',r.format,
          'body',r.body,'session_id',r.session_id,'created_at',r.created_at,'attachment_refs',r.attachment_refs) ORDER BY r.id COLLATE "C")::text
          FROM card_reports r WHERE r.card_id=c.id),'[]')) AS fp_reports,
        md5(COALESCE((SELECT jsonb_agg(jsonb_build_object('session_id',s.session_id,'card_id',s.card_id,
          'display_name',s.display_name,'node_id',s.node_id,'agent_id',s.agent_id,'status',s.status,
          'created_at',s.created_at,'caller_session_id',s.caller_session_id,'updated_at',s.updated_at)
          ORDER BY s.session_id COLLATE "C")::text FROM sessions s WHERE s.card_id=c.id),'[]')) AS fp_sessions,
        md5(COALESCE((SELECT jsonb_agg(jsonb_build_object('id',o.id,'text',o.payload_json->'text',
          'turn',o.payload_json->'turn','ask',o.payload_json->'ask','at',o.created_at) ORDER BY o.id COLLATE "C")::text
          FROM folder_operations o WHERE o.target_kind='card' AND o.target_id=c.id AND o.operation_type='update_card_now'),'[]')) AS fp_now_history
      FROM cards c WHERE c.id=${cardId}
    `;
  }

  private async snapshot(sql: RepositorySql, cardId: string, allowed: readonly string[] | null,
    request?: PageRequest): Promise<CardMcpSnapshot> {
    const cursor = request?.cursors.get("questions");
    const queries: Record<string,Promise<Record<string,unknown>[]>> = {
      questions: this.questionQuery(sql,cardId,request?.limit ?? 20,cursor && "timestamp" in cursor ? cursor : null),
    };
    if (request) for (const kind of request.include) {
      queries[kind] = this.sectionQuery(sql,cardId,kind,request.limit,request.textLimit,request.cursors.get(kind) ?? null);
    }
    // The target CTE materializes fingerprints once. Only fixed section names become column names.
    if (request?.previous) for (const kind of ["questions", ...CARD_MCP_READ_KINDS]) {
      const query = queries[kind];
      if (query) queries[kind] = sql`SELECT * FROM (${query}) page
        WHERE ${sql.unsafe("target.fp_" + kind)} IS DISTINCT FROM ${request.previous[kind]!}`;
    }
    const open = await readCardOpen(sql,cardId,allowed,this.currentQuery(sql,cardId),queries,request?.actor,request?.presets);
    if (!open) throw httpError(404,"Card not found","CARD_NOT_FOUND");
    const { card: row, dependencies, links, rows } = open;
    if (SYSTEM_FOLDER_IDS.includes(row.folder_id as (typeof SYSTEM_FOLDER_IDS)[number]))
      throw httpError(404,"Card not found");
    if (allowed !== null && !allowed.includes(row.folder_id))
      throw httpError(403,"Folder access denied","FOLDER_ACCESS_DENIED");
    const fingerprint = createHash("md5").update(JSON.stringify([row.fp_card,row.outcome,dependencies,links])).digest("hex");
    const current: CardMcpCurrent = {
      card: {
        id: row.id, number: row.number, folder_id: row.folder_id, title: row.title, status: row.status,
        archived: row.archived, version: row.version, outcome: row.outcome, links, assignee_kind: row.assignee_kind,
        assignee_agent_id: row.assignee_agent_id, assignee_session_id: row.assignee_session_id,
        assignee_user_id: row.assignee_user_id, now: row.now, items: row.items, review_session_id: row.review_session_id, close_when: row.close_when,
        blocked_kind: row.blocked_kind, blocked_detail: row.blocked_detail,
        ...(dependencies ? { dependsOn: dependencies } : {}),
      },
      attachmentRefs: row.attachment_refs,
      available: {
        request: row.request_available, brief: row.brief_available, attachments: row.attachments_available,
        comments: row.comments_count, notes: row.notes_count, reports: row.reports_count,
        sessions: row.sessions_count, now_history: row.now_history_count,
      },
      fingerprints: {
        card: fingerprint, request: row.fp_request, brief: row.fp_brief, attachments: row.fp_attachments,
        questions: row.fp_questions, questions_history: row.fp_questions_history, comments: row.fp_comments,
        notes: row.fp_notes, reports: row.fp_reports, sessions: row.fp_sessions,
        now_history: row.fp_now_history,
      },
    };
    if (!request) return { sql, current };
    const pages = new Map<string,CardMcpSectionPage>();
    for (const [kind, records] of Object.entries(rows)) {
      const position = request.cursors.get(kind);
      const offset = position && "offset" in position ? position.offset : 0;
      const limit = request.limit;
      if (kind === "request" || kind === "brief") {
        const text = String(records[0]?.text ?? "");
        const next = offset + [...text].length;
        const truncated = kind === "brief" && next < Number(records[0]?.total ?? 0);
        pages.set(kind,{ kind:"text", text, truncated, nextOffset: truncated ? next : null });
      } else if (kind === "attachments") {
        const truncated = records.length > limit;
        pages.set(kind,{ kind:"items", truncated, next: truncated ? {offset:offset+limit} : null,
          items:records.slice(0,limit).map(row => row.item as Record<string,unknown>) });
      } else pages.set(kind,this.recordPage(limit,records as RecordCursorRow[]));
    }
    return { sql, current, pages, transitions:open.allowedTransitions(current.card as CardRow) };
  }

  private recordPage(limit: number, rows: RecordCursorRow[]): CardMcpSectionPage {
    const truncated = rows.length > limit;
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      kind: "items",
      items: page.map(({ cursor_time: _time, cursor_id: _id, ...row }) => row),
      next: truncated && last ? { timestamp: last.cursor_time, id: last.cursor_id } : null,
      truncated,
    };
  }
}

const cardSearchSources = ["number", "title", "items", "outcome", "request", "brief", "now", "questions", "notes", "reports", "comments"] as const;
const cardSearchBody = `c.request || ' ' || c.brief || ' ' || COALESCE(c.outcome, '') || ' ' ||
  COALESCE(c.now->>'text', '') || ' ' || COALESCE(c.now->>'ask', '') || ' ' || card_items_search_text(c.items)`;
const questionSearchBody = "COALESCE(q.title, '') || ' ' || q.text || ' ' || COALESCE(q.answer, '')";
const reportSearchBody = "r.title || ' ' || r.body";

// Match the delimiter and CJK run classes in migration 052. Query terms are
// already normalized by text_search_terms before building these expressions.
const cjkCharacters = "ᄀ-ᇿꥠ-꥿ힰ-퟿가-힣ぁ-ヿ㐀-䶿一-鿿";
const searchDelimiters = String.raw`[:space:][:punct:]\0085\2000-\200A\2028\2029‐-‟•…«»·¿×€→★✅、。〈-】〔-〟・\FE0E\FE0F\+01F300-\+01FAFF`;
const indexedWordBoundary = `U&'[${searchDelimiters}${cjkCharacters}]'`;
const indexedCjkBoundary = `U&'([^${cjkCharacters}]|[${searchDelimiters}])'`;
const indexedFieldPatterns = `
  ARRAY(
    SELECT CASE
      WHEN term COLLATE "C" ~ '^([${cjkCharacters}]){2}$' THEN term
      WHEN term COLLATE "C" ~ '^[${cjkCharacters}]$'
        THEN '(^|' || ${indexedCjkBoundary} || ')' || term || '(' || ${indexedCjkBoundary} || '|$)'
      ELSE '(^|' || ${indexedWordBoundary} || ')' || (
        SELECT string_agg(
          CASE WHEN strpos(chr(92) || '.^$|?*+()[]{}', letter) > 0 THEN chr(92) || letter ELSE letter END,
          '' ORDER BY position
        )
        FROM unnest(string_to_array(term, NULL)) WITH ORDINALITY AS letters(letter, position)
      ) || '(' || ${indexedWordBoundary} || '|$)'
    END
    FROM unnest(terms) AS query_term(term)
  )
`;

function cardSearchSql(indexed: boolean): string {
  // Most stored text is already normalized. Keep the full conversion for legacy text.
  const literal = (field: string) => `strpos(lower(CASE WHEN (${field}) IS NFKC NORMALIZED
    THEN (${field}) ELSE normalize((${field}), NFKC) END), lower(t.token)) > 0`;
  const contains = (field: string) => `cardinality(t.terms) > 0 AND
    text_search_terms(${field}) COLLATE "C" @> t.terms`;
  const match = (field: string) => indexed ? contains(field) : literal(field);
  const coreMatch = (field: string) => indexed
    ? `lower(normalize(COALESCE(${field}, ''), NFKC) COLLATE "default") ~ ALL(t.field_patterns)`
    : literal(field);
  const titleSubstring = indexed
    ? "strpos(lower(normalize(c.title, NFKC)), lower(t.token)) > 0"
    : literal("c.title");
  const discussionFields = [
    { table: "card_questions q", cardId: "q.card_id", field: questionSearchBody, priority: 7, kind: "" },
    { table: "card_comments m", cardId: "m.card_id", field: "m.body", priority: 8, kind: "AND m.kind = 'note'" },
    { table: "card_reports r", cardId: "r.card_id", field: reportSearchBody, priority: 9, kind: "" },
    { table: "card_comments m", cardId: "m.card_id", field: "m.body", priority: 10, kind: "AND m.kind <> 'note'" },
  ];
  const discussionMatches = indexed ? `
    SELECT c.id, t.token, 7 FROM tokens t CROSS JOIN card_questions q JOIN text_scope c ON c.id = q.card_id
    WHERE ${contains(questionSearchBody)}
    UNION ALL
    SELECT c.id, t.token, CASE WHEN m.kind = 'note' THEN 8 ELSE 10 END
    FROM tokens t CROSS JOIN card_comments m JOIN text_scope c ON c.id = m.card_id WHERE ${contains("m.body")}
    UNION ALL
    SELECT c.id, t.token, 9 FROM tokens t CROSS JOIN card_reports r JOIN text_scope c ON c.id = r.card_id
    WHERE ${contains(reportSearchBody)}
  ` : discussionFields.map(({ table, cardId, field, priority, kind }) => `
    SELECT c.id, t.token, ${priority} FROM tokens t CROSS JOIN text_scope c
    WHERE EXISTS (SELECT 1 FROM ${table} WHERE ${cardId} = c.id ${kind} AND ${literal(field)})
  `).join(" UNION ALL ");

  const coreFields = ["card_items_search_text(c.items)", "COALESCE(c.outcome, '')", "c.request", "c.brief",
    "COALESCE(c.now->>'text', '') || ' ' || COALESCE(c.now->>'ask', '')"];
  // OFFSET 0 keeps the priority expression from being inlined into its NULL filter.
  const corePriority = coreFields.map((field, i) => `WHEN ${coreMatch(field)} THEN ${i + 2}`).join("\n          ");
  // Keep the GIN lookup parameterized by the term, independent of the folder join.
  // Otherwise PostgreSQL can choose the folder index and re-tokenize every body.
  const indexedBodyCandidates = `
    CROSS JOIN LATERAL (
      SELECT c.id FROM cards c WHERE ${contains(cardSearchBody)}
      OFFSET 0
    ) body
    JOIN text_scope c ON c.id = body.id
  `;
  return `
    WITH search_terms AS MATERIALIZED (
      SELECT token, ${indexed ? "NULLIF(text_search_terms(token), ARRAY[]::text[])" : "NULL::text[]"} AS terms,
        CASE WHEN token ~ '^[1-9][0-9]{0,8}$' THEN token::int END AS number
      FROM unnest($1::text[]) AS input(token)
    ),
    tokens AS MATERIALIZED (
      SELECT *, ${indexed ? indexedFieldPatterns : "NULL::text[]"} AS field_patterns
      FROM search_terms
    ),
    scope AS NOT MATERIALIZED (
      SELECT c.*, f.name AS folder_name, (c.archived OR ($7::boolean AND f.archived)) AS search_archived
      FROM cards c JOIN folders f ON f.id = c.folder_id
      WHERE c.folder_id NOT IN ('claude', 'llm')
        AND ($3::text IS NULL OR c.folder_id = $3)
        AND ($4::text[] IS NULL OR c.status = ANY($4))
        AND ($5::text[] IS NULL OR c.folder_id = ANY($5))
        AND ($9::boolean OR c.status NOT IN ('done', 'cancelled'))
        AND ($6::boolean OR (c.archived = FALSE AND (NOT $7::boolean OR f.archived = FALSE))
          OR ($8::boolean AND c.number = $2::int))
    ),
    text_scope AS NOT MATERIALIZED (
      SELECT * FROM scope WHERE $6::boolean OR NOT search_archived
    ),
    top_matches AS MATERIALIZED (
      SELECT c.id, t.token, 0 AS priority FROM tokens t JOIN scope c ON c.number = t.number
      UNION ALL
      SELECT c.id, t.token, 1 FROM tokens t CROSS JOIN text_scope c WHERE ${titleSubstring}
      ${indexed ? `UNION ALL
      SELECT c.id, t.token, 1 FROM tokens t CROSS JOIN text_scope c WHERE ${contains("c.title")}` : ""}
    ),
    lower_matches AS (
      SELECT c.id, t.token, field.priority FROM tokens t
      ${indexed ? indexedBodyCandidates : "CROSS JOIN text_scope c"}
      CROSS JOIN LATERAL (
        SELECT CASE ${corePriority} END AS priority
        OFFSET 0
      ) field
      WHERE field.priority IS NOT NULL
      UNION ALL
      ${discussionMatches}
    ),
    -- With a single token, number and title matches outrank every other source.
    -- Count distinct cards through the extra row used for truncation.
    matches AS (
      SELECT * FROM top_matches
      UNION ALL
      SELECT * FROM lower_matches
      WHERE cardinality($1::text[]) > 1 OR (SELECT count(DISTINCT id) FROM top_matches) < $10
    ),
    scores AS (
      SELECT id, count(DISTINCT token) AS matched_token_count, min(priority) AS best_priority
      FROM matches GROUP BY id
    ),
    ranked AS (
      SELECT scores.*, c.updated_at,
        COALESCE(c.number = $2, FALSE) AS exact_number_pin,
        LEAST(best_priority, CASE WHEN best_priority <= 6 THEN 2 ELSE 3 END) AS field_tier,
        CASE WHEN c.search_archived THEN 2 WHEN c.status IN ('done', 'cancelled') THEN 1 ELSE 0 END AS lifecycle_tier,
        bool_or(matched_token_count = cardinality($1::text[])) OVER () AS has_and_match
      FROM scores JOIN scope c USING (id)
    ),
    winners AS MATERIALIZED (
      SELECT * FROM ranked WHERE NOT has_and_match OR matched_token_count = cardinality($1::text[])
      ORDER BY exact_number_pin DESC, matched_token_count DESC, field_tier, lifecycle_tier,
        best_priority, updated_at DESC, id DESC
      LIMIT $10
    )
    SELECT c.id, c.number, c.folder_id, c.folder_name, c.title, c.status, c.now,
      c.assignee_kind, c.assignee_agent_id, c.assignee_session_id, c.assignee_user_id,
      c.updated_at, c.search_archived AS archived, w.exact_number_pin,
      (ARRAY[${cardSearchSources.map((source) => `'${source}'`).join(", ")}])[w.best_priority + 1] AS match_source,
      COALESCE(CASE w.best_priority
        WHEN 0 THEN COALESCE(NULLIF(c.now->>'text', ''), NULLIF(c.request, ''), '#' || c.number)
        WHEN 1 THEN c.title
        WHEN 2 THEN (SELECT card_items_search_text(jsonb_build_array(entry.item))
          FROM jsonb_array_elements(CASE WHEN jsonb_typeof(c.items) = 'array' THEN c.items ELSE '[]'::jsonb END)
            WITH ORDINALITY AS entry(item, position)
          WHERE EXISTS (SELECT 1 FROM tokens t WHERE ${match("card_items_search_text(jsonb_build_array(entry.item))")})
          ORDER BY entry.position LIMIT 1)
        ${coreFields.slice(1).map((field, i) => `WHEN ${i + 3} THEN ${field}`).join("\n        ")}
        WHEN 7 THEN (SELECT ${questionSearchBody} FROM card_questions q WHERE q.card_id = c.id
          AND EXISTS (SELECT 1 FROM tokens t WHERE ${match(questionSearchBody)})
          ORDER BY (q.withdrawn_at IS NOT NULL), q.asked_at DESC, q.id DESC LIMIT 1)
        WHEN 9 THEN (SELECT ${reportSearchBody} FROM card_reports r WHERE r.card_id = c.id
          AND EXISTS (SELECT 1 FROM tokens t WHERE ${match(reportSearchBody)})
          ORDER BY r.created_at DESC, r.id DESC LIMIT 1)
        ELSE (SELECT m.body FROM card_comments m WHERE m.card_id = c.id
          AND (m.kind = 'note') = (w.best_priority = 8)
          AND EXISTS (SELECT 1 FROM tokens t WHERE ${match("m.body")})
          ORDER BY m.created_at DESC, m.id DESC LIMIT 1)
      END, '') AS snippet_text
    FROM winners w JOIN scope c USING (id)
    ORDER BY w.exact_number_pin DESC, w.matched_token_count DESC, w.field_tier, w.lifecycle_tier,
      w.best_priority, w.updated_at DESC, w.id DESC
  `;
}
