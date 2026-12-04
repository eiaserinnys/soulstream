import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import type { Session } from '../../api/types';
import { resolveRemoteImageSource } from '../../lib/remote-image';
import { useAgentPortraitResolver } from '../../store/agentPortraitStore';
import { useAuthStore } from '../../store/authStore';
import { useSettingsStore } from '../../store/settingsStore';
import { useTokens } from '../../theme';
import { RemoteImage } from '../RemoteImage';
import { StatusChip } from '../StatusChip';
import { sessionStatusChip } from '../SessionCardView';
import { resolveSessionCardAvatar, resolveSessionModelLabel } from '../sessionCardDisplay';
import { cardDetailStyles } from './CardDetail.styles';

export function CardSessionLine({ session, onOpenSession }: { session: Session; onOpenSession?(id: string): void }) {
  const t = useTokens();
  const { t: translate } = useTranslation();
  const [width, setWidth] = useState(0);
  const serverUrl = useSettingsStore(state => state.serverUrl);
  const jwt = useAuthStore(state => state.jwt);
  const portraits = useAgentPortraitResolver();
  const avatar = resolveSessionCardAvatar({ ...session, agentPortraitUrl: portraits.forSession(session.agentPortraitUrl, session.agentId) || null }, serverUrl);
  const name = session.agentName || session.displayName || session.agentId || session.agentSessionId;
  const model = resolveSessionModelLabel(session);
  const status = sessionStatusChip(session.status, t);
  const inactive = session.status !== 'running';
  const activity = session.lastActivity;
  const tool = activity?.kind === 'tool' ? activity.text.match(/^(\S+)(?:\s+([\s\S]*))?$/) : null;
  const detailStyles = cardDetailStyles(t);
  const chipTextStyle = [detailStyles.chipText, inactive && { color: t.colors.textPrimary }];
  const styles = useMemo(() => StyleSheet.create({ row: { minHeight: t.hitTarget.min, minWidth: t.hitTarget.min, flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.sm } }), [t]);
  const avatarStyle = { width: t.avatarSize.message, height: t.avatarSize.message, borderRadius: t.foundation.radius.capsule };
  return <Pressable testID={`card-session-line-${session.agentSessionId}`} accessibilityRole="button" accessibilityLabel={translate('cards:openNamedSession', { name })}
    onLayout={event => setWidth(event.nativeEvent.layout.width)} onPress={() => onOpenSession?.(session.agentSessionId)}
    style={styles.row}>
    <View style={[avatarStyle, { opacity: inactive ? 0.6 : 1, backgroundColor: t.colors.surfaceCode, alignItems: 'center', justifyContent: 'center' }]}>
      {avatar.uri ? <RemoteImage source={resolveRemoteImageSource(avatar.uri, serverUrl, jwt)} style={avatarStyle} /> : <Text style={{ color: t.colors.textSecondary }}>{avatar.fallbackChar}</Text>}
    </View>
    {width >= 640 ? <Text numberOfLines={1} style={{ ...t.foundation.typography.body, fontWeight: '700', color: inactive ? t.colors.textSecondary : t.colors.textPrimary }}>{name}</Text> : null}
    {width >= 448 && session.nodeId ? <View style={[detailStyles.chip, { opacity: inactive ? 0.6 : 1 }]}><Text style={chipTextStyle}>{session.nodeId}</Text></View> : null}
    {width >= 448 && model ? <View style={[detailStyles.chip, { opacity: inactive ? 0.6 : 1 }]}><Text style={chipTextStyle}>{model}</Text></View> : null}
    <View style={{ opacity: inactive ? 0.6 : 1 }}>
      <StatusChip label={status.label} color={inactive ? t.colors.textPrimary : t.colors.successText}
        tint={status.color} surface={t.colors.background} flush />
    </View>
    <Text numberOfLines={1} style={{ ...t.foundation.typography.body, flex: 1, minWidth: 0, color: inactive ? t.colors.textSecondary : t.colors.textPrimary }}>
      {tool ? <><Ionicons name="construct-outline" size={t.foundation.typography.body.fontSize} /><Text style={{ fontWeight: '700' }}>{` ${tool[1]}`}</Text>{tool[2] ? ` ${tool[2]}` : ''}</> : activity?.text ?? ''}
    </Text>
    {width >= 640 ? <Ionicons name="chevron-forward" size={t.foundation.iconFrame.compact} color={t.colors.textSecondary} /> : null}
  </Pressable>;
}
