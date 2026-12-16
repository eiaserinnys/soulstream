import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it } from "vitest";

import { AgentRegistry } from "../../src/agent_registry.js";
import type { CatalogService } from "../../src/catalog/catalog_service.js";
import type { SessionDB } from "../../src/db/session_db.js";
import type { McpRuntime } from "../../src/mcp/runtime.js";
import { drainMcpOnShutdown } from "../../src/mcp/shutdown_drain.js";
import { buildServer, startInternalMcpServer } from "../../src/server.js";
import type { TaskExecutor } from "../../src/task/task_executor.js";
import type { TaskManager } from "../../src/task/task_manager.js";

interface ActiveServer {
  server: Awaited<ReturnType<typeof buildServer>>;
  client: Client;
  release: () => void;
}

let active: ActiveServer | undefined;

afterEach(async () => {
  const current = active;
  active = undefined;
  if (!current) return;
  current.release();
  try {
    await current.client.close();
  } catch {
    // The test may have closed the server before the client.
  }
  if (current.server.closeMcp) await current.server.closeMcp();
  await current.server.internalMcpServer?.close();
  await current.server.close();
});

async function startHarness(agentList: () => Promise<unknown[]>, release: () => void) {
  const runtime = makeRuntime();
  runtime.agentProfileSource = { list: agentList } as never;
  const server = await buildServer({
    host: "127.0.0.1",
    port: 0,
    nodeId: "test-node",
    logger: createSilentLogger(),
    mcp: {
      runtime,
      path: "/mcp",
      auth: {
        requireAuth: false,
        bearerToken: "",
        allowedHosts: ["127.0.0.1", "localhost"],
      },
    },
  });
  const internal = server.internalMcpServer;
  if (!internal) throw new Error("internal MCP server missing");
  const baseUrl = await startInternalMcpServer(internal, 0);
  const client = new Client({ name: "shutdown-drain-test", version: "0.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp/internal`)));
  active = { server, client, release };
  return { server, client };
}

describe("MCP shutdown request drain", () => {
  it("delivers the result of an in-flight tool call that finishes within the drain limit", async () => {
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    const { server, client } = await startHarness(async () => {
      markStarted();
      await new Promise((resolve) => setTimeout(resolve, 1000));
      return [];
    }, () => {});

    const call = client.callTool({ name: "list_local_agents", arguments: {} });
    call.catch(() => {});
    await started;
    const drainStartedAt = Date.now();
    await drainMcpOnShutdown(server);
    const drainElapsedMs = Date.now() - drainStartedAt;
    expect(drainElapsedMs).toBeGreaterThanOrEqual(500);
    const result = await call;
    expect(result.isError).not.toBe(true);
    expect(JSON.stringify(result)).toContain("agents");
  });

  it("returns after the drain limit when a tool call runs longer", async () => {
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const { server, client } = await startHarness(async () => {
      markStarted();
      await gate;
      return [];
    }, () => release());

    const call = client.callTool({ name: "list_local_agents", arguments: {} });
    call.catch(() => {});
    await started;
    const startedAt = Date.now();
    await drainMcpOnShutdown(server, 150);
    const elapsedMs = Date.now() - startedAt;
    expect(elapsedMs).toBeGreaterThanOrEqual(100);
    expect(elapsedMs).toBeLessThan(1000);
    release();
    const result = await call;
    expect(result.isError).not.toBe(true);
  });
});

function makeRuntime(): McpRuntime {
  return {
    nodeId: "test-node",
    agentsConfigPath: "/tmp/agents.yaml",
    db: {} as SessionDB,
    taskManager: {
      listTasks: () => [],
      getTask: () => undefined,
    } as unknown as TaskManager,
    taskExecutor: {} as TaskExecutor,
    onResume: () => undefined,
    agentRegistry: new AgentRegistry([]),
    catalogService: {} as CatalogService,
    logger: createSilentLogger(),
  };
}

function createSilentLogger() {
  const noop = () => {};
  return {
    fatal: noop,
    error: noop,
    warn: noop,
    info: noop,
    debug: noop,
    trace: noop,
    silent: noop,
    level: "silent",
    child: () => createSilentLogger(),
  } as unknown as McpRuntime["logger"];
}
