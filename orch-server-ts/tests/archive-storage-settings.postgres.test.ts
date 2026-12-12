import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFullSchemaPostgresHarness, type FullSchemaPostgresHarness } from "./board_yjs_postgres_harness.js";
import { installCurrentSchema } from "./helpers/schema_test_setup.js";
import { registerArchiveStorageRoutes } from "../src/admin/archive_storage_routes.js";
import { createArchiveStorageSettings } from "../src/archive/settings.js";
import { fakeS3 } from "./helpers/archive-fake-s3.js";

describe("archive storage settings", () => {
  let db: FullSchemaPostgresHarness;
  let app: ReturnType<typeof Fastify>;
  let service: ReturnType<typeof createArchiveStorageSettings>;
  let path: string;
  const url = "/api/admin/settings/archive-storage";
  const put = (value: unknown, expectedVersion: number) => app.inject({ method: "PUT", url, payload: { value, expectedVersion } });
  const get = () => app.inject({ method: "GET", url });
  beforeAll(async () => {
    db = await createFullSchemaPostgresHarness(); await installCurrentSchema(db.sql);
    path = await mkdtemp(join(tmpdir(), "archive-settings-"));
    service = createArchiveStorageSettings(async () => db.sql);
    app = Fastify(); registerArchiveStorageRoutes(app, { currentEmail: async () => "admin@example.test", isAdminEmail: async () => true, ...service });
  }, 60_000);
  afterAll(async () => { await app?.close(); await db?.cleanup(); if (path) await rm(path, { recursive: true, force: true }); });
  it("creates a local profile and marker; invalid roots leave settings unchanged", async () => {
    const initial = (await get()).json();
    const saved = await put({ kind: "local_fs", rootPath: path }, initial.version);
    expect(saved.statusCode).toBe(200);
    expect(saved.json().value.activeBackendId).toBe(saved.json().value.backends[0].id);
    await expect(readFile(join(path, ".soulstream-archive-root"))).resolves.toBeDefined();
    expect((await put({ kind: "local_fs", rootPath: join(path, "missing") }, saved.json().version)).statusCode).toBe(422);
    expect((await get()).json()).toEqual(saved.json());
  });
  it("retains referenced profiles and reuses an unreferenced profile", async () => {
    const original = (await get()).json(); const oldId = original.value.activeBackendId;
    await writeFile(join(path, "old-file"), "old profile");
    await db.sql`INSERT INTO sessions(session_id) VALUES ('archive-profile-test')`;
    await db.sql`INSERT INTO session_event_archives (session_id,part_seq,backend_id,object_key,format_version,first_event_id,last_event_id,event_count,compressed_bytes,sha256,state)
      VALUES ('archive-profile-test',1,${oldId},'file',1,1,1,1,1,${"a".repeat(64)},'committed')`;
    const next = await mkdtemp(join(tmpdir(), "archive-new-")); const third = await mkdtemp(join(tmpdir(), "archive-third-"));
    try {
      const saved = (await put({ kind: "local_fs", rootPath: next }, original.version)).json();
      expect(saved.value.activeBackendId).not.toBe(oldId); expect(saved.value.backends).toHaveLength(2);
      expect(Buffer.from((await (await service.resolve(oldId)).get("old-file"))!).toString()).toBe("old profile");
      const same = (await put({ kind: "local_fs", rootPath: third }, saved.version)).json();
      expect(same.value.activeBackendId).toBe(saved.value.activeBackendId);
    } finally { await rm(next, { recursive: true, force: true }); await rm(third, { recursive: true, force: true }); }
  });
  it("keeps S3 secrets out of GET and preserves omitted secrets", async () => {
    const server = await fakeS3();
    try {
      const value = { kind: "s3", endpoint: server.endpoint, bucket: "bucket", region: "us-east-1", forcePathStyle: true, accessKeyId: "access", secretAccessKey: "secret-sentinel" };
      const initial = (await get()).json(); const first = await put(value, initial.version); expect(first.statusCode).toBe(200);
      expect((await get()).body).not.toContain(value.secretAccessKey);
      const { secretAccessKey: _, ...withoutSecret } = value;
      const second = await put(withoutSecret, first.json().version); expect(second.statusCode).toBe(200);
      const rows = await db.sql`SELECT value FROM system_settings WHERE setting_key='archive_storage'`;
      expect(rows[0]!.value.backends.find((b: { kind: string }) => b.kind === "s3").secretAccessKey).toBe(value.secretAccessKey);
    } finally { await server.close(); }
  });
  it("blocks none while committed archives exist and enforces versions", async () => {
    const current = (await get()).json();
    expect((await put({ kind: "none" }, current.version)).statusCode).toBe(409);
    await db.sql`DELETE FROM session_event_archives WHERE session_id='archive-profile-test'`;
    expect((await put({ kind: "none" }, current.version - 1)).statusCode).toBe(409);
    const result = await put({ kind: "none" }, current.version);
    expect(result.statusCode).toBe(200); expect(result.json().value.activeBackendId).toBeNull();
  });
});
