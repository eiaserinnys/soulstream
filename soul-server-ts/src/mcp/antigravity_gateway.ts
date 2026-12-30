import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { McpAuthConfig } from "@soulstream/mcp-contract";
import { z } from "zod";
import { createAntigravityGateway, parseAntigravityMcpGatewayConfig } from "../engine/antigravity/mcp_gateway.js";
import { runnerProcessPaths } from "../runner/runner_process_paths.js";
import { resolveMcpPrincipal } from "./auth.js";
import type { McpRouteLifecycle } from "./transport.js";
import { SOULSTREAM_AGENT_SESSION_HEADER } from "./request_context.js";

const activeTurn = z.object({
  workspaceDir: z.string().min(1), sessionId: z.string(), turn: z.string().min(1), pid: z.number().int().positive(),
  allowed: z.array(z.string()).optional(), denied: z.array(z.string()),
  env: z.record(z.string(), z.string()).optional(),
});

function matches(pattern: string, tool: string): boolean {
  if (!pattern.startsWith("mcp__")) return false;
  const parts = pattern.split("*");
  const first = parts.shift()!;
  if (!parts.length) return tool === first;
  if (!tool.startsWith(first)) return false;
  const last = parts.pop()!;
  let offset = first.length;
  for (const part of parts) {
    const index = tool.indexOf(part, offset);
    if (index < 0) return false;
    offset = index + part.length;
  }
  return tool.length >= offset + last.length && tool.endsWith(last);
}

// The runner owns the active turn file. Re-read it on every POST so a worker
// upgrade or a resumed turn cannot retain the previous tool permissions.
export function registerAntigravityGateway(
  app: FastifyInstance, path: string, auth: McpAuthConfig, stateDirectory: string,
  sessionActive: (id: string) => Promise<boolean>,
  trackRequest: McpRouteLifecycle["trackRequest"],
): void {
  // A session has one active file. Its contents include the turn nonce and
  // policy, so replacing either invalidates the upstream connections.
  type Entry = {
    raw: string;
    gateway: ReturnType<typeof createAntigravityGateway>;
    timer: NodeJS.Timeout;
  };
  const turns = new Map<string, Entry>();
  async function retire(id: string, entry: Entry) {
    if (turns.get(id) !== entry) return;
    turns.delete(id);
    clearInterval(entry.timer);
    await entry.gateway.dispose();
  }
  // Dispose upstream calls before Fastify waits for their HTTP requests to finish.
  app.addHook("preClose", async () => {
    await Promise.all([...turns].map(([id, entry]) => retire(id, entry)));
  });

  app.post(path + "/antigravity", (req, reply) => trackRequest(reply, async () => {
    const resolution = await resolveMcpPrincipal({ ...auth, requireAuth: true }, {
      host: req.headers.host, authorization: req.headers.authorization,
    });
    if (!resolution.ok) return reply.code(resolution.status).send();
    const { tier, sessionId } = resolution.principal;
    if (tier !== "full" || !sessionId || sessionId !== req.headers[SOULSTREAM_AGENT_SESSION_HEADER]
      || !await sessionActive(sessionId)) return reply.code(403).send();

    const { sessionDirectory } = runnerProcessPaths(stateDirectory, sessionId);
    const file = join(sessionDirectory, "antigravity-mcp-active.json");
    let raw, policy;
    try {
      raw = await readFile(file, "utf8");
      policy = activeTurn.parse(JSON.parse(raw));
      if (policy.sessionId !== sessionId || policy.turn !== req.headers["x-soulstream-gateway-turn"]) {
        return reply.code(403).send();
      }
      process.kill(policy.pid, 0);
    } catch {
      return reply.code(403).send();
    }
    let entry = turns.get(sessionId);
    if (entry?.raw !== raw) {
      if (entry) void retire(sessionId, entry);
      let upstreams;
      try {
        upstreams = parseAntigravityMcpGatewayConfig(raw);
      } catch {
        return reply.code(403).send();
      }
      for (const { upstream } of upstreams) {
        if (upstream.type === "stdio") upstream.cwd ??= policy.workspaceDir;
      }
      const gateway = createAntigravityGateway(upstreams, policy.env ?? {}, tool =>
        !policy.denied.some(pattern => matches(pattern, tool))
        && (!policy.allowed || policy.allowed.some(pattern => matches(pattern, tool))));
      // A turn can end without a final HTTP request, including runner death.
      const timer = setInterval(async () => {
        try {
          process.kill(policy.pid, 0);
          if (await readFile(file, "utf8") === raw) return;
        } catch {
          // A dead runner or missing active file ends ownership.
        }
        await retire(sessionId, current);
      }, 1000).unref();
      const current = { gateway, timer, raw };
      turns.set(sessionId, current);
      entry = current;
    }
    const server = entry.gateway.createServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    reply.hijack();
    reply.raw.once("close", () => { void server.close(); });
    try {
      await server.connect(transport);
      await transport.handleRequest(req.raw, reply.raw, req.body);
    } catch {
      if (!reply.raw.headersSent) reply.raw.writeHead(500);
      reply.raw.end();
    }
  }));
}
