import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import { useTokens, type DesignTokens } from '../../theme';
import { GlassButton, GLASS_BUTTON_BORDER_WIDTH } from '../GlassSurface';
import { PanelHeaderButton } from '../split/TabletPaneHeader';
import { SearchMatchSheet } from './SearchMatchSheet';
import {
  canMoveSearchSession,
  moveSearchSession,
} from '../../../../packages/search-contract/src/search_result_context';
import { resolveSearchChatFocus } from '../../../../packages/search-contract/src/search_focus';
import type { SearchResultContext } from '../../../../packages/search-contract/src/search_result_context';
import {
  createSearchStoryOpenRequestId,
  openSearchMatch,
  type SearchOpenSession,
} from '../../lib/searchOpen';
import { useSearchStore } from '../../store/searchStore';

interface SearchResultBandProps {
  sessionId: string;
  onBackToList(): void;
  onOpenSession: SearchOpenSession;
}

/**
 * 검색으로 연 대화 위에 한 줄로 붙는 결과 띠. 이 화면 세션이 탐색의 지금 세션이고
 * 같은 검색의 결과 목록 안에 있을 때만 그린다.
 */
export function SearchResultBand({
  sessionId,
  onBackToList,
  onOpenSession,
}: SearchResultBandProps) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const exploration = useSearchStore((state) => state.searchExploration);
  const endSearchExploration = useSearchStore((state) => state.endSearchExploration);
  const clearArrival = useSearchStore((state) => state.clearArrival);
  const setArrival = useSearchStore((state) => state.setArrival);
  const [evidenceVisible, setEvidenceVisible] = useState(false);
  const [bandWidth, setBandWidth] = useState<number | null>(null);
  const [measured, setMeasured] = useState<Record<string, number>>({});

  const measure = useCallback((key: string) => (event: LayoutChangeEvent) => {
    const width = event.nativeEvent.layout.width;
    setMeasured((previous) => {
      const current = previous[key];
      return current !== undefined && Math.abs(current - width) < 0.5
        ? previous
        : { ...previous, [key]: width };
    });
  }, []);
  const handleBandLayout = useCallback((event: LayoutChangeEvent) => {
    const width = event.nativeEvent.layout.width;
    setBandWidth((previous) =>
      previous !== null && Math.abs(previous - width) < 0.5 ? previous : width);
  }, []);

  const context = exploration?.context ?? null;
  const row = context === null
    ? undefined
    : context.rows[context.rowIndex];
  const currentMatch = row?.matches[
    Math.min(Math.max(context?.matchIndex ?? 0, 0), Math.max((row?.matches.length ?? 1) - 1, 0))
  ];

  const fullPositionPlaceholder = translate('admin:search.bandSessionPosition', {
    current: '0'.repeat(digitCount(context?.rows.length ?? 1)),
    total: '0'.repeat(digitCount(context?.rows.length ?? 1)),
  });
  const maxMatchCount = (context?.rows ?? []).reduce(
    (max, candidate) => Math.max(max, candidate.matches.length),
    1,
  );
  const fullEvidencePlaceholder = translate('admin:search.bandMatchPosition', {
    current: '0'.repeat(digitCount(maxMatchCount)),
    total: '0'.repeat(digitCount(maxMatchCount)),
  });

  const textButtonExtra =
    t.spacing.md * 2 + GLASS_BUTTON_BORDER_WIDTH * 2;
  const slotFor = (textWidth: number | undefined) =>
    textWidth === undefined
      ? undefined
      : Math.max(t.hitTarget.min, textWidth + textButtonExtra);
  const listWidth = measured.list;
  const fullPositionSlot = slotFor(measured.positionFull);
  const fullEvidenceSlot = slotFor(measured.evidenceFull);
  const compactPositionSlot = slotFor(measured.positionCompact);
  const compactEvidenceSlot = slotFor(measured.evidenceCompact);
  const iconWidth = t.hitTarget.min;

  const supportsEvidence = (context?.rows ?? []).some(
    (candidate) => candidate.matches.length > 1,
  );
  const contentWidth = bandWidth === null
    ? null
    : bandWidth - t.tabletShell.header.paddingHorizontal * 2;
  const fullNeeded = listWidth === undefined
    || fullPositionSlot === undefined
    || (supportsEvidence && fullEvidenceSlot === undefined)
    ? null
    : listWidth + iconWidth * 3 + fullPositionSlot
      + (supportsEvidence ? fullEvidenceSlot! : 0);
  const compact = fullNeeded !== null
    && contentWidth !== null
    && fullNeeded > contentWidth;

  const moveSession = useCallback((direction: 'previous' | 'next') => {
    if (exploration === null || context === null) return;
    if (!canMoveSearchSession(context, direction)) return;
    openSearchMatchInto(exploration, moveSearchSession(context, direction), onOpenSession);
  }, [context, exploration, onOpenSession]);

  const jumpToCurrentMatch = useCallback(() => {
    if (exploration === null || currentMatch === undefined) return;
    if (currentMatch.source === 'highlight' || currentMatch.source === 'story') {
      onOpenSession(sessionId, undefined, createSearchStoryOpenRequestId());
      return;
    }
    if (currentMatch.event_type === null) {
      onOpenSession(sessionId, currentMatch.event_id ?? undefined);
      return;
    }
    const focus = resolveSearchChatFocus(currentMatch.event_id, currentMatch.event_type);
    setArrival({
      sessionId,
      eventId: focus.eventId,
      eventType: currentMatch.event_type,
      query: exploration.query,
    });
  }, [currentMatch, exploration, onOpenSession, sessionId, setArrival]);

  const closeBand = useCallback(() => {
    setEvidenceVisible(false);
    endSearchExploration();
    clearArrival();
  }, [clearArrival, endSearchExploration]);

  const selectMatch = useCallback((matchIndex: number) => {
    if (exploration === null || context === null) return;
    const match = context.rows[context.rowIndex]?.matches[matchIndex];
    if (match === undefined) return;
    setEvidenceVisible(false);
    openSearchMatch({
      sessionId,
      match,
      rows: context.rows,
      query: exploration.query,
      flowId: exploration.flowId,
      context: { ...context, matchIndex },
    }, onOpenSession);
  }, [context, exploration, onOpenSession, sessionId]);

  if (exploration === null || context === null || row === undefined || row.session_id !== sessionId) {
    return null;
  }

  const matches = row.matches;
  const matchIndex = Math.min(Math.max(context.matchIndex, 0), Math.max(matches.length - 1, 0));
  const canJumpToMatch = currentMatch !== undefined && (
    currentMatch.source === 'highlight'
    || currentMatch.source === 'story'
    || currentMatch.event_id !== null
  );
  const sessionTotal = context.rows.length;
  const sessionPosition = context.rowIndex + 1;
  const fullPositionLabel = translate('admin:search.bandSessionPosition', {
    current: String(sessionPosition),
    total: String(sessionTotal),
  });
  const compactPositionLabel = `${sessionPosition}/${sessionTotal}`;
  const fullEvidenceLabel = translate('admin:search.bandMatchPosition', {
    current: String(matchIndex + 1),
    total: String(matches.length),
  });
  const compactEvidenceLabel = `${matchIndex + 1}/${matches.length}`;
  const positionSlot = compact ? compactPositionSlot : fullPositionSlot;
  const evidenceSlot = compact ? compactEvidenceSlot : fullEvidenceSlot;

  return (
    <View testID="search-result-band" onLayout={handleBandLayout} style={styles.band}>
      <View style={styles.row}>
        <View style={styles.measureRow} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <Text style={styles.measureText} onLayout={measure('positionFull')}>{fullPositionPlaceholder}</Text>
          <Text style={styles.measureText} onLayout={measure('positionCompact')}>
            {`${'0'.repeat(digitCount(sessionTotal))}/${'0'.repeat(digitCount(sessionTotal))}`}
          </Text>
          <Text style={styles.measureText} onLayout={measure('evidenceFull')}>{fullEvidencePlaceholder}</Text>
          <Text style={styles.measureText} onLayout={measure('evidenceCompact')}>
            {`${'0'.repeat(digitCount(maxMatchCount))}/${'0'.repeat(digitCount(maxMatchCount))}`}
          </Text>
        </View>
        <View onLayout={measure('list')}>
          <GlassButton
            size="compact"
            variant="secondary"
            accessibilityLabel={translate('admin:search.bandList')}
            testID="search-band-list"
            onPress={onBackToList}
          >
            <Text numberOfLines={1} style={styles.label}>{translate('admin:search.bandList')}</Text>
          </GlassButton>
        </View>
        <PanelHeaderButton
          icon="chevron-back"
          accessibilityLabel={translate('admin:search.bandPreviousSession')}
          testID="search-band-previous"
          disabled={!canMoveSearchSession(context, 'previous')}
          onPress={() => moveSession('previous')}
        />
        {canJumpToMatch ? (
          <GlassButton
            size="compact"
            variant="secondary"
            accessibilityLabel={fullPositionLabel}
            accessibilityHint={translate('app-chat:searchArrival.jumpToMatch')}
            testID="search-band-position"
            style={positionSlot === undefined ? undefined : { width: positionSlot }}
            onPress={jumpToCurrentMatch}
          >
            <Text numberOfLines={1} style={styles.label}>
              {compact ? compactPositionLabel : fullPositionLabel}
            </Text>
          </GlassButton>
        ) : (
          <View
            testID="search-band-position"
            style={[styles.positionText, positionSlot === undefined ? null : { width: positionSlot }]}
          >
            <Text numberOfLines={1} style={styles.label}>
              {compact ? compactPositionLabel : fullPositionLabel}
            </Text>
          </View>
        )}
        <PanelHeaderButton
          icon="chevron-forward"
          accessibilityLabel={translate('admin:search.bandNextSession')}
          testID="search-band-next"
          disabled={!canMoveSearchSession(context, 'next')}
          onPress={() => moveSession('next')}
        />
        {supportsEvidence ? (
          matches.length > 1 ? (
            <GlassButton
              size="compact"
              variant="secondary"
              accessibilityLabel={fullEvidenceLabel}
              testID="search-band-evidence"
              style={evidenceSlot === undefined ? undefined : { width: evidenceSlot }}
              onPress={() => setEvidenceVisible(true)}
            >
              <Text numberOfLines={1} style={styles.label}>
                {compact ? compactEvidenceLabel : fullEvidenceLabel}
              </Text>
            </GlassButton>
          ) : (
            <View style={evidenceSlot === undefined ? undefined : { width: evidenceSlot }} />
          )
        ) : null}
        <PanelHeaderButton
          icon="close"
          accessibilityLabel={translate('admin:search.bandClose')}
          testID="search-band-close"
          onPress={closeBand}
        />
      </View>
      <SearchMatchSheet
        visible={evidenceVisible}
        matches={matches}
        selectedIndex={matchIndex}
        query={exploration.query}
        onSelect={selectMatch}
        onClose={() => setEvidenceVisible(false)}
      />
    </View>
  );
}

function openSearchMatchInto(
  exploration: { query: string; flowId: string | null },
  context: SearchResultContext,
  onOpenSession: SearchOpenSession,
): void {
  const row = context.rows[context.rowIndex];
  if (row === undefined) return;
  openSearchMatch({
    sessionId: row.session_id,
    match: row.matches[0] ?? null,
    rows: context.rows,
    query: exploration.query,
    flowId: exploration.flowId,
    context,
  }, onOpenSession);
}

function digitCount(value: number): number {
  return String(Math.max(1, value)).length;
}

function makeStyles(t: DesignTokens) {
  return StyleSheet.create({
    band: {
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: t.colors.border,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: t.tabletShell.header.paddingHorizontal,
      paddingVertical: t.spacing.xs,
      minHeight: t.controlHeight.button,
    },
    measureRow: {
      position: 'absolute',
      left: 0,
      top: 0,
      flexDirection: 'row',
      opacity: 0,
    },
    measureText: {
      color: t.colors.textPrimary,
      ...t.foundation.typography.label,
      fontVariant: ['tabular-nums'],
    },
    label: {
      color: t.colors.textPrimary,
      ...t.foundation.typography.label,
      fontVariant: ['tabular-nums'],
    },
    positionText: {
      minHeight: t.hitTarget.min,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: t.spacing.sm,
    },
  });
}
