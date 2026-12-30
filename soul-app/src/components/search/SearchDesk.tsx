import { parseCardSearchQuery } from '../../../../packages/search-contract/src/search_model';
import { ALL_CARD_ROW_LIMIT } from './searchListItems';
import { useCardSearch } from '../../hooks/useCardSearch';
import { useUIStore } from '../../store/uiStore';
import { SearchCardPreview } from './SearchCardPreview';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';
import { createApiClient } from '../../api/client';
import { useSessionSearch } from '../../hooks/useSessionSearch';
import { captureAuthScope, isAuthScopeCurrent, useAuthScopeGeneration } from '../../lib/auth-scope';
import { recordPlannerSessionView } from '../../lib/planner-folder-workspace';
import { openSearchMatch } from '../../lib/searchOpen';
import { useSearchStore } from '../../store/searchStore';
import { useSettingsStore } from '../../store/settingsStore';
import { useTokens, type DesignTokens } from '../../theme';
import { Splitter } from '../split/Splitter';
import { SplitPanelSurface } from '../split/SplitPanelSurface';
import { calculateTwoPaneWidths, resolveSearchDeskListWidth } from '../split/paneWidths';
import { SearchDeskConversation } from './SearchDeskConversation';
import { SearchDeskList } from './SearchDeskList';
import { SearchDeskPreview } from './SearchDeskPreview';
import { SearchRecordDialog, sessionEventText } from './SearchRecordDialog';
import type { SessionSearchMatch } from '../../../../packages/search-contract/src/session_search_rows';

/**
 * 검색하는 동안 레이아웃 행 전체를 쓰는 검색대. 왼쪽 결과 목록, 오른쪽 미리보기와 대화.
 * 834(TwoPaneWithDrawer)와 1210(ThreePaneLayout)이 같은 부품을 쓴다.
 */
export function SearchDesk({ rowWidth }: { rowWidth: number }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const panelGap = t.tabletShell.panelGap;
  const serverUrl = useSettingsStore((state) => state.serverUrl);
  const scopeGeneration = useAuthScopeGeneration();
  const authScope = useMemo(() => captureAuthScope(), [scopeGeneration]);
  const api = useMemo(
    () => serverUrl ? createApiClient(serverUrl, { authScope }) : null,
    [authScope, serverUrl],
  );
  const search = useSessionSearch(api);
  const cards = useCardSearch(api);
  const { cancelJump } = cards;
  const scope = useSearchStore((state) => state.scope);
  const selectedTarget = useSearchStore((state) => state.selectedTarget);
  const cardHits = useMemo(() => scope === 'all' ? cards.hits.slice(0, ALL_CARD_ROW_LIMIT) : cards.hits, [cards.hits, scope]);
  const { rows, searchFlowId } = search;
  const selectedRowSessionId = selectedTarget?.kind === 'session' ? selectedTarget.id : null;
  const conversation = useSearchStore((state) => state.conversation);
  const activationRequestId = useSearchStore((state) => state.activationRequestId);
  const handledActivation = useRef(activationRequestId);
  const query = useSearchStore((state) => state.query);
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const [record, setRecord] = useState<{
    text: string;
    visible: boolean;
  } | null>(null);
  const recordRequestRef = useRef(0);

  const initialWidth = resolveSearchDeskListWidth(
    Math.min(
      calculateTwoPaneWidths(rowWidth, panelGap).middle,
      rowWidth / 2 - panelGap,
    ),
    { rowWidth, panelGap },
  );
  const paneWidth = resolveSearchDeskListWidth(dragWidth ?? initialWidth, {
    rowWidth,
    panelGap,
  });

  useEffect(() => {
    useSearchStore.getState().reconcileSearchExploration(rows);
  }, [rows]);

  useEffect(() => {
    const store = useSearchStore.getState();
    store.setResultTargets([
      ...cardHits.map((hit) => ({ kind: 'card' as const, id: hit.id })),
      ...rows.map((row) => ({ kind: 'session' as const, id: row.session_id })),
    ]);
    const current = useSearchStore.getState();
    if (!current.selectedTarget && !current.conversation && current.resultTargets[0]
        && !(cards.loading && parseCardSearchQuery(current.query)?.isExplicitHashNumber)) {
      current.selectTarget(current.resultTargets[0]);
    }
  }, [cardHits, cards.loading, rows]);


  const openSource = useCallback(async (
    sessionId: string,
    match: SessionSearchMatch,
  ) => {
    if (!api || match.event_id === null) return;
    const requestId = ++recordRequestRef.current;
    setRecord({
      text: translate('app-chat:searchArrival.loading'),
      visible: true,
    });
    try {
      const event = await api.getSessionEvent(sessionId, match.event_id);
      if (!isAuthScopeCurrent(authScope) || requestId !== recordRequestRef.current) return;
      setRecord({ text: sessionEventText(event), visible: true });
    } catch {
      if (!isAuthScopeCurrent(authScope) || requestId !== recordRequestRef.current) return;
      setRecord({
        text: translate('app-chat:searchArrival.loadFailed'),
        visible: true,
      });
    }
  }, [api, authScope, translate]);

  const closeRecord = useCallback(() => {
    recordRequestRef.current += 1;
    setRecord((value) => value ? { ...value, visible: false } : value);
  }, []);

  const openConversation = useCallback((
    sessionId: string,
    focusEventId?: number,
    storyOpenRequestId?: number,
  ) => {
    recordPlannerSessionView(sessionId, 'search');
    useSearchStore.getState().openSearchConversation({
      sessionId,
      focusEventId: focusEventId ?? null,
      storyOpenRequestId: storyOpenRequestId ?? null,
    });
  }, []);

  const openMatch = useCallback((
    sessionId: string,
    match: SessionSearchMatch | null,
  ) => {
    cancelJump();
    openSearchMatch({
      sessionId,
      match,
      rows,
      query: useSearchStore.getState().query,
      flowId: searchFlowId,
    }, openConversation);
  }, [cancelJump, openConversation, rows, searchFlowId]);

  useEffect(() => {
    if (activationRequestId === handledActivation.current) return;
    handledActivation.current = activationRequestId;
    const store = useSearchStore.getState();
    if (!store.selectedTarget && cards.jump((hit) => useUIStore.getState().openCardOverlay(hit.id))) return;
    const target = store.selectedTarget ?? store.resultTargets[0];
    if (target?.kind === 'card') {
      useUIStore.getState().openCardOverlay(target.id);
    } else if (target) {
      const row = rows.find((item) => item.session_id === target.id);
      if (row) openMatch(row.session_id, row.matches[0] ?? null);
    }
    // activationRequestId는 같은 값으로 돌아가지 않으므로 한 요청당 한 번만 실행된다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activationRequestId]);

  const selectedRow = selectedRowSessionId === null
    ? null
    : rows.find((row) => row.session_id === selectedRowSessionId) ?? null;
  const selectedCard = selectedTarget?.kind === 'card'
    ? cardHits.find((hit) => hit.id === selectedTarget.id) : undefined;
  const conversationRow = conversation === null
    ? undefined
    : rows.find((row) => row.session_id === conversation.sessionId);

  return (
    <View testID="search-desk" style={styles.desk}>
      <SplitPanelSurface testID="search-list-panel" style={[styles.pane, { width: paneWidth }]}>
        <SearchDeskList
          search={search}
          cards={cards}
          cardHits={cardHits}
          onOpenMatch={openMatch}
          onOpenSource={openSource}
        />
      </SplitPanelSurface>
      <Splitter
        initialWidth={paneWidth}
        onWidthChange={(width) => setDragWidth(resolveSearchDeskListWidth(width, {
          rowWidth,
          panelGap,
        }))}
      />
      <SplitPanelSurface testID="search-conversation-panel" style={[styles.pane, { flex: 1 }]}>
        {selectedCard ? (
          <SearchCardPreview hit={selectedCard} query={query}
            onOpen={() => useUIStore.getState().openCardOverlay(selectedCard.id)} />
        ) : conversation === null ? (
          <SearchDeskPreview
            row={selectedRow}
            loading={search.loading}
            onOpenMatch={openMatch}
            onOpenSource={openSource}
          />
        ) : (
          <SearchDeskConversation
            sessionId={conversation.sessionId}
            row={conversationRow}
            focusEventId={conversation.focusEventId}
            storyOpenRequestId={conversation.storyOpenRequestId}
            onOpenMatch={openMatch}
          />
        )}
      </SplitPanelSurface>
      <SearchRecordDialog
        visible={record?.visible === true}
        text={record?.text ?? ''}
        query={query}
        onClose={closeRecord}
      />
    </View>
  );
}

function makeStyles(t: DesignTokens) {
  return StyleSheet.create({
    desk: {
      flex: 1,
      minWidth: 0,
      minHeight: 0,
      flexDirection: 'row',
      isolation: 'isolate',
      zIndex: 0,
    },
    pane: { height: '100%' },
  });
}
