import { getCurrentMcpPrincipal } from "../request_context.js";
import type { McpRuntime } from "../runtime.js";

export async function resolveHanielAdminSession(runtime: McpRuntime) {
  const { sessionId } = getCurrentMcpPrincipal();
  if (!sessionId) return undefined;
  const owner = await runtime.getSessionOwnerAdmin?.(sessionId);
  if (owner) return { sessionId, ownerEmail: owner.email };
  return undefined;
}
