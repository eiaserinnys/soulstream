import { useSessionStore } from '../../store/sessionStore';
import { canEditFolder, canManageFolder, isRegularFolder } from '../../lib/planner-access';
import { Alert } from 'react-native';
import { translate } from '../../i18n/appI18n';
import type { Folder } from '../../api/types';
import { showAppContextMenu } from '../menus/AppContextMenu';
import { buildProjectManagementMenuActions, type PlannerContextMenuAction } from '../../lib/planner-context-menu-model';
import { confirmPlannerAction, promptPlannerText } from './plannerNativeUI';

interface ProjectManagementActions {
  renameFolder(folderId: string, name: string): Promise<unknown>;
  archiveFolder(folderId: string, version: number): Promise<unknown>;
}

export function buildProjectManagementActions(
  folder: Folder,
  actions: ProjectManagementActions,
  options: { kind?: 'project' | 'folder'; separatorBefore?: boolean } = {},
): PlannerContextMenuAction[] {
  const rename = () => promptText(translate(options.kind === 'folder' ? 'app-planner:alert.renameFolderTitle' : 'app-planner:alert.renameProjectTitle'), translate('app-planner:alert.newName'), (name) => {
    void actions.renameFolder(folder.id, name).catch(
      reportPlannerError(translate('app-planner:alert.renameFailed')),
    );
  }, folder.name);
  const archive = () => confirmPlannerAction({
    title: translate('folders:archive.action'),
    message: translate('app-planner:alert.archiveMessage'),
    confirmText: translate('ui:folder.archive'),
    destructive: true,
    onConfirm: () => {
      if (typeof folder.version !== 'number') {
        reportPlannerError(translate('app-planner:alert.archiveFailed'))(new Error(translate('app-planner:error.folderVersionMissing')));
        return;
      }
      void actions.archiveFolder(folder.id, folder.version).catch(
        reportPlannerError(translate('app-planner:alert.archiveFailed')),
      );
    },
  });
  const [renameAction, archiveAction] = buildProjectManagementMenuActions({
    actions: { rename, archive },
  });
  const { folderLevels } = useSessionStore.getState().catalog;
  if (!isRegularFolder(folder) || !canEditFolder(folderLevels, folder.id)) return [];
  return [
    options.separatorBefore ? { ...renameAction!, separatorBefore: true } : renameAction!,
    ...(canManageFolder(folderLevels, folder.id) ? [archiveAction!] : []),
  ];
}

export function showProjectManagement(
  folder: Folder,
  actions: ProjectManagementActions,
  options: { extraActions?: PlannerContextMenuAction[]; kind?: 'project' | 'folder' } = {},
) {
  const [rename, archive] = buildProjectManagementActions(folder, actions, { kind: options.kind });
  if (rename) showAppContextMenu([rename, ...(archive ? [...(options.extraActions ?? []), archive] : [])], folder.name);
}

export function promptText(
  title: string,
  message: string,
  onSubmit: (value: string) => void,
  current = '',
) {
  promptPlannerText({
    title,
    message,
    current,
    onSubmit: (value) => {
      if (value) onSubmit(value);
    },
  });
}

export function reportPlannerError(title: string) {
  return (error: unknown) => Alert.alert(
    title,
    error instanceof Error ? error.message : String(error),
  );
}
