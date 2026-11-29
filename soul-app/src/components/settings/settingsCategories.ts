import { translate } from '../../i18n/appI18n';
import type Ionicons from '@expo/vector-icons/Ionicons';
import type React from 'react';

export type SettingsCategory =
  | 'display'
  | 'owned-agents'
  | 'connection'
  | 'backends'
  | 'usage-stats'
  | 'recurring-jobs'
  | 'persistent'
  | 'review-policy'
  | 'diagnostics';

export interface SettingsCategoryDefinition {
  id: SettingsCategory;
  label: string;
  group: string;
  description: string;
  icon: React.ComponentProps<typeof Ionicons>['name'];
}

export const SETTINGS_CATEGORIES: readonly SettingsCategoryDefinition[] = [
  { id: 'display', get label() { return translate('app-settings:settingsCategories.displayAndBackground'); }, get group() { return translate('settings:groups.personal'); }, get description() { return translate('app-settings:settingsCategories.appearanceAndBackground'); }, icon: 'color-palette-outline' },
  { id: 'owned-agents', get label() { return translate('settings:tabs.owned_agents.label'); }, get group() { return translate('settings:groups.personal'); }, get description() { return translate('app-settings:settingsCategories.namesAndConnectionKeys'); }, icon: 'people-outline' },
  { id: 'connection', get label() { return translate('app-settings:settingsCategories.serverConnection'); }, get group() { return translate('settings:groups.personal'); }, get description() { return translate('app-settings:settingsCategories.serverAddressAndConnectionTest'); }, icon: 'server-outline' },
  { id: 'persistent', get label() { return translate('settings:tabs.persistent.label'); }, get group() { return translate('settings:groups.sessions'); }, get description() { return translate('app-settings:persistentSessionViews.manageOngoingSessions'); }, icon: 'infinite-outline' },
  { id: 'recurring-jobs', get label() { return translate('settings:tabs.recurring_jobs.label'); }, get group() { return translate('settings:groups.sessions'); }, get description() { return translate('app-settings:settingsCategories.schedulesAndUpcomingRuns'); }, icon: 'repeat-outline' },
  { id: 'backends', get label() { return translate('app-settings:settingsCategories.aiConnectionsAndUsage'); }, get group() { return translate('settings:groups.agents'); }, get description() { return translate('app-settings:settingsCategories.aiBackendsAndSignInStatus'); }, icon: 'terminal-outline' },
  { id: 'usage-stats', get label() { return translate('settings:tabs.usage_stats.label'); }, get group() { return translate('settings:groups.records'); }, get description() { return translate('app-settings:settingsCategories.tokensAndListPriceByPeriod'); }, icon: 'stats-chart-outline' },
  { id: 'review-policy', get label() { return translate('settings:tabs.session_review.label'); }, get group() { return translate('settings:groups.records'); }, get description() { return translate('app-settings:settingsCategories.reviewResultsFromNewSessions'); }, icon: 'checkmark-done-outline' },
  { id: 'diagnostics', get label() { return translate('app-settings:settingsCategories.diagnosticsAndLogs'); }, get group() { return translate('settings:groups.records'); }, get description() { return translate('app-settings:settingsCategories.troubleshootingAndDiagnostics'); }, icon: 'pulse-outline' },
];
