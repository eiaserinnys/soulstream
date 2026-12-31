import { summaryInvocationRouteAuthRequirements } from "../summary-agent/summary_invocation_routes.js";
import { placementRequirements } from "../admin/page_placement_routes.js";
import { backendSetupAuthRequirements } from "../admin/backend_setup_routes.js";
import { auditRouteAuthRequirements } from "../audit/audit_routes.js";
import { installationSettingsRouteAuthRequirements } from "../admin/installation_settings_routes.js";
import { modelCatalogRouteAuthRequirements } from "../admin/model_catalog_routes.js";
import { persistentDefaultsRouteAuthRequirements } from "../admin/persistent_defaults_routes.js";
import { nodeResourceAlertRouteAuthRequirements } from "../admin/node_resource_alert_routes.js";
import { antigravityBackendRouteAuthRequirements } from "../admin/antigravity_backend_routes.js";
import { sessionIsolationRouteAuthRequirements } from "../admin/session_isolation_routes.js";
import { defaultExecutionNodeRouteAuthRequirements } from "../admin/default_execution_node_routes.js";
import { summarySettingsRouteAuthRequirements } from "../admin/summary_settings_routes.js";
import { mcpCentralRouteAuthRequirements } from "../mcp_central/routes.js";
import { conversationRouteAuthRequirements } from "../conversation/conversation_routes.js";
import { ownedAgentRouteAuthRequirements } from "../owned-agents/routes.js";
import { accessLinkRouteAuthRequirements } from "../external_access/access_link_routes.js";
import { outboundWebhookRouteAuthRequirements } from "../webhooks/outbound_routes.js";
import { inboundHookRouteAuthRequirements } from "../webhooks/inbound_hook_routes.js";
import { inboundWebhookRouteAuthRequirements } from "../webhooks/inbound_webhook_routes.js";
import { externalAccessPublicRouteAuthRequirements } from "../external_access/public_link_routes.js";
import { oauthRouteAuthRequirements } from "../oauth/oauth_routes.js";
import { connectedAppsRouteAuthRequirements } from "../oauth/connected_apps_routes.js";
import { mcpHostRouteAuthRequirements } from "../mcp/mcp_host_routes.js";
import { scheduleHostRouteAuthRequirements } from "../schedule/schedule_host_route.js";
import { archiveStorageRouteAuthRequirements } from "../admin/archive_storage_routes.js";
import { archiveRunRouteAuthRequirements } from "../admin/archive_run_routes.js";
import { r2SettingsRouteAuthRequirements } from "../admin/r2_settings_routes.js";
import { adminUsersRouteAuthRequirements } from "../admin/admin_users_routes.js";
import { handoverRequirements } from "../admin/agent_owners_routes.js";
import { librarianAuth } from "../librarian/librarian.js";
import { coordinatorSettingsRouteAuthRequirements } from "../session/coordinator_settings_routes.js";
import { cardDispatchSettingsRouteAuthRequirements } from "../cards/card_dispatch_settings_routes.js";
import { automationSettingsRouteAuthRequirements } from "../automation/routes.js";
import { atomRouteAuthRequirements } from "../atom/atom_routes.js";
import { atomConnectionRequirements } from "../atom/atom_connection_routes.js";
import { attachmentRouteAuthRequirements } from "../attachments/attachment_routes.js";
import { agentAttachmentRouteAuthRequirements } from "../attachments/agent_attachment_routes.js";
import { workerAttachmentRouteAuthRequirements } from "../attachments/worker_attachment_routes.js";
import { authRouteAuthRequirements } from "../auth/auth_routes.js";
import { boardAssetRouteAuthRequirements } from "../board/board_asset_routes.js";
import { boardItemRouteAuthRequirements } from "../board/board_item_routes.js";
import { flatFolderContentRouteAuthRequirements } from "../board/flat_folder_content_routes.js";
import { sessionConversationRouteAuthRequirements } from "../session/session_conversation_routes.js";
import { markdownDocumentRouteAuthRequirements } from "../board/markdown_document_routes.js";
import { cogitoRouteAuthRequirements } from "../cogito/cogito_routes.js";
import { executeProxyRouteAuthRequirements } from "../execute/execute_proxy_routes.js";
import { ephemeralLlmRouteAuthRequirements } from "../llm/ephemeral_llm_routes.js";
import { folderRouteAuthRequirements } from "../folders/folder_routes.js";
import { agentContextOverviewRouteAuthRequirements } from "../node/agent_context_overview_routes.js";
import { skillGuidesRouteAuthRequirements } from "../skills/skill_guides_routes.js";
import { nodeAgentProfileRouteAuthRequirements } from "../node/node_agent_profile_routes.js";
import { nodeClaudeAuthRouteAuthRequirements } from "../node/node_claude_auth_routes.js";
import { nodeGitSetupRouteAuthRequirements } from "../node/node_git_setup_routes.js";
import { nodeSnapshotRouteAuthRequirements } from "../node/node_snapshot_routes.js";
import { nodeWsRouteAuthRequirements } from "../node/ws_route.js";
import { nodePairingRouteAuthRequirements } from "../node_credentials/pairing_routes.js";
import { nodeReleaseRouteAuthRequirements } from "../node_releases/node_release_routes.js";
import { publicStatusRouteAuthRequirements } from "../public/public_status_routes.js";
import { pushRouteAuthRequirements } from "../push/push_routes.js";
import { sessionActionCommandRouteAuthRequirements } from "../session/session_action_command_routes.js";
import { sessionBackgroundScheduleRouteAuthRequirements } from "../session/session_background_schedule_routes.js";
import { sessionResumeAfterLimitRouteAuthRequirements } from "../session/session_resume_after_limit_routes.js";
import { sessionCatalogRouteAuthRequirements } from "../session/session_catalog_routes.js";
import { persistentSessionSettingsRouteAuthRequirements } from "../session/persistent_session_settings_routes.js";
import { sessionCommandRouteAuthRequirements } from "../session/session_command_routes.js";
import { sessionWorkspaceRouteAuthRequirements } from "../session/session_workspace_routes.js";
import { sessionHistoryRouteAuthRequirements } from "../session/session_history_routes.js";
import { deliveryRouteAuthRequirements } from "../session/delivery_routes.js";
import { sessionEventAttachmentRouteAuthRequirements } from "../session/session_event_attachment_routes.js";
import { sessionSnapshotRouteAuthRequirements } from "../session/session_snapshot_routes.js";
import { sseReplayRouteAuthRequirements } from "../sse/sse_replay_routes.js";
import { systemConfigRouteAuthRequirements } from "../system/system_config_routes.js";
import { userBackgroundRouteAuthRequirements } from "../user/user_background_routes.js";
import { userPreferencesRouteAuthRequirements } from "../user/user_preferences_routes.js";
import { bootstrapRouteAuthRequirements } from "../bootstrap/bootstrap_routes.js";
import { usageSummaryRouteAuthRequirements } from "../usage/usage_summary_routes.js";
import { sessionStatisticsRouteAuthRequirements } from "../usage/session_statistics_routes.js";
import { uiEventRouteAuthRequirements } from "../ui-events/ui_event_routes.js";
import { pageYjsRouteAuthRequirements } from "../page/page_yjs_route.js";
import { pageBrowserRouteAuthRequirements } from "../page/page_browser_routes.js";
import { plannerRouteAuthRequirements } from "../planner/planner_routes.js";
import { agentProfileRouteAuthRequirements } from "../node/agent_profile_routes.js";
import { agentPortraitRouteAuthRequirements } from "../node/agent_portrait_routes.js";
import { agentCharacterRouteAuthRequirements } from "../node/agent_character_routes.js";
import { contextBundleRouteAuthRequirements } from "../node/context_bundle_routes.js";
import { recurringJobRouteAuthRequirements } from "../recurring-jobs/recurring_job_routes.js";
import { persistentContextRouteAuthRequirements } from "../persistent-context/persistent_context_host_routes.js";
import { maintenanceRouteAuthRequirements } from "../maintenance/maintenance_routes.js";
import type { RouteCoverageOwner } from "./route_coverage.js";

export const routeCoverageOwners = [
  { owner: "conversation", authRequirements: conversationRouteAuthRequirements },
  { owner: "oauth", authRequirements: oauthRouteAuthRequirements },
  { owner: "oauth.connected-apps", authRequirements: connectedAppsRouteAuthRequirements },
  { owner: "audit", authRequirements: auditRouteAuthRequirements },
  { owner: "summary.invocation", authRequirements: summaryInvocationRouteAuthRequirements },
  { owner: "owned.agents", authRequirements: ownedAgentRouteAuthRequirements },
  { owner: "access.links", authRequirements: accessLinkRouteAuthRequirements },
  { owner: "webhooks.outbound", authRequirements: outboundWebhookRouteAuthRequirements },
  { owner: "webhooks.inbound", authRequirements: inboundHookRouteAuthRequirements },
  { owner: "webhooks.inbound.manage", authRequirements: inboundWebhookRouteAuthRequirements },
  { owner: "access.links.public", authRequirements: externalAccessPublicRouteAuthRequirements },
  { owner: "mcp.host", authRequirements: mcpHostRouteAuthRequirements },
  { owner: "mcp.central", authRequirements: mcpCentralRouteAuthRequirements },
  { owner: "schedule.host", authRequirements: scheduleHostRouteAuthRequirements },
  {owner:"admin.persistent-defaults",authRequirements:persistentDefaultsRouteAuthRequirements},
  {owner:"admin.node-resource-alerts",authRequirements:nodeResourceAlertRouteAuthRequirements},
  {owner:"admin.model-catalog",authRequirements:modelCatalogRouteAuthRequirements},
  {owner:"admin.antigravity-backend",authRequirements:antigravityBackendRouteAuthRequirements},
  {owner:"admin.backend-setup",authRequirements:backendSetupAuthRequirements},
  {owner:"admin.session-isolation",authRequirements:sessionIsolationRouteAuthRequirements},
  {owner:"admin.installation-settings",authRequirements:installationSettingsRouteAuthRequirements},
  {owner:"admin.default-execution-node",authRequirements:defaultExecutionNodeRouteAuthRequirements},
  {owner:"admin.summary-settings",authRequirements:summarySettingsRouteAuthRequirements},
  {owner:"librarian.settings",authRequirements:librarianAuth},
  {owner:"coordinator.settings",authRequirements:coordinatorSettingsRouteAuthRequirements},
  {owner:"cards.settings",authRequirements:cardDispatchSettingsRouteAuthRequirements},
  {owner:"automation.settings",authRequirements:automationSettingsRouteAuthRequirements},
  { owner: "admin.users", authRequirements: { ...adminUsersRouteAuthRequirements, ...handoverRequirements, ...placementRequirements, ...r2SettingsRouteAuthRequirements, ...archiveStorageRouteAuthRequirements, ...archiveRunRouteAuthRequirements } },
  { owner: "admin.atom", authRequirements: atomConnectionRequirements },
  { owner: "atom", authRequirements: atomRouteAuthRequirements },
  { owner: "attachments", authRequirements: { ...attachmentRouteAuthRequirements, ...agentAttachmentRouteAuthRequirements, ...workerAttachmentRouteAuthRequirements } },
  { owner: "auth", authRequirements: authRouteAuthRequirements },
  { owner: "board.assets", authRequirements: boardAssetRouteAuthRequirements },
  { owner: "board.items", authRequirements: boardItemRouteAuthRequirements },
  { owner: "folder.content", authRequirements: flatFolderContentRouteAuthRequirements },
  { owner: "cogito", authRequirements: cogitoRouteAuthRequirements },
  { owner: "team-search", authRequirements: { "GET /api/team-search": true } },
  { owner: "execute", authRequirements: executeProxyRouteAuthRequirements },
  { owner: "llm.ephemeral", authRequirements: ephemeralLlmRouteAuthRequirements },
  { owner: "folders", authRequirements: folderRouteAuthRequirements },
  { owner: "markdown.documents", authRequirements: markdownDocumentRouteAuthRequirements },
  { owner: "page.yjs", authRequirements: pageYjsRouteAuthRequirements },
  { owner: "page.browser", authRequirements: pageBrowserRouteAuthRequirements },
  { owner: "planner", authRequirements: plannerRouteAuthRequirements },
  { owner: "agent.profiles", authRequirements: agentProfileRouteAuthRequirements },
  { owner: "agent.portraits", authRequirements: agentPortraitRouteAuthRequirements },
  { owner: "agent.characters", authRequirements: agentCharacterRouteAuthRequirements },
  { owner: "context.bundles", authRequirements: contextBundleRouteAuthRequirements },
  { owner: "node.agent-profiles", authRequirements: nodeAgentProfileRouteAuthRequirements },
  { owner: "node.agent-context-overview", authRequirements: agentContextOverviewRouteAuthRequirements },
  { owner: "skill.guides", authRequirements: skillGuidesRouteAuthRequirements },
  { owner: "node.claude-auth", authRequirements: nodeClaudeAuthRouteAuthRequirements },
  { owner: "node.git-setup", authRequirements: nodeGitSetupRouteAuthRequirements },
  { owner: "node.snapshot", authRequirements: nodeSnapshotRouteAuthRequirements },
  { owner: "node.pairing", authRequirements: nodePairingRouteAuthRequirements },
  { owner: "node.releases", authRequirements: nodeReleaseRouteAuthRequirements },
  { owner: "node.ws", authRequirements: nodeWsRouteAuthRequirements },
  { owner: "public.status", authRequirements: publicStatusRouteAuthRequirements },
  { owner: "push", authRequirements: pushRouteAuthRequirements },
  { owner: "session.actions", authRequirements: sessionActionCommandRouteAuthRequirements },
  {
    owner: "session.background-schedule",
    authRequirements: sessionBackgroundScheduleRouteAuthRequirements,
  },
  {
    owner: "session.resume-after-limit",
    authRequirements: sessionResumeAfterLimitRouteAuthRequirements,
  },
  { owner: "session.catalog", authRequirements: sessionCatalogRouteAuthRequirements },
  { owner: "session.command", authRequirements: sessionCommandRouteAuthRequirements },
  { owner: "session.persistent-settings", authRequirements: persistentSessionSettingsRouteAuthRequirements },
  {
    owner: "session.history",
    authRequirements: {
      ...sessionHistoryRouteAuthRequirements,
      ...deliveryRouteAuthRequirements,
      ...sessionConversationRouteAuthRequirements,
      ...sessionEventAttachmentRouteAuthRequirements,
      ...sessionWorkspaceRouteAuthRequirements,
    },
  },
  { owner: "session.snapshot", authRequirements: sessionSnapshotRouteAuthRequirements },
  { owner: "sse.replay", authRequirements: sseReplayRouteAuthRequirements },
  { owner: "system.config", authRequirements: systemConfigRouteAuthRequirements },
  { owner: "user.background", authRequirements: userBackgroundRouteAuthRequirements },
  { owner: "user.preferences", authRequirements: userPreferencesRouteAuthRequirements },
  { owner: "bootstrap", authRequirements: bootstrapRouteAuthRequirements },
  { owner: "usage.summary", authRequirements: usageSummaryRouteAuthRequirements },
  { owner: "usage.statistics", authRequirements: sessionStatisticsRouteAuthRequirements },
  { owner: "ui.events", authRequirements: uiEventRouteAuthRequirements },
  { owner: "recurring.jobs", authRequirements: recurringJobRouteAuthRequirements },
  { owner: "persistent.context", authRequirements: persistentContextRouteAuthRequirements },
  { owner: "maintenance", authRequirements: maintenanceRouteAuthRequirements },
] as const satisfies readonly RouteCoverageOwner[];
