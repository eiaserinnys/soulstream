import { useMemo, useState } from 'react';
import { Platform, View, StyleSheet, useWindowDimensions, type ViewStyle } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useUIStore } from '../../store/uiStore';
import { SidebarPane } from './SidebarPane';
import { MainListPane } from './MainListPane';
import { Splitter } from './Splitter';
import { FolderWorkspaceReadOverlay } from '../planner/FolderWorkspaceReadOverlay';
import { useTokens, type DesignTokens } from '../../theme';
import { createSurfaceRoles } from '../../theme/surfaceRoles';
import { SplitPanelSurface } from './SplitPanelSurface';
import { TabletSafeAreaFrame } from './TabletSafeAreaFrame';
import { TabletSessionFeedPane } from './TabletSessionFeedPane';
import { TabletHomeComposerHost } from './TabletHomeComposerHost';
import { SearchDesk } from '../search/SearchDesk';
import { useSearchStore } from '../../store/searchStore';
import {
  clampThreePaneLeftDrag,
  clampThreePaneMiddleDrag,
  resolveThreePaneWidths,
} from './paneWidths';

/**
 * 가로 태블릿용 3-pane 레이아웃.
 *
 *   ┌──────────┬─┬───────────┬─┬────────────────┐
 *   │ Sidebar  │║│ Planner   │║│   Sessions     │
 *   │ (좌 내비)│║│ (중앙)    │║│   (우측, flex) │
 *   └──────────┴─┴───────────┴─┴────────────────┘
 *
 * - 좌측·중앙은 paneLeftWidth / paneMiddleWidth (uiStore에 persist)
 * - 우측은 phone 피드와 같은 세션 분류 화면을 렌더한다.
 * - 채팅은 업무 선택 시 FolderWorkspaceReadOverlay 안에서 열리고,
 *   검색하는 동안에는 검색대(SearchDesk) 오른쪽 칸에서도 열린다.
 * - 각 칸은 최소 폭을 지키고, 오른쪽 피드에 남은 폭을 배분한다.
 */
export function ThreePaneLayout() {
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const { width: windowWidth } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  // 화면 폭·안전 영역이 바뀌면 이전 프레임 측정값을 쓰지 않는다.
  const layoutKey = `${windowWidth}:${insets.left}:${insets.right}`;
  const [measuredRow, setMeasuredRow] = useState<{ width: number; key: string } | null>(null);
  const measuredRowWidth = measuredRow?.key === layoutKey ? measuredRow.width : null;

  const paneLeftWidth = useUIStore((s) => s.paneLeftWidth);
  const paneMiddleWidth = useUIStore((s) => s.paneMiddleWidth);
  const folderOverlayVisible = useUIStore((s) => s.folderOverlayVisible);
  const setThreePaneWidths = useUIStore((s) => s.setThreePaneWidths);
  const rowWidth = measuredRowWidth
    ?? windowWidth - insets.left - insets.right - 2 * t.tabletShell.outerInset;
  const paneWidths = resolveThreePaneWidths({
    rowWidth,
    panelGap: t.tabletShell.panelGap,
    paneLeftWidth,
    paneMiddleWidth,
  });
  const deskActive = useSearchStore((state) => state.tabletActive);

  return (
    <SafeAreaView style={styles.container} edges={['left', 'right']}>
      <TabletSafeAreaFrame>
        <View
          pointerEvents={folderOverlayVisible ? 'none' : 'auto'}
          style={styles.row}
          onLayout={({ nativeEvent }) => setMeasuredRow({
            width: nativeEvent.layout.width,
            key: layoutKey,
          })}
        >
          <View
            testID="search-desk-origin"
            pointerEvents={deskActive ? 'none' : 'auto'}
            accessibilityElementsHidden={deskActive}
            importantForAccessibility={deskActive ? 'no-hide-descendants' : 'auto'}
            style={deskActive
              ? [StyleSheet.absoluteFill, styles.content, styles.hiddenContent]
              : styles.content}
          >
            <SplitPanelSurface testID="split-panel-sidebar" style={[styles.pane, { width: paneWidths.left }]}>
              <SidebarPane showSearch />
            </SplitPanelSurface>
            <Splitter
              initialWidth={paneWidths.left}
              onWidthChange={(width) => setThreePaneWidths(
                clampThreePaneLeftDrag(width, {
                  rowWidth,
                  panelGap: t.tabletShell.panelGap,
                  middle: paneWidths.middle,
                }),
                paneWidths.middle,
              )}
            />
            <SplitPanelSurface testID="split-panel-main" style={[styles.pane, { width: paneWidths.middle }]}>
              <MainListPane paneWidth={paneWidths.middle} ownsFolderHeader />
            </SplitPanelSurface>
            <Splitter
              initialWidth={paneWidths.middle}
              onWidthChange={(width) => setThreePaneWidths(
                paneWidths.left,
                clampThreePaneMiddleDrag(width, {
                  rowWidth,
                  panelGap: t.tabletShell.panelGap,
                  left: paneWidths.left,
                }),
              )}
            />
            <SplitPanelSurface testID="split-panel-session" style={[styles.pane, { flex: 1 }]}>
              <TabletSessionFeedPane />
            </SplitPanelSurface>
          </View>
          {deskActive ? <SearchDesk rowWidth={rowWidth} /> : null}
        </View>
        <View
          testID="search-desk-composer"
          pointerEvents={deskActive ? 'none' : 'box-none'}
          accessibilityElementsHidden={deskActive}
          importantForAccessibility={deskActive ? 'no-hide-descendants' : 'auto'}
          style={[StyleSheet.absoluteFill, deskActive ? styles.hiddenContent : null]}
        >
          <TabletHomeComposerHost />
        </View>
        <FolderWorkspaceReadOverlay />
      </TabletSafeAreaFrame>
    </SafeAreaView>
  );
}

function makeStyles(t: DesignTokens) {
  const roles = createSurfaceRoles(t);
  return StyleSheet.create({
    container: { flex: 1, ...roles.canvas.tokenStyle },
    row: {
      flex: 1,
      flexDirection: 'row',
      isolation: 'isolate',
      zIndex: 0,
    },
    pane: { height: '100%' },
    content: { flex: 1, flexDirection: 'row' },
    hiddenContent: Platform.OS === 'web'
      ? ({ visibility: 'hidden' } as ViewStyle)
      : ({ opacity: 0 } as ViewStyle),
  });
}
