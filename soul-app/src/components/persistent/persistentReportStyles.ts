import { StyleSheet } from 'react-native';
import { type DesignTokens } from '../../theme';

/** Existing tablet rows: 12 + 22 + 8 + 2*22 + 12 + 3*(48+2) + 2*4 + 48 + 8 + 16 + 2 = 330.
 * Title, two body lines, three paper buttons and their gaps, navigation, padding and surface borders. */
export function minimumReportBubbleHeight(t: DesignTokens) {
  return t.uiSpacing.md + t.foundation.typography.cardTitle.lineHeight + t.uiSpacing.sm
    + 2 * t.foundation.typography.body.lineHeight + t.uiSpacing.md
    + 3 * (Math.max(t.hitTarget.min, t.foundation.minHeight.secondary) + 2 * StyleSheet.hairlineWidth)
    + 2 * t.uiSpacing.xs + t.hitTarget.min + t.uiSpacing.sm + t.uiSpacing.lg + 2 * StyleSheet.hairlineWidth;
}
