import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import pino from "pino";
import { vi } from "vitest";

import { AgentRegistry } from "../../src/agent_registry.js";
import type { McpRuntime } from "../../src/mcp/runtime.js";
import { buildMcpServer } from "../../src/mcp/server.js";
import type { McpToolAccess } from "../../src/mcp/tool_access.js";

export const CALLER = "session-1";

export interface HostCall {
  tool: string;
  args: Record<string, any>;
}

export function stubHost(respond: (tool: string, args: Record<string, any>, calls: HostCall[]) => unknown): HostCall[] {
  const calls: HostCall[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string | URL, init?: RequestInit) => {
    const tool = new URL(String(url)).pathname.replace("/api/mcp/host/", "");
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, any> : {};
    const args = (body.args ?? body) as Record<string, any>;
    calls.push({ tool, args });
    const response = respond(tool, args, calls);
    return response instanceof Response ? response : Response.json(response);
  }));
  return calls;
}

export function accepted(structuredContent: Record<string, unknown>) {
  return { content: [{ type: "text", text: JSON.stringify(structuredContent) }], structuredContent };
}

export function refused(code: string, message: string) {
  return { isError: true, content: [{ type: "text", text: message }], structuredContent: { error: message, code } };
}

export function cardAt(version: number, extra: Record<string, unknown> = {}) {
  return accepted({ card: { id: "card-1", number: 1, version, status: "running" }, ...extra });
}

export function makeRuntime(overrides: Record<string, unknown> = {}): McpRuntime {
  return {
    nodeId: "node-a",
    agentsConfigPath: "/tmp/agents.yaml",
    db: {},
    taskManager: { listTasks: () => [], getTask: () => undefined },
    taskExecutor: {},
    onResume: () => undefined,
    agentRegistry: new AgentRegistry([]),
    catalogService: {},
    orch: { baseUrl: "https://orchestrator.example", headers: {} },
    logger: pino({ level: "silent" }),
    ...overrides,
  } as unknown as McpRuntime;
}

export async function callMcp(
  runtime: McpRuntime,
  name: string,
  args: Record<string, unknown>,
  access?: McpToolAccess,
): Promise<Record<string, any>> {
  const server = buildMcpServer(runtime, access);
  const client = new Client({ name: "tool-sequence-test", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return await client.callTool({ name, arguments: args }) as Record<string, any>;
  } finally {
    await client.close();
    await server.close();
  }
}

export function runSequence(
  runtime: McpRuntime,
  args: Record<string, unknown>,
  access?: McpToolAccess,
): Promise<Record<string, any>> {
  return callMcp(runtime, "run_tool_sequence", { caller_session_id: CALLER, ...args }, access);
}

export function firstLine(result: Record<string, any>): string {
  return String(result.content[0].text).split("\n")[0]!;
}
