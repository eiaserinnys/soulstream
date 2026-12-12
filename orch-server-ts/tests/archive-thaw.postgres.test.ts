import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createArchiveThawService, refreezeSession, refreezeThawedSessions, TRACE_EVENT_TYPES } from "../src/archive/index.js";
import { createArchiveStorageSettings } from "../src/archive/settings.js";
import { createFullSchemaPostgresHarness, type FullSchemaPostgresHarness } from "./board_yjs_postgres_harness.js";
import {
  DELETED_TRACE_IDS, KEPT_EVENT_IDS, PROTECTED_TRACE_IDS, archiveStates, eventIds, prepareCommitted,
  preparePerfCommitted, prepareThawed, resetArchiveTables, searchSnapshot, seedPerfSession, sleep, snapshot, waitFor,
} from "./helpers/archive-thaw-fixtures.js";

describe("archive thaw", () => {
  let db: FullSchemaPostgresHarness;
  let root: string;
  let settings: ReturnType<typeof createArchiveStorageSettings>;
  beforeAll(async () => {
    db = await createFullSchemaPostgresHarness();
    root = await mkdtemp(join(tmpdir(), "archive-thaw-"));
    settings = createArchiveStorageSettings(async () => db.sql);
    const current = await settings.getSettings();
    await settings.updateSettings({ kind: "local_fs", rootPath: root }, current.version, "test");
  }, 60_000);
  beforeEach(async () => { await resetArchiveTables(db.sql); });
  afterAll(async () => { await db?.cleanup(); if (root) await rm(root, { recursive: true, force: true }); });

  it("thaws a committed session without touching rows, timestamps, or search state", async () => {
    const id = "Thaw_main";
    const before = await prepareCommitted(db.sql, settings, id);
    const search = await searchSnapshot(db.sql);
    const service = createArchiveThawService({ sql: db.sql, settings });
    await expect(service.ensureThawed(id, { userKey: "u1", waitMs: 10_000 })).resolves.toEqual({ state: "ready", thawed: true });
    expect(await snapshot(db.sql, id)).toEqual(before);
    expect(await searchSnapshot(db.sql)).toEqual(search);
    expect(await archiveStates(db.sql, id)).toEqual(["thawed"]);
  });

  it("keeps trace rows referenced by cards, receipts, and kept children", async () => {
    const id = "Thaw_protect";
    await prepareCommitted(db.sql, settings, id);
    const ids = await eventIds(db.sql, id);
    expect(ids).toEqual(KEPT_EVENT_IDS);
    for (const protectedId of PROTECTED_TRACE_IDS) expect(ids).toContain(protectedId);
    for (const deletedId of DELETED_TRACE_IDS) expect(ids).not.toContain(deletedId);
  });

  it("shares one restore across concurrent calls on the same session", async () => {
    const id = "Thaw_flight";
    await prepareCommitted(db.sql, settings, id);
    let gets = 0;
    const counting = {
      ...settings,
      resolve: async (backendId: string) => {
        const store = await settings.resolve(backendId);
        return { ...store, get: async (key: string) => { gets += 1; return store.get(key); } };
      },
    };
    const service = createArchiveThawService({ sql: db.sql, settings: counting });
    const results = await Promise.all(Array.from({ length: 5 }, () => service.ensureThawed(id, { userKey: "u1", waitMs: 10_000 })));
    expect(results).toEqual(Array.from({ length: 5 }, () => ({ state: "ready", thawed: true })));
    const [parts] = await db.sql`SELECT count(*)::int AS count FROM session_event_archives WHERE session_id=${id}`;
    expect(gets).toBe(Number(parts!.count));
  });

  it("limits concurrent restores globally and per user", async () => {
    const ids = ["Thaw_g1", "Thaw_g2", "Thaw_g3", "Thaw_g4", "Thaw_g5"];
    for (const id of ids) await prepareCommitted(db.sql, settings, id);
    const started: string[] = [];
    const gates = new Map<string, () => void>();
    const gated = {
      ...settings,
      resolve: async (backendId: string) => {
        const store = await settings.resolve(backendId);
        return {
          ...store,
          get: async (key: string) => {
            const sessionId = ids.find((candidate) => key.includes(`/${candidate}/`));
            if (!sessionId) throw new Error(`unknown archive key ${key}`);
            started.push(sessionId);
            await new Promise<void>((resolve) => gates.set(sessionId, resolve));
            gates.delete(sessionId);
            return store.get(key);
          },
        };
      },
    };
    const service = createArchiveThawService({ sql: db.sql, settings: gated });
    const run = (id: string, userKey: string) => service.ensureThawed(id, { userKey, waitMs: 30_000 });
    const settle = async (promises: Promise<unknown>[]) => {
      const all = Promise.all(promises).catch(() => undefined);
      let finished = false;
      void all.then(() => { finished = true; });
      while (!finished) {
        for (const release of [...gates.values()]) release();
        gates.clear();
        await sleep(15);
      }
      await all;
    };
    const perUser = [run(ids[0]!, "same-user"), run(ids[1]!, "same-user")];
    try {
      await waitFor(() => started.includes(ids[0]!));
      await sleep(100);
      expect(started).not.toContain(ids[1]!);
      gates.get(ids[0]!)!();
      await waitFor(() => started.includes(ids[1]!));
      gates.get(ids[1]!)!();
      expect((await Promise.all(perUser)).every((result) => result.state === "ready")).toBe(true);
    } finally {
      await settle(perUser);
    }
    started.length = 0;
    const global = [run(ids[2]!, "user-a"), run(ids[3]!, "user-b"), run(ids[4]!, "user-c")];
    try {
      await waitFor(() => started.length >= 2);
      await sleep(150);
      expect(started.length).toBe(2);
      gates.get(started[0]!)!();
      await waitFor(() => started.length === 3);
      for (const release of [...gates.values()]) release();
      gates.clear();
      expect((await Promise.all(global)).every((result) => result.state === "ready")).toBe(true);
    } finally {
      await settle(global);
    }
  });

  it("reports unavailable without writing when stored bytes are corrupt", async () => {
    const id = "Thaw_corrupt";
    await prepareCommitted(db.sql, settings, id);
    const [part] = await db.sql`SELECT object_key FROM session_event_archives WHERE session_id=${id}`;
    await writeFile(join(root, String(part!.object_key)), "corrupt");
    const kept = await eventIds(db.sql, id);
    const service = createArchiveThawService({ sql: db.sql, settings });
    const result = await service.ensureThawed(id, { userKey: "u1", waitMs: 10_000 });
    expect(result.state).toBe("unavailable");
    if (result.state === "unavailable") expect(result.reason).toMatch(/^(hash_mismatch|size_mismatch)$/);
    expect(await eventIds(db.sql, id)).toEqual(kept);
    expect(await archiveStates(db.sql, id)).toEqual(["committed"]);
  });

  it("returns thawing when the wait expires and ready after completion", async () => {
    const id = "Thaw_wait";
    await prepareCommitted(db.sql, settings, id);
    const slow = {
      ...settings,
      resolve: async (backendId: string) => {
        const store = await settings.resolve(backendId);
        return { ...store, get: async (key: string) => { await sleep(250); return store.get(key); } };
      },
    };
    const service = createArchiveThawService({ sql: db.sql, settings: slow });
    await expect(service.ensureThawed(id, { userKey: "u1", waitMs: 20 })).resolves.toEqual({ state: "thawing" });
    const completed = await service.ensureThawed(id, { userKey: "u1", waitMs: 10_000 });
    expect(completed.state).toBe("ready");
    expect(await archiveStates(db.sql, id)).toEqual(["thawed"]);
  });

  it("refreezes idle thawed sessions and protects recent and running ones", async () => {
    const service = createArchiveThawService({ sql: db.sql, settings });
    const cold = "Thaw_cold";
    const before = await prepareThawed(db.sql, settings, service, cold);
    await db.sql`UPDATE session_event_archives SET last_accessed_at = now() - interval '8 days' WHERE session_id=${cold}`;
    const hot = "Thaw_hot";
    await prepareThawed(db.sql, settings, service, hot);
    const running = "Thaw_running";
    await prepareThawed(db.sql, settings, service, running);
    await db.sql`UPDATE sessions SET status='running' WHERE session_id=${running}`;
    await db.sql`UPDATE session_event_archives SET last_accessed_at = now() - interval '8 days' WHERE session_id=${running}`;
    const search = await searchSnapshot(db.sql);
    const result = await refreezeThawedSessions(db.sql, {});
    expect(result.refrozen).toBe(1);
    expect(result.skipped).toBeGreaterThanOrEqual(1);
    expect(await archiveStates(db.sql, cold)).toEqual(["committed"]);
    expect(await archiveStates(db.sql, hot)).toEqual(["thawed"]);
    expect(await archiveStates(db.sql, running)).toEqual(["thawed"]);
    expect(await eventIds(db.sql, cold)).toEqual(KEPT_EVENT_IDS);
    expect(await searchSnapshot(db.sql)).toEqual(search);
    await service.ensureThawed(cold, { userKey: "u1", waitMs: 10_000 });
    expect(await snapshot(db.sql, cold)).toEqual(before);
    expect(await searchSnapshot(db.sql)).toEqual(search);
  });

  it("refreezes the oldest thawed session first when the residency limit is exceeded", async () => {
    const service = createArchiveThawService({ sql: db.sql, settings });
    const old = "Thaw_old";
    const newer = "Thaw_newer";
    await prepareThawed(db.sql, settings, service, old);
    await prepareThawed(db.sql, settings, service, newer);
    await db.sql`UPDATE session_event_archives SET last_accessed_at = now() - interval '3 days' WHERE session_id=${old}`;
    await db.sql`UPDATE session_event_archives SET last_accessed_at = now() - interval '2 days' WHERE session_id=${newer}`;
    const [counted] = await db.sql`SELECT count(*)::int AS count FROM events
      WHERE session_id=${old} AND event_type = ANY(${db.sql.array([...TRACE_EVENT_TYPES])}::text[])`;
    const result = await refreezeThawedSessions(db.sql, { maxRows: Number(counted!.count), maxBytes: 10 ** 12 });
    expect(result.refrozen).toBe(1);
    expect(await archiveStates(db.sql, old)).toEqual(["committed"]);
    expect(await archiveStates(db.sql, newer)).toEqual(["thawed"]);
  });

  it("meets the thaw performance gates", async () => {
    const service = createArchiveThawService({ sql: db.sql, settings });
    const fiveK = "Thaw_perf_5k";
    const fiftyK = "Thaw_perf_50k";
    await seedPerfSession(db.sql, fiveK, 5_000);
    await seedPerfSession(db.sql, fiftyK, 50_000);
    await preparePerfCommitted(db.sql, settings, fiveK);
    await preparePerfCommitted(db.sql, settings, fiftyK);
    const timings: number[] = [];
    for (let index = 0; index < 10; index += 1) {
      await refreezeSession(db.sql, fiveK, { now: new Date(Date.now() + 20 * 60_000) });
      const start = Date.now();
      const result = await service.ensureThawed(fiveK, { userKey: "perf", waitMs: 120_000 });
      timings.push(Date.now() - start);
      expect(result).toEqual({ state: "ready", thawed: true });
    }
    const start = Date.now();
    const result = await service.ensureThawed(fiftyK, { userKey: "perf", waitMs: 120_000 });
    const max50k = Date.now() - start;
    expect(result).toEqual({ state: "ready", thawed: true });
    timings.sort((left, right) => left - right);
    const p95 = timings[Math.ceil(0.95 * timings.length) - 1]!;
    console.log(`thaw gate: p95_5k_ms=${p95} max_50k_ms=${max50k}`);
    expect(p95).toBeLessThanOrEqual(3_000);
    expect(max50k).toBeLessThanOrEqual(60_000);
  }, 900_000);
});
