import { spawnSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EventReadRepository } from "../src/control_plane/repositories/event_read_repository.js";
import type { EventIngressQuerySql } from "../src/node/event_ingress_repository.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { SESSION_STATISTICS_PROJECTION_SETTING_KEY } from "../src/usage/session_statistics_backfill.js";
import { SessionStatisticsDailyService } from "../src/usage/session_statistics_daily_service.js";
import { calculateSessionStatisticsDay } from "../src/usage/session_statistics_daily_calculator.js";
import { createSessionStatisticsDailyState, dailySelectorKey, SESSION_STATISTICS_DAILY_AGGREGATION_VERSION } from "../src/usage/session_statistics_daily_state.js";
import { normalizeSessionStatisticsEvent, type SessionStatisticsEventInput } from "../src/usage/session_statistics_normalizer.js";
import { insertSessionStatisticsFacts } from "../src/usage/session_statistics_projection.js";
import { SessionStatisticsRepository } from "../src/usage/session_statistics_repository.js";
import { SessionStatisticsService } from "../src/usage/session_statistics_service.js";
import type { SessionStatisticsReadRequest } from "../src/usage/session_statistics_types.js";
import { createFullSchemaPostgresHarness, type FullSchemaPostgresHarness } from "./board_yjs_postgres_harness.js";
import { sampleModelCatalogStore } from "./helpers/model_catalog.js";

const available = Boolean(process.env.TEST_DATABASE_URL?.trim()) || spawnSync("docker", ["--version"], { stdio: "ignore" }).status === 0;
const describePostgres = available ? describe : describe.skip;
const catalog = sampleModelCatalogStore();
const mainModel = "claude-model-a";
const subModel = "claude-sonnet-5-5";
const sessionId = "subagent-statistics-session";
const firstDay = "2026-10-19";
const secondDay = "2026-10-20";
const input: SessionStatisticsReadRequest = {
  query: { period: "week", anchor: firstDay }, timezone: "Asia/Seoul", asOf: "2026-10-20T04:00:00.000Z",
  access: { restricted: false, allowedFolderIds: [] },
  visibleFolders: [{ id: "stats-folder", name: "Statistics", parentFolderId: null }], day: null,
};
const usageSnapshot = { schema_version: 1, backend: "claude", provider: "claude", preset_id: null,
  requested_model: mainModel, provider_attribution: "configured_alias" };
const firstUsage = { input_tokens: 100, cache_read_input_tokens: 200, cache_creation_input_tokens: 30, output_tokens: 40 };
const secondUsage = { input_tokens: 20, cache_read_input_tokens: 40, cache_creation_input_tokens: 5, output_tokens: 10 };
const firstModels = {
  [`${mainModel}[1m]`]: { inputTokens: 150, cacheReadInputTokens: 260, cacheCreationInputTokens: 37, outputTokens: 48 },
  [subModel]: { inputTokens: 80, cacheReadInputTokens: 90, cacheCreationInputTokens: 9, outputTokens: 10 },
};
const secondModels = {
  [`${mainModel}[1m]`]: { inputTokens: 180, cacheReadInputTokens: 320, cacheCreationInputTokens: 45, outputTokens: 60 },
  [subModel]: { inputTokens: 110, cacheReadInputTokens: 140, cacheCreationInputTokens: 14, outputTokens: 15 },
};

function eventsForTurn(id: number, day: string, usage: object, modelUsage: object): SessionStatisticsEventInput[] {
  const inputId = `input-${id}`;
  const commandId = `command-${id}`;
  const event = (eventId: number, eventType: string, second: number, payload: object): SessionStatisticsEventInput => ({
    sessionId, eventId, eventType, createdAt: `${day}T02:00:0${second}.000Z`, payload,
  });
  const identity = { input_id: inputId, output_command_id: commandId, usage_snapshot: usageSnapshot };
  return [
    event(id, "user_message", 0, { type: "user_message", input_id: inputId, text: "Run a task" }),
    event(id + 1, "result", 1, { type: "result", ...identity, success: true, model_usage: modelUsage, usage }),
    event(id + 2, "complete", 2, { type: "complete", ...identity, model: mainModel, usage }),
  ];
}

function tokens(value: { input_total: number | null; cache_read: number | null; cache_write: number | null; output_total: number | null }) {
  return { input_total: value.input_total, cache_read: value.cache_read, cache_write: value.cache_write, output_total: value.output_total };
}

describePostgres("session statistics subagent usage", () => {
  let h: FullSchemaPostgresHarness;
  let repository: SessionStatisticsRepository;
  let service: SessionStatisticsDailyService;
  let eventRepository: EventReadRepository;

  beforeAll(async () => {
    h = await createFullSchemaPostgresHarness();
    const sql = h.sql;
    await sql`INSERT INTO folders (id, name) VALUES ('stats-folder', 'Statistics')`;
    await sql`INSERT INTO sessions (session_id, folder_id, status, session_type, created_at)
      VALUES (${sessionId}, 'stats-folder', 'idle', 'claude', '2026-10-19T01:00:00.000Z')`;
    const events = [...eventsForTurn(1, firstDay, firstUsage, firstModels), ...eventsForTurn(4, secondDay, secondUsage, secondModels)];
    for (const event of events) {
      await sql`INSERT INTO events (session_id, id, event_type, payload, created_at)
        VALUES (${event.sessionId}, ${Number(event.eventId)}, ${event.eventType}, ${sql.json(event.payload as never)}, ${event.createdAt})`;
    }
    await insertSessionStatisticsFacts(sql as unknown as EventIngressQuerySql,
      events.flatMap(event => normalizeSessionStatisticsEvent(event, catalog.snapshot()).facts));
    await sql`UPDATE system_settings SET value = ${sql.json({ state: "ready", normalization_version: 1,
      covered_since: "2026-10-19T00:00:00.000Z" })} WHERE setting_key = ${SESSION_STATISTICS_PROJECTION_SETTING_KEY}`;
    repository = new SessionStatisticsRepository(createFolderContentSqlAdapter(sql as unknown as LivePostgresSql));
    eventRepository = new EventReadRepository(sql);
    const read = await repository.readSlice(input, firstDay);
    const oldState = createSessionStatisticsDailyState(read, firstDay, catalog.snapshot());
    await repository.daily.save({ ...oldState, version: 1 }, "3");
    const daily = Object.create(repository.daily) as typeof repository.daily;
    daily.withLock = async work => { await work(); return true; };
    const calculatorRepository = { daily, read: repository.read.bind(repository),
      readMetadata: repository.readMetadata.bind(repository), readSlice: repository.readSlice.bind(repository) };
    expect(await calculateSessionStatisticsDay(calculatorRepository, input, catalog.snapshot())).toBe(true);
    service = new SessionStatisticsDailyService(async () => repository, catalog, () => new Date(input.asOf));
    service.close();
  }, 180_000);

  afterAll(async () => { await service?.stopBackground(); await h?.cleanup(); });

  it("extends the statement timeout only for an explicitly configured slice", async () => {
    const sql = h.connect();
    const dedicatedRepository = new SessionStatisticsRepository(createFolderContentSqlAdapter(sql as unknown as LivePostgresSql));
    try {
      const [backend] = await sql<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      await sql`SELECT set_config('statement_timeout', '300ms', false)`;
      const { read } = await h.sql.begin(async transaction => {
        await transaction`LOCK TABLE sessions IN ACCESS EXCLUSIVE MODE`;
        await expect(dedicatedRepository.readSlice(input, firstDay)).rejects.toMatchObject({ code: "57014" });
        const read = dedicatedRepository.readSlice(input, firstDay, { statementTimeoutMs: 180_000 })
          .then(result => ({ result }), error => ({ error }));
        const deadline = Date.now() + 5_000;
        for (;;) {
          await transaction`SELECT pg_stat_clear_snapshot()`;
          const [activity] = await transaction<{ waiting: boolean }[]>`
            SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE pid = ${backend!.pid} AND wait_event_type = 'Lock') AS waiting
          `;
          if (activity?.waiting) break;
          if (Date.now() >= deadline) throw new Error("Timed out waiting for the statistics read to block on the lock");
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        await new Promise(resolve => setTimeout(resolve, 700));
        return { read };
      });
      const outcome = await read;
      if ("error" in outcome) throw outcome.error;
      const result = outcome.result;
      expect(result.rows.length).toBeGreaterThan(0);
      expect(result.subagentUsage?.get(sessionId)).toBeDefined();
      const [after] = await sql<{ statement_timeout: string }[]>`SHOW statement_timeout`;
      expect(after?.statement_timeout).toBe("300ms");
    } finally {
      await sql.end({ timeout: 2 });
    }
  });

  it("adds each subagent once in the period, daily series, detail and saved session cell, matching MCP", async () => {
    const summary = await eventRepository.summarizeTurnUsage({ since: new Date("2026-10-18T15:00:00Z"), until: new Date(input.asOf) });
    const row = summary.find(item => item.session_id === sessionId)!;
    const expected = { input_total: row.input_tokens! + row.subagent_input_tokens!,
      cache_read: row.cached_input_tokens! + row.subagent_cached_input_tokens!,
      cache_write: row.cache_write_tokens! + row.subagent_cache_write_tokens!,
      output_total: row.output_tokens! + row.subagent_output_tokens! };
    expect(expected).toEqual({ input_total: 809, cache_read: 460, cache_write: 59, output_total: 75 });
    const overview = await service.getOverview(input);
    expect(tokens(overview.totals.metrics)).toEqual(expected);
    const direct = await new SessionStatisticsService(async () => repository, catalog).getOverview(input);
    expect(tokens(direct.totals.metrics)).toEqual(expected);
    const bySubModel = await service.getOverview({ ...input, query: { ...input.query, provider: "claude", model: subModel } });
    expect(tokens(bySubModel.totals.metrics)).toEqual({ input_total: 264, cache_read: 140, cache_write: 14, output_total: 15 });
    expect(tokens(overview.series.find(point => point.bucket_start === firstDay && point.provider === "claude")!.metrics))
      .toEqual({ input_total: 626, cache_read: 350, cache_write: 46, output_total: 58 });
    const detail = await service.getDay({ ...input, day: firstDay });
    expect(tokens(detail.totals.metrics)).toEqual({ input_total: 626, cache_read: 350, cache_write: 46, output_total: 58 });
    const [saved] = await repository.daily.load(firstDay, secondDay, SESSION_STATISTICS_DAILY_AGGREGATION_VERSION, [sessionId]);
    expect(tokens(saved!.sessions[0]!.selectors[dailySelectorKey({})]!.metrics.tokens))
      .toEqual({ input_total: 626, cache_read: 350, cache_write: 46, output_total: 58 });
  });

  it("uses the previous day's snapshot to count only the next day's delta", async () => {
    const detail = await service.getDay({ ...input, day: secondDay });
    expect(tokens(detail.totals.metrics)).toEqual({ input_total: 183, cache_read: 110, cache_write: 13, output_total: 17 });
    const overview = await service.getOverview(input);
    expect(tokens(overview.series.find(point => point.bucket_start === secondDay && point.provider === "claude")!.metrics))
      .toEqual({ input_total: 183, cache_read: 110, cache_write: 13, output_total: 17 });
  });
});
