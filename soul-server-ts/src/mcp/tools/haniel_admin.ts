import { getCurrentMcpPrincipal } from "../request_context.js";
import type { McpRuntime } from "../runtime.js";

export async function resolveHanielAdminSession(runtime: McpRuntime): Promise<string | undefined> {
  const { sessionId } = getCurrentMcpPrincipal();
  if (!sessionId || !runtime.isSessionOwnerAdmin) return undefined;
  if (await runtime.isSessionOwnerAdmin(sessionId)) return sessionId;
  return undefined;
}
