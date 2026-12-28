import { cardNowText } from '../../i18n/cardNowText';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { FlatList, Pressable, Text, View, type CellRendererProps, type LayoutRectangle } from 'react-native';
import { useTranslation } from 'react-i18next';
import { CARD_DESK_GROUP_KEYS, groupCardDesk, type CardDeskGroupKey } from './cardDeskGroups';
import type { CardDto } from '../../api/cardTypes';
import { decodeAuthJwt } from '../../auth/jwt-payload';
import { useAuthStore } from '../../store/authStore';
import { useSettingsStore } from '../../store/settingsStore';
import { useSessionStore } from '../../store/sessionStore';
import { useAgentPortraitResolver } from '../../store/agentPortraitStore';
import { resolveRemoteImageSource } from '../../lib/remote-image';
import { capsuleRadius, useTokens } from '../../theme';
import { GlassButton } from '../GlassSurface';
import { FrameLoading } from '../FrameLoading';
import { RemoteImage } from '../RemoteImage';
import { StatusChip } from '../StatusChip';
import { resolveSessionCardAvatar } from '../sessionCardDisplay';
import { CardStatusChip } from '../planner/CardRow';
import { todayCardStyles } from '../planner/TodayCard.styles';
import { PlannerSectionHeader } from '../planner/PlannerSectionHeader';
import { CardUnreadDot } from '../persistent/CardUnreadDot';
import { cardBoardStatusLabel } from '../../../../packages/soul-ui/src/lib/card-board-status-labels';
import { translateShared } from '../../i18n/appI18n';

const STORAGE_KEY = 'soulstream:card-rail-groups:v1';
type DeskItem = { key: string; group: ReturnType<typeof groupCardDesk>[number]; card?: CardDto; marginTop: number };
type Props = { cards: CardDto[]; unreadIds: ReadonlySet<string>; selectedCardId: string | null; onSelect(id: string): void; onMarkAllSeen(): void; loading?: boolean; error?: string | null; onRetry?(): void };

export function CardDeskList({ cards, unreadIds, selectedCardId, onSelect, onMarkAllSeen, loading, error, onRetry }: Props) {
  const { t: translate, i18n } = useTranslation();
  const t = useTokens();
  const groups = useMemo(() => groupCardDesk(cards), [cards, i18n.language]);
  const [collapsed, setCollapsed] = useState<CardDeskGroupKey[]>(['archived']);
  const [ready, setReady] = useState(false);
  const list = useRef<FlatList<DeskItem>>(null);
  const cells = useRef<Record<string, LayoutRectangle>>({});
  const viewport = useRef({ height: 0, contentHeight: 0, offset: 0 });
  const followSelection = useRef(true);
  const scrollTarget = useRef<string | null>(null);
  const selectedGroup = groups.find(group => group.cards.some(card => card.id === selectedCardId))?.key;
  const showStatus = !cards.length && Boolean(loading || error);
  const items: DeskItem[] = groups.flatMap((group, groupIndex) => [
    { key: `group:${group.key}`, group, marginTop: groupIndex > 0 || showStatus ? t.uiSpacing.lg : 0 },
    ...(collapsed.includes(group.key) ? [] : group.cards.map((card, index) => ({ key: card.id, group, card, marginTop: index > 0 ? t.uiSpacing.xs : 0 }))),
  ]);
  const latestItems = useRef(items); latestItems.current = items;

  const scrollSelected = () => {
    const target = scrollTarget.current;
    const scroller = list.current;
    if (!followSelection.current || !target || !scroller) return;
    const row = cells.current[target];
    const { height, contentHeight, offset } = viewport.current;
    if (!height) return;
    if (!row) {
      const index = latestItems.current.findIndex(item => item.key === target);
      if (index >= 0) scroller.scrollToIndex({ index, animated: false });
      return;
    }

    const top = row.y;
    const bottom = top + row.height;
    if (bottom > contentHeight || (top >= offset && bottom <= offset + height)) return;
    const nextOffset = top < offset || row.height > height ? Math.floor(top) : Math.ceil(bottom - height);
    if (nextOffset === offset) return;
    viewport.current.offset = nextOffset;
    scroller.scrollToOffset({ offset: nextOffset, animated: false });
  };
  const follow = useRef(scrollSelected); follow.current = scrollSelected;
  const [Cell] = useState(() => function CardDeskCell({ cellKey, onLayout, item: _item, index: _index, ...props }: CellRendererProps<DeskItem>) {
    return <View {...props} onLayout={event => { onLayout?.(event); cells.current[cellKey] = event.nativeEvent.layout; follow.current(); }} />;
  });
  useLayoutEffect(() => { followSelection.current = true; }, [selectedCardId]);
  useLayoutEffect(() => {
    scrollTarget.current = ready && selectedCardId && selectedGroup && !collapsed.includes(selectedGroup)
      ? selectedCardId : null;
    scrollSelected();
  }, [ready, selectedCardId, selectedGroup, collapsed]);
  useEffect(() => {
    let live = true;
    void AsyncStorage.getItem(STORAGE_KEY).then(raw => {
      if (!live) return;
      try {
        const value = raw ? JSON.parse(raw) : null;
        if (Array.isArray(value?.collapsed)) setCollapsed(value.collapsed.filter((key: string) => CARD_DESK_GROUP_KEYS.includes(key as CardDeskGroupKey)));
      } catch {}
      setReady(true);
    }).catch(() => { if (live) setReady(true); });
    return () => { live = false; };
  }, []);
  useEffect(() => {
    if (ready && selectedGroup) setCollapsed(current => current.includes(selectedGroup) ? current.filter(key => key !== selectedGroup) : current);
  }, [ready, selectedCardId, selectedGroup, groups]);
  useEffect(() => { if (ready) void AsyncStorage.setItem(STORAGE_KEY, JSON.stringify({ collapsed })); }, [collapsed, ready]);
  return <View style={{ flex: 1, minWidth: 0, backgroundColor: t.persistentSession.paper, paddingHorizontal: t.uiSpacing.md }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: t.uiSpacing.sm }}>
      <Text style={{ ...t.foundation.typography.cardTitle, color: t.colors.textPrimary }}>{translate('cards:rail.title')}</Text>
      {unreadIds.size ? <GlassButton variant="paper" size="compact" accessibilityLabel={translate('persistent:rail.markAllRead')} onPress={onMarkAllSeen}>
        <Text style={{ ...t.foundation.typography.body, color: t.colors.textPrimary }}>{translate('persistent:rail.markAllRead')}</Text>
      </GlassButton> : null}
    </View>
    <FlatList testID="card-desk-scroll" ref={list} data={items} keyExtractor={item => item.key} CellRendererComponent={Cell} initialNumToRender={20}
      showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: t.uiSpacing.lg }}
      onLayout={event => { viewport.current.height = event.nativeEvent.layout.height; scrollSelected(); }}
      onContentSizeChange={(_width, height) => { viewport.current.contentHeight = height; scrollSelected(); }}
      onScroll={event => { viewport.current.offset = event.nativeEvent.contentOffset.y; }}
      onScrollBeginDrag={() => { followSelection.current = false; }}
      onScrollToIndexFailed={({ averageItemLength, index }) => list.current?.scrollToOffset({ offset: averageItemLength * index, animated: false })}
      scrollEventThrottle={16}
      ListHeaderComponent={!showStatus ? null : loading ? <FrameLoading /> : <View style={{ gap: t.uiSpacing.sm }}>
        <Text style={{ ...t.foundation.typography.body, color: t.colors.errorText }}>{translate('persistent:tasks.loadError')}</Text>
        <GlassButton variant="paper" size="compact" onPress={() => onRetry?.()} accessibilityLabel={translate('persistent:retry')}><Text style={{ ...t.foundation.typography.body, color: t.colors.textPrimary }}>{translate('persistent:retry')}</Text></GlassButton>
      </View>}
      renderItem={({ item: { group, card, marginTop } }) => {
        if (card) return <View style={{ marginTop }}><CardDeskRow card={card} selected={card.id === selectedCardId} unread={unreadIds.has(card.id)}
          dimmed={group.key === 'archived'} locale={i18n.language} onPress={() => onSelect(card.id)} /></View>;
        const expanded = !collapsed.includes(group.key);
        return <View testID={`card-desk-group-container-${group.key}`} style={{ marginTop }}>
          <PlannerSectionHeader variant="small" testID={`card-desk-group-${group.key}`} title={group.key === 'archived' ? translate('cards:rail.archived') : group.label} count={group.cards.length}
            countText={translate('cards:count', { count: group.cards.length })} countTestID={`card-desk-count-${group.key}`} expanded={expanded}
            countAccessory={!expanded && group.cards.some(card => unreadIds.has(card.id)) ? <CardUnreadDot inline testID={`card-desk-group-unread-${group.key}`} /> : null}
            onToggle={() => setCollapsed(current => expanded ? [...current, group.key] : current.filter(key => key !== group.key))} />
        </View>;
      }} />
  </View>;
}

function CardDeskRow({ card, selected, unread, dimmed, locale, onPress }: { card: CardDto; selected: boolean; unread: boolean; dimmed: boolean; locale: string; onPress(): void }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const serverUrl = useSettingsStore(state => state.serverUrl);
  const jwt = useAuthStore(state => state.jwt);
  const assigned = useSessionStore(state => card.assigneeSessionId ? state.sessions[card.assigneeSessionId] : undefined);
  const portraits = useAgentPortraitResolver();
  const agentId = assigned?.agentId ?? card.assigneeAgentId;
  const identity = { agentSessionId: card.assigneeSessionId ?? card.id, agentId, agentName: card.assigneeAgent?.agentName ?? assigned?.agentName,
    agentPortraitUrl: card.assigneeAgent?.portraitUrl ?? portraits.forSession(assigned?.agentPortraitUrl, agentId) ?? null };
  const avatar = resolveSessionCardAvatar(identity, serverUrl);
  const human = card.assigneeKind === 'human';
  const profile = decodeAuthJwt(jwt);
  const portraitUri = human ? profile?.picture : avatar.uri;
  const fallbackChar = human ? (card.assigneeUserId ?? profile?.name ?? translate('cards:user'))[0] : avatar.fallbackChar;
  const size = t.avatarSize.message;
  const avatarStyle = { width: size, height: size, borderRadius: capsuleRadius(size) };
  const fallback = <View testID={`card-desk-avatar-fallback-${card.id}`} style={[avatarStyle, { backgroundColor: t.colors.border, alignItems: 'center', justifyContent: 'center' }]}><Text style={{ color: t.colors.textPrimary }}>{fallbackChar}</Text></View>;
  const snoozed = card.snoozedUntil && Date.parse(card.snoozedUntil) > Date.now();
  const situation = snoozed ? translate('cards:snoozedUntil', { time: new Date(card.snoozedUntil!).toLocaleString(locale) })
    : card.now?.turn === 'user' && card.now.ask?.trim() ? card.now.ask : cardNowText(card.now);
  const node = card.assigneeAgent?.nodeId ?? card.nodeId;
  const model = card.assigneeAgent?.modelLabel ?? card.assigneeAgent?.modelPreset ?? card.modelPreset;
  return <Pressable testID={`card-desk-row-${card.id}`} accessibilityRole="button" accessibilityState={{ selected }} aria-selected={selected} onPress={onPress}
    style={[{ minHeight: t.hitTarget.min, minWidth: t.hitTarget.min, flexDirection: 'row', gap: t.uiSpacing.md, paddingVertical: t.uiSpacing.md, paddingHorizontal: t.uiSpacing.sm,
      borderRadius: t.foundation.radius.floor, backgroundColor: selected ? t.colors.accentTint : 'transparent' }, dimmed && todayCardStyles(t).disabled]}>
    <View style={{ position: 'relative' }}>{portraitUri ? <RemoteImage source={resolveRemoteImageSource(portraitUri, serverUrl, jwt)} fallback={fallback} style={avatarStyle} /> : fallback}
      {unread ? <CardUnreadDot testID={`card-desk-unread-${card.id}`} /> : null}</View>
    <View testID={`card-desk-content-${card.id}`} style={{ flex: 1, minWidth: 0, gap: t.uiSpacing.xs }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.xs }}>
        {card.number == null ? null : <Text style={{ ...t.foundation.typography.meta, color: t.colors.textSecondary }}>{`#${card.number}`}</Text>}
        <CardStatusChip card={card} label={card.status === 'blocked' && card.blockedKind === 'question' ? translateShared('cards.question') : card.status === 'blocked' && card.blockedKind === 'limit' ? translateShared('cards.quotaWait') : cardBoardStatusLabel(card.status, translateShared)} testID={`card-desk-status-${card.status}-${card.id}`} />
        <Text numberOfLines={1} style={{ ...t.foundation.typography.body, fontWeight: '600', color: t.colors.textPrimary, flex: 1 }}>{card.title}</Text>
      </View>
      <Text testID={`card-desk-situation-${card.id}`} numberOfLines={1} style={{ ...t.foundation.typography.meta, color: t.colors.textSecondary }}>{situation || ' '}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'nowrap' }}>
        {node ? <View style={{ flexShrink: 1, minWidth: 0 }}><StatusChip testID={`card-desk-node-${card.id}`} size="small" label={node} color={t.colors.textSecondary} tint={t.colors.textSecondary} /></View> : null}
        {model ? <View style={{ flexShrink: 1, minWidth: 0 }}><StatusChip testID={`card-desk-model-${card.id}`} size="small" label={model} color={t.colors.textSecondary} tint={t.colors.textSecondary} /></View> : null}
      </View>
    </View>
  </Pressable>;
}
