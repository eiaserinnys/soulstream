import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Animated, Pressable, StyleSheet, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import { LIVE_TIMING, liveCardProgress, liveClock, liveNodeTiles, type LiveListBinding, type LiveNode, type LiveRead, type LiveSource, type Node } from '@soulstream/chat-ui';
import type { CardDto } from '../../api/cardTypes';
import type { Session } from '../../api/types';
import { useOpenContentLink } from '../../hooks/useOpenContentLink';
import type { Translate } from '../../../../packages/i18n/src/app';
import { useTokens } from '../../theme';
import { CardStatusChip } from '../planner/CardRow';
import { sessionStatusChip } from '../SessionCardView';
import { StatusChip } from '../StatusChip';
import { ChatUiBadge, ChatUiStatsGrid } from './ChatUiDisplayParts';
import { useChatUiText, useDisplayFrame, type ChatUiPresentation } from './chatUiDisplayStyle';
import { DisplayText } from './DisplayText';
import { useLiveCardList, useLiveCards, useLiveNodes, useLiveSessions } from './useLiveBinding';

type LiveList = Extract<Node, { kind: 'list' }> & { live: LiveListBinding };
type LiveStats = Extract<Node, { kind: 'stats' }> & { live: NonNullable<Extract<Node, { kind: 'stats' }>['live']> };
type SourceKey = 'card_list' | 'card' | 'session' | 'node';
type Row = { id: string; number?: number | null; title: string; meta: string[]; badge?: ReactNode; value?: string; items?: boolean; href?: string; deleted?: boolean; muted?: boolean };

const SESSION_STATUS_KEYS: Record<string, string> = {
  running: 'ui:session.status.running',
  idle: 'ui:session.status.unknown',
  completed: 'ui:session.status.completed',
  error: 'ui:session.status.error',
};

function useReducedMotion() {
  const [reduced, setReduced] = useState(true);
  useEffect(() => {
    let alive = true;
    void AccessibilityInfo.isReduceMotionEnabled().then(value => { if (alive) setReduced(value); }).catch(() => undefined);
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduced);
    return () => { alive = false; subscription.remove(); };
  }, []);
  return reduced;
}

function usePulse() {
  const reduced = useReducedMotion();
  const opacity = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (reduced) { opacity.setValue(1); return; }
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(opacity, { toValue: 0.45, duration: 800, useNativeDriver: true }),
      Animated.timing(opacity, { toValue: 1, duration: 800, useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [opacity, reduced]);
  return opacity;
}

function LiveDot({ stale }: { stale: boolean }) {
  const t = useTokens();
  const ring = useRef(new Animated.Value(0)).current;
  const reduced = useReducedMotion();
  useEffect(() => {
    if (stale || reduced) { ring.setValue(0); return; }
    const loop = Animated.loop(Animated.timing(ring, { toValue: 1, duration: 2000, useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [reduced, ring, stale]);
  const size = t.uiSpacing.sm * 0.75;
  const color = stale ? t.colors.textDisabled : t.colors.statusRunning;
  return <View style={{ width: size, height: size }}>
    {!stale && !reduced ? <Animated.View style={{ position: 'absolute', width: size, height: size, borderRadius: t.radius.capsule, backgroundColor: color,
      opacity: ring.interpolate({ inputRange: [0, 1], outputRange: [0.6, 0] }), transform: [{ scale: ring.interpolate({ inputRange: [0, 1], outputRange: [1, 2.6] }) }] }} /> : null}
    <View style={{ width: size, height: size, borderRadius: t.radius.capsule, backgroundColor: color }} />
  </View>;
}

function LiveIndicator({ stale, at, presentation }: { stale: boolean; at: string | number; presentation: ChatUiPresentation }) {
  const t = useTokens();
  const { t: translate } = useTranslation();
  const text = useChatUiText(presentation);
  return <View testID="chat-ui-live-indicator" accessibilityValue={{ text: stale ? 'stale' : 'live' }} style={{ flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.xs, marginLeft: 'auto' }}>
    <LiveDot stale={stale} />
    <DisplayText selectable={false} style={[text.meta, { fontVariant: ['tabular-nums'] }]}>{stale ? translate('ui:chatUi.live.asOf', { time: liveClock(at) }) : translate('ui:chatUi.live.indicator')}</DisplayText>
  </View>;
}

function Notice({ children, presentation, empty }: { children: ReactNode; presentation: ChatUiPresentation; empty?: boolean }) {
  const t = useTokens();
  const { frame } = useDisplayFrame(presentation);
  return <View testID="chat-ui-live-notice" accessibilityRole={empty ? 'text' : 'alert'} style={[frame, { minHeight: t.uiSpacing.xxl * 2, paddingVertical: t.uiSpacing.md, paddingHorizontal: t.uiSpacing.lg,
    flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', alignContent: 'center', justifyContent: 'center', columnGap: t.uiSpacing.md, rowGap: t.uiSpacing.sm }]}>{children}</View>;
}

function Bone({ width, height, opacity, presentation }: { width: number | `${number}%`; height?: number; opacity: Animated.Value; presentation: ChatUiPresentation }) {
  const t = useTokens();
  const text = useChatUiText('default');
  const { line } = useDisplayFrame(presentation);
  return <Animated.View testID="chat-ui-live-bone" style={{ width, height: height ?? (text.meta.fontSize ?? 14) * 0.75, borderRadius: t.radius.capsule, backgroundColor: line, opacity }} />;
}

/** Name and live indicator share one header line; the indicator appears only once values have arrived. */
function LiveFrame<T>({ label, source, sourceKey, presentation, staleAt, skeleton, children }: {
  label?: string; source: LiveSource<T>; sourceKey: SourceKey; presentation: ChatUiPresentation;
  staleAt?: (read: Extract<LiveRead<T>, { phase: 'ready' }>) => string | number; skeleton: ReactNode; children: (data: T) => ReactNode;
}) {
  const t = useTokens();
  const { t: translate } = useTranslation();
  const text = useChatUiText(presentation);
  const { read } = source;
  const [skeletonVisible, setSkeletonVisible] = useState(false);
  useEffect(() => {
    if (read.phase !== 'loading') return;
    setSkeletonVisible(false);
    const timer = setTimeout(() => setSkeletonVisible(true), LIVE_TIMING.skeletonDelayMs);
    return () => clearTimeout(timer);
  }, [read.phase]);
  const stale = read.phase === 'ready' && (!source.online || read.refreshFailed);
  const head = label || read.phase === 'ready';
  return <View testID={`chat-ui-live-${read.phase}`}>
    {head ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.sm, marginBottom: t.uiSpacing.sm }}>
      {label ? <View style={{ flexShrink: 1, minWidth: 0 }}><DisplayLabelInline presentation={presentation}>{label}</DisplayLabelInline></View> : null}
      {read.phase === 'ready' ? <LiveIndicator stale={stale} at={staleAt ? staleAt(read) : read.receivedAt} presentation={presentation} /> : null}
    </View> : null}
    {read.phase === 'loading' ? <View style={{ opacity: skeletonVisible ? 1 : 0 }}>{skeleton}</View>
      : read.phase === 'forbidden' ? <Notice presentation={presentation}>
        <Ionicons name="lock-closed-outline" size={t.uiSpacing.lg} color={t.colors.textTertiary} />
        <DisplayText style={[text.body, { color: t.colors.textSecondary }]}>{translate(`ui:chatUi.live.forbidden.${sourceKey}`)}</DisplayText>
      </Notice>
      : read.phase === 'failed' ? <Notice presentation={presentation}>
        <Ionicons name="alert-circle-outline" size={t.uiSpacing.lg} color={t.colors.error} />
        <DisplayText style={[text.body, { color: t.colors.textSecondary }]}>{translate(`ui:chatUi.live.failed.${sourceKey}`)}</DisplayText>
        <Pressable testID="chat-ui-live-retry" accessibilityRole="button" onPress={source.retry} style={({ pressed }) => ({ minHeight: t.hitTarget.min, flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.xs,
          paddingHorizontal: t.uiSpacing.md, borderRadius: t.radius.capsule, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.secondaryAction,
          backgroundColor: pressed ? t.colors.accentTint : 'transparent' })}>
          <Ionicons name="refresh" size={t.uiSpacing.lg} color={t.colors.textPrimary} />
          <DisplayText selectable={false} style={[text.body, { fontWeight: '600' }]}>{translate('ui:chatUi.live.retry')}</DisplayText>
        </Pressable>
      </Notice>
      : read.phase === 'ready' ? children(read.data) : null}
  </View>;
}

function DisplayLabelInline({ children, presentation }: { children: string; presentation: ChatUiPresentation }) {
  const text = useChatUiText(presentation);
  return <DisplayText numberOfLines={1} style={text.label}>{children}</DisplayText>;
}

function RowSkeleton({ presentation }: { presentation: ChatUiPresentation }) {
  const t = useTokens();
  const { frame, line } = useDisplayFrame(presentation);
  const opacity = usePulse();
  return <View style={frame}>{[0, 1, 2].map(i => <View key={i} style={{ flexDirection: 'row', gap: t.uiSpacing.md, paddingVertical: t.uiSpacing.md, paddingHorizontal: t.uiSpacing.lg,
    ...(i ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: line } : {}) }}>
    <View style={{ flex: 1, gap: t.uiSpacing.md, paddingVertical: t.uiSpacing.xs }}><Bone width="60%" opacity={opacity} presentation={presentation} /><Bone width="40%" opacity={opacity} presentation={presentation} /></View>
    <Bone width={t.uiSpacing.xxl * 2} height={t.uiSpacing.lg} opacity={opacity} presentation={presentation} />
  </View>)}</View>;
}

function TileSkeleton({ presentation }: { presentation: ChatUiPresentation }) {
  const text = useChatUiText(presentation);
  const opacity = usePulse();
  const line = (height: number | undefined, width: `${number}%`, bone?: number) =>
    <View style={{ height, justifyContent: 'center' }}><Bone width={width} height={bone} opacity={opacity} presentation={presentation} /></View>;
  return <ChatUiStatsGrid presentation={presentation} tiles={[0, 1, 2].map(() => ({ label: '', text: '' }))} placeholder={<>
    {line(text.meta.lineHeight, '50%')}
    {line(text.value.lineHeight, '60%', (text.value.fontSize ?? 20) * 0.75)}
    {line(text.meta.lineHeight, '40%')}
  </>} />;
}

function LiveRows({ rows, empty, presentation }: { rows: Row[]; empty: string; presentation: ChatUiPresentation }) {
  const t = useTokens();
  const text = useChatUiText(presentation);
  const { frame, line } = useDisplayFrame(presentation);
  const openLink = useOpenContentLink();
  if (!rows.length) return <Notice presentation={presentation} empty><DisplayText style={[text.body, { color: t.colors.textTertiary }]}>{empty}</DisplayText></Notice>;
  const badgeOffset = Math.max(0, ((text.body.lineHeight ?? 0) - (t.foundation.typography.meta.lineHeight + t.uiSpacing.xxs * 2)) / 2);
  return <View style={frame}>{rows.map((row, i) => {
    const content = <>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: t.uiSpacing.md }}>
        <DisplayText testID={row.deleted ? 'chat-ui-live-deleted-title' : undefined} numberOfLines={2}
          style={[text.body, { flex: 1, minWidth: 0, fontWeight: '600' }, row.deleted ? { color: t.colors.textTertiary, textDecorationLine: 'line-through' } : null,
            row.muted ? { color: t.colors.textTertiary } : null]}>
          {row.number != null && <DisplayText style={{ color: t.colors.textTertiary, fontWeight: '500' }}>#{row.number} </DisplayText>}{row.title}
        </DisplayText>
        {row.badge ? <View style={{ marginTop: badgeOffset, maxWidth: '40%' }}>{row.badge}</View> : null}
      </View>
      {row.meta.length || row.value !== undefined ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.md }}>
        <View testID="chat-ui-live-meta" style={{ flex: 1, minWidth: 0, flexDirection: 'row', gap: t.uiSpacing.sm }}>
          {row.meta.map((part, index) => <DisplayText key={index} numberOfLines={1}
            style={[text.meta, { minWidth: 0, flexShrink: index === row.meta.length - 1 ? 0 : 1 }]}>{part}</DisplayText>)}
        </View>
        {row.value !== undefined ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.xs }}>
          {row.items ? <Ionicons name="checkbox-outline" size={t.uiSpacing.md + t.uiSpacing.xxs} color={t.colors.textSecondary} /> : null}
          <DisplayText numberOfLines={1} style={[text.meta, { fontVariant: ['tabular-nums'] }]}>{row.value}</DisplayText>
        </View> : null}
      </View> : null}
    </>;
    const rowStyle = { paddingVertical: t.uiSpacing.md, paddingHorizontal: t.uiSpacing.lg,
      ...(i ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: line } : {}) };
    return row.href
      ? <Pressable key={row.id} accessibilityRole="link" accessibilityLabel={row.title} onPress={() => { void openLink(row.href!); }}
        style={({ pressed }) => [rowStyle, { minHeight: t.hitTarget.min, alignSelf: 'stretch' }, pressed && { backgroundColor: t.colors.accentTint }]}>{content}</Pressable>
      : <View key={row.id} style={rowStyle}>{content}</View>;
  })}</View>;
}

const present = (parts: Array<string | null | undefined>) => parts.filter((part): part is string => !!part);

function CardBadge({ card }: { card: CardDto }) {
  const { t: translate } = useTranslation();
  const short = card.status === 'review' || card.status === 'awaiting_verification' || card.status === 'cancelled';
  return <CardStatusChip card={card} detail flush label={short ? translate(`app-cards:row.status.${card.status}`) : undefined} />;
}

function shortRelativeTime(iso: string, translate: Translate): string {
  const minutes = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60_000));
  if (minutes < 1) return translate('app-chat:relativeTime.justNow');
  if (minutes < 60) return translate('app-chat:relativeTime.minutesAgo', { count: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return translate('app-chat:relativeTime.hoursAgo', { count: hours });
  return translate('app-chat:relativeTime.daysAgo', { count: Math.floor(hours / 24) });
}

function cardRow(card: CardDto, translate: Translate): Row {
  const progress = liveCardProgress(card.items);
  return {
    id: card.id, number: card.number, title: card.title,
    meta: present([card.assigneeAgent?.agentName ?? card.assigneeAgentId, card.nodeId, shortRelativeTime(card.updatedAt, translate)]),
    badge: <CardBadge card={card} />,
    ...(progress ? { value: progress, items: true } : {}),
    href: `/?card=${encodeURIComponent(card.id)}`,
  };
}

function deletedRow(id: string, card: CardDto | undefined, translate: Translate): Row {
  if (!card) return { id, title: translate('ui:chatUi.live.deletedCard'), muted: true, meta: [] };
  return { id, number: card.number, title: card.title, deleted: true,
    meta: present([card.assigneeAgent?.agentName ?? card.assigneeAgentId, card.nodeId]),
    badge: <ChatUiBadge label={translate('ui:chatUi.live.deleted')} tone="neutral" /> };
}

function SessionBadge({ status }: { status: string }) {
  const t = useTokens();
  const { t: translate } = useTranslation();
  const chip = sessionStatusChip(status, t);
  const key = SESSION_STATUS_KEYS[status];
  return <StatusChip label={key ? translate(key) : chip.label} color={chip.color} tint={chip.color} flush />;
}

function sessionRow(session: Session, translate: Translate): Row {
  const title = session.displayName || session.agentName || session.agentSessionId;
  return {
    id: session.agentSessionId, title,
    meta: present([session.agentName === title ? undefined : session.agentName, session.nodeId, session.updatedAt ? shortRelativeTime(session.updatedAt, translate) : undefined]),
    badge: <SessionBadge status={session.status} />,
    href: `/?session=${encodeURIComponent(session.agentSessionId)}`,
  };
}

function nodeRow(node: LiveNode, translate: Translate): Row {
  return {
    id: node.nodeId, title: node.nodeId, meta: [translate('ui:chatUi.live.sessionCount', { count: node.sessionCount ?? 0 })],
    badge: node.connected ? <ChatUiBadge label={translate('ui:chatUi.live.connected')} tone="good" />
      : <ChatUiBadge label={translate('ui:chatUi.live.disconnected')} tone="neutral" />,
    ...(node.resources ? { value: translate('ui:chatUi.live.cpuValue', { value: Math.round(node.resources.cpu.usagePercent) }) } : {}),
  };
}

const newestCollected = (nodes: LiveNode[], fallback: number) =>
  nodes.reduce<string | number>((latest, node) => node.resources && Date.parse(node.resources.collectedAt) > new Date(latest).getTime() ? node.resources.collectedAt : latest, 0) || fallback;

type PartProps = { node: LiveList; presentation: ChatUiPresentation };

function CardListPart({ node, presentation, live }: PartProps & { live: Extract<LiveListBinding, { source: 'card_list' }> }) {
  const { t: translate } = useTranslation();
  const source = useLiveCardList(live);
  return <LiveFrame label={node.label} source={source} sourceKey="card_list" presentation={presentation} skeleton={<RowSkeleton presentation={presentation} />}>
    {cards => <LiveRows rows={cards.map(card => cardRow(card, translate))} empty={translate(!live.statuses && !live.include_completed
      ? 'ui:chatUi.live.empty.card_list' : 'ui:chatUi.live.empty.cards')} presentation={presentation} />}
  </LiveFrame>;
}

function CardsPart({ node, presentation, ids }: PartProps & { ids: string[] }) {
  const { t: translate } = useTranslation();
  const source = useLiveCards(ids);
  return <LiveFrame label={node.label} source={source} sourceKey="card" presentation={presentation} skeleton={<RowSkeleton presentation={presentation} />}>
    {entries => <LiveRows rows={entries.map(entry => entry.deleted || !entry.card ? deletedRow(entry.id, entry.card, translate) : cardRow(entry.card, translate))}
      empty={translate('ui:chatUi.live.empty.cards')} presentation={presentation} />}
  </LiveFrame>;
}

function SessionsPart({ node, presentation, ids }: PartProps & { ids: string[] }) {
  const { t: translate } = useTranslation();
  const source = useLiveSessions(ids);
  return <LiveFrame label={node.label} source={source} sourceKey="session" presentation={presentation} skeleton={<RowSkeleton presentation={presentation} />}>
    {sessions => <LiveRows rows={sessions.map(session => sessionRow(session, translate))} empty={translate('ui:chatUi.live.empty.session')} presentation={presentation} />}
  </LiveFrame>;
}

function NodesPart({ node, presentation, ids }: PartProps & { ids: string[] | undefined }) {
  const { t: translate } = useTranslation();
  const source = useLiveNodes();
  return <LiveFrame label={node.label} source={source} sourceKey="node" presentation={presentation} skeleton={<RowSkeleton presentation={presentation} />}
    staleAt={read => newestCollected(read.data, read.receivedAt)}>
    {nodes => <LiveRows rows={nodes.filter(item => !ids || ids.includes(item.nodeId)).map(item => nodeRow(item, translate))}
      empty={translate('ui:chatUi.live.empty.node')} presentation={presentation} />}
  </LiveFrame>;
}

export function ChatUiLiveList({ node, presentation }: PartProps) {
  const live = node.live;
  switch (live.source) {
    case 'card_list': return <CardListPart node={node} presentation={presentation} live={live} />;
    case 'card': return <CardsPart node={node} presentation={presentation} ids={live.card_ids} />;
    case 'session': return <SessionsPart node={node} presentation={presentation} ids={live.session_ids} />;
    case 'node': return <NodesPart node={node} presentation={presentation} ids={live.node_ids} />;
  }
}

export function ChatUiLiveStats({ node, presentation }: { node: LiveStats; presentation: ChatUiPresentation }) {
  const t = useTokens();
  const { t: translate } = useTranslation();
  const text = useChatUiText(presentation);
  const source = useLiveNodes();
  const target = (nodes: LiveNode[]) => nodes.find(item => item.nodeId === node.live.node_id);
  return <LiveFrame label={node.label} source={source} sourceKey="node" presentation={presentation} skeleton={<TileSkeleton presentation={presentation} />}
    staleAt={read => target(read.data)?.resources?.collectedAt ?? read.receivedAt}>
    {nodes => {
      const tiles = liveNodeTiles(target(nodes)?.resources);
      if (!tiles) return <Notice presentation={presentation} empty><DisplayText style={[text.body, { color: t.colors.textTertiary }]}>{translate(target(nodes) ? 'ui:chatUi.live.empty.resources' : 'ui:chatUi.live.empty.node')}</DisplayText></Notice>;
      return <ChatUiStatsGrid presentation={presentation} tiles={tiles.map(tile => tile.key === 'cpu'
        ? { label: translate('ui:chatUi.live.cpu'), text: tile.value, symbol: tile.unit, note: translate('ui:chatUi.live.cores', { count: tile.cores }), tone: tile.tone }
        : tile.key === 'memory' ? { label: translate('ui:chatUi.live.memory'), text: tile.value, symbol: tile.unit,
          note: translate('ui:chatUi.live.memoryOf', { total: tile.totalGiB }), tone: tile.tone }
        : { label: translate('ui:chatUi.live.diskFree'), text: tile.value, symbol: tile.unit,
          note: translate('ui:chatUi.live.diskThreshold', { value: tile.thresholdGiB }), tone: tile.tone })} />;
    }}
  </LiveFrame>;
}
