import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { createHash } from "node:crypto";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError, PaginatedResultSchema, ToolSchema, type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { isRecord } from "@soulstream/wire-schema/json-record";
import { createUpstreamTransport, parseAntigravityMcpUpstream, type AntigravityMcpProxyConfig, type ProxyIo } from "./mcp_schema_proxy.js";
import { ANTIGRAVITY_MCP_GATEWAY_CONFIG_ENV } from "./mcp_schema_proxy_launch.js";
import { sanitizeAntigravityInputSchema } from "./mcp_schema_sanitizer.js";

/** Accepts raw tool entries so one non-conforming tool cannot fail the whole upstream listing. */
const LooseListToolsResultSchema = PaginatedResultSchema.extend({ tools: z.array(z.unknown()) });

export type AntigravityMcpGatewayUpstream = { name: string; upstream: AntigravityMcpProxyConfig; disabled_tools?: string[] };

/** Gateway tool names and the tool-policy gate both split on this separator. */
export const ANTIGRAVITY_GATEWAY_TOOL_SEPARATOR = "__";

export function antigravityGatewayToolName(server: string, tool: string): string {
  return `${server}${ANTIGRAVITY_GATEWAY_TOOL_SEPARATOR}${tool}`;
}

export function splitAntigravityGatewayToolName(name: string): { server: string; tool: string } | undefined {
  const index = name.indexOf(ANTIGRAVITY_GATEWAY_TOOL_SEPARATOR);
  if (index <= 0 || index + ANTIGRAVITY_GATEWAY_TOOL_SEPARATOR.length === name.length) return undefined;
  return { server: name.slice(0, index), tool: name.slice(index + ANTIGRAVITY_GATEWAY_TOOL_SEPARATOR.length) };
}

export function antigravityGatewayServerName(agentId: string): string {
  const slug = agentId.toLowerCase().replace(/[^a-z0-9-]/g, "-");
  const original = `profile-${slug}`;
  if (original.length <= 16) return original;
  const prefix = slug.slice(0, 7).replace(/-+$/, "");
  const hash = createHash("sha256").update(slug).digest("hex").slice(0, 6);
  return `p-${prefix}-${hash}`;
}

export function antigravityInternalServerName(agentId: string): string {
  const slug = agentId.toLowerCase().replace(/[^a-z0-9-]/g, "-");
  const prefix = slug.slice(0, 7).replace(/-+$/, "");
  const hash = createHash("sha256").update(slug).digest("hex").slice(0, 6);
  return `s-${prefix}-${hash}`;
}

export function parseAntigravityMcpGatewayConfig(raw: string): AntigravityMcpGatewayUpstream[] {
  let parsed: unknown;
  try { parsed = JSON.parse(raw) as unknown; } catch { throw new Error("Invalid Antigravity MCP gateway configuration"); }
  if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.servers)) {
    throw new Error("Invalid Antigravity MCP gateway configuration");
  }
  const names = new Set<string>();
  return parsed.servers.map((server: unknown) => {
    if (!isRecord(server) || typeof server.name !== "string" || !server.name || server.name.includes("__") || names.has(server.name)) {
      throw new Error("Invalid Antigravity MCP gateway configuration");
    }
    if (server.disabled_tools !== undefined && (!Array.isArray(server.disabled_tools)
      || !server.disabled_tools.every((tool: unknown) => typeof tool === "string"))) {
      throw new Error("Invalid Antigravity MCP gateway configuration");
    }
    names.add(server.name);
    return { name: server.name, upstream: parseAntigravityMcpUpstream(server.upstream),
      ...(server.disabled_tools !== undefined ? { disabled_tools: server.disabled_tools as string[] } : {}) };
  });
}

/** Log only an error's kind, never its message: messages can embed credentials or paths. */
function errorKind(error: unknown): string {
  if (isRecord(error) && typeof error.code === "string" && error.code.length > 0) return error.code;
  if (error instanceof Error && error.name.length > 0) return error.name;
  return "unknown";
}

/** Presents a single tools-only MCP server backed by this turn's external servers. */
export function createAntigravityGateway(upstreams: AntigravityMcpGatewayUpstream[], inheritedEnv: NodeJS.ProcessEnv,
  permits: (tool: string) => boolean = () => true) {
  const clients = new Map<string, Client>();
  const connected = new Map<string, Client>();
  const disabledTools = new Map(upstreams.map(({ name, disabled_tools }) => [name, new Set(disabled_tools)]));
  const tools: Tool[] = [];

  const ready = Promise.allSettled(upstreams.map(async ({ name, upstream }) => {
    const client = new Client({ name: "antigravity-mcp-gateway", version: "1" });
    clients.set(name, client);
    try {
      await client.connect(createUpstreamTransport(upstream, inheritedEnv, ANTIGRAVITY_MCP_GATEWAY_CONFIG_ENV));
      const listed: Tool[] = [];
      let cursor: string | undefined;
      do {
        const page = await client.request(
          { method: "tools/list", params: cursor ? { cursor } : undefined },
          LooseListToolsResultSchema,
        );
        for (const rawTool of page.tools) {
          const toolName = isRecord(rawTool) && typeof rawTool.name === "string" ? rawTool.name : undefined;
          if (toolName !== undefined && (disabledTools.get(name)?.has(toolName) || !permits("mcp__" + name + "__" + toolName))) continue;
          const tool = isRecord(rawTool)
            ? { ...rawTool, inputSchema: sanitizeAntigravityInputSchema(rawTool.inputSchema) }
            : rawTool;
          if (toolName === undefined || !ToolSchema.safeParse(tool).success) {
            process.stderr.write(`Antigravity MCP gateway upstream ${name} tool ${toolName ?? "unknown"} skipped\n`);
            continue;
          }
          listed.push({ ...(tool as Tool), name: antigravityGatewayToolName(name, toolName) });
        }
        cursor = page.nextCursor;
      } while (cursor);
      connected.set(name, client);
      return listed;
    } catch (error) {
      process.stderr.write(`Antigravity MCP gateway upstream ${name} unavailable (${errorKind(error)})\n`);
      await client.close().catch(() => undefined);
      return [];
    }
  })).then(results => {
    for (const result of results) if (result.status === "fulfilled") tools.push(...result.value);
  });

  function createServer() {
    const server = new Server({ name: "antigravity-mcp-gateway", version: "1" }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => {
      await ready;
      return { tools };
    });
    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      await ready;
      const name = splitAntigravityGatewayToolName(params.name);
      const client = name && connected.get(name.server);
      if (!name || !client || !tools.some(tool => tool.name === params.name) || disabledTools.get(name.server)?.has(name.tool)) {
        throw new McpError(ErrorCode.InvalidParams, `Unknown tool: ${params.name}`);
      }
      return await client.callTool({ name: name.tool, arguments: params.arguments }, undefined, { timeout: 2_147_483_647 });
    });
    return server;
  }

  const dispose = async () => {
    await Promise.allSettled(Array.from(clients.values(), client => client.close()));
  };
  return { createServer, dispose };
}

export async function runAntigravityMcpGateway(upstreams: AntigravityMcpGatewayUpstream[], io: ProxyIo): Promise<void> {
  const { createServer, dispose } = createAntigravityGateway(upstreams, io.inheritedEnv);
  const server = createServer();
  const transport = new StdioServerTransport(io.stdin, io.stdout);
  let resolveClosed!: () => void;
  const closed = new Promise<void>(resolve => { resolveClosed = resolve; });
  let closing: Promise<void> | undefined;
  const onEnd = () => { void close(); };
  const onAbort = () => { void close(); };
  const close = (): Promise<void> => {
    if (!closing) {
      closing = (async () => {
        io.stdin.removeListener("end", onEnd);
        io.signal.removeEventListener("abort", onAbort);
        server.onclose = undefined;
        await Promise.allSettled([server.close(), dispose()]);
        resolveClosed();
      })();
    }
    return closing;
  };
  server.onclose = () => { void close(); };
  io.stdin.once("end", onEnd);
  io.signal.addEventListener("abort", onAbort);
  try {
    if (io.signal.aborted) await close();
    else await server.connect(transport);
    await closed;
  } finally {
    await close();
  }
}
