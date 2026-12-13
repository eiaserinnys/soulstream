import { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { openPlannerSessionWorkspace } from '../../lib/planner-folder-workspace';
import { openFeedSessionCardWorkspace } from '../../lib/session-feed-card-workspace';
import { SessionFeedScreen } from '../../screens/SessionFeedScreen';
import { useTokens, type DesignTokens } from '../../theme';
import { RootSectionHeaderTitle } from '../navigation/RootSectionHeaderTitle';
import { TabletPaneHeader } from './TabletPaneHeader';
import { SearchScreen } from '../../screens/SearchScreen';
import { useSearchStore } from '../../store/searchStore';
import { useUIStore } from '../../store/uiStore';
import { useDuoBandOwnsPanelActions } from '../../navigation/duoSideBand';

/**
 * 태블릿 portrait·landscape가 공유하는 session feed chrome 구현.
 * 새 화면이 아니라 기존 두 adaptive surface의 header와 feed 진입 경계를 한 곳에서 소유한다.
 */
export function TabletSessionFeedPane({ width, onOpenSession }: {
  width?: number;
  onOpenSession?: (sessionId: string) => void;
} = {}) {
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const searchActive = useSearchStore((state) => state.tabletActive);
  const duo = useDuoBandOwnsPanelActions();
  const folderOverlayVisible = useUIStore((state) => state.folderOverlayVisible);
  // 검색대(TwoPaneWithDrawer·ThreePaneLayout)가 서는 일반 태블릿에서는 이 칸이 숨는다.
  const showSearch = searchActive && duo;

  return (
    <View style={[styles.container, width === undefined ? null : { width }]}>
      {!duo ? <TabletPaneHeader testID="tablet-feed-header">
        <View testID="tablet-feed-title" style={styles.title}>
          <RootSectionHeaderTitle section="FeedTab" />
        </View>
      </TabletPaneHeader> : null}
      <View style={styles.body}>
        {showSearch ? (
          <SearchScreen
            tablet
            reserveHomeComposerSpace
            onOpenSession={(sessionId, eventId, storyOpenRequestId) =>
              openPlannerSessionWorkspace(
                sessionId,
                eventId,
                storyOpenRequestId,
                'search',
              )
            }
          />
        ) : (
          <SessionFeedScreen
            active={!folderOverlayVisible}
            reserveHomeComposerSpace
            onOpenSession={onOpenSession ?? ((sessionId) => openFeedSessionCardWorkspace(sessionId))}
          />
        )}
      </View>
    </View>
  );
}

function makeStyles(t: DesignTokens) {
  return StyleSheet.create({
    container: { flex: 1, minWidth: 0, minHeight: 0 },
    title: { flex: 1 },
    body: { flex: 1 },
  });
}
