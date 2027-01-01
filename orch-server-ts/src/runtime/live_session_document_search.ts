import type { CogitoSearchParams } from "../cogito/cogito_routes.js";
import {
  chooseSessionSummary,
  SessionDocumentSearchIndex,
  type SessionDocumentRecord,
  type SessionDocumentRosterRow,
  type SessionSummaryEvent,
} from "../search/session_document_search_index.js";
import type { SessionBackendCatalogEntry } from "./live_session_serialization.js";
import { SESSION_LINK_JOINS_SQL } from "./live_session_link_sql.js";
import {
  assertSearchMayContinue,
  SearchDeadlineError,
  runSearchQuery,
} from "./live_session_search_candidates.js";
import type {
  LiveSearchDbConnectionFactory,
  LiveSearchPendingQuery,
  LiveSearchSql,
} from "./live_db_sql.js";

type ActiveQuery = { current?: LiveSearchPendingQuery<readonly Record<string, unknown>[]> };
type SessionSourceRow = Omit<SessionDocumentRecord, "summary">;
type SessionDigestRow = { readonly session_id: string; readonly highlight: string | null };
type SessionSummarySourceRow = SessionSummaryEvent & { readonly session_id: string };

const DOCUMENT_INDEX_INITIALIZATION_TIMEOUT_MS = 60_000;

export class LiveSessionDocumentSearch {
  readonly index: SessionDocumentSearchIndex;
  private initialized = false;
  private watermarkMs = 0;
  private refreshPromise: Promise<number> | undefined;
  private initializationPromise: Promise<void> | undefined;

  constructor(private readonly connectionFactory: LiveSearchDbConnectionFactory, systemTimezone?: () => string) {
    this.index = new SessionDocumentSearchIndex(systemTimezone);
  }

  get isInitialized(): boolean {
    return this.initialized;
  }

  ensureInitialized(): Promise<void> {
    if (this.initialized) return Promise.resolve();
    this.initializationPromise ??= this.initializeIndex()
      .finally(() => { this.initializationPromise = undefined; });
    return this.initializationPromise;
  }

  private async initializeIndex(): Promise<void> {
    const startedAt = Date.now();
    const deadlineAt = startedAt + DOCUMENT_INDEX_INITIALIZATION_TIMEOUT_MS;
    const activeQuery: ActiveQuery = {};
    const signal = new AbortController().signal;
    const factory = this.connectionFactory.indexInitialization ?? this.connectionFactory;
    const connection = await factory.open(DOCUMENT_INDEX_INITIALIZATION_TIMEOUT_MS);
    try {
      await connection.sql.setStatementTimeout?.(DOCUMENT_INDEX_INITIALIZATION_TIMEOUT_MS);
      const sessions = await runSearchQuery(activeQuery, () => connection.sql`
        SELECT
          session_id,
          display_name,
          left(prompt, 2000) AS prompt,
          left(last_assistant_text, 400) AS last_assistant_text,
          created_at,
          agent_id, summary_run, agent_owner_user_id
        FROM sessions
        WHERE COALESCE(session_type, '') <> 'llm'
      `, signal, deadlineAt, connection.sql, deadlineAt - Date.now()) as readonly SessionSourceRow[];
      const digests = await runSearchQuery(activeQuery, () => connection.sql`
        SELECT session_id, left(highlight, 1500) AS highlight
        FROM session_digests
      `, signal, deadlineAt, connection.sql, deadlineAt - Date.now()) as readonly SessionDigestRow[];
      const events = await runSearchQuery(activeQuery, () => connection.sql`
        SELECT
          session_id,
          id AS event_id,
          left(payload->>'content', 1500) AS content
        FROM events
        WHERE event_type = 'turn_summary'
        ORDER BY session_id, id
      `, signal, deadlineAt, connection.sql, deadlineAt - Date.now()) as readonly SessionSummarySourceRow[];
      await this.index.initializeAsync(assembleSessionDocumentRecords(sessions, digests, events));
      this.initialized = true;
      this.watermarkMs = startedAt;
    } finally {
      await connection.close();
    }
  }

  refresh(input: {
    readonly sql: LiveSearchSql;
    readonly activeQuery: ActiveQuery;
    readonly deadlineAt: number;
    readonly signal: AbortSignal;
  }): Promise<number> {
    if (!this.initialized) return this.waitForInitialization(input.signal, input.deadlineAt);
    if (this.refreshPromise) return waitForSharedRefresh(this.refreshPromise, input.signal, input.deadlineAt);
    this.refreshPromise = this.refreshInternal(input).finally(() => { this.refreshPromise = undefined; });
    return this.refreshPromise;
  }

  private async waitForInitialization(signal: AbortSignal, deadlineAt: number): Promise<number> {
    const startedAt = Date.now();
    await waitForSharedRefresh(this.ensureInitialized(), signal, deadlineAt);
    return Math.max(0, Date.now() - startedAt);
  }

  private async refreshInternal(input: {
    readonly sql: LiveSearchSql;
    readonly activeQuery: ActiveQuery;
    readonly deadlineAt: number;
    readonly signal: AbortSignal;
  }): Promise<number> {
    const startedAt = Date.now();
    assertSearchMayContinue(input.signal, input.deadlineAt);
    const roster = await runSearchQuery(input.activeQuery, () => input.sql`
      SELECT session_id, display_name
      FROM sessions
      WHERE COALESCE(session_type, '') <> 'llm'
    `, input.signal, input.deadlineAt, input.sql, input.deadlineAt - Date.now()) as readonly SessionDocumentRosterRow[];
    const { refreshSessionIds, deletedSessionIds } = this.index.findRosterChanges(roster);
    const overlap = new Date(this.watermarkMs - 5_000).toISOString();
    const timestampChanges = await runSearchQuery(input.activeQuery, () => input.sql`
      SELECT session_id
      FROM sessions
      WHERE COALESCE(session_type, '') <> 'llm'
        AND created_at >= ${overlap}::timestamptz
      UNION
      SELECT session_id
      FROM sessions
      WHERE COALESCE(session_type, '') <> 'llm'
        AND sessions.updated_at >= ${overlap}::timestamptz
      UNION
      SELECT session_id
      FROM session_digests
      WHERE updated_at >= ${overlap}::timestamptz
      UNION
      SELECT DISTINCT session_id
      FROM events
      WHERE event_type = 'turn_summary'
        AND created_at >= ${overlap}::timestamptz
    `, input.signal, input.deadlineAt, input.sql, input.deadlineAt - Date.now()) as readonly { readonly session_id: string }[];
    const liveSessionIds = new Set(roster.map((row) => row.session_id));
    const refreshIds = [...new Set([
      ...refreshSessionIds,
      ...timestampChanges.map((row) => row.session_id),
    ])].filter((sessionId) => liveSessionIds.has(sessionId)).sort();

    if (refreshIds.length > 0) {
      const sessions = await runSearchQuery(input.activeQuery, () => input.sql`
        SELECT
          session_id,
          display_name,
          left(prompt, 2000) AS prompt,
          left(last_assistant_text, 400) AS last_assistant_text,
          created_at,
          agent_id, summary_run, agent_owner_user_id
        FROM sessions
        WHERE session_id = ANY(${refreshIds}::text[])
          AND COALESCE(session_type, '') <> 'llm'
      `, input.signal, input.deadlineAt, input.sql, input.deadlineAt - Date.now()) as readonly SessionSourceRow[];
      const digests = await runSearchQuery(input.activeQuery, () => input.sql`
        SELECT session_id, left(highlight, 1500) AS highlight
        FROM session_digests
        WHERE session_id = ANY(${refreshIds}::text[])
      `, input.signal, input.deadlineAt, input.sql, input.deadlineAt - Date.now()) as readonly SessionDigestRow[];
      const events = await runSearchQuery(input.activeQuery, () => input.sql`
        SELECT
          session_id,
          id AS event_id,
          left(payload->>'content', 1500) AS content
        FROM events
        WHERE session_id = ANY(${refreshIds}::text[])
          AND event_type = 'turn_summary'
        ORDER BY session_id, id
      `, input.signal, input.deadlineAt, input.sql, input.deadlineAt - Date.now()) as readonly SessionSummarySourceRow[];
      this.index.applyRefresh(
        assembleSessionDocumentRecords(sessions, digests, events),
        deletedSessionIds,
      );
    } else {
      this.index.applyRefresh([], deletedSessionIds);
    }
    this.watermarkMs = startedAt;
    return Math.max(0, Date.now() - startedAt);
  }
}

function waitForSharedRefresh<T>(
  sharedRefresh: Promise<T>,
  signal: AbortSignal,
  deadlineAt: number,
): Promise<T> {
  assertSearchMayContinue(signal, deadlineAt);
  return new Promise((resolve, reject) => {
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    const onAbort = () => {
      cleanup();
      reject(new SearchDeadlineError("search request was cancelled"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    sharedRefresh.then((value) => {
      cleanup();
      try {
        assertSearchMayContinue(signal, deadlineAt);
        resolve(value);
      } catch (error) {
        reject(error);
      }
    }, (error: unknown) => {
      cleanup();
      reject(error);
    });
  });
}

function assembleSessionDocumentRecords(
  sessions: readonly SessionSourceRow[],
  digests: readonly SessionDigestRow[],
  events: readonly SessionSummarySourceRow[],
): SessionDocumentRecord[] {
  const highlights = new Map(digests.map((row) => [row.session_id, row.highlight]));
  const summaries = new Map<string, SessionSummaryEvent[]>();
  for (const event of events) {
    const sessionEvents = summaries.get(event.session_id) ?? [];
    sessionEvents.push({ event_id: event.event_id, content: event.content });
    summaries.set(event.session_id, sessionEvents);
  }
  return sessions.map((session) => {
    const summary = chooseSessionSummary(
      highlights.get(session.session_id) ?? null,
      summaries.get(session.session_id) ?? [],
    );
    return { ...session, summary };
  });
}

export type SessionDocumentCandidateRow = Record<string, unknown> & { readonly session_id: string };

export async function loadSessionDocumentCandidateRows(input: {
  readonly sql: LiveSearchSql;
  readonly sessionIds: readonly string[];
  readonly params: CogitoSearchParams;
  readonly activeQuery: ActiveQuery;
  readonly deadlineAt: number;
  readonly signal: AbortSignal;
  readonly backendCatalog: readonly SessionBackendCatalogEntry[];
  readonly limit: number;
}): Promise<readonly SessionDocumentCandidateRow[]> {
  if (input.sessionIds.length === 0) return [];
  const filters = input.params.session_filters;
  const allowedFolders = input.params.allowedFolderIds ?? null;
  const statuses = filters?.statuses?.length ? filters.statuses : null;
  const backends = filters?.backends?.length ? filters.backends : null;
  const backendCatalog = JSON.stringify(input.backendCatalog);
  return await runSearchQuery(input.activeQuery, () => input.sql`
    WITH requested AS (
      SELECT session_id, ordinality
      FROM unnest(${input.sessionIds}::text[]) WITH ORDINALITY AS ids(session_id, ordinality)
    )
    SELECT
      session.session_id,
      session.display_name,
      session.prompt AS session_prompt,
      session.review_required,
      session.folder_id,
      session.node_id,
      session.status,
      COALESCE(
        (SELECT mapping.value->>'backend'
         FROM jsonb_array_elements(${backendCatalog}::text::jsonb) AS mapping(value)
         WHERE mapping.value->>'kind' = 'preset'
           AND mapping.value->>'node_id' = session.node_id
           AND mapping.value->>'model_preset' = session.model_preset
         LIMIT 1),
        (SELECT mapping.value->>'backend'
         FROM jsonb_array_elements(${backendCatalog}::text::jsonb) AS mapping(value)
         WHERE mapping.value->>'kind' = 'agent'
           AND mapping.value->>'node_id' = session.node_id
           AND mapping.value->>'agent_id' = session.agent_id
         LIMIT 1)
      ) AS backend,
      (SELECT mapping.value->>'agent_name'
       FROM jsonb_array_elements(${backendCatalog}::text::jsonb) AS mapping(value)
       WHERE mapping.value->>'kind' = 'agent'
         AND mapping.value->>'node_id' = session.node_id
         AND mapping.value->>'agent_id' = session.agent_id
       LIMIT 1) AS agent_name,
      session.caller_session_id AS parent_session_id,
      session.created_at AS session_created_at,
      session.updated_at AS session_updated_at,
      folder_evidence.name AS folder_name,
      folder_evidence.folder_evidence_kind,
      folder_evidence.folder_evidence_title,
      linked_card.id AS card_id,
      linked_card.number AS card_number,
      linked_card.title AS card_title,
      linked_card.status AS card_status
    FROM requested
    JOIN sessions session ON session.session_id = requested.session_id
${input.sql.unsafe(SESSION_LINK_JOINS_SQL)}
    WHERE COALESCE(session.session_type, '') <> 'llm'
      AND (${input.params.summaryViewer ?? null}::text IS NULL OR NOT session.summary_run
        OR session.agent_owner_user_id::text = ${input.params.summaryViewer ?? null})
      AND (${allowedFolders}::text[] IS NULL OR COALESCE(session.folder_id,'') = ANY(${allowedFolders}::text[]))
      AND (${filters?.node_id ?? null}::text IS NULL OR session.node_id = ${filters?.node_id ?? null}::text)
      AND (${statuses}::text[] IS NULL OR session.status = ANY(${statuses}::text[]))
      AND (${filters?.updated_after ?? null}::timestamptz IS NULL
        OR session.updated_at >= ${filters?.updated_after ?? null}::timestamptz)
      AND (${backends}::text[] IS NULL OR COALESCE(
        (SELECT mapping.value->>'backend'
         FROM jsonb_array_elements(${backendCatalog}::text::jsonb) AS mapping(value)
         WHERE mapping.value->>'kind' = 'preset'
           AND mapping.value->>'node_id' = session.node_id
           AND mapping.value->>'model_preset' = session.model_preset
         LIMIT 1),
        (SELECT mapping.value->>'backend'
         FROM jsonb_array_elements(${backendCatalog}::text::jsonb) AS mapping(value)
         WHERE mapping.value->>'kind' = 'agent'
           AND mapping.value->>'node_id' = session.node_id
           AND mapping.value->>'agent_id' = session.agent_id
         LIMIT 1)
      ) = ANY(${backends}::text[]))
    ORDER BY requested.ordinality
    LIMIT ${input.limit}
  `, input.signal, input.deadlineAt, input.sql) as readonly SessionDocumentCandidateRow[];
}
