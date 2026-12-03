import { StyleSheet } from 'react-native';
import { type DesignTokens } from '../../theme';

/** 알림 말풍선 자리를 배치할 때 사용하는 최소 높이. */
export function minimumReportBubbleHeight(t: DesignTokens) {
  return t.uiSpacing.md + t.foundation.typography.cardTitle.lineHeight + t.uiSpacing.sm
    + 2 * t.foundation.typography.body.lineHeight + t.uiSpacing.md
    + 3 * (Math.max(t.hitTarget.min, t.foundation.minHeight.secondary) + 2 * StyleSheet.hairlineWidth)
    + 2 * t.uiSpacing.xs + t.hitTarget.min + t.uiSpacing.sm + t.uiSpacing.lg + 2 * StyleSheet.hairlineWidth;
}
