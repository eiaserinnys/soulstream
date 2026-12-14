import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text } from 'react-native';
import { useSearchStore } from '../../store/searchStore';
import { useUIStore } from '../../store/uiStore';
import { useTokens, type DesignTokens } from '../../theme';
import { CompactTouchTarget } from '../CompactTouchTarget';
import { GlassSurface } from '../GlassSurface';
import { ChatPane } from '../split/ChatPane';
import { SearchMatchSheet } from './SearchMatchSheet';
import type {
  SessionSearchMatch,
  SessionSearchRow,
} from '../../../../packages/search-contract/src/session_search_rows';

/** 표적에 도착했으니 이 대화의 초점을 놓는다. 「최신으로」를 누른 뒤 같은 표적으로 다시 앵커하지 않게 한다. */
function clearConversationFocus(sessionId: string, eventId: number) {
  useSearchStore.setState((state) => {
    if (state.conversation === null) return state;
    if (state.conversation.sessionId !== sessionId) return state;
    if (state.conversation.focusEventId !== eventId) return state;
    return { conversation: { ...state.conversation, focusEventId: null } };
  });
}

/** 검색대 오른쪽 칸에 열린 대화. 머리에 「근거 n/m」과 일치 시트를 둔다. */
export function SearchDeskConversation({
  sessionId,
  row,
  focusEventId,
  storyOpenRequestId,
  onOpenMatch,
}: {
  sessionId: string;
  row: SessionSearchRow | undefined;
  focusEventId: number | null;
  storyOpenRequestId: number | null;
  onOpenMatch(sessionId: string, match: SessionSearchMatch | null): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const [sheetVisible, setSheetVisible] = useState(false);
  const query = useSearchStore((state) => state.query);
  const exploration = useSearchStore((state) => state.searchExploration);
  const overlayVisible = useUIStore((state) => state.folderOverlayVisible);
  const overlaySessionId = useUIStore((state) => state.activeSessionId);
  const matches = row?.matches ?? [];
  const context = exploration?.context ?? null;
  const contextRow = context === null ? undefined : context.rows[context.rowIndex];
  const rawIndex = contextRow?.session_id === sessionId
    ? context?.matchIndex ?? 0
    : 0;
  const selectedIndex = Math.min(
    Math.max(rawIndex, 0),
    Math.max(matches.length - 1, 0),
  );
  const evidenceLabel = translate('admin:search.bandMatchPosition', {
    current: String(selectedIndex + 1),
    total: String(matches.length),
  });
  const sameSessionOverlay = overlayVisible && overlaySessionId === sessionId;

  return (
    <>
      <ChatPane
        active={!overlayVisible}
        sessionId={sessionId}
        focusEventId={focusEventId}
        storyOpenRequestId={storyOpenRequestId}
        onFocusEventHandled={clearConversationFocus}
        onClose={useSearchStore.getState().closeSearchConversation}
        ownsSessionConnection={!sameSessionOverlay}
        titleLines={2}
        headerActions={matches.length > 1 ? (
          <CompactTouchTarget
            testID="search-desk-evidence"
            frameStyle={styles.evidenceFrame}
            accessibilityRole="button"
            accessibilityLabel={evidenceLabel}
            onPress={() => setSheetVisible(true)}
          >
            <GlassSurface
              role="chrome"
              testID="search-desk-evidence-surface"
              cornerRadius={t.foundation.radius.capsule}
              style={styles.evidencePill}
            >
              <Text numberOfLines={1} style={styles.evidenceText}>
                {evidenceLabel}
              </Text>
            </GlassSurface>
          </CompactTouchTarget>
        ) : null}
      />
      <SearchMatchSheet
        visible={sheetVisible}
        matches={matches}
        selectedIndex={selectedIndex}
        query={query}
        closeButtonWidth="content"
        onSelect={(index) => {
          setSheetVisible(false);
          const match = matches[index];
          if (match !== undefined) onOpenMatch(sessionId, match);
        }}
        onClose={() => setSheetVisible(false)}
      />
    </>
  );
}

function makeStyles(t: DesignTokens) {
  return StyleSheet.create({
    evidenceFrame: {
      paddingHorizontal: (t.hitTarget.min - t.foundation.iconFrame.compact) / 2,
    },
    evidencePill: {
      height: t.foundation.iconFrame.compact,
      justifyContent: 'center',
      paddingHorizontal: t.spacing.sm,
      borderRadius: t.foundation.radius.capsule,
    },
    evidenceText: {
      color: t.colors.textPrimary,
      ...t.foundation.typography.label,
      fontVariant: ['tabular-nums'],
    },
  });
}
