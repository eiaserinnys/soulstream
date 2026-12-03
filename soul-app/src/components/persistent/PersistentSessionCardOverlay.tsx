import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';
import type { ApiClient } from '../../api/client';
import { CardConversationPane, CardPanelOverlayFrame, DuoTopBandRailScope } from '../planner/FolderWorkspaceReadOverlay';
import { CardDetailContent } from '../planner/CardDetailSheet';
import { CardDesk } from '../cardDesk/CardDesk';
import { getFolderWorkspaceOverlayWidth } from '../../lib/folder-workspace-layout';
import { useDeviceType } from '../../theme';
import { DUO_SIDE_BAND_WIDTH } from '../../navigation/duoSideBand';
import type { useCardList } from '../../hooks/useCardList';
import type { useCardUnread } from '../../hooks/useCardUnread';

type Desk = ReturnType<typeof useCardList> & ReturnType<typeof useCardUnread>;
export function PersistentSessionCardOverlay({ api, cardId, sessionId, cardDesk, onSelectCard, bottomSafeAreaInset, sheetTop, railBand = false, onClose }: {
  api: ApiClient | null; cardId: string | null; sessionId: string | undefined; cardDesk: Desk; onSelectCard(id: string): void;
  bottomSafeAreaInset: number; sheetTop?: number; railBand?: boolean; onClose(): void;
}) {
  const phone = useDeviceType() === 'phone';
  const { width } = useWindowDimensions();
  const overlayWidth = getFolderWorkspaceOverlayWidth(width);
  const sheetRight = railBand ? DUO_SIDE_BAND_WIDTH : 0;
  const sheetWidth = railBand ? width - DUO_SIDE_BAND_WIDTH : overlayWidth + StyleSheet.hairlineWidth * 2;
  const [renderedCardId, setRenderedCardId] = useState(cardId);
  const [chatSessionId, setChatSessionId] = useState<string | null>(null);
  const wasVisible = useRef(cardId !== null);
  useEffect(() => {
    if (cardId) {
      if (!wasVisible.current || renderedCardId !== cardId) setChatSessionId(null);
      setRenderedCardId(cardId);
    }
    wasVisible.current = cardId !== null;
  }, [cardId, renderedCardId]);
  const onHidden = useCallback(() => { if (cardId === null) setRenderedCardId(null); }, [cardId]);
  if (!renderedCardId || phone) return null;
  const chatOpen = chatSessionId !== null;
  const sameSession = Boolean(sessionId && chatSessionId === sessionId);
  return <CardPanelOverlayFrame visible={cardId !== null} width={sheetWidth} sheetRight={sheetRight} onClose={onClose}
    onHidden={onHidden} testID="persistent-card-overlay" chatPaneMinimumBottomPadding={bottomSafeAreaInset} sheetTop={sheetTop} direction="row">
    <DuoTopBandRailScope enabled={railBand}>
      <CardDesk cards={cardDesk.cards} unreadIds={cardDesk.unreadIds} selectedCardId={renderedCardId}
        onSelect={id => { cardDesk.markSeen(id); onSelectCard(id); }} onMarkAllSeen={cardDesk.markAllSeen}
        loading={cardDesk.loading} error={cardDesk.error} onRetry={cardDesk.refresh} width={sheetWidth} sessionOpen={chatOpen}>
        {leading => <View style={{ flex: 1, flexDirection: 'row' }}>
          <View style={{ flex: 1, minWidth: 0 }}><CardDetailContent key={renderedCardId} api={api} cardId={renderedCardId} inline
            visible={cardId !== null} onClose={onClose} onOpenSession={setChatSessionId} headerLeading={leading} /></View>
          {chatOpen ? <View style={{ flex: 1, minWidth: 0 }}><CardConversationPane active={cardId !== null} cardChat cardId={renderedCardId}
            sessionId={chatSessionId} onClose={() => setChatSessionId(null)} ownsSessionConnection={!sameSession} /></View> : null}
        </View>}
      </CardDesk>
    </DuoTopBandRailScope>
  </CardPanelOverlayFrame>;
}
