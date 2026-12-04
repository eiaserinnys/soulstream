import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, Text, View } from 'react-native';
import type { CardProgressEntry } from '../../../../packages/soul-ui/src/lib/pas-report-thread-core';
import { useTokens } from '../../theme';
import { CardRequestView } from './CardRequestView';
import { DisclosureIcon } from '../DisclosureIcon';
import { CardTextMeasure } from './CardTextMeasure';
import { formatCardTime } from '../../lib/card-check-item-summary';
import { LinkSessionProvider } from '../../navigation/ContentLinkContexts';

export function CardProgress({ entries, latest, onToggleExpanded }: { entries: CardProgressEntry[]; latest: boolean; onToggleExpanded?(): void }) {
  const t = useTokens();
  const { t: translate } = useTranslation();
  const [open, setOpen] = useState(latest);
  useEffect(() => setOpen(latest), [latest]);
  const label = translate('cards:progressCount', { count: entries.length });
  return <View style={{ gap: t.uiSpacing.xs }}>
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded: open }} onPress={() => { onToggleExpanded?.(); setOpen(value => !value); }} style={{ flexDirection: 'row', alignItems: 'center', paddingLeft: t.uiSpacing.lg, minHeight: t.hitTarget.min }}>
      <View style={{ position: 'absolute', left: 0 }}><DisclosureIcon expanded={open} size={t.foundation.typography.meta.fontSize} color={t.colors.textSecondary} /></View>
      <Text style={{ ...t.foundation.typography.meta, color: t.colors.textSecondary }}>{label}</Text>
    </Pressable>
    {open ? entries.map(entry => <ProgressEntry key={`${entry.sessionId}:${entry.eventId}`} entry={entry} onToggleExpanded={onToggleExpanded} />) : null}
  </View>;
}

function ProgressEntry({ entry, onToggleExpanded }: { entry: CardProgressEntry; onToggleExpanded?(): void }) {
  const t = useTokens();
  const { t: translate } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState<boolean>();
  return <View style={{ gap: t.uiSpacing.xs, paddingLeft: t.uiSpacing.lg }}>
    <Text style={{ ...t.foundation.typography.meta, color: t.colors.textSecondary }}>{formatCardTime(entry.at)}</Text>
    <View><CardTextMeasure text={entry.text} onOverflow={setOverflowing} paused={expanded} />
      <LinkSessionProvider sessionId={entry.sessionId}><CardRequestView request={entry.text} numberOfLines={expanded || overflowing === false ? undefined : 3} /></LinkSessionProvider>
    </View>
    {overflowing ? <Pressable accessibilityRole="button" accessibilityLabel={translate(expanded ? 'cards:progressCollapse' : 'cards:progressShowMore')} onPress={() => { onToggleExpanded?.(); setExpanded(value => !value); }}
      style={{ minWidth: t.hitTarget.min, minHeight: t.hitTarget.min, alignSelf: 'flex-start', justifyContent: 'center' }}>
      <Text style={{ ...t.foundation.typography.meta, color: t.colors.link }}>{translate(expanded ? 'cards:collapse' : 'cards:showMore')}</Text>
    </Pressable> : null}
    {entry.truncated ? <Text style={{ ...t.foundation.typography.meta, color: t.colors.textSecondary }}>{translate('cards:progressTruncated')}</Text> : null}
  </View>;
}
