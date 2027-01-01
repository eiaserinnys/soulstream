import { summaryViewer } from "../session/session_resource_access.js";
import { scopedUsage, usageOptions } from "./usage_access.js";
import type { ModelCatalogSource } from "../model/model_catalog_source.js";
import { SessionStatisticsDailyRepository } from "./session_statistics_daily_repository.js";
import { zonedDate } from "./system_timezone.js";
import type { UsageStatsOverview } from "@soulstream/wire-schema/session-statistics";
import type { FolderContentQuerySql, FolderContentSql } from "../board/folder_content_sql.js";
import { SESSION_STATISTICS_PROJECTION_SETTING_KEY } from "./session_statistics_backfill.js";
import {
  createCanonicalSessionStatisticsFacts,
  type CanonicalSessionStatisticsRow,
} from "./session_statistics_canonical_sql.js";
import {
  resolveSessionStatisticsDateSlice,
  resolveSessionStatisticsDay,
  resolveSessionStatisticsPeriod,
  parseOffsetTimestamp,
} from "./session_statistics_period.js";
import type {
  SessionStatisticsReadRequest,
  SessionStatisticsReadResult,
  SessionStatisticsRepositoryPort,
  SessionStatisticsSliceOptions,
  SessionStatisticsScopeSession,
} from "./session_statistics_types.js";
import { resolveVisibleProject } from "./session_statistics_visible_project.js";
import { readSubagentUsage, type SessionSubagentUsage } from "../control_plane/repositories/turn_usage_subagent_reader.js";
import type { SqlClient } from "../control_plane/control_plane_types.js";

type SessionSqlRow = {
  session_id: string;
  folder_id: string | null;
  card_id: string | null;
  card_folder_id: string | null;
};

type ProjectionSqlRow = {
  value: unknown;
  version: number | string;
};

type EarliestSqlRow = {
  earliest_created_at: string | Date | null;
};

type CostSqlRow = {
  session_id: string;
  event_id: number | string;
  part_key: string;
  known_cost_usd: string;
};

type ProjectionState = {
  state: "ready" | "backfilling" | "rebuilding";
  normalization_version: 1;
  covered_since: string | null;
};

type CostSource = {
  session_id: string;
  event_id: string;
  part_key: string;
};

export class SessionStatisticsRepository implements SessionStatisticsRepositoryPort {
  readonly daily: SessionStatisticsDailyRepository;
  constructor(private readonly sql: FolderContentSql, private readonly modelCatalog?: ModelCatalogSource) {
    this.daily = new SessionStatisticsDailyRepository(sql);
  }

  readMetadata(input: SessionStatisticsReadRequest): Promise<SessionStatisticsReadResult> {
    return this.readInternal(input, "metadata");
  }

  readSlice(input: SessionStatisticsReadRequest, day: string, options?: SessionStatisticsSliceOptions): Promise<SessionStatisticsReadResult> {
    return this.readInternal(input, "slice", day, options);
  }

  readOverviewSlice(input: SessionStatisticsReadRequest, day: string): Promise<SessionStatisticsReadResult> {
    return this.readInternal(input, "overview_slice", day);
  }

  async read(input: SessionStatisticsReadRequest): Promise<SessionStatisticsReadResult> {
    return this.readInternal(input, "full");
  }

  private async readInternal(input: SessionStatisticsReadRequest,
    mode: "full" | "metadata" | "slice" | "overview_slice", sliceDay?: string,
    options?: SessionStatisticsSliceOptions): Promise<SessionStatisticsReadResult> {
    parseOffsetTimestamp(input.asOf, "asOf");
    return await this.sql.begin(async (transaction) => {
      await transaction`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`;
      if (options?.statementTimeoutMs !== undefined) {
        await transaction`SELECT set_config('statement_timeout', ${`${options.statementTimeoutMs}ms`}, true)`;
      }
      await transaction`SET LOCAL jit = off`;
      await transaction`SET LOCAL client_min_messages = warning`;
      const sessions = await readAuthorizedSessions(transaction, input);
      const projectionState = await readProjectionState(transaction);
      const sessionIds = sessions.map((session) => session.sessionId);
      const authorizedEarliest = await readAuthorizedEarliest(
        transaction,
        input,
      );
      let period = resolveSessionStatisticsPeriod(
        input.query,
        input.asOf,
        authorizedEarliest,
        input.timezone,
      );
      if (mode === "slice" || mode === "overview_slice") {
        const bounds = resolveSessionStatisticsDateSlice(sliceDay!, input.asOf, input.timezone);
        const next = new Date(`${sliceDay}T00:00:00Z`);
        next.setUTCDate(next.getUTCDate() + 1);
        period = { ...period, ...bounds,
          range: { ...period.range, since: sliceDay!, until: next.toISOString().slice(0, 10),
            effective_until: next.toISOString().slice(0, 10), bucket: "day" },
          empty: Date.parse(bounds.recordedAtFrom) >= Date.parse(bounds.recordedAtBefore),
        };
      }
      const projectionStatus = buildProjectionStatus(
        projectionState,
        authorizedEarliest,
        input.timezone,
      );

      let rows: readonly CanonicalSessionStatisticsRow[] = [];
      let costDecimals: ReadonlyMap<string, string> = new Map();
      let subagentUsage: ReadonlyMap<string, SessionSubagentUsage> = new Map();
      let readPurpose: {
        kind: "overview";
      } | {
        kind: "day";
        recordedAtFrom: string;
        recordedAtBefore: string;
      };
      if (mode === "slice") {
        readPurpose = { kind: "day", recordedAtFrom: period.recordedAtFrom, recordedAtBefore: period.recordedAtBefore };
      } else if (mode === "overview_slice" || input.day === null || mode === "metadata") {
        readPurpose = { kind: "overview" };
      } else {
        const day = resolveSessionStatisticsDay(input.day, period.range, input.asOf);
        readPurpose = { kind: "day", ...day };
      }

      const isEmptyDay = readPurpose.kind === "day"
        && Date.parse(readPurpose.recordedAtFrom) >= Date.parse(readPurpose.recordedAtBefore);
      if (mode !== "metadata" && sessionIds.length > 0 && !period.empty && !isEmptyDay) {
        rows = await createCanonicalSessionStatisticsFacts(
          transaction,
          sessionIds,
          {
            recordedAtFrom: period.recordedAtFrom,
            recordedAtBefore: period.recordedAtBefore,
          },
          { asOf: input.asOf, readPurpose, ...(scopedUsage(input.query, input.viewer) && {
            usageScope: {query: input.query, viewer: input.viewer}
          }) },
        );
        costDecimals = await readSelectedCostDecimals(
          transaction,
          input.asOf,
          rows,
        );
        const usageSessionIds = [...new Set(rows.filter(row => row.row_kind === "usage"
          && row.state === "owned" && row.representation === "aggregate" && row.fact !== null)
          .map(row => row.session_id))];
        subagentUsage = await readSubagentUsage(transaction as unknown as SqlClient, usageSessionIds, {
          since: new Date(period.recordedAtFrom), until: new Date(period.recordedAtBefore),
        }, "list", this.modelCatalog);
      }

      return {
        hiddenSessions: input.viewer && input.access.restricted
          ? new Set(sessions.filter(session => session.projectId === null).map(session => session.sessionId))
          : undefined,
        attribution: input.viewer && input.day === null
          ? await usageOptions(transaction, input.viewer, period.recordedAtFrom, period.recordedAtBefore, summaryViewer(input.access)) : undefined,
        query: input.query,
        asOf: input.asOf,
        range: period.range,
        projectionStatus,
        collectionCoverage: "unknown",
        visibleFolders: input.visibleFolders,
        sessions,
        rows,
        costDecimals,
        subagentUsage,
      };
    });
  }
}

async function readAuthorizedSessions(
  sql: FolderContentQuerySql,
  input: SessionStatisticsReadRequest,
): Promise<SessionStatisticsScopeSession[]> {
  const viewer = summaryViewer(input.access);
  const visibleFolderIds = [...new Set(input.visibleFolders.map((folder) => folder.id))];
  if(input.access.allowedFolderIds.includes("")) visibleFolderIds.push("");
  const payer = input.viewer && !input.viewer.all ? input.viewer.id : input.query.payer;
  const matchesPayer = !payer ? true : sql`session_id IN (
    SELECT session_id FROM session_statistics_facts f WHERE ${payer === "system" ? sql`payer_kind='system'`
      : payer === "before multi-user" ? sql`payer_kind IS NULL` : sql`payer_kind='user' AND payer_id=${payer}`}
  )`;
  const rows = await sql<readonly SessionSqlRow[]>`
    WITH authorized_sessions AS (
      SELECT session_id, folder_id, card_id
      FROM sessions
      WHERE (NOT ${input.access.restricted && !input.viewer}
        OR COALESCE(folder_id,'') = ANY(${sql.array(visibleFolderIds)}::text[]))
      AND (${viewer ?? null}::text IS NULL OR NOT summary_run OR agent_owner_user_id::text = ${viewer ?? null})
      AND ${matchesPayer}
    )
    SELECT s.session_id, s.folder_id, s.card_id,
      card.folder_id AS card_folder_id
    FROM authorized_sessions AS s
    LEFT JOIN cards AS card ON card.id = s.card_id
    ORDER BY s.session_id
  `;
  const visibleFolderById = new Map(input.visibleFolders.map((folder) => [folder.id, folder]));
  return rows.map((row) => {
    const sessionFolderId = row.folder_id;
    const sourceFolderId = sessionFolderId ?? row.card_folder_id;
    const project = sourceFolderId === null ? null : resolveVisibleProject(sourceFolderId, visibleFolderById);
    return {
      sessionId: row.session_id,
      folderId: sessionFolderId,
      cardFolderId: row.card_folder_id,
      projectId: project?.id ?? null,
      projectLabel: project?.label ?? "미분류",
    };
  });
}

async function readProjectionState(sql: FolderContentQuerySql): Promise<ProjectionState> {
  const rows = await sql<readonly ProjectionSqlRow[]>`
    SELECT value, version
    FROM system_settings
    WHERE setting_key = ${SESSION_STATISTICS_PROJECTION_SETTING_KEY}
  `;
  const row = rows[0];
  if (row === undefined) throw new Error("session statistics projection checkpoint is missing");
  const version = Number(row.version);
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new Error("session statistics projection checkpoint version is invalid");
  }
  const value = typeof row.value === "string" ? parseJson(row.value) : row.value;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("session statistics projection checkpoint is invalid");
  }
  const state = value as Record<string, unknown>;
  if (state.normalization_version !== 1) {
    throw new Error("session statistics projection normalization version is unsupported");
  }
  if (state.state !== "ready" && state.state !== "backfilling" && state.state !== "rebuilding") {
    throw new Error("session statistics projection checkpoint state is invalid");
  }
  if (state.covered_since !== null && typeof state.covered_since !== "string") {
    throw new Error("session statistics projection covered_since is invalid");
  }
  if (state.covered_since === null || state.covered_since === undefined) {
    throw new Error("session statistics projection checkpoint is not initialized");
  }
  parseOffsetTimestamp(state.covered_since, "projection covered_since");
  return {
    state: state.state,
    normalization_version: 1,
    covered_since: state.covered_since,
  };
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    throw new Error("session statistics projection checkpoint is invalid");
  }
}

async function readAuthorizedEarliest(
  sql: FolderContentQuerySql,
  input: SessionStatisticsReadRequest,
): Promise<string | null> {
  const viewer = summaryViewer(input.access);
  const visibleFolderIds = [...new Set(input.visibleFolders.map((folder) => folder.id))];
  if(input.access.allowedFolderIds.includes("")) visibleFolderIds.push("");
  const rows = input.viewer && !input.viewer.all ? await sql<readonly EarliestSqlRow[]>`
    SELECT min(f.recorded_at) AS earliest_created_at FROM session_statistics_facts f
    JOIN sessions s ON s.session_id = f.session_id
    WHERE f.payer_kind='user' AND f.payer_id=${input.viewer.id} AND f.fact_kind='usage'
      AND (${viewer ?? null}::text IS NULL OR NOT s.summary_run OR s.agent_owner_user_id::text = ${viewer ?? null})
      AND f.recorded_at < ${input.asOf}::timestamptz
  ` : await sql<readonly EarliestSqlRow[]>`
    SELECT min(created_at) AS earliest_created_at
    FROM sessions
    WHERE (NOT ${input.access.restricted && !input.viewer}
      OR COALESCE(folder_id,'') = ANY(${sql.array(visibleFolderIds)}::text[]))
      AND (${viewer ?? null}::text IS NULL OR NOT summary_run OR agent_owner_user_id::text = ${viewer ?? null})
      AND created_at < ${input.asOf}::timestamptz
  `;
  const value = rows[0]?.earliest_created_at ?? null;
  if (value === null) return null;
  const timestamp = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(timestamp.getTime())) {
    throw new Error("session statistics authorized event timestamp is invalid");
  }
  return timestamp.toISOString();
}

function buildProjectionStatus(
  projection: ProjectionState,
  authorizedEarliest: string | null,
  timezone: string,
): UsageStatsOverview["projection_status"] {
  const covered = parseOffsetTimestamp(projection.covered_since as string, "projection covered_since");
  const earliest = authorizedEarliest === null
    ? null
    : parseOffsetTimestamp(authorizedEarliest, "authorizedEarliest");
  const effective = earliest !== null && earliest.getTime() > covered.getTime() ? earliest : covered;
  return {
    state: projection.state === "rebuilding" ? "backfilling" : projection.state,
    covered_since: zonedDate(effective, timezone),
  };
}

async function readSelectedCostDecimals(
  sql: FolderContentQuerySql,
  asOf: string,
  rows: readonly CanonicalSessionStatisticsRow[],
): Promise<ReadonlyMap<string, string>> {
  const selected = new Map<string, CostSource>();
  for (const row of rows) {
    const fact = row.fact;
    if (row.row_kind !== "usage" || row.state !== "owned" || fact === null
      || fact.known_cost_usd === null) continue;
    selected.set(costSourceKey(row.session_id, fact.event_id, fact.part_key), {
      session_id: row.session_id,
      event_id: String(fact.event_id),
      part_key: fact.part_key,
    });
  }
  const sources = [...selected.values()];
  if (sources.length === 0) return new Map();
  // The canonical read creates authorized_sessions on this same transaction before this call.
  const decimalRows = await sql<readonly CostSqlRow[]>`
    WITH selected_sources AS (
      SELECT source.session_id, source.event_id, source.part_key
      FROM jsonb_to_recordset(${sql.json(sources)}::jsonb)
        AS source(session_id TEXT, event_id BIGINT, part_key TEXT)
    )
    SELECT fact.session_id, fact.event_id, fact.part_key, fact.known_cost_usd::text AS known_cost_usd
    FROM session_statistics_facts AS fact
    JOIN authorized_sessions AS allowed USING (session_id)
    JOIN selected_sources AS selected USING (session_id, event_id, part_key)
    WHERE fact.fact_kind = 'usage'
      AND fact.recorded_at < ${asOf}::timestamptz
      AND fact.known_cost_usd IS NOT NULL
  `;
  const costDecimals = new Map<string, string>();
  for (const row of decimalRows) {
    costDecimals.set(costSourceKey(row.session_id, row.event_id, row.part_key), row.known_cost_usd);
  }
  if (costDecimals.size !== selected.size) {
    throw new Error("session statistics selected cost source is missing");
  }
  return costDecimals;
}

function costSourceKey(sessionId: string, eventId: number | string, partKey: string): string {
  return JSON.stringify([sessionId, String(eventId), partKey]);
}
