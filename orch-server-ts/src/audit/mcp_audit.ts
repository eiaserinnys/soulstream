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
  const owner = async () => context.principal === "external"
    ? context.ownedAgent?.ownerEmail
    : agentSessionId ? (await options.resolveSessionOwner?.(agentSessionId))?.ownerEmail : undefined;
  void owner().catch(() => undefined).then(email => record({
    ...entry,
    channel: "mcp",
    agentSessionId,
    agentProfileId: context.ownedAgent?.agentId,
  }, email));
}
