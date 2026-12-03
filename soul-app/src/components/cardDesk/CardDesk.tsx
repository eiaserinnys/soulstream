import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Animated, BackHandler, Platform, Pressable, StyleSheet, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import type { CardDto } from '../../api/cardTypes';
import { FOLDER_WORKSPACE_BACKDROP_COLOR } from '../../lib/folder-workspace-layout';
import { restoreAttachmentFocus } from '../../lib/attachment-focus';
import { createSessionVisualRoles, useTokens } from '../../theme';
import { GlassButton } from '../GlassSurface';
import { CardUnreadDot } from '../persistent/CardUnreadDot';
import { CardDeskList } from './CardDeskList';

type Props = { cards: CardDto[]; unreadIds: ReadonlySet<string>; selectedCardId: string | null; onSelect(id: string): void;
  onMarkAllSeen(): void; loading?: boolean; error?: string | null; onRetry?(): void; width: number; sessionOpen: boolean; children: (leading: ReactNode) => ReactNode };
export function CardDesk({ cards, unreadIds, selectedCardId, onSelect, onMarkAllSeen, loading, error, onRetry, width, sessionOpen, children }: Props) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const [open, setOpen] = useState(false);
  const slide = useRef(new Animated.Value(0)).current;
  const button = useRef<View>(null);
  const drawer = useRef<View>(null);
  const close = () => {
    const target = Platform.OS === 'web' ? (button.current as unknown as HTMLElement | null)?.querySelector('[role=button], button') : button.current;
    setOpen(false); restoreAttachmentFocus(target);
  };
  const column = width >= 820 && !sessionOpen;
  useEffect(() => { if (column) setOpen(false); }, [column]);
  useEffect(() => {
    if (!open) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => { close(); return true; });
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); close(); return; }
      if (event.key !== 'Tab' || Platform.OS !== 'web') return;
      const root = drawer.current as unknown as HTMLElement | null;
      const items = Array.from(root?.querySelectorAll<HTMLElement>('button, [role="button"]') ?? []).filter(item => item.tabIndex >= 0);
      if (!items.length) return;
      const index = items.indexOf(document.activeElement as HTMLElement);
      if (event.shiftKey && index <= 0) { event.preventDefault(); items[items.length - 1].focus(); }
      else if (!event.shiftKey && (index < 0 || index === items.length - 1)) { event.preventDefault(); items[0].focus(); }
    };
    if (Platform.OS === 'web') requestAnimationFrame(() => (drawer.current as unknown as HTMLElement | null)?.querySelector<HTMLElement>('button, [role="button"]')?.focus());
    if (Platform.OS === 'web') document.addEventListener('keydown', key);
    return () => { back.remove(); if (Platform.OS === 'web') document.removeEventListener('keydown', key); };
  }, [open]);
  useEffect(() => { if (open) { slide.setValue(-width * 0.82); Animated.timing(slide, { toValue: 0, duration: 240, useNativeDriver: true }).start(); } }, [open, slide, width]);
  const select = (id: string) => { if (open) close(); onSelect(id); };
  const list = <CardDeskList cards={cards} unreadIds={unreadIds} selectedCardId={selectedCardId} onSelect={select} onMarkAllSeen={onMarkAllSeen} loading={loading} error={error} onRetry={onRetry} />;
  const leading = column ? null : <View ref={button} style={{ position: 'relative' }}>
    <GlassButton testID="card-desk-drawer-button" iconOnly size="compact" borderRadius={t.foundation.radius.capsule}
      accessibilityLabel={translate('cards:rail.title')} onPress={() => setOpen(true)}>
      <Ionicons name="list-outline" size={t.iconSize.standard} color={t.colors.textPrimary} />
    </GlassButton>
    {unreadIds.size ? <CardUnreadDot testID="card-desk-drawer-unread" /> : null}
  </View>;
  return <View style={{ flex: 1, flexDirection: 'row', minWidth: 0 }}>
    {column ? <View testID="card-desk-rail" style={{ width: createSessionVisualRoles(t).chat.attachment.userMaxWidth }}>{list}</View> : null}
    <View style={{ flex: 1, minWidth: 0 }} aria-hidden={open} accessibilityElementsHidden={open} importantForAccessibility={open ? 'no-hide-descendants' : 'auto'}>{children(leading)}</View>
    {open && !column ? <View testID="card-desk-drawer" ref={drawer} style={StyleSheet.absoluteFill} role="dialog" aria-modal accessibilityViewIsModal onAccessibilityEscape={close}>
      <Pressable aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" tabIndex={-1} onPress={close} style={[StyleSheet.absoluteFill, { minHeight: t.hitTarget.min, minWidth: t.hitTarget.min, backgroundColor: FOLDER_WORKSPACE_BACKDROP_COLOR }]} />
      <Animated.View style={{ width: '82%', height: '100%', transform: [{ translateX: slide }] }}>{list}</Animated.View>
    </View> : null}
  </View>;
}
