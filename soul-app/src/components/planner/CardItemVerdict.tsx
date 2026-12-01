import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import type { CardCheckItem } from '../../api/cardTypes';
import { SEAL_MARK_ORDER, verdictChipState, type CardCheck, type VerdictChipState } from '../../../../packages/wire-schema/src/card_item_check';
import { useOpenContentLink } from '../../hooks/useOpenContentLink';
import { createPlannerVisualRoles, useTokens, type DesignTokens } from '../../theme';
import { CompactTouchTarget } from '../CompactTouchTarget';
import { StatusChip } from '../StatusChip';

export const GRADE_GLYPH: Record<CardCheck, 'hardware-chip-outline' | 'eye-outline' | 'heart-outline'> = {
  machine: 'hardware-chip-outline', eye: 'eye-outline', taste: 'heart-outline',
};

function chipColor(state: VerdictChipState, t: DesignTokens) {
  if (state === 'passed') return t.colors.statusCompleted;
  if (state === 'failed') return t.colors.statusError;
  if (state === 'marked') return t.mode === 'dark' ? t.colors.warning : t.colors.warningText;
  return t.colors.textMuted;
}

export function CardItemVerdict({ cardId, item }: { cardId: string; item: CardCheckItem }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const openContentLink = useOpenContentLink({ type: 'card', id: cardId });
  const [open, setOpen] = useState(false);
  const [markKindWidth, setMarkKindWidth] = useState(0);
  const state = verdictChipState(item);
  if (!state || !item.verdict) return null;
  const verdict = item.verdict;
  const marks = [...verdict.marks].sort((a, b) => SEAL_MARK_ORDER.indexOf(a.kind) - SEAL_MARK_ORDER.indexOf(b.kind));
  const label = state === 'marked' ? translate('cards:verdict.marked', { count: marks.length }) : translate(`cards:verdict.${state}`);
  const color = chipColor(state, t);
  const ciState = verdict.ci.state;
  const ciLabel = translate(`cards:verdict.ci.${ciState}`);
  const commit = verdict.commit?.slice(0, 7);
  const ciUrl = verdict.ci.url;
  const ciText = <>{ciLabel}{commit ? <Text style={styles.commit}> {commit}</Text> : null}</>;
  return <View testID={`card-check-item-${item.id}-verdict`} style={styles.verdict}>
    <StatusChip testID={`card-check-item-${item.id}-verdict-chip`} label={label} color={color} tint={color} expanded={open}
      accessibilityLabel={`${label}, ${translate('cards:verdict.toggle', { action: translate(open ? 'cards:collapse' : 'cards:expand') })}`}
      onPress={() => setOpen(value => !value)} />
    {open ? <View testID={`card-check-item-${item.id}-verdict-details`} style={styles.details}>
      {marks.map((mark, index) => <View key={`${mark.kind}:${index}`} style={styles.markRow}>
        <Text onLayout={({ nativeEvent }) => { const width = Math.ceil(nativeEvent.layout.width); setMarkKindWidth(widest => Math.max(widest, width)); }}
          style={[styles.markKind, { minWidth: markKindWidth }, mark.kind === 'test_weakening' && { color: t.colors.statusError }]}>{translate(`cards:marks.${mark.kind}`)}</Text>
        <Text selectable lineBreakStrategyIOS="hangul-word" style={styles.markTarget}>{mark.target}</Text>
      </View>)}
      {verdict.marks_truncated ? <Text style={styles.spec}>{translate('cards:verdict.truncated')}</Text> : null}
      {ciUrl ? <CompactTouchTarget testID={`card-check-item-${item.id}-ci`} accessibilityRole="link" accessibilityLabel={commit ? `${ciLabel} ${commit}` : ciLabel}
        frameStyle={styles.linkFrame} surfaceStyle={styles.linkSurface} onPress={() => void openContentLink(ciUrl, ciLabel)}>
        <View style={styles.linkContent}>
          <Ionicons name="open-outline" size={t.foundation.typography.meta.fontSize} color={ciState === 'failure' ? t.colors.statusError : t.colors.link} />
          <Text numberOfLines={1} style={styles.linkText}>{ciText}</Text>
        </View>
      </CompactTouchTarget> : <Text style={styles.spec}>{ciText}</Text>}
      <View style={styles.specRow}>
        <Ionicons name={verdict.spec_sha256_match ? 'checkmark' : 'close'} size={t.iconSize.compact}
          color={verdict.spec_sha256_match ? t.colors.statusCompleted : t.colors.statusError} />
        <Text style={styles.spec}>{translate(verdict.spec_sha256_match ? 'cards:verdict.specMatch' : 'cards:verdict.specMismatch')}</Text>
      </View>
    </View> : null}
  </View>;
}

function makeStyles(t: DesignTokens) {
  const planner = createPlannerVisualRoles(t);
  return StyleSheet.create({
    verdict: { paddingLeft: t.hitTarget.min, gap: t.uiSpacing.xs, alignItems: 'flex-start', paddingBottom: t.uiSpacing.xs },
    details: { alignSelf: 'stretch', gap: t.uiSpacing.xs },
    markRow: { flexDirection: 'row', alignItems: 'baseline', gap: t.uiSpacing.sm },
    markKind: { ...planner.typography.meta, color: t.colors.textSecondary, fontWeight: '700', flexShrink: 0 },
    markTarget: { ...planner.typography.meta, color: t.colors.textPrimary, flexShrink: 1 },
    linkFrame: { alignSelf: 'flex-start' },
    linkSurface: { minHeight: t.controlHeight.chip, backgroundColor: t.colors.surfaceCode, maxWidth: '100%', borderRadius: t.foundation.radius.capsule,
      borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, paddingHorizontal: t.uiSpacing.sm, justifyContent: 'center' },
    linkContent: { flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.xxs, maxWidth: '100%' },
    linkText: { ...planner.typography.meta, color: t.colors.link, fontWeight: '600', flexShrink: 1 },
    commit: { color: t.colors.textSecondary, fontVariant: ['tabular-nums'] },
    specRow: { flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.xxs },
    spec: { ...planner.typography.meta, color: t.colors.textSecondary },
  });
}
