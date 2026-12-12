import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import type { ModelCatalogConfig } from "@soulstream/model-catalog";
import { computeSessionSubagentRollups } from "../src/control_plane/repositories/turn_usage_subagents.js";
import { sessionStatisticsSourceKey } from "../src/usage/session_statistics_aggregate.js";
import { buildDailyOverview } from "../src/usage/session_statistics_daily_merge.js";
import { createSessionStatisticsDailyState } from "../src/usage/session_statistics_daily_state.js";
import { normalizeSessionStatisticsEvent } from "../src/usage/session_statistics_normalizer.js";
import { registerSessionStatisticsRoutes } from "../src/usage/session_statistics_routes.js";
import { buildOverview } from "../src/usage/session_statistics_service.js";
import type { SessionStatisticsReadResult } from "../src/usage/session_statistics_types.js";
import { fact, read, timestamp, usageRow } from "./fixtures/session_statistics_aggregation.fixtures.js";
import { providerIdCatalog } from "./fixtures/provider_id_catalog.fixtures.js";

const catalog = providerIdCatalog() as unknown as ModelCatalogConfig;
const date = "2026-10-19";

function ingest(eventId: number, provider: string, model: string, usage: Record<string, unknown>) {
  return normalizeSessionStatisticsEvent({
    sessionId: "session-1", eventId, eventType: "complete", createdAt: timestamp,
    payload: {
      type: "complete", output_command_id: `command-${eventId}`, model, usage,
      usage_snapshot: { schema_version: 1, backend: "claude", provider, preset_id: null,
        requested_model: model, provider_attribution: "configured_alias" },
    },
  }, catalog);
}

function sourceOf(facts: ReturnType<typeof ingest>["facts"]): SessionStatisticsReadResult {
  const rows = facts.map(item => usageRow({
    selection_event_id: item.event_id, owner_event_id: item.event_id, accounting_key: item.accounting_key,
    input_id: `input-${item.event_id}`, fact: { ...item, input_id: `input-${item.event_id}` },
  }));
  return read(rows, {}, new Map(facts.map(item => [
    sessionStatisticsSourceKey("session-1", Number(item.event_id), item.part_key), String(item.known_cost_usd),
  ])));
}

function filtered(source: SessionStatisticsReadResult, provider: string): SessionStatisticsReadResult {
  return { ...source, query: { ...source.query, provider } };
}

describe("session statistics for an added provider", () => {
  it("collects, filters, labels and pre-aggregates the provider id", () => {
    const usage = { input_tokens: 1_000_000, cache_read_input_tokens: 500_000,
      cache_creation_input_tokens: 0, output_tokens: 200_000 };
    const added = ingest(20, "provider-a", "model-a", usage);
    const other = ingest(21, "provider-b", "model-b", { ...usage, cache_read_input_tokens: 0, output_tokens: 0 });
    expect(added.issues).toEqual([]);
    expect(added.facts[0]).toMatchObject({ provider: "provider-a", known_cost_usd: 3.5, pricing_complete: true });
    const source = sourceOf([...added.facts, ...other.facts]);
    const day = createSessionStatisticsDailyState(source, date, catalog);

    expect(buildOverview(source, catalog).totals.metrics.reference_cost_usd).toBe(5.5);
    const direct = buildOverview(filtered(source, "provider-a"), catalog);
    expect(direct.totals.metrics.reference_cost_usd).toBe(3.5);
    expect(direct.options.providers).toContainEqual({ provider: "provider-a", label: "Provider A" });
    expect(direct.options.providers).toContainEqual({ provider: "provider-b", label: "provider-b" });
    expect(direct.options.providers.map(item => item.provider))
      .toEqual(["claude", "codex", "antigravity", "provider-a", "provider-b", "unknown"]);
    expect(direct.by_model).toMatchObject([{ provider: "provider-a", model: "model-a" }]);
    const daily = buildDailyOverview(filtered(source, "provider-a"), [day], catalog);
    expect(daily.totals.metrics.reference_cost_usd).toBe(3.5);
    expect(daily.options.providers).toEqual(direct.options.providers);
  });

  it("serves any well-formed provider id as a route filter", async () => {
    const source = sourceOf(ingest(20, "provider-a", "model-a", { input_tokens: 1_000_000,
      cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 0 }).facts);
    const app = Fastify();
    registerSessionStatisticsRoutes(app, {
      service: { getOverview: async input => buildOverview({ ...source, query: input.query }, catalog),
        getDay: async () => { throw new Error("not requested"); } },
      accessProvider: { resolveAccess: async () => ({ restricted: false, allowedFolderIds: [] }) },
      folderProvider: { listFolders: async () => [] },
      now: () => new Date(timestamp),
      modelCatalog: { snapshot: () => catalog },
    });
    const response = await app.inject({ method: "GET", url: "/api/session-statistics?provider=provider-a" });
    expect(response.statusCode).toBe(200);
    expect(response.json().totals.metrics.reference_cost_usd).toBe(2);
    await app.close();
  });

  it("prices a subagent with its own row provider and keeps the parent attribution", () => {
    const rollups = computeSessionSubagentRollups([{
      event_id: 20, claude_session_id: "claude-1", model: "model-main", input_tokens: 1_000_000,
      cached_input_tokens: 0, cache_write_tokens: 0, output_tokens: 0, cost_usd: 1,
      model_usage: {
        "model-main": { inputTokens: 1_000_000, outputTokens: 0, costUSD: 1 },
        "model-a": { inputTokens: 100_000, outputTokens: 10_000, costUSD: 99 },
      },
    }], catalog);
    expect(rollups.get(20)?.subagent_cost_usd).toBe(0.25);

    const parent = usageRow({ fact: fact({ provider: "claude", model: "model-main", input_total: 1_000_000,
      output_total: 0, total_tokens: 1_000_000, known_cost_usd: 1, pricing_version: "price-a" }) });
    const source: SessionStatisticsReadResult = {
      ...read([parent], {}, new Map([[sessionStatisticsSourceKey("session-1", 20, "usage:aggregate"), "1"]])) as SessionStatisticsReadResult,
      subagentUsage: new Map([["session-1", { rollups, anchorEventIds: new Set([20]) }]]),
    };
    const byParent = buildOverview(filtered(source, "claude"), catalog).totals.metrics;
    expect(byParent.reference_cost_usd).toBe(1.25);
    expect(byParent.reference_cost_breakdown.non_cache).toEqual({ known_cost_usd: 1.25, is_partial: false });
    expect(buildOverview(filtered(source, "provider-a"), catalog).totals.metrics.reference_cost_usd).not.toBe(0.25);
  });

  it("bills subagent cache writes as input only for rows that say so", () => {
    const billed = structuredClone(catalog);
    billed.models[1]!.cache_write_billing = "input";
    const turn = {
      event_id: 20, claude_session_id: "claude-1", model: "model-main", input_tokens: 0,
      cached_input_tokens: 0, cache_write_tokens: 0, output_tokens: 0, cost_usd: 0,
      model_usage: { "model-a": { inputTokens: 0, cacheCreationInputTokens: 100_000, outputTokens: 0, costUSD: 99 } },
    };
    expect(computeSessionSubagentRollups([turn], billed).get(20)?.subagent_cost_usd).toBe(0.2);
    expect(computeSessionSubagentRollups([turn], catalog).get(20)?.subagent_cost_usd).toBeUndefined();
  });
});
