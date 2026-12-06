import { useMemo } from 'react';
import { View } from 'react-native';
import { useTokens, type DesignTokens } from '../../theme';

const WEEKLY_SEGMENTS = [0, 1, 2, 3, 4, 5, 6] as const;

/** 7일 사용 비율을 칸마다의 채움 비율(0~100)로 나눈다. 웹은 같은 자리를 mask로 오려 낸다. */
export function weeklySegmentPercents(usedPercent: number): number[] {
  const used = Math.max(0, Math.min(100, usedPercent));
  return WEEKLY_SEGMENTS.map((segment) => {
    const filled = Math.max(0, Math.min(1, (used / 100) * WEEKLY_SEGMENTS.length - segment));
    return Math.round(filled * 10_000) / 100;
  });
}

export type UsedLevel = 'error' | 'warning' | 'normal';

/** 쓴 비율 단계. 막대 채움색과 숫자 글자색이 같은 기준을 쓴다. */
export function usedLevel(usedPercent: number): UsedLevel {
  return usedPercent >= 95 ? 'error' : usedPercent >= 80 ? 'warning' : 'normal';
}

function makeStyles(t: DesignTokens, trackHeight: number, cursorHeight: number) {
  return {
    wrap: { position: 'relative' },
    track: { height: trackHeight, flexDirection: 'row', gap: t.spacing.xxs / 2 },
    segment: { flex: 1, borderRadius: t.foundation.radius.capsule, backgroundColor: t.colors.border, overflow: 'hidden' },
    fill: { height: '100%', borderRadius: t.foundation.radius.capsule },
    cursor: {
      position: 'absolute', top: '50%', width: t.spacing.xxs, height: cursorHeight,
      marginTop: -cursorHeight / 2, marginLeft: -t.spacing.xxs / 2,
      borderRadius: t.foundation.radius.capsule, backgroundColor: t.colors.textPrimary,
    },
  } as const;
}

export function WeeklyQuotaBar({
  used,
  elapsed,
  testID,
  cursorTestID,
  trackHeight,
  cursorHeight,
  segmentColor,
  cursorColor,
}: {
  /** 쓴 비율 0~100. */
  used: number;
  /** 7일 창에서 지난 비율 0~1. null이면 커서를 그리지 않는다. */
  elapsed: number | null;
  testID?: string;
  cursorTestID?: string;
  /** 바깥 자리가 정한 높이. 없으면 설정 격자의 트랙 높이 토큰을 쓴다. */
  trackHeight?: number;
  /** 커서 높이. 없으면 설정 격자의 커서 높이 토큰을 쓴다. */
  cursorHeight?: number;
  segmentColor?: string;
  cursorColor?: string;
}) {
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t, trackHeight ?? t.spacing.xs, cursorHeight ?? t.spacing.md), [t, trackHeight, cursorHeight]);
  const clamped = Math.max(0, Math.min(100, used));
  const level = usedLevel(clamped);
  const fillColor = level === 'error' ? t.colors.error : level === 'warning' ? t.colors.warning : t.colors.accent;
  return (
    <View style={styles.wrap}>
      <View testID={testID} style={styles.track}>
        {weeklySegmentPercents(clamped).map((percent, segment) => (
          <View key={segment} style={[styles.segment, segmentColor ? { backgroundColor: segmentColor } : null]}>
            <View style={[styles.fill, { width: `${percent}%`, backgroundColor: fillColor }]} />
          </View>
        ))}
      </View>
      {elapsed === null ? null : (
        <View testID={cursorTestID} pointerEvents="none"
          style={[styles.cursor, cursorColor ? { backgroundColor: cursorColor } : null, { left: `${elapsed * 100}%` }]} />
      )}
    </View>
  );
}
