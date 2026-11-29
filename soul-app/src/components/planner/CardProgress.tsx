import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import type { CardProgressEntry } from '../../../../packages/soul-ui/src/lib/pas-report-thread-core';
import { useTokens } from '../../theme';
import { CardRequestView } from './CardRequestView';
import { DisclosureIcon } from '../DisclosureIcon';

export function CardProgress({ entries, latest }: { entries: CardProgressEntry[]; latest: boolean }) {
  const t = useTokens();
  const [open, setOpen] = useState(latest);
  useEffect(() => setOpen(latest), [latest]);
  const label = `경과 ${entries.length}건`;
  return <View style={{ gap: t.uiSpacing.sm }}>
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded: open }} onPress={() => setOpen(value => !value)} style={{ flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.sm, minHeight: t.hitTarget.min }}>
      <DisclosureIcon expanded={open} size={t.foundation.typography.meta.fontSize} color={t.colors.textSecondary} />
      <Text style={{ ...t.foundation.typography.meta, color: t.colors.textSecondary }}>{label}</Text>
    </Pressable>
    {open ? entries.map(entry => <ProgressEntry key={`${entry.sessionId}:${entry.eventId}`} entry={entry} />) : null}
  </View>;
}

function ProgressEntry({ entry }: { entry: CardProgressEntry }) {
  const t = useTokens();
  const [expanded, setExpanded] = useState(false);
  return <View style={{ gap: t.uiSpacing.xs, paddingLeft: t.uiSpacing.lg }}>
    <CardRequestView request={entry.text} numberOfLines={expanded ? undefined : 3} />
    <Pressable accessibilityRole="button" accessibilityLabel={expanded ? '경과 접기' : '경과 더 보기'} onPress={() => setExpanded(value => !value)}
      style={{ minWidth: t.hitTarget.min, minHeight: t.hitTarget.min, alignSelf: 'flex-start', justifyContent: 'center' }}>
      <Text style={{ ...t.foundation.typography.meta, color: t.colors.link }}>{expanded ? '접기' : '더 보기'}</Text>
    </Pressable>
    {entry.truncated ? <Text style={{ ...t.foundation.typography.meta, color: t.colors.textSecondary }}>일부가 잘렸습니다.</Text> : null}
  </View>;
}
