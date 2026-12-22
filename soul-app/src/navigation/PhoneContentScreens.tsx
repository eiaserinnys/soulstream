import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useFocusEffect, useIsFocused } from '@react-navigation/native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useWindowDimensions } from 'react-native';
import { CardDesk } from '../components/cardDesk/CardDesk';
import { CardDeskAdvance } from '../components/cardDesk/CardDeskAdvance';
import { useCardDeskVisibility, useOptionalPersistentSessionHost } from './PersistentSessionContext';
import { createApiClient } from '../api/client';
import { CardDetailContent } from '../components/planner/CardDetailSheet';
import { MarkdownDocumentContent } from '../components/planner/MarkdownDocumentContent';
import { useSettingsStore } from '../store/settingsStore';
import { useTokens } from '../theme';
import { openPhoneChat } from './phoneSessionNavigation';
import { getDefaultTabBarStyle } from './tabBarStyle';
import { usePhoneRailMode } from './tabContract';
import { useDuoSideBand } from './duoSideBand';

export type MarkdownDocumentRouteParams = { documentId: string };

function PhoneDetailScreenFrame({ navigation, children }: { navigation: any; children: React.ReactNode }) {
  const t = useTokens();
  const railMode = usePhoneRailMode();
  const duo = useDuoSideBand();
  useFocusEffect(useCallback(() => {
    if (duo) return;
    const tabs = navigation.getParent();
    tabs?.setOptions({ tabBarStyle: { ...getDefaultTabBarStyle(t.colors), display: 'none' } });
    return () => {
      const state = navigation.getState?.();
      const index = state?.index ?? ((state?.routes?.length ?? 0) - 1);
      const topRoute = state?.routes?.[index]?.name;
      if (topRoute === 'CardDetail' || topRoute === 'MarkdownDocument') return;
      tabs?.setOptions({ tabBarStyle: getDefaultTabBarStyle(t.colors) });
    };
  }, [navigation, t.colors, duo]));
  return <SafeAreaView edges={railMode ? ['top', 'left'] : ['top', 'left', 'right']} style={{ flex: 1, paddingTop: t.uiSpacing.md }}>{children}</SafeAreaView>;
}

export function PhoneCardDetail({ route, navigation }: {
  route: { params: { cardId: string; cardDesk?: boolean } };
  navigation: any;
}) {
  const serverUrl = useSettingsStore((state) => state.serverUrl);
  const api = useMemo(() => serverUrl ? createApiClient(serverUrl) : null, [serverUrl]);
  const visible = useIsFocused();
  useCardDeskVisibility(!!route.params.cardDesk && visible);
  const host = useOptionalPersistentSessionHost();
  const { width } = useWindowDimensions();
  const [selectedCardId, setSelectedCardId] = useState(route.params.cardId);
  useEffect(() => { setSelectedCardId(route.params.cardId); }, [route.params.cardId]);
  useEffect(() => { if (route.params.cardDesk && visible) host?.cardDesk.markSeen(selectedCardId); }, [route.params.cardDesk, visible, host?.cardDesk?.markSeen, host?.cardDesk?.ready, selectedCardId]);
  const selectCard = (id: string) => { host?.cardDesk.markSeen(id); setSelectedCardId(id); };
  const content = (headerLeading?: React.ReactNode) => <CardDetailContent visible={visible} api={api}
    cardId={route.params.cardDesk ? selectedCardId : route.params.cardId} onClose={() => navigation.goBack()} headerLeading={headerLeading}
    onOpenSession={(id) => openPhoneChat(navigation, id, undefined, undefined, undefined, true)} />;
  return <PhoneDetailScreenFrame navigation={navigation}>
    {route.params.cardDesk && host ? <CardDeskAdvance cards={host.cardDesk.cards} selectedCardId={selectedCardId} active={visible}
      onSelect={selectCard} markSeen={host.cardDesk.markSeen}>
      <CardDesk cards={host.cardDesk.cards} unreadIds={host.cardDesk.unreadIds} selectedCardId={selectedCardId}
        onSelect={selectCard} onMarkAllSeen={host.cardDesk.markAllSeen}
        loading={host.cardDesk.loading} error={host.cardDesk.error} onRetry={host.cardDesk.refresh} width={width} sessionOpen>{content}</CardDesk>
    </CardDeskAdvance> : content()}
  </PhoneDetailScreenFrame>;
}

export function PhonePersistentCardDetail(props: { route: { params: { cardId: string; cardDesk?: boolean } }; navigation: any }) {
  return <PhoneCardDetail {...props} route={{ ...props.route, params: { ...props.route.params, cardDesk: props.route.params.cardDesk ?? true } }} />;
}

export function PhoneMarkdownDocument({ route, navigation }: {
  route: { params: MarkdownDocumentRouteParams };
  navigation: any;
}) {
  const serverUrl = useSettingsStore((state) => state.serverUrl);
  const api = useMemo(() => serverUrl ? createApiClient(serverUrl) : null, [serverUrl]);
  const visible = useIsFocused();
  return <PhoneDetailScreenFrame navigation={navigation}>
    <MarkdownDocumentContent visible={visible} api={api} documentId={route.params.documentId}
      onClose={() => navigation.goBack()} />
  </PhoneDetailScreenFrame>;
}
