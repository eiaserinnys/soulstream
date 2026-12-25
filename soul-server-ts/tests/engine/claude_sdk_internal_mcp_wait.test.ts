import { createServer, type AddressInfo, type Server } from "node:net";
import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ClaudeSdkClient, type ClaudeRunOptions } from "../../src/engine/claude_adapter.js";
import { waitForInternalMcpListener } from "../../src/engine/internal_mcp_readiness.js";
import {
  abortSignal,
  collect,
  makeHarness,
  runOptions,
  sdkInit,
  sdkResult,
} from "./claude_sdk_persistent_test_harness.js";

const silentLogger = pino({ level: "silent" });

/** soulstream 프로필 서버가 노드 내부 MCP 리스너로 바뀐 run 옵션. */
function internalMcpRunOptions(prompt: string, internalMcpUrl: string): ClaudeRunOptions {
  return {
    ...runOptions(prompt),
    resolvedMcpServers: [{
      type: "streamable_http",
      name: "soulstream",
      url: "http://soulstream.invalid/mcp",
    }],
    internalMcpUrl,
  };
}

const scriptedListenerUrl = "http://127.0.0.1:0/mcp";

const openServers: Server[] = [];

async function openListener(): Promise<number> {
  const server = createServer((socket) => socket.destroy());
  openServers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return (server.address() as AddressInfo).port;
}

function soulstreamStatus(isConnected: () => boolean) {
  return async () => [{
    name: "soulstream",
    status: isConnected() ? "connected" as const : "failed" as const,
  }];
}

afterEach(async () => {
  await Promise.all(openServers.splice(0).map((server) => new Promise<void>((resolve) => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.close(() => resolve());
  })));
});

describe("ClaudeSdkClient internal MCP listener readiness", () => {
  it("waits for a late internal MCP listener before creating the persistent Query", async () => {
    const probe = vi.fn<() => Promise<boolean>>().mockResolvedValueOnce(false).mockResolvedValue(true);
    const logger = pino({ level: "silent" });
    const info = vi.spyOn(logger, "info");

    const harness = makeHarness();
    const query = vi.fn(harness.queryFn);
    const client = new ClaudeSdkClient({
      query,
      internalMcpReadyProbe: probe,
      internalMcpReadyTimeoutMs: 5_000,
      internalMcpReadyIntervalMs: 25,
    }, logger);
    const turn = collect(client.runPersistent(
      internalMcpRunOptions("late listener", scriptedListenerUrl),
      abortSignal(),
    ));

    await vi.waitFor(() => expect(harness.captured).toHaveLength(1), { timeout: 5_000 });
    expect(probe).toHaveBeenCalledTimes(2);
    expect(probe.mock.invocationCallOrder[1]).toBeLessThan(query.mock.invocationCallOrder[0] ?? 0);
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({ waitedMs: expect.any(Number) }),
      expect.stringContaining("internal MCP"),
    );

    await harness.nextInput();
    harness.end();
    await turn;
    await client.close();
  });

  it("creates the Query without delay when the internal MCP listener is already open", async () => {
    const port = await openListener();

    const harness = makeHarness();
    const client = new ClaudeSdkClient({
      query: harness.queryFn,
      internalMcpReadyTimeoutMs: 5_000,
      // 이미 열린 리스너를 한 번이라도 기다리면 이 간격만큼 늦어진다.
      internalMcpReadyIntervalMs: 5_000,
    }, silentLogger);
    const startedAt = performance.now();
    const turn = collect(client.runPersistent(
      internalMcpRunOptions("open listener", `http://127.0.0.1:${port}/mcp`),
      abortSignal(),
    ));

    await vi.waitFor(() => expect(harness.captured).toHaveLength(1), { timeout: 1_000 });
    expect(performance.now() - startedAt).toBeLessThan(1_000);

    await harness.nextInput();
    harness.end();
    await turn;
    await client.close();
  });

  it("reports a refused TCP connection as unavailable", async () => {
    // Loopback port zero cannot be assigned to a listening server.
    const url = "http://127.0.0.2:0/mcp";
    const logger = pino({ level: "silent" });
    const warn = vi.spyOn(logger, "warn");
    await expect(waitForInternalMcpListener(url, logger, { timeoutMs: 0 })).resolves.toBe(false);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ url, timeoutMs: 0 }),
      expect.stringContaining("internal MCP"),
    );
  });

  it("proceeds with the Query and a warning when the listener never opens before the timeout", async () => {
    const logger = pino({ level: "silent" });
    const warn = vi.spyOn(logger, "warn");
    const harness = makeHarness();
    const client = new ClaudeSdkClient({
      query: harness.queryFn,
      internalMcpReadyProbe: async () => false,
      internalMcpReadyTimeoutMs: 150,
      internalMcpReadyIntervalMs: 25,
    }, logger);
    const startedAt = Date.now();
    const turn = collect(client.runPersistent(
      internalMcpRunOptions("closed listener", scriptedListenerUrl),
      abortSignal(),
    ));

    await vi.waitFor(() => expect(harness.captured).toHaveLength(1), { timeout: 2_000 });
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(150);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ timeoutMs: 150 }),
      expect.stringContaining("internal MCP"),
    );

    await harness.nextInput();
    harness.end();
    await turn;
    await client.close();
  });

  it("does not create the Query when the client closes while waiting for the listener", async () => {
    const harness = makeHarness();
    const client = new ClaudeSdkClient({
      query: harness.queryFn,
      internalMcpReadyProbe: async () => false,
      internalMcpReadyTimeoutMs: 300,
      internalMcpReadyIntervalMs: 25,
    }, silentLogger);
    const turn = collect(client.runPersistent(
      internalMcpRunOptions("closed while waiting", scriptedListenerUrl),
      abortSignal(),
    ));

    await new Promise((resolve) => setTimeout(resolve, 50));
    await client.close();
    // 대기 상한(300ms)을 넘겨도 닫힌 뒤에는 Query를 만들지 않는다.
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(harness.captured).toHaveLength(0);

    harness.end();
    await turn;
  });
});

describe("ClaudeSdkClient internal MCP reconnect before a turn", () => {
  it("reconnects a failed server once the late listener opens, then hands the input to the CLI", async () => {
    const calls: string[] = [];
    const probe = vi.fn<() => Promise<boolean>>()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)
      .mockImplementationOnce(async () => {
        calls.push("listener");
        return true;
      });
    let connected = false;
    const harness = makeHarness({
      mcpServerStatus: soulstreamStatus(() => connected),
      reconnectMcpServer: async (serverName) => {
        calls.push(`reconnect:${serverName}`);
        connected = true;
      },
    });
    const client = new ClaudeSdkClient({
      query: harness.queryFn,
      internalMcpReadyProbe: probe,
      internalMcpReadyTimeoutMs: 5_000,
      internalMcpReadyIntervalMs: 25,
    }, silentLogger);
    const turn = collect(client.runPersistent(
      internalMcpRunOptions("failed at startup", scriptedListenerUrl),
      abortSignal(),
    ));
    void harness.nextInput().then(() => calls.push("input"));

    await vi.waitFor(
      () => expect(calls).toEqual(["listener", "reconnect:soulstream", "input"]),
      { timeout: 3_000 },
    );

    harness.end();
    await turn;
    await client.close();
  });

  it("hands the input over without reconnecting when the server is connected", async () => {
    const port = await openListener();
    const harness = makeHarness();
    const client = new ClaudeSdkClient({
      query: harness.queryFn,
      internalMcpReadyTimeoutMs: 5_000,
      internalMcpReadyIntervalMs: 5_000,
    }, silentLogger);
    const startedAt = performance.now();
    const turn = collect(client.runPersistent(
      internalMcpRunOptions("connected", `http://127.0.0.1:${port}/mcp`),
      abortSignal(),
    ));

    await harness.nextInput();
    expect(performance.now() - startedAt).toBeLessThan(1_000);
    expect(harness.mcpServerStatus).toHaveBeenCalledTimes(1);
    expect(harness.reconnectMcpServer).not.toHaveBeenCalled();

    harness.end();
    await turn;
    await client.close();
  });

  it("warns and still hands the input over when reconnecting keeps failing until the limit", async () => {
    const port = await openListener();
    const logger = pino({ level: "silent" });
    const warn = vi.spyOn(logger, "warn");
    const harness = makeHarness({
      mcpServerStatus: soulstreamStatus(() => false),
      reconnectMcpServer: async () => {
        throw new Error("still refused");
      },
    });
    const client = new ClaudeSdkClient({
      query: harness.queryFn,
      internalMcpReadyTimeoutMs: 200,
      internalMcpReadyIntervalMs: 25,
    }, logger);
    const startedAt = Date.now();
    const turn = collect(client.runPersistent(
      internalMcpRunOptions("keeps failing", `http://127.0.0.1:${port}/mcp`),
      abortSignal(),
    ));

    await harness.nextInput();
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(150);
    expect(harness.reconnectMcpServer).toHaveBeenCalledWith("soulstream");
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ serverName: "soulstream", timeoutMs: 200 }),
      expect.stringContaining("internal MCP"),
    );

    harness.end();
    await turn;
    await client.close();
  });

  it("reconnects before the next turn of an already running Query", async () => {
    const port = await openListener();
    const calls: string[] = [];
    let connected = true;
    const harness = makeHarness({
      mcpServerStatus: soulstreamStatus(() => connected),
      reconnectMcpServer: async (serverName) => {
        calls.push(`reconnect:${serverName}`);
        connected = true;
      },
    });
    const client = new ClaudeSdkClient({
      query: harness.queryFn,
      postResultDrainMs: 5,
      internalMcpReadyTimeoutMs: 5_000,
      internalMcpReadyIntervalMs: 25,
    }, silentLogger);
    const url = `http://127.0.0.1:${port}/mcp`;

    const first = collect(client.runPersistent(internalMcpRunOptions("first", url), abortSignal()));
    const firstInput = await harness.nextInput();
    harness.push(sdkInit("sdk-session"));
    harness.push(sdkResult("sdk-session", firstInput.uuid, "first done"));
    await first;
    connected = false;
    const second = collect(client.runPersistent(internalMcpRunOptions("second", url), abortSignal()));
    const secondInput = await harness.nextInput();
    calls.push("input");

    expect(calls).toEqual(["reconnect:soulstream", "input"]);
    expect(harness.captured).toHaveLength(1);

    harness.push(sdkResult("sdk-session", secondInput.uuid, "second done"));
    await second;
    await client.close();
  });
});
