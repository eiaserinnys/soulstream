import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, Text, View } from 'react-native';
import type { CardProgressEntry } from '../../../../packages/soul-ui/src/lib/pas-report-thread-core';
import { useTokens } from '../../theme';
import { CardRequestView } from './CardRequestView';
import { CardTextMeasure } from './CardTextMeasure';
import { formatCardTime } from '../../lib/card-check-item-summary';
import { LinkSessionProvider } from '../../navigation/ContentLinkContexts';
import { cardDetailStyles } from './CardDetail.styles';

export function CardProgress({ entries, onToggleExpanded }: { entries: CardProgressEntry[]; onToggleExpanded?(): void }) {
  return <>{entries.map(entry => <ProgressEntry key={`${entry.sessionId}:${entry.eventId}`} entry={entry} onToggleExpanded={onToggleExpanded} />)}</>;
}

function ProgressEntry({ entry, onToggleExpanded }: { entry: CardProgressEntry; onToggleExpanded?(): void }) {
  const t = useTokens();
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const { t: translate } = useTranslation();
  const dot = t.uiSpacing.sm;
  const styles = useMemo(() => cardDetailStyles(t), [t]);
  const label = translate(expanded ? 'cards:collapse' : 'cards:showMore');
  return <View testID={`card-progress-entry-${entry.eventId}`} style={styles.timelineProgress}>
    <View testID={`card-progress-row-${entry.eventId}`} style={[styles.timelineRow, styles.timelineProgressTime]}>
      <View style={{ width: t.avatarSize.message, alignItems: 'center' }}><View style={{ width: dot, height: dot, borderRadius: dot / 2, backgroundColor: t.colors.textMuted }} /></View>
      <Text style={styles.meta}>{formatCardTime(entry.at)}</Text>
    </View>
    <LinkSessionProvider sessionId={entry.sessionId}><View testID={`card-progress-body-${entry.eventId}`} style={{ marginLeft: t.avatarSize.message + t.uiSpacing.sm }}>
      <CardTextMeasure text={entry.text} onOverflow={setOverflowing} paused={expanded} collapseBlankLines />
      {(!overflowing || expanded) && <CardRequestView timeline request={entry.text} />}
      {expanded && entry.truncated && <Text style={styles.meta}>{translate('cards:progressTruncated')}</Text>}
      {overflowing && <Pressable testID={`card-progress-toggle-${entry.eventId}`} accessibilityRole="button" accessibilityLabel={label}
        accessibilityState={{ expanded }} aria-expanded={expanded} onPress={() => { onToggleExpanded?.(); setExpanded(value => !value); }}
        style={[styles.timelineFocusRing, expanded && { minHeight: t.hitTarget.min, minWidth: t.hitTarget.min, alignSelf: 'flex-start', justifyContent: 'center' }]}>
        {!expanded && <CardRequestView timeline request={entry.text} numberOfLines={3} collapseBlankLines />}
        <Text style={styles.meta}>{label}</Text>
      </Pressable>}
    </View></LinkSessionProvider>
  </View>;
}
