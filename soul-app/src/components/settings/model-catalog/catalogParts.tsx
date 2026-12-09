import { Children, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';
import { useTokens, type DesignTokens } from '../../../theme';
import { FrameLoading } from '../../FrameLoading';
import { SettingsLoadState } from '../SettingsAdminStates';
import { useSettingsWorkspace } from '../SettingsWorkspaceContext';
import type { AdminSetting } from '../useAdminSetting';

export function useCatalogStyles() {
  const t = useTokens();
  return useMemo(() => makeStyles(t), [t]);
}

/** 구역 안의 읽는 중과 실패. 읽는 중 표시는 위아래 여백을 더하지 않고 구역의 여백만 쓴다. */
export function CatalogLoadState({ setting, testID }: { setting: AdminSetting; testID: string }) {
  const { t: translate } = useTranslation();
  const styles = useCatalogStyles();
  if (setting.loadError) return <SettingsLoadState setting={setting} testID={testID} />;
  return setting.payload ? null : <FrameLoading testID={`${testID}-loading`} inline style={[styles.flushTop, styles.flushBottom]} text={translate('jobs:common.loading')} />;
}

/** 읽기 칸 묶음. 넓은 화면은 두 열, 좁은 화면은 한 열이며 칸 사이 간격은 하나다. */
export function CatalogFields({ children }: { children: React.ReactNode }) {
  const styles = useCatalogStyles();
  const columns = useSettingsWorkspace()?.columns ?? false;
  return <View style={styles.fields}>
    {Children.map(children, child => <View style={columns ? styles.halfField : styles.fullField}>{child}</View>)}
  </View>;
}

function makeStyles(t: DesignTokens) {
  return StyleSheet.create({
    head: { paddingHorizontal: t.cardLayout.padding, paddingBottom: t.spacing.md },
    groupName: { ...t.foundation.typography.meta, fontWeight: '600', color: t.colors.textSecondary, paddingTop: t.spacing.md },
    groupFirstRow: { paddingTop: t.spacing.xs },
    flushTop: { paddingTop: 0 },
    flushBottom: { paddingBottom: 0 },
    readRow: { paddingVertical: t.spacing.sm, gap: t.spacing.xxs, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.colors.border },
    lastRow: { borderBottomWidth: 0, paddingBottom: 0 },
    detail: { paddingTop: t.spacing.xs, paddingBottom: t.spacing.md, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.colors.border },
    fields: { flexDirection: 'row', flexWrap: 'wrap', gap: t.spacing.md },
    halfField: { flexBasis: '45%', flexGrow: 1, minWidth: 0 },
    fullField: { width: '100%' },
    rateGrid: { flexDirection: 'row', gap: t.spacing.sm },
    rateCell: { flex: 1, minWidth: 0 },
    rateLine: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: t.spacing.md },
    rateLabel: { flexShrink: 1 },
  });
}
