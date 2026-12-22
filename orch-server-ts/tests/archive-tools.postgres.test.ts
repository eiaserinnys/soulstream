import { appendFile, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { registerArchiveRunRoutes } from "../src/admin/archive_run_routes.js";
import { ARCHIVE_MARKER } from "../src/archive/local_store.js";
import { createArchiveRunService } from "../src/archive/run_service.js";
import { createArchiveStorageSettings } from "../src/archive/settings.js";
import { verifyArchiveOnce } from "../src/archive/verify.js";
import type { SqlClient } from "../src/control_plane/control_plane_types.js";
import { SESSION_STATISTICS_DAILY_AGGREGATION_VERSION } from "../src/usage/session_statistics_daily_state.js";
import { runCompactDbCli } from "../scripts/archive-compact-db.js";
import { runListObjectsCli } from "../scripts/archive-list-objects.js";
import { runRehydrateCli } from "../scripts/archive-rehydrate.js";
import { runVerifyCli } from "../scripts/archive-verify.js";
import { createFullSchemaPostgresHarness, type FullSchemaPostgresHarness } from "./board_yjs_postgres_harness.js";
import { eventIds, prepareCommitted, resetArchiveTables } from "./helpers/archive-thaw-fixtures.js";

const internalSettings = { mode: "internal" as const, retentionDays: 10, runAt: "03:00" };
const offSettings = { mode: "off" as const, retentionDays: 10, runAt: "03:00" };
const keptEventIds = [1, 2, 3, 4, 7, 10, 11];

describe("archive tools", { timeout: 60_000 }, () => {
  let db: FullSchemaPostgresHarness;
  let runner: ReturnType<FullSchemaPostgresHarness["connect"]>;
  let root: string;
  let storage: ReturnType<typeof createArchiveStorageSettings>;
  let service: ReturnType<typeof createArchiveRunService>;
  let app: ReturnType<typeof Fastify>;

  beforeAll(async () => {
    db = await createFullSchemaPostgresHarness({ serialKey: "archive-run" });
    runner = postgres({ ...db.sql.options, max: 3 } as unknown as postgres.Options<{}>);
    root = await mkdtemp(join(tmpdir(), "archive-tools-"));
    storage = createArchiveStorageSettings(async () => db.sql);
    const current = await storage.getSettings();
    await storage.updateSettings({ kind: "local_fs", rootPath: root }, current.version, "fixture");
    service = createArchiveRunService({ sql: runner, storage, systemTimezone: () => "UTC" });
    app = Fastify();
    registerArchiveRunRoutes(app, {
      currentEmail: async () => "admin@example.test",
      isAdminEmail: async () => true,
      ...service,
    });
  }, 300_000);

  afterAll(async () => {
    await app?.close();
    await runner?.end({ timeout: 2 });
    await db?.cleanup();
    if (root) await rm(root, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await resetArchiveTables(db.sql);
    await db.sql`TRUNCATE archive_runs, archive_deletion_outbox, session_statistics_daily_batches CASCADE`;
    await db.sql`DELETE FROM system_settings WHERE setting_key='archive_run'`;
    for (const entry of await readdir(root)) {
      if (entry !== ARCHIVE_MARKER) await rm(join(root, entry), { recursive: true, force: true });
    }
    await db.sql`INSERT INTO session_statistics_daily_batches(day, aggregation_version, computed_at, source_max_event_id, ready)
      VALUES ('2026-01-01', ${SESSION_STATISTICS_DAILY_AGGREGATION_VERSION}, now(), 100, true)`;
  }, 60_000);

  async function setRunSettings(value: typeof internalSettings | typeof offSettings): Promise<void> {
    const current = await service.getSettings();
    await service.updateSettings(value, current.version, "fixture");
  }

  async function archiveCount(sessionId: string): Promise<number> {
    const [row] = await db.sql`SELECT count(*)::int AS count FROM session_event_archives WHERE session_id=${sessionId}`;
    return Number(row!.count);
  }

  async function waitForVerifyRow(): Promise<{ kind: string; status: string }> {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const [row] = await db.sql`SELECT kind, status FROM archive_runs WHERE kind='verify' ORDER BY id DESC LIMIT 1`;
      if (row && row.status !== "running") {
        const lock = await runner.reserve();
        try {
          const [probe] = await lock`SELECT pg_try_advisory_lock(hashtextextended('soulstream_archive_verify', 0)) AS locked`;
          if (probe?.locked) {
            await lock`SELECT pg_advisory_unlock(hashtextextended('soulstream_archive_verify', 0))`;
            return row as { kind: string; status: string };
          }
        } finally {
          lock.release();
        }
      }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error("verify run did not finish");
  }

  it("verifies objects and reports missing or resized objects without changing metadata", async () => {
    await prepareCommitted(db.sql, storage, "Intact");
    const intact = await verifyArchiveOnce(runner, storage, { trigger: "cli" });
    expect(intact.status).toBe("succeeded");
    expect(intact.summary.checked).toBe(1);
    expect(intact.summary.hashChecked).toBeGreaterThanOrEqual(1);
    const [verification] = await db.sql`SELECT kind, status, summary FROM archive_runs ORDER BY id DESC LIMIT 1`;
    expect(verification!.kind).toBe("verify");
    expect(verification!.status).toBe("succeeded");
    expect(Number((verification!.summary as { hashChecked: number }).hashChecked)).toBeGreaterThanOrEqual(1);

    await prepareCommitted(db.sql, storage, "Missing");
    await prepareCommitted(db.sql, storage, "Resized");
    const objects = await db.sql`SELECT session_id, object_key FROM session_event_archives
      WHERE session_id IN ('Missing','Resized') ORDER BY session_id`;
    const missing = objects.find(row => row.session_id === "Missing")!;
    const resized = objects.find(row => row.session_id === "Resized")!;
    await rm(join(root, String(missing.object_key)));
    await appendFile(join(root, String(resized.object_key)), Buffer.from([0]));
    const before = await db.sql`SELECT * FROM session_event_archives ORDER BY session_id, part_seq`;
    const failed = await verifyArchiveOnce(runner, storage, { trigger: "cli" });
    expect(failed.status).toBe("failed");
    expect(failed.errorCode).toBe("archive_mismatch");
    expect(failed.summary.missing).toBe(1);
    expect(failed.summary.sizeMismatch).toBe(1);
    expect(await db.sql`SELECT * FROM session_event_archives ORDER BY session_id, part_seq`).toEqual(before);
  });

  it("fails verification when the archive store is unavailable", async () => {
    await prepareCommitted(db.sql, storage, "Unavailable");
    await rm(join(root, ARCHIVE_MARKER));
    try {
      const result = await verifyArchiveOnce(runner, storage, { trigger: "cli" });
      expect(result.status).toBe("failed");
      expect(result.errorCode).toBe("storage_unavailable");
      expect(result.summary.storageErrors).toBeGreaterThanOrEqual(1);
    } finally {
      await writeFile(join(root, ARCHIVE_MARKER), "");
    }
    expect(await archiveCount("Unavailable")).toBe(1);
  });

  it("starts a verification from the admin API and maps CLI outcomes to exit codes", async () => {
    await prepareCommitted(db.sql, storage, "Api");
    const refused = await app.inject({ method: "POST", url: "/api/admin/archive/verify", payload: {} });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().detail.error.code).toBe("archive_run_off");

    await setRunSettings(internalSettings);
    const started = await app.inject({ method: "POST", url: "/api/admin/archive/verify", payload: {} });
    expect(started.statusCode).toBe(202);
    expect((await waitForVerifyRow()).kind).toBe("verify");

    expect((await runVerifyCli(runner, [])).exitCode).toBe(0);

    const [object] = await db.sql`SELECT object_key FROM session_event_archives WHERE session_id='Api'`;
    await appendFile(join(root, String(object!.object_key)), Buffer.from([0]));
    expect((await runVerifyCli(runner, [])).exitCode).toBe(1);
    expect((await runVerifyCli(runner, ["--sample", "many"])).exitCode).toBe(2);
  }, 30_000);

  it("rehydrates committed archives into the database and queues object deletion", async () => {
    await prepareCommitted(db.sql, storage, "Hydrate");
    expect(await eventIds(db.sql, "Hydrate")).toEqual(keptEventIds);
    await setRunSettings(internalSettings);
    const refused = await runRehydrateCli(runner, []);
    expect(refused.exitCode).toBe(2);
    expect(await archiveCount("Hydrate")).toBe(1);

    await setRunSettings(offSettings);
    const dry = await runRehydrateCli(runner, ["--dry-run"]);
    expect(dry.exitCode).toBe(0);
    expect(dry.sessions).toBe(1);
    expect(dry.parts).toBe(1);
    expect(dry.compressedBytes).toBeGreaterThan(0);
    expect(dry.requiredBytes).toBeGreaterThan(0);
    expect(await eventIds(db.sql, "Hydrate")).toEqual(keptEventIds);
    expect(await archiveCount("Hydrate")).toBe(1);

    const done = await runRehydrateCli(runner, []);
    expect(done.exitCode).toBe(0);
    expect(done.processedSessions).toBe(1);
    expect(done.restoredRows).toBe(12);
    expect(await eventIds(db.sql, "Hydrate")).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(await archiveCount("Hydrate")).toBe(0);
    const [queued] = await db.sql`SELECT count(*)::int AS count FROM archive_deletion_outbox WHERE session_id='Hydrate'`;
    expect(queued!.count).toBe(1);
  });

  it("stops rehydration when the archive store is unavailable", async () => {
    await prepareCommitted(db.sql, storage, "Broken");
    await rm(join(root, ARCHIVE_MARKER));
    try {
      const outcome = await runRehydrateCli(runner, []);
      expect(outcome.exitCode).toBe(1);
    } finally {
      await writeFile(join(root, ARCHIVE_MARKER), "");
    }
    expect(await archiveCount("Broken")).toBe(1);
    expect(await eventIds(db.sql, "Broken")).toEqual(keptEventIds);
  });

  it("only prints sizes without --yes and vacuums the archive tables with --yes", async () => {
    const preview = await runCompactDbCli(db.sql, []);
    expect(preview.exitCode).toBe(0);
    expect(preview.warning).toBeTruthy();
    expect(preview.tables.map(table => table.name)).toEqual([
      "events", "event_ingress_receipts", "session_statistics_facts", "event_search_postings", "event_search_documents",
    ]);
    for (const table of preview.tables) {
      expect(table.beforeBytes).toBeGreaterThanOrEqual(0);
      expect(table.afterBytes).toBeUndefined();
    }

    const applied = await runCompactDbCli(db.sql, ["--yes"]);
    expect(applied.exitCode).toBe(0);
    for (const table of applied.tables) {
      expect(typeof table.afterBytes).toBe("number");
      expect(table.afterBytes).toBeGreaterThanOrEqual(0);
    }
  });

  it("prunes orphaned search index rows and keeps indexing after compaction", async () => {
    await db.sql`INSERT INTO sessions(session_id, status) VALUES ('compact-search', 'idle')`;
    await db.sql`INSERT INTO events(session_id, id, event_type, searchable_text) VALUES
      ('compact-search', 1, 'user_message', 'alpha keeper'),
      ('compact-search', 2, 'tool_result', 'beta dropped'),
      ('compact-search', 3, 'tool_result', 'gamma keeper')`;
    await db.sql`SELECT process_event_search_outbox_batch(10000)`;

    const keptDocuments = await db.sql`
      SELECT session_key, event_id, doc_len, event_type_id, created_at::text AS created_at
      FROM event_search_documents WHERE event_id IN (1, 3) ORDER BY event_id`;
    const keptPostings = await db.sql`
      SELECT session_key, event_id, term_id, term_freq
      FROM event_search_postings WHERE event_id IN (1, 3) ORDER BY event_id, term_id`;
    expect(keptDocuments).toHaveLength(2);
    expect(keptPostings.length).toBeGreaterThan(0);

    await db.sql.begin(async tx => {
      await tx`SET LOCAL soulstream.skip_event_search_index = 'on'`;
      await tx`DELETE FROM events WHERE session_id='compact-search' AND id=2`;
    });
    expect(await db.sql`SELECT event_id FROM event_search_documents WHERE event_id=2`).toHaveLength(1);

    const outcome = await runCompactDbCli(db.sql, ["--yes"]);
    expect(outcome.exitCode).toBe(0);
    expect(outcome.removedSearchDocuments).toBe(1);
    expect(await db.sql`SELECT event_id FROM event_search_documents WHERE event_id=2`).toHaveLength(0);
    expect(await db.sql`SELECT event_id FROM event_search_postings WHERE event_id=2`).toHaveLength(0);
    expect(await db.sql`
      SELECT session_key, event_id, doc_len, event_type_id, created_at::text AS created_at
      FROM event_search_documents ORDER BY event_id`).toEqual(keptDocuments);
    expect(await db.sql`
      SELECT session_key, event_id, term_id, term_freq
      FROM event_search_postings ORDER BY event_id, term_id`).toEqual(keptPostings);

    const frequencies = await db.sql`
      SELECT term, document_count::int AS document_count
      FROM event_search_term_document_frequency ORDER BY term COLLATE "C"`;
    expect(frequencies).toEqual(await db.sql`
      SELECT dictionary.term, COUNT(*)::int AS document_count
      FROM event_search_postings posting
      JOIN event_search_dictionary dictionary USING (term_id)
      GROUP BY dictionary.term
      ORDER BY dictionary.term COLLATE "C"`);
    expect(frequencies.map(row => row.term)).not.toContain("beta");
    expect(frequencies.map(row => row.term)).not.toContain("dropped");
    expect(frequencies).toContainEqual({ term: "keeper", document_count: 2 });

    const [corpus] = await db.sql`
      SELECT total_docs::int AS total_docs, total_doc_len::int AS total_doc_len
      FROM event_search_corpus_stats WHERE id = TRUE`;
    const [documentSums] = await db.sql`
      SELECT COUNT(*)::int AS total_docs, COALESCE(SUM(doc_len), 0)::int AS total_doc_len
      FROM event_search_documents`;
    expect(corpus).toEqual(documentSums);
    expect(corpus).toEqual({ total_docs: 2, total_doc_len: expect.any(Number) });

    await db.sql`INSERT INTO events(session_id, id, event_type, searchable_text)
      VALUES ('compact-search', 4, 'user_message', 'delta newcomer')`;
    await db.sql`SELECT process_event_search_outbox_batch(10000)`;
    expect(await db.sql`
      SELECT session_id, id FROM event_search('newcomer', ARRAY['compact-search']::text[])`)
      .toEqual([{ session_id: "compact-search", id: 4 }]);
  });

  it("refuses to compact when the current role does not own the target tables", async () => {
    await db.sql`INSERT INTO sessions(session_id, status) VALUES ('compact-owner', 'idle')`;
    await db.sql`INSERT INTO events(session_id, id, event_type, searchable_text) VALUES
      ('compact-owner', 1, 'user_message', 'kept text'),
      ('compact-owner', 2, 'tool_result', 'orphan')`;
    await db.sql`SELECT process_event_search_outbox_batch(10000)`;
    await db.sql.begin(async tx => {
      await tx`SET LOCAL soulstream.skip_event_search_index = 'on'`;
      await tx`DELETE FROM events WHERE session_id='compact-owner' AND id=2`;
    });

    const [schema] = await db.sql`SELECT current_schema() AS name`;
    await db.sql`GRANT USAGE ON SCHEMA ${db.sql(String(schema!.name))} TO ${db.sql("pg_database_owner")}`;
    const outcome = await db.sql.begin(async tx => {
      await tx`SET LOCAL ROLE pg_database_owner`;
      return await runCompactDbCli(tx as unknown as SqlClient, ["--yes"]);
    });
    expect(outcome.exitCode).toBe(1);
    expect(outcome.errorCode).toBe("not_table_owner");
    expect(await db.sql`SELECT event_id FROM event_search_documents ORDER BY event_id`)
      .toEqual([{ event_id: 1 }, { event_id: 2 }]);
    expect(await db.sql`SELECT count(*)::int AS count FROM event_search_postings WHERE event_id=2`)
      .toEqual([{ count: 1 }]);
  });

  it("lists every archive row as one JSON line", async () => {
    await prepareCommitted(db.sql, storage, "ListA");
    await prepareCommitted(db.sql, storage, "ListB");
    const outcome = await runListObjectsCli(db.sql, []);
    expect(outcome.exitCode).toBe(0);
    expect(outcome.lines).toHaveLength(2);
    const rows = outcome.lines.map(line => JSON.parse(line));
    expect(rows.map((row: { sessionId: string }) => row.sessionId).sort()).toEqual(["ListA", "ListB"]);
    for (const row of rows) {
      expect(row.objectKey).toContain("events/v1/");
      expect(row.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(row.state).toBe("committed");
      expect(row.partSeq).toBe(0);
      expect(row.backendId).toBeTruthy();
      expect(row.compressedBytes).toBeGreaterThan(0);
    }
  });
});
