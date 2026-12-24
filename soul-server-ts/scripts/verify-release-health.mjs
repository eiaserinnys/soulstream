#!/usr/bin/env node
import { pathToFileURL } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import dotenv from "dotenv";

import { deploymentEnvironmentPath } from
  "../../packages/db-schema/scripts/migration-contract.mjs";

function required(env, name) {
  const value = env[name]?.trim();
  if (!value) throw new Error(`${name} is required for release health`);
  return value;
}

function deriveOrchestratorUrl(upstreamUrl, pathname) {
  const url = new URL(upstreamUrl);
  if (url.protocol === "ws:") url.protocol = "http:";
  else if (url.protocol === "wss:") url.protocol = "https:";
  else throw new Error("SOULSTREAM_UPSTREAM_URL must use ws:// or wss://");
  url.pathname = pathname;
  url.search = "";
  url.hash = "";
  return url;
}

export function deriveOrchestratorHealthUrl(upstreamUrl) {
  return deriveOrchestratorUrl(upstreamUrl, "/api/health");
}

export function deriveOrchestratorNodesUrl(upstreamUrl) {
  return deriveOrchestratorUrl(upstreamUrl, "/api/nodes");
}

function localBaseUrl(env) {
  const configuredHost = required(env, "HOST");
  const host = configuredHost === "0.0.0.0" || configuredHost === "::"
    ? "127.0.0.1"
    : configuredHost;
  return new URL(`http://${host}:${required(env, "PORT")}`);
}

// This unbundled deployment script cannot import the TypeScript endpoint helper
// from the worker bundle. release_health.integration.test.ts compares this
// calculation with parseEnv + localInternalMcpUrl, including custom paths/ports.
export function deriveInternalMcpHealthUrl(env) {
  const port = env.MCP_INTERNAL_PORT === undefined
    ? Number(required(env, "PORT")) + 1
    : Number(required(env, "MCP_INTERNAL_PORT"));
  const path = (env.MCP_PATH ?? "").trim() || "/mcp";
  const normalized = path.endsWith("/") ? path.slice(0, -1) : path;
  const url = new URL(`http://127.0.0.1:${port}`);
  url.pathname = normalized.endsWith("/internal") ? normalized : `${normalized}/internal`;
  return url;
}

async function fetchHealth(url, fetchImpl) {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`);
  const body = await response.json();
  if (body?.status !== "ok") throw new Error(`${url} did not report status=ok`);
  return body;
}

export async function readNodeRegistration(
  {
    url,
    token,
    nodeId,
    fetchImpl,
    attempts = 30,
    intervalMs = 1_000,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  },
) {
  let lastError = new Error(`${nodeId} is not connected in the orchestrator registry`);
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetchImpl(url, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (response.status === 401 || response.status === 403) {
        throw new Error(`${url} authentication failed with HTTP ${response.status}`);
      }
      if (!response.ok) {
        lastError = new Error(`${url} returned HTTP ${response.status}`);
      } else {
        const body = await response.json();
        if (!Array.isArray(body?.nodes)) throw new Error(`${url} did not return a node list`);
        const node = body.nodes.find((entry) => entry?.nodeId === nodeId);
        if (node?.connected === true && node.status === "connected") {
          return {
            node_id: nodeId,
            connected: true,
            status: node.status,
            connection_id: node.connectionId ?? null,
            attempts: attempt,
          };
        }
        lastError = new Error(`${nodeId} is not connected in the orchestrator registry`);
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes("authentication failed")) throw error;
      lastError = error instanceof Error ? error : new Error(String(error));
    }
    if (attempt < attempts) await sleep(intervalMs);
  }
  throw lastError;
}

export async function readMcpHealth({ url, token, folderId }) {
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: { headers },
  });
  const client = new Client({ name: "soulstream-release-health", version: "1.0.0" });
  try {
    await client.connect(transport);
    await client.ping();
    const tools = await client.listTools();
    const names = new Set(tools.tools.map((tool) => tool.name));
    if (!names.has("get_folder") || !names.has("list_cards") || !names.has("reflect_brief")) {
      throw new Error("MCP canonical folder read tools are unavailable");
    }
    const tool = folderId ? "get_folder" : "reflect_brief";
    const result = await client.callTool(folderId
      ? { name: tool, arguments: { folder_id: folderId, view: "outline" } }
      : { name: tool, arguments: {} });
    if ("isError" in result && result.isError) {
      throw new Error(`MCP ${tool} returned an error result`);
    }
    return { ping: "ok", tool, folder_id: folderId ?? null };
  } finally {
    await client.close().catch(() => undefined);
  }
}

export async function verifyReleaseHealth(
  {
    scope,
    folderId,
    env = process.env,
    cwd = process.cwd(),
    fetchImpl = fetch,
    nodeRead = readNodeRegistration,
    mcpRead = readMcpHealth,
  },
) {
  if (scope !== "standalone" && scope !== "cluster") {
    throw new Error("release health scope must be standalone or cluster");
  }
  dotenv.config({
    path: deploymentEnvironmentPath(env, cwd),
    override: true,
    processEnv: env,
  });
  if (((env.MCP_ENABLED ?? "").trim() || "true") !== "true") {
    throw new Error("MCP_ENABLED must be true for release health");
  }
  const base = localBaseUrl(env);
  const soulHealthUrl = new URL("/health", base);
  const mcpUrl = deriveInternalMcpHealthUrl(env);
  const token = required(env, "AUTH_BEARER_TOKEN");
  if (scope === "standalone") {
    const [soul, mcp] = await Promise.all([
      fetchHealth(soulHealthUrl, fetchImpl),
      mcpRead({ url: mcpUrl, token, folderId }),
    ]);
    return {
      status: "ok",
      scope,
      soul: { url: soulHealthUrl.toString(), status: soul.status },
      mcp,
    };
  }
  const upstreamUrl = required(env, "SOULSTREAM_UPSTREAM_URL");
  const orchHealthUrl = deriveOrchestratorHealthUrl(upstreamUrl);
  const orchNodesUrl = deriveOrchestratorNodesUrl(upstreamUrl);
  const nodeId = required(env, "SOULSTREAM_NODE_ID");

  const [orchestrator, soul, node, mcp] = await Promise.all([
    fetchHealth(orchHealthUrl, fetchImpl),
    fetchHealth(soulHealthUrl, fetchImpl),
    nodeRead({
      url: orchNodesUrl,
      token,
      nodeId,
      fetchImpl,
    }),
    mcpRead({ url: mcpUrl, token, folderId }),
  ]);
  return {
    status: "ok",
    scope,
    orchestrator: { url: orchHealthUrl.toString(), status: orchestrator.status },
    soul: { url: soulHealthUrl.toString(), status: soul.status },
    node,
    mcp,
  };
}

export function formatHealthError(error, env = process.env) {
  let text = error instanceof Error ? error.stack ?? error.message : String(error);
  for (const secret of [env.AUTH_BEARER_TOKEN]) {
    if (secret) text = text.split(secret).join("[redacted]");
  }
  return text;
}

function argument(argv, name) {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : null;
}

async function main() {
  try {
    const argv = process.argv.slice(2);
    const report = await verifyReleaseHealth({
      scope: argument(argv, "--scope"),
      folderId: argument(argv, "--folder-id"),
    });
    console.log(JSON.stringify(report));
  } catch (error) {
    console.error(JSON.stringify({ status: "error", message: formatHealthError(error) }));
    process.exitCode = 1;
  }
}

const entrypoint = process.argv[1] ? pathToFileURL(process.argv[1]).href : "";
if (import.meta.url === entrypoint) await main();
