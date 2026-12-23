import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { errorResult, errorResultFromError, type CallToolResult, type McpToolDefinition } from "@soulstream/mcp-contract";
import { setTimeout as delay } from "node:timers/promises";
import {
  fetchOrchResponse,
  isConnectionRefused,
  ORCH_HOST_REQUEST_TIMEOUT_MS,
  readOrchErrorEnvelope,
  SESSION_START_RESTART_WINDOW,
} from "../control_plane/persistence_host_transport.js";
import { getCurrentMcpCallerSessionId, getCurrentMcpPrincipal } from "./request_context.js";
import type { McpRuntime } from "./runtime.js";
import { sandboxOrchProxyConfig } from "./orch_proxy.js";
import { z } from "zod";

export type McpForwardContext = { callerInfo?: Record<string, unknown>; execution?: { registrationId: string; executionCommandId: string } };
export type McpForwardPreprocessor = (args: Record<string, unknown>) =>
  McpForwardContext | CallToolResult | Promise<McpForwardContext | CallToolResult>;

export function registerOrchestratorTools(
  server: McpServer,
  runtime: McpRuntime,
  definitions: readonly McpToolDefinition[],
  preprocessors: Readonly<Record<string, McpForwardPreprocessor>> = {},
): void {
  for (const definition of definitions) {
    const handler = async (args: Record<string, unknown>, request: { signal?: AbortSignal }) => {
      try {
        const extra = await preprocessors[definition.name]?.(args);
        if (extra && "content" in extra) return extra;
        return await forwardOrchestratorTool(runtime, definition, args, extra, request.signal, SESSION_START_RESTART_WINDOW);
      } catch (error) {
        return preprocessors[definition.name] ? errorResultFromError(error)
          : errorResult(error instanceof Error ? error.message : String(error));
      }
    };
    if ("strictInputSchema" in definition && definition.strictInputSchema) {
      server.registerTool(definition.name, {
        ...definition.config,
        inputSchema: z.object(definition.config.inputSchema).strict(),
      }, handler);
    } else {
      server.registerTool(definition.name, definition.config, handler);
    }
  }
}

/** Shared by forwarding registrations and the local delete tool's ownership relay. */
export async function forwardOrchestratorTool(
  runtime: McpRuntime,
  definition: McpToolDefinition,
  args: Record<string, unknown>,
  extra?: McpForwardContext,
  signal?: AbortSignal,
  restartWindow?: Pick<typeof SESSION_START_RESTART_WINDOW, "totalBudgetMs" | "retryDelaysMs">,
): Promise<CallToolResult> {
  if (!runtime.orch) return errorResult("orchestrator is not configured");
  const principal = getCurrentMcpPrincipal();
  const orch = principal.tier === "restricted" && principal.sandbox
    ? sandboxOrchProxyConfig(runtime.orch, principal.sessionId) : runtime.orch;
  const body = {
    args,
    context: {
      principal: "internal",
      caller_session_id: getCurrentMcpCallerSessionId() ?? null,
      node_id: runtime.nodeId,
      ...extra,
    },
  };
  const deadline = Date.now() + (restartWindow?.totalBudgetMs ?? 0);
  let retries = 0;
  let response: Response;
  for (;;) {
    try {
      response = await fetchOrchResponse(orch, "POST", `/api/mcp/host/${definition.name}`, body, {
        timeoutMs: retries === 0
          ? definition.timeoutMs
          : Math.max(1, Math.min(definition.timeoutMs ?? ORCH_HOST_REQUEST_TIMEOUT_MS, deadline - Date.now())),
        signal,
      });
      break;
    } catch (error) {
      if (!restartWindow || signal?.aborted || !isConnectionRefused(error)) throw error;
      const { retryDelaysMs } = restartWindow;
      const wait = retryDelaysMs[Math.min(retries, retryDelaysMs.length - 1)]!;
      if (Date.now() + wait >= deadline) throw error;
      await delay(wait, undefined, { signal });
      if (Date.now() >= deadline) throw error;
      retries += 1;
    }
  }
  if (response.status !== 200) {
    const detail = await readOrchErrorEnvelope(response);
    return errorResult(detail.message);
  }
  return await response.json() as CallToolResult;
}
