import { useCallback, useState } from 'react';
import { ActivityIndicator, View, type ColorValue } from 'react-native';
import { useFocusEffect, useIsFocused } from '@react-navigation/native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { GLASS_BUTTON_BORDER_WIDTH } from '../components/GlassSurface';
import { PersistentSessionScreen } from '../screens/PersistentSessionScreen';
import { usePersistentSessionHost, usePersistentSessionScene, PersistentSessionPortrait } from './PersistentSessionContext';
import { capsuleRadius } from '../theme/tokens';
import { usePhoneConversationKeyboard } from './usePhoneConversationKeyboard';

export function PhonePersistentSession({ navigation }: { navigation: any }) {
  const host = usePersistentSessionHost();
  const focused = useIsFocused();
  const [selectedPhoneCardId, setSelectedPhoneCardId] = useState<string | null>(null);
  const [cardDetailOpen, setCardDetailOpen] = useState(() => navigation.getState?.().routes?.some((route: { name: string }) => route.name === 'CardDetail' || route.name === 'PasReportWindow') ?? false);
  usePhoneConversationKeyboard(navigation);
  const home = useCallback(() => {
    host.store.getState().leave();
    navigation.getParent()?.navigate('DailyTab');
  }, [host.store, navigation]);
  useFocusEffect(useCallback(() => navigation.addListener('beforeRemove', (event: any) => {
    const state = host.store.getState();
    event.preventDefault();
    if (state.scene === 'cards' || state.scene === 'reports') state.swipe('right');
    else home();
  }), [host.store, home, navigation]));
  useFocusEffect(useCallback(() => {
    setCardDetailOpen(false); setSelectedPhoneCardId(null);
  }, []));
  const openCard = useCallback((cardId: string) => {
    setCardDetailOpen(true); setSelectedPhoneCardId(cardId);
    navigation.navigate('CardDetail', { cardId });
  }, [navigation]);
  const openReportWindow = useCallback((startCardId: string | null) => {
    setCardDetailOpen(true);
    navigation.navigate('PasReportWindow', { startCardId });
  }, [navigation]);
  return <PersistentSessionScreen active={focused} chatActive={focused || cardDetailOpen}
    selectedPhoneCardId={selectedPhoneCardId} onOpenPhoneCard={openCard} onOpenPhoneReportWindow={openReportWindow} onHome={home} />;
}

export function PersistentPhoneTabIcon({ color, size, active }: { color: ColorValue; size: number; active: boolean }) {
  const host = usePersistentSessionHost();
  const scene = usePersistentSessionScene(state => state.scene);
  if (host.loading) return <ActivityIndicator testID="persistent-entry-loading" size="small" color={color} />;
  if (!host.portrait) return <Ionicons testID="persistent-phone-tab-fallback" name="person-circle-outline" size={size} color={color} />;
  return <View testID="persistent-phone-tab-portrait" style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
    <PersistentSessionPortrait session={host.portrait} size={size - GLASS_BUTTON_BORDER_WIDTH * 2} />
    <View testID="persistent-phone-tab-ring" pointerEvents="none" style={{ position: 'absolute', inset: 0,
      borderRadius: capsuleRadius(size), borderWidth: active ? GLASS_BUTTON_BORDER_WIDTH : 0, borderColor: color }} />
    {active && scene === 'cards' ? <View testID="persistent-phone-tab-list" pointerEvents="none"
      style={{ position: 'absolute', inset: 0 }}>
      <Ionicons name="list-outline" color={color} size={size} />
    </View> : null}
  </View>;
}
