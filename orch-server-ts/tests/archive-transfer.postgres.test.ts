import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createArchiveStorageSettings } from "../src/archive/settings.js";
import { exportSession, restoreSession } from "../src/archive/index.js";
import { createFullSchemaPostgresHarness, type FullSchemaPostgresHarness } from "./board_yjs_postgres_harness.js";
import { canRunMinio, startArchiveMinio } from "./helpers/archive-minio.js";

if (!canRunMinio && process.env.CI) throw new Error("archive gate requires Docker or ARCHIVE_TEST_S3_ENDPOINT in CI");
if (!canRunMinio) console.warn("archive gate: MinIO skipped: Docker and ARCHIVE_TEST_S3_ENDPOINT unavailable");

describe("archive transfer", () => {
  let db: FullSchemaPostgresHarness;
  let root: string;
  let settings: ReturnType<typeof createArchiveStorageSettings>;
  beforeAll(async () => {
    db = await createFullSchemaPostgresHarness();
    root = await mkdtemp(join(tmpdir(), "archive-transfer-"));
    settings = createArchiveStorageSettings(async () => db.sql);
  }, 60_000);
  afterAll(async () => { await db?.cleanup(); if (root) await rm(root, { recursive: true, force: true }); });

  async function configure(value: unknown) {
    const current = await settings.getSettings();
    return settings.updateSettings(value, current.version, "test");
  }
  async function seed(prefix: string) {
    await db.sql`INSERT INTO sessions(session_id,created_at) SELECT ${prefix} || lpad(i::text, 3, '0'), '2001-02-03 04:05:06.123456+00'::timestamptz FROM generate_series(0,499) i`;
    await db.sql`INSERT INTO events(session_id,id,event_type,payload,searchable_text,created_at,parent_event_id)
      SELECT s.session_id, n, 'message', CASE WHEN n=2 THEN NULL ELSE jsonb_build_object('text', ${"한글 😀\n역슬래시\\"}::text, 'nested', jsonb_build_object('value', NULL), 'large', CASE WHEN s.session_id=${prefix + "000"} THEN repeat('x', 1024*1024) ELSE '' END) END,
        '찾기', '2001-02-03 04:05:06.123456+00'::timestamptz, CASE WHEN n > 1 THEN 1 ELSE NULL END
      FROM sessions s CROSS JOIN LATERAL generate_series(1, CASE WHEN s.session_id=${prefix + "000"} THEN 22 ELSE 2 END) n WHERE s.session_id LIKE ${prefix + "%"} ORDER BY s.session_id,n`;
    await db.sql`INSERT INTO session_statistics_facts(session_id,event_id,part_key,fact_kind,recorded_at,source_event_type,normalization_version,provider,input_total,known_cost_usd,usage_snapshot)
      SELECT session_id,id,'part','usage',created_at,'message',1,'fixture',9007199254740993,'0.123456789012345678900'::numeric,'{"nested":null}'::jsonb FROM events WHERE session_id LIKE ${prefix + "%"}`;
    await db.sql`SELECT process_event_search_outbox_batch(10000)`;
  }
  async function snapshot(prefix: string) {
    const [events] = await db.sql`SELECT count(*)::int AS count, md5(string_agg(md5(e::text), '' ORDER BY session_id,id)) AS hash, sum(octet_length(row_to_json(e)::text)+1)::bigint AS bytes FROM events e WHERE session_id LIKE ${prefix + "%"}`;
    const [facts] = await db.sql`SELECT count(*)::int AS count, md5(string_agg(md5(f::text), '' ORDER BY session_id,event_id,part_key)) AS hash, sum(octet_length(row_to_json(f)::text)+1)::bigint AS bytes FROM session_statistics_facts f WHERE session_id LIKE ${prefix + "%"}`;
    const [other] = await db.sql`SELECT (SELECT md5(string_agg(session_id || updated_at::text, '' ORDER BY session_id)) FROM sessions WHERE session_id LIKE ${prefix + "%"}) AS sessions,
      (SELECT md5(coalesce(string_agg(o::text, '' ORDER BY id),'')) FROM event_search_outbox o) AS outbox,
      (SELECT md5(coalesce(string_agg(c::text, '' ORDER BY id),'')) FROM event_search_corpus_stats c) AS corpus,
      (SELECT md5(coalesce(string_agg(t::text, '' ORDER BY term),'')) FROM event_search_term_document_frequency t) AS terms`;
    return { events: events!, facts: facts!, other };
  }
  async function removeEvents(prefix: string) {
    await db.sql.begin(async tx => { await tx`SET LOCAL soulstream.skip_event_search_index = 'on'`; await tx`DELETE FROM events WHERE session_id LIKE ${prefix + "%"}`; });
  }
  async function roundtrip(kind: "local_fs" | "s3") {
    const minio = kind === "s3" ? await startArchiveMinio() : null;
    const prefix = kind === "s3" ? "S3_" : "Local_";
    try {
      await configure(minio ? { kind: "s3", ...minio.config } : { kind: "local_fs", rootPath: root });
      await seed(prefix); const before = await snapshot(prefix);
      for (let i = 0; i < 500; i++) await exportSession(db.sql, settings, `${prefix}${String(i).padStart(3, "0")}`);
      const archives = await db.sql`SELECT * FROM session_event_archives WHERE session_id LIKE ${prefix + "%"} ORDER BY session_id,part_seq`;
      expect(archives.filter(row => row.session_id === `${prefix}000`).length).toBeGreaterThan(1);
      expect(archives.every(row => row.state === "uploaded")).toBe(true);
      await removeEvents(prefix);
      for (let i = 0; i < 500; i++) await restoreSession(db.sql, settings, `${prefix}${String(i).padStart(3, "0")}`);
      const after = await snapshot(prefix);
      expect(after).toEqual(before);
      const mismatches = Number(before.events.hash !== after.events.hash) + Number(before.facts.hash !== after.facts.hash);
      console.log(`archive gate: backend=${kind} sessions=500 events=${before.events.count} facts=${before.facts.count} parts=${archives.length} rawBytes=${Number(before.events.bytes) + Number(before.facts.bytes)} compressedBytes=${archives.reduce((n, row) => n + Number(row.compressed_bytes), 0)} mismatches=${mismatches}`);
    } finally { minio?.stop(); }
  }
  it("round trips 500 sessions on local storage", async () => roundtrip("local_fs"), 600_000);
  (canRunMinio ? it : it.skip)("round trips 500 sessions on MinIO", async () => roundtrip("s3"), 600_000);

  it("restores from the original backend after the active profile changes", async () => {
    await configure({ kind: "local_fs", rootPath: root });
    await db.sql`INSERT INTO sessions(session_id) VALUES ('Old_backend')`;
    await db.sql`INSERT INTO events(session_id,id,event_type) VALUES ('Old_backend',1,'message')`;
    await exportSession(db.sql, settings, "Old_backend");
    const next = await mkdtemp(join(tmpdir(), "archive-other-"));
    try {
      await configure({ kind: "local_fs", rootPath: next });
      await removeEvents("Old_backend"); await restoreSession(db.sql, settings, "Old_backend");
      expect((await db.sql`SELECT id FROM events WHERE session_id='Old_backend'`)).toHaveLength(1);
    } finally { await rm(next, { recursive: true, force: true }); }
  });
  it("rejects changed stored bytes before writing rows", async () => {
    await configure({ kind: "local_fs", rootPath: root });
    await db.sql`INSERT INTO sessions(session_id) VALUES ('Corrupt')`;
    await db.sql`INSERT INTO events(session_id,id,event_type) VALUES ('Corrupt',1,'message')`;
    await exportSession(db.sql, settings, "Corrupt");
    const [row] = await db.sql`SELECT * FROM session_event_archives WHERE session_id='Corrupt'`;
    await writeFile(join(root, row!.object_key), "corrupt"); await removeEvents("Corrupt");
    await expect(restoreSession(db.sql, settings, "Corrupt")).rejects.toMatchObject({ code: expect.stringMatching(/^(hash_mismatch|size_mismatch)$/) });
    expect(await db.sql`SELECT id FROM events WHERE session_id='Corrupt'`).toHaveLength(0);
  });
  it("keeps failed uploads and queues the old key on retry", async () => {
    await configure({ kind: "local_fs", rootPath: root });
    await db.sql`INSERT INTO sessions(session_id) VALUES ('Retry')`;
    await db.sql`INSERT INTO events(session_id,id,event_type) VALUES ('Retry',1,'message')`;
    const actual = await settings.resolveActive();
    const failing = { ...settings, resolveActive: async () => ({ ...actual, store: { ...actual.store, put: async () => { throw new Error("put failed"); } } }) };
    await expect(exportSession(db.sql, failing, "Retry")).rejects.toThrow("put failed");
    const [old] = await db.sql`SELECT * FROM session_event_archives WHERE session_id='Retry'`;
    expect(old!.state).toBe("uploading");
    await db.sql`INSERT INTO events(session_id,id,event_type) VALUES ('Retry',2,'message')`;
    await exportSession(db.sql, settings, "Retry");
    const [updated] = await db.sql`SELECT * FROM session_event_archives WHERE session_id='Retry'`;
    expect(updated!.state).toBe("uploaded"); expect(updated!.object_key).not.toBe(old!.object_key);
    const queued = await db.sql`SELECT object_key FROM archive_deletion_outbox WHERE session_id='Retry'`;
    expect(queued.map(row => row.object_key)).toEqual([old!.object_key]);
    const other = await mkdtemp(join(tmpdir(), "archive-retry-"));
    try {
      await configure({ kind: "local_fs", rootPath: other });
      await exportSession(db.sql, settings, "Retry");
      const pending = await db.sql`SELECT 1 FROM archive_deletion_outbox WHERE backend_id=${updated!.backend_id} AND object_key=${updated!.object_key}`;
      expect(pending).toHaveLength(1);
      await configure({ kind: "local_fs", rootPath: root });
      await exportSession(db.sql, settings, "Retry");
      const [restored] = await db.sql`SELECT * FROM session_event_archives WHERE session_id='Retry'`;
      expect(restored!.backend_id).toBe(updated!.backend_id);
      expect(await db.sql`SELECT 1 FROM archive_deletion_outbox WHERE backend_id=${restored!.backend_id} AND object_key=${restored!.object_key}`).toHaveLength(0);
    } finally { await rm(other, { recursive: true, force: true }); }
  });
  it("uses defaults for columns added after export", async () => {
    await db.sql`INSERT INTO sessions(session_id) VALUES ('New_column')`;
    await db.sql`INSERT INTO events(session_id,id,event_type) VALUES ('New_column',1,'message')`;
    await exportSession(db.sql, settings, "New_column"); await removeEvents("New_column");
    await db.sql`ALTER TABLE events ADD COLUMN archive_test_extra TEXT NOT NULL DEFAULT 'default-value'`;
    try {
      await restoreSession(db.sql, settings, "New_column");
      const [row] = await db.sql`SELECT archive_test_extra FROM events WHERE session_id='New_column'`;
      expect(row!.archive_test_extra).toBe("default-value");
    } finally { await db.sql`ALTER TABLE events DROP COLUMN archive_test_extra`; }
  });
  it("rejects JSON null in a JSONB column without uploading", async () => {
    await db.sql`INSERT INTO sessions(session_id) VALUES ('Json_null')`;
    await db.sql`INSERT INTO events(session_id,id,event_type,payload) VALUES ('Json_null',1,'message','null'::jsonb)`;
    await expect(exportSession(db.sql, settings, "Json_null")).rejects.toMatchObject({ code: "unsupported_row" });
    expect(await db.sql`SELECT * FROM session_event_archives WHERE session_id='Json_null'`).toHaveLength(0);
  });
});
