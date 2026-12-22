import type { McpCallContext, McpHostOptions } from "../mcp/types.js";
import type { AuditEntry } from "./audit_writer.js";

export function auditMcp(
  options: McpHostOptions,
  context: McpCallContext,
  type: "recordRefusal" | "recordRead" | "recordSearch",
  entry: Omit<AuditEntry, "channel" | "agentSessionId">,
): void {
  const record = options.audit?.[type];
  if (!record) return;
  const agentSessionId = context.callerSessionId ?? undefined;
  const owner = async () => context.principal !== "external" && agentSessionId
    ? await options.resolveSessionOwner?.(agentSessionId) : undefined;
  void owner().catch(() => undefined).then(session => record({
    ...entry,
    channel: "mcp",
    agentSessionId,
    agentProfileId: session?.agentProfileId ?? context.ownedAgent?.agentId,
    agentOwnerUserId: session?.agentOwnerUserId ?? undefined,
    invokerChain: session?.invokerChain,
  }, session?.ownerEmail ?? context.ownedAgent?.ownerEmail));
}
