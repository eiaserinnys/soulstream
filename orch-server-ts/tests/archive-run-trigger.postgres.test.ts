import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { registerArchiveRunRoutes } from "../src/admin/archive_run_routes.js";
import { createArchiveRunService } from "../src/archive/run_service.js";
import { createArchiveStorageSettings } from "../src/archive/settings.js";
import { SESSION_STATISTICS_DAILY_AGGREGATION_VERSION } from "../src/usage/session_statistics_daily_state.js";
import { runArchiveCli } from "../scripts/archive-run.js";
import { createFullSchemaPostgresHarness, type FullSchemaPostgresHarness } from "./board_yjs_postgres_harness.js";
import { archiveStates, resetArchiveTables, seedSession } from "./helpers/archive-thaw-fixtures.js";

const now = new Date("2030-02-01T03:00:00Z");
const later = new Date("2030-02-01T04:00:00Z");
const seedDay = "2026-01-01";
const settingsValue = { mode: "internal", retentionDays: 10, runAt: "03:00" };

describe("archive run triggers", () => {
  let db: FullSchemaPostgresHarness;
  let runner: ReturnType<FullSchemaPostgresHarness["connect"]>;
  let cliSql: ReturnType<FullSchemaPostgresHarness["connect"]>;
  let root: string;
  let storage: ReturnType<typeof createArchiveStorageSettings>;
  let service: ReturnType<typeof createArchiveRunService>;
  let app: ReturnType<typeof Fastify>;
  beforeAll(async () => {
    db = await createFullSchemaPostgresHarness({ serialKey: "archive-run" });
    runner = postgres({ ...db.sql.options, max: 3 } as unknown as postgres.Options<{}>);
    cliSql = db.connect();
    root = await mkdtemp(join(tmpdir(), "archive-trigger-"));
    storage = createArchiveStorageSettings(async () => db.sql);
    const current = await storage.getSettings();
    await storage.updateSettings({ kind: "local_fs", rootPath: root }, current.version, "fixture");
    service = createArchiveRunService({ sql: runner, storage, systemTimezone: () => "UTC", now: () => later });
    app = Fastify();
    registerArchiveRunRoutes(app, { currentEmail: async () => "admin@example.test", isAdminEmail: async () => true, ...service });
  }, 300_000);
  afterAll(async () => {
    await app?.close();
    await runner?.end({ timeout: 2 });
    await cliSql?.end({ timeout: 2 });
    await db?.cleanup();
    if (root) await rm(root, { recursive: true, force: true });
  });
  beforeEach(async () => {
    await resetArchiveTables(db.sql);
    await db.sql`TRUNCATE archive_runs, session_statistics_daily_batches CASCADE`;
    await db.sql`DELETE FROM system_settings WHERE setting_key='archive_run'`;
    for (const entry of await readdir(root)) {
      if (entry !== ".soulstream-archive-root") await rm(join(root, entry), { recursive: true, force: true });
    }
    await db.sql`INSERT INTO session_statistics_daily_batches(day, aggregation_version, computed_at, source_max_event_id, ready)
      VALUES (${seedDay}, ${SESSION_STATISTICS_DAILY_AGGREGATION_VERSION}, now(), 100, true)`;
  });

  const url = "/api/admin/settings/archive-run";
  const get = () => app.inject({ method: "GET", url });
  const put = (value: unknown, expectedVersion: number) => app.inject({ method: "PUT", url, payload: { value, expectedVersion } });

  async function seedAged(sessionId: string): Promise<void> {
    await seedSession(db.sql, sessionId);
    await db.sql`UPDATE sessions SET status='completed', updated_at=${seedDay} WHERE session_id=${sessionId}`;
  }

  async function waitForScheduleRow(): Promise<void> {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const rows = await db.sql`SELECT 1 FROM archive_runs WHERE kind='archive' AND trigger='schedule' LIMIT 1`;
      if (rows.length > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error("schedule run row did not appear");
  }

  async function objectCount(path: string): Promise<number> {
    let total = 0;
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (entry.isDirectory()) total += await objectCount(join(path, entry.name));
      else if (entry.name !== ".soulstream-archive-root") total++;
    }
    return total;
  }

  it("serves defaults, validates writes and rejects stale versions and non-admins", async () => {
    const initial = await get();
    expect(initial.statusCode).toBe(200);
    expect(initial.json()).toEqual({ value: { mode: "off", retentionDays: 14, runAt: "03:00" }, version: 0 });

    expect((await put({ mode: "internal", retentionDays: 10, runAt: "25:00" }, 0)).statusCode).toBe(400);
    expect((await put({ mode: "internal", retentionDays: 0, runAt: "03:00" }, 0)).statusCode).toBe(400);

    const saved = await put(settingsValue, 0);
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual({ value: settingsValue, version: 1 });

    const conflict = await put(settingsValue, 0);
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().detail.error.code).toBe("archive_run_conflict");

    const deniedApp = Fastify();
    registerArchiveRunRoutes(deniedApp, {
      currentEmail: async () => "user@example.test",
      isAdminEmail: async () => false,
      ...service,
    });
    try {
      expect((await deniedApp.inject({ method: "GET", url })).statusCode).toBe(403);
    } finally {
      await deniedApp.close();
    }
  });

  it("rejects every trigger and writes no run while off", async () => {
    const post = await app.inject({ method: "POST", url: "/api/admin/archive/runs", payload: {} });
    expect(post.statusCode).toBe(409);
    expect(post.json().detail.error.code).toBe("archive_run_off");

    const dry = await app.inject({ method: "POST", url: "/api/admin/archive/runs", payload: { dryRun: true } });
    expect(dry.statusCode).toBe(409);
    expect(dry.json().detail.error.code).toBe("archive_run_off");

    expect((await runArchiveCli(cliSql, { now }, storage)).exitCode).toBe(2);
    expect(await service.runScheduled(now)).toBeNull();
    expect(await db.sql`SELECT * FROM archive_runs`).toHaveLength(0);
  });

  it("archives an eligible session once when the schedule and CLI run at the same time", async () => {
    expect((await put(settingsValue, 0)).statusCode).toBe(200);
    await seedAged("Aged");
    const scheduled = service.runScheduled(now);
    await waitForScheduleRow();
    const cli = await runArchiveCli(cliSql, { now }, storage);
    await scheduled;

    const rows = await db.sql`SELECT summary FROM archive_runs ORDER BY id`;
    const archived = rows.reduce((total, row) => total + Number((row.summary as { archived?: number }).archived ?? 0), 0);
    expect(archived).toBe(1);
    expect((await db.sql`SELECT count(*)::int AS count FROM session_event_archives WHERE session_id='Aged'`)[0]!.count).toBe(1);
    expect(await objectCount(join(root, "events"))).toBe(1);
    expect(await archiveStates(db.sql, "Aged")).toEqual(["committed"]);
    expect(cli.exitCode).toBe(0);

    const before = Number((await db.sql`SELECT count(*)::int AS count FROM archive_runs`)[0]!.count);
    expect(await service.runScheduled(later)).toBeNull();
    expect(Number((await db.sql`SELECT count(*)::int AS count FROM archive_runs`)[0]!.count)).toBe(before);
  });

  it("reports recent runs, totals and the next run in the status API", async () => {
    expect((await put(settingsValue, 0)).statusCode).toBe(200);
    await seedAged("Status");
    expect((await service.runScheduled(now))?.status).toBe("succeeded");

    const response = await app.inject({ method: "GET", url: "/api/admin/archive/status" });
    expect(response.statusCode).toBe(200);
    const status = response.json();
    expect(status.settings).toEqual({ value: settingsValue, version: 1 });
    expect(status.running).toBe(false);
    expect(status.recentRuns[0]).toMatchObject({ trigger: "schedule", status: "succeeded" });
    expect(Number(status.recentRuns[0].summary.archived)).toBe(1);
    expect(status.totals.sessions).toBe(1);
    expect(status.lastVerify).toBeNull();
    expect(status.nextRunAt).toBe("2030-02-02T03:00:00.000Z");
  });
});
