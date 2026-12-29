import { canCreateAtRoot } from '../../lib/planner-access';
import { usePlannerAccess } from '../settings/useDashboardAdminStatus';
import { useTranslation } from 'react-i18next';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  FlatList,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { createApiClient } from '../../api/client';
import { StarredFolderList } from '../planner/StarredFolderList';
import { FrameLoading } from '../FrameLoading';
import { usePlannerStarred } from '../../hooks/usePlannerStarred';
import { buildPlannerProjectTreeRows } from '../../lib/planner-project-tree';
import { openStarredPageWorkspace } from '../../lib/planner-folder-workspace';
import { useSessionStore } from '../../store/sessionStore';
import { useSettingsStore } from '../../store/settingsStore';
import { useUIStore, type ActiveSection } from '../../store/uiStore';
import { createPlannerVisualRoles, useTokens, type DesignTokens } from '../../theme';
import {
  ROOT_SECTION_CONFIG,
  type RootSectionKey,
} from '../../navigation/rootSectionConfig';
import { AppGlassPressable } from '../AppGlassCard';
import { usePlannerActions } from '../../hooks/usePlannerActions';
import { usePlannerContextMenus } from '../../hooks/usePlannerContextMenus';
import {
  buildProjectManagementActions,
  reportPlannerError,
} from '../planner/projectManagement';
import { showAppContextMenu } from '../menus/AppContextMenu';
import { NewFolderSheet } from '../planner/NewFolderSheet';
import { useFolderSettingsActions } from '../planner/folderSettingsActions';
import { SettingsModal } from '../settings/SettingsModal';
import { ProjectTreeSheet } from '../planner/ProjectTreeSheet';
import { GroupedGlassSheet } from '../planner/GroupedGlassSheet';
import { TabletPaneHeader } from './TabletPaneHeader';
import { resolveTabletBottomSafeAreaPadding } from './tabletShellInsets';
import { SessionSearchField } from '../search/SessionSearchField';
import { useSearchStore } from '../../store/searchStore';
import { recordUiUsageEvent } from '../../lib/ui-usage-events';
import { HomeComposerSpacer } from '../planner/HomeComposerSpacer';

interface Props {
  onItemSelected?: () => void;
  topInsetPadding?: boolean;
  active?: boolean;
  showSearch?: boolean;
}

export function SidebarPane({
  onItemSelected,
  topInsetPadding = false,
  active = true,
  showSearch = false,
}: Props) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const insets = useSafeAreaInsets();
  const bottomSafeAreaPadding = resolveTabletBottomSafeAreaPadding(
    insets.bottom,
    t.tabletShell.outerInset,
  );
  const folders = useSessionStore((state) => state.catalog.folders);
  const rootAllowed = useSessionStore(state => canCreateAtRoot(state.catalog.folderRootLevel));
  const activeSection = useUIStore((state) => state.activeSection);
  const setActiveSection = useUIStore((state) => state.setActiveSection);
  const serverUrl = useSettingsStore((state) => state.serverUrl);
  const api = useMemo(() => serverUrl ? createApiClient(serverUrl) : null, [serverUrl]);
  const allowed = usePlannerAccess();
  const starred = usePlannerStarred(api, active && !!allowed);
  const [pullRefreshing, setPullRefreshing] = useState(false);
  const handlePullRefresh = useCallback(async () => {
    if (pullRefreshing) return;
    setPullRefreshing(true);
    try { await starred.refresh(); }
    finally { setPullRefreshing(false); }
  }, [pullRefreshing, starred.refresh]);
  const today = useUIStore((state) => state.todayDate);
  const actions = usePlannerActions(api);
  const menus = usePlannerContextMenus(api);
  const folderSettingsActions = useFolderSettingsActions(api);
  const [newFolderParent, setNewFolderParent] = useState<string | null | undefined>(undefined);
  const [starredDragging, setStarredDragging] = useState(false);
  const [expandedFolderIds, setExpandedFolderIds] = useState<Set<string>>(new Set());
  const treeRows = useMemo(
    () => buildPlannerProjectTreeRows(folders, expandedFolderIds),
    [expandedFolderIds, folders],
  );
  const settingsVisible = useUIStore((state) => state.settingsVisible);
  const searchQuery = useSearchStore((state) => state.query);
  const searchFocusRequestId = useSearchStore((state) => state.focusRequestId);
  const searchInputRef = useRef<TextInput>(null);
  const openSettings = useUIStore((state) => state.openSettings);
  const closeSettings = useUIStore((state) => state.closeSettings);

  useEffect(() => {
    if (showSearch && searchFocusRequestId > 0) {
      requestAnimationFrame(() => searchInputRef.current?.focus());
    }
  }, [searchFocusRequestId, showSearch]);

  const select = useCallback((section: ActiveSection) => {
    recordUiUsageEvent({
      type: 'view_open',
      target: sectionTarget(section),
      from: sectionTarget(activeSection),
      entry: 'sidebar',
    });
    setActiveSection(section);
    onItemSelected?.();
  }, [activeSection, onItemSelected, setActiveSection]);

  const moveStarredFolder = useCallback(async (
    sourcePageId: string,
    beforePageId: string | null,
  ) => {
    try {
      await starred.moveFolderOrder(sourcePageId, beforePageId);
    } catch (cause) {
      reportPlannerError(translate('app-shell:starredFoldersScreen.couldntCompleteTheAction'))(cause);
    }
  }, [starred.moveFolderOrder, translate]);

  return (
    <>
    <View
      style={[styles.container, topInsetPadding && { paddingTop: insets.top }]}
    >
      {showSearch ? (
        <TabletPaneHeader testID="tablet-sidebar-header">
          <View style={styles.searchField}>
            <SessionSearchField
              ref={searchInputRef}
              compact
              value={searchQuery}
              autoFocus={false}
              onFocus={useSearchStore.getState().openTabletSearch}
              onChangeText={(query) => {
                useSearchStore.getState().openTabletSearch();
                useSearchStore.getState().setQuery(query);
              }}
            />
          </View>
        </TabletPaneHeader>
      ) : null}
      <View
        testID="sidebar-main-list-frame"
        style={[styles.listFrame, !showSearch && styles.listFrameWithoutHeader]}
      >
        <FlatList
          testID="sidebar-main-list"
          contentContainerStyle={{ paddingBottom: 0 }}
          style={styles.listScroll}
          scrollEnabled={!starredDragging && !starred.reordering}
          refreshControl={<RefreshControl refreshing={pullRefreshing} onRefresh={handlePullRefresh} />}
          data={treeRows.length > 0 ? ['project-tree'] : []}
          keyExtractor={(item) => item}
          renderItem={() => (
            <View style={styles.projects}>
              <GroupedGlassSheet testID="sidebar-project-sheet">
                <ProjectTreeSheet
                  variant="sidebar"
                  rows={treeRows}
                  activeProjectPageId={activeSection.kind === 'project'
                    ? activeSection.projectPageId
                    : null}
                  onToggle={(folderId) => setExpandedFolderIds((current) => {
                    const next = new Set(current);
                    if (next.has(folderId)) next.delete(folderId);
                    else next.add(folderId);
                    return next;
                  })}
                  onOpen={(folder, projectPageId) => select({
                    kind: 'project',
                    folderId: folder.id,
                    projectPageId,
                  })}
                  onLongPress={(folder, projectPageId) => showAppContextMenu([
                    ...menus.projectMenuItems({
                      folder,
                      projectPageId,
                      onOpen: () => select({ kind: 'project', folderId: folder.id, projectPageId }),
                      onCreateFolder: () => setNewFolderParent(projectPageId),
                    }),
                    ...buildProjectManagementActions(folder, actions, { separatorBefore: true }),
                  ], folder.name)}
                />
              </GroupedGlassSheet>
            </View>
          )}
          ListHeaderComponent={
            <View style={styles.headerContent}>
              <View testID="sidebar-daily-row" style={styles.dailyRow}>
                <SidebarRow label={translate('folders:sections.cards')} icon="grid-outline" active={activeSection.kind === 'daily'}
                  onPress={() => select({ kind: 'daily', date: today })} styles={styles} t={t} />
              </View>
              {allowed ? <View testID="sidebar-starred-section" style={styles.starred}>
                <SidebarSectionTitle
                  testID="sidebar-section-starred"
                  section="StarredTab"
                  styles={styles}
                  t={t}
                />
                {starred.loading && starred.data.items.length === 0 && !pullRefreshing
                  ? <FrameLoading testID="sidebar-starred-loading" />
                  : <StarredFolderList
                  folders={starred.data.items}
                  loading={starred.loading}
                  error={starred.error}
                  hasMore={!!starred.data.nextCursor}
                  onLoadMore={starred.loadMore}
                  onRefresh={starred.refresh}
                  refreshRequired={starred.refreshRequired}
                  onSelect={(folder) => {
                    openStarredPageWorkspace(folder.page.id, 'sidebar');
                    onItemSelected?.();
                  }}
                  onLongPress={(folder) => {
                    menus.openFolderMenu(folder, () => {
                      openStarredPageWorkspace(folder.page.id, 'sidebar');
                      onItemSelected?.();
                    });
                  }}
                  onMove={moveStarredFolder}
                  onDragStateChange={setStarredDragging}
                  reordering={starred.reordering}
                  rowVariant="sidebar"
                />}
              </View> : null}
              <View style={styles.sectionHeader}>
                <SidebarSectionTitle
                  testID="sidebar-section-project"
                  section="ProjectTab"
                  styles={styles}
                  t={t}
                />
                {rootAllowed ? <TouchableOpacity
                  testID="sidebar-new-root-folder"
                  accessibilityLabel={translate('app-shell:tabNavigation.newProject')}
                  style={styles.iconAction}
                  onPress={() => setNewFolderParent(null)}
                >
                  <Ionicons name="add" color={t.colors.accent} size={t.iconSize.action} />
                </TouchableOpacity> : null}
              </View>
            </View>
          }
          ListFooterComponent={<HomeComposerSpacer enabled precedingGap={0} testID="sidebar-home-composer-spacer" />}
        />
      </View>
      <View
        testID="sidebar-settings-footer"
        style={[
          styles.footer,
          { paddingBottom: Math.max(t.cardLayout.gap, bottomSafeAreaPadding) },
        ]}
      >
        <SidebarRow
          label={ROOT_SECTION_CONFIG.SettingsTab.title}
          icon={ROOT_SECTION_CONFIG.SettingsTab.icon}
          active={false}
          onPress={openSettings}
          styles={styles}
          t={t}
        />
      </View>
    </View>
    <SettingsModal visible={settingsVisible} onClose={closeSettings} />
    <NewFolderSheet
      visible={newFolderParent !== undefined}
      api={api}
      folders={folders}
      target={{ kind: 'create', parentProjectPageId: newFolderParent ?? null }}
      onClose={() => setNewFolderParent(undefined)}
      onSubmit={folderSettingsActions.createFolder}
    />
    </>
  );
}

function sectionTarget(section: ActiveSection) {
  return section.kind === 'project'
    ? { kind: 'page' as const, id: section.projectPageId }
    : { kind: 'view' as const, id: `daily:${section.date}` };
}

function SidebarSectionTitle({ testID, section, styles, t }: {
  testID: string;
  section: RootSectionKey;
  styles: ReturnType<typeof makeStyles>;
  t: DesignTokens;
}) {
  const config = ROOT_SECTION_CONFIG[section];
  return (
    <View testID={testID} style={styles.sectionTitle}>
      <Ionicons
        testID={`${testID}-icon`}
        name={config.icon}
        color={t.colors.textSecondary}
        size={t.iconSize.standard}
      />
      <Text style={styles.sectionLabel}>
        {config.title}
      </Text>
    </View>
  );
}

function SidebarRow({ label, icon, active, onPress, styles, t }: {
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  active: boolean;
  onPress: () => void;
  styles: ReturnType<typeof makeStyles>;
  t: DesignTokens;
}) {
  return (
    <AppGlassPressable
      style={active && styles.rowActive}
      contentStyle={styles.row}
      onPress={onPress}
    >
      <Ionicons name={icon} color={active ? t.colors.accent : t.colors.textMuted} size={t.iconSize.standard} />
      <Text style={[styles.rowLabel, active && styles.rowLabelActive]}>{label}</Text>
    </AppGlassPressable>
  );
}

function makeStyles(t: DesignTokens) {
  const planner = createPlannerVisualRoles(t);
  return StyleSheet.create({
    container: { flex: 1 },
    listFrame: { flex: 1 },
    listFrameWithoutHeader: { paddingTop: t.tabletShell.header.paddingVertical },
    listScroll: { flex: 1 },
    searchField: { flex: 1 },
    projects: { paddingHorizontal: planner.sidebar.contentInset },
    headerContent: { gap: planner.sidebar.sectionGap },
    dailyRow: { paddingHorizontal: planner.sidebar.contentInset },
    dateList: {
      paddingHorizontal: planner.sidebar.contentInset,
      gap: t.cardLayout.gap,
    },
    row: {
      flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.sm,
      minHeight: t.foundation.minHeight.row,
      paddingHorizontal: t.foundation.pageInset,
      paddingVertical: t.uiSpacing.xs,
      backgroundColor: 'transparent',
    },
    rowActive: { borderColor: t.colors.accent },
    rowLabel: { flex: 1, color: t.colors.textSecondary, fontSize: t.fontSize.body },
    rowLabelActive: { color: t.colors.textPrimary, fontWeight: '600' },
    iconAction: {
      minWidth: t.foundation.iconFrame.action,
      minHeight: t.foundation.iconFrame.action,
      alignItems: 'center',
      justifyContent: 'center',
    },
    starred: {
      paddingHorizontal: planner.sidebar.contentInset,
      gap: t.cardLayout.gap,
    },
    sectionHeader: {
      minHeight: t.foundation.minHeight.secondary,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: planner.sidebar.contentInset,
    },
    sectionTitle: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.uiSpacing.sm,
    },
    sectionLabel: {
      color: t.colors.textSecondary,
      ...t.foundation.typography.section,
    },
    footer: {
      backgroundColor: 'transparent',
      paddingTop: t.cardLayout.gap,
      paddingHorizontal: planner.sidebar.contentInset,
    },
  });
}
