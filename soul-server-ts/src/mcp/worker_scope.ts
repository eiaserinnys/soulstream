import type {
  SessionStartBundle,
  SessionResumeContext,
} from "../control_plane/session_data_host_client.js";
import { getCurrentMcpPrincipal } from "./request_context.js";
import { z } from "zod";
import type { OrchProxyConfig } from "./runtime.js";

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

export async function requestWorkerScope(
  orch: OrchProxyConfig,
  nodeId: string,
  id: string,
  args: Record<string, unknown> = {},
) {
  const response = await fetch(orch.baseUrl + "/api/mcp/host/worker_scope", {
    method: "POST",
    headers: { ...orch.headers, "content-type": "application/json" },
    body: JSON.stringify({
      context: {
        principal: "internal",
        node_id: nodeId,
        caller_session_id: id,
      },
      args,
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error("Worker access denied");
  return response.json();
}
export async function startupScope(
  orch: OrchProxyConfig,
  nodeId: string,
  id: string,
  startup: boolean,
) {
  return scopeSchema.parse(
    await requestWorkerScope(orch, nodeId, id, { startup }),
  );
}

export async function authorizeLocalTool(
  runtime: { orch?: OrchProxyConfig; nodeId: string },
  tool: string,
  args: Record<string, unknown>,
): Promise<boolean> {
  const id = getCurrentMcpPrincipal().sessionId;
  if (!runtime.orch || !id) return false;
  const {
    caller_session_id,
    folder_id,
    session_id,
    target_session_id,
    predecessor_session_id,
    worktree_id,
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
      card_id,
      target_scope,
    });
    return z.object({ admin: z.boolean() }).safeParse(result).success;
  } catch {
    return false;
  }
}
