import { useTranslation } from 'react-i18next';
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FolderWorkspace } from '../planner/FolderWorkspace';
import { createApiClient } from '../../api/client';
import { useSettingsStore } from '../../store/settingsStore';
import { useSessionStore } from '../../store/sessionStore';
import { useUIStore } from '../../store/uiStore';
import { createSurfaceRoles, useTokens, type DesignTokens } from '../../theme';
import { LiquidGlassButton } from '../LiquidGlassButton';
import { AppGlassCard } from '../AppGlassCard';
import { RootSectionHeaderTitle } from '../navigation/RootSectionHeaderTitle';
import { PanelHeaderButton, PanelHeaderGroup, TabletPaneHeader } from './TabletPaneHeader';
import { SessionSearchField } from '../search/SessionSearchField';
import { useSearchStore } from '../../store/searchStore';
import { countActiveSearchFilters } from '../../../../packages/search-contract/src/search_model';
import { SettingsSegmentedControl } from '../settings/SettingsSegmentedControl';
import { CardBoardHeaderActions, CardBoardWorkspace, type CardBoardWorkspaceHandle } from '../planner/CardBoardWorkspace';
import { useAuthScopeGeneration } from '../../lib/auth-scope';
import { useCardDisplay } from '../../hooks/useCardDisplay';
import { TabletPersistentEntry } from '../../navigation/TabletPersistentEntry';
import { GroupedGlassRow, GroupedGlassSheet } from '../planner/GroupedGlassSheet';
import { useDuoBandOwnsPanelActions } from '../../navigation/duoSideBand';
import { ROOT_SECTION_CONFIG } from '../../navigation/rootSectionConfig';
import {
  createTabletHeaderSlot,
  TabletHeaderSlotContext,
  TabletHeaderSlotOutlet,
  useTabletHeaderSlotFilled,
} from './tabletHeaderSlot';

/** 이 폭 미만이면 보드 헤더 액션을 오버플로 메뉴로 접는다. */
export const MAIN_LIST_HEADER_OVERFLOW_MAX_WIDTH = 440;

export type MainListPaneHandle = { openCreate(): void; openExpanded(): void };

export const MainListPane = forwardRef<MainListPaneHandle, {
  onMenuPress?: () => void;
  topInsetPadding?: boolean;
  showSearch?: boolean;
  paneWidth?: number;
  ownsFolderHeader?: boolean;
}>(function MainListPane({
  onMenuPress,
  topInsetPadding = false,
  showSearch = false,
  paneWidth,
  ownsFolderHeader = false,
}, ref) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const c = t.colors;
  const styles = useMemo(() => makeStyles(t), [t]);
  const boardRef = useRef<CardBoardWorkspaceHandle>(null);
  const [boardRefreshing, setBoardRefreshing] = useState(false);
  useImperativeHandle(ref, () => ({
    openCreate: () => boardRef.current?.openCreate(),
    openExpanded: () => boardRef.current?.openExpanded(),
  }), []);
  const duo = useDuoBandOwnsPanelActions();
  const ownedFolderHeaderSlot = useMemo(() => createTabletHeaderSlot(), []);
  const folderHeaderSlot = ownsFolderHeader && !duo ? ownedFolderHeaderSlot : null;
  const folderHeaderFilled = useTabletHeaderSlotFilled(folderHeaderSlot);
  const insets = useSafeAreaInsets();
  const activeSection = useUIStore((state) => state.activeSection);
  const effectiveShowSearch = !duo && showSearch && activeSection.kind !== 'daily';
  const views = useUIStore(state => state.mainPaneViews);
  const setMainPaneView = useUIStore(state => state.setMainPaneView);
  const scope = useAuthScopeGeneration();
  const displayOwner = `${scope}:${activeSection.kind === 'project' ? activeSection.folderId : 'global'}`;
  const viewKey = activeSection.kind === 'project' ? activeSection.folderId : 'global';
  const view = activeSection.kind === 'daily' ? 'board' : views[viewKey] ?? 'existing';
  const [visited, setVisited] = useState<Record<string, boolean>>(() => ({
    global: true,
    ...Object.fromEntries(Object.entries(views).filter(([, view]) => view === 'board').map(([key]) => [key, true])),
  }));
  const setView = (value: 'existing' | 'board') => { setMainPaneView(viewKey, value); if (value === 'board') setVisited((old) => ({ ...old, [viewKey]: true })); };
  useEffect(() => { if (view === 'board') setVisited(old => old[viewKey] ? old : { ...old, [viewKey]: true }); }, [view, viewKey]);
  const folderId = activeSection.kind === 'project' ? activeSection.folderId : undefined;
  const cardDisplay = useCardDisplay(folderId);
  const compactHeader = !duo && paneWidth !== undefined && paneWidth < MAIN_LIST_HEADER_OVERFLOW_MAX_WIDTH;
  const [overflowOpen, setOverflowOpen] = useState(false);
  const setActiveSection = useUIStore((state) => state.setActiveSection);
  const folders = useSessionStore((state) => state.catalog.folders);
  const serverUrl = useSettingsStore((state) => state.serverUrl);
  const api = useMemo(() => serverUrl ? createApiClient(serverUrl) : null, [serverUrl]);
  const searchQuery = useSearchStore((state) => state.query);
  const searchScope = useSearchStore((state) => state.scope);
  const searchFilters = useSearchStore((state) => state.filters);
  const searchFocusRequestId = useSearchStore((state) => state.focusRequestId);
  const searchInputRef = useRef<TextInput>(null);
  const title = activeSection.kind === 'daily'
    ? translate('folders:sections.cards')
    : folders.find((folder) => folder.id === activeSection.folderId)?.name ?? translate('app-shell:rootSectionConfig.projects');
  useEffect(() => {
    if (effectiveShowSearch && searchFocusRequestId > 0) {
      requestAnimationFrame(() => searchInputRef.current?.focus());
    }
  }, [searchFocusRequestId, effectiveShowSearch]);
  return (
    <View style={styles.container}>
      {!duo ? <TabletPaneHeader
        testID="tablet-main-header"
        twoLine={folderHeaderFilled && !effectiveShowSearch ? {
          leading: onMenuPress ? (
          <PanelHeaderButton
            icon="menu"
            onPress={onMenuPress}
            accessibilityLabel={translate('app-shell:appContextMenu.menu')}
          />
        ) : null,
          actions: <PanelHeaderGroup>
        <TabletHeaderSlotOutlet slot={folderHeaderSlot} render={(folderHeader) => folderHeader?.actions} />
        {view === 'board' && !effectiveShowSearch ? <CardBoardHeaderActions cardDisplay={cardDisplay} refreshing={boardRefreshing}
          panelHeader slotTestID="tablet-board-header-refresh-slot" compact={compactHeader} overflowOpen={overflowOpen}
          onToggleOverflow={() => setOverflowOpen(open => !open)} onCreate={() => boardRef.current?.openCreate()} onExpand={() => boardRef.current?.openExpanded()} /> : null}
        <TabletPersistentEntry panelHeader />
        </PanelHeaderGroup>,
          title: <TabletHeaderSlotOutlet slot={folderHeaderSlot} render={(folderHeader) => folderHeader ? <View testID="tablet-main-title">{folderHeader.title}</View> : null} />,
        } : undefined}
        style={[topInsetPadding && {
          paddingTop: t.tabletShell.header.paddingVertical + insets.top,
          minHeight: t.tabletShell.header.minHeight + insets.top,
        }]}
      >
        {onMenuPress ? (
          <LiquidGlassButton
            iconOnly
            borderRadius={t.foundation.radius.capsule}
            onPress={onMenuPress}
            accessibilityLabel={translate('app-shell:appContextMenu.menu')}
            contentStyle={styles.headerAction}
          >
            <Ionicons name="menu" color={t.colors.textPrimary} size={t.iconSize.navigation} />
          </LiquidGlassButton>
        ) : null}
        <View testID="tablet-main-title" style={styles.title}>
          {effectiveShowSearch ? (
            <SessionSearchField
              ref={searchInputRef}
              compact
              value={searchQuery}
              filterCount={countActiveSearchFilters(searchFilters, searchScope)}
              autoFocus={false}
              onFocus={useSearchStore.getState().openTabletSearch}
              onChangeText={(query) => {
                useSearchStore.getState().openTabletSearch();
                useSearchStore.getState().setQuery(query);
              }}
            />
          ) : (
            <TabletHeaderSlotOutlet slot={folderHeaderSlot} render={(folderHeader) => folderHeader ? (
              <View style={styles.folderTitle}>
                <View testID="tablet-main-folder-icon" style={styles.folderIcon}>
                  <Ionicons
                    name={ROOT_SECTION_CONFIG.ProjectTab.icon}
                    color={t.colors.textPrimary}
                    size={t.foundation.typography.navigation.fontSize}
                  />
                </View>
                {folderHeader.title}
              </View>
            ) : (
              <RootSectionHeaderTitle
                section={activeSection.kind === 'daily' ? 'DailyTab' : 'ProjectTab'}
                title={title}
              />
            )} />
          )}
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.sm }}>
        <TabletHeaderSlotOutlet slot={folderHeaderSlot} render={(folderHeader) => folderHeader?.actions} />
        {view === 'board' && !effectiveShowSearch ? <CardBoardHeaderActions cardDisplay={cardDisplay} refreshing={boardRefreshing}
          slotTestID="tablet-board-header-refresh-slot" compact={compactHeader} overflowOpen={overflowOpen}
          onToggleOverflow={() => setOverflowOpen(open => !open)} onCreate={() => boardRef.current?.openCreate()} onExpand={() => boardRef.current?.openExpanded()} /> : null}
        <TabletPersistentEntry />
        </View>
      </TabletPaneHeader> : null}
      {!duo && activeSection.kind === 'project' ? <View style={{ paddingHorizontal: t.tabletShell.header.paddingHorizontal, paddingBottom: t.uiSpacing.sm }}>
        <SettingsSegmentedControl<'existing' | 'board'> id="tablet-card-view" value={view} onChange={setView}
          options={[
            { value: 'existing', label: translate('app-shell:tabletCardView.existing') },
            { value: 'board', label: translate('app-shell:tabletCardView.board') },
          ]} />
      </View> : null}
      <View style={styles.body}>
        {visited[viewKey] ? <View style={{ flex: 1, display: view === 'board' ? 'flex' : 'none' }}>
          <CardBoardWorkspace ref={boardRef} externalHeader={!effectiveShowSearch} key={displayOwner} api={api} folderId={activeSection.kind === 'project' ? activeSection.folderId : undefined}
            title={effectiveShowSearch ? title : undefined}
            cardDisplay={cardDisplay} reserveHomeComposerSpace onAutoRefreshChange={duo ? undefined : setBoardRefreshing} onOpen={(id) => useUIStore.getState().openCardOverlay(id)} />
        </View> : null}
        {view === 'existing' && activeSection.kind === 'project' ? (
          <TabletHeaderSlotContext.Provider value={folderHeaderSlot}>
            <FolderWorkspace
              api={api}
              folderId={activeSection.folderId}
              folderPageId={activeSection.projectPageId}
              cardDisplay={cardDisplay}
              onOpenFolder={(folderId, projectPageId) => setActiveSection({
                kind: 'project', folderId, projectPageId,
              })}
            />
          </TabletHeaderSlotContext.Provider>
        ) : null}
      </View>
      {compactHeader && overflowOpen ? (
        <>
          <Pressable
            testID="board-header-overflow-backdrop"
            accessibilityRole="button"
            accessibilityLabel={translate('app-shell:tabletCardView.closeBoardMenu')}
            onPress={() => setOverflowOpen(false)}
            style={[
              StyleSheet.absoluteFill,
              { minWidth: t.hitTarget.min, minHeight: t.hitTarget.min, zIndex: 19 },
            ]}
          />
          <View style={{
            position: 'absolute',
            top: (topInsetPadding ? insets.top : 0) + t.tabletShell.header.minHeight,
            right: t.tabletShell.header.paddingHorizontal,
            minWidth: 200,
            zIndex: 20,
          }}>
          <AppGlassCard
            role="modal"
            cornerRadius={t.foundation.radius.root}
            testID="board-header-overflow-menu"
            style={{ overflow: 'hidden' }}
          >
          <GroupedGlassSheet
            surface="inherited"
            style={{ backgroundColor: createSurfaceRoles(t).modal.fallbackColor }}
          >
            <GroupedGlassRow
              compact
              style={{ justifyContent: 'flex-start', paddingHorizontal: t.uiSpacing.md }}
              testID="board-header-overflow-create"
              accessibilityLabel={translate('app-shell:phoneCardHome.addDraftCard')}
              onPress={() => {
                setOverflowOpen(false);
                boardRef.current?.openCreate();
              }}
            >
              <View style={{ alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.sm }}>
                <Ionicons name="add-outline" size={t.iconSize.standard} color={c.textPrimary} />
                <Text style={[t.foundation.typography.body, { color: c.textPrimary }]}>{translate('app-shell:phoneCardHome.addDraftCard')}</Text>
              </View>
            </GroupedGlassRow>
            <GroupedGlassRow
              compact
              style={{ justifyContent: 'flex-start', paddingHorizontal: t.uiSpacing.md }}
              testID="board-header-overflow-hide-done"
              accessibilityLabel={translate('cards:hideCompletedAndCancelled')}
              selected={!cardDisplay.includeCompleted}
              onPress={() => {
                setOverflowOpen(false);
                cardDisplay.onChange(!cardDisplay.includeCompleted);
              }}
            >
              <View style={{ alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.sm }}>
                <Ionicons
                  name={!cardDisplay.includeCompleted ? 'eye-off-outline' : 'eye-outline'}
                  size={t.iconSize.standard}
                  color={!cardDisplay.includeCompleted ? c.accent : c.textPrimary}
                />
                <Text style={[t.foundation.typography.body, { color: !cardDisplay.includeCompleted ? c.accent : c.textPrimary }]}>{translate('cards:hideCompletedAndCancelled')}</Text>
              </View>
            </GroupedGlassRow>
              <GroupedGlassRow
                compact
                style={{ justifyContent: 'flex-start', paddingHorizontal: t.uiSpacing.md }}
                testID="board-header-overflow-expand"
                accessibilityLabel={translate('cards:expandBoard')}
                onPress={() => {
                  setOverflowOpen(false);
                  boardRef.current?.openExpanded();
                }}
              >
                <View style={{ alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.sm }}>
                  <Ionicons name="expand-outline" size={t.iconSize.standard} color={c.textPrimary} />
                  <Text style={[t.foundation.typography.body, { color: c.textPrimary }]}>{translate('cards:expandBoard')}</Text>
                </View>
              </GroupedGlassRow>
          </GroupedGlassSheet>
          </AppGlassCard>
        </View>
        </>
      ) : null}
    </View>
  );
});

function makeStyles(t: DesignTokens) {
  return StyleSheet.create({
    container: { flex: 1 },
    title: { flex: 1, flexShrink: 1 },
    folderTitle: { flex: 1, flexDirection: 'row', alignItems: 'flex-start', gap: t.spacing.sm },
    folderIcon: { height: t.hitTarget.min, justifyContent: 'center' },
    headerAction: {
      minWidth: t.hitTarget.min,
      minHeight: t.hitTarget.min,
    },
    body: { flex: 1 },
  });
}
