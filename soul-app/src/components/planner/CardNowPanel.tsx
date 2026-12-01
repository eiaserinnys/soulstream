import React, { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import type { CardNow, CardNowHistoryEntry } from '../../api/cardTypes';
import { formatCardTime } from '../../lib/card-check-item-summary';
import { createPlannerVisualRoles, useTokens, type DesignTokens, concentricRadius,
} from '../../theme';
import { AppGlassCard } from '../AppGlassCard';
import { GlassButton } from '../GlassSurface';
import { CompactTouchTarget } from '../CompactTouchTarget';
import { withAlphaColor } from '../StatusPulseDecoration';

type Entry = { text: string; turn: CardNow['turn']; ask: string | null; at: string };

export function CardNowPanel({
  now,
  history,
  allConfirmed = false,
  surfaceRole = 'panel',
  onComplete,
  completeDisabled = false,
  hideTurn = false,
}: {
  hideTurn?: boolean;
  onComplete?(): void;
  completeDisabled?: boolean;
  now: CardNow;
  history: CardNowHistoryEntry[];
  allConfirmed?: boolean;
  surfaceRole?: 'panel' | 'glassCard';
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const arrowIconSize = createPlannerVisualRoles(t).typography.cardTitle.fontSize;
  const entries = useMemo<Entry[]>(() => [
    ...history.slice(0, -1).map((entry) => ({ ...entry })),
    { text: now.text, turn: now.turn, ask: now.ask, at: now.updatedAt },
  ], [history, now.ask, now.text, now.turn, now.updatedAt]);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [pinnedHeight, setPinnedHeight] = useState<number | null>(null);
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null);
  const currentHeight = React.useRef<number | null>(null);
  const index = selectedIndex === null ? entries.length - 1 : Math.min(selectedIndex, entries.length - 1);
  const entry = entries[index];
  const isLatest = index === entries.length - 1;
  const turnStyle = entry.turn === 'user' ? styles.userTurn : entry.turn === 'outside' ? styles.outsideTurn : styles.agentTurn;
  const turnLabelColor = entry.turn === 'user' ? t.colors.warningText : entry.turn === 'outside' ? t.colors.textMuted : t.colors.statusRunning;

  const onLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    currentHeight.current = height;
    if (measuredWidth !== null && width !== measuredWidth) {
      setSelectedIndex(null);
      setPinnedHeight(null);
    }
    setMeasuredWidth(width);
  }, [measuredWidth]);

  const showHistory = history.length > 1;
  const moveTo = (nextIndex: number) => {
    if (nextIndex === entries.length - 1) {
      setSelectedIndex(null);
      setPinnedHeight(null);
      return;
    }
    if (selectedIndex === null) setPinnedHeight(currentHeight.current);
    setSelectedIndex(nextIndex);
  };
  const completePrompt = allConfirmed && isLatest;
  const bandText = completePrompt
    ? translate('cards:completePrompt')
    : isLatest
      ? entry.ask || ''
      : '';

  return (
    <View testID="card-now-panel-frame" style={pinnedHeight === null ? undefined : { height: pinnedHeight }}>
      <AppGlassCard
        testID="card-now-panel"
        onLayout={onLayout}
        role={surfaceRole}
        cornerRadius={concentricRadius(t.uiSpacing.lg)}
        style={[styles.panel, !isLatest && styles.pastPanel, pinnedHeight === null ? undefined : { height: pinnedHeight }]}
      >
        <View style={styles.headerRow}>
          <View style={styles.headerLabels}>
            <Text style={[styles.eyebrow, !isLatest && { color: t.colors.warningText }]} numberOfLines={1}>
              {translate(isLatest ? 'cards:now' : 'cards:pastUpdate')}{showHistory ? <Text style={styles.counter}>{` ${index + 1}/${entries.length}`}</Text> : null}
            </Text>
            <Text style={styles.updatedAt} numberOfLines={1}>{translate('cards:updatedAt', { time: formatCardTime(entry.at) })}</Text>
          </View>
        </View>
        <Text testID="card-now-text" numberOfLines={isLatest ? undefined : 3} style={[styles.nowText, !isLatest && styles.dimText]}>{entry.text}</Text>
        {hideTurn && isLatest ? null : <View testID="card-now-turn-band" accessible={isLatest && !completePrompt} accessibilityLabel={isLatest && !completePrompt ? `${translate(turnKey(entry.turn))}${entry.ask ? `, ${entry.ask}` : ''}` : undefined} style={[styles.turnBand, turnStyle, !isLatest && styles.pastBand, completePrompt && styles.completeBand]}>
          {isLatest ? (
            <>
              {completePrompt || entry.turn !== 'user' || !entry.ask ? <Text style={[styles.turnLabel, { color: completePrompt ? t.colors.statusCompleted : turnLabelColor }]}>{translate(completePrompt ? 'cards:allConfirmed' : turnKey(entry.turn))}</Text> : null}
              <Text numberOfLines={3} style={styles.turnText}>{bandText}</Text>
              {completePrompt ? <GlassButton testID="card-now-complete" size="compact" variant="primary" borderRadius={t.foundation.radius.capsule} disabled={completeDisabled || !onComplete} accessibilityLabel={translate('cards:complete')} onPress={() => onComplete?.()}>
                {({ contentColor }) => (<Text style={[styles.completeText, { color: contentColor }]}>{translate('cards:complete')}</Text>)}
              </GlassButton> : null}
            </>
          ) : (
            <>
              <CompactTouchTarget
                testID="card-now-latest"
                accessibilityLabel={translate('app-cards:now.latest')}
                frameStyle={styles.latestFrame}
                surfaceStyle={styles.latestSurface}
                onPress={() => { setSelectedIndex(null); setPinnedHeight(null); }}
              >
                <Text style={styles.latestText}>{translate('cards:latestUpdate')}</Text>
              </CompactTouchTarget>
            </>
          )}
        </View>}
        {showHistory ? (
          <View pointerEvents="box-none" style={styles.arrows}>
            <GlassButton
              testID="card-now-previous-arrow"
              iconOnly size="compact" borderRadius={t.foundation.radius.capsule}
              accessibilityLabel={translate('cards:previousUpdate')} accessibilityState={{ disabled: index === 0 }}
              disabled={index === 0} frameStyle={styles.arrowFrameLeft}
              onPress={() => moveTo(Math.max(0, index - 1))}
            >
              <Ionicons testID="card-now-previous-icon" name="chevron-back" size={arrowIconSize} color={t.colors.textSecondary} />
            </GlassButton>
            <GlassButton
              testID="card-now-next-arrow"
              iconOnly size="compact" borderRadius={t.foundation.radius.capsule}
              accessibilityLabel={translate(isLatest ? 'app-cards:now.latest' : 'cards:nextUpdate')}
              accessibilityState={{ disabled: isLatest }} disabled={isLatest}
              frameStyle={styles.arrowFrameRight}
              onPress={() => moveTo(Math.min(entries.length - 1, index + 1))}
            >
              <Ionicons testID="card-now-next-icon" name="chevron-forward" size={arrowIconSize} color={t.colors.textSecondary} />
            </GlassButton>
          </View>
        ) : null}
      </AppGlassCard>
    </View>
  );
}

function turnKey(turn: CardNow['turn']): string {
  switch (turn) {
    case 'user': return 'cards:userTurn';
    case 'outside': return 'cards:outsideTurn';
    default: return 'cards:agentTurn';
  }
}

function makeStyles(t: DesignTokens) {
  const planner = createPlannerVisualRoles(t);
  return StyleSheet.create({
    panel: { paddingVertical: t.uiSpacing.md, paddingHorizontal: t.uiSpacing.lg, gap: t.uiSpacing.sm },
    pastPanel: { borderStyle: 'dashed', borderColor: t.colors.warning },
    headerRow: { height: planner.typography.meta.lineHeight, justifyContent: 'center', paddingRight: t.hitTarget.min * 2 - t.uiSpacing.sm - (t.hitTarget.min - t.foundation.iconFrame.compact) / 2 + t.uiSpacing.lg },
    headerLabels: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: t.uiSpacing.sm },
    eyebrow: { ...planner.typography.meta, color: t.colors.textSecondary, fontWeight: '700', flexShrink: 0 },
    counter: { color: t.colors.textMuted, fontWeight: '400' },
    updatedAt: { ...planner.typography.meta, color: t.colors.textMuted, flexShrink: 1, textAlign: 'right' },
    arrows: { position: 'absolute', top: t.uiSpacing.md, left: t.uiSpacing.lg, right: t.uiSpacing.lg,
      height: planner.typography.meta.lineHeight, pointerEvents: 'box-none' },
    arrowFrameLeft: { position: 'absolute', right: t.hitTarget.min - t.uiSpacing.sm,
      top: -(t.hitTarget.min - planner.typography.meta.lineHeight) / 2 },
    arrowFrameRight: { position: 'absolute', right: -t.uiSpacing.sm,
      top: -(t.hitTarget.min - planner.typography.meta.lineHeight) / 2 },
    dimText: { color: t.colors.textMuted },
    nowText: { ...planner.typography.cardTitle, color: t.colors.textPrimary },
    turnBand: { minHeight: t.hitTarget.min, flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.sm, paddingHorizontal: t.uiSpacing.sm, paddingVertical: t.uiSpacing.xs, borderRadius: t.radius.floor },
    agentTurn: { backgroundColor: withAlphaColor(t.colors.statusRunning, 0.12) },
    userTurn: { backgroundColor: withAlphaColor(t.colors.warning, 0.12) },
    outsideTurn: { backgroundColor: withAlphaColor(t.colors.statusIdle, 0.12) },
    pastBand: { backgroundColor: 'transparent', justifyContent: 'flex-end', paddingHorizontal: 0, marginTop: 'auto' },
    completeBand: { backgroundColor: withAlphaColor(t.colors.statusCompleted, 0.12) },
    turnLabel: { ...planner.typography.meta, fontWeight: '700' },
    turnText: { ...planner.typography.body, color: t.colors.textPrimary, flex: 1, flexShrink: 1 },
    completeText: { ...planner.typography.body, color: t.colors.accentText, fontWeight: '600' },
    latestFrame: { flexShrink: 0 },
    latestSurface: { minHeight: t.hitTarget.min, paddingHorizontal: t.uiSpacing.xs, justifyContent: 'center' },
    latestText: { ...planner.typography.meta, color: t.colors.accent },
  });
}
