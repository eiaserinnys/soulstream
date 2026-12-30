import { multiUserState } from "../settings/multi_user.js";
import { requireMainPasAdmin, fixedName } from "../session/main_pas.js";
import { effectiveSessionPerson } from "../session/effective_session_person.js";
import type { InMemoryNodeRegistry } from "../node/registry.js";
import { hasOwn } from "../http/route_validation.js";
import {
  projectSessionBindingWarnings,
  type SessionBindingWarning,
} from "@soulstream/page-model";
import { isRecord } from "@soulstream/wire-schema/json-record";
import {
  isBoardFolderAllowed, folderPolicy,
  normalizeBoardAccess,
  visibleBoardFolderIds,
  type BoardAccess,
  type BoardAccessFolderRecord,
} from "../board/board_access.js";
import type {
  SessionCatalogProvider,
  MoveSessionsResult,
} from "../session/session_catalog_routes.js";
import type { PushSessionReviewState } from "../push/push_notifier.js";
import {
  firstAllowedSessionFolderId,
  SessionResourceAccessError,
  type SessionResourceAccessRepository,
} from "../session/session_resource_access.js";
import {
  buildSessionSnapshotListResponse,
  type SessionSnapshotListResponse,
} from "../session/session_snapshot_service.js";
import type { SessionStreamSnapshot } from "../sse/sse_replay_routes.js";
import {
  createLiveDbSqlResolver,
  type LiveDbSqlResolver,
  type LiveSearchDbConnectionFactory,
  type LivePostgresSql,
} from "./live_db_sql.js";
import type { LiveConfigProviderBoundary } from "./live_provider_dependencies.js";
import {
  createLiveFolderProvider,
  type LiveFolderProvider,
} from "./live_folder_route_provider.js";
import { createLiveBoardItemRouteProvider } from "./live_board_item_route_provider.js";
import type { BoardItemRouteProvider } from "../board/board_item_routes.js";
import {
  createLiveBoardAssetRouteProvider,
} from "./live_board_asset_route_provider.js";
import type { BoardAssetRouteProvider } from "../board/board_asset_routes.js";
import { createLiveAttachmentReadRepository } from "./live_attachment_read_repository.js";
import type { AttachmentReadRepository } from "../attachments/attachment_read_service.js";
import type { AttachmentCommitRepository } from "../attachments/attachment_commit_contract.js";
import { createLiveAttachmentCommitRepository } from "./live_attachment_commit_repository.js";
import type { LiveBoardAssetStorage } from "./live_board_asset_storage.js";
import { createLiveMarkdownDocumentRouteProvider } from "./live_markdown_document_route_provider.js";
import type { MarkdownDocumentRouteProvider } from "../board/markdown_document_routes.js";
import { createLiveSessionHistoryProvider } from "./live_session_history_provider.js";
import { createLiveCogitoSearchProvider } from "./live_cogito_search_provider.js";
import type { LiveCogitoSearchTiming } from "./live_cogito_search_response.js";
import {
  buildSessionBackendCatalog,
  serializeSessionRow,
  type SessionBackendCatalogEntry,
} from "./live_session_serialization.js";
import { createLiveUserPreferencesRepository } from "./live_user_preferences_repository.js";
import type { UserBackgroundRepository } from "../user/user_background_routes.js";
import {
  createIdentityAwareAdminUsersRepository,
  type LiveAdminUsersRepository,
} from "./live_admin_users_route_provider.js";
import { createLiveSessionReviewRepository } from "./live_session_review_repository.js";
import type { SessionReviewAcknowledgeRepository } from "../session/session_review_acknowledge_fallback.js";
import type { SessionDeletionPort } from "../session/session_deletion_service.js";
import { createLiveAgentProfileRepository } from "./live_agent_profile_repository.js";
import { createLiveAgentPortraitRepository } from "./live_agent_portrait_repository.js";
import { agentPortraitUrlFor, type AgentPortraitRepository, type AgentPortraitUrlResolver } from "../node/agent_portrait_model.js";
import type { AgentProfileRepository } from "../node/agent_profile_routes.js";
import { createLiveContextBundleRepository } from "./live_context_bundle_repository.js";
import type { ContextBundleRepository } from "../node/context_bundle_routes.js";
import {
  projectSessionFeedSummary,
  sessionFeedActivityMs,
  withSessionFeedState,
} from "../session/session_feed_projection.js";
import {
  loadSessionFeedStates,
  sessionFeedStateOrEmpty,
} from "../session/session_feed_state_repository.js";
import {
  loadSessionLinkedCards,
  type SessionLinkedCard,
} from "./live_session_linked_cards.js";
import { coercedNumberOrUndefined, nonEmptyStringOrNull } from "../http/input_helpers.js";

const SESSION_CARD_EVENT_LIMIT = 500;

export type LiveDbCatalogRepository = {
  readonly agentProfileRepository: AgentProfileRepository;
  readonly agentPortraitRepository: AgentPortraitRepository;
  readonly contextBundleRepository: ContextBundleRepository;
  readonly adminUsersRepository: LiveAdminUsersRepository;
  readonly folderRouteProvider: LiveFolderProvider;
  readonly folderCountsProvider: LiveFolderProvider;
  readonly boardAssetRouteProvider: BoardAssetRouteProvider;
  readonly attachmentReadRepository: AttachmentReadRepository;
  readonly attachmentCommitRepository: AttachmentCommitRepository;
  readonly boardItemRouteProvider: BoardItemRouteProvider;
  readonly markdownDocumentRouteProvider: MarkdownDocumentRouteProvider;
  readonly sessionCatalogProvider: SessionCatalogProvider;
  readonly sessionHistoryProvider: ReturnType<typeof createLiveSessionHistoryProvider>;
  readonly cogitoSearchProvider: ReturnType<typeof createLiveCogitoSearchProvider>;
  readonly sessionResourceAccessRepository: SessionResourceAccessRepository;
  readonly sessionReviewRepository: SessionReviewAcknowledgeRepository;
  readonly userPreferencesRepository: UserBackgroundRepository;
  readonly findSessionOwnerNodeId: (
    sessionId: string,
  ) => Promise<string | null>;
  readonly findRescuableSessionOwnerNodeId: (
    sessionId: string,
  ) => Promise<string | null>;
  readonly loadSessionSnapshot: (
    input?: LoadSessionSnapshotInput,
  ) => Promise<SessionStreamSnapshot>;
  readonly listSessionSnapshots: (
    input: ListSessionSnapshotsInput,
  ) => Promise<SessionSnapshotListResponse>;
  readonly loadSessionReviewState: (
    sessionId: string,
  ) => Promise<PushSessionReviewState | undefined>;
  readonly close: () => Promise<void>;
};

export type LoadSessionSnapshotInput = {
  readonly access?: BoardAccess;
  readonly feedOnly?: boolean;
  readonly feedDisplay?: boolean;
  readonly limit?: number;
  readonly offset?: number;
};

export type ListSessionSnapshotsInput = LoadSessionSnapshotInput & {
  readonly sessionIds?: readonly string[];
  readonly folderId?: string;
  readonly sessionType?: string;
  readonly search?: string;
  readonly nodeId?: string;
  readonly statuses?: readonly string[];
  readonly backends?: readonly string[];
  readonly updatedAfter?: string;
  readonly offset: number;
  readonly limit: number;
};

export type CreateLiveDbCatalogRepositoryOptions = {
  readonly syncMainPasName?: (id: string) => Promise<void>;
  readonly provisionHome?: import("../folders/homes.js").HomeProvisioner;
  readonly systemTimezone?: () => string;
  readonly sql?: LivePostgresSql;
  readonly sqlResolver?: LiveDbSqlResolver;
  readonly searchDbConnectionFactory?: LiveSearchDbConnectionFactory;
  readonly typesafeApiKey?: string | null;
  readonly onSearchCancelError?: (error: unknown) => void;
  readonly onSearchTiming?: (timing: LiveCogitoSearchTiming) => void;
  readonly configProvider?: LiveConfigProviderBoundary;
  readonly registry?: InMemoryNodeRegistry;
  readonly warn?: (message: string) => void;
  readonly sessionSnapshotLimit?: number;
  readonly boardAssetStorage?: LiveBoardAssetStorage | null;
  readonly sessionDeletion?: SessionDeletionPort;
  readonly sessionMoves?: {
    moveSessionsToFolder(
      sessionIds: readonly string[],
      folderId: string | null,
      policy?: import("../board/folder_policy.js").FolderPolicy,
      actor?: import("../audit/board_audit_actor.js").BoardAuditActor,
      confirmAccessLoss?: boolean,
    ): Promise<{ count: number; sessionIds: string[]; didCommit?: boolean }>;
  };
};

const DEFAULT_SESSION_SNAPSHOT_LIMIT = 200;
type LoadedSessionPage = {
  sessions: Record<string, unknown>[];
  total: number;
  hasMore?: boolean;
  nextCursor?: string | null;
  folders?: unknown[];
};

export function createLiveDbCatalogRepository(
  options: CreateLiveDbCatalogRepositoryOptions = {},
): LiveDbCatalogRepository {
  if (options.sqlResolver === undefined && options.sql === undefined) {
    throw new Error("sqlResolver or sql is required");
  }
  const sqlResolver = options.sqlResolver ??
    createLiveDbSqlResolver({
      sql: options.sql,
    });
  const sessionHistoryProvider = createLiveSessionHistoryProvider({ sqlResolver });
  const searchDbConnectionFactory: LiveSearchDbConnectionFactory =
    options.searchDbConnectionFactory ?? {
      open: async () => {
        throw new Error("searchDbConnectionFactory is required");
      },
    };
  const adminUsersRepository = createIdentityAwareAdminUsersRepository({ sqlResolver, syncMainPasName: options.syncMainPasName, provisionHome: options.provisionHome, atomConfig: options.configProvider?.getConfig });
  const agentPortraitRepository = createLiveAgentPortraitRepository(sqlResolver, options.warn);
  const agentPortraitUrl: AgentPortraitUrlResolver = (agentId) =>
    agentPortraitUrlFor(agentPortraitRepository, agentId);
  const agentProfileRepository = createLiveAgentProfileRepository(sqlResolver, agentPortraitRepository);
  const contextBundleRepository = createLiveContextBundleRepository(sqlResolver);
  const cogitoSearchProvider = createLiveCogitoSearchProvider({
    systemTimezone: options.systemTimezone,
    searchDbConnectionFactory,
    typesafeApiKey: options.typesafeApiKey,
    sessionBackendCatalog: () => buildSessionBackendCatalog(
      options.registry,
      agentProfileRepository.snapshot(),
    ),
    onCancelError: options.onSearchCancelError,
    onSearchTiming: options.onSearchTiming,
  });
  const folderProvider = createLiveFolderProvider(sqlResolver);
  const boardItemProvider = createLiveBoardItemRouteProvider(
    sqlResolver,
    folderProvider,
  );
  const boardAssetProvider = createLiveBoardAssetRouteProvider({
    sqlResolver,
    folderProvider,
    boardItemProvider,
    storage: options.boardAssetStorage,
  });

  const sessionResourceAccessRepository =
    createSessionResourceAccessRepository(sqlResolver);
  const sessionReviewRepository = createLiveSessionReviewRepository({
    sqlResolver,
    registry: options.registry,
    agentProfiles: agentProfileRepository.snapshot,
    agentPortraitUrl,
  });
  const sessionSnapshotLimit =
    options.sessionSnapshotLimit ?? DEFAULT_SESSION_SNAPSHOT_LIMIT;
  async function serializeSessionRows(
    sql: LivePostgresSql,
    rows: readonly Record<string, unknown>[],
    compact: boolean,
    linkedCards?: Map<string, SessionLinkedCard>,
  ): Promise<Record<string, unknown>[]> {
    await agentPortraitRepository.ready();
    const bindingWarnings = await loadSessionBindingWarnings(sql, rows);
    const historyArchived = await loadHistoryArchivedSessionIds(sql, rows);
    const feedStates = compact
      ? await loadSessionFeedStates(sql, rows)
      : new Map();
    const folders = compact
      ? await sessionResourceAccessRepository.listFoldersForAccess()
      : [];
    const agentProfiles = agentProfileRepository.snapshot();
    return rows.map((row) => {
      const sessionId = String(row.session_id ?? "");
      const linkedCard = linkedCards?.get(sessionId);
      const serialized = serializeSessionRow({
        ...row,
        ...(linkedCards === undefined
          ? {}
          : {
              card_number: linkedCard?.cardNumber ?? null,
              card_title: linkedCard?.cardTitle ?? null,
            }),
        history_archived: historyArchived.has(sessionId),
        binding_warnings: bindingWarnings.get(sessionId) ?? [],
      }, {
        registry: options.registry,
        agentProfiles,
        agentPortraitUrl,
      });
      const state = sessionFeedStateOrEmpty(feedStates, sessionId);
      const filteredState = folderExcludesNotifications(
        folders,
        nonEmptyStringOrNull(row.folder_id ?? row.folderId),
      )
        ? {
            ...state,
            recentNotices: [],
            noticesTruncated: state.noticesTruncated || state.recentNotices.length > 0,
          }
        : state;
      return compact
        ? {
            ...projectSessionFeedSummary(withSessionFeedState(serialized, filteredState)),
            historyArchived: serialized.historyArchived === true,
          }
        : serialized;
    });
  }
  async function loadSessionPage(
    input: LoadSessionSnapshotInput & {
      readonly sessionIds?: readonly string[];
      readonly folderId?: string;
      readonly sessionType?: string;
      readonly search?: string;
      readonly nodeId?: string;
      readonly statuses?: readonly string[];
      readonly compact?: boolean;
    },
    limit: number | null,
    offset: number | null,
  ): Promise<LoadedSessionPage> {
    const sql = await sqlResolver.resolveSql();
    const access = normalizeBoardAccess(input.access ?? { restricted: false });
    const summaryViewer = folderPolicy(access)?.userId || null;
    if (input.feedDisplay === true) {
      const accessFolders = access.restricted
        ? await sessionResourceAccessRepository.listFoldersForAccess()
        : [];
      const allowedFolderIds = access.restricted
        ? (isBoardFolderAllowed(access,accessFolders,null)?[""]:[]).concat(accessFolders
            .filter((folder) => isBoardFolderAllowed(access, accessFolders, folder.id))
            .map((folder) => folder.id))
        : null;
      const countRows = await sql`
        SELECT COUNT(*)::int AS count
        FROM sessions s
        LEFT JOIN folders f ON s.folder_id = f.id
        WHERE (s.folder_id IS NULL OR COALESCE(f.settings->>'excludeFromFeed', 'false') != 'true')
          AND COALESCE(s.session_type, 'claude') != 'llm'
          AND (NOT ${access.restricted} OR NOT s.summary_run OR s.agent_owner_user_id::text = ${summaryViewer})
          AND (s.status = 'running' OR s.review_state = 'needs_review')
          AND (
            ${allowedFolderIds}::text[] IS NULL
            OR COALESCE(s.folder_id,'') = ANY(${allowedFolderIds}::text[])
          )
      `;
      const pageLimit = limit ?? 30;
      const pageOffset = offset ?? 0;
      const sessionRows = await sql`
        SELECT s.*
        FROM sessions s
        LEFT JOIN folders f ON s.folder_id = f.id
        WHERE (s.folder_id IS NULL OR COALESCE(f.settings->>'excludeFromFeed', 'false') != 'true')
          AND COALESCE(s.session_type, 'claude') != 'llm'
          AND (NOT ${access.restricted} OR NOT s.summary_run OR s.agent_owner_user_id::text = ${summaryViewer})
          AND (s.status = 'running' OR s.review_state = 'needs_review')
          AND (
            ${allowedFolderIds}::text[] IS NULL
            OR COALESCE(s.folder_id,'') = ANY(${allowedFolderIds}::text[])
          )
        ORDER BY (s.status = 'running') DESC,
          COALESCE(
            CASE WHEN jsonb_typeof(s.last_message) = 'object'
              AND s.last_message->>'type' IN ('user_message', 'assistant_message')
              AND jsonb_typeof(s.last_message->'preview') = 'string'
              AND btrim(s.last_message->>'preview') <> ''
              THEN session_feed_try_timestamptz(s.last_message->>'timestamp') END,
            s.created_at,
            s.updated_at
          ) DESC,
          s.session_id DESC
        LIMIT ${pageLimit}
        OFFSET ${pageOffset}
      `;
      const total = coercedNumberOrUndefined(countRows[0]?.count) ?? 0;
      const pageHasMore = pageOffset + sessionRows.length < total;
      return {
        sessions: await serializeSessionRows(sql, sessionRows, true),
        total,
        hasMore: pageHasMore,
        nextCursor: pageHasMore ? String(pageOffset + pageLimit) : null,
      };
    }
    if (input.sessionIds !== undefined) {
      const sessionIds = [...new Set(input.sessionIds)];
      if (sessionIds.length === 0) return { sessions: [], total: 0 };
      const folderId = input.folderId ?? null;
      const sessionType = input.sessionType ?? null;
      const searchPattern = input.search === undefined
        ? null
        : `%${input.search}%`;
      const nodeId = input.nodeId ?? null;
      const statuses = input.statuses === undefined ? null : [...input.statuses];
      const feedOnly = input.feedOnly === true;
      const targetedRows = await sql`
        SELECT s.*
        FROM sessions s
        LEFT JOIN folders f ON s.folder_id = f.id
        WHERE s.session_id = ANY(${sessionIds}::text[])
          AND (NOT ${access.restricted} OR NOT s.summary_run OR s.agent_owner_user_id::text = ${summaryViewer})
          AND (${folderId}::text IS NULL OR s.folder_id = ${folderId})
          AND (${sessionType}::text IS NULL OR s.session_type = ${sessionType})
          AND (${nodeId}::text IS NULL OR s.node_id = ${nodeId})
          AND (${statuses}::text[] IS NULL OR s.status = ANY(${statuses}::text[]))
          AND (
            ${searchPattern}::text IS NULL
            OR COALESCE(s.display_name, '') ILIKE ${searchPattern}
            OR s.session_id ILIKE ${searchPattern}
            OR COALESCE(s.node_id, '') ILIKE ${searchPattern}
            OR COALESCE(f.name, '') ILIKE ${searchPattern}
          )
          AND (
            ${feedOnly}::boolean = FALSE
            OR (
              (s.folder_id IS NULL OR COALESCE(f.settings->>'excludeFromFeed', 'false') != 'true')
              AND COALESCE(s.session_type, 'claude') != 'llm'
            )
          )
        ORDER BY s.updated_at DESC, s.session_id DESC
      `;
      const folders = access.restricted
        ? await sessionResourceAccessRepository.listFoldersForAccess()
        : [];
      const accessibleRows = access.restricted
        ? targetedRows.filter((row) =>
            isBoardFolderAllowed(access, folders, nonEmptyStringOrNull(row.folder_id))
          )
        : [...targetedRows];
      if (feedOnly) {
        accessibleRows.sort((left, right) => {
          const activity = sessionFeedActivityMs(right) - sessionFeedActivityMs(left);
          return activity !== 0
            ? activity
            : String(right.session_id ?? "").localeCompare(String(left.session_id ?? ""));
        });
      }
      const start = offset ?? 0;
      const sessionRows = accessibleRows.slice(
        start,
        limit === null ? undefined : start + limit,
      );
      const linkedCards = await loadSessionLinkedCards(sql, sessionRows);
      return {
        sessions: await serializeSessionRows(
          sql,
          sessionRows,
          input.compact === true || feedOnly,
          linkedCards,
        ),
        total: accessibleRows.length,
      };
    }
    const filters = await sessionSnapshotFilters(
      input,
      sessionResourceAccessRepository,
      buildSessionBackendCatalog(options.registry, agentProfileRepository.snapshot()),
    );
    if (filters === null) return { sessions: [], total: 0 };
    const filtersJson = sql.json(access.restricted ? { ...filters, summary_viewer: summaryViewer } : filters);
    const [countRows, sessionRows] = await Promise.all([
      sql`
        SELECT session_count(${filtersJson}::jsonb) AS count
      `,
      sql`
        SELECT * FROM session_get_all(${filtersJson}::jsonb, ${limit}, ${offset})
      `,
    ]);
    const linkedCards = input.search === undefined
      ? undefined
      : await loadSessionLinkedCards(sql, sessionRows);
    return {
      sessions: await serializeSessionRows(
        sql,
        sessionRows,
        input.compact === true || input.feedOnly === true,
        linkedCards,
      ),
      total: coercedNumberOrUndefined(countRows[0]?.count) ?? sessionRows.length,
    };
  }
  return {
    agentProfileRepository,
    agentPortraitRepository,
    contextBundleRepository,
    adminUsersRepository,
    folderRouteProvider: folderProvider,
    folderCountsProvider: folderProvider,
    boardAssetRouteProvider: boardAssetProvider,
    attachmentReadRepository: createLiveAttachmentReadRepository(sqlResolver),
    attachmentCommitRepository: createLiveAttachmentCommitRepository(sqlResolver),
    boardItemRouteProvider: boardItemProvider,
    markdownDocumentRouteProvider: createLiveMarkdownDocumentRouteProvider(
      sqlResolver,
      folderProvider,
    ),
    sessionCatalogProvider: createSessionCatalogProvider(
      sqlResolver,
      options.sessionDeletion,
      options.sessionMoves,
    ),
    sessionHistoryProvider,
    cogitoSearchProvider,
    sessionResourceAccessRepository,
    sessionReviewRepository,
    userPreferencesRepository: createLiveUserPreferencesRepository({ sqlResolver }),
    async loadSessionSnapshot(input = {}) {
      const feedDisplay = input.feedDisplay === true;
      const limit = input.limit ?? (feedDisplay ? 30 : sessionSnapshotLimit);
      const offset = feedDisplay ? input.offset ?? 0 : input.offset ?? null;
      const page = await loadSessionPage(
        { ...input, compact: true },
        limit,
        offset,
      );
      if (!feedDisplay) return page;
      const access = normalizeBoardAccess(input.access ?? { restricted: false });
      const folders = await folderProvider.listFolders();
      const visibleFolderIds = access.restricted
        ? visibleBoardFolderIds(access, folders)
        : null;
      return {
        ...page,
        folders: visibleFolderIds === null
          ? folders
          : folders.filter((folder) => visibleFolderIds.has(folder.id)),
      };
    },
    async listSessionSnapshots(input) {
      const page = await loadSessionPage(
        input,
        input.limit > 0 ? input.limit : null,
        input.offset > 0 ? input.offset : null,
      );
      return buildSessionSnapshotListResponse(
        page.sessions,
        page.total,
        input.offset,
        input.limit,
        {
          includeDetails: input.sessionIds?.length === 1,
          includeSessionList: input.feedDisplay !== true,
        },
      );
    },
    async loadSessionReviewState(sessionId) {
      const rows = await (await sqlResolver.resolveSql())`
        SELECT session_type, review_required
        FROM sessions
        WHERE session_id = ${sessionId}
        LIMIT 1
      `;
      const row = rows[0];
      if (row === undefined) return undefined;
      return {
        sessionType: nonEmptyStringOrNull(row.session_type),
        reviewRequired: row.review_required === true,
      };
    },
    async findSessionOwnerNodeId(sessionId) {
      const rows = await (await sqlResolver.resolveSql())`
        SELECT node_id
        FROM sessions
        WHERE session_id = ${sessionId}
        LIMIT 1
      `;
      return nonEmptyStringOrNull(rows[0]?.node_id);
    },
    async findRescuableSessionOwnerNodeId(sessionId) {
      const rows = await (await sqlResolver.resolveSql())`
        SELECT node_id
        FROM sessions
        WHERE session_id = ${sessionId}
          AND (
            execution_registration_id IS NOT NULL
            OR status IN ('completed', 'error', 'interrupted')
          )
        LIMIT 1
      `;
      return nonEmptyStringOrNull(rows[0]?.node_id);
    },
    async close() {
      await sqlResolver.close();
    },
  };
}

async function loadHistoryArchivedSessionIds(
  sql: LivePostgresSql,
  sessionRows: readonly Record<string, unknown>[],
): Promise<Set<string>> {
  const sessionIds = sessionRows.flatMap((row) =>
    typeof row.session_id === "string" && row.session_id.length > 0
      ? [row.session_id]
      : [],
  );
  if (sessionIds.length === 0) return new Set();
  const rows = await sql`
    SELECT DISTINCT session_id
    FROM session_event_archives
    WHERE session_id = ANY(${sessionIds}::text[])
      AND state IN ('committed', 'thawed')
  `;
  return new Set(rows.map((row) => String(row.session_id)));
}

async function loadSessionBindingWarnings(
  sql: LivePostgresSql,
  sessionRows: readonly Record<string, unknown>[],
): Promise<Map<string, SessionBindingWarning[]>> {
  const sessionIds = sessionRows.flatMap((row) =>
    typeof row.session_id === "string" && row.session_id.length > 0
      ? [row.session_id]
      : [],
  );
  if (sessionIds.length === 0) return new Map();
  const rows = await sql`
    SELECT session_id, page_state, legacy_state
    FROM session_page_bindings
    WHERE session_id = ANY(${sessionIds}::text[])
  `;
  return new Map(rows.flatMap((row) => {
    if (typeof row.session_id !== "string") return [];
    return [[row.session_id, projectSessionBindingWarnings({
      pageState: row.page_state as "pending" | "bound" | "manual_repair" | null,
      legacyState: row.legacy_state as "pending" | "completed" | "manual_repair" | null,
    })]];
  }));
}

function createSessionResourceAccessRepository(
  sqlResolver: LiveDbSqlResolver,
): SessionResourceAccessRepository {
  return {
    async pageUpdateTarget(id) {
      const sql = await sqlResolver.resolveSql();
      const [row] = await sql`
        SELECT 'page' AS kind, p.folder_id, f.id AS project_folder_id
        FROM pages p LEFT JOIN folders f ON p.folder_id IS NULL AND f.project_page_id = p.id
        WHERE p.id = ${id}
        UNION ALL
        SELECT 'document', folder_id, NULL FROM markdown_documents WHERE id = ${id}
          AND NOT EXISTS (SELECT 1 FROM pages WHERE id = ${id})
      `;
      const project = nonEmptyStringOrNull(row?.project_folder_id);
      if (project && (await multiUserState(sql)).enabled) return { kind: "project", folder: project };
      return row ? { kind: row.kind === "page" ? "page" : "document", folder: nonEmptyStringOrNull(row.folder_id) } : null;
    },
    async boardTargetFolders(targets) {
      const sql = await sqlResolver.resolveSql();
      const rows = await sql`
        SELECT t.key, CASE t.kind
          WHEN 'session' THEN (SELECT folder_id FROM sessions WHERE session_id=t.id)
          WHEN 'markdown' THEN (SELECT folder_id FROM markdown_documents WHERE id=t.id)
          WHEN 'card' THEN (SELECT folder_id FROM cards WHERE id=t.id)
          ELSE (SELECT folder_id FROM board_items WHERE item_type=t.kind AND item_id=t.id AND membership_kind='primary' LIMIT 1)
        END AS folder_id
        FROM jsonb_to_recordset(${JSON.stringify(targets)}::text::jsonb) AS t(key text, kind text, id text)
      `;
      return new Map(rows.map(row => [String(row.key), nonEmptyStringOrNull(row.folder_id)]));
    },
    async hiddenSummarySessionIds(sessionIds, viewerId) {
      if (!sessionIds.length) return new Set<string>();
      const sql = await sqlResolver.resolveSql();
      const rows = await sql<{ session_id: string }[]>`
        SELECT session_id FROM sessions WHERE session_id = ANY(${sessionIds}::text[])
          AND summary_run AND agent_owner_user_id::text IS DISTINCT FROM ${viewerId}
      `;
      return new Set(rows.map(row => row.session_id));
    },
    async getSessionAccessRecord(sessionId) {
      const sql = await sqlResolver.resolveSql();
      const rows = await sql`
        SELECT session_id, folder_id, session_type, summary_run, agent_owner_user_id, COALESCE(${effectiveSessionPerson(sql)},s.created_by_user_id) AS access_user_id FROM session_get(${sessionId}) s LIMIT 1
      `;
      const row = rows[0];
      if (row === undefined) return null;
      return {
        creator:String(row.access_user_id),
        ...(row.summary_run === true && { summaryRun: true, summaryOwnerId: nonEmptyStringOrNull(row.agent_owner_user_id) }),
        sessionId: String(row.session_id ?? sessionId),
        folderId: nonEmptyStringOrNull(row.folder_id),
        sessionType: nonEmptyStringOrNull(row.session_type),
      };
    },
    async listFoldersForAccess() {
      const sql = await sqlResolver.resolveSql();
      const rows = await sql`SELECT id, parent_folder_id, settings FROM folders`;
      return rows.flatMap(folderAccessRecord);
    },
    async listFoldersForSearchAccess(statementTimeoutMs) {
      const sql = await sqlResolver.resolveSql();
      const rows = sql.begin === undefined
        ? await sql`SELECT id, parent_folder_id, settings FROM folders`
        : await sql.begin(async (transaction) => {
          await transaction`SELECT set_config(
            'statement_timeout', ${`${statementTimeoutMs}ms`}, true
          )`;
          return await transaction`SELECT id, parent_folder_id, settings FROM folders`;
        });
      return rows.flatMap(folderAccessRecord);
    },
  };
}

async function sessionSnapshotFilters(
  input: LoadSessionSnapshotInput & {
    readonly sessionIds?: readonly string[];
    readonly folderId?: string;
    readonly sessionType?: string;
    readonly search?: string;
    readonly nodeId?: string;
    readonly statuses?: readonly string[];
    readonly backends?: readonly string[];
    readonly updatedAfter?: string;
  },
  repository: SessionResourceAccessRepository,
  backendCatalog: readonly SessionBackendCatalogEntry[],
): Promise<Record<string, unknown> | null> {
  const filters: Record<string, unknown> = {};
  if (input.feedOnly === true) filters.feed_only = true;
  if (input.folderId !== undefined) filters.folder_id = input.folderId;
  if (input.sessionType !== undefined) filters.session_type = input.sessionType;
  if (input.search !== undefined) filters.search = input.search;
  if (input.nodeId !== undefined) filters.node_id = input.nodeId;
  if (input.statuses !== undefined) filters.status = [...input.statuses];
  if (input.backends !== undefined && input.backends.length > 0) {
    filters.backends = [...input.backends];
    filters.backend_catalog = backendCatalog;
  }
  if (input.updatedAfter !== undefined) filters.updated_after = input.updatedAfter;
  if (input.access === undefined || input.folderId !== undefined) return filters;

  const access = normalizeBoardAccess(input.access);
  if (!access.restricted) return filters;

  const policy=folderPolicy(access);
  if(policy) return {...filters,visible_folder_ids:policy.visible};
  const folders = await repository.listFoldersForAccess();
  const folderId = firstAllowedSessionFolderId(access, folders);
  if (folderId === null) return null;
  filters.folder_id = folderId;
  return filters;
}

function createSessionCatalogProvider(
  sqlResolver: LiveDbSqlResolver,
  sessionDeletion: SessionDeletionPort | undefined,
  sessionMoves: CreateLiveDbCatalogRepositoryOptions["sessionMoves"],
): SessionCatalogProvider {
  const move: NonNullable<typeof sessionMoves>["moveSessionsToFolder"] = async (sessionIds, folderId, policy, actor, confirmAccessLoss) => {
    if (!sessionMoves) throw new Error("session board move service is required");
    if (confirmAccessLoss !== undefined) return sessionMoves.moveSessionsToFolder(sessionIds, folderId, policy, actor, confirmAccessLoss);
    if (actor) return sessionMoves.moveSessionsToFolder(sessionIds, folderId, policy, actor);
    return policy === undefined
      ? sessionMoves.moveSessionsToFolder(sessionIds, folderId)
      : sessionMoves.moveSessionsToFolder(sessionIds, folderId, policy);
  };

  return {
    async renameSession(sessionId, displayName) {
      const sql = await sqlResolver.resolveSql();
      await sql`
        SELECT session_rename(${sessionId}, ${displayName})
      `;
    },
    moveSessionsToFolder(sessionIds, folderId, _caller, policy, actor, confirmAccessLoss) {
      return move(sessionIds, folderId, policy, actor, confirmAccessLoss);
    },
    async updateSessionCatalog(sessionId, update, _caller, policy, actor) {
      let moved: MoveSessionsResult | undefined;
      if (hasOwn(update, "folderId")) {
        moved = await move([sessionId], update.folderId ?? null, policy, actor, update.confirmAccessLoss);
      }
      if (hasOwn(update, "displayName")) {
        const sql = await sqlResolver.resolveSql();
        await sql`
          SELECT session_rename(${sessionId}, ${update.displayName ?? null})
        `;
        if (moved) return { ...moved, didCommit: true };
      }
      return moved;
    },
    async requireRenameAllowed(sessionId) {
      const sql = await sqlResolver.resolveSql();
      const [main] = await sql`SELECT 1 FROM sessions WHERE session_id=${sessionId} AND pas_kind='main'`;
      if (main) throw new SessionResourceAccessError("MAIN_PAS_NAME", fixedName, 409);
    },
    async getSessionDeleteTarget(sessionId, actor) {
      const sql = await sqlResolver.resolveSql();
      const rows = await sql`
        SELECT node_id, status, pas_kind
        FROM sessions
        WHERE session_id = ${sessionId}
        LIMIT 1
      `;
      if (!rows[0]) return null;
      if (rows[0].pas_kind === "main") await requireMainPasAdmin(sql, actor);
      return {
        nodeId: nonEmptyStringOrNull(rows[0].node_id),
        status: nonEmptyStringOrNull(rows[0].status),
      };
    },
    async deleteSession(sessionId, _caller, actor) {
      if (!sessionDeletion) throw new Error("session deletion service is required");
      await sessionDeletion.deleteSession(sessionId, ...(actor ? [actor] as const : []));
      return "deleted";
    },
    async getSessionCards(sessionId) {
      const sql = await sqlResolver.resolveSql();
      const rows = await sql`
        SELECT * FROM (
          SELECT id, event_type, payload, created_at FROM events
          WHERE session_id = ${sessionId}
          ORDER BY id DESC LIMIT ${SESSION_CARD_EVENT_LIMIT}
        ) recent
        ORDER BY id
      `;
      return [...rows];
    },
    async updateReadPosition(sessionId, lastReadEventId) {
      const sql = await sqlResolver.resolveSql();
      await sql`
        SELECT session_update_read_position(${sessionId}, ${lastReadEventId})
      `;
    },
  };
}

function folderAccessRecord(row: Record<string, unknown>): BoardAccessFolderRecord[] {
  const id = nonEmptyStringOrNull(row.id);
  if (id === null) return [];
  return [{
    id,
    parentFolderId: nonEmptyStringOrNull(row.parent_folder_id ?? row.parentFolderId),
    settings: row.settings,
  }];
}

function folderExcludesNotifications(
  folders: readonly BoardAccessFolderRecord[],
  folderId: string | null,
): boolean {
  if (folderId === null) return false;
  const folder = folders.find((item) => item.id === folderId);
  return isRecord(folder?.settings) && folder.settings.excludeFromNotification === true;
}
