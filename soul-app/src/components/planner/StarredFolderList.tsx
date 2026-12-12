import { useTranslation } from 'react-i18next';
import { createContext, forwardRef, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  FlatList,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type CellRendererProps,
  type FlatListProps,
  type LayoutChangeEvent,
  type ScrollViewProps,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
} from 'react-native-reanimated';
import type { PlannerFolder } from '../../api/plannerTypes';
import {
  getStarredFolderMoveTarget,
  reconcileStarredFolderLayouts,
  type StarredFolderRowLayout,
} from '../../lib/starred-folder-order';
import { createPlannerVisualRoles, useTokens, type DesignTokens } from '../../theme';
import { GroupedGlassRow, GroupedGlassSheet } from './GroupedGlassSheet';
import { PlannerFolderRow, type PlannerFolderRowVariant } from './PlannerFolderRow';

type StarredFolderScroll = Pick<FlatListProps<PlannerFolder>,
  'testID' | 'style' | 'contentContainerStyle' | 'scrollEnabled' | 'refreshControl'> & { hidden: boolean };

const StarredFolderCellContext = createContext<{
  draggingId: string | null;
  onLayout: (pageId: string, event: LayoutChangeEvent) => void;
  onMountedChange: (pageId: string, mounted: boolean) => void;
} | null>(null);

const RAISED_CELL = { zIndex: 1 };

function StarredFolderCell({ cellKey, onLayout, style, item: _item, index: _index, ...props }: CellRendererProps<PlannerFolder>) {
  const { draggingId, onLayout: onRowLayout, onMountedChange } = useContext(StarredFolderCellContext)!;
  useEffect(() => {
    onMountedChange(cellKey, true);
    return () => onMountedChange(cellKey, false);
  }, [cellKey, onMountedChange]);
  return (
    <View
      {...props}
      style={[style, draggingId === cellKey ? RAISED_CELL : null]}
      onLayout={(event) => {
        onLayout?.(event);
        onRowLayout(cellKey, event);
      }}
    />
  );
}

const StarredFolderSheetScroll = forwardRef<ScrollView, ScrollViewProps & { sheetHidden: boolean }>(
  function StarredFolderSheetScroll({ children, sheetHidden, ...props }, ref) {
    return (
      <ScrollView {...props} ref={ref}>
        {sheetHidden ? null : <GroupedGlassSheet testID="starred-task-sheet">{children}</GroupedGlassSheet>}
      </ScrollView>
    );
  },
);

export function StarredFolderList({
  folders,
  loading,
  error,
  hasMore,
  onLoadMore,
  onRefresh,
  refreshRequired = false,
  onSelect,
  onLongPress,
  onMove,
  onDragStateChange,
  reordering = false,
  rowVariant,
  scroll,
}: {
  folders: readonly PlannerFolder[];
  loading: boolean;
  error: string | null;
  hasMore: boolean;
  onLoadMore: () => void;
  onRefresh?: () => void;
  refreshRequired?: boolean;
  onSelect?: (folder: PlannerFolder) => void;
  onLongPress?: (folder: PlannerFolder) => void;
  onMove?: (sourcePageId: string, beforePageId: string | null) => void;
  onDragStateChange?: (dragging: boolean) => void;
  reordering?: boolean;
  rowVariant?: PlannerFolderRowVariant;
  scroll?: StarredFolderScroll;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const pageIds = folders.map((folder) => folder.page.id);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [mountedIds, setMountedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [layoutState, setLayoutState] = useState<{
    listTop: number | null;
    layouts: Record<string, StarredFolderRowLayout>;
  }>({ listTop: null, layouts: {} });
  const rowLayouts = reconcileStarredFolderLayouts(
    pageIds,
    layoutState.layouts,
    layoutState.listTop,
    StyleSheet.hairlineWidth,
  );
  const orderedLayouts = pageIds
    .map((pageId) => rowLayouts[pageId])
    .filter((layout): layout is StarredFolderRowLayout => !!layout);
  const renderedRowsMeasured = folders.every((folder) => (
    rowLayouts[folder.page.id] || (scroll && !mountedIds.has(folder.page.id))
  ));

  const handleRowLayout = useCallback((pageId: string, event: LayoutChangeEvent) => {
    const { y: top, height } = event.nativeEvent.layout;
    setLayoutState((previous) => {
      const current = previous.layouts[pageId];
      const listTop = pageId === pageIds[0] ? top : previous.listTop;
      if (current?.top === top && current.height === height && previous.listTop === listTop) {
        return previous;
      }
      return {
        listTop,
        layouts: { ...previous.layouts, [pageId]: { pageId, top, height } },
      };
    });
  }, [pageIds]);

  const handleDrop = useCallback((sourcePageId: string, dropY: number, moved: boolean) => {
    const folder = folders.find((item) => item.page.id === sourcePageId);
    if (!folder) return;
    if (!moved) {
      onLongPress?.(folder);
      return;
    }
    const measured = folders.filter((item) => rowLayouts[item.page.id]);
    const unmeasuredNext = folders[folders.indexOf(measured[measured.length - 1]) + 1];
    const beforePageId = getStarredFolderMoveTarget(
      measured,
      folder.page.id,
      orderedLayouts,
      dropY,
    ) ?? unmeasuredNext?.page.id ?? null;
    onMove?.(folder.page.id, beforePageId);
  }, [onLongPress, onMove, orderedLayouts, rowLayouts, folders]);
  const handleDragStateChange = useCallback((active: boolean, pageId: string) => {
    setDraggingId(active ? pageId : null);
    onDragStateChange?.(active);
  }, [onDragStateChange]);
  const handleMountedChange = useCallback((pageId: string, mounted: boolean) => {
    setMountedIds((previous) => {
      const next = new Set(previous);
      if (mounted) next.add(pageId);
      else next.delete(pageId);
      return next;
    });
  }, []);

  const renderRow = (folder: PlannerFolder) => (
    onMove ? (
      <DraggableStarredFolderRow
        key={folder.page.id}
        folder={folder}
        top={rowLayouts[folder.page.id]?.top ?? 0}
        enabled={!reordering && !refreshRequired && renderedRowsMeasured && !!rowLayouts[folder.page.id]}
        onLayout={scroll ? undefined : (event) => handleRowLayout(folder.page.id, event)}
        onDrop={handleDrop}
        onDragStateChange={handleDragStateChange}
        onSelect={onSelect}
        rowVariant={rowVariant}
      />
    ) : (
      <PlannerFolderRow
        key={folder.page.id}
        folder={folder}
        variant={rowVariant}
        onPress={() => onSelect?.(folder)}
        onLongPress={() => onLongPress?.(folder)}
      />
    )
  );
  const stateRows = [
    folders.length === 0 && !loading ? (
      <View key="empty" style={styles.stateRow}><Text style={styles.empty}>{error ?? translate('app-shell:starredFolders.empty')}</Text></View>
    ) : null,
    !loading && refreshRequired && error && folders.length > 0 ? (
      <View key="refresh-error" testID="starred-refresh-error" style={styles.stateRow}>
        <Text style={styles.empty}>{error}</Text>
      </View>
    ) : null,
    hasMore || refreshRequired ? (
      <GroupedGlassRow
        key="more"
        testID="starred-load-more"
        onPress={refreshRequired ? onRefresh : onLoadMore}
        disabled={loading || reordering || draggingId !== null || (refreshRequired && !onRefresh)}
        style={styles.more}
      >
        <Text style={styles.moreText}>{translate(refreshRequired ? 'app-planner:row.refreshList' : 'cards:showMore')}</Text>
      </GroupedGlassRow>
    ) : null,
  ];

  if (!scroll) {
    return (
      <GroupedGlassSheet testID="starred-task-sheet">
        {folders.map(renderRow)}
        {stateRows}
      </GroupedGlassSheet>
    );
  }
  const { hidden, ...scrollProps } = scroll;
  return (
    <StarredFolderCellContext.Provider value={{ draggingId, onLayout: handleRowLayout, onMountedChange: handleMountedChange }}>
      <FlatList
        {...scrollProps}
        data={folders}
        keyExtractor={(folder) => folder.page.id}
        initialNumToRender={20}
        CellRendererComponent={StarredFolderCell}
        renderScrollComponent={(props) => <StarredFolderSheetScroll {...props} sheetHidden={hidden} />}
        renderItem={({ item }) => renderRow(item)}
        ListFooterComponent={stateRows.some(Boolean)
          ? <GroupedGlassSheet surface="inherited">{stateRows}</GroupedGlassSheet>
          : null}
      />
    </StarredFolderCellContext.Provider>
  );
}

function DraggableStarredFolderRow({
  folder,
  top,
  enabled,
  onLayout,
  onDrop,
  onDragStateChange,
  onSelect,
  rowVariant,
}: {
  folder: PlannerFolder;
  top: number;
  enabled: boolean;
  onLayout?: (event: LayoutChangeEvent) => void;
  onDrop: (sourcePageId: string, dropY: number, moved: boolean) => void;
  onDragStateChange: (dragging: boolean, pageId: string) => void;
  onSelect?: (folder: PlannerFolder) => void;
  rowVariant?: PlannerFolderRowVariant;
}) {
  const translationY = useSharedValue(0);
  const touchStartY = useSharedValue(0);
  const dragging = useSharedValue(false);
  const moved = useSharedValue(false);
  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: translationY.value }],
    opacity: dragging.value ? 0.86 : 1,
    zIndex: dragging.value ? 1 : 0,
    elevation: dragging.value ? 4 : 0,
  }));
  const gesture = useMemo(() => Gesture.Pan()
    .enabled(enabled)
    .activateAfterLongPress(350)
    .onStart((event) => {
      dragging.value = true;
      translationY.value = 0;
      touchStartY.value = event.y;
      moved.value = false;
      runOnJS(onDragStateChange)(true, folder.page.id);
    })
    .onUpdate((event) => {
      translationY.value = event.translationY;
      if (Math.abs(event.translationY) > 8) moved.value = true;
    })
    .onEnd((event) => {
      const dropY = top + touchStartY.value + event.translationY;
      runOnJS(onDrop)(folder.page.id, dropY, moved.value);
    })
    .onFinalize(() => {
      dragging.value = false;
      translationY.value = 0;
      runOnJS(onDragStateChange)(false, folder.page.id);
  }), [enabled, onDragStateChange, onDrop, folder, top, translationY, touchStartY, dragging, moved]);

  return (
    <Animated.View
      testID={`starred-draggable-task-row-${folder.page.id}`}
      onLayout={onLayout}
      style={animatedStyle}
    >
      <GestureDetector gesture={gesture}>
        <View collapsable={false}>
          <PlannerFolderRow folder={folder} variant={rowVariant} onPress={() => onSelect?.(folder)} />
        </View>
      </GestureDetector>
    </Animated.View>
  );
}

function makeStyles(t: DesignTokens) {
  const planner = createPlannerVisualRoles(t);
  return StyleSheet.create({
    stateRow: {
      minHeight: planner.minHeight.row,
      justifyContent: 'center',
      paddingHorizontal: t.cardLayout.padding,
    },
    empty: { color: t.colors.textPlaceholder, ...planner.typography.meta },
    more: {
      minWidth: planner.actionColumn,
      minHeight: planner.minHeight.row,
      justifyContent: 'center',
      paddingHorizontal: t.cardLayout.padding,
    },
    moreText: { color: t.colors.accent, ...planner.typography.label },
  });
}
