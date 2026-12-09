import { createApiRequestContext, type ApiRequestContextOptions } from './clientCore';
import { createAuthEndpoints } from './authEndpoints';
import { createBootstrapEndpoints } from './bootstrapEndpoints';
import { createCatalogEndpoints } from './catalogEndpoints';
import { createSessionEndpoints } from './sessionEndpoints';
import { createNodeEndpoints } from './nodeEndpoints';
import { createPushEndpoints } from './pushEndpoints';
import { createRealtimeEndpoints } from './realtimeEndpoints';
import { createAttachmentEndpoints } from './attachmentEndpoints';
import { createAtomEndpoints } from './atomEndpoints';
import { createStreamEndpoints } from './streamEndpoints';
import { createPreferencesEndpoints } from './preferencesEndpoints';
import { createPlannerEndpoints } from './plannerEndpoints';
import { createPageEndpoints } from './pageEndpoints';
import { createBoardItemEndpoints } from './boardItemEndpoints';
import { createPlannerMutationPort } from './plannerMutationPort';
import { createSearchEndpoints } from './searchEndpoints';
import { createSettingsEndpoints } from './settingsEndpoints';
import { createNodeSettingsEndpoints } from './nodeSettingsEndpoints';
import { createAdminSettingsEndpoints } from './adminSettingsEndpoints';
import { createNodeGitEndpoints } from './nodeGitEndpoints';
import { createModelCatalogEndpoints } from './modelCatalogEndpoints';
import { createSkillGuidesEndpoints } from './skillGuidesEndpoints';
import { createUiEventsEndpoints } from './uiEventsEndpoints';
import { createRecurringJobsEndpoints } from './recurringJobsEndpoints';
import { createCardEndpoints } from './cardEndpoints';
import { createOwnedAgentsEndpoints } from './ownedAgentsEndpoints';
import { createPersistentSessionEndpoints } from './persistentSessionEndpoints';
import { createUsageEndpoints } from './usageEndpoints';
import { createAgentProfileEndpoints } from './agentProfileEndpoints';
import { createRecordsSettingsEndpoints } from './recordsSettingsEndpoints';
import { createAgentContextEndpoints } from './agentContextEndpoints';
import { createAgentMcpEndpoints } from './agentMcpEndpoints';
import { createAccessLinksEndpoints } from './accessLinksEndpoints';
import { createWebhooksEndpoints } from './webhooksEndpoints';
export type {
  RecurringJobDto,
  RecurringJobRunDto,
  RecurringJobWrite,
} from './recurringJobsEndpoints';
export type {
  PersistentSessionCreate,
  PersistentSessionCreateDefaults,
  PersistentSessionInstruction,
  PersistentSessionInstructionWrite,
  PersistentSessionModel,
  PersistentSessionModelWrite,
  PersistentSessionResource,
  PersistentSessionSettings,
  PersistentSessionSettingsPatch,
  PersistentSessionWrite,
} from './persistentSessionEndpoints';

export type {
  CatalogResponse,
  HistoricalMessage,
  MessagesResponse,
  ToolTraceResponse,
} from './clientTypes';
export type {
  SessionMessageSearchParams,
  SessionMessageSearchResponse,
  SessionMessageSearchResult,
  SessionMessageSearchStatus,
  SessionSearchProjection,
  SessionSearchFilters,
  SearchNavigationResult,
  SessionMetadataSearchPage,
  SessionMetadataSearchParams,
} from './searchEndpoints';
export type { FeedPage } from './feedPage';
export type {
  UiEventTarget,
  UiEventsBatch,
  UiEventsConfig,
  UiEventsPostResult,
  UiEventWire,
} from './uiEventsEndpoints';

/**
 * Soulstream / soul-server 공통 API 클라이언트.
 *
 * Public facade는 `src/api/client.ts`에 고정한다. endpoint 구현은 domain별 builder가
 * 맡고, 호출자는 기존처럼 `createApiClient(baseUrl)`와 `ApiClient` 타입만 사용한다.
 */
export function createApiClient(baseUrl: string, options?: ApiRequestContextOptions) {
  const context = createApiRequestContext(baseUrl, options);
  const endpoints = {
    ...createAuthEndpoints(context),
    ...createBootstrapEndpoints(context),
    ...createCatalogEndpoints(context),
    ...createSessionEndpoints(context),
    ...createNodeEndpoints(context),
    ...createPushEndpoints(context),
    ...createRealtimeEndpoints(context),
    ...createAttachmentEndpoints(context),
    ...createAtomEndpoints(context),
    ...createStreamEndpoints(context),
    ...createPreferencesEndpoints(context),
    ...createPlannerEndpoints(context),
    ...createPageEndpoints(context),
    ...createBoardItemEndpoints(context),
    ...createSearchEndpoints(context),
    ...createSettingsEndpoints(context),
    ...createNodeSettingsEndpoints(context),
    ...createAdminSettingsEndpoints(context),
    ...createNodeGitEndpoints(context),
    ...createModelCatalogEndpoints(context),
    ...createSkillGuidesEndpoints(context),
    ...createUiEventsEndpoints(context),
    ...createRecurringJobsEndpoints(context),
    ...createCardEndpoints(context),
    ...createOwnedAgentsEndpoints(context),
    ...createPersistentSessionEndpoints(context),
    ...createUsageEndpoints(context),
    ...createAgentProfileEndpoints(context),
    ...createRecordsSettingsEndpoints(context),
    ...createAgentMcpEndpoints(context),
    ...createAgentContextEndpoints(context),
    ...createAccessLinksEndpoints(context),
    ...createWebhooksEndpoints(context),
  };
  return {
    ...endpoints,
    plannerMutations: createPlannerMutationPort(endpoints),
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;
