import { isExecutionRefusalCode } from "../session/session_command_router.js";
import { isRecord } from "@soulstream/wire-schema/json-record";
import { randomUUID } from "node:crypto";
import { STATUS_CODES } from "node:http";
import { errorResult, jsonResult, MESSAGE_RECIPIENT_DENIED, type sessionMessageTools } from "@soulstream/mcp-contract";
import { SERVICE_CALLER } from "../auth/service_caller.js";
import { executeSessionIntervention } from "../session/session_action_command_routes.js";
import type { McpToolHandler } from "./types.js";
import { nonEmptyStringOrNull } from "../http/input_helpers.js";

export const sessionMessageHandlers = {
  send_message_to_session: async (options, args, context) => {
    const targetSessionId = String(args.target_session_id);
    const external = context.principal === "external" ? context.externalCaller : undefined;
    const callerInfo = context.principal === "internal" && context.callerSessionId ? {
      ...context.callerInfo,
      source: "agent",
      caller_session_id: context.callerSessionId,
    } : context.callerInfo ?? (external ? {
      source: external.source,
      agent_node: context.nodeId,
      display_name: external.displayName,
      user_id: null,
      avatar_url: null,
    } : undefined);
    // Same human delivery identity as the worker's ensureHumanDeliveryIdentity.
    // Keep it stable through the worker relay's existing maximum of two attempts.
    const deliveryId = randomUUID();
    const body = {
      text: args.message,
      user: "agent",
      ...(callerInfo !== undefined ? { caller_info: callerInfo } : {}),
      delivery_id: deliveryId,
      delivery_intent: "human_live_steer",
      source: external ? "external_mcp" : "user_message",
      completion_id: `message:${deliveryId}`,
      relation_key: `user_message:${targetSessionId}:${deliveryId}`,
      created_at: new Date().toISOString(),
    };
    let fallbackError = "orch relay failed";
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const response = await executeSessionIntervention(options.sessionMessages!, SERVICE_CALLER, targetSessionId, body, context.callerSessionId,
          external ? context.oauthPerson?.email ?? context.ownedAgent?.ownerEmail ?? null : undefined, context.oauthPerson);
        if (response.status < 200 || response.status >= 300) {
          const refusal = isRecord(response.body) ? response.body.error : undefined;
          if (isRecord(refusal) && typeof refusal.message === "string" &&
            ((response.status === 403 && refusal.code === "PROFILE_USE_DENIED") || isExecutionRefusalCode(refusal.code))) {
            return errorResult(refusal.message, { code: refusal.code });
          }
          if (response.status === 422 && isRecord(refusal)
            && (refusal.code === "WORKTREE_BUSY" || refusal.code === "WORKTREE_REMOVED")
            && typeof refusal.message === "string") {
            return errorResult(refusal.message, { code: refusal.code });
          }
          fallbackError = `orch POST /api/sessions/${targetSessionId}/intervene failed: ${response.status} ${STATUS_CODES[response.status] ?? ""}`;
          if (response.status >= 500 && attempt < 2) continue;
          break;
        }
        // Preserve OrchInterveneClient's ACK interpretation, including an absent verdict.
        const ack = JSON.parse(JSON.stringify(response.body)) as Record<string, unknown>;
        const delivered = typeof ack.delivered === "boolean" || ack.delivered === null ? ack.delivered : null;
        return jsonResult({ ok: true, detail: {
          relayed: true, target_session_id: targetSessionId, local_error: null,
          delivered, outcome: nonEmptyStringOrNull(ack.outcome),
          reason: nonEmptyStringOrNull(ack.reason) ?? (delivered === null ? "orch returned no intervene verdict" : null),
          consume_when: nonEmptyStringOrNull(ack.consumeWhen ?? ack.consume_when),
          queue_position: typeof ack.queuePosition === "number" ? ack.queuePosition
            : typeof ack.queue_position === "number" ? ack.queue_position : null,
          delivery_id: deliveryId,
        } });
      } catch (error) {
        if ((error as { code?: unknown })?.code === "MCP_POLICY_DENIED") {
          return errorResult(MESSAGE_RECIPIENT_DENIED, { code: "MCP_POLICY_DENIED" });
        }
        fallbackError = error instanceof Error ? error.message : String(error);
      }
    }
    return jsonResult({ ok: false, error: null, fallback_error: fallbackError });
  },
} satisfies Record<keyof typeof sessionMessageTools, McpToolHandler>;
