import type { FolderContentSql } from "../board/folder_content_sql.js";
import type { SessionStatisticsDailyState } from "./session_statistics_daily_state.js";
import { SessionStatisticsDailyGroupRepository, saveDailyGroups } from "./session_statistics_daily_group_repository.js";
import type { SessionStatisticsReadRequest } from "./session_statistics_types.js";

export type DailyBatch = SessionStatisticsDailyState & { sourceMaxEventId: string };
export interface SessionStatisticsDailyRepositoryPort {
  load(since: string, before: string, version: number, sessionIds?: readonly string[]): Promise<DailyBatch[]>;
  sourceMax(since: string, before: string, timezone: string): Promise<ReadonlyMap<string, string>>;
  /**
   * Cheap stand-in for `sourceMax` between two ticks. Facts are only inserted with the ingress
   * receipt of their event in the same transaction, so a receipt created after `receiptsSince`
   * whose event falls in the window is the only way the window's facts can have changed.
   * `receiptsSince === null` reads no receipts: it answers `changed` and returns the database clock.
   */
  factsChangedSince(since: string, before: string, receiptsSince: Date | null, timezone: string): Promise<{ changed: boolean; probedAt: Date }>;
  save(state: SessionStatisticsDailyState, sourceMaxEventId: string): Promise<void>;
  withLock(work: () => Promise<void>): Promise<boolean>;
  loadOverview?(since: string, before: string, version: number, input: SessionStatisticsReadRequest, sessionIds: readonly string[]): Promise<DailyBatch[]>;
  regroupNext?(since: string, before: string, version: number): Promise<boolean>;
}

export class SessionStatisticsDailyRepository implements SessionStatisticsDailyRepositoryPort {
  constructor(private readonly sql: FolderContentSql) {}

  loadOverview(since: string, before: string, version: number, input: SessionStatisticsReadRequest, sessionIds: readonly string[]) {
    return new SessionStatisticsDailyGroupRepository(this.sql).loadOverview(since, before, version, input, sessionIds);
  }

  regroupNext(since: string, before: string, version: number) {
    return new SessionStatisticsDailyGroupRepository(this.sql).regroupNext(since, before, version);
  }

  async load(since: string, before: string, version: number, sessionIds?: readonly string[]): Promise<DailyBatch[]> {
    const rows = await this.sql<readonly {
      day: string; computed_at: string | Date; source_max_event_id: string; sessions: unknown;
    }[]>`
      SELECT batch.day::text, batch.computed_at, batch.source_max_event_id::text,
        coalesce(jsonb_agg(cell.payload ORDER BY cell.session_id)
          FILTER (WHERE cell.session_id IS NOT NULL), '[]'::jsonb) AS sessions
      FROM session_statistics_daily_batches AS batch
      LEFT JOIN session_statistics_daily_sessions AS cell
        ON cell.day = batch.day AND cell.aggregation_version = batch.aggregation_version
        AND (${sessionIds === undefined} OR cell.session_id = ANY(${this.sql.array(sessionIds ?? [])}::text[]))
      WHERE batch.aggregation_version = ${version} AND batch.ready
        AND batch.day >= ${since}::date AND batch.day < ${before}::date
      GROUP BY batch.day, batch.computed_at, batch.source_max_event_id
      ORDER BY batch.day
    `;
    return rows.map(row => ({ day: row.day, version,
      asOf: new Date(row.computed_at).toISOString(), sourceMaxEventId: row.source_max_event_id,
      sessions: (typeof row.sessions === "string" ? JSON.parse(row.sessions) : row.sessions) as DailyBatch["sessions"],
    }));
  }

  async sourceMax(since: string, before: string, timezone: string): Promise<ReadonlyMap<string, string>> {
    const rows = await this.sql<readonly { day: string; max_event_id: string }[]>`
      SELECT (recorded_at AT TIME ZONE ${timezone})::date::text AS day,
        max(event_id)::text AS max_event_id
      FROM session_statistics_facts
      WHERE recorded_at >= (${since}::date::timestamp AT TIME ZONE ${timezone})
        AND recorded_at < (${before}::date::timestamp AT TIME ZONE ${timezone})
      GROUP BY 1
    `;
    return new Map(rows.map(row => [row.day, row.max_event_id]));
  }

  async factsChangedSince(since: string, before: string, receiptsSince: Date | null, timezone: string): Promise<{ changed: boolean; probedAt: Date }> {
    if (receiptsSince === null) {
      const [clock] = await this.sql<readonly { probed_at: Date }[]>`SELECT now() AS probed_at`;
      return { changed: true, probedAt: clock!.probed_at };
    }
    // The MATERIALIZED fence pins the join order: receipts from the last minutes first, then one
    // events lookup each. Without it a generic plan scans the window's events (a million rows) first.
    const [row] = await this.sql<readonly { probed_at: Date; changed: boolean }[]>`
      WITH recent AS MATERIALIZED (
        SELECT session_id, event_id
        FROM event_ingress_receipts
        WHERE created_at >= ${receiptsSince}::timestamptz
      )
      SELECT now() AS probed_at,
        EXISTS (
          SELECT 1
          FROM recent
          JOIN events AS event ON event.session_id = recent.session_id AND event.id = recent.event_id
          WHERE event.created_at >= (${since}::date::timestamp AT TIME ZONE ${timezone})
            AND event.created_at < (${before}::date::timestamp AT TIME ZONE ${timezone})
        ) AS changed
    `;
    return { changed: row!.changed, probedAt: row!.probed_at };
  }

  async save(state: SessionStatisticsDailyState, sourceMaxEventId: string): Promise<void> {
    await this.sql.begin(async sql => {
      await sql`INSERT INTO session_statistics_daily_batches
        (day, aggregation_version, computed_at, source_max_event_id, ready)
        VALUES (${state.day}::date, ${state.version}, ${state.asOf}::timestamptz, ${sourceMaxEventId}::bigint, false)
        ON CONFLICT (day, aggregation_version) DO UPDATE SET ready = false`;
      await sql`DELETE FROM session_statistics_daily_sessions
        WHERE day = ${state.day}::date AND aggregation_version = ${state.version}`;
      if (state.sessions.length > 0) {
        await sql`INSERT INTO session_statistics_daily_sessions (day, aggregation_version, session_id, payload, folder_id, card_folder_id)
          SELECT ${state.day}::date, ${state.version}, cell.session_id, cell.payload, cell.folder_id, cell.card_folder_id
          FROM jsonb_to_recordset(${sql.json(state.sessions.map(cell => ({ session_id: cell.sessionId, payload: cell,
            folder_id: cell.folderId ?? null, card_folder_id: cell.cardFolderId ?? null })))}::jsonb)
            AS cell(session_id text, payload jsonb, folder_id text, card_folder_id text)`;
      }
      await saveDailyGroups(sql, state.day, state.version, state.sessions);
      await sql`UPDATE session_statistics_daily_batches SET computed_at = ${state.asOf}::timestamptz,
        source_max_event_id = ${sourceMaxEventId}::bigint, ready = true
        WHERE day = ${state.day}::date AND aggregation_version = ${state.version}`;
    });
  }

  async withLock(work: () => Promise<void>): Promise<boolean> {
    let working: Promise<void> | undefined;
    try {
      return await this.sql.begin(async sql => {
        const [row] = await sql<readonly { acquired: boolean }[]>`
          SELECT set_config('idle_in_transaction_session_timeout', '0', true), pg_try_advisory_xact_lock(485, 1) AS acquired`;
        if (row?.acquired !== true) return false;
        working = work();
        await working;
        return true;
      });
    } catch (error) {
      if (working !== undefined) {
        try {
          await working;
        } catch (workError) {
          throw workError;
        }
      }
      throw error;
    }
  }
}
