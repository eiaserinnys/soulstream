import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, Text, View } from 'react-native';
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

export function CardSessionLine({ session, surfaceColor, onOpenSession }: { session: Session; surfaceColor: string; onOpenSession?(id: string): void }) {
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
  const styles = useMemo(() => cardDetailStyles(t), [t]);
  const dimmed = inactive ? { opacity: 0.6 } : undefined;
  const chip = [styles.timelineMetadataChip, styles.timelineChipSurface, dimmed];
  const chipText = [styles.chipText, t.foundation.typography.label, inactive && { color: t.colors.textPrimary }];
  const avatarStyle = { width: t.avatarSize.message, height: t.avatarSize.message, borderRadius: t.foundation.radius.capsule };
  return <Pressable testID={`card-session-line-${session.agentSessionId}`} accessibilityRole="button" accessibilityLabel={translate('cards:openNamedSession', { name })}
    onLayout={event => setWidth(event.nativeEvent.layout.width)} onPress={() => onOpenSession?.(session.agentSessionId)}
    style={[styles.timelineRow, styles.timelineFocusRing]}>
    <View style={[avatarStyle, { backgroundColor: surfaceColor }]}>
      {avatar.uri ? <RemoteImage source={resolveRemoteImageSource(avatar.uri, serverUrl, jwt)} style={[avatarStyle, dimmed]} />
        : <View style={[avatarStyle, styles.timelineChipSurface, { alignItems: 'center', justifyContent: 'center' }, dimmed]}>
          <Text style={{ color: inactive ? t.colors.textPrimary : t.colors.textSecondary }}>{avatar.fallbackChar}</Text>
        </View>}
    </View>
    {width >= 640 ? <Text numberOfLines={1} style={[t.foundation.typography.body, { fontWeight: '700', color: t.colors.textPrimary }, dimmed]}>{name}</Text> : null}
    {width >= 448 && session.nodeId ? <View style={chip}><Text style={chipText}>{session.nodeId}</Text></View> : null}
    {width >= 448 && model ? <View style={chip}><Text style={chipText}>{model}</Text></View> : null}
    <View style={dimmed}>
      <StatusChip size="small" label={status.label} color={inactive ? t.colors.textPrimary : t.colors.successText}
        tint={status.color} surface={t.colors.background} flush />
    </View>
    <Text numberOfLines={1} style={[t.foundation.typography.body, { flex: 1, minWidth: 0, color: t.colors.textPrimary }, dimmed]}>
      {tool ? <><Ionicons name="construct-outline" size={t.foundation.typography.body.fontSize} /><Text style={{ fontWeight: '700' }}>{` ${tool[1]}`}</Text>{tool[2] ? ` ${tool[2]}` : ''}</> : activity?.text ?? ''}
    </Text>
    {width >= 640 ? <Ionicons name="chevron-forward" size={t.iconSize.compact} color={t.colors.textSecondary} /> : null}
  </Pressable>;
}
