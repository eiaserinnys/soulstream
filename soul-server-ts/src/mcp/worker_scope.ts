import type {
  SessionStartBundle,
  SessionResumeContext,
} from "../control_plane/session_data_host_client.js";
import { getCurrentMcpPrincipal } from "./request_context.js";
import { z } from "zod";
import type { McpRuntime, OrchProxyConfig } from "./runtime.js";
import {
  fetchOrchResponse,
  ORCH_HOST_REQUEST_TIMEOUT_MS,
  PersistenceHostRequestError,
  requestHostOperationWithRetry,
  SESSION_START_RESTART_WINDOW,
} from "../control_plane/persistence_host_transport.js";

const snapshot = z.object({
  capturedAt: z.string(),
  total: z.number(),
  omitted: z.number(),
  cards: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      status: z.string(),
      hasItems: z.boolean().optional(),
      latestCommentAt: z.string().nullable(),
      latestReportAt: z.string().nullable(),
    }),
  ),
});
const scopeSchema = z.discriminatedUnion("admin", [
  z.object({ admin: z.literal(true) }),
  z.object({
    admin: z.literal(false),
    visible: z.array(z.string()),
    assigned: snapshot,
    bundle: z
      .custom<SessionStartBundle>(
        (v) => !!v && typeof v === "object" && "resumeContext" in v,
      )
      .optional(),
    running: z
      .custom<
        SessionResumeContext["runningSessions"]
      >((v) => !!v && typeof v === "object" && "sessions" in v)
      .optional(),
  }),
]);
export type WorkerScope = z.infer<typeof scopeSchema>;

async function requestWorkerScope(
  orch: OrchProxyConfig,
  nodeId: string,
  id: string,
  args: Record<string, unknown>,
  retryRestart: boolean,
) {
  const body = {
    context: { principal: "internal", node_id: nodeId, caller_session_id: id },
    args,
  };
  return requestHostOperationWithRetry<unknown>({
    async request<T>(domain: string, operation: string, _args: unknown[], options?: { timeoutMs?: number; signal?: AbortSignal }) {
      let response: Response;
      try {
        response = await fetchOrchResponse(orch, "POST", "/api/mcp/host/worker_scope", body, {
          ...options,
          fetchImpl: fetch,
        });
      } catch (cause) {
        throw new PersistenceHostRequestError(domain, operation, "Worker scope request failed", undefined, { cause });
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new PersistenceHostRequestError(
          domain, operation, response.status === 403 ? "Worker access denied" : "Worker scope request failed", response.status,
        );
      }
      return await response.json() as T;
    },
  }, "mcp", "worker_scope", [], {
    timeoutMs: ORCH_HOST_REQUEST_TIMEOUT_MS,
    attempts: 1,
    ...(retryRestart && { restartWindow: SESSION_START_RESTART_WINDOW }),
  });
}
export async function startupScope(
  orch: OrchProxyConfig,
  nodeId: string,
  id: string,
  startup: boolean,
) {
  return scopeSchema.parse(
    await requestWorkerScope(orch, nodeId, id, { startup }, true),
  );
}

export async function authorizeLocalTool(
  runtime: { orch?: OrchProxyConfig; nodeId: string },
  tool: string,
  args: Record<string, unknown>,
) {
  const id = getCurrentMcpPrincipal().sessionId;
  if (!runtime.orch || !id) return null;
  const {
    caller_session_id,
    folder_id,
    session_id,
    target_session_id,
    predecessor_session_id,
    worktree_id,
    repo_id,
    card_id,
    target_scope,
  } = args;
  try {
    const result = await requestWorkerScope(runtime.orch, runtime.nodeId, id, {
      tool,
      caller_session_id,
      folder_id,
      session_id,
      target_session_id,
      predecessor_session_id,
      worktree_id,
      repo_id,
      card_id,
      target_scope,
    }, false);
    return z.object({ admin: z.boolean(), worktreeIds: z.array(z.string()).optional() }).parse(result);
  } catch (error) {
    if (error instanceof PersistenceHostRequestError && error.status === 403) return null;
    throw error;
  }
}

export function reportWorkerRefusal(
  runtime: Pick<McpRuntime, "orch" | "nodeId" | "logger">,
  sessionId: string,
  tool: string,
  check: "isolation_policy" | "isolation_guard" | "session_profile",
): void {
  if (!runtime.orch) return;
  void fetchOrchResponse(runtime.orch, "POST", "/api/mcp/host/worker_audit_refusal", {
    context: { principal: "internal", node_id: runtime.nodeId, caller_session_id: sessionId },
    args: { tool, check },
  }, { timeoutMs: ORCH_HOST_REQUEST_TIMEOUT_MS, fetchImpl: fetch }).then(async response => {
    await response.body?.cancel();
    if (!response.ok) throw new Error(`Audit refusal returned HTTP ${response.status}`);
  }).catch(error => runtime.logger.warn({ err: error, sessionId, tool, check }, "Could not report MCP refusal"));
}
