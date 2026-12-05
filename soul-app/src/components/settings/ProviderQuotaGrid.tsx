import { useTranslation } from 'react-i18next';
import { clock24Options } from '../../../../packages/i18n/src/app';
import { getAppLanguage, getAppLocale, translate } from '../../i18n/appI18n';
import { useMemo, useState } from 'react';
import { Text, View, type LayoutChangeEvent } from 'react-native';
import {
  providerQuotaSlots,
  sevenDayElapsedFraction,
  type ProviderQuotaSlotKind,
  type UsageSummaryProvider,
} from '../../../../packages/soul-ui/src/lib/usage-summary';
import type { ClaudeAccount } from '../../../../packages/wire-schema/generated/typescript/index';
import { mostUsedScopedWindow } from '../../../../packages/wire-schema/src/claude_account_usage';
import { useDeviceType, useTokens } from '../../theme';
import { makeClaudePoolStyles } from './claudeAccountPoolStyles';

export type QuotaGridCell = {
  label: string;
  usedPercent: number;
  resetAt: number | string | null;
  short: boolean;
  kind: ProviderQuotaSlotKind;
  /** 7일 창이면 바를 7칸으로 나누고 지난 자리 커서를 그린다(카드 #1510). */
  sevenDay: boolean;
};

const weekdays = () => [translate('app-settings:providerQuotaGrid.sun'), translate('app-settings:providerQuotaGrid.mon'), translate('app-settings:providerQuotaGrid.tue'), translate('app-settings:providerQuotaGrid.wed'), translate('app-settings:providerQuotaGrid.thu'), translate('app-settings:providerQuotaGrid.fri'), translate('app-settings:providerQuotaGrid.sat')];
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKLY_SEGMENTS = [0, 1, 2, 3, 4, 5, 6] as const;

/** 7일 사용 비율을 칸마다의 채움 비율(0~100)로 나눈다. 웹은 같은 자리를 mask로 오려 낸다. */
export function weeklySegmentPercents(usedPercent: number): number[] {
  const used = Math.max(0, Math.min(100, usedPercent));
  return WEEKLY_SEGMENTS.map((segment) => {
    const filled = Math.max(0, Math.min(1, (used / 100) * WEEKLY_SEGMENTS.length - segment));
    return Math.round(filled * 10_000) / 100;
  });
}

function resetDate(resetAt: number | string | null): Date | null {
  if (resetAt === null) return null;
  const date = typeof resetAt === 'number' ? new Date(resetAt * 1000) : new Date(resetAt);
  return Number.isFinite(date.getTime()) ? date : null;
}

function formatLocalClock(date: Date): string {
  return date.toLocaleTimeString(getAppLocale(), clock24Options);
}

export function quotaResetLabel(
  resetAt: number | string | null,
  usedPercent: number,
  short: boolean,
  kind?: ProviderQuotaSlotKind,
): string {
  const date = resetDate(resetAt);
  if (!date) return '—';
  const monthDay = getAppLanguage() === 'ko'
    ? `${date.getMonth() + 1}/${date.getDate()}`
    : date.toLocaleDateString(getAppLocale(), { month: 'numeric', day: 'numeric' });
  const longWindow = kind === 'monthly' || date.getTime() - Date.now() > 7 * DAY_MS;
  if (usedPercent >= 100) {
    return longWindow && !short ? translate('app-settings:providerQuotaGrid.resetsValue1', { value1: monthDay }) : translate('app-settings:providerQuotaGrid.resetsValue1', { value1: formatLocalClock(date) });
  }
  if (longWindow) return monthDay;
  if (!short) return `${weekdays()[date.getDay()]} ${formatLocalClock(date)}`;
  const minutes = Math.max(0, Math.ceil((date.getTime() - Date.now()) / 60_000));
  if (minutes < 60) return translate('app-settings:providerQuotaGrid.inValue1Min', { value1: minutes });
  return translate('app-settings:providerQuotaGrid.inValue1Hr', { value1: Math.ceil(minutes / 60) });
}

export function providerQuotaCells(provider: UsageSummaryProvider | null): (QuotaGridCell | null)[] {
  return providerQuotaSlots(provider).map(slot => slot === null ? null : {
    label: slot.label ?? translate(`accounts:quota.${slot.kind}`),
    usedPercent: slot.usedPercent,
    resetAt: slot.resetAt,
    short: slot.kind === 'short',
    kind: slot.kind,
    sevenDay: slot.sevenDay,
  });
}

export function accountQuotaCells(account: ClaudeAccount): (QuotaGridCell | null)[] {
  const { five_hour: short, seven_day: weekly } = account.usage;
  const scoped = mostUsedScopedWindow(account.usage);
  return [
    short ? { label: translate('accounts:quota.short'), usedPercent: short.used_percent, resetAt: short.resets_at, short: true, kind: 'short', sevenDay: false } : null,
    weekly ? { label: translate('accounts:quota.weekly'), usedPercent: weekly.used_percent, resetAt: weekly.resets_at, short: false, kind: 'weekly', sevenDay: true } : null,
    scoped ? { label: scoped.label, usedPercent: scoped.used_percent, resetAt: scoped.resets_at, short: false, kind: 'scoped', sevenDay: true } : null,
  ];
}

// 창 768(격자 454)은 이름표와 값을 한 줄에 다 담고, 704(격자 390)부터 이름표가 잘린다.
const QUOTA_LABEL_ROW_MIN_GRID_WIDTH = 420;

function useQuotaGridCompact() {
  const phone = useDeviceType() === 'phone';
  const [gridWidth, setGridWidth] = useState<number | null>(null);
  const onLayout = (event: LayoutChangeEvent) => setGridWidth(event.nativeEvent.layout.width);
  const compact = phone || (gridWidth !== null && gridWidth < QUOTA_LABEL_ROW_MIN_GRID_WIDTH);
  return { compact, onLayout };
}

export function ProviderQuotaSkeleton({ testID = 'claude-gauge-loading' }: { testID?: string }) {
  const t = useTokens();
  const styles = useMemo(() => makeClaudePoolStyles(t), [t]);
  const { compact, onLayout } = useQuotaGridCompact();
  return (
    <View testID={testID} style={styles.quotaGrid} onLayout={onLayout}>
      {[0, 1, 2].map(index => (
        <View key={index} style={styles.quotaColumn}>
          {compact ? (
            <>
              <View style={[styles.quotaSkeletonLine, { width: '45%' }]} />
              <View style={[styles.quotaSkeletonLine, { width: '70%' }]} />
              <View style={[styles.quotaSkeletonLine, { width: '55%' }]} />
            </>
          ) : (
            <View style={styles.quotaLabelRow}>
              <View style={[styles.quotaSkeletonLine, { width: '38%' }]} />
              <View style={[styles.quotaSkeletonLine, { width: '52%' }]} />
            </View>
          )}
          <View style={styles.quotaSkeletonTrack} />
        </View>
      ))}
    </View>
  );
}

export function ProviderQuotaGrid({
  cells,
  prefix,
}: {
  cells: readonly (QuotaGridCell | null)[];
  prefix: string;
}) {
  useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeClaudePoolStyles(t), [t]);
  const { compact, onLayout } = useQuotaGridCompact();
  return (
    <View testID={`${prefix}-grid`} style={styles.quotaGrid} onLayout={onLayout}>
      {cells.map((cell, index) => {
        if (cell === null) {
          return (
            <View
              key={index}
              testID={`${prefix}-${index}`}
              style={styles.quotaColumn}
              accessibilityElementsHidden
            />
          );
        }
        const used = Math.max(0, Math.min(100, cell.usedPercent));
        const color = used >= 95 ? t.colors.error : used >= 80 ? t.colors.warning : t.colors.accent;
        const reset = resetDate(cell.resetAt);
        // 커서는 데이터가 새로 그려질 때 함께 다시 잰다. 따로 도는 타이머는 두지 않는다.
        const elapsed = cell.sevenDay ? sevenDayElapsedFraction(reset ? reset.getTime() / 1000 : null, Date.now()) : null;
        const segmentPercents = cell.sevenDay ? weeklySegmentPercents(used) : null;
        return (
          <View key={index} testID={`${prefix}-${index}`} style={styles.quotaColumn}>
            {compact ? (
              <>
                <Text numberOfLines={1} style={styles.quotaName}>{cell.label}</Text>
                <View style={styles.quotaCompactValues}>
                  <Text style={styles.quotaPercent}>{`${Math.round(cell.usedPercent)}%`}</Text>
                  <Text testID={`${prefix}-reset-${index}`} style={styles.quotaReset}>
                    {quotaResetLabel(cell.resetAt, cell.usedPercent, cell.short, cell.kind)}
                  </Text>
                </View>
              </>
            ) : (
              <View testID={`${prefix}-label-row-${index}`} style={styles.quotaLabelRow}>
                <Text numberOfLines={1} style={styles.quotaName}>{cell.label}</Text>
                <View style={styles.quotaValueGroup}>
                  <Text style={styles.quotaPercent}>{`${Math.round(cell.usedPercent)}%`}</Text>
                  <Text numberOfLines={1} style={styles.quotaReset}>
                    {quotaResetLabel(cell.resetAt, cell.usedPercent, cell.short, cell.kind)}
                  </Text>
                </View>
              </View>
            )}
            {segmentPercents === null ? <View testID={`${prefix}-bar-${index}`} style={styles.quotaTrack}>
              <View style={[styles.quotaFill, { width: `${used}%`, backgroundColor: color }]} />
            </View> : <View style={styles.quotaBarWrap}>
              <View testID={`${prefix}-bar-${index}`} style={styles.quotaWeekTrack}>
                {segmentPercents.map((percent, segment) => (
                  <View key={segment} style={styles.quotaWeekSegment}>
                    <View style={[styles.quotaFill, { width: `${percent}%`, backgroundColor: color }]} />
                  </View>
                ))}
              </View>
              {elapsed === null ? null : (
                <View testID={`${prefix}-cursor-${index}`} pointerEvents="none"
                  style={[styles.quotaPaceCursor, { left: `${elapsed * 100}%` }]} />
              )}
            </View>}
          </View>
        );
      })}
    </View>
  );
}
