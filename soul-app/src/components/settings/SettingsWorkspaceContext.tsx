import { translate } from '../../i18n/appI18n';
import { createContext, useContext, useEffect, useRef } from 'react';
import { Alert } from 'react-native';
import type { ProfileTab } from '../../../../packages/wire-schema/src/agent_profile';
import type { SettingsCategory } from './settingsCategories';

export interface SettingsSaveScope {
  dirty: boolean;
  busy?: boolean;
  canSave?: boolean;
  saveLabel?: string;
  saveTestID?: string;
  save(): void | Promise<void>;
  discard(): void;
}
export type SettingsJobDestination = { kind: 'list' } | { kind: 'editor'; jobId?: string } | { kind: 'history'; jobId: string };
export type SettingsPersistentDestination = { kind: 'list' } | { kind: 'editor'; sessionId?: string };
export type SettingsAgentsDestination = { kind: 'list' } | { kind: 'editor'; agentId?: string; nodeAgentId?: string; /** 이 탭으로 연다. */ tab?: ProfileTab };
export type SettingsContextBundleDestination = { kind: 'list' } | { kind: 'editor'; bundleId?: string } | { kind: 'overview' };
export type SettingsMcpTab = 'servers' | 'profiles' | 'secrets';
export type SettingsMcpDestination = { kind: 'list'; tab?: SettingsMcpTab } | { kind: 'server'; /** 없으면 새 서버다. */ serverId?: string } | { kind: 'profile'; /** 없으면 새 프로필이다. */ profileId?: string } | { kind: 'secret'; name: string };
const MCP_TABS = { server: 'servers', profile: 'profiles', secret: 'secrets' } as const;
export const mcpTabOf = (destination: SettingsMcpDestination): SettingsMcpTab => destination.kind === 'list' ? destination.tab ?? 'servers' : MCP_TABS[destination.kind];
export type SettingsSkillDestination = { kind: 'list' } | { kind: 'detail'; target: 'skill' | 'catalog'; name: string };
export type SettingsUserDestination = { kind: 'list' } | { kind: 'editor'; email?: string };
export type SettingsAccessLinkDestination = { kind: 'list' } | { kind: 'editor' };
export type SettingsWebhookDestination = { kind: 'list' } | { kind: 'inboundCreate' } | { kind: 'outboundCreate' } | { kind: 'inbound'; id: string } | { kind: 'outbound'; id: string };
export interface SettingsDestinations {
  accessLinks: SettingsAccessLinkDestination;
  agents: SettingsAgentsDestination;
  contextBundles: SettingsContextBundleDestination;
  jobs: SettingsJobDestination;
  mcp: SettingsMcpDestination;
  persistent: SettingsPersistentDestination;
  skills: SettingsSkillDestination;
  users: SettingsUserDestination;
  webhooks: SettingsWebhookDestination;
}
export type SettingsDestinationKey = keyof SettingsDestinations;
export const SETTINGS_LIST_DESTINATIONS: SettingsDestinations = { accessLinks: { kind: 'list' }, agents: { kind: 'list' }, contextBundles: { kind: 'list' }, jobs: { kind: 'list' }, mcp: { kind: 'list' }, persistent: { kind: 'list' }, skills: { kind: 'list' }, users: { kind: 'list' }, webhooks: { kind: 'list' } };
export interface SettingsWorkspaceState {
  category: SettingsCategory | null;
  wide: boolean;
  columns: boolean;
  /** 설정을 담은 화면 자체가 앞에 있는지. 탭을 떠나면 false다. */
  screenActive?: boolean;
  destinations: SettingsDestinations;
  setDestination<K extends SettingsDestinationKey>(key: K, value: SettingsDestinations[K]): void;
  register(id: SettingsCategory, scope: SettingsSaveScope | null): void;
  changeConnection(action: () => void): void;
  select(id: SettingsCategory): void;
  guard(id: SettingsCategory, action: () => void): void;
  /** 설정을 닫고 이어서 `after`를 한다. 저장하지 않은 변경이 있으면 먼저 묻는다. */
  leave?(after: () => void): void;
}
export const SettingsWorkspaceContext = createContext<SettingsWorkspaceState | null>(null);
export const useSettingsWorkspace = () => useContext(SettingsWorkspaceContext);

/** Only dirty/save ownership crosses the shell boundary; each form keeps its controller. */
export function useSettingsSaveScope(id: SettingsCategory, scope: SettingsSaveScope) {
  const workspace = useSettingsWorkspace();
  const latest = useRef(scope);
  latest.current = scope;
  const register = workspace?.register;
  useEffect(() => {
    if (!register) return;
    register(id, { ...latest.current, save: () => latest.current.save(), discard: () => latest.current.discard() });
    return () => register(id, null);
  }, [register, id, scope.dirty, scope.busy, scope.canSave, scope.saveLabel, scope.saveTestID]);
  return workspace;
}

export function confirmSettingsDiscard(action: () => void, onSaveScreen?: () => void) {
  Alert.alert(translate('app-settings:settingsWorkspaceContext.unsavedChanges'), translate('app-settings:settingsWorkspaceContext.discardYourChangesOrGoBackTo'), [
    { text: translate('settings:continueEditing'), style: 'cancel' },
    ...(onSaveScreen ? [{ text: translate('app-settings:settingsWorkspaceContext.backToSave'), onPress: onSaveScreen }] : []),
    { text: translate('app-settings:settingsWorkspaceContext.discard'), style: 'destructive', onPress: action },
  ]);
}
