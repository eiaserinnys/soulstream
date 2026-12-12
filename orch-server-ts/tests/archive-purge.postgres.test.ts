import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createArchiveStorageSettings } from "../src/archive/settings.js";
import { exportSession, purgeArchiveDeletions } from "../src/archive/index.js";
import { createFullSchemaPostgresHarness, type FullSchemaPostgresHarness } from "./board_yjs_postgres_harness.js";

describe("archive deletion purge", () => {
  let db: FullSchemaPostgresHarness;
  let root: string;
  let settings: ReturnType<typeof createArchiveStorageSettings>;
  beforeAll(async () => {
    db = await createFullSchemaPostgresHarness();
    root = await mkdtemp(join(tmpdir(), "archive-purge-"));
    settings = createArchiveStorageSettings(async () => db.sql);
    const current = await settings.getSettings();
    await settings.updateSettings({ kind: "local_fs", rootPath: root }, current.version, "test");
  }, 60_000);
  afterAll(async () => { await db?.cleanup(); if (root) await rm(root, { recursive: true, force: true }); });

  async function seedAndExport(sessionId: string) {
    await db.sql`INSERT INTO sessions(session_id) VALUES (${sessionId})`;
    await db.sql`INSERT INTO events(session_id, id, event_type) VALUES (${sessionId}, 1, 'message')`;
    await exportSession(db.sql, settings, sessionId);
    return await db.sql`SELECT backend_id, object_key FROM session_event_archives WHERE session_id=${sessionId} ORDER BY part_seq`;
  }
  async function objectExists(backendId: string, objectKey: string) {
    return await (await settings.resolve(backendId)).head(objectKey) !== null;
  }
  async function due(sessionId: string) {
    return await db.sql`SELECT id, object_key, delete_after, attempts, last_error FROM archive_deletion_outbox WHERE session_id=${sessionId} ORDER BY id`;
  }

  it("keeps objects inside the seven day grace period after the session is deleted", async () => {
    await db.sql`DELETE FROM archive_deletion_outbox`;
    const parts = await seedAndExport("Purge_grace");
    await db.sql`SELECT session_delete('Purge_grace')`;
    const queued = await db.sql`SELECT abs(extract(epoch FROM (delete_after - now() - interval '7 days'))) < 60 AS due_in_seven_days
      FROM archive_deletion_outbox WHERE session_id='Purge_grace'`;
    expect(queued).toHaveLength(parts.length);
    expect(queued.every(row => row.due_in_seven_days)).toBe(true);
    const result = await purgeArchiveDeletions(db.sql, settings, { now: new Date(), batchSize: 100 });
    expect(result).toEqual({ deleted: 0, queueOnlyDeleted: 0, failed: 0, skipped: 0 });
    for (const part of parts) expect(await objectExists(part!.backend_id, part!.object_key)).toBe(true);
    expect(await due("Purge_grace")).toHaveLength(parts.length);
  });

  it("deletes overdue objects and their queue rows", async () => {
    await db.sql`DELETE FROM archive_deletion_outbox`;
    const parts = await seedAndExport("Purge_due");
    await db.sql`SELECT session_delete('Purge_due')`;
    await db.sql`UPDATE archive_deletion_outbox SET delete_after = now() - interval '1 minute' WHERE session_id='Purge_due'`;
    const result = await purgeArchiveDeletions(db.sql, settings, { now: new Date(), batchSize: 100 });
    expect(result).toEqual({ deleted: parts.length, queueOnlyDeleted: 0, failed: 0, skipped: 0 });
    for (const part of parts) expect(await objectExists(part!.backend_id, part!.object_key)).toBe(false);
    expect(await due("Purge_due")).toHaveLength(0);
  });

  it("keeps the object, records the failure and backs off on storage errors", async () => {
    await db.sql`DELETE FROM archive_deletion_outbox`;
    const [part] = await seedAndExport("Purge_fail");
    await db.sql`SELECT session_delete('Purge_fail')`;
    await db.sql`UPDATE archive_deletion_outbox SET delete_after = now() - interval '1 minute' WHERE session_id='Purge_fail'`;
    await db.sql`INSERT INTO archive_deletion_outbox (backend_id, object_key, session_id, part_seq, delete_after)
      VALUES (${part!.backend_id}, 'events/v1/unused/Purge_fail.ndjson.zst', 'Purge_fail', 0, now() - interval '30 seconds')`;
    const failing = {
      resolve: async (id: string) => {
        const store = await settings.resolve(id);
        return { ...store, delete: async () => { throw new Error("storage delete failed"); } };
      },
    };
    const result = await purgeArchiveDeletions(db.sql, failing, { now: new Date(), batchSize: 100 });
    expect(result).toEqual({ deleted: 0, queueOnlyDeleted: 0, failed: 1, skipped: 1 });
    const [row, skipped] = await due("Purge_fail");
    expect(row!.attempts).toBe(1);
    expect(row!.last_error).toBe("storage delete failed");
    expect(new Date(row!.delete_after).getTime()).toBeGreaterThan(Date.now() + 55 * 60 * 1000);
    expect(skipped!.attempts).toBe(0);
    expect(new Date(skipped!.delete_after).getTime()).toBeLessThan(Date.now());
    expect(await objectExists(part!.backend_id, part!.object_key)).toBe(true);
  });

  it("keeps an object that an archive row still references and drops only the queue row", async () => {
    await db.sql`DELETE FROM archive_deletion_outbox`;
    const [part] = await seedAndExport("Purge_reused");
    await db.sql`INSERT INTO archive_deletion_outbox (backend_id, object_key, session_id, part_seq, delete_after)
      VALUES (${part!.backend_id}, ${part!.object_key}, 'Purge_reused', 0, now() - interval '1 minute')`;
    const result = await purgeArchiveDeletions(db.sql, settings, { now: new Date(), batchSize: 100 });
    expect(result).toEqual({ deleted: 0, queueOnlyDeleted: 1, failed: 0, skipped: 0 });
    expect(await due("Purge_reused")).toHaveLength(0);
    expect(await objectExists(part!.backend_id, part!.object_key)).toBe(true);
  });
});
