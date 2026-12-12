import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";

import { createApp } from "../src/index.js";
import { createTestOrchConfig } from "./orch_test_config.js";

const rows = { rows: Array.from({ length: 100 }, (_, index) => ({ index, title: "압축 대상 문장" })) };
const rowsText = JSON.stringify(rows);
const apps: ReturnType<typeof createApp>[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map((app) => app.close())); });

function createHarness() {
  const app = createApp({ config: createTestOrchConfig() });
  apps.push(app);
  app.get("/rows", async (_request, reply) => reply.header("etag", '"v1"').header("vary", "Origin").send(rows));
  app.get("/small", async () => ({ ok: true }));
  app.get("/events", async (_request, reply) => reply.type("text/event-stream").send(`data: ${rowsText}\n\n`));
  app.get("/encoded", async (_request, reply) =>
    reply.header("content-encoding", "identity").type("application/json").send(rowsText));
  app.get("/range", async (_request, reply) =>
    reply.code(206).header("content-range", "bytes 0-2047/4096").type("text/plain").send(Buffer.alloc(2048, "a")));
  return app;
}

describe("HTTP response compression", () => {
  it.each([
    ["gzip", "gzip", gunzipSync],
    ["gzip, deflate, br", "br", brotliDecompressSync],
    ["br;q=0, gzip;q=0.5", "gzip", gunzipSync],
  ] as const)("compresses a large JSON response for Accept-Encoding %s", async (accept, encoding, restore) => {
    const response = await createHarness().inject({ url: "/rows", headers: { "accept-encoding": accept } });

    expect(response.headers).toMatchObject({
      "content-encoding": encoding,
      vary: "Origin, Accept-Encoding",
      etag: 'W/"v1"',
      "content-length": String(response.rawPayload.length),
    });
    expect(response.rawPayload.length).toBeLessThan(Buffer.byteLength(rowsText));
    expect(restore(response.rawPayload).toString("utf8")).toBe(rowsText);
  });

  it.each([
    ["a response under 1 KB", "/small", "br, gzip", undefined],
    ["an event stream", "/events", "br, gzip", undefined],
    ["an already encoded response", "/encoded", "br, gzip", "identity"],
    ["a partial content response", "/range", "br, gzip", undefined],
    ["a request without br or gzip", "/rows", "deflate", undefined],
  ] as const)("passes through %s", async (_name, url, accept, encoding) => {
    const app = createHarness();
    const plain = await app.inject({ url });
    const response = await app.inject({ url, headers: { "accept-encoding": accept } });

    expect(response.headers["content-encoding"]).toBe(encoding);
    expect(response.rawPayload.equals(plain.rawPayload)).toBe(true);
  });
});
