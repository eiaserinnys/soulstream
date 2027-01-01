import { PageRepository } from "../page/page_repository.js";
import type { ResolveViewer, Viewer } from "../usage/account_visibility.js";
import { createBackendSetup } from "../admin/backend_setup.js";
import { isServiceCaller, type ServiceCaller } from "../auth/service_caller.js";
import { createProfileUseAccess, type ProfileUseAccess } from "../session/profile_use_access.js";
import { createAuthAudit } from "../audit/auth_audit.js";
import { createAuditRetention } from "../audit/audit_retention.js";
import type { AuditFailureKind } from "../push/push_notifier.js";
import { createOidcClientRepository } from "../auth/oidc_client_repository.js";
import { invitations } from "../auth/invitations.js";
import { installAccess } from "../auth/install_access.js";
import { createAttachmentPosterService } from "../attachments/attachment_poster_service.js";
import { createOidcProviderRepository } from "../auth/oidc_provider_repository.js";
import { createDirectory } from "../auth/directory.js";
import { createOidcIdentityRepository } from "../auth/oidc_identity_repository.js";
import { createPasswordLoginSettings } from "../settings/password_login_settings.js";
import { createUserEmailRepository } from "../auth/user_email_repository.js";
// Provider option types and bundle assembly stay together as one runtime wiring boundary.
import type { FastifyRequest } from "fastify";
import type { AdminUsersRouteOptions } from "../admin/admin_users_routes.js";
import type { AtomRouteOptions } from "../atom/atom_routes.js";
import { createLiveMultipartAttachmentOptions } from "./live_multipart_attachment_provider.js";
import type { AttachmentRouteOptions } from "../attachments/attachment_routes.js";
import type { AgentAttachmentRouteOptions } from "../attachments/agent_attachment_routes.js";
import type { WorkerAttachmentRouteOptions } from "../attachments/worker_attachment_routes.js";
import { createWorkerAttachmentAccess } from "../attachments/worker_attachment_access.js";
import { createWorkerAttachmentRead } from "../attachments/worker_attachment_read.js";
import { createLiveWorkerAttachmentRepository } from "./live_worker_attachment_repository.js";
import type { LiveDbSqlResolver } from "./live_db_sql.js";
import { createLocalOwnerEnsurer } from "../auth/first_login_access.js";
import { createAgentAttachmentRegistration } from "../attachments/agent_attachment_registration.js";
import { createSessionOutputAttachmentValidation } from "../attachments/session_output_attachment_validation.js";
import { createOwnedAttachmentCommitService } from "../attachments/attachment_commit_service.js";
import type { CreateOwnedAttachmentCommitServiceOptions } from "../attachments/attachment_commit_contract.js";
import type { RepositorySql } from "../cards/control_plane/card_types.js";
import { createCardAssigneeAgentEnricher } from "../cards/card_assignee_agent.js";
import { serializeSessionRow } from "./live_session_serialization.js";
import { createLiveAttachmentReadOptions, type CreateLiveAttachmentReadOptions } from "./live_attachment_read_provider.js";
import type { CogitoRouteOptions } from "../cogito/cogito_routes.js";
import type { OrchestratorRuntimeServices } from "./composition.js";
import type { NodeCredentialResolver } from "../node_credentials/types.js";
import {
  createLiveAuthHttpClient,
  createLiveAuthJwtHelper,
  createLiveAuthTokenResolver,
  createActiveAuthUserAuthorizer,
  signJwt,
} from "./live_auth_route_provider.js";
import {
  createLiveCogitoRouteProviders,
  type LiveCogitoRouteProviderBundle,
} from "./live_cogito_route_provider.js";
import { createLiveCogitoSearchAccessProvider } from "./live_cogito_search_access_provider.js";
import {
  createLiveConfigRouteProviders,
  type LiveConfigRouteProviderBundle,
} from "./live_config_route_providers.js";
import type { ExecuteProxyRouteOptions } from "../execute/execute_proxy_routes.js";
import type { FolderRouteOptions } from "../folders/folder_routes.js";
import type { BoardAssetRouteOptions } from "../board/board_asset_routes.js";
import type { BoardItemRouteOptions } from "../board/board_item_routes.js";
import type { MarkdownDocumentRouteOptions } from "../board/markdown_document_routes.js";
import type { PublicStatusRouteOptions } from "../public/public_status_routes.js";
import type { PushRouteOptions } from "../push/push_routes.js";
import type { UserPreferencesRouteOptions } from "../user/user_preferences_routes.js";
import type { UserBackgroundRouteOptions } from "../user/user_background_routes.js";
import type { UsageSummaryRouteOptions } from "../usage/usage_summary_routes.js";
import type { UsageSummaryService } from "../usage/usage_summary_service.js";
import { SessionStatisticsDailyService, resetSessionStatisticsTimezone } from "../usage/session_statistics_daily_service.js";
import { statisticsLiveDays } from "../usage/session_statistics_daily_calculator.js";
import type { SessionStatisticsRepositoryPort } from "../usage/session_statistics_types.js";
import type { SessionStatisticsRouteOptions } from "../usage/session_statistics_routes.js";
import type { ModelCatalogSource } from "../model/model_catalog_source.js";
import type { UiEventRepository, UiEventRouteOptions }
  from "../ui-events/ui_event_routes.js";
import { createLiveUiEventIdentityResolver } from "./live_ui_event_identity.js";
import {
  ModelPresetAvailabilityService,
  type ModelPresetUsageSummary,
} from "../model/model_preset_availability.js";
import type { NodeAgentProfileRouteOptions } from "../node/node_agent_profile_routes.js";
import type { AgentProfileRouteOptions } from "../node/agent_profile_routes.js";
import { agentPortraitUrlFor } from "../node/agent_portrait_model.js";
import type { AgentPortraitRouteOptions } from "../node/agent_portrait_routes.js";
import type { ContextBundleRouteOptions } from "../node/context_bundle_routes.js";
import type { SessionCatalogRouteOptions } from "../session/session_catalog_routes.js";
import { sessionDeleteTransportFromRouteOptions } from "../session/session_delete.js";
import { createLiveSessionWorkspaceProvider } from "./live_session_workspace_provider.js";
import type { SessionWorkspaceRouteOptions } from "../session/session_workspace_routes.js";
import { createLiveDashboardAccessProvider } from "./live_dashboard_access_provider.js";
import { resolveAgentEffectivePermission } from "../session/agent_effective_permission.js";
import {
  createLiveExecuteProxyRouteProvider,
  movePersistentSessionToRunNode,
  type LiveExecuteProxyRouteProviderOptions,
} from "./live_execute_proxy_route_provider.js";
import {
  createLiveNodeClaudeAuthRouteProviders,
  type LiveNodeClaudeAuthRouteProviderBundle,
} from "./live_node_claude_auth_route_provider.js";
import {
  createLiveNodeAgentProfileRouteProviders,
} from "./live_node_agent_profile_route_provider.js";
import {
  createLiveSystemConfigRouteProviders,
  type LiveSystemConfigRouteProviderBundle,
} from "./live_system_config_route_provider.js";
import type { AuthRouteOptions } from "../auth/auth_routes.js";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import { SessionDeliveryRepository } from "../control_plane/repositories/session_delivery_repository.js";
import { createAgentOwnerAccessChange } from "../admin/agent_owner_access_change.js";
import { createOAuthAccessTokenResolver, type OAuthAccessTokenResolver } from "../oauth/oauth_access.js";
import { systemBearer, verifyServiceBearerAuthorization } from "../auth/service_bearer.js";
import { type LiveProviderDependencies, liveProviderDependencyCategories } from "./live_provider_dependencies.js";
import {
  createSessionResourceAccessProvider,
} from "../session/session_resource_access.js";
import {
  createSessionCreateLifecycle,
} from "../session/session_create_lifecycle.js";
import {
  createSessionStreamEventFilter,
} from "../session/session_stream_event_filter.js";
import { withSessionCatalogMutationBroadcasts } from "./live_session_catalog_mutation_broadcaster.js";
import { withBoardAssetMutationBroadcasts } from "./live_board_asset_mutation_broadcaster.js";
import {
  createLiveAuthenticatedUserResolvers,
  type LiveAuthenticatedUserResolvers,
} from "./live_authenticated_user_resolver.js";
import { createLiveAdminUsersRouteProvider } from "./live_admin_users_route_provider.js";
import { createLiveAtomHttpClient } from "./live_atom_route_provider.js";
import {
  createLiveAttachmentRouteProviders,
  createLiveAttachmentSourceReader,
} from "./live_attachment_route_provider.js";
import { createLiveAttachmentUploadOptions } from "./live_attachment_upload_provider.js";
import { createLiveAttachmentInputAdmission } from "../attachments/live_attachment_input_admission.js";
import type { AttachmentSourceReader } from "../attachments/card_attachment_source_import.js";
import { broadcastCatalogSnapshot } from "./live_folder_mutation_broadcaster.js";
import {
  resolveSessionSnapshotIds,
  resolveSessionSnapshotLimit,
  resolveSessionSnapshotOffset,
} from "../session/session_snapshot_service.js";
import {
  buildLiveRuntimeProviderBundle,
  LiveProviderFactoryError,
  type LiveRuntimeProviderBundle,
} from "./live_runtime_provider_bundle.js";
import { coercedNumberOrUndefined } from "../http/input_helpers.js";
import { queryValue } from "../http/route_validation.js";

export {
  LiveProviderFactoryError,
  type LiveProviderFactoryFailure,
  type LiveRuntimeProviderBundle,
} from "./live_runtime_provider_bundle.js";

export type LiveOrchestratorProviderBundle = {
  readonly profileUse?: ProfileUseAccess;
  readonly authenticatedUserResolvers: LiveAuthenticatedUserResolvers;
  readonly modelPresetAvailability: ModelPresetAvailabilityService;
  /** The same open store the entrypoint passed in, for consumers outside this factory. */
  readonly modelCatalog: ModelCatalogSource;
  readonly adminUsersRoutes: AdminUsersRouteOptions;
  readonly atomRoutes: AtomRouteOptions;
  readonly attachmentRoutes: Pick<
    AttachmentRouteOptions,
    "provider" | "accessProvider" | "transport" | "multipart" | "assetRead" | "assetUpload"
  >;
  readonly attachmentSourceRead: AttachmentSourceReader;
  readonly agentAttachmentRoutes?: AgentAttachmentRouteOptions;
  readonly workerAttachmentRoutes?: WorkerAttachmentRouteOptions;
  readonly authRoutes: Pick<
    AuthRouteOptions,
    | "audit"
    | "oidc"
    | "directory"
    | "passwordSettings"
    | "configProvider"
    | "httpClient"
    | "jwt"
    | "resolveTokenAccess"
    | "authorizeUser"
    | "userPayloadExtra"
    | "ensureLocalOwner"
    | "resolveNoLoginUser"
    | "resolveAuthenticatedUser"
    | "audit"
  >;
  readonly folderRoutes: Pick<
    FolderRouteOptions,
    "accessProvider" | "provider" | "resolveDashboardUserId" | "assigneeAgentEnricher"
  >;
  readonly boardAssetRoutes: Pick<BoardAssetRouteOptions, "accessProvider" | "provider">;
  readonly boardItemRoutes: Pick<BoardItemRouteOptions, "accessProvider" | "provider">;
  readonly markdownDocumentRoutes: Pick<
    MarkdownDocumentRouteOptions,
    "accessProvider" | "provider"
  >;
  readonly publicStatusRoutes: Pick<
    PublicStatusRouteOptions,
    "folderCountsProvider"
  >;
  readonly pushRoutes: PushRouteOptions;
  readonly userPreferencesRoutes: UserPreferencesRouteOptions;
  readonly userBackgroundRoutes: UserBackgroundRouteOptions;
  readonly sessionCatalogRoutes: SessionCatalogRouteOptions;
  readonly sessionWorkspaceRoutes?: SessionWorkspaceRouteOptions;
  readonly runtime: LiveRuntimeProviderBundle;
  readonly cogitoRoutes:
    & LiveCogitoRouteProviderBundle["cogitoRoutes"]
    & Pick<CogitoRouteOptions, "accessProvider">;
  readonly configProviders: LiveConfigRouteProviderBundle;
  readonly executeProxyRoutes: ExecuteProxyRouteOptions;
  readonly nodeAgentProfileRoutes: NodeAgentProfileRouteOptions;
  readonly agentProfileRoutes: Omit<AgentProfileRouteOptions, "resolveActorId"> & {
    resolveActorId: (request: FastifyRequest, agentActor?: (request: FastifyRequest) => Promise<string | null> | string | null) => Promise<string | undefined>;
    findActorId: (email: string) => Promise<string | undefined>;
  };
  readonly agentPortraitRoutes: AgentPortraitRouteOptions;
  readonly contextBundleRoutes: ContextBundleRouteOptions;
  readonly nodeClaudeAuthRoutes: LiveNodeClaudeAuthRouteProviderBundle["nodeClaudeAuthRoutes"];
  readonly systemConfigRoutes: LiveSystemConfigRouteProviderBundle["systemConfigRoutes"];
  readonly usageSummaryRoutes: LiveUsageSummaryRouteOptions;
  readonly sessionStatisticsRoutes: LiveSessionStatisticsProvider;
  readonly uiEventRoutes: UiEventRouteOptions;
};

export type LiveSessionStatisticsProvider = SessionStatisticsRouteOptions & {
  readonly startBackground?: () => void;
  readonly stopBackground?: () => Promise<void>;
  readonly resetTimezone: (deleteBatches: () => Promise<void>, restart: boolean) => Promise<void>;
};

export type CreateLiveOrchestratorProviderBundleOptions = {
  readonly provisionHome?: import("../folders/homes.js").HomeProvisioner;
  readonly mcpConfigChanged?: () => void;
  readonly accountViewer?: (email: string) => Promise<Viewer | null>;
  notifyAuditFailure?: (email: string, failure: AuditFailureKind) => Promise<boolean>;
  readonly dependencies: LiveProviderDependencies;
  readonly runtimeServices: OrchestratorRuntimeServices;
  /** Opened once by the entrypoint and shared by presets, pricing and labels. */
  readonly modelCatalog: ModelCatalogSource;
  readonly usageSummaryRoutes: LiveUsageSummaryRouteOptions;
  readonly sessionStatisticsRepositoryProvider: () => Promise<SessionStatisticsRepositoryPort>;
  readonly systemTimezone?: () => string;
  readonly uiEventRepository: UiEventRepository;
  readonly resolveAttachmentStorage?: CreateOwnedAttachmentCommitServiceOptions["resolveAttachmentBinding"];
  readonly onAttachmentStorageFailure?: CreateOwnedAttachmentCommitServiceOptions["onStorageFailure"];
  readonly resolveReadStorage?: CreateLiveAttachmentReadOptions["resolveReadStorage"];
  readonly dbSqlResolver?: LiveDbSqlResolver;
  readonly readPageAttachmentEvidence?: CreateLiveAttachmentReadOptions["readPageAttachmentEvidence"];
  readonly findSessionNode?: (sessionId: string) => Promise<string | null>;
  /** Node pairing credentials shared by every bearer-auth consumer. */
  readonly nodeCredentials: NodeCredentialResolver | null;
  readonly agentAttachmentRegistration?: {
    readonly authBearerToken: string;
    readonly environment: string;
    readonly sql: RepositorySql;
    readonly resolveAttachmentBinding: CreateOwnedAttachmentCommitServiceOptions["resolveAttachmentBinding"];
  };
};

type LiveUsageSummaryRouteOptions = Omit<UsageSummaryRouteOptions, "service"> & {
  readonly service: UsageSummaryRouteOptions["service"] & ModelPresetUsageSummary &
    Partial<Pick<UsageSummaryService, "refreshNode" | "codexIdentity">>;
};

export function createLiveOrchestratorProviderBundle(
  options: CreateLiveOrchestratorProviderBundleOptions,
): LiveOrchestratorProviderBundle {
  assertLiveProviderDependencies(options.dependencies);
  const { dbCatalogRepository, configProvider } = options.dependencies;
  const { registry, sessionBridge } = options.runtimeServices;
  const { dbSqlResolver } = options;
  const oidcProviders = dbSqlResolver ? createOidcProviderRepository(dbSqlResolver) : undefined;
  const passwordSettings = dbSqlResolver ? createPasswordLoginSettings(dbSqlResolver, async () => {
    const config = await configProvider.getConfig();
    return typeof config.dashboard_admin_password === "string" && config.dashboard_admin_password.length > 0;
  }) : undefined;
  const access = dbSqlResolver && passwordSettings ? installAccess(dbSqlResolver, passwordSettings.configured) : undefined;
  const legacy = async () => (await configProvider.getConfig()).legacy_service_access === "on";
  const invites = dbSqlResolver && passwordSettings ? invitations(dbSqlResolver, passwordSettings, legacy, options.provisionHome) : undefined;
  const commands = options.runtimeServices.routeOptions.sessionActionCommandRoutes;
  const agentOwnerAccessChange = dbSqlResolver && commands ? createAgentOwnerAccessChange({
    ...commands,
    deliveryRepositoryProvider: async () => new SessionDeliveryRepository(
      await dbSqlResolver.resolveSql() as unknown as SqlClient,
    ),
    moveToPersistentRunNode: async sessionId => { await moveToPersistentRunNode?.(sessionId); },
  }) : undefined;
  const directory = dbSqlResolver ? createDirectory(dbSqlResolver, undefined, invites, agentOwnerAccessChange) : undefined;
  const hasOidc = async () => (await directory?.config())?.enabled || (await oidcProviders?.list() ?? []).some(provider => provider.enabled);

  const systemConfigProviders = createLiveSystemConfigRouteProviders({
    registry,
    nodeHttpClient: options.dependencies.nodeHttpClient,
    portraitAssets: options.dependencies.systemPortraitAssets,
  });
  const configProviders = createLiveConfigRouteProviders(
    configProvider,
    hasOidc,
    dbSqlResolver,
  );
  const nodeClaudeAuthProviders = createLiveNodeClaudeAuthRouteProviders({
    configProvider: configProvider,
    nodeHttpClient: options.dependencies.nodeHttpClient,
  });
  const modelPresetAvailability = new ModelPresetAvailabilityService(
    registry,
    options.usageSummaryRoutes.service,
    options.modelCatalog,
  );
  const authJwt = createLiveAuthJwtHelper({
    configProvider: configProvider,
    resolveUserId: async email => {
      const user = await dbCatalogRepository.adminUsersRepository.findUserByEmail(email);
      return user && !user.disabled ? user.id ?? null : null;
    },
    ...(dbSqlResolver ? { resolveUserEmail: async (id: string) => {
      const rows = await (await dbSqlResolver.resolveSql())`SELECT email FROM users WHERE id = ${id} AND disabled = FALSE`;
      return rows[0] ? String(rows[0].email) : null;
    } } : {}),
  });
  const authorizeUser = createActiveAuthUserAuthorizer(dbCatalogRepository.adminUsersRepository);
  let oauthAccessTokenResolver: OAuthAccessTokenResolver | undefined;
  const resolveOAuthToken: OAuthAccessTokenResolver | undefined = dbSqlResolver === undefined
    ? undefined
    : async (token) => {
      const sql = await dbSqlResolver.resolveSql() as unknown as SqlClient;
      oauthAccessTokenResolver ??= createOAuthAccessTokenResolver(sql, authorizeUser);
      return oauthAccessTokenResolver(token);
    };
  const ensureLocalOwner = dbSqlResolver === undefined
    ? undefined
    : createLocalOwnerEnsurer(dbSqlResolver);
  const resolveOwnerAlias = dbSqlResolver ? createUserEmailRepository(dbSqlResolver).resolveOwnerEmail : undefined;
  const isNoLoginAllowed = async () => (await dbCatalogRepository.adminUsersRepository.listUsers()).length <= 1;
  const isServiceBearer = async (request: import("fastify").FastifyRequest) => {
    const config = await configProvider.getConfig();
    if (systemBearer(request, config.system_bearer_token) === "system") return true;
    const token = config.auth_bearer_token;
    return typeof token === "string" && token.length > 0 &&
      verifyServiceBearerAuthorization(request.headers.authorization, {
        configuredToken: token,
        nodeCredentials: options.nodeCredentials,
      }).ok;
  };
  const authenticatedUserResolvers = createLiveAuthenticatedUserResolvers({
    hasOidc,
    single: access?.single,
    ...(resolveOwnerAlias ? { resolveOwnerAlias } : {}),
    jwt: authJwt,
    isActiveUser: async (email, uid) => {
      const user = await dbCatalogRepository.adminUsersRepository.findUserByEmail(email);
      return user !== null && !user.disabled && (uid === undefined || user.id === uid);
    },
    isNoLoginAllowed,
    resolveAccountLanguage: email => resolveAccountLanguage(dbCatalogRepository.userPreferencesRepository, email),
    configProvider: configProvider,
    ...(ensureLocalOwner === undefined ? {} : { ensureLocalOwner }),
    ...(resolveOAuthToken === undefined ? {} : { resolveOAuthToken }),
    isServiceBearer,
  });
  const viewer: ResolveViewer = async request => {
    if (await isServiceBearer(request)) return "admin";
    const email = await authenticatedUserResolvers.resolveEmail(request);
    if (!email) return null;
    if (!options.accountViewer) throw new Error("Backend permissions unavailable");
    return options.accountViewer(email);
  };
  const nodeAgentProfileProviders = createLiveNodeAgentProfileRouteProviders({
    registry,
    bridge: sessionBridge,
    nodeHttpClient: options.dependencies.nodeHttpClient,
    agentProfileRepository: dbCatalogRepository.agentProfileRepository,
    forwardAuth: {
      resolveUser: headers => authenticatedUserResolvers.resolveUserFromHeaders(headers),
      readJwtSecret: async () => (await configProvider.getConfig()).jwt_secret,
      signJwt,
    },
  });
  const notifyAdminOfAuditFailure = async (failure: AuditFailureKind) => {
    if (!dbSqlResolver || !options.notifyAuditFailure) return;
    const sql = await dbSqlResolver.resolveSql();
    const admins = await sql`SELECT email FROM users WHERE is_admin AND NOT disabled`;
    await Promise.all(admins.map(admin => options.notifyAuditFailure!(String(admin.email), failure)));
  };
  const authAudit = dbSqlResolver ? createAuthAudit(dbSqlResolver, () => notifyAdminOfAuditFailure("write")) : undefined;
  const profileUse = dbSqlResolver && authAudit
    ? createProfileUseAccess(dbSqlResolver, authAudit.recordRefusal)
    : undefined;
  const backendSetup = dbSqlResolver && authAudit ? createBackendSetup(dbSqlResolver, authAudit, options.usageSummaryRoutes.service.codexIdentity) : undefined;
  const dashboardAccessProvider = createLiveDashboardAccessProvider({
    backendSetup,
    profileUse,
    hasOidc,
    single: access?.single,
    ...(resolveOwnerAlias ? { resolveOwnerAlias } : {}),
    configProvider: configProvider,
    jwt: authJwt,
    repository: dbCatalogRepository.adminUsersRepository,
    verifyDashboardToken: authenticatedUserResolvers.verifyToken,
    resolveOAuthAccess: authenticatedUserResolvers.resolveOAuthAccess,
    nodeCredentials: options.nodeCredentials,
    ...(dbSqlResolver && { resolveAgentAccess: async (sessionId: string, nodeId?: string) => {
      const sql = await dbSqlResolver.resolveSql();
      const [session] = await sql`SELECT session_id FROM sessions
        WHERE session_id = ${sessionId} AND node_id IS NOT NULL
          AND (${nodeId ?? null}::text IS NULL OR node_id = ${nodeId ?? null})`;
      return session ? (await resolveAgentEffectivePermission(sql, sessionId)).access : null;
    } }),
  });
  const sessionResourceAccessProvider = createSessionResourceAccessProvider({
    accessProvider: dashboardAccessProvider,
    repository: dbCatalogRepository.sessionResourceAccessRepository,
  });
  const cogitoProviders = createLiveCogitoRouteProviders({
    registry,
    bridge: sessionBridge,
    searchProvider: dbCatalogRepository.cogitoSearchProvider,
  });
  const cogitoSearchAccessProvider = createLiveCogitoSearchAccessProvider({
    accessProvider: sessionResourceAccessProvider,
    repository: dbCatalogRepository.sessionResourceAccessRepository,
  });
  const attachmentProviders = createLiveAttachmentRouteProviders({
    registry,
    bridge: sessionBridge,
    dashboardAccessProvider,
    sessionResourceAccessProvider,
  });
  const posterService = dbSqlResolver === undefined ? undefined : createAttachmentPosterService({
    recordDuration: async (id, duration) => {
      const sql = await dbSqlResolver.resolveSql();
      await sql`UPDATE file_assets SET duration_seconds = ${duration} WHERE id = ${id} AND storage_purpose = 'attachment'`;
    },
    warn: (error, id) => console.warn("Attachment poster generation failed", { attachmentId: id, error }),
  });
  const attachmentReadOptions = options.resolveReadStorage && options.readPageAttachmentEvidence
    ? createLiveAttachmentReadOptions({
        repository: dbCatalogRepository.attachmentReadRepository,
        posterService,
        resolveEmail: authenticatedUserResolvers.resolveEmail,
        resolveReadStorage: options.resolveReadStorage,
        readPageAttachmentEvidence: options.readPageAttachmentEvidence,
        dashboardAccessProvider,
        sessionResourceAccessProvider,
        folderProvider: dbCatalogRepository.folderRouteProvider,
      })
    : undefined;
  if (options.resolveAttachmentStorage !== undefined && attachmentReadOptions === undefined) {
    throw new Error(
      "resolveAttachmentStorage requires attachment read storage and page evidence",
    );
  }
  const commitBinding = options.resolveAttachmentStorage ??
    options.agentAttachmentRegistration?.resolveAttachmentBinding;
  const commits = commitBinding === undefined
    ? undefined
    : createOwnedAttachmentCommitService({
        repository: dbCatalogRepository.attachmentCommitRepository,
        resolveAttachmentBinding: commitBinding,
        onCommitted: async ({ attachmentId, mimeType }) => {
          if (!mimeType.toLowerCase().startsWith("video/") || !posterService) return;
          const asset = await dbCatalogRepository.attachmentReadRepository.getAsset(attachmentId);
          const binding = await commitBinding();
          if (asset && binding && asset.storageEndpoint === binding.location.endpoint && asset.storageBucket === binding.location.bucket) {
            await posterService.ensure(asset, binding.storage);
          }
        },
        ...(options.onAttachmentStorageFailure === undefined
          ? {}
          : { onStorageFailure: options.onAttachmentStorageFailure }),
      });
  if (options.agentAttachmentRegistration !== undefined && commits === undefined) {
    throw new Error("agentAttachmentRegistration requires attachment storage binding");
  }
  const attachmentUploadOptions = options.resolveAttachmentStorage === undefined
    ? undefined
    : createLiveAttachmentUploadOptions({
        resolveEmail: authenticatedUserResolvers.resolveEmail,
        readOptions: attachmentReadOptions!,
        repository: dbCatalogRepository.sessionResourceAccessRepository,
        access: sessionResourceAccessProvider,
        commits: commits!,
        commitRepository: dbCatalogRepository.attachmentCommitRepository,
        resolveBinding: options.resolveAttachmentStorage,
      });
  const attachmentMultipartOptions = options.resolveAttachmentStorage === undefined
    ? undefined
    : {
        ...createLiveMultipartAttachmentOptions({
          resolveStorage: options.resolveAttachmentStorage,
          configProvider: configProvider,
          resolveEmail: authenticatedUserResolvers.resolveEmail,
          repository: dbCatalogRepository.sessionResourceAccessRepository,
          access: sessionResourceAccessProvider,
          registry,
          bridge: sessionBridge,
        }),
        uploads: attachmentUploadOptions!,
      };
  const attachmentInputAdmission = attachmentReadOptions === undefined || options.findSessionNode === undefined
    ? undefined
    : createLiveAttachmentInputAdmission({
        repository: dbCatalogRepository.attachmentReadRepository,
        resolveEmail: authenticatedUserResolvers.resolveEmail,
        readService: attachmentReadOptions.service,
        findSessionNode: options.findSessionNode,
      });
  const agentAttachmentRoutes = options.agentAttachmentRegistration === undefined
    ? undefined
    : {
        authBearerToken: options.agentAttachmentRegistration.authBearerToken,
        environment: options.agentAttachmentRegistration.environment,
        nodeCredentials: options.nodeCredentials,
        register: createAgentAttachmentRegistration({
          sql: options.agentAttachmentRegistration.sql,
          commit: commits!,
          readAsset: (id) => dbCatalogRepository.attachmentReadRepository.getAsset(id),
        }),
        validateSessionOutput: createSessionOutputAttachmentValidation({
          sql: options.agentAttachmentRegistration.sql,
        }),
      };
  const workerAttachmentRoutes = (() => {
    const registration = options.agentAttachmentRegistration;
    const sqlResolver = dbSqlResolver;
    const resolveReadStorage = options.resolveReadStorage;
    if (registration === undefined || sqlResolver === undefined || resolveReadStorage === undefined) {
      return undefined;
    }
    const repository = createLiveWorkerAttachmentRepository(sqlResolver);
    return {
      authBearerToken: registration.authBearerToken,
      environment: registration.environment,
      nodeCredentials: options.nodeCredentials,
      service: createWorkerAttachmentRead({
        access: createWorkerAttachmentAccess({
          repository,
          isProducedByCard: repository.isProducedByCard,
          findSession: repository.findSession,
          findDelivery: repository.findDelivery,
        }),
        repository,
        resolveReadStorage,
      }),
    };
  })();
  const sessionStreamEventFilter = createSessionStreamEventFilter({
    accessProvider: sessionResourceAccessProvider,
    repository: dbCatalogRepository.sessionResourceAccessRepository,
  });
  const pageRepository = dbSqlResolver ? new PageRepository(dbSqlResolver) : undefined;
  const sessionCreateLifecycle = createSessionCreateLifecycle({
    resolveCallerInfo: authenticatedUserResolvers.resolveCallerInfo,
    boardItems: dbCatalogRepository.boardItemRouteProvider,
    access: sessionResourceAccessProvider,
    profileUse,
  });
  const sessionStatisticsProvider = createLiveSessionStatisticsProvider({
    repositoryProvider: options.sessionStatisticsRepositoryProvider,
    accessProvider: dashboardAccessProvider,
    folderProvider: dbCatalogRepository.folderRouteProvider,
    now: () => new Date(),
    modelCatalog: options.modelCatalog,
    systemTimezone: options.systemTimezone ?? (() => "UTC"),
  });
  const cardAssigneeAgentEnricher = dbSqlResolver === undefined ? undefined
    : createCardAssigneeAgentEnricher({
        loadSessions: async (sessionIds) => {
          if (sessionIds.length === 0) return [];
          const sql = await dbSqlResolver.resolveSql();
          return await sql`
            SELECT s.session_id, s.node_id, s.agent_id, s.model_preset, s.last_message, s.session_type,
              EXISTS (
                SELECT 1 FROM session_event_archives a
                WHERE a.session_id = s.session_id AND a.state IN ('committed', 'thawed')
              ) AS history_archived
            FROM sessions s
            WHERE s.session_id = ANY(${[...sessionIds]}::text[])
          `;
        },
        serializeSessions: (rows) => {
          const agentProfiles = dbCatalogRepository.agentProfileRepository.snapshot();
          const portraits = dbCatalogRepository.agentPortraitRepository;
          return rows.map((row) => serializeSessionRow(row, {
            registry,
            agentProfiles,
            agentPortraitUrl: (agentId) => agentPortraitUrlFor(portraits, agentId),
          }));
        },
      });

  const requireResumeProfile = profileUse
    ? async (request: FastifyRequest | ServiceCaller | undefined, sessionId: string, callerSessionId?: string | null, verifiedOwner?: string | null) => {
        if (verifiedOwner !== undefined && isServiceCaller(request)) {
          await profileUse.requireResume(sessionId, agentId =>
            profileUse.require({ user: verifiedOwner ?? "" }, agentId, "mcp"));
        } else if (callerSessionId && isServiceCaller(request)) {
          await profileUse.requireResume(sessionId, agentId =>
            profileUse.require({ sessionId: callerSessionId }, agentId, "mcp"));
        } else if (request && !isServiceCaller(request)) {
          await profileUse.requireResume(sessionId, async agentId =>
            await (await dashboardAccessProvider.resolveAccess(request)).requireProfileUse?.(agentId));
        } else {
          await profileUse.requireResume(sessionId);
        }
      }
    : undefined;
  const executeProxyOptions: LiveExecuteProxyRouteProviderOptions = {
    registry,
    router: options.runtimeServices.sessionRouter,
    bridge: sessionBridge,
    sessionEventHub: options.runtimeServices.sessionEventHub,
    modelPresetAvailability,
    modelCatalog: options.modelCatalog,
    requireResumeProfile,
    requireProfileUse: async (request, agentId) => {
      if (request) await (await dashboardAccessProvider.resolveAccess(request)).requireProfileUse?.(agentId);
    },
    ...(dbSqlResolver === undefined ? {} : {
      persistentResume: {
        getSession: async (sessionId: string) => {
          const sql = await dbSqlResolver.resolveSql();
          const rows = await sql<Record<string, unknown>[]>`SELECT * FROM session_get(${sessionId})`;
          return rows[0] ?? null;
        },
        updateSession: async (input) => {
          const sql = await dbSqlResolver.resolveSql();
          await sql`
            UPDATE sessions SET node_id = ${input.nodeId},
              model_preset = ${input.modelPreset}, model = ${input.model},
              reasoning_effort = ${input.reasoningEffort},
              claude_session_id = ${input.claudeSessionId},
              metadata = ${sql.json(input.metadata)}
            WHERE session_id = ${input.sessionId}
          `;
        },
        listAgentProfiles: async (nodeId: string) =>
          await nodeAgentProfileProviders.nodeAgentProfileRoutes.provider.listAgentProfiles(nodeId) as
            Record<string, unknown> | undefined,
      },
    }),
    ...(attachmentInputAdmission === undefined ? {} : {
      admitAttachmentInput: (request, input) => attachmentInputAdmission.forRequest(
        request ?? { headers: {} } as FastifyRequest,
        input,
      ),
    }),
  };
  // Web and app chat resume a resting PAS through intervene, so the saved run node applies there too.
  const moveToPersistentRunNode = executeProxyOptions.persistentResume === undefined
    ? undefined
    : (sessionId: string) => movePersistentSessionToRunNode(executeProxyOptions, sessionId);

  const findActorId = async (email: string) => (await dbCatalogRepository.adminUsersRepository.findUserByEmail(email))?.id;
  return {
    profileUse,
    agentProfileRoutes: {
      findActorId,
      resolveActorId: async (request, agentActor) => {
        const email = (await agentActor?.(request)) ?? await authenticatedUserResolvers.resolveEmail(request);
        return email ? findActorId(email) : undefined;
      },
      repository: dbCatalogRepository.agentProfileRepository,
      bundleRepository: dbCatalogRepository.contextBundleRepository,
      portraits: dbCatalogRepository.agentPortraitRepository,
    },
    agentPortraitRoutes: {
      repository: dbCatalogRepository.agentPortraitRepository,
    },
    contextBundleRoutes: {
      repository: dbCatalogRepository.contextBundleRepository,
      profileRepository: dbCatalogRepository.agentProfileRepository,
    },
    authenticatedUserResolvers,
    modelPresetAvailability,
    modelCatalog: options.modelCatalog,
    adminUsersRoutes: {
      invitations: invites,
      provider: {
        backendSetup,
        ...(agentOwnerAccessChange ? { agentOwnerAccessChange } : {}),
        ...(dbSqlResolver ? { auditRetention: createAuditRetention(dbSqlResolver, () => notifyAdminOfAuditFailure("prepare")) } : {}),
        ...(dbSqlResolver ? { atomConnection: {
          sql: () => dbSqlResolver.resolveSql(),
          config: async () => {
            const config = await configProvider.getConfig();
            return { atom_enabled: config.atom_enabled === true, atom_server_url: typeof config.atom_server_url === "string" ? config.atom_server_url : "" };
          },
          mcpConfigChanged: options.mcpConfigChanged,
        } } : {}),
        atomConfig: configProvider.getConfig,
        ...createLiveAdminUsersRouteProvider({
          async checkEnable(email) {
            await access?.checkEnable(email, await legacy());
          },
          repository: dbCatalogRepository.adminUsersRepository,
          currentEmail: authenticatedUserResolvers.resolveEmail,
          isAdminEmail: dashboardAccessProvider.isAdminEmail,
          listFolders: dbCatalogRepository.folderRouteProvider.listFolders,
          broadcastAccessChange: async () => {
            await backendSetup?.notify();
            await Promise.all([broadcastCatalogSnapshot(
              dbCatalogRepository.folderRouteProvider,
              options.runtimeServices.sessionBroadcaster,
            ), options.dependencies.syncActiveBoards?.()]);
          },
        }),
      },
    },
    atomRoutes: {
      configProvider: configProviders.atomRoutes.configProvider,
      httpClient: createLiveAtomHttpClient(),
    },
    attachmentRoutes: {
      ...attachmentProviders,
      ...(attachmentReadOptions === undefined ? {} : { assetRead: attachmentReadOptions }),
      ...(attachmentUploadOptions === undefined ? {} : { assetUpload: attachmentUploadOptions }),
      ...(attachmentMultipartOptions === undefined ? {} : { multipart: attachmentMultipartOptions }),
    },
    attachmentSourceRead: createLiveAttachmentSourceReader({
      registry,
      bridge: sessionBridge,
    }),
    ...(agentAttachmentRoutes === undefined ? {} : { agentAttachmentRoutes }),
    ...(workerAttachmentRoutes === undefined ? {} : { workerAttachmentRoutes }),
    authRoutes: {
      audit: authAudit,
      ...(passwordSettings ? { passwordSettings: {
        ...passwordSettings,
        legacy,
        admin: { currentEmail: authenticatedUserResolvers.resolveEmail, isAdminEmail: dashboardAccessProvider.isAdminEmail },
        serviceAuthorized: async (request: import("fastify").FastifyRequest) => {
          const config = await configProvider.getConfig();
          const token = config.auth_bearer_token;
          if (typeof token !== "string" || token.length === 0) return false;
          const verification = verifyServiceBearerAuthorization(request.headers.authorization, { configuredToken: token, nodeCredentials: options.nodeCredentials });
          return verification.ok && !verification.principal;
        },
      } } : {}),
      ...(dbSqlResolver && oidcProviders ? { directory, oidc: { setSlackId: async (uid, slackId) => { await (await dbSqlResolver.resolveSql())`UPDATE users SET slack_id = ${slackId} WHERE id = ${uid}`; }, invitations: invites, syncGroups: directory?.sync, clients: createOidcClientRepository(dbSqlResolver), providers: oidcProviders, identities: createOidcIdentityRepository(dbSqlResolver), emails: createUserEmailRepository(dbSqlResolver), resolveUser: authenticatedUserResolvers.resolveUser, resolveUserId: async (email: string) => (await dbCatalogRepository.adminUsersRepository.findUserByEmail(email))?.id ?? null, jwt: authJwt, admin: { currentEmail: authenticatedUserResolvers.resolveEmail, isAdminEmail: dashboardAccessProvider.isAdminEmail }, canChangeProvider: passwordSettings?.canChangeProvider, publicOrigin: async () => String(await configProvider.requireConfig("soulstream_public_url")) } } : {}),
      ...(dbSqlResolver ? { resolvePasswordOwnerEmail: async () => {
        const rows = await (await dbSqlResolver.resolveSql())`SELECT users.email FROM user_identities JOIN users ON users.id = user_identities.user_id WHERE provider = 'password' AND issuer = 'local' AND subject = 'installation-owner' AND users.disabled = FALSE`;
        return rows[0] ? String(rows[0].email) : null;
      } } : {}),
      configProvider: configProviders.authRoutes.configProvider,
      httpClient: createLiveAuthHttpClient(),
      jwt: authJwt,
      resolveTokenAccess: createLiveAuthTokenResolver({
        hasOidc,
        configProvider: configProvider,
        jwt: authJwt,
        resolveDashboardUser: authenticatedUserResolvers.resolveUser,
        isNoLoginAllowed,
        nodeCredentials: options.nodeCredentials,
      }),
      authorizeUser,
      userPayloadExtra: dashboardAccessProvider.userPayloadExtra,
      ...(ensureLocalOwner === undefined ? {} : { ensureLocalOwner }),
      resolveNoLoginUser: authenticatedUserResolvers.resolveUser,
      resolveAuthenticatedUser: authenticatedUserResolvers.resolveUser,
    },
    folderRoutes: {
      provider: dbCatalogRepository.folderRouteProvider,
      accessProvider: dashboardAccessProvider,
      resolveDashboardUserId: authenticatedUserResolvers.resolveEmail,
      ...(cardAssigneeAgentEnricher === undefined ? {} : { assigneeAgentEnricher: cardAssigneeAgentEnricher }),
    },
    boardAssetRoutes: {
      provider: withBoardAssetMutationBroadcasts(
        dbCatalogRepository.boardAssetRouteProvider,
        dbCatalogRepository.folderRouteProvider,
        options.runtimeServices.sessionBroadcaster,
      ),
      accessProvider: dashboardAccessProvider,
    },
    boardItemRoutes: {
      provider: dbCatalogRepository.boardItemRouteProvider,
      accessProvider: dashboardAccessProvider,
    },
    markdownDocumentRoutes: {
      provider: dbCatalogRepository.markdownDocumentRouteProvider,
      accessProvider: dashboardAccessProvider,
    },
    publicStatusRoutes: {
      folderCountsProvider: {
        ...dbCatalogRepository.folderCountsProvider,
        resolveAccess: dashboardAccessProvider.resolveAccess,
      },
    },
    pushRoutes: {
      repository: options.dependencies.pushRepository,
      resolveJwtUser: authenticatedUserResolvers.resolveUser,
    },
    userPreferencesRoutes: {
      repository: dbCatalogRepository.userPreferencesRepository,
      resolveAuthenticatedEmail: authenticatedUserResolvers.resolveEmail,
    },
    userBackgroundRoutes: {
      repository: dbCatalogRepository.userPreferencesRepository,
      resolveAuthenticatedEmail: authenticatedUserResolvers.resolveEmail,
    },
    sessionCatalogRoutes: {
      provider: withSessionCatalogMutationBroadcasts(
        dbCatalogRepository.sessionCatalogProvider,
        dbCatalogRepository.folderRouteProvider,
        options.runtimeServices.sessionBroadcaster,
        sessionDeleteTransportFromRouteOptions({
          router: options.runtimeServices.sessionRouter,
          bridge: sessionBridge,
        }),
      ),
      accessProvider: sessionResourceAccessProvider,
    },
    ...(dbSqlResolver ? { sessionWorkspaceRoutes: { accessProvider: sessionResourceAccessProvider, provider: createLiveSessionWorkspaceProvider({ sqlResolver: dbSqlResolver, registry, bridge: sessionBridge, modelCatalog: options.modelCatalog }) } } : {}),
    runtime: buildLiveRuntimeProviderBundle(
      options.runtimeServices,
      sessionResourceAccessProvider,
      sessionStreamEventFilter,
      authenticatedUserResolvers.resolveCallerInfo,
      sessionCreateLifecycle,
      dbCatalogRepository.sessionReviewRepository,
      modelPresetAvailability,
      {
        snapshotService: {
          async listSessions(query, request) {
            const folderId = query.folder_id ?? query.folderId;
            if (folderId !== undefined) {
              await sessionResourceAccessProvider.requireFolderAccess({
                request,
                folderId,
              });
            }
            const access = await sessionResourceAccessProvider.resolveAccess({ request });
            return dbCatalogRepository.listSessionSnapshots({
              access,
              sessionIds: resolveSessionSnapshotIds(query.session_ids),
              feedOnly: query.feed_only === true,
              feedDisplay: query.feed_display === true,
              folderId,
              sessionType: query.session_type, search: query.search, nodeId: query.node_id, statuses: query.status,
              backends: query.backend, updatedAfter: query.updated_after,
              offset: resolveSessionSnapshotOffset(query),
              limit: resolveSessionSnapshotLimit(query.limit),
            });
          },
        },
      },
      async (request) => {
        const access = await sessionResourceAccessProvider.resolveAccess({ request });
        const feedDisplay = queryBool(request.query, "feed_display");
        const requestedLimit = queryNumber(request.query, "limit");
        return dbCatalogRepository.loadSessionSnapshot({
          access,
          feedOnly: queryBool(request.query, "feed_only"),
          feedDisplay,
          ...(feedDisplay || requestedLimit !== undefined
            ? { limit: resolveSessionSnapshotLimit(requestedLimit ?? 30) }
            : {}),
          ...(feedDisplay ? { offset: 0 } : {}),
        });
      },
      attachmentInputAdmission?.forRequest,
      moveToPersistentRunNode,
      requireResumeProfile,
      async (request, pageId) => {
        if (!pageRepository) return false;
        const access = await dashboardAccessProvider.resolveAccess(request);
        return (await pageRepository.pageAccess()).can(pageId, "edit", access);
      },
    ),
    cogitoRoutes: {
      ...cogitoProviders.cogitoRoutes,
      accessProvider: cogitoSearchAccessProvider,
    },
    configProviders,
    executeProxyRoutes: {
      provider: createLiveExecuteProxyRouteProvider(executeProxyOptions),
    },
    nodeAgentProfileRoutes: {
      viewer,
      ...nodeAgentProfileProviders.nodeAgentProfileRoutes,
      resolveProfileUse: async request => (await dashboardAccessProvider.resolveAccess(request)).resolveProfileUse?.(),
      portraits: dbCatalogRepository.agentPortraitRepository,
      modelPresetProvider: modelPresetAvailability,
      usageSample: options.usageSummaryRoutes.service,
    },
    nodeClaudeAuthRoutes: nodeClaudeAuthProviders.nodeClaudeAuthRoutes,
    systemConfigRoutes: systemConfigProviders.systemConfigRoutes,
    usageSummaryRoutes: { ...options.usageSummaryRoutes, viewer, accessChanges: backendSetup },
    sessionStatisticsRoutes: sessionStatisticsProvider,
    uiEventRoutes: {
      repository: options.uiEventRepository,
      resolveIdentity: createLiveUiEventIdentityResolver({
        resolveCallerInfo: authenticatedUserResolvers.resolveCallerInfo,
      }),
    },
  };
}

function createLiveSessionStatisticsProvider(options: {
  repositoryProvider: () => Promise<SessionStatisticsRepositoryPort>;
  accessProvider: SessionStatisticsRouteOptions["accessProvider"];
  folderProvider: SessionStatisticsRouteOptions["folderProvider"];
  now: () => Date;
  modelCatalog: ModelCatalogSource;
  systemTimezone: () => string;
}): LiveSessionStatisticsProvider {
  const service = new SessionStatisticsDailyService(
    options.repositoryProvider, options.modelCatalog, options.now);
  const inputProvider = async () => {
    const asOf = options.now().toISOString();
    return {
      query: { period: "week" as const, anchor: statisticsLiveDays(asOf, options.systemTimezone()).at(-1)! },
      timezone: options.systemTimezone(),
      asOf,
      access: { restricted: false, allowedFolderIds: [] },
      visibleFolders: await options.folderProvider.listFolders(),
      day: null,
    };
  };
  return {
    service,
    accessProvider: options.accessProvider,
    folderProvider: options.folderProvider,
    now: options.now,
    modelCatalog: options.modelCatalog,
    systemTimezone: options.systemTimezone,
    resetTimezone: (deleteBatches, restart) => resetSessionStatisticsTimezone(service, deleteBatches, restart ? inputProvider : undefined),
    stopBackground: () => service.stopBackground(),
    startBackground: () => {
      service.resume();
      void service.startBackground(inputProvider);
    },
  };
}

function assertLiveProviderDependencies(
  dependencies: unknown,
): asserts dependencies is LiveProviderDependencies {
  const missing = liveProviderDependencyCategories.filter(
    (category) =>
      dependencies == null ||
      (dependencies as Partial<Record<typeof category, unknown>>)[category] ==
        null,
  );
  if (missing.length > 0) {
    throw new LiveProviderFactoryError(
      missing.map((category) => ({
        owner: "live.dependencies",
        path: category,
        status: "factory_missing",
        source: "CreateLiveOrchestratorProviderBundleOptions.dependencies",
        notes: "Live provider factory dependencies must be passed explicitly.",
      })),
    );
  }
}

function queryBool(query: unknown, key: string): boolean {
  const raw = queryValue(query, key);
  return typeof raw === "string" && ["1", "true", "yes", "on"].includes(raw.toLowerCase());
}

function queryNumber(query: unknown, key: string): number | undefined {
  const raw = queryValue(query, key);
  if (typeof raw !== "string" || raw.length === 0) return undefined;
  return coercedNumberOrUndefined(raw);
}
import { resolveAccountLanguage } from "../user/account_language.js";
