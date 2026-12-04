import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, Text, View } from 'react-native';
import type { CardProgressEntry } from '../../../../packages/soul-ui/src/lib/pas-report-thread-core';
import { useTokens } from '../../theme';
import { CardRequestView } from './CardRequestView';
import { formatCardTime } from '../../lib/card-check-item-summary';
import { cardDetailStyles } from './CardDetail.styles';

export function CardProgress({ entries, onToggleExpanded }: { entries: CardProgressEntry[]; latest?: boolean; onToggleExpanded?(): void }) {
  return <>{entries.map(entry => <ProgressEntry key={`${entry.sessionId}:${entry.eventId}`} entry={entry} onToggleExpanded={onToggleExpanded} />)}</>;
}

function ProgressEntry({ entry, onToggleExpanded }: { entry: CardProgressEntry; onToggleExpanded?(): void }) {
  const t = useTokens();
  const [expanded, setExpanded] = useState(false);
  const { t: translate } = useTranslation();
  const dot = t.uiSpacing.sm;
  const styles = useMemo(() => cardDetailStyles(t), [t]);
  return <View style={styles.timeline}>
    <Pressable testID={`card-progress-row-${entry.eventId}`} accessibilityRole="button" accessibilityState={{ expanded }} aria-expanded={expanded} onPress={() => { onToggleExpanded?.(); setExpanded(value => !value); }}
      style={styles.timelineRow}>
      <View style={{ width: t.avatarSize.message, alignItems: 'center' }}><View style={{ width: dot, height: dot, borderRadius: dot / 2, backgroundColor: t.colors.textMuted }} /></View>
      <Text style={{ ...t.foundation.typography.meta, color: t.colors.textSecondary }}>{formatCardTime(entry.at)}</Text>
      {!expanded ? <Text testID={`card-progress-preview-${entry.eventId}`} numberOfLines={1} style={{ ...t.foundation.typography.meta, color: t.colors.textSecondary, flex: 1, minWidth: 0 }}>{entry.text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`#>]/g, '').replace(/\s+/g, ' ').trim()}</Text> : null}
    </Pressable>
    {expanded ? <View style={{ marginLeft: t.avatarSize.message + t.uiSpacing.sm }}><CardRequestView request={entry.text} />{entry.truncated ? <Text style={{ ...t.foundation.typography.meta, color: t.colors.textSecondary }}>{translate('cards:progressTruncated')}</Text> : null}</View> : null}
  </View>;
}
