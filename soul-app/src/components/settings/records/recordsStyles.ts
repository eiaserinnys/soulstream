import { useMemo } from 'react';
import { Platform, StyleSheet } from 'react-native';

import { useTokens, type DesignTokens } from '../../../theme';

export function useRecordsStyles() {
  const t = useTokens();
  return useMemo(() => makeStyles(t), [t]);
}

function makeStyles(t: DesignTokens) {
  const mono = Platform.OS === 'ios' ? 'Menlo' : 'monospace';
  return StyleSheet.create({
    meta: { ...t.foundation.typography.meta, color: t.colors.textSecondary, ...(Platform.OS === 'web' ? ({ wordBreak: 'keep-all', overflowWrap: 'anywhere' } as object) : {}) },
    identifier: { fontFamily: mono },
    time: { color: t.colors.textSecondary, fontVariant: ['tabular-nums'] },
    line: { flexDirection: 'row', alignItems: 'center', gap: t.spacing.sm },
    grow: { flex: 1, minWidth: 0 },
    date: { flex: 1, minWidth: 0, textAlign: 'center' },
    logRow: { flexDirection: 'row', alignItems: 'center', gap: t.spacing.sm, minHeight: t.hitTarget.min, paddingVertical: t.spacing.sm, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.colors.border },
    lastRow: { borderBottomWidth: 0 },
    loading: { paddingTop: 0, paddingBottom: 0, minHeight: t.hitTarget.min },
    block: { gap: t.spacing.sm },
    field: { gap: t.spacing.xs },
  });
}
