import { usagePredicate } from "./usage_access.js";
import type { FactDraft } from "./session_statistics_normalizer.js";
import type {
  EventIngressQuerySql,
  EventIngressSqlFragment,
} from "../node/event_ingress_repository.js";
import { createSessionStatisticsScopeCtes } from "./session_statistics_canonical_scope_sql.js";
import { createSessionStatisticsUsageCtes } from "./session_statistics_canonical_usage_sql.js";
import {
  createSessionStatisticsDayMaterialScopeCtes,
  createSessionStatisticsMaterialCtes,
} from "./session_statistics_canonical_material_sql.js";
import { parseOffsetTimestamp } from "./session_statistics_period.js";
import {
  createSessionStatisticsDayMaterialSeed,
  type SessionStatisticsCanonicalReadOptions,
} from "./session_statistics_period_seed_sql.js";

export type { SessionStatisticsCanonicalReadOptions } from "./session_statistics_period_seed_sql.js";

export type CanonicalSessionStatisticsRow = {
  row_kind: "usage" | "input_material" | "tool_call" | "boundary";
  session_id: string;
  selection_event_id: number;
  input_id: string | null;
  missing_identity: string | null;
  accounting_key: string | null;
  owner_event_id: number | null;
  candidate_event_id: number | null;
  candidate_type: FactDraft["candidate_type"];
  representation: FactDraft["representation"];
  state: "owned" | "pending" | "missing" | "ambiguous_legacy" | "unresolved_legacy" | "identity_conflict";
  selection_quality: string[];
  owner_recorded_at: string | null;
  fact: FactDraft | null;
};

type CanonicalSqlRow = Omit<
  CanonicalSessionStatisticsRow,
  "selection_event_id" | "owner_event_id" | "candidate_event_id" | "owner_recorded_at"
> & {
  selection_event_id: number | string;
  owner_event_id: number | string | null;
  candidate_event_id: number | string | null;
  owner_recorded_at: string | Date | null;
};

function parseEventId(value: number | string, field: string): number {
  const eventId = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(eventId)) {
    throw new Error(`canonical session statistics ${field} is not a safe event id`);
  }
  return eventId;
}

function toCanonicalRow(row: CanonicalSqlRow): CanonicalSessionStatisticsRow {
  return {
    ...row,
    selection_event_id: parseEventId(row.selection_event_id, "selection_event_id"),
    owner_event_id: row.owner_event_id === null
      ? null
      : parseEventId(row.owner_event_id, "owner_event_id"),
    candidate_event_id: row.candidate_event_id === null
      ? null
      : parseEventId(row.candidate_event_id, "candidate_event_id"),
    owner_recorded_at: row.owner_recorded_at instanceof Date
      ? row.owner_recorded_at.toISOString()
      : row.owner_recorded_at,
  };
}

/**
 * Select canonical owners before callers apply provider/model/project filters.
 * sql must be transaction-bound: temporary relations share its connection and
 * are dropped on commit. Each call recreates them for repeated reads in one transaction.
 */
export async function createCanonicalSessionStatisticsFacts(
  sql: EventIngressQuerySql,
  authorizedSessionIds: readonly string[],
  range?: { recordedAtFrom: string; recordedAtBefore: string },
  options?: SessionStatisticsCanonicalReadOptions,
): Promise<readonly CanonicalSessionStatisticsRow[]> {
  if (authorizedSessionIds.length === 0) return [];
  if (range !== undefined) {
    const from = Date.parse(range.recordedAtFrom);
    const before = Date.parse(range.recordedAtBefore);
    if (!Number.isFinite(from) || !Number.isFinite(before) || from >= before) {
      throw new Error("session statistics seed range must be a valid increasing timestamp interval");
    }
  }
  if (options !== undefined) {
    parseOffsetTimestamp(options.asOf, "asOf");
    if (options.readPurpose.kind === "day") {
      const from = Date.parse(options.readPurpose.recordedAtFrom);
      const before = Date.parse(options.readPurpose.recordedAtBefore);
      if (!Number.isFinite(from) || !Number.isFinite(before) || from >= before) {
        throw new Error("session statistics day seed range must be a valid increasing timestamp interval");
      }
    }
  }
  const recordedAtFrom = range?.recordedAtFrom ?? null;
  const recordedAtBefore = range?.recordedAtBefore ?? null;
  // The adapter exposes the underlying tag; raw postgres.js tags work directly too.
  const fragment = sql.fragment ?? sql as unknown as EventIngressSqlFragment;
  await sql`DROP TABLE IF EXISTS pg_temp.authorized_sessions`;
  await sql`
    CREATE TEMP TABLE authorized_sessions ON COMMIT DROP AS
    SELECT DISTINCT value AS session_id
    FROM jsonb_array_elements_text(${sql.json([...new Set(authorizedSessionIds)])}::jsonb)
  `;
  await sql`ALTER TABLE pg_temp.authorized_sessions ADD PRIMARY KEY (session_id)`;
  await sql`ANALYZE pg_temp.authorized_sessions`;

  const dayMaterialSeed = createSessionStatisticsDayMaterialSeed(fragment, options);
  await sql`DROP TABLE IF EXISTS pg_temp.day_material_seed_facts`;
  await sql`CREATE TEMP TABLE day_material_seed_facts ON COMMIT DROP AS ${dayMaterialSeed}`;
  await sql`ANALYZE pg_temp.day_material_seed_facts`;

  const scope = createSessionStatisticsScopeCtes(
    fragment, recordedAtFrom, recordedAtBefore, options,
  );
  await sql`DROP TABLE IF EXISTS pg_temp.scoped_facts`;
  await sql`
    CREATE TEMP TABLE scoped_facts ON COMMIT DROP AS
    WITH ${scope.seedCtes}
    ${scope.scopedFacts}
  `;
  await sql`CREATE INDEX ON pg_temp.scoped_facts (session_id, event_id)`;
  await sql`CREATE INDEX ON pg_temp.scoped_facts (session_id, accounting_key)`;
  await sql`CREATE INDEX ON pg_temp.scoped_facts (session_id, input_id)`;
  await sql`ANALYZE pg_temp.scoped_facts`;

  const usageCtes = createSessionStatisticsUsageCtes(fragment);
  if (options?.readPurpose.kind === "day") {
    await sql`DROP TABLE IF EXISTS pg_temp.labeled_usage_selections`;
    await sql`
      CREATE TEMP TABLE labeled_usage_selections ON COMMIT DROP AS
      WITH ${usageCtes}
      SELECT * FROM labeled_usage_selections
    `;
    await sql`ANALYZE pg_temp.labeled_usage_selections`;

    const dayMaterialScopeCtes = createSessionStatisticsDayMaterialScopeCtes(
      fragment, options.asOf, options.readPurpose,
    );
    await sql`DROP TABLE IF EXISTS pg_temp.material_scope_facts`;
    await sql`
      CREATE TEMP TABLE material_scope_facts ON COMMIT DROP AS
      WITH ${dayMaterialScopeCtes}
      SELECT * FROM scoped_facts
      UNION
      SELECT * FROM day_material_related_facts
    `;
    await sql`CREATE INDEX ON pg_temp.material_scope_facts (session_id, event_id)`;
    await sql`CREATE INDEX ON pg_temp.material_scope_facts (session_id, accounting_key)`;
    await sql`CREATE INDEX ON pg_temp.material_scope_facts (session_id, input_id)`;
    await sql`ANALYZE pg_temp.material_scope_facts`;
  }
  const materialCtes = createSessionStatisticsMaterialCtes(fragment, options);
  const scopeFilter = options?.usageScope;
  // Supporting events can precede the day and have no account. Match the
  // terminal owner first, then associate its command (legacy input if unkeyed).
  const matchingOwners = scopeFilter?.query.account ? fragment`,
    matching_owners AS MATERIALIZED (
      SELECT DISTINCT s.session_id, s.accounting_key, s.input_id
      FROM labeled_usage_selections s JOIN scoped_facts f
        ON f.session_id=s.session_id AND f.event_id=s.owner_event_id
      WHERE s.state='owned' AND ${usagePredicate(fragment, scopeFilter.query, scopeFilter.viewer)}
    )` : fragment``;
  const visibleRow = scopeFilter ? fragment`EXISTS (
    SELECT 1 FROM session_statistics_facts f WHERE f.session_id=canonical_rows.session_id
      AND f.event_id=COALESCE(canonical_rows.owner_event_id, canonical_rows.selection_event_id)
      AND ${usagePredicate(fragment, scopeFilter.query, scopeFilter.viewer)}
  )` : fragment`true`;
  const rows = await sql<readonly CanonicalSqlRow[]>`
    WITH ${usageCtes},
      ${materialCtes} ${matchingOwners}
    SELECT * FROM (
      SELECT row_kind, session_id, selection_event_id, input_id, missing_identity, accounting_key,
        owner_event_id, candidate_event_id, candidate_type, representation,
        state, selection_quality, owner_recorded_at, fact
      FROM usage_rows
      UNION ALL
      SELECT row_kind, session_id, selection_event_id, input_id, missing_identity, accounting_key,
        owner_event_id, candidate_event_id, candidate_type, representation,
        state, selection_quality, owner_recorded_at, fact
      FROM material_rows
      UNION ALL
      SELECT row_kind, session_id, selection_event_id, input_id, missing_identity, accounting_key,
        owner_event_id, candidate_event_id, candidate_type, representation,
        state, selection_quality, owner_recorded_at, fact
      FROM supporting_fact_rows
      UNION ALL
      SELECT row_kind, session_id, selection_event_id, input_id, missing_identity, accounting_key,
        owner_event_id, candidate_event_id, candidate_type, representation,
        state, selection_quality, owner_recorded_at, fact
      FROM input_coverage_rows
      UNION ALL
      SELECT row_kind, session_id, selection_event_id, input_id, missing_identity, accounting_key,
        owner_event_id, candidate_event_id, candidate_type, representation,
        state, selection_quality, owner_recorded_at, fact
      FROM unmatched_incomplete_owner_rows
    ) AS canonical_rows
    WHERE ${scopeFilter?.query.account ? fragment`CASE WHEN row_kind IN ('input_material','tool_call','boundary')
      THEN CASE WHEN accounting_key IS NOT NULL
        THEN (session_id, accounting_key) IN (SELECT session_id, accounting_key FROM matching_owners)
        ELSE (session_id, input_id) IN (SELECT session_id, input_id FROM matching_owners) END
      ELSE ${visibleRow} END` : visibleRow}
    ORDER BY session_id, row_kind, accounting_key NULLS FIRST,
      coalesce(candidate_event_id, owner_event_id, 0),
      coalesce(fact ->> 'part_key', '')
  `;
  return rows.map(toCanonicalRow);
}
