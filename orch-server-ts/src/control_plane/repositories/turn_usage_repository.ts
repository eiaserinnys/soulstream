import { usagePredicate, usageViewer, type UsageViewer } from "../../usage/usage_access.js";
import type { UsageFilters } from "@soulstream/wire-schema/session-statistics";
import type { LivePostgresSql } from "../../runtime/live_db_sql.js";
import type { ModelCatalogSource } from "../../model/model_catalog_source.js";
import type { SqlClient } from "../control_plane_types.js";
import { readSubagentUsage, subagentRollupFields } from "./turn_usage_subagent_reader.js";
import { asNumber, normalizedInputTokens, numberField } from "./turn_usage_sql_fields.js";
import {
  aggregateSubagentRollups,
  type TurnSubagentModelUsage,
} from "./turn_usage_subagents.js";

interface TurnUsageAccess extends UsageFilters {
  viewerEmail?: string;
  requireUsageViewer?: boolean;
  summaryViewerId?: string;
}

async function resolveTurnUsageViewer(sql: SqlClient, query: TurnUsageAccess) {
  const viewer = query.viewerEmail ? await usageViewer(sql as unknown as LivePostgresSql, query.viewerEmail) : undefined;
  // With multi-user off, an absent viewer would otherwise mean installation-wide access.
  if (query.requireUsageViewer && !viewer) throw new Error("Usage access denied");
  return viewer;
}

export interface TurnUsageQuery extends TurnUsageAccess {
  sessionId?: string;
  since?: Date;
  until: Date;
  cursor: number;
  limit: number;
}

export interface TurnUsageSummaryQuery extends TurnUsageAccess {
  since: Date;
  until: Date;
}

export interface TurnUsageRow {
  attribution?: {payer: string; account: string | null; account_kind: string | null};
  session_id: string;
  event_id: number;
  at: Date;
  kind: "complete" | "failed" | "no_usage";
  model?: string;
  input_tokens?: number;
  cached_input_tokens?: number;
  cache_write_tokens?: number;
  output_tokens?: number;
  cost_usd?: number;
  first_call_input_tokens?: number;
  first_call_cached_tokens?: number;
  injection_chars?: number;
  ended?: string;
  tool_calls?: number;
  name?: string;
  agent_id?: string;
  node_id?: string;
  model_preset?: string;
  session_created_at?: Date;
  subagent_input_tokens?: number;
  subagent_cached_input_tokens?: number;
  subagent_cache_write_tokens?: number;
  subagent_output_tokens?: number;
  subagent_cost_usd?: number;
  subagent_models?: TurnSubagentModelUsage[];
}

export interface TurnUsageSessionRow {
  session_id: string;
  turns: number;
  turns_without_usage: number;
  input_tokens?: number;
  cached_input_tokens?: number;
  cache_write_tokens?: number;
  output_tokens?: number;
  cost_usd?: number;
  model?: string | null;
  first_call_input_tokens?: number;
  display_name?: string | null;
  agent_id?: string | null;
  session_type?: string | null;
  client_id?: string | null;
  node_id?: string | null;
  created_at?: Date | string;
  injection_chars?: number;
  subagent_input_tokens?: number;
  subagent_cached_input_tokens?: number;
  subagent_cache_write_tokens?: number;
  subagent_output_tokens?: number;
  subagent_cost_usd?: number;
  subagent_models?: TurnSubagentModelUsage[];
}

type TurnUsageScope = UsageFilters & {
  summaryViewerId?: string;
  sessionId?: string;
  since?: Date;
  until?: Date;
};

type TurnUsageListSqlRow = Omit<TurnUsageRow,
  | "event_id"
  | "at"
  | "input_tokens"
  | "cached_input_tokens"
  | "cache_write_tokens"
  | "output_tokens"
  | "cost_usd"
  | "first_call_input_tokens"
  | "first_call_cached_tokens"
  | "injection_chars"
  | "tool_calls"
  | "session_created_at"
  | "subagent_input_tokens"
  | "subagent_cached_input_tokens"
  | "subagent_cache_write_tokens"
  | "subagent_output_tokens"
  | "subagent_cost_usd"
  | "subagent_models"
> & {
  event_id: string | number;
  at: Date;
  input_tokens: string | number | null;
  cached_input_tokens: string | number | null;
  cache_write_tokens: string | number | null;
  output_tokens: string | number | null;
  cost_usd: string | number | null;
  first_call_input_tokens: string | number | null;
  first_call_cached_tokens: string | number | null;
  injection_chars: string | number | null;
  tool_calls: string | number | null;
  session_created_at: Date | null;
  total_count: string | number;
};

type TurnUsageSummarySqlRow = Omit<TurnUsageSessionRow,
  | "turns"
  | "turns_without_usage"
  | "input_tokens"
  | "cached_input_tokens"
  | "cache_write_tokens"
  | "output_tokens"
  | "cost_usd"
  | "first_call_input_tokens"
  | "injection_chars"
  | "subagent_input_tokens"
  | "subagent_cached_input_tokens"
  | "subagent_cache_write_tokens"
  | "subagent_output_tokens"
  | "subagent_cost_usd"
  | "subagent_models"
> & {
  event_ids: string[];
  turns: string | number;
  turns_without_usage: string | number;
  input_tokens: string | number | null;
  cached_input_tokens: string | number | null;
  cache_write_tokens: string | number | null;
  output_tokens: string | number | null;
  cost_usd: string | number | null;
  first_call_input_tokens: string | number | null;
  injection_chars: string | number | null;
};

export async function listTurnUsage(
  sql: SqlClient,
  query: TurnUsageQuery,
  catalog?: ModelCatalogSource,
): Promise<{ rows: TurnUsageRow[]; total: number }> {
  const viewer = await resolveTurnUsageViewer(sql, query);
  const ctes = createTurnUsageCtes(sql, query, viewer);
  const rawRows = await sql<TurnUsageListSqlRow[]>`
    ${ctes}, page AS MATERIALIZED (
      SELECT t.*, count(*) OVER ()::bigint AS total_count
      FROM turn_rows t
      ORDER BY t.at, t.session_id, t.event_id
      LIMIT ${query.limit} OFFSET ${query.cursor}
    ), page_bounds AS MATERIALIZED (
      SELECT p.*,
        CASE WHEN p.kind = 'no_usage' THEN coalesce(p.next_user_id, (
          SELECT next_user.id
          FROM events next_user
          WHERE next_user.session_id = p.session_id
            AND next_user.event_type = 'user_message'
            AND next_user.id > p.event_id
          ORDER BY next_user.id ASC
          LIMIT 1
        )) END AS turn_next_user_id
      FROM page p
    )
    SELECT
      t.session_id,
      t.event_id,
      t.at, t.attribution,
      t.kind,
      t.model,
      t.input_tokens,
      t.cached_input_tokens,
      t.cache_write_tokens,
      t.output_tokens,
      t.cost_usd,
      t.first_call_input_tokens,
      t.first_call_cached_tokens,
      s.display_name AS name,
      s.agent_id,
      s.node_id,
      s.model_preset,
      s.created_at AS session_created_at,
      (
        SELECT CASE WHEN jsonb_typeof(manifest.payload->'total_chars') = 'number'
          THEN (manifest.payload->>'total_chars')::numeric END
        FROM events manifest
        WHERE manifest.session_id = t.session_id
          AND manifest.event_type = 'context_manifest'
          AND manifest.id < t.event_id
        ORDER BY manifest.id DESC
        LIMIT 1
      ) AS injection_chars,
      CASE WHEN t.kind = 'no_usage' THEN (
        SELECT CASE WHEN jsonb_typeof(ended.payload->'termination_reason') = 'string'
          THEN ended.payload->>'termination_reason' END
        FROM events ended
        WHERE ended.session_id = t.session_id
          AND ended.event_type = 'session_ended'
          AND ended.id > t.event_id
          AND (t.turn_next_user_id IS NULL OR ended.id < t.turn_next_user_id)
        ORDER BY ended.id DESC
        LIMIT 1
      ) END AS ended,
      CASE WHEN t.kind = 'no_usage' AND NOT EXISTS (
        SELECT 1 FROM session_event_archives archived
        WHERE archived.session_id = t.session_id
          AND archived.state = 'committed'
          AND archived.last_event_id > t.event_id
          AND (t.turn_next_user_id IS NULL OR archived.first_event_id < t.turn_next_user_id)
      ) THEN (
        SELECT count(*)::integer
        FROM events tool
        WHERE tool.session_id = t.session_id
          AND tool.event_type = 'tool_start'
          AND tool.id > t.event_id
          AND (t.turn_next_user_id IS NULL OR tool.id < t.turn_next_user_id)
      ) END AS tool_calls,
      t.total_count
    FROM page_bounds t
    LEFT JOIN sessions s ON s.session_id = t.session_id
    ORDER BY t.at, t.session_id, t.event_id
  `;

  let total = asNumber(rawRows[0]?.total_count) ?? 0;
  if (rawRows.length === 0 && query.cursor > 0) {
    const counts = await sql<Array<{ total: string | number }>>`
      ${ctes}
      SELECT count(*)::bigint AS total FROM turn_rows
    `;
    total = asNumber(counts[0]?.total) ?? 0;
  }

  const rows: TurnUsageRow[] = rawRows.map((row) => ({
    session_id: row.session_id,
    event_id: Number(row.event_id),
    at: row.at,
    kind: row.kind,
    ...(row.attribution && {attribution: row.attribution}),
    ...optionalString("model", row.model),
    ...optionalNumber("input_tokens", row.input_tokens),
    ...optionalNumber("cached_input_tokens", row.cached_input_tokens),
    ...optionalNumber("cache_write_tokens", row.cache_write_tokens),
    ...optionalNumber("output_tokens", row.output_tokens),
    ...optionalNumber("cost_usd", row.cost_usd),
    ...optionalNumber("first_call_input_tokens", row.first_call_input_tokens),
    ...optionalNumber("first_call_cached_tokens", row.first_call_cached_tokens),
    ...optionalNumber("injection_chars", row.injection_chars),
    ...optionalString("ended", row.ended),
    ...optionalNumber("tool_calls", row.tool_calls),
    ...optionalString("name", row.name),
    ...optionalString("agent_id", row.agent_id),
    ...optionalString("node_id", row.node_id),
    ...optionalString("model_preset", row.model_preset),
    ...(row.session_created_at ? { session_created_at: row.session_created_at } : {}),
  }));
  const subagentUsage = await readSubagentUsage(sql, rows.map((row) => row.session_id), {
    since: query.since,
    until: query.until,
  }, "list", catalog);
  return {
    total,
    rows: rows.map((row) => {
      const rollup = subagentUsage.get(row.session_id)?.rollups.get(row.event_id);
      return rollup ? { ...row, ...subagentRollupFields(rollup) } : row;
    }),
  };
}

// 도구 계약 timeoutMs 60초 안에서 캐시가 찬 첫 호출을 받기 위한 값이다.
const SUMMARY_STATEMENT_TIMEOUT = "55000ms";

type TurnUsageTransactionClient = {
  begin?: (callback: (transaction: SqlClient) => Promise<TurnUsageSessionRow[]>) => Promise<TurnUsageSessionRow[]>;
};

export async function summarizeTurnUsage(
  sql: SqlClient,
  query: TurnUsageSummaryQuery,
  catalog?: ModelCatalogSource,
): Promise<TurnUsageSessionRow[]> {
  // postgres.js의 TransactionSql은 연결 관리 메서드가 없어 SqlClient와 타입이
  // 겹치지 않지만, 질의 클라이언트로는 그대로 쓸 수 있다.
  const begin = (sql as unknown as TurnUsageTransactionClient).begin;
  if (begin === undefined) return await runTurnUsageSummary(sql, query, catalog);
  return await begin.call(sql, async (transaction) => {
    await transaction`SELECT set_config('statement_timeout', ${SUMMARY_STATEMENT_TIMEOUT}, true)`;
    return await runTurnUsageSummary(transaction, query, catalog);
  });
}

async function runTurnUsageSummary(
  sql: SqlClient,
  query: TurnUsageSummaryQuery,
  catalog?: ModelCatalogSource,
): Promise<TurnUsageSessionRow[]> {
  const viewer = await resolveTurnUsageViewer(sql, query);
  const ctes = createTurnUsageCtes(sql, query, viewer);
  const rows = await sql<TurnUsageSummarySqlRow[]>`
    ${ctes}, manifest_pick AS MATERIALIZED (
      SELECT DISTINCT ON (session_id) session_id, id
      FROM events
      WHERE event_type = 'context_manifest' AND created_at < ${query.until}
      ORDER BY session_id, id DESC
    )
    SELECT
      grouped.session_id,
      grouped.event_ids,
      grouped.turns,
      grouped.turns_without_usage,
      grouped.input_tokens,
      grouped.cached_input_tokens,
      grouped.cache_write_tokens,
      grouped.output_tokens,
      grouped.cost_usd,
      model.model,
      first_usage.first_call_input_tokens,
      s.display_name,
      NULLIF(s.agent_id, '') AS agent_id,
      s.session_type,
      s.client_id,
      s.node_id,
      s.created_at,
      CASE WHEN jsonb_typeof(manifest.payload->'total_chars') = 'number'
        THEN (manifest.payload->>'total_chars')::numeric END AS injection_chars
    FROM (
      SELECT
        session_id,
        array_agg(event_id::text) AS event_ids,
        count(*) FILTER (WHERE kind <> 'no_usage')::integer AS turns,
        count(*) FILTER (WHERE kind = 'no_usage')::integer AS turns_without_usage,
        sum(input_tokens) AS input_tokens,
        sum(cached_input_tokens) AS cached_input_tokens,
        sum(cache_write_tokens) AS cache_write_tokens,
        sum(output_tokens) AS output_tokens,
        sum(cost_usd) AS cost_usd
      FROM turn_rows
      GROUP BY session_id
    ) grouped
    LEFT JOIN (
      SELECT DISTINCT ON (session_id) session_id, model
      FROM turn_rows
      WHERE model IS NOT NULL
      ORDER BY session_id, at, event_id
    ) model USING (session_id)
    LEFT JOIN (
      SELECT DISTINCT ON (session_id) session_id, first_call_input_tokens
      FROM turn_rows WHERE kind <> 'no_usage'
      ORDER BY session_id, at, event_id
    ) first_usage USING (session_id)
    LEFT JOIN sessions s ON s.session_id = grouped.session_id
    LEFT JOIN manifest_pick mp ON mp.session_id = grouped.session_id
    LEFT JOIN events manifest ON manifest.session_id = mp.session_id AND manifest.id = mp.id
    ORDER BY grouped.session_id
  `;

  const mapped: TurnUsageSessionRow[] = rows.map((row) => ({
    session_id: row.session_id,
    turns: asNumber(row.turns) ?? 0,
    turns_without_usage: asNumber(row.turns_without_usage) ?? 0,
    ...optionalNumber("input_tokens", row.input_tokens),
    ...optionalNumber("cached_input_tokens", row.cached_input_tokens),
    ...optionalNumber("cache_write_tokens", row.cache_write_tokens),
    ...optionalNumber("output_tokens", row.output_tokens),
    ...optionalNumber("cost_usd", row.cost_usd),
    ...optionalString("model", row.model),
    ...optionalNumber("first_call_input_tokens", row.first_call_input_tokens),
    ...optionalString("display_name", row.display_name),
    ...optionalString("agent_id", row.agent_id),
    ...optionalString("session_type", row.session_type),
    ...optionalString("client_id", row.client_id),
    ...optionalString("node_id", row.node_id),
    ...(row.created_at ? { created_at: row.created_at } : {}),
    ...optionalNumber("injection_chars", row.injection_chars),
  }));
  const subagentUsage = await readSubagentUsage(sql, mapped.map((row) => row.session_id), {
    since: query.since,
    until: query.until,
  }, "summary", catalog);
  return mapped.map((row,index) => {
    const selected = new Set(rows[index]!.event_ids.map(Number));
    const sessionUsage = subagentUsage.get(row.session_id);
    if (!sessionUsage) return row;
    const rollup = aggregateSubagentRollups(
      [...sessionUsage.rollups]
        .filter(([eventId]) => selected.has(eventId) && !sessionUsage.anchorEventIds.has(eventId))
        .map(([, value]) => value),
    );
    return rollup ? { ...row, ...subagentRollupFields(rollup) } : row;
  });
}

function createTurnUsageCtes(sql: SqlClient, scope: TurnUsageScope, viewer?: UsageViewer) {
  const conditions = sql`
    ${scope.since ? sql`AND created_at >= ${scope.since}` : sql``}
    ${scope.until ? sql`AND created_at < ${scope.until}` : sql``}
    ${scope.sessionId ? sql`AND session_id = ${scope.sessionId}` : sql``}
  `;
  return sql`
    WITH picked AS MATERIALIZED (
      SELECT session_id, id, created_at, event_type
      FROM events
      WHERE event_type IN ('complete', 'error', 'user_message', 'session_ended')
        ${conditions}
      UNION ALL
      -- usage는 success=false result에서만 읽는다. 이 조건은 부분 인덱스
      -- idx_events_failed_result의 WHERE와 같다.
      SELECT session_id, id, created_at, event_type
      FROM events
      WHERE event_type = 'result' AND (payload->>'success') = 'false'
        ${conditions}
    ), usage_raw AS MATERIALIZED (
      SELECT
        p.session_id,
        p.id,
        p.created_at,
        CASE WHEN p.event_type = 'complete' THEN 'complete' ELSE 'failed' END AS kind,
        e.payload->'usage' AS usage,
        e.payload->'model' AS model_value,
        e.payload->'turn_cost_usd' AS cost_value,
        e.payload->'first_call' AS first_call
      FROM picked p
      JOIN events e ON e.session_id = p.session_id AND e.id = p.id
      WHERE p.event_type IN ('complete', 'result', 'error')
        AND jsonb_typeof(e.payload->'usage') = 'object'
        AND (p.event_type <> 'result' OR e.payload->>'success' = 'false')
    ), usage_rec AS MATERIALIZED (
      SELECT
        session_id,
        id,
        created_at,
        kind,
        CASE WHEN jsonb_typeof(model_value) = 'string' THEN model_value #>> '{}' END AS model,
        ${normalizedInputTokens(sql)} AS input_tokens,
        CASE WHEN usage ? 'cached_input_tokens'
          THEN ${numberField(sql, "usage", "cached_input_tokens")}
          ELSE ${numberField(sql, "usage", "cache_read_input_tokens")}
        END AS cached_input_tokens,
        CASE WHEN NOT (usage ? 'cached_input_tokens')
          THEN ${numberField(sql, "usage", "cache_creation_input_tokens")}
        END AS cache_write_tokens,
        ${numberField(sql, "usage", "output_tokens")} AS output_tokens,
        CASE WHEN jsonb_typeof(cost_value) = 'number' THEN (cost_value #>> '{}')::numeric END AS cost_usd,
        ${numberField(sql, "first_call", "input_tokens")} AS first_call_input_tokens,
        ${numberField(sql, "first_call", "cached_input_tokens")} AS first_call_cached_tokens
      FROM usage_raw
    ), marks AS (
      SELECT session_id, id, created_at,
        lead(id) OVER (PARTITION BY session_id ORDER BY id) AS next_user_id
      FROM picked WHERE event_type = 'user_message'
    ), ended AS (
      SELECT session_id, max(id) AS max_end_id
      FROM picked WHERE event_type = 'session_ended'
      GROUP BY session_id
    ), stream AS (
      SELECT session_id, id, created_at, next_user_id, true AS is_user FROM marks
      UNION ALL
      SELECT session_id, id, created_at, NULL::bigint AS next_user_id, false AS is_user FROM usage_rec
    ), stream_next AS (
      SELECT *, lead(is_user) OVER (PARTITION BY session_id ORDER BY id) AS next_is_user
      FROM stream
    ), no_usage AS (
      SELECT s.session_id, s.id, s.created_at, s.next_user_id
      FROM stream_next s
      LEFT JOIN ended en ON en.session_id = s.session_id
      WHERE s.is_user
        AND (s.next_is_user IS NULL OR s.next_is_user)
        AND (s.next_user_id IS NOT NULL OR en.max_end_id > s.id)
    ), all_turns AS (
      SELECT
        session_id,
        id AS event_id,
        created_at AS at,
        kind,
        model,
        input_tokens,
        cached_input_tokens,
        cache_write_tokens,
        output_tokens,
        cost_usd,
        first_call_input_tokens,
        first_call_cached_tokens,
        NULL::bigint AS next_user_id
      FROM usage_rec
      UNION ALL
      SELECT
        session_id,
        id AS event_id,
        created_at AS at,
        'no_usage' AS kind,
        NULL::text AS model,
        NULL::numeric AS input_tokens,
        NULL::numeric AS cached_input_tokens,
        NULL::numeric AS cache_write_tokens,
        NULL::numeric AS output_tokens,
        NULL::numeric AS cost_usd,
        NULL::numeric AS first_call_input_tokens,
        NULL::numeric AS first_call_cached_tokens,
        next_user_id
      FROM no_usage
    ), turn_rows AS (
      SELECT t.*, jsonb_build_object(
        'payer',COALESCE(f.payer_id,f.payer_kind,'before multi-user'),
        'account_kind', f.account_kind,
        'account', CASE WHEN f.account_kind='personal' AND f.payer_id IS DISTINCT FROM ${viewer?.id ?? null}::text
          THEN 'personal account' ELSE f.account_id END
      ) AS attribution
      FROM all_turns t LEFT JOIN LATERAL (
        SELECT payer_kind, payer_id, account_kind, account_id FROM session_statistics_facts
        WHERE session_id=t.session_id AND event_id=t.event_id ORDER BY part_key LIMIT 1
      ) f ON true
      WHERE ${usagePredicate(sql, scope, viewer) as ReturnType<typeof sql>}
        ${scope.summaryViewerId === undefined ? sql`` : sql`AND NOT EXISTS (
          SELECT 1 FROM sessions s WHERE s.session_id = t.session_id AND s.summary_run
            AND s.agent_owner_user_id::text IS DISTINCT FROM ${scope.summaryViewerId}
        )`}
    )
  `;
}

function optionalNumber<K extends string>(key: K, value: string | number | null | undefined): Partial<Record<K, number>> {
  const number = asNumber(value);
  return number === undefined ? {} : { [key]: number } as Record<K, number>;
}

function optionalString<K extends string>(key: K, value: string | null | undefined): Partial<Record<K, string>> {
  return value === null || value === undefined ? {} : { [key]: value } as Record<K, string>;
}
