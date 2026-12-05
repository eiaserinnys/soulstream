import type { ModelCatalogSource } from "../../model/model_catalog_source.js";
import type { SqlClient } from "../control_plane_types.js";
import type {
  SessionEventDetailRow,
  SessionEventRow,
  SessionEventSearchRow,
  SessionReadPeriod,
} from "@soulstream/mcp-contract";
import { projectInputAttachments } from "../../session/attachment_history_projection.js";
import {
  isPostgresStatementTimeout,
  normalizeEvent,
  type EventSearchRecord,
} from "./event_read_support.js";
import {
  readPersistentSessionHistory,
  type PersistentSessionHistoryPage,
  type PersistentSessionHistoryQuery,
} from "./persistent_session_history_query.js";
import {
  abortReasonFromSignal,
  cancelLiveSearchQuerySafely,
  type LiveSearchDbConnectionFactory,
  type LiveSearchPendingQuery,
  type LiveSearchQueryRunner,
  type LiveSearchSql,
  withLiveSearchDbConnection,
} from "../../runtime/live_db_sql.js";
import {
  listTurnUsage as readTurnUsagePage,
  summarizeTurnUsage as readTurnUsageSummary,
  type TurnUsageQuery,
  type TurnUsageSummaryQuery,
} from "./turn_usage_repository.js";

export const DEFAULT_EXCLUDED_USER_MESSAGE_SOURCES = [
  "agent",
  "api",
  "channel_observer",
  "execute-proxy",
  "external",
  "llm",
  "system",
] as const;

export interface UserMessageQuery {
  since: Date;
  until: Date;
  /** 주면 caller_info.source가 이 목록에 있는 메시지만. null이면 excludedSources와 source 없는 메시지를 뺀다. */
  sources: string[] | null;
  excludedSources: readonly string[];
  offset: number;
  limit: number;
  maxTextChars: number;
}

export interface UserMessageRow {
  session_id: string;
  event_id: number;
  created_at: Date;
  source: string | null;
  email: string | null;
  user_id: string | null;
  display_name: string | null;
  session_title: string | null;
  node_id: string | null;
  agent_id: string | null;
  input_id: string | null;
  purpose: string | null;
  text: string;
  /** 자르기 전 글자(코드포인트) 수 */
  text_chars: number;
  attachment_ids: string[];
  attachments: string[];
  attachment_count: number;
}

type UserMessageSqlRow = Omit<
  UserMessageRow,
  "event_id" | "text_chars" | "attachment_ids" | "attachments" | "attachment_count"
> & {
  event_id: number | string;
  text_chars: number | string;
  attachment_ids: unknown;
  attachments: unknown;
  stored_attachment_count: unknown;
};

export class EventSearchDeadlineError extends Error {
  readonly statusCode = 504;

  constructor() {
    super("event search exceeded its database time limit");
    this.name = "EventSearchDeadlineError";
  }
}

export class EventReadRepository {
  constructor(
    private readonly sql: SqlClient,
    private readonly searchConnectionFactory?: LiveSearchDbConnectionFactory,
    private readonly onSearchCancelError?: (error: unknown) => void,
    private readonly modelCatalog?: ModelCatalogSource,
  ) {}

  async countEvents(sessionId: string, signal?: AbortSignal): Promise<number> {
    const rows = await this.runPoolQuery(signal, () =>
      this.sql<Array<{ event_count: string | number }>>`
        SELECT event_count(${sessionId}) AS event_count
      `);
    return Number(rows[0]?.event_count ?? 0);
  }

  readPersistentSessionHistory(
    query: PersistentSessionHistoryQuery,
  ): Promise<PersistentSessionHistoryPage> {
    return readPersistentSessionHistory(this.sql, query);
  }

  async readEvents(
    sessionId: string,
    afterId: number,
    limit: number,
    eventTypes?: string[],
    period?: SessionReadPeriod,
    metadataTypes?: string[],
    order?: "asc" | "desc",
    signal?: AbortSignal,
  ): Promise<SessionEventRow[]> {
    const types = eventTypes && eventTypes.length > 0 ? eventTypes : null;
    const metadata = metadataTypes && metadataTypes.length > 0 ? metadataTypes : null;
    if (metadata !== null && order === "desc") {
      const rows = period
        ? await this.runPoolQuery(signal, () =>
            this.sql<Array<Omit<SessionEventRow, "payload"> & { payload: unknown }>>`
              SELECT id, session_id, event_type, payload, searchable_text, created_at
              FROM events
              WHERE session_id = ${sessionId}
                AND id > ${afterId}
                AND created_at >= ${period.since}::timestamptz
                AND created_at < ${period.until}::timestamptz
                AND event_type = 'metadata'
                AND CASE WHEN payload->>'metadata_type' = ANY(${metadata}::text[]) THEN true ELSE false END
              ORDER BY id DESC
              LIMIT ${limit}
            `)
        : await this.runPoolQuery(signal, () =>
            this.sql<Array<Omit<SessionEventRow, "payload"> & { payload: unknown }>>`
              SELECT id, session_id, event_type, payload, searchable_text, created_at
              FROM events
              WHERE session_id = ${sessionId}
                AND id > ${afterId}
                AND event_type = 'metadata'
                AND CASE WHEN payload->>'metadata_type' = ANY(${metadata}::text[]) THEN true ELSE false END
              ORDER BY id DESC
              LIMIT ${limit}
            `);
      return rows.map(normalizeEvent);
    }
    if (metadata !== null) {
      const rows = period
        ? await this.runPoolQuery(signal, () =>
            this.sql<Array<Omit<SessionEventRow, "payload"> & { payload: unknown }>>`
              SELECT id, session_id, event_type, payload, searchable_text, created_at
              FROM events
              WHERE session_id = ${sessionId}
                AND id > ${afterId}
                AND created_at >= ${period.since}::timestamptz
                AND created_at < ${period.until}::timestamptz
                AND (
                  ${types as unknown as string[] | null}::text[] IS NULL
                  OR event_type = ANY(${types as unknown as string[] | null}::text[])
                )
                AND payload->>'metadata_type' = ANY(${metadata}::text[])
              ORDER BY id ASC
              LIMIT ${limit}
            `)
        : await this.runPoolQuery(signal, () =>
            this.sql<Array<Omit<SessionEventRow, "payload"> & { payload: unknown }>>`
              SELECT id, session_id, event_type, payload, searchable_text, created_at
              FROM events
              WHERE session_id = ${sessionId}
                AND id > ${afterId}
                AND (
                  ${types as unknown as string[] | null}::text[] IS NULL
                  OR event_type = ANY(${types as unknown as string[] | null}::text[])
                )
                AND payload->>'metadata_type' = ANY(${metadata}::text[])
              ORDER BY id ASC
              LIMIT ${limit}
            `);
      return rows.map(normalizeEvent);
    }
    if (order === "desc") {
      const rows = period
        ? await this.runPoolQuery(signal, () =>
            this.sql<Array<Omit<SessionEventRow, "payload"> & { payload: unknown }>>`
              SELECT id, session_id, event_type, payload, searchable_text, created_at
              FROM events
              WHERE session_id = ${sessionId}
                AND id > ${afterId}
                AND created_at >= ${period.since}::timestamptz
                AND created_at < ${period.until}::timestamptz
                AND (
                  ${types as unknown as string[] | null}::text[] IS NULL
                  OR event_type = ANY(${types as unknown as string[] | null}::text[])
                )
              ORDER BY id DESC
              LIMIT ${limit}
            `)
        : await this.runPoolQuery(signal, () =>
            this.sql<Array<Omit<SessionEventRow, "payload"> & { payload: unknown }>>`
              SELECT id, session_id, event_type, payload, searchable_text, created_at
              FROM events
              WHERE session_id = ${sessionId}
                AND id > ${afterId}
                AND (
                  ${types as unknown as string[] | null}::text[] IS NULL
                  OR event_type = ANY(${types as unknown as string[] | null}::text[])
                )
              ORDER BY id DESC
              LIMIT ${limit}
            `);
      return rows.map(normalizeEvent);
    }
    const rows = period
      ? await this.runPoolQuery(signal, () =>
          this.sql<Array<Omit<SessionEventRow, "payload"> & { payload: unknown }>>`
            SELECT id, session_id, event_type, payload, searchable_text, created_at
            FROM events
            WHERE session_id = ${sessionId}
              AND id > ${afterId}
              AND created_at >= ${period.since}::timestamptz
              AND created_at < ${period.until}::timestamptz
              AND (
                ${types as unknown as string[] | null}::text[] IS NULL
                OR event_type = ANY(${types as unknown as string[] | null}::text[])
              )
            ORDER BY id ASC
            LIMIT ${limit}
          `)
      : await this.runPoolQuery(signal, () =>
          this.sql<Array<Omit<SessionEventRow, "payload"> & { payload: unknown }>>`
            SELECT * FROM event_read(
              ${sessionId},
              ${afterId},
              ${limit},
              ${types as unknown as string[] | null}
            )
          `);
    return rows.map(normalizeEvent);
  }

  /** 기간 안의 user_message를 세션을 가로질러 created_at 순으로 읽는다. payload 전체가 아니라 본문, 발신, 첨부 필드만 뽑는다. */
  async listUserMessages(query: UserMessageQuery): Promise<{ rows: UserMessageRow[]; total: number }> {
    const excluded = [...query.excludedSources];
    // 기간 후보는 idx_events_event_type_cover만으로 좁히고(created_at은 INCLUDE 컬럼이라 힙을 읽지 않는다),
    // payload 조건은 그 후보만 PK로 조인해 검사한다. 한 쿼리에 합치면 user_message 전부를 힙에서 읽는다(운영 24시간 조회가 15초).
    const matched = this.sql`
      WITH picked AS MATERIALIZED (
        SELECT session_id, id, created_at FROM events
        WHERE event_type = 'user_message'
          AND created_at >= ${query.since}
          AND created_at < ${query.until}
      ), matched AS (
        SELECT p.session_id, p.id, p.created_at, e.payload
        FROM picked p
        JOIN events e ON e.session_id = p.session_id AND e.id = p.id
        WHERE (
            coalesce(e.payload->>'text', '') <> ''
            OR EXISTS (
              SELECT 1
              FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(e.payload->'attachment_ids') = 'array'
                  THEN e.payload->'attachment_ids'
                  ELSE '[]'::jsonb
                END
              ) AS attachment(value)
              WHERE jsonb_typeof(attachment.value) = 'string'
                AND attachment.value #>> '{}' <> ''
            )
            OR EXISTS (
              SELECT 1
              FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(e.payload->'attachments') = 'array'
                  THEN e.payload->'attachments'
                  ELSE '[]'::jsonb
                END
              ) AS attachment(value)
              WHERE jsonb_typeof(attachment.value) = 'string'
                AND attachment.value #>> '{}' <> ''
            )
          )
          AND CASE
            WHEN ${query.sources as unknown as string[] | null}::text[] IS NOT NULL
              THEN e.payload->'caller_info'->>'source' = ANY(${query.sources as unknown as string[] | null}::text[])
            ELSE e.payload->'caller_info'->>'source' IS NOT NULL
              AND NOT (e.payload->'caller_info'->>'source' = ANY(${excluded}::text[]))
          END
      )
    `;
    const totals = await this.sql<Array<{ total: string | number }>>`
      ${matched} SELECT count(*) AS total FROM matched
    `;
    const rawRows = await this.sql<UserMessageSqlRow[]>`
      ${matched}
      SELECT
        m.session_id,
        m.id AS event_id,
        m.created_at,
        m.payload->'caller_info'->>'source' AS source,
        m.payload->'caller_info'->>'email' AS email,
        m.payload->'caller_info'->>'user_id' AS user_id,
        m.payload->'caller_info'->>'display_name' AS display_name,
        s.display_name AS session_title,
        CASE
          WHEN jsonb_typeof(m.payload->'node_id') = 'string' AND m.payload->>'node_id' <> ''
            THEN m.payload->>'node_id'
          ELSE s.node_id
        END AS node_id,
        s.agent_id,
        CASE WHEN jsonb_typeof(m.payload->'input_id') = 'string' THEN m.payload->>'input_id' END AS input_id,
        CASE WHEN jsonb_typeof(m.payload->'purpose') = 'string' THEN m.payload->>'purpose' END AS purpose,
        left(coalesce(m.payload->>'text', ''), ${query.maxTextChars}) AS text,
        char_length(coalesce(m.payload->>'text', '')) AS text_chars,
        m.payload->'attachment_ids' AS attachment_ids,
        m.payload->'attachments' AS attachments,
        m.payload->'attachment_count' AS stored_attachment_count
      FROM matched m
      LEFT JOIN sessions s ON s.session_id = m.session_id
      ORDER BY m.created_at, m.session_id, m.id
      LIMIT ${query.limit} OFFSET ${query.offset}
    `;
    const rows: UserMessageRow[] = rawRows.map(({ attachment_ids, attachments, stored_attachment_count, ...row }) => ({
      ...row,
      ...projectInputAttachments({ attachment_ids, attachments, attachment_count: stored_attachment_count }),
      event_id: Number(row.event_id),
      text_chars: Number(row.text_chars),
    }));
    return {
      rows,
      total: Number(totals[0]?.total ?? 0),
    };
  }

  listTurnUsage(query: TurnUsageQuery) {
    return readTurnUsagePage(this.sql, query, this.modelCatalog);
  }

  summarizeTurnUsage(query: TurnUsageSummaryQuery) {
    return readTurnUsageSummary(this.sql, query, this.modelCatalog);
  }

  async readRecentEvents(
    sessionId: string,
    limit: number,
    eventTypes?: string[],
  ): Promise<SessionEventRow[]> {
    const types = eventTypes && eventTypes.length > 0 ? eventTypes : null;
    const rows = types === null
      ? await this.sql<Array<Omit<SessionEventRow, "payload"> & { payload: unknown }>>`
          SELECT id, session_id, event_type, payload, searchable_text, created_at
          FROM events
          WHERE session_id = ${sessionId}
            AND (
              ${types as unknown as string[] | null}::text[] IS NULL
              OR event_type = ANY(${types as unknown as string[] | null}::text[])
            )
          ORDER BY id DESC
          LIMIT ${limit}
        `
      : await this.sql<Array<Omit<SessionEventRow, "payload"> & { payload: unknown }>>`
          WITH picked AS (
            SELECT recent.id
            FROM (SELECT DISTINCT unnest(${types}::text[]) AS event_type) requested
            CROSS JOIN LATERAL (
              SELECT e.id
              FROM events e
              WHERE e.session_id = ${sessionId}
                AND e.event_type = requested.event_type
              ORDER BY e.id DESC
              LIMIT ${limit}
            ) recent
            ORDER BY recent.id DESC
            LIMIT ${limit}
          )
          SELECT e.id, e.session_id, e.event_type, e.payload, e.searchable_text, e.created_at
          FROM picked
          JOIN events e ON e.session_id = ${sessionId} AND e.id = picked.id
          ORDER BY e.id DESC
        `;
    return rows.map(normalizeEvent).reverse();
  }

  async readRecentEventsBefore(
    sessionId: string,
    beforeId: number,
    limit: number,
    eventTypes?: string[],
  ): Promise<SessionEventRow[]> {
    const types = eventTypes && eventTypes.length > 0 ? eventTypes : null;
    const rows = types === null
      ? await this.sql<Array<Omit<SessionEventRow, "payload"> & { payload: unknown }>>`
          SELECT id, session_id, event_type, payload, searchable_text, created_at
          FROM events
          WHERE session_id = ${sessionId}
            AND id <= ${beforeId}
            AND (
              ${types as unknown as string[] | null}::text[] IS NULL
              OR event_type = ANY(${types as unknown as string[] | null}::text[])
            )
          ORDER BY id DESC
          LIMIT ${limit}
        `
      : await this.sql<Array<Omit<SessionEventRow, "payload"> & { payload: unknown }>>`
          WITH picked AS (
            SELECT recent.id
            FROM (SELECT DISTINCT unnest(${types}::text[]) AS event_type) requested
            CROSS JOIN LATERAL (
              SELECT e.id
              FROM events e
              WHERE e.session_id = ${sessionId}
                AND e.event_type = requested.event_type
                AND e.id <= ${beforeId}
              ORDER BY e.id DESC
              LIMIT ${limit}
            ) recent
            ORDER BY recent.id DESC
            LIMIT ${limit}
          )
          SELECT e.id, e.session_id, e.event_type, e.payload, e.searchable_text, e.created_at
          FROM picked
          JOIN events e ON e.session_id = ${sessionId} AND e.id = picked.id
          ORDER BY e.id DESC
        `;
    return rows.map(normalizeEvent).reverse();
  }

  async readRecentEventsAfter(
    sessionId: string,
    afterId: number,
    limit: number,
    eventTypes?: string[],
  ): Promise<{ events: SessionEventRow[]; total: number }> {
    const types = eventTypes && eventTypes.length > 0 ? eventTypes : null;
    const readRows = types === null
      ? this.sql<Array<Omit<SessionEventRow, "payload"> & { payload: unknown }>>`
          SELECT id, session_id, event_type, payload, searchable_text, created_at
          FROM events
          WHERE session_id = ${sessionId}
            AND id > ${afterId}
            AND (
              ${types as unknown as string[] | null}::text[] IS NULL
              OR event_type = ANY(${types as unknown as string[] | null}::text[])
            )
          ORDER BY id DESC
          LIMIT ${limit}
        `
      : this.sql<Array<Omit<SessionEventRow, "payload"> & { payload: unknown }>>`
          WITH picked AS (
            SELECT recent.id
            FROM (SELECT DISTINCT unnest(${types}::text[]) AS event_type) requested
            CROSS JOIN LATERAL (
              SELECT e.id
              FROM events e
              WHERE e.session_id = ${sessionId}
                AND e.event_type = requested.event_type
                AND e.id > ${afterId}
              ORDER BY e.id DESC
              LIMIT ${limit}
            ) recent
            ORDER BY recent.id DESC
            LIMIT ${limit}
          )
          SELECT e.id, e.session_id, e.event_type, e.payload, e.searchable_text, e.created_at
          FROM picked
          JOIN events e ON e.session_id = ${sessionId} AND e.id = picked.id
          ORDER BY e.id DESC
        `;
    const countRows = types === null
      ? this.sql<Array<{ total_count: number | string }>>`
          SELECT COUNT(*)::integer AS total_count
          FROM events
          WHERE session_id = ${sessionId} AND id > ${afterId}
        `
      : this.sql<Array<{ total_count: number | string }>>`
          SELECT COUNT(*)::integer AS total_count
          FROM events
          WHERE session_id = ${sessionId}
            AND id > ${afterId}
            AND event_type = ANY(${types}::text[])
        `;
    const [rows, totals] = await Promise.all([readRows, countRows]);
    return {
      events: rows.map(normalizeEvent).reverse(),
      total: Number(totals[0]?.total_count ?? 0),
    };
  }

  async readEventsBetween(
    sessionId: string,
    afterId: number,
    beforeId: number,
    eventTypes: string[],
  ): Promise<SessionEventRow[]> {
    const rows = await this.sql<Array<Omit<SessionEventRow, "payload"> & { payload: unknown }>>`
      SELECT id, session_id, event_type, payload, searchable_text, created_at
      FROM events
      WHERE session_id = ${sessionId}
        AND id > ${afterId}
        AND id < ${beforeId}
        AND event_type = ANY(${eventTypes}::text[])
      ORDER BY id ASC
    `;
    return rows.map(normalizeEvent);
  }

  async readOneEvent(
    sessionId: string,
    eventId: number,
  ): Promise<SessionEventDetailRow | null> {
    const rows = await this.sql<Array<Omit<SessionEventRow, "payload"> & {
      parent_event_id: number | null;
      payload: unknown;
    }>>`
      SELECT * FROM event_read_one(${sessionId}, ${eventId})
    `;
    const row = rows[0];
    return row ? { ...normalizeEvent(row), parent_event_id: row.parent_event_id } : null;
  }

  async streamEventsRaw(
    sessionId: string,
    afterId = 0,
  ): Promise<Array<{ id: number; event_type: string; payload_text: string }>> {
    return await this.sql<Array<{ id: number; event_type: string; payload_text: string }>>`
      SELECT * FROM event_stream_raw(${sessionId}, ${afterId})
    `;
  }

  async searchEvents(
    query: string,
    sessionIds: string[] | null,
    limit: number,
    eventTypes?: string[] | null,
    signal?: AbortSignal,
  ): Promise<SessionEventSearchRow[]> {
    const ids = sessionIds && sessionIds.length > 0 ? sessionIds : null;
    const types = eventTypes && eventTypes.length > 0 ? eventTypes : null;
    const rows = await this.runSearch(signal, (searchSql) =>
      this.createEventSearchQuery(searchSql, query, ids, limit, types));
    return rows.map((row) => ({ ...normalizeEvent(row), score: Number(row.score) }));
  }

  async searchEventsOnConnection(
    query: string,
    sessionIds: string[] | null,
    limit: number,
    eventTypes: string[] | null,
    runQuery: LiveSearchQueryRunner,
  ): Promise<SessionEventSearchRow[]> {
    const ids = sessionIds && sessionIds.length > 0 ? sessionIds : null;
    const types = eventTypes && eventTypes.length > 0 ? eventTypes : null;
    const rows = await runQuery((searchSql) =>
      this.createEventSearchQuery(searchSql, query, ids, limit, types));
    return rows.map((row) => ({ ...normalizeEvent(row), score: Number(row.score) }));
  }

  async searchEventsBySessionId(
    query: string,
    eventTypes: string[] | null,
    limit: number,
    signal?: AbortSignal,
  ): Promise<SessionEventSearchRow[]> {
    const types = eventTypes && eventTypes.length > 0 ? eventTypes : null;
    const rows = await this.runSearch(signal, (searchSql) =>
      this.createSessionIdSearchQuery(searchSql, query, types, limit));
    return rows.map((row) => ({ ...normalizeEvent(row), score: Number(row.score) }));
  }

  async searchEventsBySessionIdOnConnection(
    query: string,
    eventTypes: string[] | null,
    limit: number,
    runQuery: LiveSearchQueryRunner,
  ): Promise<SessionEventSearchRow[]> {
    const types = eventTypes && eventTypes.length > 0 ? eventTypes : null;
    const rows = await runQuery((searchSql) =>
      this.createSessionIdSearchQuery(searchSql, query, types, limit));
    return rows.map((row) => ({ ...normalizeEvent(row), score: Number(row.score) }));
  }

  /**
   * 공유 풀에서 낸 질의 하나를 요청 중단 신호에 묶는다. 검색처럼 요청 소유
   * 연결을 열지 않고(이 조회는 하루 수만 번이라 연결 수와 생성 비용이 문제다),
   * 신호가 오면 그 질의만 취소해 연결을 풀로 돌려보낸다. 질의를 await하기 전에
   * pending으로 잡아 두고, 끝나면 리스너를 뗀다. 이미 중단된 신호에는 질의를 내지 않는다.
   */
  private async runPoolQuery<T extends readonly Record<string, unknown>[]>(
    signal: AbortSignal | undefined,
    createQuery: () => LiveSearchPendingQuery<T>,
  ): Promise<T> {
    if (signal === undefined) return await createQuery();
    if (signal.aborted) throw abortReasonFromSignal(signal, "event read was cancelled");
    const pending = createQuery();
    const onAbort = () => {
      cancelLiveSearchQuerySafely(
        pending,
        (error) => this.reportSearchCancelError(error),
      );
    };
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) {
      // 리스너를 붙이기 전에 중단됐다면 이벤트가 다시 오지 않는다. 직접 취소하고 끝낸다.
      signal.removeEventListener("abort", onAbort);
      cancelLiveSearchQuerySafely(
        pending,
        (error) => this.reportSearchCancelError(error),
      );
      throw abortReasonFromSignal(signal, "event read was cancelled");
    }
    try {
      return await pending;
    } catch (error) {
      // 취소로 난 57014는 검색 중단과 같은 취소 오류로 바꾼다. 연결은 풀로 돌아간다.
      if (signal.aborted) {
        throw abortReasonFromSignal(signal, "event read was cancelled");
      }
      throw error;
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }

  private async runOwnedSearch<T extends readonly Record<string, unknown>[]>(
    signal: AbortSignal | undefined,
    createQuery: (sql: LiveSearchSql) => LiveSearchPendingQuery<T>,
  ): Promise<T> {
    if (!this.searchConnectionFactory) {
      throw new Error("event search cancellation requires a request-owned search connection");
    }
    try {
      return await withLiveSearchDbConnection(
        this.searchConnectionFactory,
        signal,
        (error) => this.reportSearchCancelError(error),
        (runQuery) => runQuery(createQuery),
      );
    } catch (error) {
      if (signal?.aborted) {
        throw signal.reason ?? new Error("event search was cancelled");
      }
      if (isPostgresStatementTimeout(error)) throw new EventSearchDeadlineError();
      throw error;
    }
  }

  private createEventSearchQuery(
    sql: LiveSearchSql,
    query: string,
    sessionIds: string[] | null,
    limit: number,
    eventTypes: string[] | null,
  ): LiveSearchPendingQuery<readonly EventSearchRecord[]> {
    return sql<readonly EventSearchRecord[]>`
      SELECT * FROM event_search(
        ${query},
        ${sessionIds as unknown as string[] | null},
        ${limit},
        ${eventTypes as unknown as string[] | null}
      )
    `;
  }

  private createSessionIdSearchQuery(
    sql: LiveSearchSql,
    query: string,
    eventTypes: string[] | null,
    limit: number,
  ): LiveSearchPendingQuery<readonly EventSearchRecord[]> {
    return sql<readonly EventSearchRecord[]>`
      SELECT * FROM session_id_search(
        ${query},
        ${eventTypes as unknown as string[] | null},
        ${limit}
      )
    `;
  }

  private runSearch<T extends readonly Record<string, unknown>[]>(
    signal: AbortSignal | undefined,
    createQuery: (sql: SqlClient) => Promise<T>,
  ): Promise<T> {
    if (this.searchConnectionFactory) {
      return this.runOwnedSearch(signal, (sql) =>
        createQuery(sql as unknown as SqlClient) as LiveSearchPendingQuery<T>);
    }
    if (signal !== undefined) {
      return Promise.reject(new Error(
        "event search cancellation requires a request-owned search connection",
      ));
    }
    return createQuery(this.sql);
  }

  private reportSearchCancelError(error: unknown): void {
    try {
      this.onSearchCancelError?.(error);
    } catch {
      // Cancellation reporting must not hide the caller's cancellation error.
    }
  }
}
