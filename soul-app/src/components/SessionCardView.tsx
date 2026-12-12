import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator,
  View,
  Text,
  Pressable,
  type GestureResponderEvent,
} from 'react-native';
import Animated from 'react-native-reanimated';
import type { Session } from '../api/types';
import { getSessionDisplayName } from '../lib/session-display-name';
import { useTokens } from '../theme';
import { useAgentPortraitResolver } from '../store/agentPortraitStore';
import { resolveRemoteImageSource } from '../lib/remote-image';
import { RemoteImage } from './RemoteImage';
import {
  resolveSessionCardAvatar,
  resolveSessionCardCaller,
  resolveSessionAgentLabel,
  resolveSessionModelLabel,
} from './sessionCardDisplay';
import { StatusPulseShimmer, useStatusPulseDecoration, withAlphaColor } from './StatusPulseDecoration';
import { makeSessionCardStyles } from './sessionCardFrame';
import { AppGlassCard } from './AppGlassCard';
import { CompactTouchTarget } from './CompactTouchTarget';
import { StatusChip } from './StatusChip';
import { translate as appTranslate } from '../i18n/appI18n';
import { SESSION_STATUS_KEYS } from '../lib/session-status-keys';
import { formatRelativeTime, formatShortRelativeTime } from '../lib/relative-time';
import { sessionNeedsReview } from '../lib/session-review';
import { getSessionFeedActivityTimestamp } from '../lib/session-feed-activity';

export interface SessionCardProps {
  session: Session;
  animationActive?: boolean;
  onPress: () => void;
  onLongPress?: () => void;
  testID?: string;
  surfaceTestID?: string;
  avatarTestID?: string;
  timeTestID?: string;
  small?: boolean;
  embedded?: boolean;
  surfaceRole?: 'canvas';
  /** 피드 폭 < 400pt. 시간을 identity 행으로 옮기고 빈 상태 열을 접는다. */
  narrow?: boolean;
  accessibilityLabelPrefix?: string;
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/** Session status chip label and color, shared with the live session rows in chat answers. */
export function sessionStatusChip(status: string, t: ReturnType<typeof useTokens>): { label: string; color: string } {
  const color = status === 'running' ? t.colors.statusRunning : status === 'completed' ? t.colors.statusCompleted
    : status === 'error' ? t.colors.statusError : t.colors.statusIdle;
  const labelKey = SESSION_STATUS_KEYS[status];
  return { label: labelKey ? appTranslate(labelKey) : status, color };
}

export function SessionCardView({
  session,
  animationActive = true,
  onPress,
  onLongPress,
  testID = 'session-card-pressable',
  surfaceTestID,
  avatarTestID = 'session-card-agent-avatar',
  timeTestID = 'session-card-time',
  small = false,
  embedded = false,
  surfaceRole,
  narrow = false,
  accessibilityLabelPrefix,
  folderName, serverUrl, jwt, review,
}: SessionCardProps & {
  folderName: string | null; serverUrl: string; jwt: string | null;
  review: { acknowledge(): Promise<void>; inFlight: boolean };
}) {
  const { t: translate, i18n } = useTranslation();
  const t = useTokens();
  const styles = useMemo(
    () => makeSessionCardStyles(t, embedded, small),
    [small, embedded, t],
  );

  // 표시명 폴백 정본은 lib/session-display-name.ts (카드·채팅 헤더 공용).
  const displayName = getSessionDisplayName(session, session.agentSessionId);
  const { label: statusLabel, color: statusColor } = sessionStatusChip(session.status, t);
  const agentLabel = resolveSessionAgentLabel(session);

  const portraits = useAgentPortraitResolver();
  const avatar = useMemo(
    () => resolveSessionCardAvatar({ ...session, agentPortraitUrl: portraits.normalize(session.agentPortraitUrl) }, serverUrl),
    [session.agentName, session.agentId, session.agentSessionId, session.agentPortraitUrl, serverUrl, portraits],
  );

  const caller = useMemo(
    () => resolveSessionCardCaller(session, serverUrl),
    [session.callerSessionId, session.userName, session.userPortraitUrl, serverUrl, i18n.language],
  );

  const isRunning = session.status === 'running';
  const needsReview = sessionNeedsReview(session);
  const firstPendingAttention = session.pendingAttentions?.[0];
  const pendingAttentionCount = session.pendingAttentions?.length ?? 0;
  const attentionCount = pendingAttentionCount > 1
    ? ` ${pendingAttentionCount > 99 ? '99+' : pendingAttentionCount}`
    : '';
  const pendingAttentionLabel = pendingAttentionCount > 0
    ? `${translate('app-sessions:sessionCard.needsReply')}${attentionCount}`
    : null;
  const { acknowledge: acknowledgeSessionReview, inFlight: acknowledgingReview } =
    review;
  const [cardWidth, setCardWidth] = useState(0);
  const successHex = t.colors.statusRunning;
  const decoration = useStatusPulseDecoration({
    isRunning,
    animationActive,
    cardWidth,
    successColor: successHex,
    staticBackground: styles.card.backgroundColor,
    staticBorder: styles.card.borderColor,
    staticShadowOpacity: styles.card.shadowOpacity,
    staticElevation: styles.card.elevation,
  });

  const acknowledgeReview = (event: GestureResponderEvent) => {
    event.stopPropagation();
    void acknowledgeSessionReview();
  };
  const modelLabel = resolveSessionModelLabel(session);
  const activityTimestamp = getSessionFeedActivityTimestamp(session) ?? '';
  // 모델 라벨은 에이전트 이름 바로 옆에 둔다 — 에이전트 이름만으로는
  // 실행 모델을 알 수 없다는 것이 이 표시의 출발점이라 둘이 붙어 있어야 한다.
  const identityText = [agentLabel, modelLabel, caller.requestLabel]
    .filter(Boolean)
    .join(' · ');
  const contextText = [folderName, session.nodeId].filter(Boolean).join(' · ');
  const accessibilityLabel = [
    accessibilityLabelPrefix,
    displayName,
    pendingAttentionCount > 0
      ? `${translate('app-shell:sessionFeedScreen.needsAReply')}${attentionCount}`
      : needsReview ? translate('app-sessions:sessionCard.needsReview') : statusLabel,
    firstPendingAttention?.title,
    firstPendingAttention?.requiresDetail ? translate('ui:attention.openDetails') : null,
    agentLabel,
    caller.accessibilityLabel,
    contextText,
    modelLabel,
    session.historyArchived ? translate('app-sessions:sessionCard.historyArchived') : null,
    formatRelativeTime(activityTimestamp),
  ].filter(Boolean).join(', ');

  const avatarView = (avatar.uri ? (
        <RemoteImage
          testID={avatarTestID}
          source={resolveRemoteImageSource(avatar.uri, serverUrl, jwt)}
          style={styles.avatar}
        />
      ) : (
        <View testID={avatarTestID} style={[styles.avatar, styles.avatarFallback]}>
          <Text style={styles.avatarFallbackText}>{avatar.fallbackChar}</Text>
        </View>
      ));

  return (
    <AppGlassCard role={surfaceRole} testID={surfaceTestID} style={styles.cardSurface} isInteractive>
      <AnimatedPressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        style={[styles.card, decoration.animatedStyle]}
        onPress={onPress}
        onLongPress={onLongPress}
        onLayout={(e) => {
          const next = e.nativeEvent.layout.width;
          // 동일 폭 재발화 시 setState 스킵 — 백그라운드 진입 중 surface 재측정으로
          // 같은 width onLayout이 다시 들어와 불필요한 리렌더를 유발하는 것을 차단.
          setCardWidth((prev) => (prev === next ? prev : next));
        }}
        android_ripple={{ color: t.colors.border }}
      >
      {decoration.showShimmer ? <StatusPulseShimmer testID="session-card-shimmer-layer"
        borderRadius={t.radius.floor} color={decoration.shimmerColor} style={decoration.shimmerStyle} /> : null}

      {avatarView}
      <View style={styles.content}>
        <View style={styles.primaryColumn}>
          <View testID="session-card-title-row" style={styles.titleRow}>
            <Text
              testID="session-card-title"
              style={styles.name}
              numberOfLines={1}
              ellipsizeMode="tail"
            >
              {displayName}
            </Text>
          </View>
          <View testID="session-card-identity-row" style={narrow ? [styles.identityRow, { justifyContent: 'space-between', gap: t.uiSpacing.sm }] : styles.identityRow}>
            <Text
              testID="session-card-identity"
              style={styles.identity}
              numberOfLines={1}
              ellipsizeMode="tail"
            >
              {small ? [agentLabel, session.nodeId, modelLabel ?? session.modelPreset].filter(Boolean).join(' · ') : identityText}
            </Text>
            {narrow ? (
              <Text testID={timeTestID} style={styles.time} numberOfLines={1}>
                {formatShortRelativeTime(activityTimestamp)}
              </Text>
            ) : null}
          </View>
          {!small && <View testID="session-card-context-row" style={styles.contextRow}>
            <Text
              testID="session-card-context"
              style={styles.context}
              numberOfLines={1}
              ellipsizeMode="tail"
            >
              {contextText}
            </Text>
          </View>}
          {session.historyArchived ? (
            <View testID="session-card-archive-row" style={{ alignSelf: 'flex-start', marginTop: t.uiSpacing.xxs }}>
              <StatusChip
                testID="session-card-archived-chip"
                label={translate('app-sessions:sessionCard.historyArchived')}
                color={t.colors.textSecondary}
                tint={t.colors.textSecondary}
                accessibilityHint={translate('app-sessions:sessionCard.historyArchivedHint')}
                size="small"
                flush
              />
            </View>
          ) : null}
        </View>
        {!narrow || needsReview ? (
        <View testID="session-card-right-rail" style={styles.rightRail}>
          {pendingAttentionLabel ? (
            <View
              testID="session-card-status-chip"
              style={[styles.statusChip, styles.attentionChip]}
            >
              <Text style={[styles.statusChipText, styles.attentionChipText]}>
                {pendingAttentionLabel}
              </Text>
            </View>
          ) : needsReview ? (
            <CompactTouchTarget
              testID="session-card-review-ack"
              accessibilityRole="button"
              accessibilityLabel={translate('app-sessions:sessionCard.acknowledgeResult')}
              accessibilityHint={translate('app-sessions:sessionCard.acknowledgeHint')}
              disabled={acknowledgingReview}
              onPress={acknowledgeReview}
              frameStyle={styles.reviewTouchFrame}
              surfaceStyle={styles.reviewButton}
              surfaceTestID="session-card-status-chip"
            >
              {acknowledgingReview ? (
                <ActivityIndicator size="small" color={t.colors.warningText} />
              ) : (
                <Text style={styles.reviewButtonText}>{translate('app-sessions:sessionCard.reviewButton')}</Text>
              )}
            </CompactTouchTarget>
          ) : (
            <View
              testID="session-card-status-chip"
              style={[
                styles.statusChip,
                { backgroundColor: withAlphaColor(statusColor, 0.12) },
              ]}
            >
              <Text style={[styles.statusChipText, { color: statusColor }]}>
                {statusLabel}
              </Text>
            </View>
          )}
          {!narrow ? (
            <Text testID={timeTestID} style={styles.time} numberOfLines={1}>
              {formatShortRelativeTime(activityTimestamp)}
            </Text>
          ) : null}
        </View>
        ) : null}
      </View>
      </AnimatedPressable>
    </AppGlassCard>
  );
}
