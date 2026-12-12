import { StyleSheet, Text } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useTokens } from '../theme';
import { withAlphaColor } from './StatusPulseDecoration';
import { STATUS_DOT_SIZE } from './chat/StatusDot';
import { CompactTouchTarget } from './CompactTouchTarget';
import { mixColor } from './chat-ui/chatUiDisplayStyle';

export function StatusChip({ label, color, tint, surface, testID, flush = false, onPress, expanded, accessibilityLabel, accessibilityHint, size = 'default' }: {
  label: string; color: string; tint: string; surface?: string; testID?: string; flush?: boolean;
  onPress?(): void; expanded?: boolean; accessibilityLabel?: string; accessibilityHint?: string; size?: 'default' | 'small';
}) {
  const t = useTokens();
  const chip = <Text testID={onPress ? undefined : testID} numberOfLines={1} selectable={false} accessibilityHint={accessibilityHint} style={{ ...(size === 'small' ? t.foundation.typography.label : t.foundation.typography.meta), color,
    backgroundColor: surface ? mixColor(tint, surface, 0.12) : withAlphaColor(tint, 0.12), borderRadius: t.foundation.radius.capsule,
    paddingHorizontal: size === 'small' ? t.uiSpacing.sm : t.uiSpacing.xs, marginRight: flush || onPress ? 0 : t.uiSpacing.xs, fontWeight: size === 'small' ? '600' : '700',
    ...(onPress ? { paddingVertical: t.uiSpacing.xxs - StyleSheet.hairlineWidth, borderWidth: StyleSheet.hairlineWidth, borderColor: expanded ? color : 'transparent' }
      : { paddingVertical: t.uiSpacing.xxs }) }}>
    <Ionicons name="ellipse" size={STATUS_DOT_SIZE} color={color} />{' '}{label}
  </Text>;
  if (!onPress) return chip;
  return <CompactTouchTarget testID={testID} accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} accessibilityHint={accessibilityHint} accessibilityState={{ expanded }}
    onPress={onPress} frameStyle={{ alignSelf: 'flex-start', alignItems: 'flex-start' }}>
    {chip}
  </CompactTouchTarget>;
}
