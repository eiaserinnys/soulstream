import { translate as appTranslate, translateShared } from '../../i18n/appI18n';
import type { Translate } from '../../../../packages/i18n/src/languages';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import Ionicons from '@expo/vector-icons/Ionicons';
import {
  formatUsageResetCountdown,
  formatUsageUpdatedLabel,
  formatWeeklyUsedPercent,
  sevenDayElapsedFraction,
  weeklyUsedPercent,
} from '../../../../packages/soul-ui/src/lib/usage-summary';
import { usedLevel, WeeklyQuotaBar } from '../usage/WeeklyQuotaBar';
import { CompactTouchTarget } from '../CompactTouchTarget';
import { LiquidGlassButton } from '../LiquidGlassButton';
import { useTokens } from '../../theme';
import { DESIGN_SPACING } from '../../theme/tokens';
import type { UseUsageSummaryResult } from '../../hooks/useUsageSummary';

type Props = Pick<UseUsageSummaryResult,
  'node' | 'gauges' | 'loading' | 'loadState' | 'evaluatedAtMs'> & {
  onRetry: () => void;
  onNextNode: () => void;
};

const COMPACT_DURATION_KEYS: Record<string, string> = {
  'shared.duration.day': 'app-sessions:usage.compactDays',
  'shared.duration.hour': 'app-sessions:usage.compactHours',
  'shared.duration.minute': 'app-sessions:usage.compactMinutes',
};
const translateCompactDuration: Translate = (key, options) => appTranslate(COMPACT_DURATION_KEYS[key], options);

function emptyMessage({ loading, loadState, node, gauges }: Pick<Props, 'loading' | 'loadState' | 'node' | 'gauges'>): string | null {
  if (gauges.length) return null;
  if (loading) return appTranslate('ui:common.loading');
  if (loadState === 'connectionError') return appTranslate('persistent:usage.error');
  if (node) return appTranslate('persistent:usage.noLimit');
  return appTranslate('persistent:usage.waiting');
}

export function PersistentSessionWeeklyUsage({
  node,
  gauges,
  loading,
  loadState,
  evaluatedAtMs,
  onRetry,
  onNextNode,
}: Props) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const message = emptyMessage({ loading, loadState, node, gauges });
  const stale = loadState === 'connectionError' && gauges.length > 0;
  const updatedLabel = stale && node ? formatUsageUpdatedLabel(node.fetchedAt, true, translateShared) : null;
  const accessibilityLabel = stale && updatedLabel
    ? `${translate('persistent:usage.title')}, ${translate('persistent:usage.stale', { detail: updatedLabel })}`
    : translate('persistent:usage.title');
  const placeholderCount = gauges.length === 0 ? 2 : 0;
  const meta = t.foundation.typography.meta;
  const trackHeight = DESIGN_SPACING.xs;
  const slotHeight = meta.lineHeight + t.spacing.xxs + trackHeight;
  const nodeVisualHeight = Math.max(meta.lineHeight, t.iconSize.compact);
  const placeholderRows = Array.from({ length: placeholderCount }, (_, index) => <View key={`placeholder-${index}`}
    testID={`persistent-session-weekly-usage-slot-${index}`} accessibilityElementsHidden
    importantForAccessibility="no-hide-descendants" pointerEvents="none"
    style={{ height: slotHeight, gap: t.spacing.xxs }}>
    <View style={{ height: meta.lineHeight }} />
    <View style={{ height: trackHeight }} />
  </View>);

  const renderGauge = (gauge: Props['gauges'][number], index: number) => {
    const used = weeklyUsedPercent(gauge.remainingPercent);
    const percent = used === null ? '—' : formatWeeklyUsedPercent(used);
    const level = used === null ? 'normal' : usedLevel(used);
    const percentColor = level === 'error' ? t.colors.errorText : level === 'warning' ? t.colors.warningText : t.colors.textPrimary;
    const compactCountdown = gauge.resetLabel ?? formatUsageResetCountdown(gauge.resetAt, evaluatedAtMs, true, translateCompactDuration);
    const fullCountdown = gauge.resetLabel ?? formatUsageResetCountdown(gauge.resetAt, evaluatedAtMs, false, translateShared);
    const poolFractionColor = gauge.poolState === 'partial' ? t.colors.warningText
      : gauge.poolState === 'blocked' ? t.colors.errorText : t.colors.textPrimary;
    const gaugeLabel = gauge.poolFraction ? `${gauge.label} ${gauge.poolFraction}` : gauge.label;
    return <View key={gauge.id} testID={`persistent-session-weekly-usage-slot-${index}`}
      style={{ height: slotHeight, gap: t.spacing.xxs }}>
      <View testID={`persistent-session-weekly-usage-row-${gauge.id}`}
        style={{ minWidth: 0, height: meta.lineHeight, flexDirection: 'row', alignItems: 'baseline', gap: t.spacing.xs }}>
        {gauge.poolFraction ? <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'baseline', gap: t.spacing.xxs }}>
          <Text numberOfLines={1} style={{ flexShrink: 1, ...meta, color: t.colors.textPrimary }}>{gauge.label}</Text>
          <Text testID={`persistent-session-weekly-usage-pool-fraction-${gauge.id}`} style={{ flexShrink: 0, ...meta, color: poolFractionColor, fontVariant: ['tabular-nums'] }}>{gauge.poolFraction}</Text>
        </View> : <Text numberOfLines={1} style={{ flex: 1, ...meta, color: t.colors.textPrimary }}>{gauge.label}</Text>}
        {compactCountdown ? <Text numberOfLines={1} accessibilityLabel={fullCountdown ? translate('persistent:usage.resetIn', { time: fullCountdown }) : undefined}
          style={{ ...meta, color: t.colors.textMuted }}>{compactCountdown}</Text> : null}
        <Text style={{ ...meta, color: percentColor,
          fontWeight: '600', fontVariant: ['tabular-nums'] }}>{percent}</Text>
      </View>
      <View testID={`persistent-session-weekly-usage-track-${gauge.id}`} accessibilityRole="progressbar"
        accessibilityLabel={translate('persistent:usage.provider', { provider: gaugeLabel })}
        accessibilityValue={{ min: 0, max: 100, now: used ?? undefined, text: percent }}
        style={{ height: trackHeight }}>
        <WeeklyQuotaBar used={used ?? 0} elapsed={sevenDayElapsedFraction(gauge.resetAt, evaluatedAtMs)}
          testID={`persistent-session-weekly-usage-bar-${gauge.id}`}
          cursorTestID={`persistent-session-weekly-usage-cursor-${gauge.id}`}
          trackHeight={trackHeight} cursorHeight={trackHeight + 2 * t.spacing.xxs}
          segmentColor={t.persistentSession.line} />
      </View>
    </View>;
  };

  const renderStatus = () => <View testID="persistent-session-weekly-usage-status-slot"
    style={{ height: slotHeight, gap: t.spacing.xxs }}>
    <View style={{ height: meta.lineHeight, flexDirection: 'row', alignItems: 'center', position: 'relative' }}>
      <Text accessibilityRole="text" testID="persistent-session-weekly-usage-status" numberOfLines={1}
        style={{ flex: 1, paddingRight: loadState === 'connectionError' ? t.hitTarget.min : 0, ...meta, color: t.colors.textMuted }}>
        {message}
      </Text>
      {loadState === 'connectionError' ? <LiquidGlassButton iconOnly variant="plain" size="compact"
        accessibilityLabel={translate('persistent:usage.retry')} accessibilityState={{ disabled: loading }} disabled={loading}
        onPress={onRetry} testID="persistent-session-weekly-usage-retry"
        frameStyle={{ position: 'absolute', top: (meta.lineHeight - t.hitTarget.min) / 2,
          right: -(t.hitTarget.min - t.iconSize.compact) / 2 }}>
        <Ionicons name="refresh-outline" size={t.iconSize.compact} color={t.colors.textMuted} />
      </LiquidGlassButton> : null}
    </View>
    <View testID="persistent-session-weekly-usage-status-track" accessibilityElementsHidden
      style={{ height: trackHeight, borderRadius: t.radius.capsule }} />
  </View>;

  return <View testID="persistent-session-weekly-usage" accessibilityRole="summary" accessibilityLabel={accessibilityLabel}
    style={{ minWidth: 0, gap: t.spacing.md }}>
    {gauges.length === 0 ? placeholderRows : null}
    {gauges.length
      ? gauges.map((gauge, index) => renderGauge(gauge, index))
      : renderStatus()}
    {node ? <View testID="persistent-session-weekly-usage-node-row" style={{ height: nodeVisualHeight, position: 'relative' }}>
      <CompactTouchTarget testID="persistent-session-weekly-usage-node" surfaceTestID="persistent-session-weekly-usage-node-surface"
        accessibilityRole="button" accessibilityLabel={translate('persistent:usage.switchNode', { node: node.nodeId })} onPress={onNextNode}
        frameStyle={{ position: 'absolute', left: 0, width: '100%', height: t.hitTarget.min,
          top: (nodeVisualHeight - t.hitTarget.min) / 2 }}
        surfaceStyle={{ width: '100%', height: nodeVisualHeight }}>
        <View style={{ width: '100%', height: nodeVisualHeight, flexDirection: 'row', alignItems: 'center', gap: t.spacing.sm }}>
          <Text numberOfLines={1} ellipsizeMode="tail" style={{ flex: 1, ...meta, color: t.colors.textMuted }}>{node.nodeId}</Text>
          <Ionicons testID="persistent-session-weekly-usage-chevron" name="chevron-forward" size={t.iconSize.compact}
            color={t.colors.textMuted} style={{ marginRight: -DESIGN_SPACING.xs }} />
        </View>
      </CompactTouchTarget>
    </View> : <View testID="persistent-session-weekly-usage-node-row" accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants" style={{ height: nodeVisualHeight }} />}
  </View>;
}
