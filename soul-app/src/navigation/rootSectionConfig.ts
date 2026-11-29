import { translate } from '../i18n/appI18n';
import Ionicons from '@expo/vector-icons/Ionicons';

export type RootSectionKey =
  | 'FolderTab'
  | 'DailyTab'
  | 'StarredTab'
  | 'ProjectTab'
  | 'FeedTab'
  | 'PersistentTab'
  | 'ChatTab'
  | 'SettingsTab';

export interface RootSectionDefinition {
  title: string;
  icon: keyof typeof Ionicons.glyphMap;
}

export const ROOT_SECTION_CONFIG: Record<RootSectionKey, RootSectionDefinition> = {
  FolderTab: { get title() { return translate('ui:folder.label'); }, icon: 'folder-outline' },
  DailyTab: { get title() { return translate('folders:sections.cards'); }, icon: 'grid-outline' },
  StarredTab: { get title() { return translate('sessions:importantWork'); }, icon: 'star-outline' },
  ProjectTab: { get title() { return translate('app-shell:rootSectionConfig.projects'); }, icon: 'folder-outline' },
  FeedTab: { get title() { return translate('app-shell:rootSectionConfig.feed'); }, icon: 'reader-outline' },
  PersistentTab: { get title() { return translate('persistent:session.title'); }, icon: 'list-outline' },
  ChatTab: { get title() { return translate('app-shell:rootSectionConfig.chat'); }, icon: 'chatbubble-ellipses-outline' },
  SettingsTab: { get title() { return translate('settings:title'); }, icon: 'settings-outline' },
};
