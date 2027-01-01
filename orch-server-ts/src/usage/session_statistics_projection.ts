import { cardLaunchJoins, launchParentId } from "../session/agent_effective_permission.js";
import { effectiveSessionPerson } from "../session/effective_session_person.js";
import {
  normalizeSessionStatisticsEvent,
  type FactDraft,
} from "./session_statistics_normalizer.js";
import type { EventIngressQuerySql } from "../node/event_ingress_repository.js";
import type { EventIngressEnvelope } from "../node/event_ingress_types.js";
import type { ModelCatalogSource } from "../model/model_catalog_source.js";
import { isRecord } from "@soulstream/wire-schema/json-record";

type UsageAttribution = {
  payer_kind: "user" | "system";
  payer_id: string | null;
  account_id: string | null;
  account_kind: "team" | null;
};

export type ApplySessionStatisticsProjectionInput = {
  eventId: number;
  envelope: EventIngressEnvelope;
  modelCatalog: ModelCatalogSource;
};

/** Returns whether the event produced facts; callers announce only committed facts. */
export async function applySessionStatisticsProjection(
  sql: EventIngressQuerySql,
  input: ApplySessionStatisticsProjectionInput,
): Promise<boolean> {
  // One snapshot prices one event; a later file edit applies from the next event.
  const normalized = normalizeSessionStatisticsEvent({
    sessionId: input.envelope.session_id,
    eventId: input.eventId,
    eventType: input.envelope.event_type,
    createdAt: input.envelope.created_at,
    payload: input.envelope.payload,
  }, input.modelCatalog.snapshot());
  if (normalized.facts.length === 0) return false;
  const payerId = await launchPayer(sql, input.envelope.session_id);
  const payload = input.envelope.payload;
  const accountId = isRecord(payload) && typeof payload.usage_account_id === "string"
    ? payload.usage_account_id : null;
  return await insertSessionStatisticsFacts(sql, normalized.facts, {
    payer_kind: payerId === null ? "system" : "user",
    payer_id: payerId,
    account_id: accountId,
    account_kind: accountId === null ? null : "team",
  });
}

// A profile owner limits access, but only a person who launched the work pays.
async function launchPayer(sql: EventIngressQuerySql, sessionId: string): Promise<string | null> {
  const fragment = (sql.fragment ?? sql) as Parameters<typeof cardLaunchJoins>[0];
  const seen = new Set<string>();
  while (!seen.has(sessionId)) {
    seen.add(sessionId);
    const [row] = await sql<{team: boolean; payer: string | null; parent: string | null; starter: string | null}[]>`
      SELECT s.pas_kind='team' AS team, ${launchParentId(fragment)} AS parent,
        CASE WHEN c.id IS NOT NULL THEN c.actor_user_id::text
          ELSE COALESCE(q.actor_user_id::text, j.owner_user_id::text) END AS payer,
        CASE WHEN s.pas_kind IN ('main','extra') THEN s.agent_owner_user_id
          WHEN s.registered_starter_user_id IS NOT NULL THEN ${effectiveSessionPerson(fragment)}
        END AS starter
      FROM sessions s
      ${cardLaunchJoins(fragment)}
      LEFT JOIN LATERAL (
        SELECT job.owner_user_id FROM recurring_job_runs r
        JOIN recurring_jobs job ON job.job_id=r.job_id
        WHERE r.session_id=s.session_id ORDER BY r.created_at DESC, r.run_id DESC LIMIT 1
      ) j ON true
      WHERE s.session_id=${sessionId}`;
    if (!row || row.team) return null;
    if (row.payer) {
      const [person] = await sql<{ id: string }[]>`
        SELECT id FROM users WHERE id::text=${row.payer} OR email=${row.payer}
          OR id IN (SELECT user_id FROM user_email_aliases WHERE email=${row.payer})
        ORDER BY disabled, (id::text=${row.payer}) DESC LIMIT 1`;
      return person?.id ?? null;
    }
    if (!row.parent) return row.starter;
    sessionId = row.parent;
  }
  return null;
}

export async function insertSessionStatisticsFacts(
  sql: EventIngressQuerySql,
  facts: readonly FactDraft[],
  attribution?: UsageAttribution,
): Promise<boolean> {
  if (facts.length === 0) return false;
  const rows = facts.map((fact) => ({
    ...fact,
    ...attribution,
    event_id: String(fact.event_id),
  }));
  await sql`
    INSERT INTO session_statistics_facts (
      session_id, event_id, part_key, fact_kind, recorded_at,
      source_event_type, normalization_version, accounting_key, input_id,
      candidate_type, provider, backend, model, usage_snapshot, quality,
      representation, input_total, output_total, total_tokens, cache_read,
      cache_write, reasoning_output, known_cost_usd, priced_tokens,
      unpriced_tokens, pricing_complete, pricing_version, raw_numeric,
      category, source_key, estimate_source, raw_chars_utf16,
      approximate_tokens, boundary_type, payer_kind, payer_id, account_id, account_kind
    )
    SELECT
      fact.session_id, fact.event_id, fact.part_key, fact.fact_kind,
      fact.recorded_at, fact.source_event_type, fact.normalization_version,
      fact.accounting_key, fact.input_id, fact.candidate_type, fact.provider,
      fact.backend, fact.model, fact.usage_snapshot, fact.quality,
      fact.representation, fact.input_total, fact.output_total,
      fact.total_tokens, fact.cache_read, fact.cache_write,
      fact.reasoning_output, fact.known_cost_usd, fact.priced_tokens,
      fact.unpriced_tokens, fact.pricing_complete, fact.pricing_version,
      fact.raw_numeric, fact.category, fact.source_key, fact.estimate_source,
      fact.raw_chars_utf16, fact.approximate_tokens, fact.boundary_type,
      fact.payer_kind, fact.payer_id, fact.account_id, fact.account_kind
    FROM jsonb_to_recordset(${sql.json(rows)}::jsonb) AS fact(
      session_id TEXT,
      event_id BIGINT,
      part_key TEXT,
      fact_kind TEXT,
      recorded_at TIMESTAMPTZ,
      source_event_type TEXT,
      normalization_version INTEGER,
      accounting_key TEXT,
      input_id TEXT,
      candidate_type TEXT,
      provider TEXT,
      backend TEXT,
      model TEXT,
      usage_snapshot JSONB,
      quality JSONB,
      representation TEXT,
      input_total BIGINT,
      output_total BIGINT,
      total_tokens BIGINT,
      cache_read BIGINT,
      cache_write BIGINT,
      reasoning_output BIGINT,
      known_cost_usd NUMERIC,
      priced_tokens BIGINT,
      unpriced_tokens BIGINT,
      pricing_complete BOOLEAN,
      pricing_version TEXT,
      raw_numeric JSONB,
      category TEXT,
      source_key TEXT,
      estimate_source TEXT,
      raw_chars_utf16 BIGINT,
      approximate_tokens BIGINT,
      boundary_type TEXT,
      payer_kind TEXT,
      payer_id TEXT,
      account_id TEXT,
      account_kind TEXT
    )
    ON CONFLICT (session_id, event_id, part_key) DO NOTHING
  `;
  return true;
}

export async function assertSessionStatisticsFactsMatchSourceEvents(
  sql: EventIngressQuerySql,
  sourceEvents: readonly { session_id: string; event_id: number | string }[],
  expectedFacts: readonly FactDraft[],
): Promise<void> {
  if (sourceEvents.length === 0) return;
  const sourceKeys = sourceEvents.map((event) => ({
    session_id: event.session_id,
    event_id: String(event.event_id),
  }));
  const expectedRows = expectedFacts.map((fact) => ({
    ...fact,
    event_id: String(fact.event_id),
  }));
  const [counts] = await sql<readonly { missing_count: number; unexpected_count: number }[]>`
    WITH source_keys AS (
      SELECT session_id, event_id
      FROM jsonb_to_recordset(${sql.json(sourceKeys)}::jsonb) AS source(session_id TEXT, event_id BIGINT)
    ),
    expected_facts AS (
      SELECT to_jsonb(fact) AS row_data
      FROM jsonb_to_recordset(${sql.json(expectedRows)}::jsonb) AS fact(
        session_id TEXT,
        event_id BIGINT,
        part_key TEXT,
        fact_kind TEXT,
        recorded_at TIMESTAMPTZ,
        source_event_type TEXT,
        normalization_version INTEGER,
        accounting_key TEXT,
        input_id TEXT,
        candidate_type TEXT,
        provider TEXT,
        backend TEXT,
        model TEXT,
        usage_snapshot JSONB,
        quality JSONB,
        representation TEXT,
        input_total BIGINT,
        output_total BIGINT,
        total_tokens BIGINT,
        cache_read BIGINT,
        cache_write BIGINT,
        reasoning_output BIGINT,
        known_cost_usd NUMERIC,
        priced_tokens BIGINT,
        unpriced_tokens BIGINT,
        pricing_complete BOOLEAN,
        pricing_version TEXT,
        raw_numeric JSONB,
        category TEXT,
        source_key TEXT,
        estimate_source TEXT,
        raw_chars_utf16 BIGINT,
        approximate_tokens BIGINT,
        boundary_type TEXT
      )
    ),
    actual_facts AS (
      -- Attribution is stored separately from the normalized event projection.
      SELECT to_jsonb(fact) - ARRAY['payer_kind', 'payer_id', 'account_id', 'account_kind'] AS row_data
      FROM session_statistics_facts AS fact
      JOIN source_keys USING (session_id, event_id)
    ),
    missing_facts AS (
      SELECT row_data FROM expected_facts
      EXCEPT ALL
      SELECT row_data FROM actual_facts
    ),
    unexpected_facts AS (
      SELECT row_data FROM actual_facts
      EXCEPT ALL
      SELECT row_data FROM expected_facts
    )
    SELECT
      (SELECT count(*)::int FROM missing_facts) AS missing_count,
      (SELECT count(*)::int FROM unexpected_facts) AS unexpected_count
  `;
  if ((counts?.missing_count ?? 0) !== 0 || (counts?.unexpected_count ?? 0) !== 0) {
    throw new Error("session statistics projection facts do not match normalized source events");
  }
}
