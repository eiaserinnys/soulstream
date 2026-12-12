import type Ionicons from '@expo/vector-icons/Ionicons';
import type React from 'react';
import { AgentsSettingsSection } from './agents/AgentsSettingsSection';
import { AccessLinksSettingsSection } from './access-links/AccessLinksSettingsSection';
import { AIBackendSettingsSection } from './AIBackendSettingsSection';
import { CardDispatchSettingsSection } from './CardDispatchSettingsSection';
import { ConnectionSettingsSection } from './ConnectionSettingsSection';
import { ContextBundlesSettingsSection } from './context-bundles/ContextBundlesSettingsSection';
import { DiagnosticsSettingsSection } from './DiagnosticsSettingsSection';
import { DisplaySettingsSection } from './DisplaySettingsSection';
import { GitSettingsSection } from './git/GitSettingsSection';
import { McpSettingsSection } from './mcp/McpSettingsSection';
import { ModelCatalogSettingsSection } from './model-catalog/ModelCatalogSettingsSection';
import { NodePlacementSettingsSection } from './NodePlacementSettingsSection';
import { NodesSettingsSection } from './NodesSettingsSection';
import { OwnedAgentsSettingsSection } from './OwnedAgentsSettingsSection';
import { PersistentDefaultsSettingsSection } from './PersistentDefaultsSettingsSection';
import { PersistentSessionsSettingsSection } from './PersistentSessionsSettingsSection';
import { FileStorageSettingsSection } from './records/FileStorageSettingsSection';
import { UsageLogSettingsSection } from './records/UsageLogSettingsSection';
import { UsersSettingsSection } from './records/UsersSettingsSection';
import { RecurringJobsSettingsSection } from './RecurringJobsSettingsSection';
import { SessionReviewPolicySettingsSection } from './SessionReviewPolicySettingsSection';
import { SkillCatalogSettingsSection } from './skills/SkillCatalogSettingsSection';
import type { SettingsDestinationKey } from './SettingsWorkspaceContext';
import { SummarySettingsSection } from './SummarySettingsSection';
import { UsageStatsSettingsSection } from './usage-stats/UsageStatsSettingsSection';
import { WebhooksSettingsSection } from './webhooks/WebhooksSettingsSection';

export type SettingsCategory =
  | 'display'
  | 'owned-agents'
  | 'access-links'
  | 'webhooks'
  | 'connection'
  | 'agents'
  | 'context-bundles'
  | 'mcp'
  | 'nodes'
  | 'node-placement'
  | 'backends'
  | 'git-repos'
  | 'usage-stats'
  | 'usage-log'
  | 'users'
  | 'file-storage'
  | 'skill-catalog'
  | 'model-catalog'
  | 'recurring-jobs'
  | 'persistent'
  | 'persistent-defaults'
  | 'summaries'
  | 'card-dispatch'
  | 'review-policy'
  | 'diagnostics';

export const SETTINGS_GROUPS = ['personal', 'sessions', 'agents', 'nodes', 'records'] as const;
export type SettingsGroup = typeof SETTINGS_GROUPS[number];

/** Form state that outlives one screen and is therefore owned by the settings content host. */
export interface SettingsScreenHost {
  display: Omit<React.ComponentProps<typeof DisplaySettingsSection>, 'flattened'>;
  connection: Omit<React.ComponentProps<typeof ConnectionSettingsSection>, 'flattened'>;
  backends: Omit<React.ComponentProps<typeof AIBackendSettingsSection>, 'flattened' | 'serverUrl'>;
}

export interface SettingsScreenProps {
  flattened: boolean;
  serverUrl: string;
  active: boolean;
  host: SettingsScreenHost;
}

/** A screen that goes list → editor (→ history). It scrolls each destination itself. */
export interface SettingsNestedScreen {
  destination: SettingsDestinationKey;
  backLabelKey: string;
  /** Side rail action offered on the list. */
  create?: { id: string; labelKey: string };
  sideBySide?: boolean;
}

export interface SettingsCategoryDefinition {
  id: SettingsCategory;
  group: SettingsGroup;
  adminOnly?: boolean;
  labelKey: string;
  descriptionKey: string;
  icon: React.ComponentProps<typeof Ionicons>['name'];
  screen: React.ComponentType<SettingsScreenProps>;
  nested?: SettingsNestedScreen;
}

/** Table order is the order inside each group. A group without an entry is not drawn. */
export const SETTINGS_CATEGORIES: readonly SettingsCategoryDefinition[] = [
  { id: 'display', group: 'personal', labelKey: 'settings:tabs.appearance.label', descriptionKey: 'app-settings:settingsCategories.appearanceAndBackground', icon: 'color-palette-outline',
    screen: ({ flattened, host }) => <DisplaySettingsSection flattened={flattened} {...host.display}/> },
  { id: 'owned-agents', group: 'personal', labelKey: 'settings:tabs.owned_agents.label', descriptionKey: 'app-settings:settingsCategories.namesAndConnectionKeys', icon: 'people-outline',
    screen: ({ flattened, serverUrl, active }) => <OwnedAgentsSettingsSection flattened={flattened} serverUrl={serverUrl} active={active}/> },
  { id: 'access-links', group: 'personal', labelKey: 'settings:tabs.access_links.label', descriptionKey: 'app-settings:settingsCategories.issueAndRevokeLinks', icon: 'link-outline',
    screen: ({ flattened, serverUrl, active }) => <AccessLinksSettingsSection flattened={flattened} serverUrl={serverUrl} active={active}/>,
    nested: { destination: 'accessLinks', backLabelKey: 'app-settings:settingsScreen.backToAccessLinks', create: { id: 'access-link-add', labelKey: 'webhooks:access.create' } } },
  { id: 'webhooks', group: 'personal', labelKey: 'settings:tabs.webhooks.label', descriptionKey: 'app-settings:settingsCategories.webhookDestinations', icon: 'swap-horizontal-outline',
    screen: ({ flattened, serverUrl, active }) => <WebhooksSettingsSection flattened={flattened} serverUrl={serverUrl} active={active}/>,
    nested: { destination: 'webhooks', backLabelKey: 'app-settings:settingsScreen.backToWebhooks' } },
  { id: 'connection', group: 'personal', labelKey: 'app-settings:settingsCategories.serverConnection', descriptionKey: 'app-settings:settingsCategories.serverAddressAndConnectionTest', icon: 'server-outline',
    screen: ({ flattened, host }) => <ConnectionSettingsSection flattened={flattened} {...host.connection}/> },
  { id: 'agents', group: 'agents', adminOnly: true, labelKey: 'settings:tabs.agents.label', descriptionKey: 'app-settings:settingsCategories.agentProfiles', icon: 'person-circle-outline',
    screen: ({ serverUrl, active }) => <AgentsSettingsSection serverUrl={serverUrl} active={active}/>,
    nested: { destination: 'agents', backLabelKey: 'app-settings:settingsScreen.backToAgents', create: { id: 'agent-add', labelKey: 'agents:editor.newAgent' }, sideBySide: true } },
  { id: 'context-bundles', group: 'agents', adminOnly: true, labelKey: 'settings:tabs.context_bundles.label', descriptionKey: 'settings:tabs.context_bundles.description', icon: 'albums-outline',
    screen: ({ serverUrl, active }) => <ContextBundlesSettingsSection serverUrl={serverUrl} active={active}/>,
    nested: { destination: 'contextBundles', backLabelKey: 'app-settings:settingsScreen.backToContextBundles', create: { id: 'bundle-add', labelKey: 'agents:bundle.new' }, sideBySide: true } },
  { id: 'mcp', group: 'agents', adminOnly: true, labelKey: 'settings:tabs.mcp.label', descriptionKey: 'settings:tabs.mcp.description', icon: 'extension-puzzle-outline',
    screen: ({ serverUrl, active }) => <McpSettingsSection serverUrl={serverUrl} active={active}/>,
    nested: { destination: 'mcp', backLabelKey: 'app-settings:settingsScreen.backToMcp', sideBySide: true } },
  { id: 'persistent', group: 'sessions', labelKey: 'settings:tabs.persistent.label', descriptionKey: 'app-settings:persistentSessionViews.manageOngoingSessions', icon: 'infinite-outline',
    screen: ({ serverUrl }) => <PersistentSessionsSettingsSection serverUrl={serverUrl}/>,
    nested: { destination: 'persistent', backLabelKey: 'app-settings:settingsScreen.backToPersistentAgentSessions' } },
  { id: 'persistent-defaults', group: 'sessions', adminOnly: true, labelKey: 'settings:tabs.persistent_defaults.label', descriptionKey: 'app-settings:settingsCategories.defaultAndFallbackModels', icon: 'layers-outline',
    screen: ({ flattened, serverUrl, active }) => <PersistentDefaultsSettingsSection flattened={flattened} serverUrl={serverUrl} active={active}/> },
  { id: 'summaries', group: 'sessions', adminOnly: true, labelKey: 'settings:tabs.summaries.label', descriptionKey: 'app-settings:settingsCategories.turnAndSessionSummaryModels', icon: 'document-text-outline',
    screen: ({ flattened, serverUrl, active }) => <SummarySettingsSection flattened={flattened} serverUrl={serverUrl} active={active}/> },
  { id: 'card-dispatch', group: 'sessions', adminOnly: true, labelKey: 'settings:tabs.card_dispatch.label', descriptionKey: 'app-settings:settingsCategories.concurrentRunsAndAssignment', icon: 'play-forward-outline',
    screen: ({ flattened, serverUrl, active }) => <CardDispatchSettingsSection flattened={flattened} serverUrl={serverUrl} active={active}/> },
  { id: 'recurring-jobs', group: 'sessions', labelKey: 'settings:tabs.recurring_jobs.label', descriptionKey: 'app-settings:settingsCategories.schedulesAndUpcomingRuns', icon: 'repeat-outline',
    screen: ({ flattened, serverUrl }) => <RecurringJobsSettingsSection flattened={flattened} serverUrl={serverUrl}/>,
    nested: { destination: 'jobs', backLabelKey: 'app-settings:settingsScreen.backToScheduledJobs', create: { id: 'job-add', labelKey: 'app-settings:settingsScreen.newScheduledJob' } } },
  { id: 'skill-catalog', group: 'agents', adminOnly: true, labelKey: 'settings:tabs.skills.label', descriptionKey: 'app-settings:settingsCategories.skillTextAndChecks', icon: 'book-outline',
    screen: ({ flattened, serverUrl, active }) => <SkillCatalogSettingsSection flattened={flattened} serverUrl={serverUrl} active={active}/>,
    nested: { destination: 'skills', backLabelKey: 'app-settings:settingsScreen.backToSkillsAndCatalogs' } },
  { id: 'model-catalog', group: 'agents', adminOnly: true, labelKey: 'settings:tabs.model_catalog.label', descriptionKey: 'app-settings:settingsCategories.presetsPricesAndDefaults', icon: 'cube-outline',
    screen: ({ flattened, serverUrl, active }) => <ModelCatalogSettingsSection flattened={flattened} serverUrl={serverUrl} active={active}/> },
  { id: 'nodes', group: 'nodes', labelKey: 'settings:tabs.nodes.label', descriptionKey: 'app-settings:settingsCategories.nodeConnectionsAndSessions', icon: 'hardware-chip-outline',
    screen: ({ flattened, serverUrl, active }) => <NodesSettingsSection flattened={flattened} serverUrl={serverUrl} active={active}/> },
  { id: 'node-placement', group: 'nodes', adminOnly: true, labelKey: 'settings:tabs.node_placement.label', descriptionKey: 'app-settings:settingsCategories.defaultNodeAndSessionIsolation', icon: 'git-network-outline',
    screen: ({ flattened, serverUrl, active }) => <NodePlacementSettingsSection flattened={flattened} serverUrl={serverUrl} active={active}/> },
  { id: 'backends', group: 'nodes', labelKey: 'settings:tabs.coding_agents.label', descriptionKey: 'app-settings:settingsCategories.aiBackendsAndSignInStatus', icon: 'terminal-outline',
    screen: ({ flattened, serverUrl, host }) => <AIBackendSettingsSection flattened={flattened} serverUrl={serverUrl} {...host.backends}/> },
  { id: 'git-repos', group: 'nodes', adminOnly: true, labelKey: 'settings:tabs.git_repos.label', descriptionKey: 'app-settings:settingsCategories.gitUserKeysAndRepositories', icon: 'git-branch-outline',
    screen: ({ flattened, serverUrl, active }) => <GitSettingsSection flattened={flattened} serverUrl={serverUrl} active={active}/> },
  { id: 'usage-stats', group: 'records', labelKey: 'settings:tabs.usage_stats.label', descriptionKey: 'app-settings:settingsCategories.tokensAndListPriceByPeriod', icon: 'stats-chart-outline',
    screen: ({ flattened }) => <UsageStatsSettingsSection flattened={flattened}/> },
  { id: 'usage-log', group: 'records', labelKey: 'settings:tabs.usage_log.label', descriptionKey: 'app-settings:settingsCategories.screenAndActionHistory', icon: 'footsteps-outline',
    screen: ({ flattened, serverUrl, active }) => <UsageLogSettingsSection flattened={flattened} serverUrl={serverUrl} active={active}/> },
  { id: 'review-policy', group: 'records', adminOnly: true, labelKey: 'settings:tabs.session_review.label', descriptionKey: 'app-settings:settingsCategories.reviewResultsFromNewSessions', icon: 'checkmark-done-outline',
    screen: ({ flattened, serverUrl }) => <SessionReviewPolicySettingsSection flattened={flattened} serverUrl={serverUrl}/> },
  { id: 'users', group: 'records', adminOnly: true, labelKey: 'settings:tabs.users.label', descriptionKey: 'app-settings:settingsCategories.signInAndFolderAccess', icon: 'id-card-outline',
    screen: ({ flattened, serverUrl, active }) => <UsersSettingsSection flattened={flattened} serverUrl={serverUrl} active={active}/>,
    nested: { destination: 'users', backLabelKey: 'app-settings:settingsScreen.backToUsers', create: { id: 'user-add', labelKey: 'admin:users.create' } } },
  { id: 'file-storage', group: 'records', adminOnly: true, labelKey: 'settings:tabs.file_storage.label', descriptionKey: 'app-settings:settingsCategories.storageConnections', icon: 'cloud-outline',
    screen: ({ flattened, serverUrl, active }) => <FileStorageSettingsSection flattened={flattened} serverUrl={serverUrl} active={active}/> },
  { id: 'diagnostics', group: 'records', labelKey: 'app-settings:settingsCategories.diagnosticsAndLogs', descriptionKey: 'app-settings:settingsCategories.troubleshootingAndDiagnostics', icon: 'pulse-outline',
    screen: ({ flattened }) => <DiagnosticsSettingsSection flattened={flattened}/> },
];

export const findSettingsCategory = (id: SettingsCategory | null | undefined) =>
  SETTINGS_CATEGORIES.find(item => item.id === id);
