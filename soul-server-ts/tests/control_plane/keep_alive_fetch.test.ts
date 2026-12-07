import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { brotliCompressSync, gzipSync } from "node:zlib";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createKeepAliveFetch, keepAliveFetch } from "../../src/control_plane/keep_alive_fetch.js";
import {
  classifyHostFailure,
  PersistenceHostRequestError,
} from "../../src/control_plane/persistence_host_transport.js";

const servers: Server[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  })));
});

async function listen(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<{ url: string; connections: () => number }> {
  const server = createServer(handler);
  server.keepAliveTimeout = 75_000;
  let connections = 0;
  server.on("connection", () => { connections += 1; });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, connections: () => connections };
}

describe("createKeepAliveFetch", () => {
  it("reuses one TCP socket across a request made after more than five idle seconds", async () => {
    const server = await listen((_request, response) => response.end("ok"));
    const transport = createKeepAliveFetch();

    await expect((await transport(`${server.url}/first`)).text()).resolves.toBe("ok");
    await new Promise((resolve) => setTimeout(resolve, 5_500));
    await expect((await transport(`${server.url}/second`)).text()).resolves.toBe("ok");

    expect(server.connections()).toBe(1);
  }, 20_000);

  it("keeps the Response contract for status, headers, request body and JSON", async () => {
    const received: { method?: string; headers?: IncomingMessage["headers"]; body?: string } = {};
    const server = await listen((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        received.method = request.method;
        received.headers = request.headers;
        received.body = Buffer.concat(chunks).toString("utf8");
        response.writeHead(503, "Not Ready", {
          "content-type": "application/json",
          "x-soulstream-host-received-at-ms": "123",
        });
        response.end(JSON.stringify({ message: "한글" }));
      });
    });

    const response = await createKeepAliveFetch()(`${server.url}/api`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": "k" },
      body: JSON.stringify({ name: "테스트" }),
    });

    expect(response.ok).toBe(false);
    expect(response.status).toBe(503);
    expect(response.statusText).toBe("Not Ready");
    expect(response.headers.get("x-soulstream-host-received-at-ms")).toBe("123");
    await expect(response.json()).resolves.toEqual({ message: "한글" });
    expect(received.method).toBe("POST");
    expect(received.body).toBe(JSON.stringify({ name: "테스트" }));
    expect(received.headers).toMatchObject({
      connection: "keep-alive",
      "content-type": "application/json",
      "x-api-key": "k",
      "accept-encoding": "gzip, br",
    });
  });

  it.each([
    ["gzip", gzipSync],
    ["br", brotliCompressSync],
  ] as const)("decodes a %s response body", async (encoding, compress) => {
    const server = await listen((_request, response) => {
      const compressed = compress(JSON.stringify({ markdown: "압축 본문" }));
      response.writeHead(200, {
        "content-encoding": encoding,
        "content-length": compressed.length,
      });
      response.end(compressed);
    });

    const response = await createKeepAliveFetch()(server.url);

    expect(response.headers.get("content-encoding")).toBeNull();
    expect(response.headers.get("content-length")).toBeNull();
    await expect(response.json()).resolves.toEqual({ markdown: "압축 본문" });
  });

  it("rejects with the abort reason on cancel and on timeout", async () => {
    const server = await listen(() => undefined);
    const transport = createKeepAliveFetch();
    const controller = new AbortController();

    const cancelled = transport(server.url, { signal: controller.signal });
    setTimeout(() => controller.abort(), 20);

    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
    await expect(transport(server.url, { signal: AbortSignal.timeout(20) }))
      .rejects.toMatchObject({ name: "TimeoutError" });
  });

  it("reports a refused connection so the host failure classifier reads it", async () => {
    const server = await listen((_request, response) => response.end());
    const closed = servers.pop()!;
    await new Promise<void>((resolve) => closed.close(() => resolve()));

    const error = await createKeepAliveFetch()(server.url).catch((value: unknown) => value);

    expect(error).toMatchObject({ cause: { code: "ECONNREFUSED" } });
    expect(classifyHostFailure(new PersistenceHostRequestError(
      "session-data", "get", "failed", undefined, { cause: error },
    ))).toBe("restart-window");
  });

  it("leaves default requests with a replaced global fetch", async () => {
    const replaced = vi.fn(async () => new Response("stubbed"));
    vi.stubGlobal("fetch", replaced);

    const response = await keepAliveFetch("http://127.0.0.1:1/never");

    await expect(response.text()).resolves.toBe("stubbed");
    expect(replaced).toHaveBeenCalledTimes(1);
  });
});
