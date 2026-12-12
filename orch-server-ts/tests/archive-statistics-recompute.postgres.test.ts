import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runArchiveOnce } from "../src/archive/index.js";
import { createArchiveStorageSettings } from "../src/archive/settings.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import type { EventIngressQuerySql } from "../src/node/event_ingress_repository.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { SESSION_STATISTICS_PROJECTION_SETTING_KEY } from "../src/usage/session_statistics_backfill.js";
import { calculateSessionStatisticsDay } from "../src/usage/session_statistics_daily_calculator.js";
import {
  dailySelectorKey,
  SESSION_STATISTICS_DAILY_AGGREGATION_VERSION,
} from "../src/usage/session_statistics_daily_state.js";
import {
  normalizeSessionStatisticsEvent,
  type SessionStatisticsEventInput,
} from "../src/usage/session_statistics_normalizer.js";
import { insertSessionStatisticsFacts } from "../src/usage/session_statistics_projection.js";
import { SessionStatisticsRepository } from "../src/usage/session_statistics_repository.js";
import type { SessionStatisticsReadRequest } from "../src/usage/session_statistics_types.js";
import { createFullSchemaPostgresHarness, type FullSchemaPostgresHarness } from "./board_yjs_postgres_harness.js";
import { eventIds } from "./helpers/archive-thaw-fixtures.js";
import { sampleModelCatalogStore } from "./helpers/model_catalog.js";

const catalog = sampleModelCatalogStore();
const sessionId = "archived-statistics-session";
const day = "2026-01-01";
const nextDay = "2026-01-02";
const input: SessionStatisticsReadRequest = {
  query: { period: "week", anchor: day }, timezone: "UTC", asOf: "2026-01-03T00:00:00.000Z",
  access: { restricted: false, allowedFolderIds: [] }, visibleFolders: [], day: null,
};
const usageSnapshot = { schema_version: 1, backend: "claude", provider: "claude", preset_id: null,
  requested_model: "claude-model-a", provider_attribution: "configured_alias" };
const usage = { input_tokens: 100, cache_read_input_tokens: 200, cache_creation_input_tokens: 30, output_tokens: 40 };
const identity = { input_id: "input-1", output_command_id: "command-1", usage_snapshot: usageSnapshot };
const modelUsage = { "claude-model-a[1m]": { inputTokens: 150, cacheReadInputTokens: 260,
  cacheCreationInputTokens: 37, outputTokens: 48 } };
const events: SessionStatisticsEventInput[] = [
  { sessionId, eventId: 1, eventType: "user_message", createdAt: `${day}T01:00:00.000Z`,
    payload: { type: "user_message", input_id: "input-1", text: "Run a task" } },
  { sessionId, eventId: 2, eventType: "result", createdAt: `${day}T01:00:01.000Z`,
    payload: { type: "result", ...identity, success: true, model_usage: modelUsage, usage } },
  { sessionId, eventId: 3, eventType: "complete", createdAt: `${day}T01:00:02.000Z`,
    payload: { type: "complete", ...identity, model: "claude-model-a", usage } },
  { sessionId, eventId: 4, eventType: "tool_start", createdAt: `${day}T01:00:03.000Z`,
    payload: { type: "tool_start", input_id: "input-1", tool_use_id: "tool-1" } },
  { sessionId, eventId: 5, eventType: "tool_result", createdAt: `${day}T01:00:04.000Z`,
    payload: { type: "tool_result", input_id: "input-1", tool_use_id: "tool-1", result: "tool output text" } },
];

describe("archive statistics recompute", () => {
  let db: FullSchemaPostgresHarness;
  let runner: ReturnType<FullSchemaPostgresHarness["connect"]>;
  let root: string;
  let settings: ReturnType<typeof createArchiveStorageSettings>;
  let repository: SessionStatisticsRepository;
  let calculatorRepository: {
    daily: SessionStatisticsRepository["daily"];
    read: SessionStatisticsRepository["read"];
    readMetadata: SessionStatisticsRepository["readMetadata"];
    readSlice: SessionStatisticsRepository["readSlice"];
  };

  beforeAll(async () => {
    db = await createFullSchemaPostgresHarness({ serialKey: "archive-run" });
    runner = postgres({ ...db.sql.options, max: 3 } as unknown as postgres.Options<{}>);
    root = await mkdtemp(join(tmpdir(), "archive-statistics-"));
    settings = createArchiveStorageSettings(async () => db.sql);
    const current = await settings.getSettings();
    await settings.updateSettings({ kind: "local_fs", rootPath: root }, current.version, "fixture");
    const sql = db.sql;
    await sql`INSERT INTO sessions(session_id, status, updated_at, created_at)
      VALUES (${sessionId}, 'completed', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`;
    for (const event of events) {
      await sql`INSERT INTO events(session_id, id, event_type, payload, created_at, searchable_text)
        VALUES (${event.sessionId}, ${Number(event.eventId)}, ${event.eventType},
          ${sql.json(event.payload as never)}, ${event.createdAt}, '')`;
    }
    await insertSessionStatisticsFacts(sql as unknown as EventIngressQuerySql,
      events.flatMap(event => normalizeSessionStatisticsEvent(event, catalog.snapshot()).facts));
    await sql`UPDATE system_settings SET value = ${sql.json({ state: "ready", normalization_version: 1,
      covered_since: "2026-01-01T00:00:00.000Z" })} WHERE setting_key = ${SESSION_STATISTICS_PROJECTION_SETTING_KEY}`;
    repository = new SessionStatisticsRepository(createFolderContentSqlAdapter(sql as unknown as LivePostgresSql));
    const daily = Object.create(repository.daily) as typeof repository.daily;
    daily.withLock = async work => { await work(); return true; };
    calculatorRepository = { daily, read: repository.read.bind(repository),
      readMetadata: repository.readMetadata.bind(repository), readSlice: repository.readSlice.bind(repository) };
  }, 300_000);

  afterAll(async () => {
    await runner?.end();
    await db?.cleanup();
    if (root) await rm(root, { recursive: true, force: true });
  });

  async function materialForDay() {
    const [batch] = await repository.daily.load(day, nextDay, SESSION_STATISTICS_DAILY_AGGREGATION_VERSION);
    const session = batch!.sessions.find(cell => cell.sessionId === sessionId)!;
    return session.selectors[dailySelectorKey({})]!.material;
  }

  it("keeps the archived day's tool calls and input material when batches are recomputed", async () => {
    expect(await calculateSessionStatisticsDay(calculatorRepository, input, catalog.snapshot())).toBe(true);
    const before = await materialForDay();
    expect(before.tool_calls).toBeGreaterThan(0);
    expect(before.input_material.parts.filter(part => part.category !== "harness_internal").length)
      .toBeGreaterThan(0);

    const result = await runArchiveOnce(runner, settings,
      { trigger: "api", retentionDays: 10, timezone: "UTC", now: new Date("2030-02-01T00:00:00Z") });
    expect(result.status).toBe("succeeded");
    expect(await eventIds(db.sql, sessionId)).toEqual([1, 2, 3]);
    const [facts] = await db.sql`SELECT count(*)::int AS count FROM session_statistics_facts WHERE session_id=${sessionId}`;
    expect(facts!.count).toBeGreaterThan(0);

    await db.sql`DELETE FROM session_statistics_daily_batches WHERE day = ${day}::date`;
    expect(await calculateSessionStatisticsDay(calculatorRepository, input, catalog.snapshot())).toBe(true);
    expect(await materialForDay()).toEqual(before);
  }, 180_000);
});
