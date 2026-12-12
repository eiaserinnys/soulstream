import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { StyleSheet, useWindowDimensions } from 'react-native';
import type { ApiClient } from '../../api/client';
import { CardDetailChatPanes, CardPanelOverlayFrame, DuoTopBandRailScope, FolderWorkspaceSinglePanel } from '../planner/FolderWorkspaceReadOverlay';
import { CardDesk } from '../cardDesk/CardDesk';
import { CardDeskAdvance } from '../cardDesk/CardDeskAdvance';
import { getCardDetailPaneWidth, getFolderWorkspaceOverlayWidth, shouldUseSinglePanel } from '../../lib/folder-workspace-layout';
import { useDeviceType } from '../../theme';
import { DUO_SIDE_BAND_WIDTH } from '../../navigation/duoSideBand';
import type { useCardList } from '../../hooks/useCardList';
import type { useCardUnread } from '../../hooks/useCardUnread';

type Desk = ReturnType<typeof useCardList> & ReturnType<typeof useCardUnread>;
export function PersistentSessionCardOverlay({ api, cardId, sessionId, cardDesk, returnFocus, onSelectCard, bottomSafeAreaInset, sheetTop, railBand = false, onClose }: {
  api: ApiClient | null; cardId: string | null; sessionId: string | undefined; cardDesk: Desk; onSelectCard(id: string): void;
  bottomSafeAreaInset: number; sheetTop?: number; railBand?: boolean; returnFocus?: RefObject<HTMLElement | null>; onClose(): void;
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
  const singlePanel = shouldUseSinglePanel(overlayWidth, phone);
  const chatOpen = chatSessionId !== null;
  const sameSession = Boolean(sessionId && chatSessionId === sessionId);
  const selectCard = (id: string) => { cardDesk.markSeen(id); onSelectCard(id); };
  return <CardPanelOverlayFrame visible={cardId !== null} width={sheetWidth} sheetRight={sheetRight} onClose={onClose} returnFocus={returnFocus}
    onHidden={onHidden} testID="persistent-card-overlay" chatPaneMinimumBottomPadding={bottomSafeAreaInset} sheetTop={sheetTop} direction={singlePanel ? 'column' : 'row'}>
    <DuoTopBandRailScope enabled={railBand}>
      <CardDeskAdvance cards={cardDesk.cards} selectedCardId={cardId} active={cardId !== null} onSelect={selectCard} markSeen={cardDesk.markSeen}>
      <CardDesk cards={cardDesk.cards} unreadIds={cardDesk.unreadIds} selectedCardId={renderedCardId}
        onSelect={selectCard} onMarkAllSeen={cardDesk.markAllSeen}
        loading={cardDesk.loading} error={cardDesk.error} onRetry={cardDesk.refresh} width={sheetWidth} sessionOpen={chatOpen}>
        {leading => singlePanel ? <FolderWorkspaceSinglePanel key={renderedCardId} api={api} cardId={renderedCardId} pageId={null} sessionId={chatSessionId}
          active={cardId !== null} initialStep="detail" restoreStep={false} onClose={onClose} onOpenSession={setChatSessionId}
          onBackToDetail={() => setChatSessionId(null)} ownsSessionConnection={!sameSession} headerLeading={leading} />
          : <CardDetailChatPanes api={api} cardId={renderedCardId} active={cardId !== null} detailWidth={chatOpen ? getCardDetailPaneWidth(overlayWidth) : undefined}
            onClose={onClose} onOpenSession={setChatSessionId} sessionId={chatSessionId} onCloseChat={() => setChatSessionId(null)}
            ownsSessionConnection={!sameSession} headerLeading={leading} showChat={chatOpen} />}
      </CardDesk>
      </CardDeskAdvance>
    </DuoTopBandRailScope>
  </CardPanelOverlayFrame>;
}
