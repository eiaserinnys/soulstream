import { effectiveSessionPerson } from "../../session/effective_session_person.js";
import { formatCardReference, type SessionReadPeriod } from "@soulstream/mcp-contract";

import { readSessionReferences } from "../../cards/card_reference_repository.js";
import type { RepositorySql } from "../../cards/control_plane/card_types.js";
import type { SqlClient } from "../control_plane_types.js";

type SessionSummaryQueryRow = HostSessionSummaryRow & {
  event_count: string | number;
  history_archived: boolean;
  last_event_id: string | number | null;
  last_read_event_id: string | number | null;
  total_count: string | number;
};

export interface HostSessionRow extends Record<string, unknown> {
  summary_run?: boolean;
  agent_owner_user_id?: string | null;
  session_id: string;
  folder_id: string | null;
  card_id?: string | null;
  card_assignee_replacement?: { current_assignee_session_id: string } | null;
  predecessor_session_id: string | null;
}

export interface HostSessionSummaryRow extends Record<string, unknown> {
  session_id: string;
  display_name: string | null;
  agent_id: string | null;
  updated_at: Date;
}

export interface HostPersistentSessionRow extends Record<string, unknown> {
  session_id: string;
  display_name: string | null;
  node_id: string | null;
  folder_id: string | null;
  agent_id: string | null;
  session_type: string | null;
  model_preset: string | null;
  model: string | null;
  reasoning_effort: string | null;
  status: string | null;
  metadata: unknown;
  created_at: Date;
  updated_at: Date;
}

export interface HostSessionExecutionChainRow extends Record<string, unknown> {
  session_id: string;
  caller_session_id: string | null;
  model_preset: string | null;
  model: string | null;
  agent_id: string | null;
}

export interface HostSessionExecutionChain {
  root: HostSessionExecutionChainRow | null;
  ancestors: HostSessionExecutionChainRow[];
}

export interface HostSessionOwnerNode {
  node_id: string | null;
}

export class SessionReadRepository {
  constructor(private readonly sql: SqlClient) {}

  async listExistingSessionIds(sessionIds: string[]): Promise<string[]> {
    const rows = await this.sql<{ session_id: string }[]>`
      SELECT session_id FROM sessions WHERE session_id = ANY(${sessionIds}::text[])
    `;
    return rows.map((row) => row.session_id);
  }

  /**
   * Reads only the owning node. A caller that just routes a message must not
   * pay for the whole session row (metadata can reach hundreds of KB).
   */
  async getSessionOwnerNode(sessionId: string): Promise<HostSessionOwnerNode | null> {
    const rows = await this.sql<HostSessionOwnerNode[]>`
      SELECT node_id FROM sessions WHERE session_id = ${sessionId} LIMIT 1
    `;
    const row = rows[0];
    return row === undefined ? null : { node_id: row.node_id };
  }

  async getSession(sessionId: string, forAccess = false): Promise<HostSessionRow | null> {
    const rows = forAccess ? await this.sql<HostSessionRow[]>`
      SELECT s.*, ${effectiveSessionPerson(this.sql)} AS access_user_id FROM session_get(${sessionId}) s
    ` : await this.sql<HostSessionRow[]>`
      SELECT * FROM session_get(${sessionId})
    `;
    const session = rows[0];
    if (!session) return null;

    let replacement: HostSessionRow["card_assignee_replacement"] = null;
    if (session.card_id) {
      const replacements = await this.sql<{
        current_assignee_session_id: string;
      }[]>`
        SELECT c.assignee_session_id AS current_assignee_session_id
        FROM cards c
        WHERE c.id = ${session.card_id}
          AND c.assignee_kind = 'session'
          AND c.assignee_session_id IS NOT NULL
          AND c.assignee_session_id <> ${sessionId}
          AND EXISTS (
            SELECT 1
            FROM folder_operations op
            WHERE op.target_kind = 'card'
              AND op.target_id = c.id
              AND op.operation_type = 'update_card'
              AND op.payload_json->'replacement'->>'from_session_id' = ${sessionId}
          )
        LIMIT 1
      `;
      const current = replacements[0]?.current_assignee_session_id;
      if (current) replacement = { current_assignee_session_id: current };
    }
    return { ...session, card_assignee_replacement: replacement };
  }

  /**
   * Reads the session row and its caller ancestry in one query. The visited array
   * stops a cycle from looping and the depth cap bounds a pathological chain; in
   * either case the last row keeps a non-null `caller_session_id` with no next row,
   * which the isolation policy treats as unresolved ancestry.
   */
  async getSessionCallerChain(sessionId: string): Promise<HostSessionExecutionChain> {
    const rows = await this.sql<Array<HostSessionExecutionChainRow & { depth: number | string }>>`
      WITH RECURSIVE chain AS (
        SELECT
          s.session_id,
          s.caller_session_id,
          s.model_preset,
          s.model,
          s.agent_id,
          0 AS depth,
          ARRAY[s.session_id] AS visited
        FROM sessions s
        WHERE s.session_id = ${sessionId}
        UNION ALL
        SELECT
          s.session_id,
          s.caller_session_id,
          s.model_preset,
          s.model,
          s.agent_id,
          chain.depth + 1,
          chain.visited || s.session_id
        FROM chain
        JOIN sessions s ON s.session_id = chain.caller_session_id
        WHERE NOT (s.session_id = ANY(chain.visited))
          AND chain.depth < 64
      )
      SELECT session_id, caller_session_id, model_preset, model, agent_id
      FROM chain
      ORDER BY depth ASC
    `;
    const [root, ...ancestors] = rows;
    if (root === undefined) return { root: null, ancestors: [] };
    const project = (row: HostSessionExecutionChainRow): HostSessionExecutionChainRow => ({
      session_id: row.session_id,
      caller_session_id: row.caller_session_id,
      model_preset: row.model_preset,
      model: row.model,
      agent_id: row.agent_id,
    });
    return { root: project(root), ancestors: ancestors.map((row) => project(row)) };
  }

  /**
   * Every session whose `persistent_session` marker is on, oldest first. Filtered in
   * SQL so a long tail of ordinary sessions can never push a persistent one out.
   */
  async listPersistentSessions(): Promise<HostPersistentSessionRow[]> {
    return await this.sql<HostPersistentSessionRow[]>`
      SELECT
        s.session_id,
        s.pas_kind,
        s.display_name,
        s.node_id,
        s.folder_id,
        s.agent_id,
        s.session_type,
        s.model_preset,
        s.model,
        s.reasoning_effort,
        s.status,
        s.metadata,
        s.created_at,
        s.updated_at
      FROM sessions s
      WHERE s.metadata @> '[{"type":"persistent_session","value":{"enabled":true}}]'::jsonb
      ORDER BY s.created_at ASC, s.session_id ASC
    `;
  }

  async listSessionsSummary(params: {
    search?: string | null;
    limit: number;
    offset: number;
    allowedFolderIds?: readonly string[];
    summaryViewerId?: string | null;
    folderId?: string | null;
    nodeId?: string | null;
    period?: SessionReadPeriod;
  }): Promise<{ sessions: HostSessionSummaryRow[]; total: number }> {
    let rows: SessionSummaryQueryRow[];
    if (params.period) {
      rows = await this.sql<SessionSummaryQueryRow[]>`
        WITH paged AS (
          SELECT
            s.session_id,
            s.card_id,
            s.display_name,
            s.status,
            s.session_type,
            s.created_at,
            s.updated_at,
            s.away_summary,
            s.caller_session_id,
            s.last_event_id,
            s.last_read_event_id,
            s.node_id,
            s.agent_id,
            s.model_preset,
            s.model,
            NULLIF(s.reasoning_effort, 'auto') AS reasoning_effort,
            s.predecessor_session_id,
            (SELECT m->'value'->'entries' FROM jsonb_array_elements(COALESCE(s.metadata,'[]'::jsonb)) m WHERE m->>'type'='persistent_report' LIMIT 1) AS persistent_report,
            COUNT(*) OVER()::BIGINT AS total_count
          FROM sessions s
          WHERE (
            ${params.search ?? null}::text IS NULL
            OR s.display_name ILIKE '%' || ${params.search ?? null} || '%'
          )
            AND (
              ${params.folderId ?? null}::text IS NULL
              OR s.folder_id = ${params.folderId ?? null}
            )
            AND (${params.allowedFolderIds ?? null}::text[] IS NULL OR COALESCE(s.folder_id,'') = ANY(${params.allowedFolderIds ?? null}::text[]))
            AND (${params.allowedFolderIds === undefined} OR NOT s.summary_run OR s.agent_owner_user_id::text = ${params.summaryViewerId ?? null})
            AND (
              ${params.nodeId ?? null}::text IS NULL
              OR s.node_id = ${params.nodeId ?? null}
            )
            AND EXISTS (
              SELECT 1 FROM events e
              WHERE e.session_id = s.session_id
                AND e.created_at >= ${params.period.since}::timestamptz
                AND e.created_at < ${params.period.until}::timestamptz
            )
          ORDER BY s.updated_at DESC, s.session_id DESC
          LIMIT ${params.limit} OFFSET ${params.offset}
        )
        SELECT
          paged.*,
          (
            SELECT COUNT(*)::BIGINT
            FROM events
            WHERE events.session_id = paged.session_id
              AND NOT EXISTS (
                SELECT 1 FROM session_event_archives a
                WHERE a.session_id = paged.session_id
                  AND a.state = 'committed'
                  AND events.id BETWEEN a.first_event_id AND a.last_event_id
              )
          ) + COALESCE((
            SELECT SUM(a.event_count)::BIGINT
            FROM session_event_archives a
            WHERE a.session_id = paged.session_id AND a.state = 'committed'
          ), 0) AS event_count,
          EXISTS (
            SELECT 1 FROM session_event_archives a
            WHERE a.session_id = paged.session_id AND a.state IN ('committed', 'thawed')
          ) AS history_archived
        FROM paged
        ORDER BY paged.updated_at DESC, paged.session_id DESC
      `;
    } else {
      rows = await this.sql<SessionSummaryQueryRow[]>`
      WITH paged AS (
        SELECT
          s.session_id,
          s.card_id,
          s.display_name,
          s.status,
          s.session_type,
          s.created_at,
          s.updated_at,
          s.away_summary,
          s.caller_session_id,
          s.last_event_id,
          s.last_read_event_id,
          s.node_id,
          s.agent_id,
          s.model_preset,
          s.model,
          -- "auto" is a DB-internal marker meaning "resolved to no effort"
          -- (see soul-server-ts/src/task/session_effort_storage.ts). Public
          -- projections report it the way an unspecified effort always was.
          -- getSession() deliberately keeps the raw value: node hydration must
          -- tell a pre-089 NULL apart from a recorded "auto".
          NULLIF(s.reasoning_effort, 'auto') AS reasoning_effort,
          s.predecessor_session_id,
          (SELECT m->'value'->'entries' FROM jsonb_array_elements(COALESCE(s.metadata,'[]'::jsonb)) m WHERE m->>'type'='persistent_report' LIMIT 1) AS persistent_report,
          COUNT(*) OVER()::BIGINT AS total_count
        FROM sessions s
        WHERE (
          ${params.search ?? null}::text IS NULL
          OR s.display_name ILIKE '%' || ${params.search ?? null} || '%'
        )
          AND (
            ${params.folderId ?? null}::text IS NULL
            OR s.folder_id = ${params.folderId ?? null}
          )
          AND (${params.allowedFolderIds ?? null}::text[] IS NULL OR COALESCE(s.folder_id,'') = ANY(${params.allowedFolderIds ?? null}::text[]))
          AND (${params.allowedFolderIds === undefined} OR NOT s.summary_run OR s.agent_owner_user_id::text = ${params.summaryViewerId ?? null})
          AND (
            ${params.nodeId ?? null}::text IS NULL
            OR s.node_id = ${params.nodeId ?? null}
          )
        ORDER BY s.updated_at DESC, s.session_id DESC
        LIMIT ${params.limit} OFFSET ${params.offset}
      )
      SELECT
        paged.*,
        (
          SELECT COUNT(*)::BIGINT
          FROM events
          WHERE events.session_id = paged.session_id
            AND NOT EXISTS (
              SELECT 1 FROM session_event_archives a
              WHERE a.session_id = paged.session_id
                AND a.state = 'committed'
                AND events.id BETWEEN a.first_event_id AND a.last_event_id
            )
        ) + COALESCE((
          SELECT SUM(a.event_count)::BIGINT
          FROM session_event_archives a
          WHERE a.session_id = paged.session_id AND a.state = 'committed'
        ), 0) AS event_count,
        EXISTS (
          SELECT 1 FROM session_event_archives a
          WHERE a.session_id = paged.session_id AND a.state IN ('committed', 'thawed')
        ) AS history_archived
      FROM paged
      ORDER BY paged.updated_at DESC, paged.session_id DESC
      `;
    }
    return {
      sessions: rows.map(({ total_count: _totalCount, ...row }) => ({
        ...row,
        event_count: Number(row.event_count),
        last_event_id: row.last_event_id == null ? null : Number(row.last_event_id),
        last_read_event_id:
          row.last_read_event_id == null ? null : Number(row.last_read_event_id),
      })),
      total: rows[0] ? Number(rows[0].total_count) : 0,
    };
  }

  async listSessionsForUpstreamDump(params: {
    limit: number;
    offset: number;
    nodeId: string;
  }): Promise<{ sessions: Array<Record<string, unknown>>; total: number }> {
    const rows = await this.sql<Array<Record<string, unknown> & { session_id: string }>>`
      SELECT
        s.session_id,
        s.display_name,
        s.status,
        s.session_type,
        s.created_at,
        s.updated_at,
        (
          SELECT COUNT(*)::int FROM events e
          WHERE e.session_id = s.session_id
            AND NOT EXISTS (
              SELECT 1 FROM session_event_archives a
              WHERE a.session_id = s.session_id
                AND a.state = 'committed'
                AND e.id BETWEEN a.first_event_id AND a.last_event_id
            )
        ) + COALESCE((
          SELECT SUM(a.event_count)::int FROM session_event_archives a
          WHERE a.session_id = s.session_id AND a.state = 'committed'
        ), 0) AS event_count,
        s.away_summary,
        s.caller_session_id,
        s.predecessor_session_id,
        s.last_event_id,
        s.last_read_event_id,
        s.node_id,
        s.agent_id,
        s.model_preset,
        s.model,
        NULLIF(s.reasoning_effort, 'auto') AS reasoning_effort,
        s.prompt,
        s.folder_id,
        s.card_id,
        s.metadata,
        s.last_message,
        s.client_id,
        s.review_required,
        s.review_state
      FROM sessions s
      WHERE s.node_id = ${params.nodeId}
      ORDER BY s.updated_at DESC, s.session_id DESC
      LIMIT ${params.limit} OFFSET ${params.offset}
    `;
    const counts = await this.sql<Array<{ count: string | number }>>`
      SELECT COUNT(*) AS count
      FROM sessions
      WHERE node_id = ${params.nodeId}
    `;
    return {
      sessions: rows.map((row) => ({ ...row, binding_warnings: [] })),
      total: Number(counts[0]?.count ?? 0),
    };
  }

  async listRunningSessionsSummary(params: {
    allowedFolderIds?: readonly string[];
    limit: number;
    excludeSessionId?: string | null;
  }): Promise<{ sessions: Array<Record<string, unknown>>; total: number }> {
    const rows = await this.sql<Array<Record<string, unknown> & {
      session_id: string;
      updated_at: Date;
      total_count: string | number;
    }>>`
      WITH filtered AS (
        SELECT
          s.session_id,
          s.card_id,
          s.display_name,
          s.node_id,
          s.folder_id,
        s.card_id,
          f.name AS folder_name,
          s.updated_at
        FROM sessions s
        LEFT JOIN folders f ON f.id = s.folder_id
        WHERE s.status = 'running'
          AND (${params.allowedFolderIds === undefined} OR NOT s.summary_run)
          AND (${params.allowedFolderIds ?? null}::text[] IS NULL OR COALESCE(s.folder_id,'') = ANY(${params.allowedFolderIds ?? null}::text[]))
          AND (
            ${params.excludeSessionId ?? null}::text IS NULL
            OR s.session_id <> ${params.excludeSessionId ?? null}
          )
      )
      SELECT f.*, (SELECT COUNT(*) FROM filtered)::BIGINT AS total_count
      FROM filtered f
      ORDER BY f.updated_at DESC, f.session_id DESC
      LIMIT ${params.limit}
    `;
    return {
      sessions: rows.map(({ total_count: _totalCount, ...row }) => row),
      total: rows[0] ? Number(rows[0].total_count) : 0,
    };
  }

  async listActiveChildSessionsSummary(callerSessionId: string): Promise<{
    sessions: Array<{
      session_id: string;
      display_name: string | null;
      agent_id: string | null;
      model_preset: string | null;
      status: "initializing" | "running";
      card_id: string | null;
      /** `#412.s2` when the session is on a card that has a number, otherwise null. */
      reference: string | null;
      created_at: Date;
    }>;
    total: number;
  }> {
    const rows = await this.sql<Array<{
      session_id: string;
      display_name: string | null;
      agent_id: string | null;
      model_preset: string | null;
      status: "initializing" | "running";
      card_id: string | null;
      created_at: Date;
      total_count: string | number;
    }>>`
      WITH active_children AS (
        SELECT
          s.session_id,
          s.display_name,
          s.agent_id,
          s.model_preset,
          s.status,
          s.card_id,
          s.created_at
        FROM sessions s
        WHERE s.caller_session_id = ${callerSessionId}
          AND s.status IN ('initializing', 'running')
      )
      SELECT active_children.*, COUNT(*) OVER ()::integer AS total_count
      FROM active_children
      ORDER BY created_at DESC, session_id COLLATE "C"
    `;
    // persistence_host_runtime.ts passes the board-yjs query adapter typed as the driver's client; this is that adapter.
    const references = await readSessionReferences(
      this.sql as unknown as RepositorySql,
      rows.map((row) => row.session_id),
    );
    return {
      sessions: rows.map(({ total_count: _totalCount, ...session }) => {
        const reference = references.get(session.session_id);
        return {
          ...session,
          reference: reference
            ? formatCardReference(reference.cardNumber, { kind: "session", ordinal: reference.ordinal })
            : null,
        };
      }),
      total: Number(rows[0]?.total_count ?? 0),
    };
  }

}
