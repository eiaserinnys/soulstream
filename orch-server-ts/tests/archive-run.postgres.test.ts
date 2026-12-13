import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import postgres from "postgres";
import { createArchiveThawService, cutoverArchiveSession, exportSession, runArchiveOnce, selectTraceRows } from "../src/archive/index.js";
import { readEventStreamRaw } from "../src/archive/event_stream_read.js";
import { ArchiveStorageError } from "../src/archive/object_store.js";
import { createArchiveStorageSettings } from "../src/archive/settings.js";
import { SESSION_STATISTICS_DAILY_AGGREGATION_VERSION } from "../src/usage/session_statistics_daily_state.js";
import { createFullSchemaPostgresHarness, type FullSchemaPostgresHarness } from "./board_yjs_postgres_harness.js";
import { archiveStates, eventIds, protectRows, resetArchiveTables, seedSession, waitFor } from "./helpers/archive-thaw-fixtures.js";

const options = { trigger: "api" as const, retentionDays: 10, timezone: "UTC", now: new Date("2030-02-01T00:00:00Z") };

describe("archive run", () => {
  let db: FullSchemaPostgresHarness;
  let runner: ReturnType<FullSchemaPostgresHarness["connect"]>;
  let root: string;
  let settings: ReturnType<typeof createArchiveStorageSettings>;
  beforeAll(async () => {
    db = await createFullSchemaPostgresHarness({ serialKey: "archive-run" });
    runner = postgres({ ...db.sql.options, max: 3 } as unknown as postgres.Options<{}>);
    root = await mkdtemp(join(tmpdir(), "archive-run-"));
    settings = createArchiveStorageSettings(async () => db.sql);
    const current = await settings.getSettings();
    await settings.updateSettings({ kind: "local_fs", rootPath: root }, current.version, "fixture");
  }, 300_000);
  afterAll(async () => { await runner?.end(); await db?.cleanup(); if (root) await rm(root, { recursive: true, force: true }); });
  beforeEach(async () => {
    await resetArchiveTables(db.sql);
    await db.sql`TRUNCATE archive_runs, session_statistics_daily_batches CASCADE`;
    await db.sql`INSERT INTO session_statistics_daily_batches(day, aggregation_version, computed_at, source_max_event_id, ready)
      VALUES ('2026-01-01', ${SESSION_STATISTICS_DAILY_AGGREGATION_VERSION}, now(), 100, true)`;
  });
  async function seed(id: string) {
    await seedSession(db.sql, id);
    await db.sql`UPDATE sessions SET status='completed', updated_at='2026-01-01' WHERE session_id=${id}`;
  }
  async function run(overrides: Partial<typeof options> & { dryRun?: boolean; sessionIds?: string[] } = {}) {
    return runArchiveOnce(runner, settings, { ...options, ...overrides });
  }
  function normalize(rows: Awaited<ReturnType<typeof readEventStreamRaw>>) {
    return rows.map(row => ({ ...row, payload_text: row.payload_text === null ? null : JSON.parse(row.payload_text) }));
  }
  async function runRow() { return (await db.sql`SELECT status, error_code, summary FROM archive_runs ORDER BY id DESC LIMIT 1`)[0]!; }
  async function objectCount(path: string): Promise<number> {
    let total = 0;
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (entry.isDirectory()) total += await objectCount(join(path, entry.name));
      else if (entry.name !== ".soulstream-archive-root") total++;
    }
    return total;
  }
  it("archives all unprotected trace types while preserving skeleton, protected rows, facts and readable events", async () => {
    await seed("Normal"); await protectRows(db.sql, "Normal");
    await db.sql`INSERT INTO events(session_id,id,event_type,created_at) VALUES
      ('Normal',13,'tool_start','2026-01-01T00:00:00Z'),('Normal',14,'debug','2026-01-01T00:00:00Z')`;
    await db.sql`INSERT INTO session_statistics_facts(session_id,event_id,part_key,fact_kind,recorded_at,source_event_type,normalization_version,provider)
      SELECT session_id,id,'trace','tool_call',created_at,event_type,1,'fixture' FROM events WHERE session_id='Normal' AND id IN (13,14)`;
    await db.sql`SELECT process_event_search_outbox_batch(10000)`;
    const before = await readEventStreamRaw(db.sql, settings, "Normal");
    expect((await run()).status).toBe("succeeded");
    expect(await eventIds(db.sql, "Normal")).toEqual([1,2,3,4,7,10,11]);
    expect(await archiveStates(db.sql, "Normal")).toEqual(["committed"]);
    expect((await runRow()).status).toBe("succeeded");
    expect(normalize(await readEventStreamRaw(db.sql, settings, "Normal"))).toEqual(normalize(before));
    expect(await db.sql`SELECT id FROM events WHERE session_id='Normal' AND id IN (13,14)`).toHaveLength(0);
    const facts = await db.sql`SELECT event_id FROM session_statistics_facts WHERE session_id='Normal' ORDER BY event_id`;
    expect(facts.map(row => Number(row.event_id))).toEqual([1,2,3,4,5,6,7,8,9,10,11,12,13,14]);
  });
  it("excludes recent, active, persistent, open card, receipt, unfolded and unready facts sessions", async () => {
    const ids = ["Recent", "RecentEvent", "Active", "Persistent", "Card", "Resume", "Receipt", "Notice", "Unfolded", "Facts"];
    for (const id of ids) await seed(id);
    await db.sql`UPDATE sessions SET updated_at='2030-01-30' WHERE session_id='Recent'`;
    await db.sql`UPDATE events SET created_at='2030-01-30' WHERE session_id='RecentEvent' AND id=12`;
    await db.sql`UPDATE sessions SET status='running' WHERE session_id='Active'`;
    await db.sql`UPDATE sessions SET metadata='[{"type":"persistent_session","value":{"enabled":true}}]'::jsonb WHERE session_id='Persistent'`;
    await db.sql`INSERT INTO folders(id,name) VALUES ('fixture-folder','fixture')`;
    await db.sql`INSERT INTO cards(id,folder_id,position_key,title,status) VALUES ('fixture-card','fixture-folder','a','fixture','running')`;
    await db.sql`UPDATE sessions SET card_id='fixture-card' WHERE session_id='Card'`;
    await db.sql`INSERT INTO cards(id,folder_id,position_key,title,status,blocked_kind,assignee_kind,assignee_session_id,limit_resume_session_id)
      VALUES ('resume-card','fixture-folder','b','fixture','blocked','limit','session','Resume','Resume')`;
    await db.sql`INSERT INTO session_deliveries(delivery_id,relation_key,intent,source,target_session_id,payload_hash)
      VALUES ('fixture-delivery','fixture-relation','durable_next_turn','fixture','Notice','fixture-hash')`;
    await db.sql`INSERT INTO session_delivery_notification_outbox(delivery_id,target_session_id,payload,disposition,state)
      VALUES ('fixture-delivery','Notice','{}'::jsonb,'queued','pending')`;
    await db.sql`INSERT INTO event_ingress_receipts(node_id,stream_id,source_seq,session_id,payload_hash,event_id,created_at)
      VALUES ('fixture',gen_random_uuid(),1,'Receipt',${"a".repeat(64)},5,'2030-01-30T00:00:00Z')`;
    await db.sql`INSERT INTO events(session_id,id,event_type,created_at) VALUES ('Unfolded',13,'turn_summary','2026-01-01')`;
    await db.sql`UPDATE session_statistics_facts SET recorded_at='2026-01-02T00:00:00Z' WHERE session_id='Facts'`;
    const dry = await run({ dryRun: true });
    expect(dry.summary.candidateSessionIds).toEqual([]);
    expect(await db.sql`SELECT * FROM archive_runs`).toHaveLength(0);
    expect((await run()).status).toBe("succeeded");
    for (const id of ids) expect(await eventIds(db.sql, id)).toContain(5);
  });
  it("archives a session whose open receipts are older than the receipt retention window and keeps their events", async () => {
    await seed("AgedReceipt");
    await db.sql`INSERT INTO event_ingress_receipts(node_id,stream_id,source_seq,session_id,payload_hash,event_id,created_at)
      VALUES ('fixture',gen_random_uuid(),1,'AgedReceipt',${"a".repeat(64)},5,'2030-01-10T00:00:00Z')`;
    const result = await run();
    expect(result.status).toBe("succeeded");
    expect(result.summary.archived).toBe(1);
    expect(await archiveStates(db.sql, "AgedReceipt")).toEqual(["committed"]);
    expect(await eventIds(db.sql, "AgedReceipt")).toEqual([1, 2, 5, 7, 10, 11]);
    const thaw = createArchiveThawService({ sql: db.sql, settings });
    expect(await thaw.ensureThawed("AgedReceipt", { userKey: "fixture", waitMs: 10_000 }))
      .toEqual({ state: "ready", thawed: true });
    expect(await eventIds(db.sql, "AgedReceipt")).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });
  it("skips a session with an open receipt inside the receipt retention window", async () => {
    await seed("FreshReceipt");
    await db.sql`INSERT INTO event_ingress_receipts(node_id,stream_id,source_seq,session_id,payload_hash,event_id,created_at)
      VALUES ('fixture',gen_random_uuid(),1,'FreshReceipt',${"a".repeat(64)},5,'2030-01-29T00:00:00Z')`;
    const result = await run({ retentionDays: 1 });
    expect(result.status).toBe("succeeded");
    expect(result.summary.archived).toBe(0);
    expect(result.summary.skipped.pending_receipt).toBe(1);
    expect(await archiveStates(db.sql, "FreshReceipt")).toEqual([]);
    expect(await eventIds(db.sql, "FreshReceipt")).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });
  it("archives only the session ids passed to the run", async () => {
    await seed("PickA"); await seed("PickB"); await seed("Leave"); await seed("Fresh");
    await db.sql`UPDATE sessions SET updated_at='2030-01-30' WHERE session_id='Fresh'`;
    const result = await run({ sessionIds: ["PickA", "PickB", "Fresh", "missing"] });
    expect(result.status).toBe("succeeded");
    expect(result.summary.candidateSessionIds).toEqual(["PickA", "PickB"]);
    expect(result.summary.archived).toBe(2);
    expect(result.summary.skipped.retention).toBe(1);
    expect(result.summary.skipped.not_found).toBe(1);
    expect(await archiveStates(db.sql, "PickA")).toEqual(["committed"]);
    expect(await archiveStates(db.sql, "PickB")).toEqual(["committed"]);
    expect(await archiveStates(db.sql, "Leave")).toEqual([]);
    expect(await eventIds(db.sql, "Leave")).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });
  it("does not delete on unavailable or disabled storage", async () => {
    await seed("Probe");
    const actual = await settings.resolveActive();
    const failing = { ...settings, resolveActive: async () => ({ ...actual, store: { ...actual.store,
      put: async () => { throw new ArchiveStorageError("network", "fixture failure"); } } }) };
    expect(await runArchiveOnce(runner, failing, options)).toMatchObject({ status: "failed", errorCode: "storage_unavailable" });
    expect(await runRow()).toMatchObject({ status: "failed", error_code: "storage_unavailable" });
    expect(await eventIds(db.sql, "Probe")).toContain(5);
    const current = await settings.getSettings();
    await settings.updateSettings({ kind: "none" }, current.version, "fixture");
    try {
      expect(await run()).toMatchObject({ status: "skipped", errorCode: "storage_disabled" });
      expect(await runRow()).toMatchObject({ status: "skipped", error_code: "storage_disabled" });
      expect(await eventIds(db.sql, "Probe")).toContain(5);
    } finally {
      const disabled = await settings.getSettings();
      await settings.updateSettings({ kind: "local_fs", rootPath: root }, disabled.version, "fixture");
    }
  });
  it("stops on second session storage failure", async () => {
    await seed("First"); await seed("Second");
    const actual = await settings.resolveActive(); let puts = 0;
    const failing = { ...settings, resolveActive: async () => ({ ...actual, store: { ...actual.store,
      put: async (...args: Parameters<typeof actual.store.put>) => {
        puts++; if (puts === 3) throw new Error("fixture failure");
        return actual.store.put(...args);
      } } }) };
    expect(await runArchiveOnce(runner, failing, options)).toMatchObject({ status: "failed", errorCode: "storage_failed" });
    expect(await archiveStates(db.sql, "First")).toEqual(["committed"]);
    expect(await eventIds(db.sql, "Second")).toContain(5);
    expect(await runRow()).toMatchObject({ status: "failed", error_code: "storage_failed" });
  });
  it("skips invalid session data and archives the next session", async () => {
    await seed("Invalid_data"); await seed("Next_session");
    await db.sql`UPDATE sessions SET updated_at='2025-12-31' WHERE session_id='Invalid_data'`;
    await db.sql`UPDATE events SET payload='null'::jsonb WHERE session_id='Invalid_data' AND id=5`;
    await db.sql`SELECT process_event_search_outbox_batch(10000)`;
    const result = await run();
    expect(result.status).toBe("succeeded");
    expect(result.summary.skipped.unsupported_row).toBe(1);
    expect(await archiveStates(db.sql, "Next_session")).toEqual(["committed"]);
    expect(await eventIds(db.sql, "Invalid_data")).toContain(5);
  });
  it("leaves uploaded rows intact when an event appears after export and retries", async () => {
    await seed("Changed"); await exportSession(db.sql, settings, "Changed");
    const parts = await db.sql`SELECT first_event_id,last_event_id FROM session_event_archives WHERE session_id='Changed'`;
    const ranges = parts.map(p => ({ firstEventId: Number(p.first_event_id), lastEventId: Number(p.last_event_id) }));
    const count = (await selectTraceRows(db.sql, "Changed", ranges)).length;
    await db.sql`INSERT INTO events(session_id,id,event_type,created_at) VALUES ('Changed',13,'user_message','2026-01-01')`;
    expect(await cutoverArchiveSession(db.sql, "Changed", count)).toMatchObject({ committed: false });
    expect(await archiveStates(db.sql, "Changed")).toEqual(["uploaded"]);
    expect(await eventIds(db.sql, "Changed")).toContain(5);
    await db.sql`SELECT process_event_search_outbox_batch(10000)`;
    expect((await run()).status).toBe("succeeded");
    expect(await archiveStates(db.sql, "Changed")).toEqual(["committed"]);
  });
  it("runs only once concurrently and remains idempotent", async () => {
    await seed("Overlap");
    const actual = await settings.resolveActive(); let entered = false; let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const slow = { ...settings, resolveActive: async () => ({ ...actual, store: { ...actual.store,
      put: async (...args: Parameters<typeof actual.store.put>) => { entered = true; await gate; return actual.store.put(...args); } } }) };
    const second = postgres({ ...db.sql.options, max: 3 } as unknown as postgres.Options<{}>);
    try {
      const firstRun = runArchiveOnce(runner, slow, options);
      await waitFor(() => entered);
      expect((await runArchiveOnce(second, settings, options)).status).toBe("already_running");
      release(); expect((await firstRun).status).toBe("succeeded");
      const parts = await db.sql`SELECT * FROM session_event_archives`;
      const count = await objectCount(root);
      expect((await run()).summary.archived).toBe(0);
      expect(await db.sql`SELECT * FROM session_event_archives`).toEqual(parts);
      expect(await objectCount(root)).toBe(count);
    } finally { release(); await second.end(); }
  });
  it("reads archived history after copying the database to a fresh schema", async () => {
    await seed("Restore");
    const before = await readEventStreamRaw(db.sql, settings, "Restore");
    expect((await run()).status).toBe("succeeded");
    const fresh = await createFullSchemaPostgresHarness();
    try {
      await fresh.sql`INSERT INTO sessions(session_id,status) VALUES ('Restore','completed')`;
      const rows = await db.sql`SELECT to_jsonb(e) AS row FROM events e WHERE session_id='Restore' ORDER BY id`;
      for (const row of rows) await fresh.sql`INSERT INTO events SELECT * FROM jsonb_populate_record(NULL::events, ${fresh.sql.json(row.row)}::jsonb)`;
      const archives = await db.sql`SELECT to_jsonb(a) AS row FROM session_event_archives a WHERE session_id='Restore'`;
      for (const row of archives) await fresh.sql`INSERT INTO session_event_archives SELECT * FROM jsonb_populate_record(NULL::session_event_archives, ${fresh.sql.json(row.row)}::jsonb)`;
      const configs = await db.sql`SELECT to_jsonb(s) AS row FROM system_settings s WHERE setting_key='archive_storage'`;
      for (const row of configs) await fresh.sql`INSERT INTO system_settings SELECT * FROM jsonb_populate_record(NULL::system_settings, ${fresh.sql.json(row.row)}::jsonb)`;
      const freshSettings = createArchiveStorageSettings(async () => fresh.sql);
      expect(normalize(await readEventStreamRaw(fresh.sql, freshSettings, "Restore"))).toEqual(normalize(before));
    } finally { await fresh.cleanup(); }
  }, 60_000);
});
