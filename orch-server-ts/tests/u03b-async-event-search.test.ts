import { readFile } from "node:fs/promises";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  canonicalSchemaPath,
  loadMigrationManifest,
  migrationSha256,
} from "../../packages/db-schema/scripts/migration-contract.mjs";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { EventSearchOutboxWorker } from "../src/search/event_search_outbox_worker.js";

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

  function createWorker(
    results: Array<number | Error | Promise<number>>,
    batchSize: number | null = 2,
  ) {
    const calls: Array<{ statement: string; values: unknown[] }> = [];
    const sql = (async (strings: TemplateStringsArray, ...values: unknown[]) => {
      calls.push({ statement: strings.join("?"), values });
      const next = results.shift() ?? 0;
      if (next instanceof Error) throw next;
      return [{ processed: await next }];
    }) as unknown as LivePostgresSql;
    const warn = vi.fn();
    const worker = new EventSearchOutboxWorker({
      resolveSql: async () => sql, warn, intervalMs: 1_000,
      ...(batchSize === null ? {} : { batchSize }),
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

  it("asks for a hundred rows when no batch size is given", async () => {
    const { worker, calls } = createWorker([0], null);
    worker.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.map((call) => call.values)).toEqual([[100]]);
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
