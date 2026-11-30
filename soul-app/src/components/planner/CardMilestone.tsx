import { Text, View } from 'react-native';
import type { MilestoneTone } from '../../../../packages/soul-ui/src/lib/pas-report-thread-core';
import { formatCardTime } from '../../lib/card-check-item-summary';
import { useTokens } from '../../theme';

export function CardMilestone({ item }: { item: { tone: MilestoneTone; text: string; at: number } }) {
  const t = useTokens();
  const dot = t.uiSpacing.sm;
  const time = formatCardTime(new Date(item.at).toISOString());
  return <View testID={`pas-report-milestone-${item.tone}`} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: t.uiSpacing.lg - dot }}>
    <View style={{ width: dot, height: dot, borderRadius: dot / 2, marginTop: (t.foundation.typography.meta.lineHeight - dot) / 2,
      backgroundColor: item.tone === 'delegate' ? t.colors.link : t.colors.textMuted }} />
    <Text selectable style={{ ...t.foundation.typography.meta, flex: 1, minWidth: 0, color: t.colors.textSecondary }}>
      {time ? <Text style={{ fontVariant: ['tabular-nums'] }}>{time}  </Text> : null}{item.text}
    </Text>
  </View>;
}
