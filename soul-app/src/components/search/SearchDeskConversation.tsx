import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text } from 'react-native';
import { useSearchStore } from '../../store/searchStore';
import { useUIStore } from '../../store/uiStore';
import { useTokens, type DesignTokens } from '../../theme';
import { GlassButton } from '../GlassSurface';
import { ChatPane } from '../split/ChatPane';
import { SearchMatchSheet } from './SearchMatchSheet';
import type {
  SessionSearchMatch,
  SessionSearchRow,
} from '../../../../packages/search-contract/src/session_search_rows';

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
        onClose={useSearchStore.getState().closeSearchConversation}
        ownsSessionConnection={!sameSessionOverlay}
        compactHeader
        headerActions={matches.length > 1 ? (
          <GlassButton
            size="compact"
            variant="secondary"
            testID="search-desk-evidence"
            accessibilityLabel={evidenceLabel}
            onPress={() => setSheetVisible(true)}
          >
            <Text numberOfLines={1} style={styles.evidenceText}>
              {evidenceLabel}
            </Text>
          </GlassButton>
        ) : null}
      />
      <SearchMatchSheet
        visible={sheetVisible}
        matches={matches}
        selectedIndex={selectedIndex}
        query={query}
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
    evidenceText: {
      color: t.colors.textPrimary,
      ...t.foundation.typography.label,
      fontVariant: ['tabular-nums'],
    },
  });
}
