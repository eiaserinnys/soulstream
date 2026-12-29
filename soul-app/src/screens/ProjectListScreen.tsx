import { canCreateAtRoot, canEditProject } from '../lib/planner-access';
import { useTranslation } from 'react-i18next';
import React, { useMemo, useState } from 'react';
import { FlatList, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { createApiClient } from '../api/client';
import { FolderCreateSheetHost, useFolderCreateRequest } from '../components/planner/FolderCreateSheetHost';
import type { Folder } from '../api/types';
import { useSessionStore } from '../store/sessionStore';
import { useSettingsStore } from '../store/settingsStore';
import { createPlannerVisualRoles, useTokens, type DesignTokens } from '../theme';
import { AppGlassCard } from '../components/AppGlassCard';
import { ProjectTreeRow, renderProjectTreeScroll } from '../components/planner/ProjectTreeSheet';
import { usePlannerActions } from '../hooks/usePlannerActions';
import { usePlannerContextMenus } from '../hooks/usePlannerContextMenus';
import { showProjectManagement } from '../components/planner/projectManagement';
import { buildPlannerProjectTreeRows } from '../lib/planner-project-tree';

/** Opens the new folder sheet for a top-level folder; ProjectListScreen hosts the sheet. */
export function useCreateProject() {
  const open = useFolderCreateRequest((state) => state.open);
  return React.useCallback(() => open(null), [open]);
}

export function ProjectHeaderAddButton() {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const createProject = useCreateProject();
  const rootAllowed = useSessionStore(state => canCreateAtRoot(state.catalog.folderRootLevel));
  if (!rootAllowed) return null;
  return (
    <TouchableOpacity
      testID="project-header-add"
      accessibilityLabel={translate('app-shell:projectListScreen.newProject')}
      style={styles.headerAction}
      onPress={createProject}
    >
      <Ionicons name="add" color={t.colors.accent} size={t.iconSize.action} />
    </TouchableOpacity>
  );
}

export function ProjectListScreen({
  embedded = false,
  onOpenProject,
}: {
  embedded?: boolean;
  onOpenProject?: (folder: Folder, projectPageId: string) => void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t, embedded), [t, embedded]);
  const folders = useSessionStore((state) => state.catalog.folders);
  const levels = useSessionStore(state => state.catalog.folderLevels);
  const serverUrl = useSettingsStore((state) => state.serverUrl);
  const api = useMemo(() => serverUrl ? createApiClient(serverUrl) : null, [serverUrl]);
  const actions = usePlannerActions(api);
  const menus = usePlannerContextMenus(api);
  const [expandedFolderIds, setExpandedFolderIds] = useState<Set<string>>(new Set());
  const rows = useMemo(
    () => buildPlannerProjectTreeRows(folders, expandedFolderIds),
    [expandedFolderIds, folders],
  );
  const [viewportHeight, setViewportHeight] = useState(0);
  const [contentMetrics, setContentMetrics] = useState({ rowCount: 0, height: 0 });
  const estimatedContentHeight = estimateProjectTreeHeight(rows.length, t.foundation.minHeight.row);
  const contentHeight = contentMetrics.rowCount === rows.length
    ? Math.max(contentMetrics.height, estimatedContentHeight)
    : estimatedContentHeight;
  const panelHeight = resolveProjectGlassPanelHeight({
    hasRows: rows.length > 0,
    contentHeight,
    viewportHeight,
    verticalInset: t.uiSpacing.lg,
  });

  const openNewFolder = useFolderCreateRequest((state) => state.open);
  return (
    <View
      testID="project-list-root"
      style={styles.container}
      onLayout={(event) => setViewportHeight(event.nativeEvent.layout.height)}
    >
      {/* Native GlassView는 스크롤 목록 안에서 이동·clip하지 않도록 고정 sibling으로 둔다. */}
      {rows.length > 0 && panelHeight > 0 ? (
        <AppGlassCard
          role="glassCard"
          testID="project-list-glass-background"
          style={[styles.panelFrame, { height: panelHeight }]}
        />
      ) : null}
      <FlatList
        testID="project-list-scroll"
        style={rows.length > 0
          ? [styles.panelFrame, { height: panelHeight }]
          : styles.emptyScroll}
        contentContainerStyle={rows.length > 0 ? styles.content : styles.emptyContent}
        onContentSizeChange={(_width, height) => {
          if (rows.length === 0) return;
          setContentMetrics((current) => (
            current.rowCount === rows.length && current.height === height
              ? current
              : { rowCount: rows.length, height }
          ));
        }}
        data={rows}
        keyExtractor={(treeRow) => treeRow.folder.id}
        initialNumToRender={20}
        renderScrollComponent={renderProjectTreeScroll}
        renderItem={({ item }) => (
          <ProjectTreeRow
            treeRow={item}
            onToggle={(folderId) => setExpandedFolderIds((current) => {
              const next = new Set(current);
              if (next.has(folderId)) next.delete(folderId);
              else next.add(folderId);
              return next;
            })}
            onOpen={(folder, projectPageId) => onOpenProject?.(folder, projectPageId)}
            onLongPress={(folder, projectPageId) => menus.openProjectMenu({
              folder,
              projectPageId,
              onOpen: () => onOpenProject?.(folder, projectPageId),
              onCreateFolder: () => openNewFolder(projectPageId),
            })}
            onManage={canEditProject(levels, item.folder) ? (folder) => showProjectManagement(folder, actions) : undefined}
          />
        )}
        ListEmptyComponent={<Text style={styles.empty}>{translate('app-shell:projectListScreen.noProjects')}</Text>}
      />
      <FolderCreateSheetHost />
    </View>
  );
}
function makeStyles(t: DesignTokens, embedded = false) {
  const planner = createPlannerVisualRoles(t);
  return StyleSheet.create({
    container: { flex: 1, overflow: 'hidden' },
    panelFrame: {
      position: 'absolute',
      top: embedded ? planner.sectionRhythm.before : t.uiSpacing.lg,
      left: planner.pageInset,
      right: planner.pageInset,
      borderRadius: t.foundation.radius.root,
      overflow: 'hidden',
    },
    content: {
      paddingHorizontal: 0,
      paddingVertical: 0,
      gap: t.cardLayout.gap,
    },
    emptyScroll: { flex: 1 },
    emptyContent: {
      paddingHorizontal: planner.pageInset,
      paddingVertical: embedded ? planner.sectionRhythm.before : t.uiSpacing.lg,
      gap: t.cardLayout.gap,
    },
    headerAction: {
      width: t.hitTarget.min,
      height: t.hitTarget.min,
      alignItems: 'center',
      justifyContent: 'center',
    },
    empty: { color: t.colors.textPlaceholder, ...planner.typography.body },
  });
}

function estimateProjectTreeHeight(rowCount: number, minRowHeight: number): number {
  if (rowCount <= 0) return 0;
  return rowCount * minRowHeight + (rowCount - 1) * StyleSheet.hairlineWidth;
}

export function resolveProjectGlassPanelHeight({
  hasRows,
  contentHeight,
  viewportHeight,
  verticalInset,
}: {
  hasRows: boolean;
  contentHeight: number;
  viewportHeight: number;
  verticalInset: number;
}): number {
  if (!hasRows) return 0;
  const safeContentHeight = Math.max(0, contentHeight);
  if (viewportHeight <= 0) return 0;
  const availableHeight = Math.max(0, viewportHeight - verticalInset * 2);
  return Math.min(safeContentHeight, availableHeight);
}
