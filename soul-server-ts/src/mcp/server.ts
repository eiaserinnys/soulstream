/**
 * McpServer factory — Streamable HTTP MCP의 도구 등록 정본.
 *
 * 한 transport(=session)마다 본 함수로 새 McpServer 인스턴스를 생성하여 connect한다.
 * SDK 예제(`simpleStreamableHttp.ts`) 패턴과 동일.
 */
import { McpServer, type RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";

import type { McpRuntime } from "./runtime.js";
import { createInventoryMcpServer, type McpToolAccess } from "./tool_access.js";
import { registerNodeServicesObservationTool } from "./tools/node_services_observation.js";
import { registerAgentConfigTools } from "./tools/agent_config.js";
import { registerCatalogTools } from "./tools/catalog.js";
import { registerClaudeRuntimeTools } from "./tools/claude_runtime.js";
import { registerCustomViewTools } from "./tools/custom_view.js";
import { registerMultiNodeTools } from "./tools/multi_node.js";
import { registerPageTools } from "./tools/page.js";
import { registerCardOrchestrationTools } from "./tools/card_orchestration.js";
import { registerRecurringJobTools } from "./tools/recurring_jobs.js";
import { registerReflectTools } from "./tools/reflect.js";
import { registerFolderTools } from "./tools/folder.js";
import { registerSessionMgmtTools } from "./tools/session_mgmt.js";
import { registerPersistentSessionTools } from "./tools/persistent_session.js";
import { registerPersistentSessionSettingsTools } from "./tools/persistent_session_settings.js";
import { registerSessionQueryTools } from "./tools/session_query.js";
import { registerSkillsTools } from "./tools/skills.js";
import { registerWorktreeTools } from "./tools/worktree.js";
import { ownedAgentTools } from "@soulstream/mcp-contract";
import { registerOrchestratorTools } from "./orchestrator_tools.js";
import { registerExternalLlmTools } from "./tools/external_llm.js";
import { registerChatUiTools } from "./tools/chat_ui.js";
import { registerPersistentReportTools } from "./tools/persistent_report.js";
import { registerAttachmentTools } from "./tools/attachments.js";
import { registerNodePairingTools } from "./tools/node_pairing.js";
import { registerSettingsApiTools } from "./tools/settings_api.js";
import { registerWebhookTools } from "./tools/webhooks.js";
import { registerToolSequenceTool } from "./tools/tool_sequence.js";

export function buildMcpServer(runtime: McpRuntime, access?: McpToolAccess): McpServer {
  const server = new McpServer({
    name: "soul-server-ts",
    version: "0.0.1",
  });
  const registeredTools = new Map<string, RegisteredTool>();
  const inventoryServer = createInventoryMcpServer(server, runtime, access, registeredTools);
  registerReflectTools(inventoryServer, runtime);
  registerSessionQueryTools(inventoryServer, runtime);
  registerSessionMgmtTools(inventoryServer, runtime);
  registerPersistentSessionTools(inventoryServer, runtime);
  registerPersistentSessionSettingsTools(inventoryServer, runtime);
  registerClaudeRuntimeTools(inventoryServer, runtime);
  registerCatalogTools(inventoryServer, runtime);
  registerSkillsTools(inventoryServer, runtime);
  registerAgentConfigTools(inventoryServer, runtime);
  registerMultiNodeTools(inventoryServer, runtime);
  registerFolderTools(inventoryServer, runtime);
  registerCustomViewTools(inventoryServer, runtime);
  registerPageTools(inventoryServer, runtime);
  registerWorktreeTools(inventoryServer, runtime);
  registerRecurringJobTools(inventoryServer, runtime);
  registerOrchestratorTools(inventoryServer, runtime, Object.values(ownedAgentTools));
  registerCardOrchestrationTools(inventoryServer, runtime);
  registerExternalLlmTools(inventoryServer, runtime);
  registerChatUiTools(inventoryServer, runtime);
  registerPersistentReportTools(inventoryServer, runtime);
  registerAttachmentTools(inventoryServer, runtime);
  registerNodePairingTools(inventoryServer, runtime);
  registerWebhookTools(inventoryServer, runtime);
  registerSettingsApiTools(inventoryServer, runtime);
  registerNodeServicesObservationTool(inventoryServer, runtime);
  registerToolSequenceTool(inventoryServer, runtime, registeredTools);
  return server;
}
