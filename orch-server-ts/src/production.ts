import { MainPas } from "./session/main_pas.js";
import { createSummaryInvocation, waitForSummaryTerminal } from "./summary-agent/summary_invocation.js";
import { registerMultiUserRoutes } from "./admin/multi_user_routes.js";
import { ensureHome, installHomeRetry, type FolderSync } from "./folders/homes.js";
import { WebSseNotificationChannel } from "./notifications/web_sse_notification_channel.js";
import { registerAgentTeams } from "./agent-teams/routes.js";
import { isBoardFolderAllowed, normalizeBoardAccess } from "./board/board_access.js";
import { createSessionNotificationSink } from "./notifications/session_notification_sink.js";
import { effectiveSessionPerson } from "./session/effective_session_person.js";
import { librarianTimer, type LibrarianOptions } from "./librarian/librarian.js";
import { createAtomAutoSync } from "./atom/atom_auto_sync.js";
import { RuntimeConfigRuleError } from "./system/runtime_config_issue.js";
import { StartupPreflightError } from "./runtime/startup_preflight.js";
import { claudePermissions, type Viewer } from "./usage/account_visibility.js";
import { createBackendPermissionResolver, turnIdentity } from "./session/backend_permission.js";
import { installAccess } from "./auth/install_access.js";
import { createSessionCommandAudit } from "./audit/session_command_audit.js";
import { createTurnAccess, requireTurn } from "./session/turn_access.js";
import { ExecuteProxyRouteError } from "./execute/execute_proxy_routes.js";
import { InstallationSettings } from "./settings/installation_settings.js";
import { ModelCatalogSettings } from "./settings/model_catalog_settings.js";
import { isDirectHumanSessionInput, recordDirectHumanSessionInput } from "./cards/card_human_session_input.js";
import { warnWhenProductionHasNoLogin } from "./auth/first_login_access.js";
import { SkillLintReportStore } from "./skills/skill_lint_report_store.js";
import { PersistentDefaultsSettings } from "./settings/persistent_defaults_settings.js";
import { NodeResourceAlertSettings } from "./settings/node_resource_alert_settings.js";
import { AntigravityBackendSettings, seedAntigravityBackend } from "./settings/antigravity_backend_settings.js";
import { SessionIsolationSettings } from "./settings/session_isolation_settings.js";
import { DefaultExecutionNodeSettings, type DefaultExecutionNodeLookup } from "./settings/default_execution_node_settings.js";
import { SummarySettings, seedSummarySettings } from "./settings/summary_settings.js";
import { readSummarySettingsSeed } from "./turn-summary/turn_summary_config.js";
import { McpCentralSyncService } from "./mcp_central/sync_service.js";
import { resolveAtomInstructionCredential } from "./mcp_central/atom_api_key.js";
import { createMcpTestPreviewService } from "./mcp_central/test_preview_service.js";
import { createMcpCentralRepository } from "./mcp_central/repository.js";
import { buildNodeSnapshot } from "./mcp_central/node_snapshot.js";
import { createAgentAccessProvider } from "./admin/agent_access.js";
import { createMcpCentralService, type McpCentralService } from "./mcp_central/service.js";
import { ModelPresetSecretSyncService } from "./model/model_preset_secret_sync_service.js";
import { modelPresetSecretReferences } from "./model/model_preset_secret_refs.js";
import { ConversationMessageService } from "./conversation/conversation_messages.js";
import { EventSearchOutboxWorker } from "./search/event_search_outbox_worker.js";
import { HandoverGate, guardMethods } from "./runtime/handover_gate.js";
import { closeNodeSocketsForHandover } from "./websocket_plugin.js";
import { createConversationMessagePorts } from "./conversation/conversation_message_ports.js";
import { ConversationService } from "./conversation/conversation_service.js";
import { ConversationCatalog } from "./conversation/conversation_catalog.js";
import { isLegacySystemRequest, isWorkerRequest, sessionCredentialMatchesNode, systemBearer, verifyServiceBearerAuthorization } from "./auth/service_bearer.js";
import { SqlOwnedAgentRepository } from "./owned-agents/repository.js";
import type { PublishPersistentReports } from "./session/persistent_report_service.js";
import { createReportTimelineAppender, type AppendReportTimeline } from "./session/report_timeline_publisher.js";
import { OwnedAgentService } from "./owned-agents/service.js";
import type { SessionOwnerResolver } from "./session/session_owner.js";
import { resolveAgentEffectivePermission, sessionToolOwner } from "./session/agent_effective_permission.js";
import type { AgentProfileRecord } from "./node/agent_profile_routes.js";
import { findModelPreset, findModelProvider, resolvePresetProvider, type ModelPreset, type ModelCatalogConfig } from "@soulstream/model-catalog";
import { projectRuntimeExecution } from "./node/agent_profile_execution.js";
import { isAskRun } from "./mcp/ask_assistant.js";
import { atomAttributionNextTurn } from "./session/single_run_person.js";
import { selectTurnAccounts, steeringNextTurn, requireWorkerScope, type ExecutionAccounts } from "./session/session_command_router.js";
import { knownModelCatalog, knownModelPresetsAndAliases } from "./model/model_catalog_source.js";
import { captureSteeringLaunchInvokers, readSteeringDeliveryInvokers, hasSteeringCompletionScope, setSteeringExecutionTurn } from "./session/steering_delivery_invoker.js";
import { ExternalEventsService, credentialOwner } from "./external_events/service.js";
import type { McpHostOptions } from "./mcp/types.js";
import {DashboardBuildInfo,OrchestratorLifecycle} from "./runtime/orchestrator_lifecycle.js";
import { createLiveAtomHttpClient } from "./runtime/live_atom_route_provider.js";
import type { SqlClient } from "./control_plane/control_plane_types.js";
// 500줄 예외: 프로덕션 composition root의 단일 조립 순서를 한 파일에서 검증한다.
// 도메인 동작은 각 service/repository 모듈에 있고, 이 파일은 연결만 소유한다.
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { FastifyInstance, FastifyListenOptions, FastifyRequest } from "fastify";
import type { ProfileUseAccess } from "./session/profile_use_access.js";
import { SERVICE_CALLER, isServiceCaller, type ServiceCaller } from "./auth/service_caller.js";

import { createApp, type CreateAppOptions } from "./app.js";
import { FlatFolderContentHost } from "./board/flat_folder_content_host.js";
import { MarkdownDocumentService } from "./board/markdown_document_service.js";
import { SessionFolderMoveRepository } from "./session/session_folder_move_repository.js";
import { SessionResourceAccessError, type SessionRequestAccessGuard } from "./session/session_resource_access.js";
import { SessionFolderMoveService } from "./session/session_folder_move_service.js";
import { broadcastCatalogDelta } from "./runtime/catalog_delta_broadcaster.js";
import { PageRepository } from "./page/page_repository.js";
import { readPageLinks } from "./page/read_page_links.js";
import { PageYjsService } from "./page/page_service.js";
import { SqlFolderProjectIdentityRepository } from "./folders/folder_project_identity_repository.js";
import { FolderProjectIdentityService } from "./folders/folder_project_identity_service.js";
import { SqlNodeCredentialRepository } from "./node_credentials/credential_repository.js";
import { NodeCredentialStore } from "./node_credentials/credential_store.js";
import type { NodeCredentialResolver } from "./node_credentials/types.js";
import { NodePairingService } from "./node_credentials/pairing_service.js";
import { starViewer, starEmail, personalPageFlags } from "./planner/person_stars.js";
import { PlannerRepository } from "./planner/planner_repository.js";
import {
  createEnvironmentConfigProvider,
  type OrchServerEnvironmentConfig,
  toOrchServerTsConfig,
} from "./config.js";
import { registerDashboardServing } from "./dashboard/dashboard_serving.js";
import { CodexEphemeralExecutor } from "./llm/codex_ephemeral_executor.js";
import { AntigravityEphemeralExecutor } from "./llm/antigravity_ephemeral_executor.js";
import { ClaudeEphemeralExecutor } from "./llm/claude_ephemeral_executor.js";
import type { EphemeralLlmRouteOptions } from "./llm/ephemeral_llm_routes.js";
import { InMemoryNodeRegistry, type NodeRegistryEvent } from "./node/registry.js";
import { resolveRegisteredAgentId } from "./node/agent_profile_lookup.js";
import { agentPortraitUrlFor } from "./node/agent_portrait_model.js";
import { createAgentPortraitSeedSink } from "./node/agent_portrait_seed.js";
import {
  EventIngressRepository,
  LiveEventIngressSqlProvider,
  type EventIngressWarnSink,
  type EventSessionEffectApplier,
} from "./node/event_ingress_repository.js";
import { FileEventIngressDeadLetterStore } from "./node/event_ingress_dead_letter_store.js";
import { pruneEventSearchIndex } from "./runtime/event_search_index_pruning.js";
import { deleteExpiredEventIngressReceipts } from "./node/event_ingress_receipt_retention.js";
import {
  queryEventIngressDeliveryLatency,
  type DeliveryLatencySql,
} from "./node/event_ingress_delivery_latency.js";
import { applyEventSessionEffect } from "./node/event_session_effect_applier.js";
import { applyEventFeedProjection } from "./node/event_feed_projection_applier.js";
import { createSessionReconciliationSink } from "./node/session_reconciliation_sink.js";
import { runnerInventoryCommandType } from "./node/registry_helpers.js";
import { PendingNodeCommandRejectedError } from "./node/pending_commands.js";
import { RUNNER_INVENTORY_COMMAND_TIMEOUT_MS } from "./node/node_timeouts.js";
import {
  DELIVERY_CLAIM_TTL_MS,
  nodeRejectionDetailsSuffix,
  releaseDeliveryAttemptAfterSendFailure,
} from "./control_plane/session_delivery_release.js";
import { createSessionCacheSeedSink } from "./node/session_cache_seed_sink.js";
import { ReleaseActivationReceiptRepository } from "./node/release_activation_receipt_repository.js";
import { createExpoPushProvider } from "./push/expo_push_provider.js";
import {
  LiveDatabaseSchemaProvider,
  type PublicDatabaseSchemaProvider,
} from "./public/database_schema_provider.js";
import {
  PushNotifier,
  SessionForegroundObserverTracker,
} from "./push/push_notifier.js";
import { normalizeUserPreferences, notificationPreferencesFromUserPrefs } from "./user/user_preferences_routes.js";
import { createProductionOutboundWebhook } from "./webhooks/production_wiring.js";
import { ConversationHistory } from "./conversation/conversation_history.js";
import { ExternalAccessGrantRepository } from "./external_access/external_access_grant_repository.js";
import {
  createExternalInterventionDispatch,
  ExternalInputService,
} from "./external_access/external_input_service.js";
import { ExternalAccessTokenBucket } from "./external_access/external_access_token_bucket.js";
import { ExternalReplySignal } from "./external_access/external_reply_signal.js";
import { executeInterruptCommand, executeInterveneCommand } from "./session/session_action_command_errors.js";
import type { OutboundWebhookService } from "./webhooks/outbound_service.js";
import {
  createOrchestratorRuntimeServices,
  type OrchestratorRuntimeServices,
} from "./runtime/composition.js";
import { purgeArchiveDeletions } from "./archive/index.js";
import { createArchiveRunService } from "./archive/run_service.js";
import { createArchiveStorageSettings } from "./archive/settings.js";
import { createArchiveThawService, type ThawService } from "./archive/thaw_service.js";
import { createR2StorageResolver } from "./runtime/r2_storage_resolver.js";
import { readR2Settings, updateR2Settings } from "./system/r2_settings.js";
import { registerRuntimeConfigRoutes } from "./admin/runtime_config_routes.js";
import { registerWorkerRuntimeConfigRoutes } from "./runtime/worker_runtime_config_routes.js";
import {
  extractCentralRuntimeSeedFromEnv,
  mergeCentralRuntimeConfigIntoOrchConfig,
} from "./system/runtime_config_resolver.js";
import {
  RuntimeConfigError,
  getCentralRuntimeConfig,
  seedCentralRuntimeConfigIfAbsent,
  type CentralRuntimeConfigValidator,
} from "./system/runtime_config_store.js";
import { OrchestratorMaintenanceService } from "./runtime/orchestrator_maintenance_service.js";
import { createOrchestratorMemoryStatsCollector } from "./runtime/orchestrator_memory_stats.js";
import { createLiveDbCatalogRepository } from "./runtime/live_db_catalog_repository.js";
import { broadcastCatalogSnapshot } from "./runtime/live_folder_mutation_broadcaster.js";
import { broadcastTargetedSessionCatalogDelta } from
  "./runtime/live_session_catalog_mutation_broadcaster.js";
import { boardItemsDelta } from "@soulstream/wire-schema/catalog";
import { isTerminalSessionStatus } from "./session/session_status.js";
import {
  createProductionSearchPool,
  createWorkstationSqlResolver,
  type LiveDbSqlResolver,
  type LivePostgresSql,
} from "./runtime/live_db_sql.js";
import type { LiveProviderDependencies } from "./runtime/live_provider_dependencies.js";
import {
  createLiveOrchestratorProviderBundle,
  type LiveOrchestratorProviderBundle,
} from "./runtime/live_provider_factory.js";
import { createLivePushRegistrationRepository } from "./runtime/live_push_registration_repository.js";
import { createLiveUiEventRepository } from "./runtime/live_ui_event_repository.js";
import { createPageUpdatedEmitter } from "./runtime/page_updated_broadcaster.js";
import { createCardDispatchRuntime } from "./cards/card_dispatch_runtime.js";
import { AutomationEngine } from "./automation/engine.js";
import { createAutomationRuntime } from "./automation/runtime.js";
import { isRecurringDispatchPaused, readAutomationSettings } from "./automation/recurring_facade.js";
import type { Sql as AutomationSql } from "./automation/types.js";
import { CardDispatchRepository } from "./cards/card_dispatch_repository.js";
import { cardNotificationRecipients } from "./cards/card_question_board.js";
import { cardAllowedFolderIds, cardRouteErrorResponse } from "./cards/card_route_body.js";
import { createCardCommentAttachmentUploader } from "./cards/card_comment_attachment_upload.js";
import { applyCardQuestionReply } from "./session/card_question_reply.js";
import { dashboardFolderActor } from "./folders/folder_workspace_routes.js";
import { FolderContentSqlResolver } from "./board/folder_content_sql.js";
import { relayCanonicalErrorTx } from "./cards/card_work_error_delivery.js";
import type { RepositorySql } from "./cards/control_plane/card_types.js";
import type { CardDispatcher } from "./cards/card_dispatcher.js";
import { createScheduleRepositoryProvider } from "./schedule/schedule_host_runtime.js";
import { createSqlMaintenanceReadProvider } from "./maintenance/maintenance_routes.js";
import { createFolderControlPlaneServiceProvider } from "./folders/folder_control_plane_runtime.js";
import { createPersistenceHostRepositoryProvider } from "./control_plane/persistence_host_runtime.js";
import type { SessionDeliveryFailure } from "./control_plane/persistence_host_routes.js";
import { resetSessionStatisticsTimezone } from "./usage/session_statistics_daily_service.js";
import { SessionStoryReadRepository } from "./control_plane/repositories/session_story_read_repository.js";
import { SessionDeliveryLookupRepository } from "./control_plane/repositories/session_delivery_lookup_repository.js";
import { createPersistentContextCandidateRepositories } from "./persistent-context/persistent_context_candidates.js";
import { PersonalMatches } from "./persistent-context/personal_matches.js";
import { createPersistentContextService } from "./persistent-context/persistent_context_service.js";
import { SqlRecurringJobRepository } from "./recurring-jobs/repository.js";
import { RecurringJobService } from "./recurring-jobs/service.js";
import { RecurringJobScheduler } from "./recurring-jobs/scheduler.js";
import { createProductionRecurringJobWiring } from "./recurring-jobs/production_wiring.js";
import { createRecurringJobTargetValidator } from "./recurring-jobs/target_validator.js";
import {
  createRecurringSession,
  type CreateRecurringSessionInput,
} from "./session/recurring_session_creation.js";
import type { RecurringJob, RecurringJobRun } from "./recurring-jobs/types.js";
import type { SessionDeliveryRepository } from
  "./control_plane/repositories/session_delivery_repository.js";
import { isRemovedTargetWorktree } from
  "./control_plane/repositories/session_delivery_recovery_repository.js";
import type { LiveSystemPortraitAssetBoundary } from "./runtime/live_system_config_route_provider.js";
import { ClaudeAccountReloginNotifier } from "./usage/claude_account_relogin_notifier.js";
import { SessionStatisticsUpdateNotifier } from "./usage/session_statistics_update_notifier.js";
import { UsageSummaryService } from "./usage/usage_summary_service.js";
import { createSqlClaudeCentralAccountRepository } from "./claude_central/account_repository.js";
import { createSqlClaudeCentralSettingsRepository } from "./claude_central/settings_repository.js";
import { ClaudeCentralService } from "./claude_central/service.js";
import { SessionDeletionRepository } from "./session/session_deletion_repository.js";
import { SessionDeletionService } from "./session/session_deletion_service.js";
import { ChildSessionCheckRepository } from "./session/child_session_check_repository.js";
import { SessionStartAbortRepository } from "./session/session_start_abort_repository.js";
import { SESSION_START_ABORT_SOURCE, SessionStartAbortCheckService } from "./session/session_start_abort_check.js";
import {
  CHILD_SESSION_CHECK_SOURCE,
  ChildSessionCheckService,
} from "./session/child_session_check_service.js";
import {
  PERSISTENT_NODE_CONNECT_SOURCE,
  PersistentNodeConnectNotifier,
} from "./session/persistent_node_connect_notifier.js";
import { NodeResourceAlertMonitor } from "./node/resource_alert_monitor.js";
import { readResumableCardsSummary } from "./node/resumable_cards_lookup.js";
import { sessionDeliveryInterventionPayload } from
  "./session/session_delivery_intervention_payload.js";
import { PersistentSessionSettingsService } from "./session/persistent_session_settings_service.js";
import { executeCreateSessionRoute } from "./session/session_command_routes.js";
import { registerDeferredAgentMessage } from "./session/deferred_agent_message.js";
import { authorizeWorkerAgentSteering } from "./session/worker_agent_steering.js";
import {
  executeSessionIntervention,
  type SessionActionInlineAttachmentUpload,
} from "./session/session_action_command_routes.js";
import {
  createLiveTurnSummaryPipeline,
  type LiveTurnSummaryPipeline,
  type LiveTurnSummaryProductionOverrides,
} from "./turn-summary/live_turn_summary_pipeline.js";
import { resolveAntigravityCliPath, resolveCodexCliPath } from "@soulstream/executable-path";
import { anyStringOrEmpty } from "./http/input_helpers.js";

export type ProductionApplication = {
  readonly backendPermissions?: ReturnType<typeof createBackendPermissionResolver>;
  readonly app: FastifyInstance;
  readonly effectiveConfig?: OrchServerEnvironmentConfig;
  readonly startBackground: () => Promise<void>;
  readonly closeResources: () => Promise<void>;
  readonly closeHandoverResources?: () => Promise<void>;
  readonly beginShutdown?: () => Promise<void>;
  readonly stopBackground?: () => Promise<void>;
  readonly fenceWrites?: () => Promise<void>;
  readonly resumeBackground?: () => Promise<void>;
  readonly waitForPendingCommands?: () => Promise<void>;
  readonly closePages?: () => Promise<void>;
  readonly markOwner?: () => void;
};

export type ShutdownStageReporter = (step: string) => void;

export type ProductionApplicationFactory = (
  config: OrchServerEnvironmentConfig,
  context: {
    readonly warn: (message: string) => void;
    /** Names the shutdown step about to start, for the entrypoint's deadline log. */
    readonly onShutdownStage?: ShutdownStageReporter;
  },
) => Promise<ProductionApplication>;

export type LiveProductionApplicationOverrides = {
  readonly sqlResolver?: LiveDbSqlResolver;
  readonly pageGate?: HandoverGate;
} & LiveTurnSummaryProductionOverrides;

export type CreateProductionOrchestratorOptions = {
  readonly config: OrchServerEnvironmentConfig;
  readonly applicationFactory?: ProductionApplicationFactory;
  readonly warn?: (message: string) => void;
  readonly onShutdownStage?: ShutdownStageReporter;
  readonly handover?: boolean;
};

export type ProductionOrchestrator = {
  readonly app: FastifyInstance;
  readonly listen: () => Promise<string>;
  readonly close: () => Promise<void>;
  readonly pageGate: HandoverGate;
  readonly stopBackground: () => Promise<void>;
  readonly fenceWrites: () => Promise<void>;
  readonly resumeBackground: () => Promise<void>;
  readonly stopListening: () => void;
  readonly waitForPendingCommands: () => Promise<void>;
  readonly closeNodeSockets: () => void;
  readonly closePages: () => Promise<void>;
  readonly closeForHandover: () => Promise<void>;
};

export function createRunnerInventoryCommand(
  registry: Pick<InMemoryNodeRegistry, "createCommand">,
  nodeId: string,
  capabilities: unknown,
) {
  const type = runnerInventoryCommandType(capabilities);
  return registry.createCommand(
    nodeId,
    { type },
    type === "list_runner_inventory"
      ? { timeoutMs: RUNNER_INVENTORY_COMMAND_TIMEOUT_MS }
      : {},
  );
}

/**
 * Handover overlaps the old and new listeners with SO_REUSEPORT. Windows has no such socket option and rejects the
 * listen with ENOTSUP; there the handover still runs on the Postgres locks, the new listener just cannot overlap.
 */
export function handoverReusesPort(handover: boolean | undefined, platform: NodeJS.Platform): boolean {
  return handover === true && platform !== "win32";
}

export async function createProductionOrchestrator(
  options: CreateProductionOrchestratorOptions,
): Promise<ProductionOrchestrator> {
  const startupWarnings: string[] = [];
  const pageGate = new HandoverGate();
  let warningSink: (message: string) => void = options.warn
    ?? ((message) => startupWarnings.push(message));
  const warn = (message: string) => warningSink(message);
  const application = await (
    options.applicationFactory === undefined
      ? (config: OrchServerEnvironmentConfig, context: {
          readonly warn: (message: string) => void;
          readonly onShutdownStage?: ShutdownStageReporter;
        }) => createLiveProductionApplication(config, context, { ...(options.handover ? { pageGate } : {}) })
      : options.applicationFactory
  )(options.config, { warn, onShutdownStage: options.onShutdownStage });
  if (options.warn === undefined) {
    warningSink = (message) => application.app.log.warn(message);
    for (const message of startupWarnings) warningSink(message);
  }
  await registerDashboardServing(application.app, {
    dashboardDir: application.effectiveConfig?.dashboard_dir ?? options.config.dashboard_dir,
    warn,
  });

  let startAttempted = false;
  let closed = false;
  let listenerClosed: Promise<void> | undefined;
  return {
    app: application.app,
    pageGate,
    async listen() {
      if (closed) throw new Error("Production orchestrator is already closed");
      if (startAttempted) throw new Error("Production orchestrator listen() may only run once");
      startAttempted = true;
      try {
        application.markOwner?.();
        await application.startBackground();
        return await application.app.listen({
          host: options.config.host,
          port: options.config.port,
          ...(handoverReusesPort(options.handover, process.platform) ? { reusePort: true } : {}),
        } as FastifyListenOptions & { reusePort?: boolean });
      } catch (error) {
        if (options.handover) await pageGate.close();
        await closeApplication(application);
        closed = true;
        throw error;
      }
    },
    async close() {
      if (closed) return;
      closed = true;
      await closeApplication(application, options.onShutdownStage);
    },
    stopBackground: async () => await application.stopBackground?.(),
    fenceWrites: async () => await application.fenceWrites?.(),
    resumeBackground: async () => await application.resumeBackground?.(),
    stopListening() { listenerClosed = new Promise<void>(resolve => application.app.server.close(() => resolve())); },
    waitForPendingCommands: async () => await application.waitForPendingCommands?.(),
    closeNodeSockets: () => closeNodeSocketsForHandover(application.app),
    closePages: async () => await application.closePages?.(),
    async closeForHandover() {
      await application.beginShutdown?.();
      await Promise.race([listenerClosed, new Promise<void>(resolve => setTimeout(resolve, 10_000))]);
      if (!closed) { closed = true; await closeApplication(application, options.onShutdownStage, true); }
    },
  };
}

const SESSION_SEARCH_SLOW_WARN_MS = 3_000;
const SESSION_DOCUMENT_INDEX_WARMUP_DELAY_MS = 10_000;
/** On handover exit, a stop that is still running gets this long before the next shutdown step. */
const HANDOVER_BACKGROUND_STOP_WAIT_MS = 5_000;
function unrestrictedPageGate(): HandoverGate { const gate = new HandoverGate(); gate.open(); return gate; }

export function resolveExecutionBackend(
  presets: readonly Pick<ModelPreset, "id" | "backend">[],
  storedPreset: string | null | undefined,
  profileBackend: string | null | undefined,
  sessionType: string | null | undefined,
): string | undefined {
  if (sessionType === "llm") return "llm";
  return presets.find(preset => preset.id === storedPreset)?.backend ?? profileBackend ?? undefined;
}

export function claudeEndpointClassifier(
  presets: readonly ModelPreset[],
  catalog: ModelCatalogConfig,
  profile: Pick<AgentProfileRecord, "defaultPreset" | "env" | "node_bindings"> | null,
  storedPreset?: string | null,
  model?: string | null,
): ExecutionAccounts["customEndpoint"] {
  const literalModel = model?.trim();
  return (nodeId, selected) => {
    const presetId = selected ?? storedPreset ?? (literalModel ? undefined : profile?.defaultPreset);
    const preset = presets.find(p => p.id === presetId);
    // A resolved preset replaces the profile environment, even when its own env is absent.
    if (preset) {
      return resolvePresetProvider(preset, catalog) === "kimi" || preset.env?.ANTHROPIC_BASE_URL !== undefined;
    }
    return (literalModel != null && literalModel !== "" && findModelProvider(catalog, literalModel) === "kimi")
      || (profile != null && projectRuntimeExecution(profile, nodeId).env?.ANTHROPIC_BASE_URL !== undefined);
  };
}

export async function createLiveProductionApplication(
  bootstrapConfig: OrchServerEnvironmentConfig,
  context: {
    readonly warn: (message: string) => void;
    readonly onShutdownStage?: ShutdownStageReporter;
  },
  overrides: LiveProductionApplicationOverrides,
): Promise<ProductionApplication> {
  const sqlResolver = overrides.sqlResolver ??
    createWorkstationSqlResolver(bootstrapConfig.database_url, bootstrapConfig.postgres_max_connections);
  const resolveSqlClient = async () => await sqlResolver.resolveSql() as unknown as SqlClient;
  const validateCentralRuntimeConfig = createCentralRuntimeConfigValidator(bootstrapConfig, sqlResolver);
  const config = await loadEffectiveRuntimeConfig(
    bootstrapConfig,
    resolveSqlClient,
    validateCentralRuntimeConfig,
    (message) => context.warn(message),
  );
  const buildInfo=await DashboardBuildInfo.open(config.dashboard_dir,config.environment);
  const appConfig = toOrchServerTsConfig(config);
  const configProvider = createEnvironmentConfigProvider(config);
  const registry = new InMemoryNodeRegistry({ antigravityEnabled: () => antigravityBackend.enabled() });
  const modelCatalog = new ModelCatalogSettings(
    resolveSqlClient, context.warn,
    () => registry.listAdvertisedModelPresets(),
  );
  await modelCatalog.start();
  const antigravityBackend = new AntigravityBackendSettings(resolveSqlClient, context.warn);
  try {
    const { presets } = modelCatalog.snapshot();
    if (presets.length > 0) await seedAntigravityBackend(
      await resolveSqlClient(),
      presets.filter(preset => preset.backend === "antigravity").map(preset => preset.id),
      message => context.warn(message),
    );
  } catch (error) {
    context.warn(`Failed to seed Antigravity backend setting: ${String(error)}`);
  }
  await antigravityBackend.start();
  const sessionIsolationSettings = new SessionIsolationSettings(resolveSqlClient, context.warn);
  await sessionIsolationSettings.start();
  const defaultExecutionNode = new DefaultExecutionNodeSettings(resolveSqlClient, context.warn, config.default_execution_node_id);
  await defaultExecutionNode.start();
  const deleteStatisticsBatches = async () => {
    const sql = await resolveSqlClient();
    await sql`DELETE FROM session_statistics_daily_batches`;
  };
  let resetStatistics = () => resetSessionStatisticsTimezone(undefined, deleteStatisticsBatches);
  const installationSettings = new InstallationSettings(resolveSqlClient, context.warn, {
    skillCatalogNodeId: config.skill_catalog_node_id || null, domainCatalogNodeId: config.domain_catalog_node_id || null,
  }, config.system_timezone, () => resetStatistics());
  await installationSettings.start();
  const persistentDefaults = new PersistentDefaultsSettings(
    resolveSqlClient, modelCatalog, context.warn,
    () => antigravityBackend.enabled(),
  );
  await persistentDefaults.start();
  const nodeResourceAlertSettings = new NodeResourceAlertSettings(resolveSqlClient, context.warn);
  await nodeResourceAlertSettings.start();
  const summarySettings = new SummarySettings(resolveSqlClient, persistentDefaults, context.warn);
  const searchDbConnectionFactory = createProductionSearchPool(config.database_url);
  // Keep Cogito SQL contention off the pool used by UI reads and recall.
  const cogitoSearchPool = createProductionSearchPool(config.database_url);
  const reportSearchCancelError = (error: unknown) => {
    context.warn(`Search database cancellation failed; closing request-owned connection: ${String(error)}`);
  };
  const sessionFolderMoveService = new SessionFolderMoveService({
    repository: new SessionFolderMoveRepository(sqlResolver),
    onFoldersMoveCommitted: async (folderIds) => {
      for (const folderId of folderIds) runtimeServices.sessionBroadcaster.append({ type: "folder_updated", folderId });
    },
    onCardsMoveCommitted: async (cards) => {
      for (const card of cards) {
        runtimeServices.sessionBroadcaster.append({ type: "card_updated", cardId: card.cardId, folderId: card.sourceFolderId,
          actorKind: "system", changeScopes: ["deleted"], removedFromScope: true });
        runtimeServices.sessionBroadcaster.append({ type: "card_updated", cardId: card.cardId, folderId: card.folderId,
          actorKind: "system", sourceFolderId: card.sourceFolderId, changeScopes: ["summary", "detail"] });
        try { await (await persistenceRepositoryProvider()).persistentReports?.syncCard(card.cardId); }
        catch (error) { context.warn(`Board refresh after moving ${card.cardId} failed: ${String(error)}`); }
      }
    },
  });
  const sessionDeletionService = new SessionDeletionService({
    repository: new SessionDeletionRepository(sqlResolver, {
      onCardsUpdated: ({ cardId, folderId }) => {
        runtimeServices.sessionBroadcaster.append({ type: "card_updated", cardId, folderId });
      },
    }),
  });
  let publishPersistentReports: PublishPersistentReports = () => undefined;
  let appendReportTimeline: AppendReportTimeline = async () => undefined;
  const persistenceRepositoryProvider = createPersistenceHostRepositoryProvider(
    sqlResolver,
    sessionDeletionService,
    searchDbConnectionFactory,
    reportSearchCancelError,
    updates => publishPersistentReports(updates),
    (sessionId, event) => appendReportTimeline(sessionId, event),
    persistentDefaults,
  );
  const recurringJobRepository = new SqlRecurringJobRepository(sqlResolver);
  let backgroundActive = false;
  const nodeRecoveryTasks = new Set<Promise<void>>();
  let cardDispatchRuntime: Awaited<ReturnType<typeof createCardDispatchRuntime>> | undefined;
  const applyCardWorkErrorEffect = createCardWorkErrorSessionEffectApplier();
  // 앱 로거는 여기서 아직 없으므로 startupWarnings를 거쳐 앱 로거로 넘어가는
  // context.warn에 연결한다. 구조화 필드는 문장에 실어 pino 스트림 안에 남긴다.
  const eventIngressWarn: EventIngressWarnSink = (fields, message) =>
    context.warn(`${message}: ${JSON.stringify(fields)}`);
  const deadLetterStore = new FileEventIngressDeadLetterStore(resolve(
    dirname(fileURLToPath(import.meta.url)), "..", ".local", "event-ingress-dead-letter",
  ));
  const sessionStatisticsUpdates = new SessionStatisticsUpdateNotifier({
    onError: (error) => context.warn(warningMessage("Session statistics update listener failed", error)),
  });
  const eventSearchOutboxWorker = new EventSearchOutboxWorker({
    resolveSql: () => sqlResolver.resolveSql(),
    warn: context.warn,
  });
  const eventIngressRepository = new EventIngressRepository(
    new LiveEventIngressSqlProvider(sqlResolver),
    applyCardWorkErrorEffect,
    deadLetterStore,
    {
      modelCatalog: persistentDefaults,
      warn: eventIngressWarn,
      onSessionStatisticsFactsInserted: () => sessionStatisticsUpdates.notify(),
      onEventsCommitted: () => eventSearchOutboxWorker.poke(),
    },
    applyEventFeedProjection,
  );
  const eventIngressCommitter = createCardWorkErrorIngressCommitter(
    eventIngressRepository,
    async (sessionId, eventId) => await cardDispatchRuntime?.kickCanonicalWorkError(sessionId, eventId),
  );
  const pageRepository = new PageRepository(sqlResolver);
  const folderProjectIdentityRepository = new SqlFolderProjectIdentityRepository(sqlResolver);
  const plannerRepository = new PlannerRepository(sqlResolver);

  const access = installAccess(sqlResolver, async () => Boolean(config.dashboard_admin_password));
  if (config.legacy_service_access === "on") await access.checkStartup();
  if (!config.dashboard_admin_password && !config.tailscale_auth_enabled && !["dev", "development"].includes(config.environment.toLowerCase())) {
    const providers = await (await sqlResolver.resolveSql())`SELECT 1 FROM oidc_providers WHERE enabled = TRUE LIMIT 1`;
    warnWhenProductionHasNoLogin({ ...config, oidc_enabled: providers.length > 0 }, context.warn);
  }
  if (!config.typesafe_api_key) {
    context.warn("TYPESAFE_API_KEY is not configured; expanded session search will use local ranking.");
  }
  const liveSql = await sqlResolver.resolveSql();
  const provisionHome = (email: string): Promise<void> => ensureHome(liveSql, email, folderSync, overrides.pageGate);
  const dbCatalogRepository = createLiveDbCatalogRepository({
    provisionHome,
    syncMainPasName: async (id): Promise<void> => mainPas.syncName(id),
    systemTimezone: installationSettings.systemTimezone,
    sqlResolver,
    searchDbConnectionFactory: cogitoSearchPool,
    configProvider,
    registry,
    typesafeApiKey: config.typesafe_api_key,
    warn: context.warn,
    onSearchCancelError: reportSearchCancelError,
    onSearchTiming: (timing) => {
      if (timing.status !== "partial" && timing.totalMs <= SESSION_SEARCH_SLOW_WARN_MS) return;
      context.warn(`session search ${timing.status}: ${JSON.stringify(timing)}`);
    },
    sessionDeletion: sessionDeletionService,
    sessionMoves: sessionFolderMoveService,
  });
  const pushRepository = createLivePushRegistrationRepository({ sqlResolver });
  const uiEventRepository = createLiveUiEventRepository({ sqlResolver });
  const foregroundObservers = new SessionForegroundObserverTracker();
  const sessionCacheSeed = createSessionCacheSeedSink({
    registry,
    repository: dbCatalogRepository,
    logError: (error, message) => context.warn(`${message}: ${String(error)}`),
    onNodeReady: (nodeId, connectionId) => {
      if (!backgroundActive) return Promise.resolve();
      const task = (async () => {
      try {
        await replayPendingImmediateDeliveriesForNode({
          nodeId,
          connectionId,
          profileUse: providers.profileUse,
          deliveries: (await persistenceRepositoryProvider()).deliveries,
          sessionRouter: runtimeServices.sessionRouter,
          sessionBridge: runtimeServices.sessionBridge,
          moveToPersistentRunNode: providers.runtime.sessionActionCommandRoutes.moveToPersistentRunNode,
          warn: context.warn,
        });
      } finally {
        try {
          if (backgroundActive) await cardDispatchRuntime?.kickPendingWorkForNode(nodeId);
        } catch (error) {
          context.warn(warningMessage(`pending card work recovery failed for ${nodeId}`, error));
        }
      }
      })();
      nodeRecoveryTasks.add(task);
      void task.finally(() => nodeRecoveryTasks.delete(task)).catch(() => {});
      return task;
    },
  });
  const liveIdentity = async (node: string) => usageSummaryService?.codexIdentity(node) ?? "unknown";
  const backendPermissions = createBackendPermissionResolver(() => sqlResolver.resolveSql(), liveIdentity);
  const accountViewer = async (email: string): Promise<Viewer | null> => {
    const user = await dbCatalogRepository.adminUsersRepository.findUserByEmail(email);
    if (!user || user.disabled) return null;
    if (user.isAdmin) return "admin";
    if (!user.id) throw new Error("Backend permissions unavailable");
    return backendPermissions({ kind: "user", id: user.id });
  };
  const mainPas: MainPas = new MainPas({
    sql: liveSql, provisionHome, language: config.install_language,
    broadcastRename: async id => broadcastTargetedSessionCatalogDelta(
      dbCatalogRepository.folderRouteProvider, runtimeServices.sessionBroadcaster, [id]),
    remove: id => providers.sessionCatalogRoutes.provider.deleteSession(id),
    async canUse(user, agent) {
      return !!providers.profileUse && (await providers.profileUse.resolve({ user })).allows(agent);
    },
    async models(email, node) {
      const viewer = await accountViewer(email);
      if (!viewer) return [];
      return providers.modelPresetAvailability.listForNode(node, viewer === "admin" ? viewer : { ...viewer, restricted: true }) ?? [];
    },
  });
  const webNotifications = new WebSseNotificationChannel();
  const pushNotifier = new PushNotifier({
    webNotifications,
    canRead: (email, refs) => notificationRecipients.canRead(email, refs),
    canSeeClaudeAccount: async (email, id) => {
      const viewer = await accountViewer(email);
      if (!viewer) return false;
      if (viewer === "admin") return true;
      const { can_use, can_manage } = claudePermissions(viewer, id);
      return can_use || can_manage;
    },
    provider: createExpoPushProvider(),
    repository: pushRepository,
    catalog: dbCatalogRepository.folderRouteProvider,
    resolveNodeEmail: (nodeId) =>
      anyStringOrEmpty(registry.getUserInfo(nodeId).email) || config.allowed_email || undefined,
    loadNotificationPreferences: async (email) => {
      const row = await dbCatalogRepository.userPreferencesRepository.get(email);
      return notificationPreferencesFromUserPrefs(row?.prefs);
    },
    loadRecipientLanguage: async (email) => {
      const preferences = await dbCatalogRepository.userPreferencesRepository.get(email.toLowerCase());
      return normalizeUserPreferences(preferences?.prefs).language;
    },
    onWarning: (message, error) => context.warn(warningMessage(message, error)),
  });
  const sessionNotificationSink = createSessionNotificationSink({
    resolveSession: (id, terminationEventId) => notificationRecipients.resolveSession(id, terminationEventId),
    findFolder: id => dbCatalogRepository.folderRouteProvider.findSessionFolderId(id),
    notifier: pushNotifier,
  });
  const claudeAccountReloginNotifier = new ClaudeAccountReloginNotifier((alert) => {
    void pushNotifier.notifyClaudeAccountRelogin(alert);
  });
  // 노드 등록 이벤트 싱크가 런타임 서비스 생성 전에 조립되므로 먼저 선언하고 뒤에서 채운다.
  let claudeCentralService: ClaudeCentralService | undefined;
  let mcpCentralSync: McpCentralSyncService | undefined;
  let modelPresetSecretSync: ModelPresetSecretSyncService | undefined;
  let publishReconciledSessionUpdate:
    NonNullable<Parameters<typeof createSessionReconciliationSink>[0]["publishSessionUpdate"]>
      = () => undefined;
  const sessionReconciliation = createSessionReconciliationSink({
    repositoryProvider: async () => (await persistenceRepositoryProvider()).sessionMutations,
    logError: (error, message) => context.warn(`${message}: ${String(error)}`),
    isLeaseAwareNode: (nodeId) =>
      registry.getNodeState(nodeId)?.capabilities.runner_process_v1 === true,
    restoreLeaseGraceOnStartup: config.soul_runner_process_enabled,
    disconnectGraceMs: config.soul_runner_lease_timeout_ms,
    getConnectedNode: (nodeId) => registry.getConnectedNode(nodeId),
    requestSessionInventory: async (nodeId, connectionId) => {
      const node = registry.getConnectedNode(nodeId);
      if (!node || node.connectionId !== connectionId) {
        throw new Error(`node connection changed before inventory request: ${nodeId}`);
      }
      const command = createRunnerInventoryCommand(registry, nodeId, node.capabilities);
      const response = await runtimeServices.sessionBridge.sendPendingCommand({ node, command });
      const runningSessionIds = response.running_session_ids;
      if (response.requestId !== command.requestId
        || (response.type !== "runner_inventory" && response.type !== "sessions_update")
        || !Array.isArray(runningSessionIds)
        || !runningSessionIds.every((value): value is string => typeof value === "string")) {
        throw new Error(`invalid inventory response for ${nodeId}/${command.requestId}`);
      }
      return { requestId: command.requestId, runningSessionIds };
    },
    publishSessionUpdate: (update) => publishReconciledSessionUpdate(update),
  });
  let providers: LiveOrchestratorProviderBundle;
  let pageYjsService: PageYjsService | undefined;
  let folderProjectIdentityService: FolderProjectIdentityService | undefined;
  const markdownDocuments = new MarkdownDocumentService(sqlResolver, async mutation => {
    await broadcastCatalogDelta(dbCatalogRepository.folderRouteProvider, runtimeServices.sessionBroadcaster, {
      boardItemsDelta: boardItemsDelta(mutation.boardItems, mutation.deletedBoardItemIds),
    });
    for (const folderId of mutation.folderIds) runtimeServices.sessionBroadcaster.append({ type: "folder_updated", folderId });
    runtimeServices.sessionBroadcaster.append({ type: "page_updated", page_id: mutation.documentId, version: mutation.version });
  });
  const flatFolderContentHost = new FlatFolderContentHost(sqlResolver, markdownDocuments, sessionFolderMoveService,
    async (folderId, parentFolderId, idempotencyKey, actor, confirmAccessLoss) => {
      if (!folderProjectIdentityService) throw new Error("Folder identity service is unavailable");
      const folder = await folderProjectIdentityRepository.findByFolderId(folderId);
      if (!folder) throw Object.assign(new Error("Folder not found"), { statusCode: 404 });
      await folderProjectIdentityService.mutateFromFolder({ folderId, expectedVersion: folder.version,
        update: { parentFolderId, confirmAccessLoss }, actor: { ...actor, actorKind: actor?.actorKind ?? "system" }, idempotencyKey });
    }, async (item, sourceFolderId, sessionIds) => {
      if (sessionIds) {
        await broadcastTargetedSessionCatalogDelta(dbCatalogRepository.folderRouteProvider,
          runtimeServices.sessionBroadcaster, sessionIds, { [item.id]: item });
      } else {
        await broadcastCatalogDelta(dbCatalogRepository.folderRouteProvider, runtimeServices.sessionBroadcaster,
          { boardItemsDelta: { [item.id]: item } });
      }
      runtimeServices.sessionBroadcaster.append({ type: "folder_updated", folderId: sourceFolderId });
      runtimeServices.sessionBroadcaster.append({ type: "folder_updated", folderId: item.folderId });
    });
  let turnSummaryPipeline: LiveTurnSummaryPipeline | undefined;
  let recurringJobScheduler: RecurringJobScheduler | undefined;
  let cardDispatcher: CardDispatcher | undefined;
  let childSessionCheckService: ChildSessionCheckService | undefined;
  let persistentNodeConnectNotifier: PersistentNodeConnectNotifier | undefined;
  let nodeResourceAlertMonitor: NodeResourceAlertMonitor | undefined;
  let usageSummaryService: UsageSummaryService | undefined;
  let outboundWebhookService: OutboundWebhookService | undefined;
  const nodeCredentialRepository = new SqlNodeCredentialRepository(
    async () => await sqlResolver.resolveSql(),
  );
  const nodeCredentialStore = new NodeCredentialStore({ repository: nodeCredentialRepository });
  const nodeCredentialInit = await nodeCredentialStore.initialize();
  if (!nodeCredentialInit.ok) {
    context.warn(warningMessage(
      "node credential store initialization failed; every node credential token resolves to null until restart",
      nodeCredentialInit.error,
    ));
  }
  async function executionAccounts(permission: Awaited<ReturnType<typeof resolveAgentEffectivePermission>>,
    id: string, storedPreset?: string | null, sessionType?: string | null, model?: string | null, resolve = backendPermissions) {
    const profile = permission.agentProfileId ? await providers.agentProfileRoutes.repository.get(permission.agentProfileId) : null;
    const presets = knownModelPresetsAndAliases(providers.modelCatalog);
    const backend = resolveExecutionBackend(presets, storedPreset, profile?.backend, sessionType);
    const accounts: ExecutionAccounts = {
      scopes: await permission.resolveAccountScopes(resolve),
      customEndpoint: claudeEndpointClassifier(presets, providers.modelCatalog.snapshot(), profile, storedPreset, model),
      reportDenied: backendId => providers.authRoutes.audit?.recordRefusal?.({
        action:"backend.use", channel:"worker", agentSessionId:id, agentProfileId:permission.agentProfileId ?? undefined,
        invokerChain:permission.invokerChain, itemKind:"backend", itemId:backendId, reason:"backend_account_use_denied",
      }, permission.ownerEmail ?? undefined),
    };
    return {accounts, backend};
  }
  const runtimeServices = createOrchestratorRuntimeServices({
    config: appConfig,
    registry,
    nodeCredentials: nodeCredentialStore,
    ...(config.install_language === undefined ? {} : { installLanguage: config.install_language }),
    eventIngress: {
      ...eventIngressCommitter,
      registerDeferredMessage: async (event, nodeId) => {
        const repositories = await persistenceRepositoryProvider();
        return await registerDeferredAgentMessage(event, repositories.deliveries, repositories.sessionReads, eventIngressWarn,
          async (targetId, callerInfo) => authorizeWorkerAgentSteering({
            sql: await sqlResolver.resolveSql(), sessions: repositories.sessionReads,
            ...(providers.profileUse ? { profileUse: providers.profileUse } : {}),
          }, nodeId, targetId, callerInfo));
      },
    },
    onCommittedProviderEvent: (input) => usageSummaryService!.observeProviderExecution(input),
    releaseActivationReceipts: new ReleaseActivationReceiptRepository(sqlResolver),
    findSessionOwnerNodeId: dbCatalogRepository.findSessionOwnerNodeId,
    findRescuableSessionOwnerNodeId:
      dbCatalogRepository.findRescuableSessionOwnerNodeId,
    agentProfiles: dbCatalogRepository.agentProfileRepository.snapshot,
    resolveExecutionTier: async (id, launch, deliveryId, preview, proposedInvokers) => {
      const sql = await sqlResolver.resolveSql();
      if (!preview && launch?.callerSessionId) {
        await captureSteeringLaunchInvokers(sql as unknown as SqlClient, "session", id, launch.callerSessionId);
      }
      const invokers = proposedInvokers ?? (deliveryId ? await readSteeringDeliveryInvokers(sql as unknown as SqlClient, id, [deliveryId]) : []);
      const permission = await resolveAgentEffectivePermission(sql, id, launch, invokers);
      const [session] = launch ? [] : await sql<{ access_user_id: string | null; model_preset: string | null; model: string | null; session_type: string | null }[]>`
        SELECT ${effectiveSessionPerson(sql)} AS access_user_id, model_preset, model, session_type FROM sessions s WHERE session_id = ${id}
      `;
      const holdForNextTurn = steeringNextTurn(permission.access.restricted, id, session?.access_user_id, invokers);
      const [delivery] = deliveryId
        ? await sql<{ source: string }[]>`SELECT source FROM session_deliveries WHERE delivery_id = ${deliveryId}`
        : [];
      const attributeNextTurn = !!deliveryId
        && !holdForNextTurn
        && await atomAttributionNextTurn(delivery?.source, invokers.length > 0, permission.runPeople,
          async () => (await resolveAgentEffectivePermission(sql, id, launch)).runPeople);
      const result = await executionAccounts(permission, id, session?.model_preset, session?.session_type, launch?.model ?? session?.model);
      return {
        tier: permission.access.restricted ? "restricted" : "full", steeringNextTurn: holdForNextTurn, attributeNextTurn,
        accounts: result.accounts,
        backend: result.backend,
      };
    },
    reportIsolationRefusal: (id, launch) => providers.authRoutes.audit?.recordRefusal?.({
      action: "session.execution",
      channel: "worker",
      agentSessionId: id,
      agentProfileId: launch?.profileId,
      reason: "sandbox_unavailable",
    }, launch?.callerEmail ?? undefined),
    agentPortraitUrl: (agentId) => agentPortraitUrlFor(dbCatalogRepository.agentPortraitRepository, agentId),
    enableSessionActionCommandRoutes: true,
    enableSessionBackgroundScheduleRoutes: true,
    loadSessionSnapshot: async () => dbCatalogRepository.loadSessionSnapshot(),
    sessionHistoryProvider: dbCatalogRepository.sessionHistoryProvider,
    sessionHistoryCloseAfterHistorySync: false,
    sessionForegroundObservers: foregroundObservers,
    onNodeEventSinkError: (error, sinkIndex) =>
      context.warn(
        `node registry event sink ${sinkIndex + 1} failed: ${String(error)}`,
      ),
    additionalNodeEventSinks: [
      sessionCacheSeed,
      sessionReconciliation,
      (events) => { if (backgroundActive) turnSummaryPipeline?.accept(events); },
      (events) => { if (backgroundActive) recurringJobScheduler?.accept(events); },
      (events) => { if (backgroundActive) cardDispatcher?.accept(events); },
      async (events) => (await persistenceRepositoryProvider()).persistentReports!.acceptNodeEvents(events),
      (events) => backgroundActive ? sessionNotificationSink(events) : undefined,
      (events) => childSessionCheckService?.acceptNodeEvents(events),
      (events) => { if (backgroundActive) persistentNodeConnectNotifier?.acceptNodeEvents(events); },
      (events) => {
        if (backgroundActive) {
          void nodeResourceAlertMonitor?.acceptNodeEvents(events, nodeId => registry.getConnectedNode(nodeId))
            .catch((error: unknown) => context.warn(warningMessage("node resource alert evaluation failed", error)));
        }
      },
      (events) => { if (backgroundActive) outboundWebhookService?.accept(events); },
      (events) => { if (backgroundActive) claudeCentralService?.acceptNodeEvents(events); },
      (events) => { if (backgroundActive) mcpCentralSync?.acceptNodeEvents(events); },
      (events) => { if (backgroundActive) modelPresetSecretSync?.acceptNodeEvents(events); },
      createAgentPortraitSeedSink({
        portraits: dbCatalogRepository.agentPortraitRepository,
        registry,
        warn: context.warn,
      }),
    ],
    flatFolderContentRoutes: { host: flatFolderContentHost, authBearerToken: config.auth_bearer_token, environment: config.environment, nodeCredentials: nodeCredentialStore },
    pageYjsRoutes: {
      authBearerToken: config.auth_bearer_token,
      nodeCredentials: nodeCredentialStore,
      starSql: liveSql,
      browserReads: pageRepository,
      pageAccess: request => providers.sessionCatalogRoutes.accessProvider!.resolveAccess({ request }),
      readPageLinks: async (service, node, session, links, deliveryIds) => atomConnection
        ? readPageLinks({ ...atomConnection, issuer: config.soulstream_public_url }, service, node, session, links, deliveryIds)
        : [],
      resolveContextAccess: async sessionId => (await resolveSessionOwner(sessionId))?.access ?? null,
      plannerReads: plannerRepository,
      starredFolderOrder: plannerRepository,
      onPageUpdated: ({ pageId, version }) => {
        runtimeServices.sessionBroadcaster.append({
          type: "page_updated",
          page_id: pageId,
          version,
        });
      },
      resolveAgentId: (nodeId, agentId) =>
        resolveRegisteredAgentId(
          registry,
          nodeId,
          agentId,
          dbCatalogRepository.agentProfileRepository.snapshot(),
        ),
      resolveBrowserUser: async (request) =>
        await providers.authenticatedUserResolvers.resolveUserOrOAuthEmail(request),
      createService: (logger) => pageYjsService ??= guardMethods(new PageYjsService({
        starSql: liveSql,
        repository: pageRepository,
        documentGate: overrides.pageGate,
        logger,
        onPageUpdated: createPageUpdatedEmitter(runtimeServices.sessionBroadcaster),
        mutateFolderIdentity: async (input) =>
          await folderProjectIdentityService?.mutateFromPage(input) ?? null,
      }), overrides.pageGate ?? unrestrictedPageGate(), ["createPage", "mutatePage", "transferBlocks", "getPage", "getBrowserPage", "findPage", "hydrateCommittedPage"]),
    },
  });
  appendReportTimeline = createReportTimelineAppender({
    resolveSql: () => sqlResolver.resolveSql(),
    eventHub: runtimeServices.sessionEventHub,
    warn: context.warn,
  });
  publishPersistentReports = updates => {
    for (const update of updates) {
      registry.sessionCache.patchPersistentReport(update.agent_session_id, update.persistent_report);
      registry.sessionCache.patchPersistentReportMachineClosed(update.agent_session_id, update.persistent_report_machine_closed);
      runtimeServices.sessionBroadcaster.append({ type: "session_updated", agent_session_id: update.agent_session_id, persistent_report: update.persistent_report, persistent_report_machine_closed: update.persistent_report_machine_closed });
    }
  };
  publishReconciledSessionUpdate = (update) => {
    const message = {
      type: "session_updated",
      agentSessionId: update.agentSessionId,
      status: update.status,
      termination_reason: update.terminationReason,
      termination_detail: update.terminationDetail,
      review_state: update.reviewState,
      updated_at: update.updatedAt.toISOString(),
    };
    registry.sessionCache.patchReconciledSessionStatus({
      nodeId: update.nodeId,
      agentSessionId: update.agentSessionId,
      status: update.status,
      nowMs: update.updatedAt.getTime(),
    });
    const events: NodeRegistryEvent[] = [{
      type: "node_session_session_updated",
      nodeId: update.nodeId,
      data: message,
    }];
    runtimeServices.routeOptions.nodeWsRoute.eventSink?.(events);
  };
  const mcpCentralService = createMcpCentralService({ resolveSql: () => sqlResolver.resolveSql(), modelCatalog });
  modelPresetSecretSync = new ModelPresetSecretSyncService({
    registry, bridge: runtimeServices.sessionBridge, modelCatalog,
    resolveSql: () => sqlResolver.resolveSql(),
    onWarning: message => context.warn(message),
  });
  const mcpRepository = createMcpCentralRepository({ resolveSql: () => sqlResolver.resolveSql() });
  mcpCentralSync = new McpCentralSyncService({
    registry, bridge: runtimeServices.sessionBridge,
    readGate: nodeId => mcpRepository.read(async sql => ({
      managed: (await mcpRepository.listManagedNodes(sql)).find(node => node.node_id === nodeId) ?? null,
      hasBindings: (await mcpRepository.listBindings(sql)).some(binding => binding.node_id === nodeId),
    })),
    buildSnapshot: async nodeId => buildNodeSnapshot(await sqlResolver.resolveSql(), nodeId,
      modelPresetSecretReferences(modelCatalog).map(reference => reference.secretName)),
    updateAck: (nodeId, ack) => mcpCentralService.updateManagedNodeAck(nodeId, ack),
    listManagedNodes: () => mcpRepository.read(async sql => (await mcpRepository.listManagedNodes(sql)).map(node => node.node_id)),
    currentRevision: () => mcpRepository.read(sql => mcpRepository.getState(sql)),
    onWarning: message => context.warn(message),
  });
  const mcpCentralActions = createMcpTestPreviewService({ service: mcpCentralService, sync: mcpCentralSync, resolveSql: () => sqlResolver.resolveSql() });
  claudeCentralService = new ClaudeCentralService({
    repository: createSqlClaudeCentralAccountRepository({
      resolveSql: () => sqlResolver.resolveSql(),
    }),
    settingsRepository: createSqlClaudeCentralSettingsRepository({
      resolveSql: () => sqlResolver.resolveSql(),
    }),
    registry,
    bridge: runtimeServices.sessionBridge,
    clientId: () => config.claude_oauth_client_id,
    notifyRelogin: (alert) => {
      // 중앙 계정은 노드 하나에 매이지 않으므로 오케스트레이터 소유자에게 알린다.
      void pushNotifier.notifyCentralClaudeAccountRelogin({
        ownerEmail: config.allowed_email,
        accountId: alert.accountId,
        accountEmail: alert.accountEmail,
      });
    },
    onWarning: (message, error) => context.warn(warningMessage(message, error)),
  });
  const memoryStats = createOrchestratorMemoryStatsCollector({
    sessionBroadcaster: runtimeServices.sessionBroadcaster,
    sessionCache: registry.sessionCache,
    registry,
    pushNotifier,
    foregroundObservers,
    pageYjsDocuments: () =>
      pageYjsService?.getPersistenceDiagnostics().activeDocuments ?? 0,
  });
  const dependencies: LiveProviderDependencies = {
    async syncActiveBoards() {
      try { await (await persistenceRepositoryProvider()).persistentReports?.syncActiveBoards(context.warn); }
      catch (error) { context.warn(`Board refresh after access change failed: ${String(error)}`); }
    },
    dbCatalogRepository,
    nodeHttpClient: runtimeServices.nodeHttpClient,
    pushRepository,
    configProvider,
    systemPortraitAssets: createSystemPortraitAssets(),
  };
  usageSummaryService = new UsageSummaryService({
    registry: runtimeServices.registry,
    bridge: runtimeServices.sessionBridge,
    pollIntervalMs: config.usage_summary_poll_interval_seconds * 1_000,
    sharedAccountGroups: config.usage_summary_shared_accounts,
    onCollected: (snapshot) => {
      try {
        claudeAccountReloginNotifier.observe(snapshot);
      } catch (error) {
        context.warn(warningMessage("Claude account relogin notification failed", error));
      }
      void cardDispatcher?.dispatch();
    },
    onWarning: (message, error) => context.warn(warningMessage(message, error)),
  });
  runtimeServices.routeOptions.nodeWsRoute.onRegistered = (nodeId) => usageSummaryService!.refreshNode(nodeId);
  try {
    const attachmentStorageResolver = createR2StorageResolver(
      resolveSqlClient,
    );
    const resolveAttachmentBinding = () =>
      attachmentStorageResolver.resolveBinding("attachment");
    providers = createLiveOrchestratorProviderBundle({
      mcpConfigChanged: () => mcpCentralSync?.notifyConfigChanged(),
      accountViewer,
      notifyAuditFailure: email => pushNotifier.notifyAuditFailure(email),
      dependencies,
      runtimeServices,
      modelCatalog: persistentDefaults,
      nodeCredentials: nodeCredentialStore,
      uiEventRepository,
      usageSummaryRoutes: {
        service: usageSummaryService,
        statisticsUpdates: sessionStatisticsUpdates,
      },
      sessionStatisticsRepositoryProvider: async () =>
        (await persistenceRepositoryProvider()).sessionStatistics,
      systemTimezone: installationSettings.systemTimezone,
      findSessionNode: dbCatalogRepository.findSessionOwnerNodeId,
      dbSqlResolver: sqlResolver,
      provisionHome,
      agentAttachmentRegistration: {
        authBearerToken: config.auth_bearer_token,
        environment: config.environment,
        sql: await sqlResolver.resolveSql() as unknown as RepositorySql,
        resolveAttachmentBinding,
      },
      resolveAttachmentStorage: resolveAttachmentBinding,
      onAttachmentStorageFailure: (failure) => context.warn(
        `첨부 저장을 쓸 수 없습니다: 코드=${failure.code}, 상태=${failure.statusCode}, 작업=${failure.operation}`,
      ),
      resolveReadStorage: resolveAttachmentBinding,
      readPageAttachmentEvidence: async (pageId, attachmentId) => {
        if (!pageYjsService) throw new Error("Page Yjs service is not initialized");
        const page = await pageYjsService.getBrowserPage(pageId);
        const pageAccess = await pageYjsService.pageAccess();
        if (!pageAccess) throw new Error("Page access is unavailable");
        const folderId = await pageAccess.folder(pageId);
        if (folderId === undefined) return null;
        const hasStoredRef = page.blocks.some((block) => {
          const properties = block.properties;
          if (
            properties.attachment_id === attachmentId ||
            properties.assetId === attachmentId
          ) return true;
          return Array.isArray(properties.attachment_refs) &&
            properties.attachment_refs.some((reference) =>
              typeof reference === "object" && reference !== null &&
              !Array.isArray(reference) &&
              (reference as Record<string, unknown>).attachment_id === attachmentId
            );
        });
        return {
          scope: { type: "page", id: pageId },
          folderId,
          hasStoredRef,
        };
      },
    });
  } catch (error) {
    await dbCatalogRepository.close();
    throw error;
  }
  resetStatistics = () => providers.sessionStatisticsRoutes.resetTimezone(deleteStatisticsBatches, backgroundActive);
  const outboundSessionAccess = providers.sessionCatalogRoutes.accessProvider;
  const outboundAuthorizeUser = providers.authRoutes.authorizeUser;
  if (outboundSessionAccess === undefined || outboundAuthorizeUser === undefined) {
    throw new Error("session access provider and user authorizer are required for outbound webhooks");
  }
  outboundWebhookService = createProductionOutboundWebhook({
    resolveSql: resolveSqlClient,
    authorizeUser: outboundAuthorizeUser,
    sessionAccess: outboundSessionAccess,
    warn: context.warn,
  });
  const nodePairingService = new NodePairingService({
    store: nodeCredentialStore,
    isNodeConnected: (nodeId) =>
      providers.runtime.nodeSnapshotRoutes.snapshotService.getNode(nodeId) !== undefined,
    hasStoredNode: async (nodeId) => {
      const sql = await sqlResolver.resolveSql();
      const rows = await sql<readonly Record<string, unknown>[]>`
        SELECT 1 AS present
        FROM soulstream_node_heartbeats
        WHERE node_id = ${nodeId}
        LIMIT 1
      `;
      return rows.length > 0;
    },
  });
  const folderSync: FolderSync = {
    hydratePage: async (pageId) => {
      if (!pageYjsService) throw new Error("Page Yjs service is not initialized");
      await pageYjsService.hydrateCommittedPage(`page:${pageId}`);
    },
    onCommitted: async () => {
      await broadcastCatalogSnapshot(providers.folderRoutes.provider, runtimeServices.sessionBroadcaster);
    },
    onPageUpdated: createPageUpdatedEmitter(runtimeServices.sessionBroadcaster),
  };
  folderProjectIdentityService = guardMethods(new FolderProjectIdentityService({
    repository: folderProjectIdentityRepository, ...folderSync,
  }), overrides.pageGate ?? unrestrictedPageGate(), ["create", "mutateFromFolder", "mutateFromPage"]);
  const ephemeralProcessEnv = overrides.turnSummaryProcessEnv ?? process.env;
  const ephemeralCodexPath = overrides.turnSummaryCodexPath ??
    resolveCodexCliPath(config.codex_cli_path, ephemeralProcessEnv)?.path;
  const ephemeralAntigravityPath = resolveAntigravityCliPath(config.antigravity_cli_path, ephemeralProcessEnv)?.path;
  const antigravityEphemeralExecutor = new AntigravityEphemeralExecutor({
    ...(ephemeralAntigravityPath === undefined ? {} : { agyPath: ephemeralAntigravityPath }),
    processEnv: ephemeralProcessEnv,
  });
  const claudeEphemeralExecutor = claudeCentralService === undefined ? undefined : new ClaudeEphemeralExecutor({
    oneShotToken: () => claudeCentralService!.pickOneShotAccessToken(),
    processEnv: ephemeralProcessEnv,
  });
  const resolveEphemeralClaudeModel = (model: string): string => {
    const catalog = knownModelCatalog(modelCatalog);
    const preset = findModelPreset(catalog.presets, catalog.preset_aliases, model);
    return preset?.backend === "claude" ? preset.model : model;
  };
  const ephemeralLlmRoutes: EphemeralLlmRouteOptions = {
    authBearerToken: appConfig.authBearerToken,
    nodeCredentials: nodeCredentialStore,
    generator: new CodexEphemeralExecutor({
      ...(ephemeralCodexPath === undefined ? {} : { codexPath: ephemeralCodexPath }),
      processEnv: ephemeralProcessEnv,
    }),
    antigravityGenerator: antigravityEphemeralExecutor,
    antigravityEnabled: () => antigravityBackend.enabled(),
    ...(claudeEphemeralExecutor === undefined ? {} : { claudeGenerator: claudeEphemeralExecutor }),
    resolveClaudeModel: resolveEphemeralClaudeModel,
  };
  const ownedAgentRepository = new SqlOwnedAgentRepository(sqlResolver);
  const ownedAgentService = new OwnedAgentService(ownedAgentRepository,
    dbCatalogRepository.adminUsersRepository.findUserByEmail, config.mcp_external_ingress_bearer_token);
  const cardExecutionOwnerResolver = new FolderContentSqlResolver(sqlResolver);
  const cardExecutionOwnerRepository = new CardDispatchRepository(() => cardExecutionOwnerResolver.resolveSql());
  async function readSessionPermission(id: string, deliveryIds?: readonly string[]) {
    const sql = await sqlResolver.resolveSql();
    const invokers = deliveryIds?.length ? await readSteeringDeliveryInvokers(sql as unknown as SqlClient, id, deliveryIds) : [];
    const permission = await resolveAgentEffectivePermission(sql, id, undefined, invokers);
    return {permission, owner: sessionToolOwner(permission, invokers.length > 0)};
  }
  const resolveSessionOwner: SessionOwnerResolver = async (id, deliveryIds) =>
    (await readSessionPermission(id, deliveryIds)).owner;
  const notificationRecipients = cardNotificationRecipients(() => sqlResolver.resolveSql(), {
    cardCreatorActor: id => cardExecutionOwnerRepository.cardCreatorActor(id),
  });
  const adminAccess = createAgentAccessProvider({ provider: providers.adminUsersRoutes.provider,
    auth: { configuredToken: config.auth_bearer_token, environment: config.environment, nodeCredentials: nodeCredentialStore },
    resolveSessionOwner,
    readSessionNode: async id => (await (await persistenceRepositoryProvider()).sessionReads.getSession(id))?.node_id });
  const { profileUse } = providers;
  cardDispatchRuntime=await createCardDispatchRuntime({sqlResolver,profileUse,router:runtimeServices.sessionRouter,bridge:runtimeServices.sessionBridge,
    teamDeps: () => ({ ...librarianRoutes, issuer: config.soulstream_public_url }),
    suggestionAtom: () => atomConnection && { ...atomConnection, issuer: config.soulstream_public_url },
    isInventoryPending: sessionReconciliation.isInventoryPending,
    resolveAccountLanguage: email => resolveAccountLanguage(dbCatalogRepository.userPreferencesRepository, email),
    lastCredentialChange: node => claudeCentralService?.lastCredentialChange(node),
    availability:providers.modelPresetAvailability,notifier:pushNotifier,admin:providers.adminUsersRoutes.provider,
    broadcaster:runtimeServices.sessionBroadcaster,defaultExecutionNodeId:defaultExecutionNode.current,warn:context.warn,
    systemTimezone:installationSettings.systemTimezone,
    corsAllowedOrigins: config.cors_allowed_origins,
    onReportsChanged: updates => publishPersistentReports(updates),
    appendTimeline: (sessionId, event) => appendReportTimeline(sessionId, event),
    onQuestionAsked: async ({cardId,questionId,actorUserId}) => {
      const outcome = await (await persistenceRepositoryProvider()).persistentReports!.placeQuestion(cardId, questionId);
      const cardService = await cardDispatchRuntime?.serviceProvider();
      const cardDetail = await cardService?.getCard(cardId);
      if (cardDetail) {
        const ownerEmail = await notificationRecipients.resolveRecipient(cardDetail.card);
        if (ownerEmail) {
          const actorEmail = actorUserId ? await notificationRecipients.userEmail(actorUserId) : null;
          const question = cardDetail.questions.find(item => String(item.id) === questionId);
          await pushNotifier.notifyCardQuestion({
            ownerEmail,
            actorEmail: actorEmail ?? undefined,
            cardId,
            questionId,
            folderId: cardDetail.card.folder_id,
            cardTitle: cardDetail.card.title,
            question: typeof question?.text === "string" ? question.text : "",
            questionTitle: typeof question?.title === "string" ? question.title : null,
            questionKind: question?.kind === "request" ? "request" : question?.kind === "choice" ? "choice" : null,
          });
        }
      }
      if (outcome.failed.length > 0)
        context.warn(`카드 질문 ${questionId} 판 게시: 성공 ${outcome.placed.length}, 실패 ${outcome.failed.length}`);
    },
    resolveSessionOwner,
    findUserByEmail: dbCatalogRepository.adminUsersRepository.findUserByEmail,
    attachmentImport: providers.attachmentRoutes.assetUpload === undefined ? undefined : {
      readSource: providers.attachmentSourceRead,
      commits: providers.attachmentRoutes.assetUpload.commits,
      repository: providers.attachmentRoutes.assetUpload.repository,
    },
    onFolderHeaderUpdated:()=>broadcastCatalogSnapshot(providers.folderRoutes.provider,runtimeServices.sessionBroadcaster)});
  cardDispatcher=cardDispatchRuntime.dispatcher;
  const automationRuntime = createAutomationRuntime({
    sql: liveSql as unknown as AutomationSql,
    engine: new AutomationEngine({
      sql: liveSql as unknown as AutomationSql,
      cards: async () => cardDispatchRuntime.serviceProvider(),
      warn: (message) => context.warn(`automation: ${message}`),
      sendIntervention: (payload) =>
        executeInterveneCommand(providers.runtime.sessionActionCommandRoutes, payload),
      librarianChecks: () => ({
        config: providers.adminUsersRoutes.provider.atomConnection?.config,
        hostSecrets: () => modelPresetSecretReferences(modelCatalog).map(reference => reference.secretName),
      }),
    }),
    warn: (message) => context.warn(`automation: ${message}`),
  });
  cardDispatchRuntime.setAutomationRuntime(automationRuntime);
  const recurringJobService = new RecurringJobService({
    repository: recurringJobRepository,
    isKillSwitchActive: async (folderId) => isRecurringDispatchPaused(
      await readAutomationSettings(liveSql as unknown as AutomationSql),
      folderId,
    ),
    validateTarget: createRecurringJobTargetValidator({
      registry,
      modelPresetAvailability: providers.modelPresetAvailability,
      listFolders: providers.folderRoutes.provider.listFolders,
      findUserByEmail: dbCatalogRepository.adminUsersRepository.findUserByEmail,
      profileUse,
    }),
    launcher: {
      isNodeConnected: (nodeId) => registry.getConnectedNode(nodeId) !== undefined,
      nodeConnectedAtMs: (nodeId) => registry.getConnectedNode(nodeId)?.connectedAtMs,
      createRecurringSession: async ({ job, run }) => await createRecurringSession({
        router: runtimeServices.sessionRouter,
        bridge: runtimeServices.sessionBridge,
        modelPresetAvailability: providers.modelPresetAvailability,
      }, recurringSessionCreateInput(job, run)),
      findDurableSession: async (sessionId) => {
        const row = await (await persistenceRepositoryProvider()).sessionReads.getSession(sessionId);
        if (!row) return null;
        const rawStatus = row.status;
        return {
          status: isTerminalSessionStatus(rawStatus)
            ? rawStatus
            : "running",
        };
      },
    },
  });
  const recurringJobWiring = createProductionRecurringJobWiring({
    service: recurringJobService,
    repository: recurringJobRepository,
    authenticatedUserResolvers: providers.authenticatedUserResolvers,
    authBearerToken: config.auth_bearer_token,
    environment: config.environment,
    nodeCredentials: nodeCredentialStore,
    onError: (error, operation) => context.warn(warningMessage(`recurring jobs ${operation}`, error)),
    onTick: async () => {
      const results = await Promise.allSettled([
        cardDispatchRuntime.dispatcher.tick(),
        automationRuntime.tick(),
      ]);
      results.forEach((result, index) => {
        if (result.status === "rejected") {
          const label = index === 0 ? "card dispatch tick" : "automation tick";
          context.warn(warningMessage(`recurring jobs ${label}`, result.reason));
        }
      });
    },
  });
  recurringJobScheduler = recurringJobWiring.scheduler;
  let externalEventsTarget: ExternalEventsService | undefined;
  const loadExternalEvents = async () => {
    if (config.mcp_external_events_state_file) externalEventsTarget = await ExternalEventsService.open({
      path: config.mcp_external_events_state_file, owner: credentialOwner(config.mcp_external_ingress_path!, config.mcp_external_ingress_bearer_token!),
    });
  };
  if (!overrides.pageGate) await loadExternalEvents();
  const externalEvents = config.mcp_external_events_state_file ? new Proxy({} as ExternalEventsService, {
    get(_target, key) {
      if (!externalEventsTarget) throw new Error("External events have not been loaded");
      const value = Reflect.get(externalEventsTarget, key, externalEventsTarget);
      return typeof value === "function" ? value.bind(externalEventsTarget) : value;
    },
  }) : undefined;
  const lifecycle=new OrchestratorLifecycle(buildInfo,runtimeServices.sessionBroadcaster);
  const productionSql = liveSql as unknown as SqlClient;
  // Shared with the future /x surface: one grant repository for the production pool.
  // Fail closed: without the user authorizer, the session access provider, or the
  // public origin, neither the store nor the management routes are created.
  const accessLinkSessionAccess = providers.sessionCatalogRoutes.accessProvider;
  const requireGrantAccess: SessionRequestAccessGuard["requireSessionAccess"] = async input => {
    const access = await accessLinkSessionAccess!.resolveAccess(input);
    await requireTurn(access, (await persistenceRepositoryProvider()).sessionReads, input.sessionId);
  };
  const accessLinkAuthorizeUser = providers.authRoutes.authorizeUser;
  const accessLinkPublicUrl = config.soulstream_public_url?.trim() ?? "";
  const externalAccessGrants =
    accessLinkSessionAccess !== undefined
    && accessLinkAuthorizeUser !== undefined
    && accessLinkPublicUrl.length > 0
      ? new ExternalAccessGrantRepository({
          sql: productionSql,
          authorizeUser: accessLinkAuthorizeUser,
          requireSessionAccess: requireGrantAccess,
        })
      : undefined;
  // Shared with the #1457 /x surface: one token bucket and one admission
  // service for every external sender. Inbound webhook routes are registered
  // only when both the grant store and the intervention commands exist.
  const externalAccessTokenBucket = externalAccessGrants === undefined
    ? undefined
    : new ExternalAccessTokenBucket();
  const externalInputService = externalAccessGrants !== undefined
    && externalAccessTokenBucket !== undefined
    && providers.runtime.sessionActionCommandRoutes !== undefined
    ? new ExternalInputService({
        sql: productionSql,
        grants: externalAccessGrants,
        dispatch: createExternalInterventionDispatch(
          providers.runtime.sessionActionCommandRoutes,
        ),
        tokenBucket: externalAccessTokenBucket,
        logger: {
          warn: (fields, message) => context.warn(`${message}: ${JSON.stringify(fields)}`),
        },
      })
    : undefined;
  // The public access link surface wakes held status reads through this
  // in-process signal. It exists only when the admission service does, and
  // the /x routes are not registered without it (fail closed).
  const externalAccessReplySignal = externalInputService === undefined
    ? undefined
    : new ExternalReplySignal();
  // One management layer per direction, shared by the settings-screen routes
  // and the MCP webhook tools: the same store, services and access judgment.
  const inboundWebhookManagement = externalAccessGrants === undefined
    || externalInputService === undefined
    || accessLinkSessionAccess === undefined
    ? undefined
    : {
        grants: externalAccessGrants,
        requests: externalInputService,
        requireSessionAccess: requireGrantAccess,
        publicUrl: accessLinkPublicUrl,
      };
  const outboundWebhookManagement = {
    service: outboundWebhookService,
    authorizeUser: outboundAuthorizeUser,
    sessionAccess: outboundSessionAccess,
  };
  const mcpSkills = { enabled: config.atom_enabled, serverUrl: config.atom_server_url,
    resolveApiKey: async () => (await resolveAtomInstructionCredential(() => sqlResolver.resolveSql())).key,
    get nodeId() { return installationSettings.skillCatalogs().skillCatalogNodeId ?? ""; },
    get catalogsNodeId() { return installationSettings.skillCatalogs().domainCatalogNodeId ?? ""; },
    typesafeApiKey: config.typesafe_api_key, httpClient: createLiveAtomHttpClient({ timeoutMs: 30_000 }) };
  const archiveStorageSettings = createArchiveStorageSettings(resolveSqlClient);
  const archiveThaw = createArchiveThawService({ sql: productionSql, settings: archiveStorageSettings });
  const archiveRuns = createArchiveRunService({
    sql: productionSql,
    storage: archiveStorageSettings,
    systemTimezone: () => installationSettings.systemTimezone(),
    onRunError: (error) => { context.warn(warningMessage("archive run failed", error)); },
  });
  async function resolveDashboardPerson(request: FastifyRequest) {
    const email = await providers.adminUsersRoutes.provider.currentEmail(request);
    if (!email) return null;
    const user = await dbCatalogRepository.adminUsersRepository.findUserByEmail(email);
    return user?.id && !user.disabled ? { id: user.id, isAdmin: user.isAdmin, email } : null;
  }
  const atomConnection = providers.adminUsersRoutes.provider.atomConnection;
  const librarianRoutes: LibrarianOptions = {
    ...adminAccess, sql: () => sqlResolver.resolveSql(), config: atomConnection?.config,
    hostSecrets: () => modelPresetSecretReferences(modelCatalog).map(reference => reference.secretName),
    send: (payload) => executeInterveneCommand(providers.runtime.sessionActionCommandRoutes, payload),
  };
  const librarian = librarianTimer(librarianRoutes, context.warn, {
    serviceProvider: cardDispatchRuntime.serviceProvider, language: config.install_language,
  });
  const atomAutoSync = atomConnection && createAtomAutoSync({
    ...atomConnection, issuer: config.soulstream_public_url, warn: context.warn,
  });
  installHomeRetry(providers.authRoutes.jwt, provisionHome);
  const personalMatches = new PersonalMatches();
  const teamSearch = {
    sql: productionSql, person: resolveDashboardPerson,
    atom: atomConnection && { ...atomConnection, issuer: config.soulstream_public_url },
    access: (request: FastifyRequest) => providers.cogitoRoutes.accessProvider!.resolveAccess(request),
    cards: async () => (await cardDispatchRuntime.serviceProvider()).mcpRead,
    sessions: providers.cogitoRoutes.searchProvider,
  };
  const invokeSummary = profileUse && createSummaryInvocation({
    sql: productionSql,
    profileUse,
    async run(launch) {
      const [home] = await productionSql<{ id: string }[]>`
        SELECT f.id FROM folders f JOIN users u ON u.id = f.home_user_id
        WHERE f.kind = 'home' AND u.email = ${launch.ownerEmail} AND NOT u.disabled
      `;
      const started = await executeCreateSessionRoute(providers.runtime.sessionCommandRoutes, SERVICE_CALLER, {
        profile: launch.agentId,
        folderId: home?.id,
        prompt: launch.prompt,
        notify_completion: false,
        caller_info: { source: "system", email: launch.ownerEmail },
      }, app.log,
        launch.sessionId, launch.actor, undefined, home?.id);
      if (started.status !== 201) {
        const error = started.body.error as { created?: boolean; agentSessionId?: string } | undefined;
        const creationRejected = started.creationRejected === true || error?.created === false ||
          (started.status >= 400 && started.status < 500 && error?.agentSessionId === undefined);
        return { status: "failed", raw: null, creationRejected };
      }
      return waitForSummaryTerminal(productionSql, launch.sessionId);
    },
  });
  const app: ReturnType<typeof createApp> = createApp({
    ...(invokeSummary && { summaryInvocationRoutes: { invokeSummary, resolvePerson: resolveDashboardPerson } }),
    teamSearch,
    auditRoutes: { access: adminAccess, sql: productionSql, resolvePerson: resolveDashboardPerson },
    oauthRoutes: {
      issuer: config.soulstream_public_url,
      ...(config.mcp_external_ingress_enabled ? {
        mcpResource: new URL(config.mcp_external_ingress_path!, config.soulstream_public_url).href,
      } : {}),
      sql: productionSql,
      resolveDashboardPerson,
      dashboardAuth: {
        configProvider: providers.authRoutes.configProvider,
        jwt: providers.authRoutes.jwt,
        authorizeUser: providers.authRoutes.authorizeUser,
      },
    },
    externalEvents,
    ownedAgentRoutes: { currentEmail: providers.adminUsersRoutes.provider.currentEmail, service: ownedAgentService },
    ...(externalAccessGrants === undefined || accessLinkSessionAccess === undefined ? {} : {
      accessLinkRoutes: {
        currentEmail: providers.adminUsersRoutes.provider.currentEmail,
        grants: externalAccessGrants,
        requireSessionAccess: requireGrantAccess,
        publicUrl: accessLinkPublicUrl,
      },
    }),
    outboundWebhookRoutes: {
      currentEmail: providers.adminUsersRoutes.provider.currentEmail,
      ...outboundWebhookManagement,
    },
    ...(externalAccessGrants === undefined || externalInputService === undefined ? {} : {
      inboundHookRoutes: {
        grants: externalAccessGrants,
        service: externalInputService,
      },
    }),
    // Same store, service and login identity as the receive routes; the
    // management surface adds no new grant store, service or bucket instance.
    ...(inboundWebhookManagement === undefined ? {} : {
      inboundWebhookRoutes: {
        currentEmail: providers.adminUsersRoutes.provider.currentEmail,
        ...inboundWebhookManagement,
      },
    }),
    ...(externalAccessGrants === undefined
      || externalInputService === undefined
      || externalAccessTokenBucket === undefined
      || externalAccessReplySignal === undefined
      || accessLinkPublicUrl.length === 0
      ? {}
      : {
          externalAccessPublicRoutes: {
            sql: productionSql,
            publicUrl: accessLinkPublicUrl,
            grants: externalAccessGrants,
            inputService: externalInputService,
            history: new ConversationHistory(productionSql),
            stopSession: async (targetSessionId: string) =>
              (await executeInterruptCommand(
                providers.runtime.sessionActionCommandRoutes,
                targetSessionId,
              )).outcome,
            tokenBucket: externalAccessTokenBucket,
            eventHub: runtimeServices.sessionEventHub,
            replySignal: externalAccessReplySignal,
          },
        }),
    resolveSessionOwner,
    ...(config.mcp_external_ingress_enabled ? { externalIngress: {
      path: config.mcp_external_ingress_path!, nodeId: config.node_name!, source: config.mcp_external_ingress_source!,
      displayName: config.mcp_external_ingress_display_name!, ownedAgents: ownedAgentService,
      auth: { requireAuth: true, bearerToken: config.mcp_external_ingress_bearer_token!, allowedHosts: config.mcp_allowed_hosts! },
    } } : {}),
    ...buildProductionRouteOptions({
      invokeSummary,
      personalMatches,
      webNotifications,
      backendPermissions,
      resolveAuditSql: resolveSqlClient,
      async turnAccounts(id, nodeId, deliveryIds, identity) {
        const resolve = identity === undefined ? backendPermissions : createBackendPermissionResolver(
          () => sqlResolver.resolveSql(), turnIdentity(liveIdentity, nodeId, identity));
        const sql = await sqlResolver.resolveSql();
        const node = registry.getConnectedNode(nodeId) ?? {nodeId, capabilities:{}};
        const [row] = await sql<{model_preset:string|null;model:string|null;session_type:string|null}[]>`SELECT model_preset,model,session_type FROM sessions WHERE session_id = ${id}`;
        const {owner, accounts, backend, deniedDeliveryIds} = await selectTurnAccounts(deliveryIds ?? [], node, async ids => {
          const {permission, owner} = await readSessionPermission(id, ids);
          return {owner, ...await executionAccounts(permission, id, row?.model_preset, row?.session_type, row?.model, resolve)};
        });
        requireWorkerScope(accounts, backend, node);
        return {owner, scopes: accounts.scopes, deniedDeliveryIds};
      },
      config: appConfig,
      runtime: runtimeServices,
      providers,
      persistenceRepositoryProvider,
      usageSummary: usageSummaryService!,
      nodeCredentials: nodeCredentialStore,
      corsAllowedOrigins: config.cors_allowed_origins,
      folderProjectIdentityService,
      homeHandover: { sync: folderSync, gate: overrides.pageGate },
      memoryStats,
      ephemeralLlmRoutes,
      cardServiceProvider: cardDispatchRuntime.serviceProvider,
      scheduleRepositoryProvider: createScheduleRepositoryProvider(sqlResolver),
      folderControlPlaneServiceProvider: createFolderControlPlaneServiceProvider(sqlResolver),
      databaseSchemaProvider: new LiveDatabaseSchemaProvider(sqlResolver),
      teamSearch,
      mcpSkills,
      cardExecutionServiceProvider: cardDispatchRuntime.executionServiceProvider,
      lifecycle,
      workDispatchServiceProvider: cardDispatchRuntime.workDispatchServiceProvider,
      nodePairing: nodePairingService,
      single: access.single,
      mainPas,
      librarian: { ...librarianRoutes, issuer: config.soulstream_public_url },
      conversationSql: productionSql,
      archiveThaw,
      deadLetterStore,
      externalAccessReplySignal,
      defaultExecutionNodeId: defaultExecutionNode.current,
      webhooks: {
        ...(inboundWebhookManagement === undefined ? {} : { inbound: inboundWebhookManagement }),
        outbound: outboundWebhookManagement,
      },
      claudeCentral: claudeCentralService,
      defaultPasAgentId: config.default_pas_agent_id,
      mcpCentral: mcpCentralService,
      mcpCentralSync,
      resolveMcpSessionOwner: resolveSessionOwner,
      persistentSessionBootstrap: config.persistent_session_bootstrap,
      mcpCentralActions,
      modelPresetSecretSync,
      publishOrigins: installationSettings.publishOrigins,
      systemTimezone: installationSettings.systemTimezone,
    }),
    agentCharacterRoutes: { directory: config.agent_characters_dir }, nodeReleaseRoutes: {
      authBearerToken: config.auth_bearer_token,
      environment: config.environment,
      nodeCredentials: nodeCredentialStore,
      releasesDir: config.portable_node_releases_dir,
      currentSourceCommit: () => buildInfo.currentBuildId(),
    },
    maintenanceRoutes: {
      systemBearerToken: config.system_bearer_token,
      auth: {
        configuredToken: config.auth_bearer_token,
        environment: config.environment,
        nodeCredentials: nodeCredentialStore,
      },
      provider: createSqlMaintenanceReadProvider(productionSql),
    },
    persistentContextRoutes: {
      authBearerToken: config.auth_bearer_token,
      nodeCredentials: nodeCredentialStore,
      logNullReason: (reason, sessionId, elapsedMs) => context.warn(
        `Persistent context evaluation skipped: reason ${reason}, session ${sessionId}, elapsed_ms ${elapsedMs}`,
      ),
      service: createPersistentContextService({
        candidates: createPersistentContextCandidateRepositories({
          teamAccess: async id => (await readSessionPermission(id)).permission.access,
          searchDbConnectionFactory,
          storyReads: new SessionStoryReadRepository(
            await resolveSqlClient(),
            searchDbConnectionFactory,
            reportSearchCancelError,
          ),
          onCancelError: reportSearchCancelError,
        }),
        teamSearch, personalMatches,
        typesafeApiKey: config.typesafe_api_key,
        logMissingInput: (sessionId, elapsedMs) => context.warn(
          `Persistent context evaluation skipped: reason input_event_not_found, session ${sessionId}, elapsed_ms ${elapsedMs}`,
        ),
        logNullReason: (reason, sessionId, elapsedMs) => context.warn(
          `Persistent context evaluation skipped: reason ${reason}, session ${sessionId}, elapsed_ms ${elapsedMs}`,
        ),
        logFinished: (sessionId, elapsedMs, searchMs, jevMs, selectedCount) => context.warn(
          `Persistent context evaluation finished: session ${sessionId}, elapsed_ms ${elapsedMs}, search_ms ${searchMs}, jev_ms ${jevMs}, selected ${selectedCount}`,
        ),
      }),
    },
    archiveStorageRoutes: { ...adminAccess, ...archiveStorageSettings },
    archiveRunRoutes: { ...adminAccess, ...archiveRuns },
    r2SettingsRoutes: {
      ...adminAccess,
      getSettings: async purpose => readR2Settings(await resolveSqlClient(), purpose),
      updateSettings: async (purpose, input) => updateR2Settings(await resolveSqlClient(), purpose, input),
      check: createR2StorageResolver(resolveSqlClient).check,
    },
    recurringJobRoutes: recurringJobWiring.routes,
    recurringJobHostRoutes: {
      ...recurringJobWiring.hostRoutes,
      resolveActor: async (id, node) => {
        const session = await (await persistenceRepositoryProvider()).sessionReads.getSession(id);
        if (!session || session.node_id !== node) return null;
        const owner = await resolveSessionOwner(id);
        return owner?.ownerEmail && owner.access?.restricted === false
          ? {actorId:id, ownerEmail:owner.ownerEmail, callerInfo:owner.callerInfo, source:"agent"}
          : null;
      },
    },
    skillGuidesRoutes: {
      store: new SkillLintReportStore(resolveSqlClient),
      skills: mcpSkills,
      recurringJobs: recurringJobService,
      resolveActor: recurringJobWiring.routes.resolveActor,
    },
    agentContextOverviewRoutes: {
      provider: providers.nodeAgentProfileRoutes.provider,
      profileRepository: providers.agentProfileRoutes.repository,
      bundleRepository: providers.agentProfileRoutes.bundleRepository,
    },
    persistentDefaultsRoutes: { ...adminAccess, service: persistentDefaults, resolveCaller: async sessionId => {
      const owner = await resolveSessionOwner(sessionId);
      return owner ? { team: owner.team, ownerEmail: owner.ownerEmail, purpose: null } : null;
    } },
    nodeResourceAlertRoutes: { ...adminAccess, service: nodeResourceAlertSettings },
    modelCatalogRoutes: { ...adminAccess, service: modelCatalog, nodes: () => registry.listConnectedNodesAdvertised(), onSaved: () => { void modelPresetSecretSync?.sendAll(); } },
    antigravityBackendRoutes: { ...adminAccess, service: antigravityBackend },
    backendSetupRoutes: { ...adminAccess, backendSetup: providers.adminUsersRoutes.provider.backendSetup, preferences: dbCatalogRepository.userPreferencesRepository,
      nodes: () => registry.listConnectedNodesAdvertised(), summary: () => usageSummaryService!.getSummary(),
      enabled: () => antigravityBackend.enabled(),
      hasSessions: async () => (await productionSql`SELECT 1 FROM sessions LIMIT 1`).length > 0,
    },
    sessionIsolationRoutes: { ...adminAccess, service: sessionIsolationSettings },
    defaultExecutionNodeRoutes: { ...adminAccess, service: defaultExecutionNode },
    installationSettingsRoutes: { ...adminAccess, service: installationSettings },
    summarySettingsRoutes: { ...adminAccess, service: summarySettings },
    librarianRoutes,
    coordinatorSettingsRoutes: { ...adminAccess, resolveSql: resolveSqlClient },
    cardDispatchSettingsRoutes: { ...cardDispatchRuntime.settingsRoutes, ...adminAccess },
    automationSettingsRoutes: { ...adminAccess, resolveSql: resolveSqlClient, recurringJobs: recurringJobService },
  });
  registerMultiUserRoutes(app, adminAccess, productionSql, () => config.legacy_service_access === "on", provisionHome);
  registerAgentTeams(app, {
    sql: productionSql as unknown as LivePostgresSql,
    profileUse: { resolve(actor, tx) {
      if (!profileUse) throw new Error("Profile access unavailable");
      return profileUse.resolve(actor, tx);
    } },
    cards: cardDispatchRuntime.serviceProvider, executor: cardDispatchRuntime.executionServiceProvider,
    defaultNode: defaultExecutionNode.current,
    person: resolveDashboardPerson,
    async presets(email, node) {
      const viewer = await accountViewer(email);
      return viewer ? providers.modelPresetAvailability.listForNode(node, viewer) ?? [] : [];
    },
    allowedFolderIds(request) {
      const routes = providers.folderRoutes;
      return cardAllowedFolderIds(routes, () => routes.accessProvider.resolveAccess(request));
    },
    async folderEdit(request, folderId) {
      if (folderId === "claude" || folderId === "llm") return false;
      const { provider, accessProvider } = providers.folderRoutes;
      const [folders, access] = await Promise.all([provider.listFolders(), accessProvider.resolveAccess(request)]);
      return folders.some(folder => folder.id === folderId) &&
        isBoardFolderAllowed(normalizeBoardAccess(access), folders, folderId, "edit");
    },
  });
  registerRuntimeConfigRoutes(app, {
    ...adminAccess,
    sql: resolveSqlClient,
    validateCentralRuntimeConfig,
  });
  registerWorkerRuntimeConfigRoutes(app, { sql: resolveSqlClient });
  if (overrides.pageGate) app.addHook("preHandler", async request => {
    const params = request.params as Record<string, unknown> | undefined;
    const nodeId = params?.node_id ?? params?.nodeId;
    if (typeof nodeId === "string" && request.url.startsWith("/api/nodes/")) await registry.waitForNode(nodeId);
  });
  const turnSummaryConfigPath = overrides.turnSummaryConfigPath ??
    fileURLToPath(new URL("../config/turn-summary.yaml", import.meta.url));
  try {
    const seed = readSummarySettingsSeed(turnSummaryConfigPath, persistentDefaults);
    if (seed !== undefined) {
      await seedSummarySettings(
        await resolveSqlClient(),
        persistentDefaults,
        seed,
        (value) => app.log.info({ value }, "Turn summary settings seeded from config file"),
      );
    }
  } catch (error) {
    context.warn(`Failed to seed summary settings: ${String(error)}`);
  }
  await summarySettings.start();
  turnSummaryPipeline = createLiveTurnSummaryPipeline({
    config,
    modelCatalog: persistentDefaults,
    summarySettings,
    configPath: turnSummaryConfigPath,
    sqlResolver,
    registry,
    agentProfiles: dbCatalogRepository.agentProfileRepository.snapshot,
    eventHub: runtimeServices.sessionEventHub,
    commands: providers.runtime.sessionActionCommandRoutes,
    sessionBroadcaster: runtimeServices.sessionBroadcaster,
    logger: app.log,
    warn: context.warn,
    antigravityExecutor: antigravityEphemeralExecutor,
    ...(claudeEphemeralExecutor === undefined ? {} : { claudeExecutor: claudeEphemeralExecutor }),
    overrides,
  });
  const deliverToCaller = async (
    delivery: { callerSessionId: string; deliveryId: string; text: string },
    source: string,
  ): Promise<void> => {
    const response = await executeSessionIntervention(
      {
        ...providers.runtime.sessionActionCommandRoutes,
        deliveryRepositoryProvider: async () =>
          (await persistenceRepositoryProvider()).deliveries,
        onSessionDeliveryFailed: sessionDeliveryFailedBroadcaster(runtimeServices.sessionBroadcaster),
      },
      SERVICE_CALLER,
      delivery.callerSessionId,
      {
        text: delivery.text,
        delivery_id: delivery.deliveryId,
        delivery_intent: "human_live_steer",
        relation_key: delivery.deliveryId,
        completion_id: delivery.deliveryId,
        source,
        caller_info: { source: "system" },
      },
    );
    if (response.status < 200 || response.status >= 300) {
      throw new Error(
        `session delivery to ${delivery.callerSessionId} failed with status ${response.status}: ${JSON.stringify(response.body)}`,
      );
    }
  };
  const sessionStartAbortCheck = new SessionStartAbortCheckService({
    store: new SessionStartAbortRepository(
      resolveSqlClient,
    ),
    getConnectedNode: (nodeId) => registry.getConnectedNode(nodeId),
    reconcileCandidates: (nodeId, connectionId, candidates) =>
      sessionReconciliation.reconcileCandidates(nodeId, connectionId, candidates),
    deliver: (delivery) => deliverToCaller(delivery, SESSION_START_ABORT_SOURCE),
    warn: (message) => context.warn(message),
  });
  const childSessionCheck = new ChildSessionCheckService({
    systemTimezone: installationSettings.systemTimezone,
    store: new ChildSessionCheckRepository(
      resolveSqlClient,
    ),
    deliver: (delivery) => deliverToCaller(delivery, CHILD_SESSION_CHECK_SOURCE),
    nodeState: (nodeId) => {
      if (registry.getConnectedNode(nodeId) === undefined) return { connected: false };
      return {
        connected: true,
        runningSessionIds: registry.getReportedRunningSessionIds(nodeId),
      };
    },
    warn: (message) => context.warn(message),
  });
  childSessionCheckService = childSessionCheck;
  persistentNodeConnectNotifier = new PersistentNodeConnectNotifier({
    listPersistentSessions: async () =>
      (await persistenceRepositoryProvider()).sessionReads.listPersistentSessions(),
    defaultPasAgentId: () => config.default_pas_agent_id ?? persistentDefaults.snapshot().persistent_defaults.agent_id,
    getConnectedNode: (nodeId) => registry.getConnectedNode(nodeId),
    deliver: (delivery) => deliverToCaller(delivery, PERSISTENT_NODE_CONNECT_SOURCE),
    warn: (message) => context.warn(message),
  });
  nodeResourceAlertMonitor = new NodeResourceAlertMonitor({
    config: () => nodeResourceAlertSettings.snapshot(),
    onAlert: (event) => persistentNodeConnectNotifier?.notifyResourceAlert(event) ?? Promise.resolve(),
    onRecovered: (event) => persistentNodeConnectNotifier?.notifyResourceRecovered(event) ?? Promise.resolve(),
    listResumableCards: async () => readResumableCardsSummary(await resolveSqlClient()),
    onLowLoad: (event) => persistentNodeConnectNotifier?.notifyResourceLowLoad(event) ?? Promise.resolve(),
    warn: (message) => context.warn(message),
  });
  const maintenanceService = new OrchestratorMaintenanceService({
    sessionCache: registry.sessionCache,
    pushNotifier,
    memoryStats,
    recoverPendingImmediateDeliveries: async () => {
      const deliveries = (await persistenceRepositoryProvider()).deliveries;
      for (const node of registry.listConnectedNodes()) {
        try {
          await replayPendingImmediateDeliveriesForNode({
            nodeId: node.nodeId,
            connectionId: node.connectionId,
            profileUse: providers.profileUse,
            deliveries,
            sessionRouter: runtimeServices.sessionRouter,
            sessionBridge: runtimeServices.sessionBridge,
            warn: context.warn,
            moveToPersistentRunNode: providers.runtime.sessionActionCommandRoutes.moveToPersistentRunNode,
            attemptTokenPrefix: "maintenance",
          });
        } catch (error) {
          context.warn(warningMessage(
            `pending immediate delivery recovery failed for ${node.nodeId}`,
            error,
          ));
        }
        try {
          await cardDispatchRuntime?.kickPendingWorkForNode(node.nodeId);
        } catch (error) {
          context.warn(warningMessage(`pending card work recovery failed for ${node.nodeId}`, error));
        }
      }
    },
    onDeliveryRecoveryError: (error) => {
      context.warn(warningMessage("pending immediate delivery recovery failed", error));
    },
    runChildSessionCheck: async () => await childSessionCheck.checkOnce(),
    onChildSessionCheckError: (error) => {
      context.warn(warningMessage("child session check failed", error));
    },
    runSessionStartAbortCheck: async () => await sessionStartAbortCheck.checkOnce(),
    onSessionStartAbortCheckError: (error) => {
      context.warn(warningMessage("session start abort check failed", error));
    },
    runEventIngressReceiptRetention: async () => {
      const deleted = await deleteExpiredEventIngressReceipts(await resolveSqlClient());
      if (deleted > 0) app.log.info({ deleted }, "Expired event ingress receipts deleted");
    },
    onEventIngressReceiptRetentionError: (error) => {
      context.warn(warningMessage("event ingress receipt retention failed", error));
    },
    runEventSearchIndexPruning: async () => {
      const enqueued = await pruneEventSearchIndex(await resolveSqlClient(), installationSettings);
      if (enqueued > 0) app.log.info({ enqueued }, "Event search index pruning queued");
    },
    onEventSearchIndexPruningError: (error) => {
      context.warn(warningMessage("event search index pruning failed", error));
    },
    runArchiveDeletionPurge: async () => {
      const purged = await purgeArchiveDeletions(await resolveSqlClient(), archiveStorageSettings, { now: new Date(), batchSize: 100 });
      if (purged.failed > 0) app.log.warn(purged, "Archive deletion purge left failed rows");
      else if (purged.deleted + purged.queueOnlyDeleted > 0) app.log.info(purged, "Archive deletion purge finished");
    },
    onArchiveDeletionPurgeError: (error) => {
      context.warn(warningMessage("archive deletion purge failed", error));
    },
    runArchiveSchedule: async () => {
      const result = await archiveRuns.runScheduled();
      if (result) app.log.info({ runId: result.runId, status: result.status }, "Archive schedule run finished");
      const verification = await archiveRuns.runVerifyScheduled();
      if (verification) app.log.info({ runId: verification.runId, status: verification.status }, "Archive verify schedule run finished");
    },
    onArchiveScheduleError: (error) => {
      context.warn(warningMessage("archive schedule run failed", error));
    },
    onInfo: (event) => {
      app.log.info({ runtimeMemory: event }, "Orchestrator runtime memory");
    },
    onHeapPressure: ({ memory }) => {
      void persistentNodeConnectNotifier?.notifyHeapPressure(memory).catch((error: unknown) => {
        context.warn(warningMessage("heap pressure notice failed", error));
      });
    },
    onWarning: (event) => {
      app.log.warn(
        { runtimeMemory: event },
        "Orchestrator heap usage ratio reached warning threshold",
      );
    },
  });
  let resourcesClosed = false;
  let documentIndexWarmupTimer: ReturnType<typeof setTimeout> | undefined;
  let backgroundStart: Promise<void> | undefined;
  let backgroundStop: Promise<void> | undefined;
  let currentStopStep: string | undefined;
  const runStopStep = async (step: string, run: () => Promise<void> | void): Promise<void> => {
    currentStopStep = step;
    const startedAt = Date.now();
    try {
      await run();
    } finally {
      currentStopStep = undefined;
      app.log.info(
        {
          event: "orchestrator.stop_background_step",
          step,
          elapsed_ms: Math.max(0, Date.now() - startedAt),
        },
        "orchestrator stop background step",
      );
    }
  };
  const startBackground = async () => {
    backgroundStop = undefined;
    if (!externalEventsTarget) await loadExternalEvents();
    externalEventsTarget?.resumeWrites();
    deadLetterStore.resumeWrites();
    cardDispatchRuntime.dispatcher.resume();
    backgroundActive = true;
    await dbCatalogRepository.agentPortraitRepository.ready().catch((error) =>
      context.warn(`agent portrait store load failed: ${String(error)}`));
    outboundWebhookService?.start();
    await sessionReconciliation.start();
    const startRemaining = async () => {
      if (!backgroundActive) return;
      providers.sessionStatisticsRoutes.startBackground?.();
      await recurringJobScheduler?.start();
      await dbCatalogRepository.agentProfileRepository.list();
      try { await (await persistenceRepositoryProvider()).persistentReports!.syncActiveBoards(context.warn); }
      catch(error){context.warn(`PAS board boot refresh failed: ${String(error)}`);}
      await cardDispatchRuntime.dispatcher.dispatch();
      if (!backgroundActive) return;
      usageSummaryService.start(); maintenanceService.start(); turnSummaryPipeline?.start?.();
      eventSearchOutboxWorker.start();
      claudeCentralService?.start();
      mcpCentralSync?.start();
      librarian.start();
      atomAutoSync?.start();
      lifecycle.markReady();
      documentIndexWarmupTimer = setTimeout(() => {
        documentIndexWarmupTimer = undefined;
        const startedAt = Date.now();
        context.warn("session document index warmup started");
        void (dbCatalogRepository.cogitoSearchProvider.warmup?.() ?? Promise.resolve(0))
          .then((count) => context.warn(`session document index warmup finished: count=${count} elapsed_ms=${Date.now() - startedAt}`))
          .catch((error: unknown) => context.warn(`session document index warmup failed: elapsed_ms=${Date.now() - startedAt} error=${String(error)}`));
      }, SESSION_DOCUMENT_INDEX_WARMUP_DELAY_MS);
      documentIndexWarmupTimer.unref();
    };
    if (overrides.pageGate) {
      backgroundStart = overrides.pageGate.run(startRemaining).catch(error => context.warn(`background startup failed: ${String(error)}`));
    } else await startRemaining();
  };
  const stopBackground = (): Promise<void> => {
    if (backgroundStop !== undefined) return backgroundStop;
    backgroundStop = (async () => {
      backgroundActive = false;
      await runStopStep("outboundWebhook", () => outboundWebhookService?.stop());
      await runStopStep("sessionReconciliation", () => sessionReconciliation.close());
      await runStopStep("nodeRecoveryTasks", async () => { await Promise.allSettled([...nodeRecoveryTasks]); });
      await runStopStep("backgroundStart", async () => {
        await backgroundStart;
        if (documentIndexWarmupTimer !== undefined) { clearTimeout(documentIndexWarmupTimer); documentIndexWarmupTimer = undefined; }
      });
      await runStopStep("librarian", () => librarian.stop());
      await runStopStep("atomAutoSync", () => atomAutoSync?.stop());
      await runStopStep("maintenance", () => maintenanceService.stop());
      await runStopStep("sessionStatistics", () => providers.sessionStatisticsRoutes.stopBackground?.());
      await runStopStep("recurringJobScheduler", () => recurringJobScheduler?.stop());
      await runStopStep("usageSummary", () => usageSummaryService.stop());
      await runStopStep("claudeCentral", async () => {
        mcpCentralSync?.stop();
        await claudeCentralService?.stop();
      });
      await runStopStep("dispatcher.pause", () => cardDispatchRuntime.dispatcher.pause());
      await runStopStep("automationRuntime", () => automationRuntime.stop());
      await runStopStep("turnSummary.drain", () => turnSummaryPipeline?.drain());
      await runStopStep("eventSearchOutbox.drain", async () => {
        eventSearchOutboxWorker.stop();
        await eventSearchOutboxWorker.drain();
      });
      await runStopStep("externalEvents.pauseWrites", () => externalEventsTarget?.pauseWrites());
      await runStopStep("deadLetter.pauseWrites", () => deadLetterStore.pauseWrites());
    })();
    return backgroundStop;
  };
  /** Closes new writes and new card work without waiting for the stop steps still running. */
  const fenceWrites = async (): Promise<void> => {
    cardDispatchRuntime.dispatcher.fence();
    await Promise.all([externalEventsTarget?.pauseWrites(), deadLetterStore.pauseWrites()]);
  };
  const closeResources = async (handover: boolean) => {
    if (resourcesClosed) return;
    resourcesClosed = true;
    const runShutdownStep = async (
      step: string,
      action: () => Promise<void> | void,
    ): Promise<void> => {
      context.onShutdownStage?.(step);
      const startedAt = Date.now();
      try {
        await action();
      } finally {
        app.log.info(
          {
            event: "orchestrator.shutdown_step",
            step,
            elapsed_ms: Math.max(0, Date.now() - startedAt),
          },
          "orchestrator shutdown step",
        );
      }
    };
    if (handover) {
      await runShutdownStep("background_stop", async () => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const finished = await Promise.race([
          stopBackground().then(() => true),
          new Promise<false>(resolve => {
            timer = setTimeout(() => resolve(false), HANDOVER_BACKGROUND_STOP_WAIT_MS);
            timer.unref();
          }),
        ]).finally(() => { if (timer !== undefined) clearTimeout(timer); });
        if (!finished) {
          app.log.warn(
            {
              event: "orchestrator.handover.background_stop_over_budget",
              budget_ms: HANDOVER_BACKGROUND_STOP_WAIT_MS,
              ...(currentStopStep === undefined ? {} : { step: currentStopStep }),
            },
            "orchestrator handover exit: background stop is still running",
          );
        }
      });
    } else {
      backgroundActive = false;
      if (documentIndexWarmupTimer !== undefined) {
        clearTimeout(documentIndexWarmupTimer);
        documentIndexWarmupTimer = undefined;
      }
      await runShutdownStep("librarian_stop", () => librarian.stop());
      await runShutdownStep("atom_auto_sync_stop", () => atomAutoSync?.stop());
      await runShutdownStep("maintenance_stop", () => maintenanceService.stop());
      await runShutdownStep("session_reconciliation_close", () => sessionReconciliation.close());
      await runShutdownStep("recurring_scheduler_stop", () => recurringJobScheduler?.stop());
      await runShutdownStep("usage_summary_stop", () => usageSummaryService.stop());
      await runShutdownStep("claude_central_stop", async () => {
        mcpCentralSync?.stop();
        await claudeCentralService?.stop();
      });
      await runShutdownStep("card_dispatch_drain", () => cardDispatchRuntime.dispatcher.drain());
      await runShutdownStep("automation_runtime_stop", () => automationRuntime.stop());
      await runShutdownStep("turn_summary_drain", () => turnSummaryPipeline?.drain());
      eventSearchOutboxWorker.stop();
      await eventSearchOutboxWorker.drain();
    }
    summarySettings.close();
    persistentDefaults.close();
    nodeResourceAlertSettings.close();
    modelCatalog.close();
    antigravityBackend.close();
    sessionIsolationSettings.close();
    defaultExecutionNode.close();
    installationSettings.close();
    await runShutdownStep("push_notifier_close", () => pushNotifier.close());
    await runShutdownStep("search_pool_close", () => searchDbConnectionFactory.close());
    await runShutdownStep("cogito_search_pool_close", () => cogitoSearchPool.close());
    await runShutdownStep("db_catalog_close", () => dbCatalogRepository.close());
  };
  return {
    backendPermissions,
    app,
    effectiveConfig: config,
    beginShutdown:()=>lifecycle.beginShutdown(),
    startBackground,
    stopBackground,
    fenceWrites,
    resumeBackground: startBackground,
    markOwner: () => registry.beginHandoverNodeWait(),
    waitForPendingCommands: async () => {
      const deadline = Date.now() + 3_000;
      while (registry.pendingCommandCount() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
    },
    closePages: async () => {
      const timer = setTimeout(() => app.log.warn("page handover save exceeds 3 seconds"), 3_000);
      try { await pageYjsService?.closeForHandover(); } finally { clearTimeout(timer); }
    },
    closeResources: async () => await closeResources(false),
    closeHandoverResources: async () => await closeResources(true),
  };
}

/** 한 번의 재생에서 처리하는 배달 수 상한. 예전 100건 일괄 claim과 같은 값이다. */
const REPLAY_PENDING_DELIVERY_LIMIT = 100;

export function createCentralRuntimeConfigValidator(
  bootstrapConfig: OrchServerEnvironmentConfig,
  sqlResolver: LiveDbSqlResolver,
): CentralRuntimeConfigValidator {
  return async (candidate) => {
    try {
      mergeCentralRuntimeConfigIntoOrchConfig(bootstrapConfig, candidate);
      if (candidate.authBoundary.legacyServiceAccess === "on") {
        await installAccess(
          sqlResolver,
          async () => Boolean(candidate.authBoundary.dashboardAdminPassword),
        ).checkStartup();
      }
    } catch (error) {
      if (!(error instanceof RuntimeConfigRuleError)) throw error;
      throw new RuntimeConfigError(422, "RUNTIME_CONFIG_INVALID", error.message, [error.issue]);
    }
  };
}

async function loadEffectiveRuntimeConfig(
  bootstrapConfig: OrchServerEnvironmentConfig,
  resolveSqlClient: () => Promise<SqlClient>,
  validateCentralRuntimeConfig: CentralRuntimeConfigValidator,
  warn: (message: string) => void,
): Promise<OrchServerEnvironmentConfig> {
  const sql = await resolveSqlClient();
  const existing = await getCentralRuntimeConfig(sql);
  if (existing.config !== null) {
    return mergeCentralRuntimeConfigIntoOrchConfig(bootstrapConfig, existing.config);
  }
  const candidate = extractCentralRuntimeSeedFromEnv(bootstrapConfig);
  try {
    await validateCentralRuntimeConfig(candidate);
  } catch (error) {
    warn(
      `Central runtime config could not be seeded from env: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    if (error instanceof RuntimeConfigError) {
      throw new StartupPreflightError(error.message);
    }
    throw error;
  }
  const seeded = await seedCentralRuntimeConfigIfAbsent(sql, candidate, "system:env-seed");
  if (seeded.seeded) {
    return mergeCentralRuntimeConfigIntoOrchConfig(bootstrapConfig, candidate);
  }
  const stored = await getCentralRuntimeConfig(sql);
  return mergeCentralRuntimeConfigIntoOrchConfig(
    bootstrapConfig,
    stored.config ?? candidate,
  );
}

export async function replayPendingImmediateDeliveriesForNode(input: {
  nodeId: string;
  connectionId: string;
  deliveries: SessionDeliveryRepository;
  sessionRouter: OrchestratorRuntimeServices["sessionRouter"];
  sessionBridge: OrchestratorRuntimeServices["sessionBridge"];
  warn(message: string): void;
  moveToPersistentRunNode?(sessionId: string): Promise<void>;
  profileUse?: ProfileUseAccess;
  attemptTokenPrefix?: "node-ready" | "maintenance";
}): Promise<void> {
  const attemptTokenPrefix = input.attemptTokenPrefix ?? "node-ready";
  const attemptToken = `${attemptTokenPrefix}:${input.nodeId}:${input.connectionId}`;
  // Send-time claims (card #1653): claiming 100 rows up front made every row after
  // the first 30-second node wait expire before it was even sent. Claim one row
  // right before sending it, in enqueue order, up to the same 100-row budget.
  // Rows already attempted in this pass are excluded so a row released with a
  // zero delay cannot be re-claimed and burn the retry budget in one pass.
  const attemptedDeliveryIds: string[] = [];
  while (attemptedDeliveryIds.length < REPLAY_PENDING_DELIVERY_LIMIT) {
    const claimed = await input.deliveries.recovery.claimPendingImmediateIntentsForNode(
      input.nodeId,
      attemptToken,
      1,
      DELIVERY_CLAIM_TTL_MS,
      [...attemptedDeliveryIds],
    );
    const row = claimed[0];
    if (!row) return;
    attemptedDeliveryIds.push(row.delivery_id);
    if (isRemovedTargetWorktree(row.target_worktree_id, row.target_worktree_state)) {
      const failure = `target session worktree removed: ${row.target_worktree_id}`;
      await input.deliveries.markUncertain(row.delivery_id, attemptToken, failure);
      input.warn(failure);
      continue;
    }
    try {
      const parsed = sessionDeliveryInterventionPayload(row, attemptToken);
      if (!parsed.ok) throw new Error(parsed.message);
      await input.profileUse?.requireDeliveryResume(row, parsed.value.agentSessionId);
      if (row.source === "card_created" || row.source === "card_link_unbound" || row.source === "coordinator_request") {
        await input.moveToPersistentRunNode?.(parsed.value.agentSessionId);
      }
      const routed = await input.sessionRouter
        .routeExistingSessionPendingCommand(parsed.value);
      const response = await input.sessionBridge.sendPendingCommand(routed);
      if (response.status === "error" || response.type === "error") {
        throw new PendingNodeCommandRejectedError({
          commandType: routed.command.commandType,
          requestId: routed.command.requestId,
          message: String(response.message ?? response.code ?? "intervene failed"),
          response,
        });
      }
    } catch (error) {
      const failure = warningMessage(
        `${attemptTokenPrefix} delivery ${row.delivery_id} dispatch failed`,
        error,
      ) + nodeRejectionDetailsSuffix(error);
      await releaseDeliveryAttemptAfterSendFailure({
        repository: input.deliveries,
        deliveryId: row.delivery_id,
        attemptToken,
        error,
        failure,
        attemptCount: row.attempt_count,
      });
      input.warn(failure);
    }
  }
}

/**
 * 반복 작업 발사 입력. 만든 사람의 caller_info를 보존한 사본에 이 실행이
 * 스케줄러에서 나왔다는 표시 세 개를 덧붙인다. source는 바꾸지 않는다.
 */
export function recurringSessionCreateInput(
  job: Pick<
    RecurringJob,
    "jobId" | "prompt" | "nodeId" | "agentId" | "modelPreset" | "modelPresetFallbacks" | "folderId" | "executionCaller" | "ownerEmail"
  >,
  run: Pick<RecurringJobRun, "runId" | "sessionId">,
): CreateRecurringSessionInput {
  return {
    sessionId: run.sessionId,
    prompt: job.prompt,
    nodeId: job.nodeId,
    agentId: job.agentId,
    modelPreset: job.modelPreset,
    modelPresetFallbacks: job.modelPresetFallbacks,
    folderId: job.folderId,
    callerInfo: {
      ...job.executionCaller,
      email: job.ownerEmail,
      scheduled_by: "recurring_job",
      recurring_job_id: job.jobId,
      recurring_run_id: run.runId,
    },
  };
}

export function createCardWorkErrorSessionEffectApplier(
  applyEffect: EventSessionEffectApplier = applyEventSessionEffect,
): EventSessionEffectApplier {
  return async (sql, input) => {
    const effect = input.effect;
    if (effect.kind !== "terminal_transition" || effect.status !== "error"
      || (effect.termination_reason !== "error_aborted" && effect.termination_reason !== "auth_required")) return await applyEffect(sql, input);
    const owner = (await sql<Array<{
      execution_command_id: string | null;
      execution_registration_id: string | null;
    }>>`SELECT execution_command_id,execution_registration_id
      FROM sessions WHERE session_id=${input.envelope.session_id}`)[0];
    const application = await applyEffect(sql, input);
    const canonical = application.canonicalSession;
    if (application.applied && canonical?.status === "error"
      && canonical.termination_reason === effect.termination_reason
      && canonical.termination_event_id === input.eventId) {
      await relayCanonicalErrorTx(sql as unknown as RepositorySql, {
        sessionId: input.envelope.session_id,
        eventId: input.eventId,
        executionCommandId: owner?.execution_command_id ?? "",
        registrationId: owner?.execution_registration_id ?? "",
        applied: application.applied,
        status: canonical.status,
        terminationReason: canonical.termination_reason,
        message: canonical.termination_detail ?? effect.termination_detail ?? "",
      });
    }
    return application;
  };
}

export function createCardWorkErrorIngressCommitter(
  repository: Pick<EventIngressRepository, "commitBatch">,
  kickCanonicalWorkError: (sessionId: string, eventId: number) => Promise<void>,
) {
  return {
    async commitBatch(nodeId: string, batch: import("./node/event_ingress_types.js").EventAppendBatch) {
      const results = await repository.commitBatch(nodeId, batch);
      for (const result of results) {
        if (result.outcome === "dead_lettered") continue;
        const effect = result.envelope.session_effect;
        const canonical = result.sessionEffectApplication?.canonicalSession;
        if (effect?.kind === "terminal_transition" && effect.status === "error"
          && (effect.termination_reason === "error_aborted" || effect.termination_reason === "auth_required")
          && result.sessionEffectApplication?.applied === true
          && canonical?.status === "error" && canonical.termination_reason === effect.termination_reason
          && canonical.termination_event_id === result.eventId) {
          void kickCanonicalWorkError(result.envelope.session_id, result.eventId);
        }
      }
      return results;
    },
  };
}

function sessionDeliveryFailedBroadcaster(
  broadcaster: OrchestratorRuntimeServices["sessionBroadcaster"],
): (failure: SessionDeliveryFailure) => void {
  return ({ agentSessionId, deliveryId, reason }) => {
    broadcaster.append({
      type: "session_delivery_failed",
      agent_session_id: agentSessionId,
      ...(deliveryId ? { delivery_id: deliveryId } : {}),
      ...(reason != null ? { reason } : {}),
    });
  };
}

function warningMessage(message: string, error: unknown): string {
  if (error instanceof Error && error.message) return `${message}: ${error.message}`;
  return error === undefined ? message : `${message}: ${String(error)}`;
}

type ProductionRouteOptionDeps = {
  readonly invokeSummary?: ReturnType<typeof createSummaryInvocation>;
  readonly backendPermissions?: ReturnType<typeof createBackendPermissionResolver>;
  readonly turnAccounts?: (id:string, nodeId:string, deliveries?:readonly string[], identity?:string) => Promise<{owner: Awaited<ReturnType<SessionOwnerResolver>>; scopes: ExecutionAccounts["scopes"]; deniedDeliveryIds?: string[]}>;
  readonly resolveAuditSql?: () => Promise<SqlClient>;
  readonly config: CreateAppOptions["config"];
  readonly runtime: OrchestratorRuntimeServices;
  readonly webNotifications?: WebSseNotificationChannel;
  readonly providers: LiveOrchestratorProviderBundle;
  readonly persistenceRepositoryProvider: NonNullable<
    CreateAppOptions["persistenceHostRoutes"]
  >["repositoryProvider"];
  readonly usageSummary: UsageSummaryService;
  readonly nodeCredentials: NodeCredentialResolver | null;
  readonly corsAllowedOrigins?: readonly string[];
  readonly homeHandover?: import("./folders/homes.js").HomeHandover;
  readonly folderProjectIdentityService?: FolderProjectIdentityService;
  readonly memoryStats?: ReturnType<typeof createOrchestratorMemoryStatsCollector>;
  readonly ephemeralLlmRoutes?: EphemeralLlmRouteOptions;
  readonly cardServiceProvider?: NonNullable<CreateAppOptions["folderRoutes"]>["cardServiceProvider"];
  readonly scheduleRepositoryProvider?: NonNullable<CreateAppOptions["scheduleHostRoutes"]>["repositoryProvider"];
  readonly folderControlPlaneServiceProvider?: NonNullable<CreateAppOptions["folderRoutes"]>["controlPlaneServiceProvider"];
  readonly databaseSchemaProvider?: PublicDatabaseSchemaProvider;
  readonly personalMatches?: PersonalMatches;
  readonly teamSearch?: McpHostOptions["teamSearch"] & { person?: (request: FastifyRequest) => Promise<{id:string} | null> };
  readonly mcpSkills?: McpHostOptions["skills"];
  readonly cardExecutionServiceProvider?: NonNullable<CreateAppOptions["folderRoutes"]>["cardExecutionServiceProvider"];
  readonly lifecycle?: OrchestratorLifecycle;
  readonly workDispatchServiceProvider?: NonNullable<McpHostOptions["cards"]["workDispatchServiceProvider"]>;
  readonly nodePairing?: NodePairingService;
  readonly single?: () => Promise<boolean>;
  readonly mainPas?: MainPas;
  readonly librarian?: McpHostOptions["librarian"];
  readonly conversationSql?: SqlClient;
  readonly archiveThaw?: ThawService;
  readonly deadLetterStore?: Pick<FileEventIngressDeadLetterStore, "list">;
  readonly externalAccessReplySignal?: ExternalReplySignal;
  readonly defaultExecutionNodeId?: DefaultExecutionNodeLookup;
  readonly webhooks?: McpHostOptions["webhooks"];
  readonly claudeCentral?: ClaudeCentralService;
  readonly defaultPasAgentId?: string | null;
  readonly mcpCentral?: McpCentralService;
  readonly mcpCentralSync?: McpCentralSyncService;
  readonly resolveMcpSessionOwner?: SessionOwnerResolver;
  readonly persistentSessionBootstrap?: boolean;
  readonly mcpCentralActions?: ReturnType<typeof createMcpTestPreviewService>;
  readonly modelPresetSecretSync?: ModelPresetSecretSyncService;
  readonly publishOrigins?: () => string[];
  readonly systemTimezone?: () => string;
};

export function buildProductionRouteOptions({
  invokeSummary,
  webNotifications,
  backendPermissions,
  turnAccounts,
  resolveAuditSql,
  config,
  runtime,
  providers,
  persistenceRepositoryProvider,
  usageSummary,
  nodeCredentials,
  corsAllowedOrigins = [],
  folderProjectIdentityService,
  homeHandover,
  memoryStats,
  ephemeralLlmRoutes,
  cardServiceProvider,
  scheduleRepositoryProvider,
  folderControlPlaneServiceProvider,
  databaseSchemaProvider,
  personalMatches,
  teamSearch,
  mcpSkills,
  cardExecutionServiceProvider,
  lifecycle,
  workDispatchServiceProvider,
  nodePairing,
  single,
  mainPas,
  librarian,
  conversationSql,
  archiveThaw,
  deadLetterStore,
  externalAccessReplySignal,
  defaultExecutionNodeId = () => null,
  webhooks,
  claudeCentral,
  defaultPasAgentId,
  mcpCentral,
  mcpCentralSync,
  resolveMcpSessionOwner,
  persistentSessionBootstrap,
  mcpCentralActions,
  modelPresetSecretSync,
  publishOrigins,
  systemTimezone,
}: ProductionRouteOptionDeps): CreateAppOptions {
  const steeringAgents = new WeakMap<FastifyRequest, string>();
  const auditSessionCommands = resolveAuditSql ? {
    commandAudit: createSessionCommandAudit(resolveAuditSql,
      request => providers.folderRoutes.resolveDashboardUserId?.(request) ?? null,
      request => steeringAgents.get(request)),
    async allowUnattributedSteering(request: FastifyRequest) {
      if (systemBearer(request, config.systemBearerToken) === "system") return true;
      const auth = verifyServiceBearerAuthorization(request.headers.authorization, {
        configuredToken: config.authBearerToken, environment: config.environment, nodeCredentials,
      });
      return auth.ok && await isLegacySystemRequest(request, auth, config.legacyServiceAccess, single);
    },
  } : {};
  const adminAccess = resolveMcpSessionOwner === undefined ? providers.adminUsersRoutes.provider : createAgentAccessProvider({
    provider: providers.adminUsersRoutes.provider,
    auth: { configuredToken: config.authBearerToken, environment: config.environment, nodeCredentials },
    resolveSessionOwner: resolveMcpSessionOwner,
    readSessionNode: async id => (await (await persistenceRepositoryProvider()).sessionReads.getSession(id))?.node_id,
  });
  const sessionAccessProvider = providers.sessionCatalogRoutes.accessProvider;
  if (scheduleRepositoryProvider !== undefined && sessionAccessProvider === undefined) {
    throw new Error("session access provider is required for resume-after-limit routes");
  }
  if (sessionAccessProvider === undefined) {
    throw new Error("session access provider is required for persistent session settings routes");
  }
  const turnAccess = createTurnAccess({
    single, legacyServiceAccess: config.legacyServiceAccess,
    systemBearerToken: config.systemBearerToken,
    auth: { configuredToken: config.authBearerToken, environment: config.environment, nodeCredentials },
    read: async () => (await persistenceRepositoryProvider()).sessionReads,
    access: sessionAccessProvider,
    resolveOwner: resolveMcpSessionOwner,
  });
  const sessionRequestAccess: SessionRequestAccessGuard = {
    async requireSessionAccess(input) {
      if (isServiceCaller(input.request)) return;
      const route = input.request.routeOptions?.url ?? "";
      if (input.request.method === "POST" && /\/(intervene|message|messages|respond|interrupt)$/.test(route)) {
        const interrupt = route.endsWith("/interrupt");
        const result = await turnAccess(input.request, input.sessionId, interrupt, !interrupt && !route.endsWith("/respond"));
        if (result.callerId) steeringAgents.set(input.request, result.callerId);
        return;
      }
      const service = verifyServiceBearerAuthorization(
        input.request.headers.authorization,
        {
          configuredToken: config.authBearerToken,
          environment: config.environment,
          nodeCredentials,
        },
      );
      if (service.ok && !service.developmentBypass) return;
      await sessionAccessProvider.requireSessionAccess(input);
    },
  };
  const persistentSessionSettingsService = new PersistentSessionSettingsService({
    mainPas,
    reads: async () => (await persistenceRepositoryProvider()).sessionReads,
    access: sessionAccessProvider,
    catalog: providers.sessionCatalogRoutes.provider,
    commands: providers.runtime.sessionActionCommandRoutes,
    createSession: (request, body, logger) =>
      executeCreateSessionRoute(providers.runtime.sessionCommandRoutes, request, body, logger),
    presets: providers.modelPresetAvailability,
    profiles: providers.nodeAgentProfileRoutes.provider,
    modelCatalog: providers.modelCatalog,
    defaultExecutionNodeId,
    connectedNodeIds: () => runtime.registry.listConnectedNodes().map(node => node.nodeId),
    ...(conversationSql === undefined ? {} : {
      resolveOwnerUserId: async (email: string) => {
        const normalizedEmail = email.trim().toLowerCase();
        const [owner] = await conversationSql<{ id: string }[]>`
          SELECT id FROM users WHERE NOT disabled AND id = COALESCE(
            (SELECT user_id FROM user_email_aliases WHERE email = ${normalizedEmail}),
            (SELECT id FROM users WHERE email = ${normalizedEmail})
          )
        `;
        return owner?.id ?? null;
      },
      isAuthenticatedServiceRequest: (request: FastifyRequest) => {
        const auth = verifyServiceBearerAuthorization(request.headers.authorization, {
          configuredToken: config.authBearerToken, environment: config.environment, nodeCredentials,
        });
        return auth.ok && !auth.developmentBypass;
      },
    }),
    ...(defaultPasAgentId === undefined ? {} : { defaultPasAgentId }),
    ...(persistentSessionBootstrap === undefined ? {} : { bootstrapEnabled: persistentSessionBootstrap }),
    ...(providers.runtime.sessionCommandRoutes.installLanguage === undefined
      ? {}
      : { installLanguage: providers.runtime.sessionCommandRoutes.installLanguage }),
    ...(providers.folderRoutes.resolveDashboardUserId === undefined
      ? {}
      : { resolveCallerId: providers.folderRoutes.resolveDashboardUserId }),
  });
  const conversationService = conversationSql ? new ConversationService({
    sql: conversationSql, access: sessionAccessProvider, persistent: persistentSessionSettingsService,
    reads: async () => (await persistenceRepositoryProvider()).sessionReads,
    catalog: new ConversationCatalog({
      get defaultNodeId() { return defaultExecutionNodeId() ?? ""; },
      modelCatalog: providers.modelCatalog,
      listNodes: () => runtime.registry.listAllNodes().map(node => ({ nodeId: node.nodeId, connected: node.connected })),
      listKnownForNode: (nodeId, viewer) => providers.modelPresetAvailability.listKnownForNode(nodeId, viewer),
      listAgentProfiles: nodeId => providers.nodeAgentProfileRoutes.provider.listAgentProfiles(nodeId),
    }),
    create: (request, body, id, logger) => executeCreateSessionRoute(providers.runtime.sessionCommandRoutes, request, body, logger, id),
    waitForCreatedSession: (id, nodeId) => providers.runtime.sessionCommandRoutes.router.waitForCreatedSession(id, nodeId),
    moveSessionToFolder: async (sessionId, folderId, policy) => {
      await providers.sessionCatalogRoutes.provider.moveSessionsToFolder([sessionId], folderId, undefined, policy);
    },
  }) : undefined;
  const conversationPorts = conversationSql ? createConversationMessagePorts(conversationSql, providers.attachmentRoutes, {
    ...providers.runtime.sessionActionCommandRoutes,
    ...auditSessionCommands,
    deliveryRepositoryProvider: async () => (await persistenceRepositoryProvider()).deliveries,
    onSessionDeliveryFailed: sessionDeliveryFailedBroadcaster(runtime.sessionBroadcaster),
  }) : undefined;
  const uploadInlineAttachment: SessionActionInlineAttachmentUpload | undefined = conversationPorts === undefined
    ? undefined
    : async (caller: FastifyRequest | ServiceCaller, sessionId, file, uploadId) => {
        if (!("headers" in caller)) {
          throw Object.assign(new Error("Fastify request required for inline attachment upload"), {
            code: "ATTACHMENT_INPUT_UNAVAILABLE",
            statusCode: 503,
          });
        }
        return await conversationPorts!.upload(caller, sessionId, file, uploadId);
      };
  return {
    config,
    corsAllowedOrigins,
    ...(conversationService ? { conversationRoutes: { service: conversationService,
      async requireSteeringAccess(request, sessionId) {
        const result = await turnAccess(request, sessionId, false, true);
        if (result.callerId) steeringAgents.set(request, result.callerId);
      },
      viewer: providers.nodeAgentProfileRoutes.viewer,
      resolveProfileUse: providers.nodeAgentProfileRoutes.resolveProfileUse,
      messages: new ConversationMessageService(conversationSql!, conversationPorts!), liveEvents: providers.runtime.sessionHistoryRoutes.liveEvents, closeAfterHistorySync: providers.runtime.sessionHistoryRoutes.closeAfterHistorySync, resolveAccount: async (request) => {
      const service = verifyServiceBearerAuthorization(request.headers.authorization, {
        configuredToken: config.authBearerToken,
        environment: config.environment,
        nodeCredentials,
      });
      if (service.ok && !service.developmentBypass) return "service-token";
      const email = await providers.authenticatedUserResolvers.resolveEmail(request);
      if (email) return email.trim().toLowerCase();
      return service.ok ? "service-token" : null;
    } } } : {}),
    productionAuth: {
      resolveTokenAccess: providers.authRoutes.resolveTokenAccess,
      resolveOAuthAccess: providers.authenticatedUserResolvers.resolveOAuthAccess,
      nodeCredentials,
    },
    adminUsersRoutes: { ...providers.adminUsersRoutes, provider: { ...providers.adminUsersRoutes.provider, ...adminAccess, homeHandover,
      unrestricted: async id => (await resolveMcpSessionOwner?.(id))?.access?.restricted === false,
      backendPermissions, codexIdentity: usageSummary.codexIdentity, connectedNodes: () => runtime.registry.listConnectedNodes() } },
    atomRoutes: providers.atomRoutes,
    authRoutes: providers.authRoutes,
    attachmentRoutes: providers.attachmentRoutes,
    ...(providers.agentAttachmentRoutes === undefined ? {} : { agentAttachmentRoutes: providers.agentAttachmentRoutes }),
    ...(providers.workerAttachmentRoutes === undefined ? {} : { workerAttachmentRoutes: providers.workerAttachmentRoutes }),
    boardAssetRoutes: providers.boardAssetRoutes,
    boardItemRoutes: {
      ...providers.boardItemRoutes,
      host: providers.runtime.flatFolderContentRoutes.host,
    },
    flatFolderContentRoutes: providers.runtime.flatFolderContentRoutes,
    pageYjsRoutes: runtime.routeOptions.pageYjsRoutes,
    cogitoRoutes: providers.cogitoRoutes,
    executeProxyRoutes: {
      provider: {
        async executeNew(payload, request) {
          const user = request && await providers.authenticatedUserResolvers.resolveUserOrOAuthEmail(request);
          if (request && !user) {
            const bearer = verifyServiceBearerAuthorization(request.headers.authorization, {
              configuredToken: config.authBearerToken,
              environment: config.environment,
              nodeCredentials,
            });
            const verifiedService = bearer.ok && !bearer.developmentBypass && !bearer.principal;
            if (verifiedService || systemBearer(request, config.systemBearerToken) === "system") {
              return providers.executeProxyRoutes.provider.executeNew(payload, request);
            }
          }
          const { email: _email, external_agent_id: _externalAgent, ...caller } = payload.caller_info;
          if (user && request) {
            try {
              await sessionAccessProvider.requireFolderAccess({ request, folderId: payload.folderId ?? null, action: "use" });
            } catch (error) {
              if (error instanceof SessionResourceAccessError) throw new ExecuteProxyRouteError(error.statusCode, error.message);
              throw error;
            }
          }
          return providers.executeProxyRoutes.provider.executeNew({
            ...payload,
            caller_info: user ? { ...caller, source: "execute-proxy", email: user.email } : caller,
          }, request);
        },
        async executeResume(payload, request) {
          if (!request) throw new ExecuteProxyRouteError(401, "Authentication required");
          try {
            await turnAccess(request, payload.agent_session_id);
          } catch (error) {
            if (error instanceof SessionResourceAccessError) throw new ExecuteProxyRouteError(error.statusCode, error.message);
            throw error;
          }
          return providers.executeProxyRoutes.provider.executeResume(payload, request);
        },
      },
    },
    ...(ephemeralLlmRoutes === undefined ? {} : { ephemeralLlmRoutes }),
    ...(folderControlPlaneServiceProvider ? {
      mcpHostRoutes: {
        invokeSummary,
        librarian,
        teamSearch,
        ...(conversationSql && { askSql: conversationSql, isAskRun: (id: string) => isAskRun(conversationSql, id) }),
        workerRepositories: persistenceRepositoryProvider,
        single, legacyServiceAccess: config.legacyServiceAccess,
        systemBearerToken: config.systemBearerToken,
        resolveOwnerAccess: accessEmail => sessionAccessProvider.resolveAccess({ request: SERVICE_CALLER, accessEmail }),
        systemTimezone,
        ...(conversationSql === undefined ? {} : {
          externalAccess: {
            sql: conversationSql,
            ...(externalAccessReplySignal === undefined
              ? {}
              : { replySignal: externalAccessReplySignal }),
          },
        }),
        ...(webhooks === undefined ? {} : { webhooks }),
        sessionMessages: {
          ...providers.runtime.sessionActionCommandRoutes,
          ...auditSessionCommands,
        },
        persistentSessionSettings: persistentSessionSettingsService,
        authBearerToken: config.authBearerToken,
        nodeCredentials,
        ...(nodePairing ? { nodePairing } : {}),
        ...(mcpSkills ? { skills: mcpSkills } : {}),
        cards: { cardServiceProvider, provider: providers.folderRoutes.provider, resolveAccess: () => { throw new Error("MCP owner required"); },
          ...(cardExecutionServiceProvider ? { cardExecutionServiceProvider } : {}),
          ...(workDispatchServiceProvider ? { workDispatchServiceProvider } : {}) },
        cluster: {
          nodes: providers.runtime.nodeSnapshotRoutes,
          nodeAgentProfiles: providers.nodeAgentProfileRoutes,
          centralAgentProfiles: {
            ...providers.agentProfileRoutes,
            modelCatalog: providers.modelCatalog,
            async resolveActorIdForSession(sessionId) {
              const owner = await resolveMcpSessionOwner?.(sessionId);
              return owner ? providers.agentProfileRoutes.findActorId(owner.ownerEmail) : undefined;
            },
          },
          cogito: providers.cogitoRoutes,
          sessions: { ...providers.runtime.sessionCommandRoutes, ...auditSessionCommands },
          readSession: async id => (await persistenceRepositoryProvider()).sessionReads.getSession(id),
          ...(deadLetterStore === undefined ? {} : {
            eventIngress: {
              listDeadLetters: (input) => deadLetterStore.list(input),
              ...(conversationSql === undefined ? {} : {
                deliveryLatency: (input) =>
                  queryEventIngressDeliveryLatency(conversationSql as unknown as DeliveryLatencySql, input),
              }),
            },
          }),
        },
        board: {
          resolveMoveAccess: accessEmail => sessionAccessProvider.resolveAccess({request: SERVICE_CALLER, accessEmail}),
          host: providers.runtime.flatFolderContentRoutes.host,
          getSession: async id => (await persistenceRepositoryProvider()).sessionReads.getSession(id),
          listAgentProfiles: nodeId => providers.nodeAgentProfileRoutes.provider.listAgentProfiles(nodeId),
          broadcaster: runtime.sessionBroadcaster,
          catalogFolderProvider: { listFolders: () => providers.folderRoutes.provider.listFolders() },
        },
        sessions: {
          repositoryProvider: persistenceRepositoryProvider,
          archiveThaw,
          cogito: providers.cogitoRoutes,
          catalogProvider: providers.sessionCatalogRoutes.provider,
          resolveAccess: () => { throw new Error("MCP owner required"); },
          broadcastRename: sessionId => broadcastTargetedSessionCatalogDelta(
            {
              listFolders: () => providers.folderRoutes.provider.listFolders(),
              listSessionAssignmentsByIds: async ids => Object.fromEntries(
                (await (await folderControlPlaneServiceProvider()).getSessionAssignmentsByIds([...ids]))
                  .map(row => [row.session_id, { folderId: row.folder_id, displayName: row.display_name }]),
              ),
            }, runtime.sessionBroadcaster, [sessionId],
          ),
        },
        folders: {
          serviceProvider: folderControlPlaneServiceProvider,
          cardServiceProvider,
          identity: folderProjectIdentityService,
          authBearerToken: config.authBearerToken,
          nodeCredentials,
        },
      },
    } : {}),
    folderRoutes: {
      ...providers.folderRoutes,
      async personalStars(request,visible) {
        if (!conversationSql) return;
        const sql = conversationSql as unknown as import("./runtime/live_db_sql.js").LivePostgresSql;
        const user = await providers.authenticatedUserResolvers.resolveUserOrOAuthEmail(request);
        const viewer = await starViewer(sql,starEmail(request,user?.email ?? null),visible);
        return viewer && personalPageFlags(sql,viewer);
      },
      accessProvider: {
        async resolveAccess(request) {
          const id = request.headers["x-soulstream-agent-session-id"];
          if (request.method === "GET" && request.routeOptions.url === "/api/cards/:id" && typeof id === "string" && id.trim()) {
            const auth = verifyServiceBearerAuthorization(request.headers.authorization, {
              configuredToken: config.authBearerToken, environment: config.environment, nodeCredentials,
            });
            if (auth.ok && !auth.developmentBypass) {
              const sessionId = id.trim();
              const session = await (await persistenceRepositoryProvider()).sessionReads.getSession(sessionId);
              if (!sessionCredentialMatchesNode(auth, session?.node_id, request.headers["x-soulstream-node-id"]))
                return { restricted: true, allowedFolderIds: [] };
              const owner = await resolveMcpSessionOwner?.(sessionId);
              if (!owner) return { restricted: true, allowedFolderIds: [] };
              return owner.access ?? sessionAccessProvider.resolveAccess({ request: SERVICE_CALLER, accessEmail: owner.ownerEmail });
            }
          }
          return providers.folderRoutes.accessProvider.resolveAccess(request);
        },
      },
      ...(conversationSql && { questionAccess: async (request, cardId, questionId) => {
        const [question] = await conversationSql<{session_id:string|null}[]>
          `SELECT session_id FROM card_questions WHERE card_id=${cardId} AND id=${questionId}`;
        if (!question?.session_id) return null;
        return turnAccess(request, question.session_id, false, true);
      } }),
      nodeCredentials,
      ...(cardExecutionServiceProvider ? {cardExecutionServiceProvider} : {}),
      ...(cardServiceProvider ? { cardServiceProvider } : {}),
      ...(cardServiceProvider ? {
        uploadCardCommentAttachment: createCardCommentAttachmentUploader(
          providers.attachmentRoutes, { defaultNodeId: defaultExecutionNodeId }),
        sendCardSessionMessage: async (request, sessionId, body) => {
          await sessionRequestAccess.requireSessionAccess({request,sessionId});
          return executeSessionIntervention({
            ...providers.runtime.sessionActionCommandRoutes,
            ...auditSessionCommands,
            ...(uploadInlineAttachment === undefined ? {} : { uploadInlineAttachment }),
          }, request, sessionId, body);
        },
      } : {}),
      authBearerToken: config.authBearerToken,
      ...(folderProjectIdentityService
        ? { projectIdentityService: folderProjectIdentityService }
        : {}),
      ...(folderControlPlaneServiceProvider
        ? { controlPlaneServiceProvider: folderControlPlaneServiceProvider }
        : {}),
    },
    markdownDocumentRoutes: {
      ...providers.markdownDocumentRoutes,
      serviceProvider: () => providers.runtime.flatFolderContentRoutes.host.documents,
    },
    nodeAgentProfileRoutes: {
      ...providers.nodeAgentProfileRoutes,
      ...(turnAccounts ? { sessionAccess: {
        worker(request) {
          const auth = verifyServiceBearerAuthorization(request.headers.authorization, {
            configuredToken: config.authBearerToken, environment: config.environment, nodeCredentials,
          });
          const node = request.headers["x-soulstream-node-id"];
          return isWorkerRequest(request.headers, auth) && typeof node === "string" ? node : undefined;
        },
        async node(id) {
          return (await (await persistenceRepositoryProvider()).sessionReads.getSession(id))?.node_id;
        },
        async viewer(id, nodeId) {
          const { scopes, owner } = await turnAccounts(id, nodeId);
          return {
            useScope: backend => scopes[backend],
            canSetUp: () => false,
            restricted: owner?.access?.restricted ?? true,
          };
        },
      } } : {}),
    },
    agentProfileRoutes: {
      ...providers.agentProfileRoutes,
      resolveActorId: request => providers.agentProfileRoutes.resolveActorId(request, adminAccess.agentActor),
      async setSteeringTurn(request, turn) {
        const auth = verifyServiceBearerAuthorization(request.headers.authorization, {
          configuredToken: config.authBearerToken, environment: config.environment, nodeCredentials,
        });
        if (!auth.ok || !isWorkerRequest(request.headers, auth)) return false;
        const claimedNode = request.headers["x-soulstream-node-id"];
        const nodeId = auth.principal?.node_id ?? (typeof claimedNode === "string" ? claimedNode : undefined);
        return nodeId && resolveAuditSql ? setSteeringExecutionTurn(await resolveAuditSql(), { ...turn, nodeId }) : false;
      },
      async turnAccess(id, nodeId, deliveryIds, completionRevision, identity) {
        const session = await (await persistenceRepositoryProvider()).sessionReads.getSession(id);
        if (!session || (nodeId && session.node_id !== nodeId)) throw new Error("Session unavailable for turn access");
        const turn = await turnAccounts?.(id, nodeId ?? String(session.node_id), deliveryIds, nodeId ? identity ?? "unknown" : "unknown");
        const owner = turn ? turn.owner : await resolveMcpSessionOwner?.(id, deliveryIds);
        const profile = typeof session.agent_id === "string" ? await providers.agentProfileRoutes.repository.get(session.agent_id) : null;
        const summaryRun = session.summary_run === true;
        if (summaryRun && (!profile?.summaryMode || profile.allow_host_and_knowledge === true || !owner || profile.ownerUserId !== owner.agentOwnerUserId)) {
          throw new Error("Summary execution is unavailable");
        }
        const isAdmin = owner && (owner.access ? !owner.access.restricted : await adminAccess.isAdminEmail(owner.ownerEmail));
        return {
          accountScopeByBackend: turn?.scopes,
          ...(summaryRun && deliveryIds?.length ? { deniedDeliveryIds: [...deliveryIds] }
            : turn?.deniedDeliveryIds ? { deniedDeliveryIds: turn.deniedDeliveryIds } : {}),
          nonAdminOwner: !isAdmin,
          ...(summaryRun ? { summaryRun } : {}),
          ...(owner?.scopedSteering ? { scopedSteering: true } : {}),
          ...(completionRevision !== undefined && resolveAuditSql
            ? { scopedCompletion: await hasSteeringCompletionScope(await resolveAuditSql(), id, completionRevision) }
            : {}),
          ...(!isAdmin || summaryRun ? { requiredTier: "restricted" as const } : {}),
          ...(isAdmin && !summaryRun ? { adminOwnerEmail: owner.ownerEmail } : {}),
          profileAllowListed: !summaryRun && profile?.allow_host_and_knowledge === true,
        };
      },
    },
    agentPortraitRoutes: providers.agentPortraitRoutes,
    contextBundleRoutes: providers.contextBundleRoutes,
    nodeClaudeAuthRoutes: {
      ...providers.nodeClaudeAuthRoutes,
      onPoolLogin: claudeCentral?.recordPoolLogin,
      viewer: providers.usageSummaryRoutes.viewer,
      registry: runtime.registry,
      bridge: runtime.sessionBridge,
      usageSummary,
      adminAccess,
    },
    nodeGitSetupRoutes: {
      registry: runtime.registry,
      bridge: runtime.sessionBridge,
      adminAccess,
    },
    nodeSnapshotRoutes: providers.runtime.nodeSnapshotRoutes,
    ...(nodePairing ? { nodePairRoutes: { service: nodePairing } } : {}),
    nodeWsRoute: providers.runtime.nodeWsRoute,
    publicStatusRoutes: {
      ...providers.publicStatusRoutes,
      publishOrigins,
      systemTimezone,
      lifecycle,
      configProvider: providers.configProviders.publicStatusRoutes.configProvider,
      ...(databaseSchemaProvider ? { databaseSchemaProvider } : {}),
    },
    pushRoutes: providers.pushRoutes,
    ...(scheduleRepositoryProvider
      ? {
          scheduleHostRoutes: {
            repositoryProvider: scheduleRepositoryProvider,
            profileUse: providers.profileUse,
            authBearerToken: config.authBearerToken,
            nodeCredentials,
          },
        }
      : {}),
    persistenceHostRoutes: {
      repositoryProvider: persistenceRepositoryProvider,
      authBearerToken: config.authBearerToken,
      nodeCredentials,
      nodeConnectedAtMs: (nodeId) =>
        runtime.registry.getConnectedNode(nodeId)?.connectedAtMs,
      onSessionDeliveryFailed: sessionDeliveryFailedBroadcaster(runtime.sessionBroadcaster),
    },
    sessionActionCommandRoutes: {
      ...auditSessionCommands,
      isWorkerRelay: request => request.routeOptions.url === "/api/sessions/:session_id/intervene" &&
        isWorkerRequest(request.headers, verifyServiceBearerAuthorization(request.headers.authorization, {
          configuredToken: config.authBearerToken, environment: config.environment, nodeCredentials,
        })),
      ...providers.runtime.sessionActionCommandRoutes,
      completionProfile: providers.profileUse,
      resolveWorkerSteeringSender: async (request, targetId, callerInfo) => {
        const nodeId = request.headers["x-soulstream-node-id"];
        if (typeof nodeId !== "string" || !conversationSql) {
          throw new SessionResourceAccessError("SESSION_ACCESS_DENIED", "Worker identity required", 403);
        }
        return authorizeWorkerAgentSteering({
          sql: conversationSql as unknown as Parameters<typeof resolveAgentEffectivePermission>[0],
          sessions: (await persistenceRepositoryProvider()).sessionReads,
          ...(providers.profileUse ? { profileUse: providers.profileUse } : {}),
        }, nodeId, targetId, callerInfo);
      },
      resolveWorkerCompletionCaller: async (request, targetSessionId, claimedChildId, deliveryId) => {
        const repositories = await persistenceRepositoryProvider();
        let childSessionId = claimedChildId;
        if (deliveryId) {
          const delivery = await repositories.deliveries.get(deliveryId);
          if (delivery?.target_session_id !== targetSessionId || delivery.intent !== "completion_notification") return null;
          if (!delivery.source_session_id || (claimedChildId && claimedChildId !== delivery.source_session_id)) return null;
          childSessionId = delivery.source_session_id;
        }
        if (!childSessionId) return null;
        const child = await repositories.sessionReads.getSession(childSessionId);
        return child?.caller_session_id === targetSessionId
          && child.node_id === request.headers["x-soulstream-node-id"] ? childSessionId : null;
      },
      accessProvider: sessionRequestAccess,
      ...(uploadInlineAttachment === undefined ? {} : { uploadInlineAttachment }),
      onHumanSessionInput: async (targetSessionId, text, callerInfo) => {
        if (!cardServiceProvider) return;
        const cards=await cardServiceProvider();
        if (isDirectHumanSessionInput(callerInfo) && text) {
          await recordDirectHumanSessionInput(cards, targetSessionId, text, callerInfo);
        }
        const assigned=await cards.getAssignedCardContext(targetSessionId);
        for (const summary of assigned.cards) {
          if (summary.status!=="blocked" && summary.status!=="awaiting_verification") continue;
          const detail=await cards.getCard(summary.id);
          if (!detail) continue;
          const card=detail.card;
          const resumable=card.status==="awaiting_verification" || (card.status==="blocked" && card.blocked_kind!=="limit");
          if (!resumable || card.archived!==false
            || card.assignee_kind!=="session" || card.assignee_session_id!==targetSessionId) continue;
          await cards.resumeBlockedCardOnHumanInput({cardId:card.id,expectedVersion:card.version});
          return;
        }
      },
      acceptPersistentReportReply: async (sessionId, contextItems, callerInfo, request) => {
        const decision = await (await persistenceRepositoryProvider()).persistentReports!.acceptReply(sessionId,contextItems,callerInfo);
        if (decision.action === "none") return { handled: false };
        // 카드 질문 접수는 로그인한 사용자 요청에서만 한다. ServiceCaller/agent를 사용자로 승격시키지 않는다.
        if (!("log" in request))
          return { handled: false, failure: { status: 403, body: { detail: { error: {
            code: "CARD_QUESTION_REPLY_FORBIDDEN", message: "카드 질문 답은 로그인한 사용자 요청에서만 접수됩니다",
          } } } } };
        if (!cardServiceProvider)
          return { handled: false, failure: { status: 503, body: { detail: { error: { code: "CARD_SERVICE_UNAVAILABLE" } } } } };
        try {
          const failure = await applyCardQuestionReply(decision, {
            sessionId, request,
            requireSessionAccess: input => turnAccess(request, input.sessionId, false, true),
            cardOptions: { cardServiceProvider, provider: providers.folderRoutes.provider },
            resolveAccess: () => providers.folderRoutes.accessProvider.resolveAccess(request),
            resolveActor: () => dashboardFolderActor(request, providers.folderRoutes),
          });
          if (failure) return { handled: false, failure };
        } catch (error) {
          return { handled: false, failure: cardRouteErrorResponse(error) };
        }
        return { handled: true };
      },
      deliveryRepositoryProvider: async () =>
        (await persistenceRepositoryProvider()).deliveries,
      onSessionDeliveryFailed: sessionDeliveryFailedBroadcaster(runtime.sessionBroadcaster),
    },
    sessionBackgroundScheduleRoutes: {
      ...providers.runtime.sessionBackgroundScheduleRoutes,
      accessProvider: sessionRequestAccess,
    },
    ...(scheduleRepositoryProvider === undefined
      ? {}
      : {
          sessionResumeAfterLimitRoutes: {
            accessProvider: sessionAccessProvider!,
            persistenceRepositoryProvider,
            scheduleRepositoryProvider,
          },
        }),
    sessionCatalogRoutes: providers.sessionCatalogRoutes,
    persistentSessionRoutes: {
      service: persistentSessionSettingsService,
      reports: { remove: async (sessionId,key) => (await persistenceRepositoryProvider()).persistentReports!.remove(sessionId,key) },
      requireSessionAccess: sessionAccessProvider.requireSessionAccess,
    },
    sessionCommandRoutes: {
      ...providers.runtime.sessionCommandRoutes,
      completionProfile: providers.profileUse && {
        requireCompletion: providers.profileUse.requireCompletion,
        verifiedSource: async request => {
          const id = request.headers["x-soulstream-agent-session-id"];
          if (typeof id !== "string" || !id) return null;
          const auth = verifyServiceBearerAuthorization(request.headers.authorization, {
            configuredToken: config.authBearerToken, environment: config.environment, nodeCredentials,
          });
          const source = await (await persistenceRepositoryProvider()).sessionReads.getSession(id);
          return sessionCredentialMatchesNode(auth, source?.node_id, request.headers["x-soulstream-node-id"]) ? id : null;
        },
      },
      requireProfileUse: async (request, agentId) => {
        const access = await sessionAccessProvider.resolveAccess({ request });
        await access.requireProfileUse?.(agentId);
      },
      ...auditSessionCommands,
      accessProvider: sessionRequestAccess,
    },
    sessionHistoryRoutes: {
      ...providers.runtime.sessionHistoryRoutes,
      personalMatches, person: teamSearch?.person,
      ...(archiveThaw === undefined ? {} : { archiveThaw: { service: archiveThaw, userKey: async request => (await providers.adminUsersRoutes.provider.currentEmail(request)) ?? "service" } }),
    },
    ...(conversationSql === undefined ? {} : {
      deliveryRoutes: { lookup: new SessionDeliveryLookupRepository(conversationSql), accessProvider: sessionRequestAccess },
    }),
    ...(providers.sessionWorkspaceRoutes ? { sessionWorkspaceRoutes: providers.sessionWorkspaceRoutes } : {}),
    sessionSnapshotRoutes: providers.runtime.sessionSnapshotRoutes,
    sseReplayRoutes: {
      ...providers.runtime.sseReplayRoutes,
      webNotifications,
      resolveViewer: providers.authenticatedUserResolvers.resolveUserOrOAuthEmail,
    },
    systemConfigRoutes: providers.systemConfigRoutes,
    ...(memoryStats === undefined
      ? {}
      : {
          runtimeMemoryRoutes: {
            accessProvider: adminAccess,
            stats: memoryStats,
          },
        }),
    userBackgroundRoutes: providers.userBackgroundRoutes,
    userPreferencesRoutes: providers.userPreferencesRoutes,
    bootstrapRoutes: true,
    usageSummaryRoutes: providers.usageSummaryRoutes,
    sessionStatisticsRoutes: providers.sessionStatisticsRoutes,
    uiEventRoutes: providers.uiEventRoutes,
    ...(mcpCentral === undefined ? {} : { mcpCentralRoutes: {
      service: mcpCentral,
      ...(mcpCentralActions ? { actions: mcpCentralActions } : {}),
      provider: adminAccess,
      ...(mcpCentralSync === undefined ? {} : {
        onConfigWritten: () => {
          mcpCentralSync.notifyConfigChanged();
          void modelPresetSecretSync?.sendAll();
        },
        nodeStatus: (nodeId: string) => mcpCentralSync.nodeStatus(nodeId),
      }),
    } }),
    ...(claudeCentral === undefined
      ? {}
      : { claudeCentralRoutes: { service: claudeCentral, viewer: providers.usageSummaryRoutes.viewer } }),
  };
}

async function closeApplication(
  application: ProductionApplication,
  onShutdownStage?: ShutdownStageReporter,
  handover = false,
): Promise<void> {
  const runShutdownStep = async (
    step: string,
    action: () => Promise<void> | void,
  ): Promise<void> => {
    onShutdownStage?.(step);
    const startedAt = Date.now();
    try {
      await action();
    } finally {
      application.app.log.info(
        {
          event: "orchestrator.shutdown_step",
          step,
          elapsed_ms: Math.max(0, Date.now() - startedAt),
        },
        "orchestrator shutdown step",
      );
    }
  };
  await runShutdownStep("shutdown_notice", () => application.beginShutdown?.());
  let appCloseError: unknown;
  try {
    await runShutdownStep("app_close", () => application.app.close());
  } catch (error) {
    appCloseError = error;
  }
  try {
    await runShutdownStep("resources_close", () => handover && application.closeHandoverResources
      ? application.closeHandoverResources() : application.closeResources());
  } catch (resourceError) {
    if (appCloseError !== undefined) {
      throw new AggregateError(
        [appCloseError, resourceError],
        "Failed to close production orchestrator",
      );
    }
    throw resourceError;
  }
  if (appCloseError !== undefined) throw appCloseError;
}

function createSystemPortraitAssets(): LiveSystemPortraitAssetBoundary {
  const portraitUrl = new URL(
    "../assets/portraits/",
    import.meta.url,
  );
  return {
    async readSystemPortraitAsset(filename) {
      try {
        return await readFile(new URL(filename, portraitUrl));
      } catch (error) {
        if (isMissingFileError(error)) return undefined;
        throw error;
      }
    },
  };
}

function isMissingFileError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error &&
    (error as { code?: unknown }).code === "ENOENT";
}
import { resolveAccountLanguage } from "./user/account_language.js";
