import { useMemo } from 'react';
import { Text, View } from 'react-native';
import { createApiClient } from '../api/client';
import { GlassButton } from '../components/GlassSurface';
import { usePlannerContextMenus } from '../hooks/usePlannerContextMenus';
import { useSessionStore } from '../store/sessionStore';
import { useSettingsStore } from '../store/settingsStore';
import { useTokens } from '../theme';
import { dialogueFolder } from './dialogue-fixtures';
import { EntryShellAlertHarness } from './ReviewEntryShell';

export function ReviewPlannerMenu() {
  const t = useTokens();
  const serverUrl = useSettingsStore(state => state.serverUrl);
  const api = useMemo(() => ({
    ...createApiClient(serverUrl),
    getResumeAfterLimit: async () => ({ eligible: false, reason: null, resets_at: null,
      schedule: { id: 'public-schedule', status: 'active', run_at: '2030-11-30T14:45:00.000Z' } }),
  }) as unknown as ReturnType<typeof createApiClient>, [serverUrl]);
  const menus = usePlannerContextMenus(api);
  const folders = useSessionStore(state => state.catalog.folders);
  const project = folders[0];
  const child = folders[1];
  if (!project?.projectPageId || !child) return null;
  const projectInput = { folder: project, projectPageId: project.projectPageId, onOpen: () => undefined, onCreateFolder: () => undefined };
  const triggers = [
    { id: 'planner-menu-project', label: 'Folder menu', open: () => menus.openProjectMenu(projectInput) },
    { id: 'planner-menu-child', label: 'Subfolder menu', open: () => menus.openChildFolderManagement(child) },
    { id: 'planner-menu-card', label: 'Folder card menu', open: () => menus.openFolderMenu(dialogueFolder, () => undefined) },
    { id: 'planner-menu-session', label: 'Session menu', open: () => menus.openSessionMenu({ sessionId: 'public-idle', currentFolder: dialogueFolder }) },
  ];
  return <View testID="planner-menu-review" style={{ flex: 1, backgroundColor: t.colors.background, padding: t.cardLayout.padding, gap: t.uiSpacing.sm }}>
    {triggers.map(trigger => <GlassButton key={trigger.id} testID={trigger.id} accessibilityLabel={trigger.label} onPress={trigger.open}>
      <Text style={{ ...t.foundation.typography.body, color: t.colors.textPrimary }}>{trigger.label}</Text>
    </GlassButton>)}
    <EntryShellAlertHarness />
  </View>;
}
