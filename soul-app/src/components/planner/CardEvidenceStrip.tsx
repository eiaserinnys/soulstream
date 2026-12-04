import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { CardCheckItem } from '../../api/cardTypes';
import { useTokens } from '../../theme';
import { CardEvidence } from './CardEvidence';
import { PlannerSectionHeader } from './PlannerSectionHeader';

export function CardEvidenceStrip({ cardId, items, pendingConfirmations, onTargetItem }: {
  cardId: string; items: readonly CardCheckItem[]; pendingConfirmations: Record<number, { confirmed: boolean }>;
  onTargetItem(item: CardCheckItem): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const [expanded, setExpanded] = useState(false);
  const shown = items.filter(item => item.display !== 'dropped' && item.evidence.length > 0);
  const confirmed = shown.filter(item => pendingConfirmations[item.id]?.confirmed ?? item.display === 'confirmed');
  const unconfirmed = shown.filter(item => !(pendingConfirmations[item.id]?.confirmed ?? item.display === 'confirmed'));
  const row = (entries: readonly CardCheckItem[]) => <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: t.uiSpacing.md }}>
    {entries.map(item => <CardEvidence key={item.id} cardId={cardId} item={item} onTargetItem={onTargetItem} />)}
  </ScrollView>;
  if (!shown.length) return null;
  return <View testID="card-evidence-strip" style={{ gap: t.uiSpacing.sm }}>
    {unconfirmed.length ? row(unconfirmed) : null}
    {confirmed.length ? <View><PlannerSectionHeader title={translate('cards:evidenceConfirmed', { count: confirmed.length })} variant="compact" confirmedIndicator expanded={expanded} onToggle={() => setExpanded(!expanded)} />{expanded ? row(confirmed) : null}</View> : null}
  </View>;
}
