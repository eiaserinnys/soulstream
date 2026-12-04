import { useMemo } from 'react';
import { Text, View } from 'react-native';
import type { MilestoneTone } from '../../../../packages/soul-ui/src/lib/pas-report-thread-core';
import { formatCardTime } from '../../lib/card-check-item-summary';
import { useTokens } from '../../theme';
import { cardDetailStyles } from './CardDetail.styles';

export function CardMilestone({ item }: { item: { tone: MilestoneTone; text: string; at: number } }) {
  const t = useTokens();
  const styles = useMemo(() => cardDetailStyles(t), [t]);
  const dot = t.uiSpacing.sm;
  const time = formatCardTime(new Date(item.at).toISOString());
  return <View testID={`pas-report-milestone-${item.tone}`} style={styles.timelineRow}>
    <View style={{ width: t.avatarSize.message, alignItems: 'center' }}><View style={{ width: dot, height: dot, borderRadius: dot / 2, backgroundColor: t.colors.textMuted }} /></View>
    <Text selectable style={{ ...t.foundation.typography.meta, flex: 1, minWidth: 0, color: t.colors.textSecondary }}>
      {time ? <Text style={{ fontVariant: ['tabular-nums'] }}>{time}  </Text> : null}{item.text}
    </Text>
  </View>;
}
