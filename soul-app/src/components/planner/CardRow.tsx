import { cardNowText } from '../../i18n/cardNowText';
import { isCardWaitingForSignIn } from '../../../../packages/soul-ui/src/lib/card-sign-in-wait';
import {cardExecutionState,subscribeCardWrites} from '../../lib/card-transition';
import { useMemo, useSyncExternalStore } from 'react';
import { Text, Pressable, View, StyleSheet } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import type { ApiClient } from '../../api/client';
import type { CardDto } from '../../api/cardTypes';
import { useTranslation } from 'react-i18next';
import { useCardTransition } from '../../hooks/useCardTransition';
import { useSessionStore } from '../../store/sessionStore';
import { useSettingsStore } from '../../store/settingsStore';
import { useAuthStore } from '../../store/authStore';
import { useAgentPortraitResolver } from '../../store/agentPortraitStore';
import { resolveRemoteImageSource } from '../../lib/remote-image';
import { RemoteImage } from '../RemoteImage';
import { decodeAuthJwt } from '../../auth/jwt-payload';
import { createPlannerVisualRoles, useTokens } from '../../theme';
import type { ColorScheme } from '../../theme/colors';
import { GlassButton } from '../GlassSurface';
import { makeSessionCardStyles } from '../sessionCardFrame';
import { AppGlassCard } from '../AppGlassCard';
import { useCardDetail } from '../../hooks/useCardDetail';
import { resolveSessionModelLabel, resolveSessionAgentLabel, resolveSessionCardAvatar } from '../sessionCardDisplay';
import { formatRelativeTime } from '../../lib/relative-time';
import { CardRequestView } from './CardRequestView';
import { CardReportView } from './CardReportView';
import { cardAskPreview, cardItemDisplayColor, EMPTY_PENDING_ITEM_CONFIRMATIONS, summarizeCardItems } from '../../lib/card-check-item-summary';
import { useCardStore } from '../../store/cardStore';
import { StatusChip } from '../StatusChip';
import { CardUnreadDot } from '../persistent/CardUnreadDot';
import { STATUS_DOT_SIZE } from '../chat/StatusDot';
import { AttachmentReadContextProvider } from '../../navigation/ContentLinkContexts';

const SHORT_TITLE_STATUSES: ReadonlySet<CardDto['status']> = new Set(['review', 'awaiting_verification', 'cancelled']);
const SHORT_POSTIT_STATUSES: ReadonlySet<string> = new Set(['blockedQuestion', 'awaiting_verification', 'review']);

export function CardStatusChip({ card, title = false, board = false, postIt = false, detail = false, label, colors, tone, surface, testID, flush = false }: { card: Pick<CardDto, 'id' | 'status' | 'blockedKind' | 'now'>; testID?: string; title?: boolean; board?: boolean; postIt?: boolean; detail?: boolean; label?: string; colors?: ColorScheme; tone?: 'error'; surface?: string; flush?: boolean }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const execution = useSyncExternalStore(subscribeCardWrites, () => cardExecutionState(card.id), () => undefined);
  const palette = colors ?? t.colors;
  const color = tone === 'error' ? palette.errorText : colors ? card.status === 'review' ? palette.warningText : card.status === 'running' ? palette.successText
    : card.status === 'blocked' ? palette.warningText : palette.textMuted
    : card.status === 'review' ? t.colors.warningText : card.status === 'running' ? t.colors.successText
    : card.status === 'blocked' ? t.colors.warningText : t.colors.textMuted;
  const capsuleColor = tone === 'error' ? t.colors.error : card.status === 'running' ? t.colors.statusRunning : card.status === 'review' ? t.colors.warning : card.status === 'done'
    ? t.colors.statusCompleted : card.status === 'blocked' ? t.colors.warning : t.colors.statusIdle;
  const postItStatus = card.status === 'blocked' && card.blockedKind === 'question' ? 'blockedQuestion' : card.status;
  const text = isCardWaitingForSignIn(card)
    ? translate('cards:authWait') : label ?? (
    execution?.phase === 'pending' ? translate('cards:starting')
      : postIt && SHORT_POSTIT_STATUSES.has(postItStatus) ? translate(`app-cards:postit.status.${postItStatus}`)
      : board && card.status === 'todo' ? translate('cards:draft')
        : board && card.status === 'review' ? translate('cards:status.review')
          : card.status === 'blocked' && card.blockedKind === 'question' ? (board ? `${translate('cards:blocked')}, ${translate('cards:question')}` : translate('cards:question'))
            : title && SHORT_TITLE_STATUSES.has(card.status) ? translate(`app-cards:row.status.${card.status}`)
              : translate(`cards:status.${card.status}`)
  );
  if (detail) return <StatusChip testID={testID} label={text} color={color} tint={capsuleColor} surface={surface} flush={flush} />;
  return <Text testID={testID} style={{ ...t.foundation.typography.meta, color,
    ...(title ? { ...t.foundation.typography.cardTitle, marginRight: t.uiSpacing.sm } : {}),
    fontWeight: '700' }} numberOfLines={1}>{text}</Text>;
}

type CardRowSharedProps = {
  api: ApiClient | null;
  card: CardDto;
  onOpen(): void;
  today?: boolean;
  queueIndex?: number;
  board?: boolean;
};

type CardRowProps = CardRowSharedProps & (
  | { variant?: 'default'; summaryNumberTemplate?: never }
  | { variant: 'summary'; summaryNumberTemplate?: string; unread?: boolean }
);

export function CardRow(props: CardRowProps) {
  if (props.variant === 'summary') return <SummaryCardRow {...props} />;
  return <StandardCardRow {...props} />;
}

function SummaryCardRow({ card, onOpen, summaryNumberTemplate, unread }: CardRowSharedProps & { summaryNumberTemplate?: string; unread?: boolean }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const pressedColor = createPlannerVisualRoles(t).grouped.pressedColor;
  const assigned = useSessionStore((state) => card.assigneeSessionId ? state.sessions[card.assigneeSessionId] : undefined);
  const serverUrl = useSettingsStore((state) => state.serverUrl);
  const jwt = useAuthStore((state) => state.jwt);
  const portraits = useAgentPortraitResolver();
  const profile = useMemo(() => decodeAuthJwt(jwt), [jwt]);
  const agentId = assigned?.agentId ?? card.assigneeAgentId;
  const identity = { agentSessionId: card.assigneeSessionId ?? card.id, agentId, agentName: assigned?.agentName,
    agentPortraitUrl: portraits.forSession(assigned?.agentPortraitUrl, agentId) || null };
  const avatar = resolveSessionCardAvatar(identity, serverUrl);
  const human = card.assigneeKind === 'human';
  const uri = human ? profile?.picture : avatar.uri;
  const assignee = human ? card.assigneeUserId ?? profile?.name ?? translate('cards:user') : agentId ? resolveSessionAgentLabel(identity) : '';
  const hasAssignee = human || !!agentId || !!card.assigneeSessionId;
  const fallback = human ? assignee[0] : avatar.fallbackChar;

  return <Pressable
    testID={`card-row-${card.id}-summary`}
    accessibilityRole="button"
    accessibilityLabel={translate('app-cards:row.summary', { title: `${card.number == null ? '' : `#${card.number} `}${card.title}` })}
    onPress={onOpen}
    style={({ pressed }) => ({ minHeight: t.hitTarget.min, flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.xs,
      marginHorizontal: -t.uiSpacing.sm, paddingHorizontal: t.uiSpacing.sm,
      backgroundColor: pressed ? pressedColor : 'transparent' })}
  >
    {card.number == null ? null : <View style={{ position: 'relative', flexShrink: 0 }}>
      <Text testID={`card-${card.id}-number-reserve`} style={{ ...t.foundation.typography.meta, color: t.colors.textSecondary,
        fontVariant: ['tabular-nums'], flexShrink: 0, opacity: 0 }} numberOfLines={1} accessible={false}
        accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
        {summaryNumberTemplate ?? `#${card.number}`}
      </Text>
      <Text testID={`card-${card.id}-number`} style={{ ...t.foundation.typography.meta, color: t.colors.textSecondary,
        fontVariant: ['tabular-nums'], position: 'absolute', left: 0, top: 0, flexShrink: 0 }} numberOfLines={1}>
        #{card.number}
      </Text>
    </View>}
    <Text testID={`card-${card.id}-summary-title`} style={{ ...t.foundation.typography.body, color: t.colors.textPrimary, flex: 1, minWidth: 0 }} numberOfLines={1}>
      {card.title}
    </Text>
    {hasAssignee || unread ? <View style={{ position: 'relative' }}>
    {hasAssignee ? uri
      ? <RemoteImage testID={`card-${card.id}-avatar`} source={resolveRemoteImageSource(uri, serverUrl, jwt)}
        style={{ width: t.avatarSize.compact, height: t.avatarSize.compact, borderRadius: t.foundation.radius.capsule, flexShrink: 0 }} />
      : <View testID={`card-${card.id}-avatar`} style={{ width: t.avatarSize.compact, height: t.avatarSize.compact,
        borderRadius: t.foundation.radius.capsule, flexShrink: 0, alignItems: 'center', justifyContent: 'center',
        borderWidth: StyleSheet.hairlineWidth, borderColor: t.persistentSession.line, backgroundColor: t.persistentSession.panel }}>
        <Text style={{ ...t.foundation.typography.meta, color: t.colors.textSecondary }}>{fallback}</Text>
      </View> : null}
    {unread ? <CardUnreadDot testID={`card-unread-${card.id}`} /> : null}
    </View> : null}
  </Pressable>;
}

function StandardCardRow({ api, card, onOpen, today, queueIndex, board = false }: CardRowSharedProps) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeSessionCardStyles(t, true), [t]);
  const { detail } = useCardDetail(api, board ? null : card.id);
  const pendingItemConfirmations = useCardStore((state) => state.pendingItemConfirmations[card.id] ?? EMPTY_PENDING_ITEM_CONFIRMATIONS);
  const folders = useSessionStore((state) => state.catalog.folders);
  const assigned = useSessionStore((state) => card.assigneeSessionId ? state.sessions[card.assigneeSessionId] : undefined);
  const serverUrl = useSettingsStore((state) => state.serverUrl);
  const jwt = useAuthStore((state) => state.jwt);
  const portraits = useAgentPortraitResolver();
  const profile = useMemo(() => decodeAuthJwt(jwt), [jwt]);
  const itemSummary = useMemo(() => summarizeCardItems(card.items, pendingItemConfirmations), [card.items, pendingItemConfirmations]);
  const askPreview = cardAskPreview(itemSummary.needsReview, card.now?.ask);
  const agentId = assigned?.agentId ?? card.assigneeAgentId;
  const nodeId = assigned?.nodeId ?? card.nodeId;
  const identity = { agentSessionId: card.assigneeSessionId ?? card.id, agentId, agentName: assigned?.agentName,
    agentPortraitUrl: portraits.forSession(assigned?.agentPortraitUrl, agentId) || null };
  const avatar = resolveSessionCardAvatar(identity, serverUrl);
  const human = card.assigneeKind === 'human';
  const uri = human ? profile?.picture : avatar.uri;
  const assignee = human ? card.assigneeUserId ?? profile?.name ?? translate('cards:user') : agentId ? resolveSessionAgentLabel(identity) : translate('cards:unassigned');
  const model = resolveSessionModelLabel(assigned ?? {}) ?? assigned?.modelPreset ?? card.modelPreset ?? translate('cards:defaultModel');
  const metadata = [today ? folders.find((folder) => folder.id === card.folderId)?.name : null,
    assignee, nodeId, model].filter(Boolean).join(' · ');
  const report = detail?.reports.reduce((latest, item) => !latest || item.createdAt >= latest.createdAt ? item : latest, undefined as typeof detail.reports[number] | undefined);
  const comment = detail?.comments?.reduce((latest, item) => !latest || item.createdAt >= latest.createdAt ? item : latest, undefined as NonNullable<typeof detail.comments>[number] | undefined);
  const nowText = cardNowText(card.now);
  const preview = (nowText || report?.title || comment?.body || card.request).split('\n')[0];
  const { transition, pending } = useCardTransition(api, card.id);
  const time = <Text style={styles.time} numberOfLines={1}>{formatRelativeTime(card.updatedAt)}</Text>;
  const complete = card.status === 'review' ? <GlassButton iconOnly size={board ? 'compact' : 'card'} borderRadius={t.foundation.radius.capsule} accessibilityLabel={translate('cards:complete')}
    disabled={!api} busy={pending} surfaceTestID={`card-${card.id}-완료-visual`} onPress={() => { // i18n-ignore: 시험이 쓰는 testID 값
      void transition(card, 'done');
    }}><Ionicons name="checkmark" size={t.iconSize.standard} color={t.colors.textSecondary} /></GlassButton> : null;
  const identityContent = <>
      {uri ? <RemoteImage testID={`card-${card.id}-avatar`} source={resolveRemoteImageSource(uri, serverUrl, jwt)} style={styles.avatar} />
        : <View testID={`card-${card.id}-avatar`} style={[styles.avatar, styles.avatarFallback]}><Text style={styles.avatarFallbackText}>{human ? assignee[0] : avatar.fallbackChar}</Text></View>}
      <View style={styles.content}>
        <View style={styles.primaryColumn}>
          <View style={styles.titleRow}>{board ? null : <CardStatusChip card={card} title />}<Text testID={board ? `card-${card.id}-board-title` : undefined} style={styles.name} numberOfLines={1}>{card.title}</Text></View>
          <View style={[styles.identityRow, board && { minHeight: t.hitTarget.min }]}>
            <Text style={[styles.identity, board && { flex: 1 }]} numberOfLines={1}>{metadata}</Text>
            {itemSummary.total ? <CardItemSummary card={card} summary={itemSummary} /> : null}
            {board ? <View testID={`card-${card.id}-board-actions`} style={{ flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.xs }}>
              {time}{complete}
            </View> : null}
          </View>
          <View style={styles.contextRow}>{board ? <CardStatusChip card={card} board /> : <Text testID={`card-${card.id}-preview`} style={styles.context} numberOfLines={1}>{preview}</Text>}</View>
          {!board && card.now?.turn === 'user' && askPreview ? <Text testID={`card-${card.id}-ask-preview`} accessibilityLabel={askPreview} style={styles.context} numberOfLines={1}>
            {askPreview}
          </Text> : null}
        </View>
        {board ? null : <View style={styles.rightRail}>{complete}{time}</View>}
      </View>
  </>;
  return <AppGlassCard testID={`card-row-${card.id}`} style={styles.cardSurface} isInteractive>
    <Pressable testID={`card-row-${card.id}-layout`} style={board ? undefined : styles.card} onPress={onOpen} accessibilityLabel={translate('app-cards:row.detail', { title: card.title })}>
      {board ? <>
        <View style={styles.card}>{identityContent}</View>
        <AttachmentReadContextProvider context={{ type: 'card', id: card.id }}><View testID={`card-${card.id}-board-body`} style={{ paddingHorizontal: styles.card.paddingHorizontal, paddingBottom: styles.card.paddingVertical, gap: t.uiSpacing.md }}>
          <CardRequestView request={card.request} attachments={card.attachments} />
          {card.now ? <Text testID={`card-${card.id}-now-preview`} style={{ ...t.foundation.typography.body, color: t.colors.textPrimary }} numberOfLines={1}>{nowText}</Text>
            : card.latestActivity ? <View style={{ gap: t.uiSpacing.xs }}>
            <Text style={{ ...t.foundation.typography.meta, color: t.colors.textSecondary }}>{translate(card.latestActivity.kind === 'report' ? 'app-cards:row.latestReport' : 'app-cards:row.latestInstruction')}</Text>
            {card.latestActivity.format === 'html' ? <CardReportView report={{ ...card.latestActivity, id: `${card.id}-activity`, cardId: card.id, title: '' }} />
              : <CardRequestView request={card.latestActivity.body} />}
          </View> : null}
          {card.now?.turn === 'user' && askPreview ? <Text testID={`card-${card.id}-board-ask-preview`} accessibilityLabel={askPreview} style={{ ...t.foundation.typography.meta, color: t.colors.textSecondary }} numberOfLines={1}>
            {askPreview}
          </Text> : null}
        </View></AttachmentReadContextProvider>
      </> : identityContent}
    </Pressable>
  </AppGlassCard>;
}

function CardItemSummary({ card, summary }: { card: CardDto; summary: ReturnType<typeof summarizeCardItems> }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  return <View testID={`card-${card.id}-item-summary`} style={{ flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.xxs }}>
    {summary.unconfirmed.map((item) => <View key={item.id} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={{ width: STATUS_DOT_SIZE, height: STATUS_DOT_SIZE, borderRadius: t.foundation.radius.capsule,
        backgroundColor: cardItemDisplayColor(item.display, t.colors) }} />)}
    {summary.confirmed ? <Text style={{ ...t.foundation.typography.meta, color: t.colors.textSecondary }}>{translate('cards:confirmedCount', { count: summary.confirmed })}</Text> : null}
  </View>;
}
