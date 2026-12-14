import { authorizeTool, ownerScope } from "./owner_access.js";
import { sessionMessageHandlers } from "./session_message_handlers.js";
import { externalAccessHandlers } from "./external_access_handlers.js";
import { externalLlmHandlers } from "./external_llm_handlers.js";
import { clusterHandlers } from "./cluster_handlers.js";
import { ownedAgentHandlers } from "./owned_agent_handlers.js";
import { recurringJobHandlers } from "./recurring_job_handlers.js";
import { z } from "zod";
import { mcpToolDefinitions, errorResult, type McpToolName } from "@soulstream/mcp-contract";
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
          (name in clusterHandlers && !["create_remote_agent_session", "list_node_agents", "list_node_model_presets"].includes(name)))
        return errorResult("Folder access denied");
    }
    return await mcpToolHandlers[name](options, input, context);
  } catch (error) { return errorResult(error instanceof Error ? error.message : String(error)); }
}
