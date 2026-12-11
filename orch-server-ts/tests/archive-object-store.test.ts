import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readdir, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLocalArchiveStore } from "../src/archive/local_store.js";
import { createS3ArchiveStore, validateS3Endpoint } from "../src/archive/s3_store.js";
import { objectUrl } from "../src/runtime/live_board_asset_storage.js";
import { fakeS3 } from "./helpers/archive-fake-s3.js";

const bytes = Buffer.from("archive data");
const info = { byteSize: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
const roots: string[] = [];
async function root() {
  const path = await mkdtemp(join(tmpdir(), "archive-test-")); roots.push(path);
  await writeFile(join(path, ".soulstream-archive-root"), ""); return path;
}
afterEach(async () => { await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true }))); });

describe("archive object stores", () => {
  it("round trips local objects", async () => {
    const store = createLocalArchiveStore(await root());
    await store.put("events/file.bin", bytes, info);
    expect(await store.head("events/file.bin")).toEqual({ byteSize: bytes.length });
    expect(await store.get("events/file.bin")).toEqual(bytes);
    await store.delete("events/file.bin"); expect(await store.head("events/file.bin")).toBeNull();
  });
  it("rejects a bad hash without leaving files", async () => {
    const path = await root(); const store = createLocalArchiveStore(path);
    await expect(store.put("file", bytes, { ...info, sha256: "0".repeat(64) })).rejects.toMatchObject({ code: "hash_mismatch" });
    expect(await readdir(path)).toEqual([".soulstream-archive-root"]);
  });
  it.each(["../x", "/abs", "a//b"])("rejects invalid key %s", async key => {
    await expect(createLocalArchiveStore(await root()).get(key)).rejects.toMatchObject({ code: "invalid_key" });
  });
  it("rejects a symlink in intermediate components", async () => {
    const path = await root(); const outside = await root();
    await mkdir(join(path, "events")); await rm(join(path, "events"), { recursive: true });
    await symlink(outside, join(path, "events")); const store = createLocalArchiveStore(path);
    await expect(store.put("events/file", bytes, info)).rejects.toMatchObject({ code: "symlink_rejected" });
    await expect(store.get("events/file")).rejects.toMatchObject({ code: "symlink_rejected" });
    expect(await readdir(outside)).toEqual([".soulstream-archive-root"]);
  });
  it("requires the root marker", async () => {
    const path = await root(); await unlink(join(path, ".soulstream-archive-root"));
    await expect(createLocalArchiveStore(path).get("file")).rejects.toMatchObject({ code: "marker_missing" });
  });
  it("round trips S3 with the configured region and addressing", async () => {
    const server = await fakeS3();
    try {
      const config = { endpoint: server.endpoint, region: "us-east-1", bucket: "bucket", forcePathStyle: true, accessKeyId: "access", secretAccessKey: "secret" };
      const store = createS3ArchiveStore(config);
      await store.put("events/file", bytes, info);
      expect(await store.head("events/file")).toEqual({ byteSize: bytes.length });
      expect(await store.get("events/file")).toEqual(bytes);
      await store.delete("events/file"); expect(await store.head("events/file")).toBeNull();
      expect(server.requests[0]).toMatchObject({ url: "/bucket/events/file", ifNoneMatch: undefined });
      expect(server.requests[0]!.authorization).toContain("/us-east-1/s3/aws4_request");
      expect(objectUrl({ ...config, endpoint: "https://example.com", forcePathStyle: false }, "key").toString()).toBe("https://bucket.example.com/key");
    } finally { await server.close(); }
  });
  it("rejects relative and missing local roots", async () => {
    await expect(createLocalArchiveStore("relative-path").get("file")).rejects.toMatchObject({ code: "invalid_root" });
    await expect(createLocalArchiveStore(join(await root(), "missing")).get("file")).rejects.toMatchObject({ code: "invalid_root" });
  });
  it("blocks a virtual-host bucket that changes the actual destination", async () => {
    const server = await fakeS3();
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const store = createS3ArchiveStore({ endpoint: server.endpoint, bucket: "169.254.169.254/", region: "auto", forcePathStyle: false, accessKeyId: "access", secretAccessKey: "secret" });
      await expect(store.put("file", bytes, info)).rejects.toMatchObject({ code: "ssrf_blocked" });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(server.requests).toHaveLength(0);
    } finally { vi.unstubAllGlobals(); await server.close(); }
  });
  it("blocks metadata and public HTTP but permits loopback HTTP", async () => {
    const server = await fakeS3();
    try {
      await expect(validateS3Endpoint("http://169.254.169.254")).rejects.toMatchObject({ code: "ssrf_blocked" });
      await expect(validateS3Endpoint("http://example.test", async () => [{ address: "169.254.4.5", family: 4 }])).rejects.toMatchObject({ code: "ssrf_blocked" });
      await expect(validateS3Endpoint("http://8.8.8.8")).rejects.toMatchObject({ code: "http_not_allowed" });
      await expect(validateS3Endpoint(server.endpoint)).resolves.toBeUndefined();
      expect(server.requests).toHaveLength(0);
    } finally { await server.close(); }
  });
});
