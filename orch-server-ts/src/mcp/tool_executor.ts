import { authorizeTool, ownerScope } from "./owner_access.js";
import { sessionMessageHandlers } from "./session_message_handlers.js";
import { externalAccessHandlers } from "./external_access_handlers.js";
import { externalLlmHandlers } from "./external_llm_handlers.js";
import { clusterHandlers } from "./cluster_handlers.js";
import { ownedAgentHandlers } from "./owned_agent_handlers.js";
import { recurringJobHandlers } from "./recurring_job_handlers.js";
import { z } from "zod";
import { mcpToolDefinitions, errorResult, type CallToolResult, type McpToolName } from "@soulstream/mcp-contract";
import type { McpCallContext, McpHostOptions, McpToolHandler } from "./types.js";
import { folderObjectHandlers } from "./folder_object_handlers.js";
import { boardHandlers } from "./board_handlers.js";
import { sessionHandlers } from "./session_handlers.js";
import { cardHandlers } from "./card_handlers.js";
import { pageHandlers } from "./page_handlers.js";
import { liveCardHandlers } from "./live_card_handlers.js";
import { skillHandlers } from "./skill_handlers.js";
import { persistentDefaultsHandlers } from "./persistent_defaults_handlers.js";
import { persistentSessionSettingsHandlers } from "./persistent_session_settings_handlers.js";
import { nodePairingHandlers } from "./node_pairing_handlers.js";
import { settingsApiHandlers } from "./settings_api_handlers.js";
import { webhookHandlers } from "./webhook_handlers.js";
import { deliveryHandlers } from "./delivery_handlers.js";
import type { AuditEntry } from "../audit/audit_writer.js";

export const mcpToolHandlers = {
  ...sessionMessageHandlers,
  ...deliveryHandlers,
  ...externalAccessHandlers,
  ...externalLlmHandlers,
  ...clusterHandlers,
  ...recurringJobHandlers,
  ...ownedAgentHandlers,
  ...folderObjectHandlers,
  ...cardHandlers,
  ...boardHandlers,
  ...pageHandlers,
  ...liveCardHandlers,
  ...skillHandlers,
  ...sessionHandlers,
  ...persistentSessionSettingsHandlers,
  ...persistentDefaultsHandlers,
  ...nodePairingHandlers,
  ...webhookHandlers,
  ...settingsApiHandlers,
} satisfies Record<McpToolName, McpToolHandler>;

export function findMcpTool(name: string) {
  return mcpToolDefinitions.find(definition => definition.name === name);
}

export async function executeMcpTool(options: McpHostOptions, name: McpToolName, args: Record<string, unknown>, context: McpCallContext) {
  const definition = findMcpTool(name)!;
  function auditEvent(type: "recordRefusal" | "recordRead" | "recordSearch", entry: Omit<AuditEntry, "channel" | "agentSessionId">) {
    if (!options.audit) return;
    const audit = options.audit;
    const agentSessionId = context.callerSessionId ?? undefined;
    const owner = context.principal === "external"
      ? Promise.resolve(context.ownedAgent?.ownerEmail)
      : agentSessionId ? Promise.resolve(options.resolveSessionOwner?.(agentSessionId)).then(session => session?.ownerEmail)
        : Promise.resolve(undefined);
    void owner.catch(() => undefined).then(email => audit[type]?.({
      ...entry,
      channel: "mcp",
      agentSessionId,
    }, email));
  }
  const refusal = (reason: string) => auditEvent("recordRefusal", { action: `mcp.${name}`, reason });
  try {
    const externalSchema = "externalInputSchema" in definition ? definition.externalInputSchema : undefined;
    const hostSchema = "hostInputSchema" in definition ? definition.hostInputSchema : undefined;
    const schema = context.principal === "external" && externalSchema
      ? externalSchema : hostSchema ?? definition.config.inputSchema;
    const objectSchema = z.object(schema);
    const input = "strictInputSchema" in definition && definition.strictInputSchema
      ? objectSchema.strict().parse(args)
      : objectSchema.parse(args);
    if (options.resolveOwnerAccess) {
      options = await ownerScope(options, context);
      await authorizeTool(options, name, input, context);
    }
    if (options.resolveOwnerAccess && (await options.cards.resolveAccess()).restricted) {
      if (name === "put_skill_lint_report" || name in pageHandlers || name in nodePairingHandlers ||
          (name in clusterHandlers && !["create_remote_agent_session", "list_node_agents", "list_node_model_presets"].includes(name))) {
        refusal("restricted_mcp_tool");
        return errorResult("Folder access denied");
      }
    }
    const result: CallToolResult = await mcpToolHandlers[name](options, input, context);
    const data = result.structuredContent;
    if (options.audit && !result.isError && data) {
      if (name === "search_cards" || name === "list_cards") {
        const cards = data[name === "search_cards" ? "results" : "cards"];
        if (Array.isArray(cards)) {
          const { query, folder_id, status, cursor, limit } = input as Record<string, unknown>;
          auditEvent("recordSearch", {
            action: name === "search_cards" ? "card.search" : "card.list",
            itemKind: "card",
            itemIds: cards.map(card => String(card.id)),
            reason: JSON.stringify({ query, folder_id, status, cursor, limit }),
          });
        }
      } else if (name === "get_card") {
        const card = data.card as { id?: string; title?: string; folderId?: string } | undefined;
        const itemId = card?.id ?? data.id;
        if (typeof itemId === "string") auditEvent("recordRead", {
          action: "card.read",
          itemKind: "card",
          itemId,
          itemTitle: card?.title,
          itemCategory: card?.folderId,
        });
      }
    }
    return result;
  } catch (error) {
    const accessError = error as { statusCode?: number; code?: string } | null;
    if (accessError?.statusCode === 403) refusal(accessError.code ?? "authorize_mcp_tool");
    return errorResult(error instanceof Error ? error.message : String(error));
  }
}
