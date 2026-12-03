import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { groupCardRail, type CardRailGroupKey } from '../../../../packages/soul-ui/src/cards/card-rail-groups';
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

const STORAGE_KEY = 'soulstream:card-rail-groups:v1';
type Props = { cards: CardDto[]; unreadIds: ReadonlySet<string>; selectedCardId: string | null; onSelect(id: string): void; onMarkAllSeen(): void; loading?: boolean; error?: string | null; onRetry?(): void };

export function CardDeskList({ cards, unreadIds, selectedCardId, onSelect, onMarkAllSeen, loading, error, onRetry }: Props) {
  const { t: translate, i18n } = useTranslation();
  const t = useTokens();
  const groups = useMemo(() => groupCardRail(cards), [cards]);
  const [collapsed, setCollapsed] = useState<CardRailGroupKey[]>(['archived']);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let live = true;
    void AsyncStorage.getItem(STORAGE_KEY).then(raw => {
      if (!live) return;
      try {
        const value = raw ? JSON.parse(raw) : null;
        if (Array.isArray(value?.collapsed)) setCollapsed(value.collapsed.filter((key: string) => key === 'waiting' || key === 'archived'));
      } catch {}
      setReady(true);
    }).catch(() => { if (live) setReady(true); });
    return () => { live = false; };
  }, []);
  useEffect(() => {
    if (!ready) return;
    const group = groups.find(item => item.cards.some(card => card.id === selectedCardId));
    if (group) setCollapsed(current => current.includes(group.key) ? current.filter(key => key !== group.key) : current);
  }, [ready, selectedCardId, groups]);
  useEffect(() => { if (ready) void AsyncStorage.setItem(STORAGE_KEY, JSON.stringify({ collapsed })); }, [collapsed, ready]);
  return <View style={{ flex: 1, minWidth: 0, backgroundColor: t.persistentSession.paper, paddingHorizontal: t.uiSpacing.sm }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: t.uiSpacing.sm }}>
      <Text style={{ ...t.foundation.typography.section, color: t.colors.textPrimary }}>{translate('cards:rail.title')}</Text>
      {unreadIds.size ? <GlassButton size="compact" accessibilityLabel={translate('persistent:rail.markAllRead')} onPress={onMarkAllSeen}>
        <Text style={{ ...t.foundation.typography.body, color: t.colors.textPrimary }}>{translate('persistent:rail.markAllRead')}</Text>
      </GlassButton> : null}
    </View>
    <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: t.uiSpacing.md, paddingBottom: t.uiSpacing.lg }}>
      {loading && !cards.length ? <FrameLoading /> : error && !cards.length ? <View style={{ gap: t.uiSpacing.sm }}>
        <Text style={{ ...t.foundation.typography.body, color: t.colors.errorText }}>{translate('persistent:tasks.loadError')}</Text>
        <GlassButton size="compact" onPress={() => onRetry?.()} accessibilityLabel={translate('persistent:retry')}><Text style={{ ...t.foundation.typography.body, color: t.colors.textPrimary }}>{translate('persistent:retry')}</Text></GlassButton>
      </View> : null}
      {groups.map(group => {
        const toggle = group.key === 'waiting' || group.key === 'archived';
        const expanded = !toggle || !collapsed.includes(group.key);
        return <View key={group.key}>
          <View style={{ position: 'relative' }}>
            <PlannerSectionHeader testID={`card-desk-group-${group.key}`} title={translate(`cards:rail.groups.${group.key}`)} count={group.cards.length}
              countText={translate('cards:count', { count: group.cards.length })} countTestID={`card-desk-count-${group.key}`} expanded={expanded}
              onToggle={toggle ? () => setCollapsed(current => expanded ? [...current, group.key] : current.filter(key => key !== group.key)) : undefined} />
            {!expanded && group.cards.some(card => unreadIds.has(card.id)) ? <CardUnreadDot testID={`card-desk-group-unread-${group.key}`} /> : null}
          </View>
          {expanded ? group.cards.map(card => <CardDeskRow key={card.id} card={card} selected={card.id === selectedCardId} unread={unreadIds.has(card.id)}
            dimmed={group.key === 'archived'} locale={i18n.language} onPress={() => onSelect(card.id)} />) : null}
        </View>;
      })}
    </ScrollView>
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
  const size = t.avatarSize.session;
  const avatarStyle = { width: size, height: size, borderRadius: capsuleRadius(size) };
  const fallback = <View style={[avatarStyle, { backgroundColor: t.colors.surfaceMuted, alignItems: 'center', justifyContent: 'center' }]}><Text style={{ color: t.colors.textPrimary }}>{fallbackChar}</Text></View>;
  const snoozed = card.snoozedUntil && Date.parse(card.snoozedUntil) > Date.now();
  const situation = snoozed ? translate('cards:snoozedUntil', { time: new Date(card.snoozedUntil!).toLocaleString(locale) })
    : card.now?.turn === 'user' && card.now.ask?.trim() ? card.now.ask : card.now?.text ?? '';
  const node = card.assigneeAgent?.nodeId ?? card.nodeId;
  const model = card.assigneeAgent?.modelLabel ?? card.assigneeAgent?.modelPreset ?? card.modelPreset;
  return <Pressable testID={`card-desk-row-${card.id}`} accessibilityRole="button" accessibilityState={{ selected }} onPress={onPress}
    style={[{ minHeight: t.hitTarget.min, minWidth: t.hitTarget.min, flexDirection: 'row', gap: t.uiSpacing.sm, paddingVertical: t.uiSpacing.sm, paddingHorizontal: t.uiSpacing.xs,
      borderRadius: t.foundation.radius.floor, backgroundColor: selected ? t.colors.accentTint : 'transparent' }, dimmed && todayCardStyles(t).disabled]}>
    <View style={{ position: 'relative' }}>{portraitUri ? <RemoteImage source={resolveRemoteImageSource(portraitUri, serverUrl, jwt)} fallback={fallback} style={avatarStyle} /> : fallback}
      {unread ? <CardUnreadDot testID={`card-desk-unread-${card.id}`} /> : null}</View>
    <View style={{ flex: 1, minWidth: 0, gap: t.uiSpacing.xxs }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.xs }}>
        {card.number == null ? null : <Text style={{ ...t.foundation.typography.meta, color: t.colors.textSecondary }}>{`#${card.number}`}</Text>}
        <CardStatusChip card={card} />
        <Text numberOfLines={1} style={{ ...t.foundation.typography.body, color: t.colors.textPrimary, flex: 1 }}>{card.title}</Text>
      </View>
      <Text numberOfLines={1} style={{ ...t.foundation.typography.body, color: t.colors.textSecondary }}>{situation || ' '}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'nowrap' }}>
        {node ? <View style={{ flexShrink: 1, minWidth: 0 }}><StatusChip label={node} color={t.colors.textSecondary} tint={t.colors.textSecondary} /></View> : null}
        {model ? <View style={{ flexShrink: 1, minWidth: 0 }}><StatusChip label={model} color={t.colors.textSecondary} tint={t.colors.textSecondary} /></View> : null}
      </View>
    </View>
  </Pressable>;
}
