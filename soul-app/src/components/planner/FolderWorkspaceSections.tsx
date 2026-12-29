import { canCreateChild } from '../../lib/planner-access';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import type { ApiClient } from '../../api/client';
import type { PlannerFolderDetail } from '../../api/plannerTypes';
import type { Folder } from '../../api/types';
import { usePlannerContextMenus } from '../../hooks/usePlannerContextMenus';
import { useSessionStore } from '../../store/sessionStore';
import { createPlannerVisualRoles, useTokens, type DesignTokens } from '../../theme';
import { GroupedGlassSheet } from './GroupedGlassSheet';
import { FrameLoading } from '../FrameLoading';
import { NewFolderSheet } from './NewFolderSheet';
import { PlannerFolderRow } from './PlannerFolderRow';
import { useFolderSettingsActions } from './folderSettingsActions';
import { PlannerSectionHeader } from './PlannerSectionHeader';
import { folderPage, folderWorkspaceSummary } from './folderWorkspaceModel';

export function FolderWorkspaceSections({
  api, folder, detail, loading, error, loadMoreSubfolders, onOpenFolder,
  parentFolder, newFolderDraft, onNewFolderDraftChange,
}: {
  api: ApiClient | null;
  folder: Folder;
  detail: PlannerFolderDetail | undefined;
  loading: boolean;
  error: string | null;
  active: boolean;
  loadMoreSubfolders(): void;
  onOpenFolder?: (folderId: string, pageId: string, name: string) => void;
  parentFolder?: Folder;
  newFolderDraft: { parentPageId: string } | null;
  onNewFolderDraftChange(draft: { parentPageId: string } | null): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const menus = usePlannerContextMenus(api);
  const settingsActions = useFolderSettingsActions(api);
  const folders = useSessionStore((state) => state.catalog.folders);
  const canCreate = canCreateChild(useSessionStore((state) => state.catalog.folderLevels), folders.find(item => item.id === folder.id) ?? folder);
  const children = detail?.subfolders.items ?? [];
  return (
    <>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {!detail && loading ? <FrameLoading testID="folder-sections-loading" inline /> : null}
      <View style={styles.section}>
        <PlannerSectionHeader title={translate('folders:workspace.subfolders')} testID="planner-section-header-subfolders"
          actionLabel={canCreate ? translate('folders:common.newFolder') : undefined}
          onAction={canCreate ? () => onNewFolderDraftChange({ parentPageId: folder.projectPageId! }) : undefined} />
        <GroupedGlassSheet testID="folder-child-sheet">
          {parentFolder?.projectPageId && onOpenFolder ? (
            <PlannerFolderRow
              parentNavigation
              folder={folderWorkspaceSummary(parentFolder, folderPage(parentFolder))}
              onPress={() => onOpenFolder(parentFolder.id, parentFolder.projectPageId!, parentFolder.name)}
            />
          ) : null}
          {children.map((child) => {
            const open = () => onOpenFolder?.(child.id, child.projectPageId!, child.name);
            return (
              <PlannerFolderRow
                key={child.id}
                folder={folderWorkspaceSummary(child, folderPage(child))}
                onPress={open}
                onLongPress={() => menus.openChildFolderManagement(child)}
              />
            );
          })}
        </GroupedGlassSheet>
        {detail?.subfolders.nextCursor ? (
          <TouchableOpacity style={styles.action} onPress={loadMoreSubfolders}>
            <Text style={styles.link}>{translate('folders:workspace.moreSubfolders')}</Text>
          </TouchableOpacity>
        ) : null}
      </View>
      <NewFolderSheet
        visible={newFolderDraft !== null}
        api={api}
        folders={folders}
        target={{ kind: 'create', parentProjectPageId: newFolderDraft?.parentPageId ?? folder.projectPageId! }}
        onClose={() => onNewFolderDraftChange(null)}
        onSubmit={settingsActions.createFolder}
      />
    </>
  );
}

function makeStyles(t: DesignTokens) {
  const planner = createPlannerVisualRoles(t);
  return StyleSheet.create({
    section: { gap: t.spacing.sm },
    link: { color: t.colors.accent, ...planner.typography.label },
    action: { minWidth: planner.actionColumn, minHeight: planner.actionColumn, justifyContent: 'center' },
    error: { color: t.colors.errorText, ...planner.typography.body },
  });
}
