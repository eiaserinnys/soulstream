import { MoveAccessLossError } from "../board/move_access_loss.js";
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
import { pageHandlers, executePageTool } from "./page_handlers.js";
import { liveCardHandlers } from "./live_card_handlers.js";
import { skillHandlers } from "./skill_handlers.js";
import { persistentDefaultsHandlers } from "./persistent_defaults_handlers.js";
import { persistentSessionSettingsHandlers } from "./persistent_session_settings_handlers.js";
import { nodePairingHandlers } from "./node_pairing_handlers.js";
import { settingsApiHandlers } from "./settings_api_handlers.js";
import { webhookHandlers } from "./webhook_handlers.js";
import { deliveryHandlers } from "./delivery_handlers.js";
import { auditMcp } from "../audit/mcp_audit.js";
import { isRecord } from "@soulstream/wire-schema/json-record";

const boardReadTools: Partial<Record<McpToolName, readonly [string, string]>> = {
  get_folder: ["folder", "folder_id"],
  browse_folder: ["folder", "folder_id"],
  get_markdown_document: ["markdown_document", "document_id"],
  get_session_name: ["session", "session_id"],
  list_session_events: ["session", "session_id"],
  get_session_event: ["session", "session_id"],
  get_session_summary: ["session", "session_id"],
  get_session_turn_summaries: ["session", "session_id"],
  list_card_notes: ["card", "card_id"],
  expand_session_turn: ["session", "session_id"],
};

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
  const auditEvent = (type: Parameters<typeof auditMcp>[2], entry: Parameters<typeof auditMcp>[3]) =>
    auditMcp(options, context, type, entry);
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
      if (name === "put_skill_lint_report" || name in nodePairingHandlers ||
          (name in clusterHandlers && !["create_remote_agent_session", "list_node_agents", "list_node_model_presets"].includes(name))) {
        refusal("restricted_mcp_tool");
        return errorResult("Folder access denied");
      }
    }
    const result: CallToolResult = name in pageHandlers
      ? await executePageTool(options, name as keyof typeof pageHandlers, input, context, () => refusal("restricted_mcp_tool"))
      : await mcpToolHandlers[name](options, input, context);
    const data = result.structuredContent;
    if (result.isError && (!(name in cardHandlers) || (context.oauthPerson && name === "get_card")) && (data?.code === "FOLDER_ACCESS_DENIED" || data?.code === "SESSION_ACCESS_DENIED")) {
      refusal(data.code);
    }
    if (options.audit && !result.isError && data) {
      const args = input as Record<string, unknown>;
      if (name === "search_cards" || name === "list_cards" || name === "list_folders" || name === "list_sessions" || name === "search_sessions") {
        const collection = name === "search_cards" ? data.results
          : name === "list_cards" ? data.cards : name === "list_folders" ? data.folders
            : name === "search_sessions" ? data.results : data.sessions ?? data.result;
        if (Array.isArray(collection)) {
          const { query, folder_id, status, cursor, limit } = input as Record<string, unknown>;
          const itemKind = name === "list_folders" ? "folder" : name === "list_sessions" || name === "search_sessions" ? "session" : "card";
          auditEvent("recordSearch", {
            action: `${itemKind}.${name.startsWith("search_") ? "search" : "list"}`,
            itemKind,
            itemIds: collection.flatMap(item => {
              const id = isRecord(item) ? item.id ?? item.session_id ?? item.sessionId : undefined;
              return typeof id === "string" ? [id] : [];
            }),
            reason: JSON.stringify({ query, folder_id, status, cursor, limit }),
          });
        }
      } else if (name === "search_team" && Array.isArray(data.results)) {
        auditEvent("recordSearch", { action: "team.search", itemKind: "board",
          itemIds: data.results.flatMap(item => isRecord(item) && typeof item.id === "string" ? [item.id] : []),
        });
      } else if (name === "search_folder_items" || name === "search_session_history") {
        const folderSearch = name === "search_folder_items";
        const collection = folderSearch ? data.items : data.results;
        if (Array.isArray(collection)) {
          const { query, folder_id, limit, include_archived, session_ids, event_types, search_session_id, top_k } = args;
          const itemKind = folderSearch ? "board_item" : "session";
          auditEvent("recordSearch", {
            action: `${itemKind}.search`,
            itemKind,
            itemIds: [...new Set(collection.flatMap(item => {
              const id = isRecord(item) ? (folderSearch ? item.board_item_id : item.session_id) : undefined;
              return typeof id === "string" ? [id] : [];
            }))],
            reason: JSON.stringify(folderSearch ? { query, folder_id, limit, include_archived }
              : { query, session_ids, event_types, search_session_id, top_k }),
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
      } else {
        const read = boardReadTools[name];
        if (read) {
          const [itemKind, param] = read;
          const row = isRecord(data[itemKind]) ? data[itemKind] : data;
          const itemId = (name === "get_session_event" ? args[param] : row.id ?? args[param]) ?? context.callerSessionId;
          if (typeof itemId === "string") auditEvent("recordRead", {
            action: `${itemKind}.read`, itemKind, itemId,
            itemTitle: typeof row.title === "string" ? row.title
              : typeof row.display_name === "string" ? row.display_name : undefined,
            itemCategory: typeof row.folderId === "string" ? row.folderId : undefined,
          });
        }
      }
    }
    return result;
  } catch (error) {
    if (error instanceof MoveAccessLossError) return errorResult(error.message, { code: error.code, details: error.details });
    const accessError = error as { statusCode?: number; code?: string; auditRecorded?: boolean } | null;
    if (accessError?.statusCode === 403 && !accessError.auditRecorded) refusal(accessError.code ?? "authorize_mcp_tool");
    return errorResult(error instanceof Error ? error.message : String(error));
  }
}
