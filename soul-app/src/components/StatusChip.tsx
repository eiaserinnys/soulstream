import { Text } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useTokens } from '../theme';
import { withAlphaColor } from './StatusPulseDecoration';
import { STATUS_DOT_SIZE } from './chat/StatusDot';

/** Capsule status chip: tinted background, dot and bold meta label. `color` paints the label and dot, `tint` the background. */
export function StatusChip({ label, color, tint, testID, flush = false }: { label: string; color: string; tint: string; testID?: string; flush?: boolean }) {
  const t = useTokens();
  return <Text testID={testID} numberOfLines={1} style={{ ...t.foundation.typography.meta, color,
    backgroundColor: withAlphaColor(tint, 0.12), borderRadius: t.foundation.radius.capsule,
    paddingHorizontal: t.uiSpacing.xs, paddingVertical: t.uiSpacing.xxs, marginRight: flush ? 0 : t.uiSpacing.xs,
    fontWeight: '700' }}>
    <Ionicons name="ellipse" size={STATUS_DOT_SIZE} color={color} />{' '}{label}
  </Text>;
}
