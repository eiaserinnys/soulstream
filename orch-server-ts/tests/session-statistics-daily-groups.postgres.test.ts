import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createFullSchemaPostgresHarness, type FullSchemaPostgresHarness } from "./board_yjs_postgres_harness.js";
import { SessionStatisticsRepository } from "../src/usage/session_statistics_repository.js";
import { SessionStatisticsDailyRepository } from "../src/usage/session_statistics_daily_repository.js";
import { SessionStatisticsDailyService } from "../src/usage/session_statistics_daily_service.js";
import { sessionStatisticsSourceKey } from "../src/usage/session_statistics_aggregate.js";
import { buildDailyOverview } from "../src/usage/session_statistics_daily_merge.js";
import { createSessionStatisticsDailyState, SESSION_STATISTICS_DAILY_AGGREGATION_VERSION } from "../src/usage/session_statistics_daily_state.js";
import type { FolderContentSql } from "../src/board/folder_content_sql.js";
import type { SessionStatisticsReadRequest, SessionStatisticsReadResult } from "../src/usage/session_statistics_types.js";
import { read, usageRow, fact } from "./fixtures/session_statistics_aggregation.fixtures.js";
import { sampleModelCatalogStore } from "./helpers/model_catalog.js";

const catalog = sampleModelCatalogStore();
const CATALOG = catalog.snapshot();


describe("daily groups PostgreSQL membership and fallback", () => {
  let harness: FullSchemaPostgresHarness;
  let repository: SessionStatisticsRepository;
  const input: SessionStatisticsReadRequest = { query: { period: "week", anchor: "2026-10-19" },
    asOf: "2026-10-20T00:00:00Z", timezone: "Asia/Seoul", day: null,
    access: { restricted: false, allowedFolderIds: [] },
    visibleFolders: [{ id: "f1", name: "One" }, { id: "f2", name: "Two" }] };
  beforeAll(async () => { harness = await createFullSchemaPostgresHarness(); }, 60_000);
  afterAll(async () => { await harness?.cleanup(); });
  beforeEach(async () => {
    const sql = harness.sql;
    await sql`UPDATE system_settings SET value = '{"state":"ready","normalization_version":1,"covered_since":"2026-10-01T00:00:00Z"}'::jsonb
      WHERE setting_key = 'session_statistics_projection_v1'`;
    await sql`DELETE FROM session_statistics_daily_batches`;
    await sql`DELETE FROM sessions`;
    await sql`DELETE FROM cards`;
    await sql`DELETE FROM folders`;
    await sql`INSERT INTO folders (id, name) VALUES ('f1', 'One'), ('f2', 'Two')`;
    await sql`INSERT INTO cards (id, folder_id, position_key, title) VALUES ('c', 'f2', 'a0', 'C')`;
    await sql`INSERT INTO sessions (session_id, folder_id, card_id, created_at) VALUES
      ('session-1', 'f1', null, '2026-10-19T00:00:00Z'), ('s2', null, 'c', '2026-10-19T00:00:00Z')`;
    repository = new SessionStatisticsRepository(sql as unknown as FolderContentSql);
    const source: SessionStatisticsReadResult = read([usageRow(), usageRow({ session_id: "s2",
      fact: fact({ session_id: "s2", known_cost_usd: null }) })], {}, undefined, [
      { sessionId: "session-1", folderId: "f1", cardFolderId: null, projectId: "f1", projectLabel: "One" },
      { sessionId: "s2", folderId: null, cardFolderId: "f2", projectId: "f2", projectLabel: "Two" },
    ]);
    await repository.daily.save(createSessionStatisticsDailyState(source, "2026-10-19", CATALOG), "0");
  });

  async function compare(request = input) {
    const metadata = await repository.readMetadata(request);
    const ids = metadata.sessions.map(session => session.sessionId);
    const grouped = await repository.daily.loadOverview("2026-10-19", "2026-10-20", SESSION_STATISTICS_DAILY_AGGREGATION_VERSION, request, ids);
    const sessions = await repository.daily.load("2026-10-19", "2026-10-20", SESSION_STATISTICS_DAILY_AGGREGATION_VERSION, ids);
    expect(buildDailyOverview(metadata, grouped, CATALOG)).toEqual(buildDailyOverview(metadata, sessions, CATALOG));
    return grouped[0]!;
  }

  it("uses only ready current-version days in grouped and session overview reads", async () => {
    const sessions = [{ sessionId: "session-1", folderId: "f1", cardFolderId: null, projectId: "f1", projectLabel: "One" }];
    const state = (day: string, version: number, tokens: number) => {
      const timestamp = `${day}T12:00:00Z`;
      const source = read([usageRow({ owner_recorded_at: timestamp, fact: fact({ recorded_at: timestamp,
        input_total: tokens, output_total: 0, total_tokens: tokens }) })], {},
      new Map([[sessionStatisticsSourceKey("session-1", 20, "usage:aggregate"), "0.1"]]), sessions);
      return { ...createSessionStatisticsDailyState(source, day, CATALOG), version };
    };
    await repository.daily.save(state("2026-10-17", SESSION_STATISTICS_DAILY_AGGREGATION_VERSION - 1, 240), "0");
    await repository.daily.save(state("2026-10-18", SESSION_STATISTICS_DAILY_AGGREGATION_VERSION - 1, 240), "0");
    await repository.daily.save(state("2026-10-18", SESSION_STATISTICS_DAILY_AGGREGATION_VERSION, 120), "0");
    await repository.daily.save(state("2026-10-19", SESSION_STATISTICS_DAILY_AGGREGATION_VERSION, 360), "0");
    const baseline = read([], {}, new Map(), sessions) as SessionStatisticsReadResult;
    const metadata = { ...baseline, query: input.query, asOf: input.asOf,
      visibleFolders: input.visibleFolders, range: { ...baseline.range, since: "2026-10-10", effective_until: "2026-10-20" } };
    const direct = vi.fn(async () => { throw new Error("unexpected full scan"); });
    const sessionDaily = { load: repository.daily.load.bind(repository.daily),
      sourceMax: repository.daily.sourceMax.bind(repository.daily), factsChangedSince: repository.daily.factsChangedSince.bind(repository.daily),
      save: repository.daily.save.bind(repository.daily), withLock: repository.daily.withLock.bind(repository.daily) };
    const services = [repository.daily, sessionDaily].map(daily => new SessionStatisticsDailyService(async () => ({ daily,
      read: direct, readMetadata: async () => metadata, readSlice: async () => metadata }), catalog));
    for (const service of services) {
      service.close();
      const overview = await service.getOverview(input);
      expect(overview.totals.metrics.total_tokens).toBe(480);
      expect(overview.unprepared_days).toEqual({ count: 8, from: "2026-10-10", to: "2026-10-17" });
    }
    expect(direct).not.toHaveBeenCalled();
  });

  it("limits groups by the session folder, including when the card folder is visible", async () => {
    const result = await compare({ ...input, access: { restricted: true, allowedFolderIds: ["f1"] },
      visibleFolders: [input.visibleFolders[0]!] });
    expect(result.groups?.map(group => group.folderId)).toEqual(["f1"]);
    expect(result.sessions).toEqual([]);
  });

  it("falls back for moved sessions and cards, then regroups without reading facts", async () => {
    await harness.sql`UPDATE sessions SET folder_id = 'f2' WHERE session_id = 'session-1'`;
    await harness.sql`UPDATE cards SET folder_id = 'f1' WHERE id = 'c'`;
    expect((await compare()).groups).toBeUndefined();
    // This single-connection harness exercises the stored-cell regroup operation
    // directly. The scheduler's advisory lock is covered by the service tests.
    expect(await repository.daily.regroupNext("2026-10-19", "2026-10-20", SESSION_STATISTICS_DAILY_AGGREGATION_VERSION)).toBe(true);
    expect(new Set((await compare()).groups?.map(group => JSON.stringify([group.folderId, group.cardFolderId]))))
      .toEqual(new Set([JSON.stringify([null, "f1"]), JSON.stringify(["f2", null])]));
    expect(await repository.daily.regroupNext("2026-10-19", "2026-10-20", SESSION_STATISTICS_DAILY_AGGREGATION_VERSION)).toBe(false);
  });

  it("excludes deleted sessions before and after regrouping", async () => {
    await harness.sql`DELETE FROM sessions WHERE session_id = 's2'`;
    expect((await compare()).groups).toBeUndefined();
    expect(await repository.daily.regroupNext("2026-10-19", "2026-10-20", SESSION_STATISTICS_DAILY_AGGREGATION_VERSION)).toBe(true);
    expect((await compare()).groups).toHaveLength(1);
    expect(await repository.daily.regroupNext("2026-10-19", "2026-10-20", SESSION_STATISTICS_DAILY_AGGREGATION_VERSION)).toBe(false);
  });

  it("uses existing session cells until groups are ready and fills legacy folder keys", async () => {
    await harness.sql`DELETE FROM session_statistics_daily_groups`;
    await harness.sql`UPDATE session_statistics_daily_sessions SET folder_id = null, card_folder_id = null,
      payload = payload - 'folderId' - 'cardFolderId'`;
    expect((await compare()).groups).toBeUndefined();
    expect(await repository.daily.regroupNext("2026-10-19", "2026-10-20", SESSION_STATISTICS_DAILY_AGGREGATION_VERSION)).toBe(true);
    expect((await compare()).groups).toHaveLength(2);
    const keys = await harness.sql`SELECT folder_id, card_folder_id FROM session_statistics_daily_sessions ORDER BY session_id`;
    expect(keys).toEqual([{ folder_id: null, card_folder_id: "f2" }, { folder_id: "f1", card_folder_id: null }]);
  });

  it("waits for in-flight work before rejecting when the lock connection closes", async () => {
    const worker = harness.connect();
    const admin = harness.connect();
    let releaseWork = () => {};
    try {
      const [pidRow] = await worker<readonly { pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      const dailyRepository = new SessionStatisticsDailyRepository(worker as unknown as FolderContentSql);
      let workStarted!: () => void;
      const started = new Promise<void>((resolve) => { workStarted = resolve; });
      const gate = new Promise<void>((resolve) => { releaseWork = resolve; });
      let workFinished = false;
      const locked = dailyRepository.withLock(async () => {
        workStarted();
        await gate;
        workFinished = true;
      });
      await started;
      const [terminated] = await admin<readonly { terminated: boolean }[]>`
        SELECT pg_terminate_backend(${pidRow!.pid}) AS terminated
      `;
      expect(terminated?.terminated).toBe(true);
      const outcome = await Promise.race([
        locked.then(() => "resolved", (error: { code?: string }) => `rejected:${error.code ?? error}`),
        new Promise<string>((resolve) => setTimeout(() => resolve("pending"), 500)),
      ]);
      expect(outcome).toBe("pending");
      releaseWork();
      await expect(locked).rejects.toMatchObject({ code: "CONNECTION_CLOSED" });
      expect(workFinished).toBe(true);
    } finally {
      releaseWork();
      await worker.end({ timeout: 2 }).catch(() => {});
      await admin.end({ timeout: 2 });
    }
  }, 30_000);
});
