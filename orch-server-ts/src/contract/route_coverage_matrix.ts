import { installationSettingsRouteAuthRequirements } from "../admin/installation_settings_routes.js";
import { modelCatalogRouteAuthRequirements } from "../admin/model_catalog_routes.js";
import { persistentDefaultsRouteAuthRequirements } from "../admin/persistent_defaults_routes.js";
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
import { mcpHostRouteAuthRequirements } from "../mcp/mcp_host_routes.js";
import { scheduleHostRouteAuthRequirements } from "../schedule/schedule_host_route.js";
import { cardOrchestrationRouteAuthRequirements } from "../cards/card_orchestration_routes.js";
import { cardOrchestrationDecisionRouteAuthRequirements } from "../cards/card_orchestration_decision_routes.js";
import { r2SettingsRouteAuthRequirements } from "../admin/r2_settings_routes.js";
import { adminUsersRouteAuthRequirements } from "../admin/admin_users_routes.js";
import { cardDispatchSettingsRouteAuthRequirements } from "../cards/card_dispatch_settings_routes.js";
import { atomRouteAuthRequirements } from "../atom/atom_routes.js";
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
import type { RouteCoverageOwner } from "./route_coverage.js";

export const routeCoverageOwners = [
  { owner: "conversation", authRequirements: conversationRouteAuthRequirements },
  { owner: "oauth", authRequirements: oauthRouteAuthRequirements },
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
  {owner:"admin.model-catalog",authRequirements:modelCatalogRouteAuthRequirements},
  {owner:"admin.antigravity-backend",authRequirements:antigravityBackendRouteAuthRequirements},
  {owner:"admin.session-isolation",authRequirements:sessionIsolationRouteAuthRequirements},
  {owner:"admin.installation-settings",authRequirements:installationSettingsRouteAuthRequirements},
  {owner:"admin.default-execution-node",authRequirements:defaultExecutionNodeRouteAuthRequirements},
  {owner:"admin.summary-settings",authRequirements:summarySettingsRouteAuthRequirements},
  {owner:"cards.settings",authRequirements:cardDispatchSettingsRouteAuthRequirements},
  {owner:"cards.orchestration",authRequirements:{...cardOrchestrationRouteAuthRequirements,...cardOrchestrationDecisionRouteAuthRequirements}},
  { owner: "admin.users", authRequirements: { ...adminUsersRouteAuthRequirements, ...r2SettingsRouteAuthRequirements } },
  { owner: "atom", authRequirements: atomRouteAuthRequirements },
  { owner: "attachments", authRequirements: { ...attachmentRouteAuthRequirements, ...agentAttachmentRouteAuthRequirements, ...workerAttachmentRouteAuthRequirements } },
  { owner: "auth", authRequirements: authRouteAuthRequirements },
  { owner: "board.assets", authRequirements: boardAssetRouteAuthRequirements },
  { owner: "board.items", authRequirements: boardItemRouteAuthRequirements },
  { owner: "folder.content", authRequirements: flatFolderContentRouteAuthRequirements },
  { owner: "cogito", authRequirements: cogitoRouteAuthRequirements },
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
  { owner: "usage.summary", authRequirements: usageSummaryRouteAuthRequirements },
  { owner: "usage.statistics", authRequirements: sessionStatisticsRouteAuthRequirements },
  { owner: "ui.events", authRequirements: uiEventRouteAuthRequirements },
  { owner: "recurring.jobs", authRequirements: recurringJobRouteAuthRequirements },
  { owner: "persistent.context", authRequirements: persistentContextRouteAuthRequirements },
] as const satisfies readonly RouteCoverageOwner[];

// The route inventory fixture describes the retired Python server. New TS-only
// routes must be listed explicitly instead of being backfilled into that fixture.
export const tsOnlyRouteKeys = [
  ...Object.keys(conversationRouteAuthRequirements),
  ...Object.keys(oauthRouteAuthRequirements),
  "POST /api/auth/password-login",
  "GET /api/owned-agents", "POST /api/owned-agents", "PATCH /api/owned-agents/{id}",
  "POST /api/owned-agents/{id}/keys", "DELETE /api/owned-agents/{id}/keys/{keyId}", "POST /api/owned-agents/register-existing",
  "POST /api/access-links", "GET /api/access-links", "DELETE /api/access-links/{id}",
  "POST /api/webhooks/outbound", "GET /api/webhooks/outbound",
  "GET /api/webhooks/outbound/{id}/deliveries",
  "POST /api/webhooks/outbound/{id}/deliveries/{delivery_id}/redeliver",
  "PATCH /api/webhooks/outbound/{id}", "DELETE /api/webhooks/outbound/{id}",
  "POST /api/hooks/{grant_id}", "GET /api/hooks/{grant_id}/requests/{request_id}",
  "POST /api/webhooks/inbound", "GET /api/webhooks/inbound",
  "GET /api/webhooks/inbound/{id}/requests", "DELETE /api/webhooks/inbound/{id}",
  "GET /x/{key}", "POST /x/{key}/messages", "GET /x/{key}/messages/{requestId}",
  "GET /x/{key}/history", "POST /x/{key}/stop", "POST /x/{key}/hook",
  "POST /api/mcp/host/{tool}",
  ...Object.keys(mcpCentralRouteAuthRequirements),
  "POST /api/persistent-context/host/evaluate",
  "POST /api/attachments/sessions/multipart/init",
  "POST /api/attachments/sessions/multipart/complete",
  "POST /api/attachments/sessions/multipart/abort",
  "POST /api/attachments/agent-register",
  "POST /api/attachments/agent-output/validate",
  "GET /api/attachments/{attachment_id}",
  "GET /api/attachments/{attachment_id}/content",
  "GET /api/attachments/{attachment_id}/playback",
  "HEAD /api/attachments/{attachment_id}/content",
  "GET /api/attachments/worker/{attachment_id}/metadata",
  "GET /api/attachments/worker/{attachment_id}/content",
  "POST /api/cards/{id}/start-work",
  "POST /api/cards/{id}/questions/{qid}/withdraw",
  "POST /api/cards/{id}/execute",
  "POST /api/cards/{id}/items/{itemId}/confirm",
  "GET /api/cards/{id}/execution",
  "POST /api/cards/{id}/execution-settings",
  "GET /api/cards/{id}/messages",
  "GET /api/cards/{id}/progress",
  "POST /api/cards/{id}/messages",
  "GET /api/settings/card-orchestration",
  "PUT /api/settings/card-orchestration",
  "POST /api/card-orchestration/host/{operation}",
  "POST /api/schedules/host/{operation}",
  "POST /api/card-orchestration/decision/authorize",
  "POST /api/card-orchestration/worker/authorize",
  "WEBSOCKET /ws/node/control",
  "POST /api/node-pair/start",
  "POST /api/node-pair/poll",
  "GET /api/node/releases/current",
  "GET /api/node/releases/{source_commit}",
  "GET /api/nodes/{node_id}/model-presets",
  "GET /api/nodes/{node_id}/agents/context-overview",
  "GET /api/skill-guides",
  "GET /api/skill-guides/{name}/body",
  "POST /api/skill-guides/verify",
  "GET /api/nodes/{node_id}/claude-auth/accounts",
  "PATCH /api/nodes/{node_id}/claude-auth/accounts/{id}",
  "DELETE /api/nodes/{node_id}/claude-auth/accounts/{id}",
  "POST /api/nodes/{node_id}/claude-auth/logins",
  "GET /api/nodes/{node_id}/claude-auth/logins/{login_id}",
  "POST /api/nodes/{node_id}/claude-auth/logins/{login_id}/code",
  "DELETE /api/nodes/{node_id}/claude-auth/logins/{login_id}",
  "POST /api/nodes/{node_id}/agent-logins/{provider}",
  "GET /api/nodes/{node_id}/agent-logins/{login_id}",
  "POST /api/nodes/{node_id}/agent-logins/{login_id}/code",
  "DELETE /api/nodes/{node_id}/agent-logins/{login_id}",
  "GET /api/nodes/{node_id}/git",
  "PUT /api/nodes/{node_id}/git/identity",
  "POST /api/nodes/{node_id}/git/ssh-key",
  "POST /api/nodes/{node_id}/git/ssh-check",
  "POST /api/nodes/{node_id}/git/clones",
  "GET /api/nodes/{node_id}/git/clones/{clone_id}",
  "GET /api/usage/stream",
  "GET /api/admin/settings/model-catalog",
  "GET /api/admin/settings/model-catalog/discovered",
  "GET /api/model-catalog/runtime",
  "PUT /api/admin/settings/model-catalog",
  "GET /api/admin/settings/persistent-defaults",
  "PUT /api/admin/settings/persistent-defaults",
  "GET /api/admin/settings/antigravity-backend",
  "PUT /api/admin/settings/antigravity-backend",
  "GET /api/admin/settings/session-isolation",
  "GET /api/session-isolation/runtime",
  "PUT /api/admin/settings/session-isolation",
  "GET /api/admin/settings/publish-origins",
  "PUT /api/admin/settings/publish-origins",
  "GET /api/admin/settings/skill-catalogs",
  "PUT /api/admin/settings/skill-catalogs",
  "GET /api/admin/settings/system-timezone",
  "PUT /api/admin/settings/system-timezone",
  "GET /api/admin/settings/default-execution-node",
  "PUT /api/admin/settings/default-execution-node",
  "GET /api/admin/settings/summaries",
  "PUT /api/admin/settings/summaries",
  "GET /api/admin/settings/session-review-policy",
  "GET /api/admin/settings/board-r2",
  "PUT /api/admin/settings/board-r2",
  "POST /api/admin/settings/board-r2/check",
  "GET /api/admin/settings/attachment-r2",
  "PUT /api/admin/settings/attachment-r2",
  "POST /api/admin/settings/attachment-r2/check",

  "PUT /api/admin/settings/session-review-policy",
  "GET /api/sessions/{session_id}/conversation-context",
  "GET /api/sessions/{session_id}/delivery-failures",
  "GET /api/sessions/{session_id}/deliveries",
  "GET /api/deliveries/{delivery_id}",
  "GET /api/sessions/{session_id}/events/{event_id}",
  "GET /api/sessions/{session_id}/events/{event_id}/attachments",
  "GET /api/sessions/{session_id}/workspace",
  "GET /api/sessions/{session_id}/workspace/file",
  "GET /api/sessions/{session_id}/workspace/diff",
  "GET /api/sessions/{session_id}/resume-after-limit",
  "POST /api/sessions/{session_id}/resume-after-limit",
  "POST /api/ui-events",
  "GET /api/ui-events",
  "GET /api/ui-events/config",
  "GET /api/ui-events/installs",
  "GET /api/session-statistics",
  "GET /api/session-statistics/days/{date}",
  "GET /api/agent-portraits",
  "GET /api/agent-characters",
  "GET /api/agent-characters/{agent_id}/*",
  "GET /api/agent-portraits/{agent_id}",
  "HEAD /api/agent-portraits/{agent_id}",
  "PUT /api/agent-portraits/{agent_id}",
  "DELETE /api/agent-portraits/{agent_id}",
  "GET /api/agents/{agent_id}/portrait",
  "GET /api/context-bundles",
  "DELETE /api/context-bundles/{bundle_id}",
  "GET /api/context-bundles/{bundle_id}",
  "PUT /api/context-bundles/{bundle_id}",
  "GET /api/recurring-jobs",
  "POST /api/recurring-jobs",
  "POST /api/recurring-jobs/preview",
  "GET /api/recurring-jobs/{job_id}",
  "PATCH /api/recurring-jobs/{job_id}",
  "POST /api/recurring-jobs/{job_id}/run",
  "POST /api/recurring-jobs/{job_id}/archive",
  "GET /api/recurring-jobs/{job_id}/runs",
  "PATCH /api/planner/starred-folders/order",
  "GET /api/persistent-sessions",
  "GET /api/persistent-sessions/{session_id}",
  "DELETE /api/persistent-sessions/{session_id}/reports/{key}",
  "PUT /api/persistent-sessions/{session_id}",
  "POST /api/persistent-sessions",
  "POST /api/persistent-sessions/bootstrap",
  "GET /api/persistent-sessions/{session_id}/instructions",
  "POST /api/persistent-sessions/{session_id}/instructions",
  "PUT /api/persistent-sessions/{session_id}/instructions/{instruction_id}",
] as const;
