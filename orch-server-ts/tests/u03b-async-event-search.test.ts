import { readFile } from "node:fs/promises";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  canonicalSchemaPath,
  loadMigrationManifest,
  migrationSha256,
} from "../../packages/db-schema/scripts/migration-contract.mjs";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { EventSearchOutboxWorker } from "../src/search/event_search_outbox_worker.js";
import { TurnSummaryCatchUpRepository } from "../src/turn-summary/turn_summary_catch_up_repository.js";

const MIGRATION_ID = "003_u03b_async_event_search_outbox.sql";

const flatten = (sql: string) => sql.replace(/\s+/g, " ").trim();

describe("U03b async event search schema", () => {
  it("registers the migration and moves search indexing behind the outbox", async () => {
    const migrations = await loadMigrationManifest();
    const migration = migrations.find((entry) => entry.id === MIGRATION_ID);
    const schema = flatten(await readFile(canonicalSchemaPath, "utf8"));

    expect(migration?.ordinal).toBe(3);
    expect(migration!.sha256).toBe(migrationSha256(migration!.sql));
    expect(flatten(migration!.sql)).toContain("DROP INDEX IF EXISTS idx_board_items_folder;");
    expect(schema).not.toMatch(/idx_board_items_folder ON/);
    expect(schema).toContain(
      "CREATE INDEX IF NOT EXISTS idx_board_items_folder_position ON board_items (folder_id, y, x);",
    );
    for (const sql of [schema, flatten(migration!.sql)]) {
      const outbox = /CREATE TABLE IF NOT EXISTS event_search_outbox \((.*?)\);/.exec(sql)?.[1];
      expect(outbox).toContain("op TEXT NOT NULL CHECK (op IN ('upsert', 'delete'))");
      expect(outbox).not.toContain("REFERENCES");
      expect(sql).toContain("CREATE OR REPLACE FUNCTION process_event_search_outbox_batch(");
    }
  });
});

describe("EventSearchOutboxWorker", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  function createWorker(results: Array<number | Error | Promise<number>>) {
    const calls: Array<{ statement: string; values: unknown[] }> = [];
    const sql = (async (strings: TemplateStringsArray, ...values: unknown[]) => {
      calls.push({ statement: strings.join("?"), values });
      const next = results.shift() ?? 0;
      if (next instanceof Error) throw next;
      return [{ processed: await next }];
    }) as unknown as LivePostgresSql;
    const warn = vi.fn();
    const worker = new EventSearchOutboxWorker({
      resolveSql: async () => sql, warn, intervalMs: 1_000, batchSize: 2,
    });
    return { worker, calls, warn };
  }

  it("drains on start, on poke and periodically, continuing while a batch is full", async () => {
    const { worker, calls } = createWorker([2, 2, 1]);
    worker.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(3);
    expect(calls[0]).toEqual({
      statement: "SELECT process_event_search_outbox_batch(?) AS processed",
      values: [2],
    });

    worker.poke();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(4);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toHaveLength(5);
    worker.stop();
  });

  it("runs once more right after a poke that arrives during a batch, never concurrently", async () => {
    let finish!: (processed: number) => void;
    const { worker, calls } = createWorker([new Promise<number>((resolve) => { finish = resolve; })]);
    worker.start();
    await vi.advanceTimersByTimeAsync(0);
    worker.poke();
    worker.poke();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(calls).toHaveLength(1);

    finish(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(2);
    worker.stop();
  });

  it("backs off up to thirty seconds while failing and recovers", async () => {
    const failures = Array.from({ length: 7 }, () => new Error("database down"));
    const { worker, calls, warn } = createWorker([...failures]);
    worker.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("database down"));

    for (const delay of [2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000]) {
      const before = calls.length;
      worker.poke();
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(calls).toHaveLength(before);
      await vi.advanceTimersByTimeAsync(1);
      expect(calls).toHaveLength(before + 1);
    }
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toHaveLength(9);
    worker.stop();
  });

  it("waits for the running batch on drain and runs nothing after stop", async () => {
    let finish!: (processed: number) => void;
    const { worker, calls } = createWorker([new Promise<number>((resolve) => { finish = resolve; })]);
    worker.start();
    await vi.advanceTimersByTimeAsync(0);
    worker.stop();
    let drained = false;
    const drain = worker.drain().then(() => { drained = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(drained).toBe(false);

    finish(2);
    await drain;
    worker.poke();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toHaveLength(1);
  });
});

describe("TurnSummaryCatchUpRepository", () => {
  it("looks up the previous complete event once per candidate and keeps filters and mapping", async () => {
    let statement = "";
    let values: unknown[] = [];
    const sql = (async (strings: TemplateStringsArray, ...args: unknown[]) => {
      statement = flatten(strings.join("?"));
      values = args;
      return [
        { session_id: "s-1", node_id: "node-a", id: "20" },
        { session_id: "s-2", node_id: null, id: 30 },
      ];
    }) as unknown as LivePostgresSql;
    const since = new Date("2026-11-18T00:00:00Z");
    const olderThan = new Date("2026-11-20T00:00:00Z");

    const candidates = await new TurnSummaryCatchUpRepository({ resolveSql: async () => sql })
      .listCatchUpCandidates({
        since,
        olderThan,
        excludedFolderIds: ["folder-x"],
        excludedTurns: [{ sessionId: "s-3", completeEventId: 7 }],
        limit: 5,
      });

    expect(candidates).toEqual([{ sessionId: "s-1", nodeId: "node-a", completeEventId: 20 }]);
    expect(values).toEqual([false, since, olderThan, ["s-3"], [7], ["folder-x"], 5]);
    expect(statement).toContain(
      "LEFT JOIN LATERAL ( SELECT p.id AS prev_complete_id FROM events p "
      + "WHERE p.session_id = c.session_id AND p.event_type = 'complete' AND p.id < c.id "
      + "ORDER BY p.id DESC LIMIT 1 ) prev ON TRUE",
    );
    expect(statement).toContain("t.parent_event_id > COALESCE(prev.prev_complete_id, 0)");
    expect(statement).not.toContain("max(p.id)");
  });
});
