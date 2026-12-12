import type { SettingsCategory } from '../components/settings/settingsCategories';
import type { SettingsDestinations } from '../components/settings/SettingsWorkspaceContext';

export const SETTINGS_WORKSPACE_CONTINUITY_KEY = JSON.stringify(['settings', 'workspace']);
export type SettingsWorkspaceContinuityState = SettingsDestinations & {
  category: SettingsCategory | null;
};
