import { describe, expect, it } from "vitest";
import { buildDay, buildOverview } from "../src/usage/session_statistics_service.js";
import { createSessionStatisticsDailyState, SESSION_STATISTICS_DAILY_AGGREGATION_VERSION } from "../src/usage/session_statistics_daily_state.js";
import { buildDailyDay, buildDailyOverview } from "../src/usage/session_statistics_daily_merge.js";
import { resolveSessionStatisticsDateSlice } from "../src/usage/session_statistics_period.js";
import type { SessionStatisticsReadResult } from "../src/usage/session_statistics_types.js";
import { boundaryRow, fact, materialRow, missingRow, read, usageRow } from "./fixtures/session_statistics_aggregation.fixtures.js";
import { sessionStatisticsSourceKey } from "../src/usage/session_statistics_aggregate.js";
import { repositoryModelCatalog } from "./helpers/model_catalog.js";
import { createSessionStatisticsDailyState as createV3State } from "./fixtures/session_statistics_daily_v3.js";

const catalog = repositoryModelCatalog();
const CATALOG = catalog.snapshot();


function fixture(): SessionStatisticsReadResult {
  const rows = [usageRow(), usageRow({ session_id: "s2", owner_recorded_at: "2026-10-20T01:00:00Z",
    fact: fact({ session_id: "s2", recorded_at: "2026-10-20T01:00:00Z", provider: "codex", backend: "codex", model: "sol" }),
  }), materialRow(31, "input/user", 7)];
  return read(rows, {}, new Map([
    [sessionStatisticsSourceKey("session-1", 20, "usage:aggregate"), "0.1"],
    [sessionStatisticsSourceKey("s2", 20, "usage:aggregate"), "0.2"],
  ]), [
    { sessionId: "session-1", folderId: "f1", cardFolderId: null, projectId: "p1", projectLabel: "One" },
    { sessionId: "s2", folderId: "f2", cardFolderId: null, projectId: "p2", projectLabel: "Two" },
  ]);
}

function states(source: SessionStatisticsReadResult) {
  return ["2026-10-19", "2026-10-20"].map(day => createSessionStatisticsDailyState(source, day, CATALOG));
}

function datedModels(): SessionStatisticsReadResult {
  const base = "claude-haiku-4-5";
  return read([
    usageRow({ fact: fact({ part_key: "model:a", model: base }) }),
    usageRow({ fact: fact({ part_key: "model:b", model: `${base}-20251001`, known_cost_usd: 0.2 }) }),
    usageRow({ fact: fact({ part_key: "model:a", model: `${base}-20251001` }) }),
  ], {}, new Map([
    [sessionStatisticsSourceKey("session-1", 20, "model:a"), "0.1"],
    [sessionStatisticsSourceKey("session-1", 20, "model:b"), "0.2"],
  ]));
}

describe("session statistics daily rollups", () => {
  it("shows whether version 3 retains event overlap needed by version 4", () => {
    const row = (model: string, part: string, event: number) => usageRow({
      selection_event_id: event, owner_event_id: event,
      input_id: `input-${event}`, accounting_key: `command-${event}`,
      fact: fact({ event_id: event, part_key: part, model,
        input_id: `input-${event}`, accounting_key: `command-${event}` }),
    });
    const base = "claude-haiku-4-5";
    const source = (datedEvent: number, otherEvent: number) => read([
      row(base, "a", 20), row(`${base}-20251001`, "b", datedEvent), row("other", "c", otherEvent),
    ], {}, new Map([
      [sessionStatisticsSourceKey("session-1", 20, "a"), "0.1"],
      [sessionStatisticsSourceKey("session-1", datedEvent, "b"), "0.1"],
      [sessionStatisticsSourceKey("session-1", otherEvent, "c"), "0.1"],
    ]));
    const shared = source(20, 21);
    const separate = source(21, 20);
    expect(createV3State(shared, "2026-10-19", CATALOG))
      .toEqual(createV3State(separate, "2026-10-19", CATALOG));
    const coverage = (input: SessionStatisticsReadResult) => buildDailyOverview(
      { ...input, query: { ...input.query, provider: "claude", model: base } },
      states(input), CATALOG).totals.coverage.usage_complete_events;
    expect([coverage(shared), coverage(separate)]).toEqual([1, 2]);
  });

  it("reads version 3 dated model selectors with version 4 semantics", () => {
    const source = datedModels();
    const legacy = ["2026-10-19", "2026-10-20"].map(day => createV3State(source, day, CATALOG));
    for (const model of ["claude-haiku-4-5", "claude-haiku-4-5-20251001"]) {
      for (const provider of [undefined, "claude"] as const) {
        const filtered = { ...source, query: { ...source.query, model, provider } };
        expect(buildDailyOverview(filtered, legacy, CATALOG)).toEqual(buildDailyOverview(filtered, states(source), CATALOG));
      }
    }
  });
  it("aggregates dated model spellings once per source and event", () => {
    const source = datedModels();
    const result = buildOverview({ ...source, query: { ...source.query, provider: "claude" } }, CATALOG);
    expect(result.by_model).toHaveLength(1);
    expect(result.by_model[0]).toMatchObject({ model: "claude-haiku-4-5", metrics: {
      total_tokens: 240, reference_cost_usd: 0.3,
    }, coverage: { usage_complete_events: 1, priced_events: 1 } });
    expect(result.totals.coverage).toMatchObject({ usage_complete_events: 1, priced_events: 1 });
    expect(result.options.model_rosters.find(item => item.provider === "claude")?.models).toEqual(["claude-haiku-4-5"]);
    expect(result.options.models.map(item => item.model)).toEqual(["claude-haiku-4-5"]);
    expect(new Set(result.series.filter(item => item.provider === "claude").map(item => item.model)))
      .toEqual(new Set(["claude-haiku-4-5"]));
    expect(source.rows.map(row => row.fact?.model)).toEqual([
      "claude-haiku-4-5", "claude-haiku-4-5-20251001", "claude-haiku-4-5-20251001",
    ]);
  });

  it("matches daily and direct responses for dated model spellings", () => {
    const source = datedModels();
    for (const query of [{}, { provider: "claude" }, { model: "claude-haiku-4-5" },
      { model: "claude-haiku-4-5-20251001" }, { provider: "claude", model: "claude-haiku-4-5-20251001" }]) {
      const filtered = { ...source, query: { ...source.query, ...query } } as SessionStatisticsReadResult;
      expect(buildDailyOverview(filtered, states(source), CATALOG)).toEqual(buildOverview(filtered, CATALOG));
      expect(buildDailyDay(filtered, states(source), "2026-10-19", CATALOG)).toEqual(buildDay(filtered, "2026-10-19", CATALOG));
      expect(buildDailyOverview(filtered, states(source), CATALOG).options.model_rosters
        .find(item => item.provider === "claude")?.models).toEqual(["claude-haiku-4-5"]);
    }
  });

  it("accepts either model spelling with and without a provider filter", () => {
    const source = datedModels();
    const results = ["claude-haiku-4-5", "claude-haiku-4-5-20251001"].flatMap(model =>
      [undefined, "claude"].map(provider => buildOverview({ ...source,
        query: { ...source.query, model, provider } } as SessionStatisticsReadResult, CATALOG)));
    for (const result of results) {
      expect(result.by_model).toEqual(results[0]!.by_model);
      expect(result.totals).toEqual(results[0]!.totals);
      expect(result.options).toEqual(results[0]!.options);
      expect(result.by_model[0]?.metrics.total_tokens).toBe(240);
    }
  });

  it("keeps providerless dated model filters within each provider's catalog", () => {
    const source = datedModels();
    const other = usageRow({ session_id: "s2", fact: fact({ session_id: "s2", provider: "codex",
      backend: "codex", model: "claude-haiku-4-5-20251001" }) });
    const input: SessionStatisticsReadResult = read([...source.rows, other], {}, new Map([...source.costDecimals,
      [sessionStatisticsSourceKey("s2", 20, "usage:aggregate"), "0.1"]]), [
      ...source.sessions, { sessionId: "s2", folderId: "folder-2", cardFolderId: null, projectId: "project-2", projectLabel: "Other" },
    ]);
    const filtered = { ...input, query: { ...input.query, model: "claude-haiku-4-5" } } as SessionStatisticsReadResult;
    const direct = buildOverview(filtered, CATALOG);
    expect(direct.by_model.map(row => row.provider)).toEqual(["claude"]);
    expect(direct.totals.metrics.total_tokens).toBe(240);
    expect(buildDailyOverview(filtered, states(input), CATALOG)).toEqual(direct);
    const dated = { ...input, query: { ...input.query, model: "claude-haiku-4-5-20251001" } } as SessionStatisticsReadResult;
    const datedDirect = buildOverview(dated, CATALOG);
    expect(datedDirect.by_model.map(row => [row.provider, row.model])).toEqual([
      ["claude", "claude-haiku-4-5"], ["codex", "claude-haiku-4-5-20251001"],
    ]);
    expect(datedDirect.totals.metrics.total_tokens).toBe(360);
    expect(buildDailyOverview(dated, states(input), CATALOG)).toEqual(datedDirect);
    expect(buildDailyDay(dated, states(input), "2026-10-19", CATALOG)).toEqual(buildDay(dated, "2026-10-19", CATALOG));
  });

  it("uses daily aggregation version 4", () => {
    expect(SESSION_STATISTICS_DAILY_AGGREGATION_VERSION).toBe(4);
  });
  it("records the known cross-midnight difference in missing counts and series field partials", () => {
    const firstDate = "2026-10-19T12:00:00Z";
    const secondDate = "2026-10-20T01:00:00Z";
    const partial = usageRow({ fact: fact({ provider: "codex", backend: "codex", model: "gpt-6.1-sol",
      output_total: null, cache_read: 60, known_cost_usd: 0.000086,
      pricing_version: CATALOG.price_snapshot.price_version, pricing_complete: false }) });
    const start = boundaryRow(10, "input");
    const end = { ...boundaryRow(30, "session_ended", { recorded_at: secondDate }), owner_recorded_at: secondDate };
    const diagnostic = missingRow({ selection_event_id: 10, candidate_event_id: 10, candidate_type: null });
    const complete = usageRow({ session_id: "s2", owner_event_id: 40, selection_event_id: 40,
      owner_recorded_at: secondDate,
      fact: fact({ session_id: "s2", event_id: 40, recorded_at: secondDate,
        provider: "codex", backend: "codex", model: "gpt-6.1-sol", cache_read: 60,
        known_cost_usd: 0.000286, pricing_version: CATALOG.price_snapshot.price_version }) });
    const source: SessionStatisticsReadResult = read([start, partial, end, diagnostic, complete], {}, new Map([
      [sessionStatisticsSourceKey("session-1", 20, "usage:aggregate"), "0.000086"],
      [sessionStatisticsSourceKey("s2", 40, "usage:aggregate"), "0.000286"],
    ]), [
      { sessionId: "session-1", folderId: "f", cardFolderId: null, projectId: "p", projectLabel: "P" },
      { sessionId: "s2", folderId: "f", cardFolderId: null, projectId: "p", projectLabel: "P" },
    ]);
    // A day seed at the closing boundary can retain input/closure support without
    // the previous day's usage. The extra ended count and field partial flags
    // are the accepted cross-midnight differences; supporting identity is not stored.
    const dayStates = [
      createSessionStatisticsDailyState({ ...source, rows: source.rows.filter(row => row.session_id === "session-1") }, firstDate.slice(0, 10), CATALOG),
      createSessionStatisticsDailyState({ ...source, rows: source.rows.filter(row =>
        row.session_id !== "session-1" || row.owner_event_id !== 20) }, secondDate.slice(0, 10), CATALOG),
    ];
    const point = (result: ReturnType<typeof buildOverview>) => result.series.find(item =>
      item.project_id === "p" && item.bucket_start === "2026-10-20")!;
    const directOverview = buildOverview(source, CATALOG);
    const mergedOverview = buildDailyOverview(source, dayStates, CATALOG);
    const direct = point(directOverview);
    const merged = point(mergedOverview);
    expect(mergedOverview.totals.coverage.ended_input_without_usage)
      .toBe(directOverview.totals.coverage.ended_input_without_usage + 1);
    expect(direct.metrics.reference_cost_breakdown.cache_read.is_partial).toBe(false);
    expect(merged.metrics.reference_cost_breakdown.cache_read.is_partial).toBe(true);
    expect(merged.metrics.reference_cost_breakdown.cache_read.known_cost_usd)
      .toBe(direct.metrics.reference_cost_breakdown.cache_read.known_cost_usd);
  });

  it.each([{}, { provider: "claude", model: "sonnet" }, { model: "sol" },
    { project_ids: ["p1"] }, { project_ids: ["p1", "p2"] }])("matches the direct period with filter %j", query => {
    const source = fixture();
    const filtered = { ...source, query: { ...source.query, ...query } } as SessionStatisticsReadResult;
    expect(buildDailyOverview(filtered, states(source), CATALOG)).toEqual(buildOverview(filtered, CATALOG));
    expect(buildDailyDay(filtered, states(source), "2026-10-19", CATALOG)).toEqual(buildDay(filtered, "2026-10-19", CATALOG));
  });

  it("keeps decimal sums exact, known zero, and empty-day flags neutral", () => {
    const source = fixture();
    const actual = buildDailyOverview(source, states(source), CATALOG);
    expect(actual.totals.metrics.reference_cost_usd).toBe(0.3);
    expect(actual.totals.coverage.token_partials.total_tokens).toBe(false);
    const zero = read([usageRow({ fact: fact({ input_total: 0, output_total: 0, total_tokens: 0 }) })], {},
      new Map([[sessionStatisticsSourceKey("session-1", 20, "usage:aggregate"), "0"]]));
    expect(buildDailyOverview(zero, states(zero), CATALOG).totals.metrics.total_tokens).toBe(0);
    const unresolved = read([usageRow({ fact: fact({ input_total: 0, output_total: 0, total_tokens: 0 }) }),
      missingRow({ input_id: "other" })], {},
    new Map([[sessionStatisticsSourceKey("session-1", 20, "usage:aggregate"), "0"]]));
    expect(buildDailyOverview(unresolved, states(unresolved), CATALOG).totals.metrics.total_tokens).toBe(null);
  });

  it("counts multi-model parts once in ALL and provider selectors", () => {
    const source = read([usageRow({ fact: fact({ part_key: "m:a", model: "a" }) }),
      usageRow({ fact: fact({ part_key: "m:b", model: "b" }) })], {}, new Map([
      [sessionStatisticsSourceKey("session-1", 20, "m:a"), "0.1"],
      [sessionStatisticsSourceKey("session-1", 20, "m:b"), "0.2"],
    ]));
    const result = buildDailyOverview(source, states(source), CATALOG);
    expect(result).toEqual(buildOverview(source, CATALOG));
    expect(result.totals.coverage.usage_complete_events).toBe(1);
    expect(result.by_model[0]?.coverage.priced_events).toBe(1);
  });

  it("uses current authorized sessions and project mapping", () => {
    const source = fixture();
    const current = { ...source, sessions: [{ ...source.sessions[0]!, projectId: "moved", projectLabel: "Moved" }],
      rows: source.rows.filter(row => row.session_id === "session-1") };
    expect(buildDailyOverview(current, states(source), CATALOG)).toEqual(buildOverview(current, CATALOG));
  });

  it("keeps unclassified usage and absent filtered sources consistent", () => {
    const source = fixture();
    const current = { ...source, query: { ...source.query, provider: "unknown" as const },
      sessions: source.sessions.map(session => ({ ...session, projectId: null })) };
    expect(buildDailyOverview(current, states(source), CATALOG)).toEqual(buildOverview(current, CATALOG));
  });

  it("uses a KST day slice and clamps the current day to asOf", () => {
    expect(resolveSessionStatisticsDateSlice("2026-10-19", "2026-10-20T00:00:00Z")).toEqual({
      recordedAtFrom: "2026-10-18T15:00:00.000Z", recordedAtBefore: "2026-10-19T15:00:00.000Z",
    });
    expect(resolveSessionStatisticsDateSlice("2026-10-20", "2026-10-20T00:00:00Z").recordedAtBefore)
      .toBe("2026-10-20T00:00:00.000Z");
  });
});
