import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Platform, StyleSheet, Text, View } from 'react-native';
import type { ApiClient } from '../../api/client';
import type { Folder } from '../../api/types';
import { formatExecutionDefaultsSummary } from '../../lib/folder-settings';
import { createPlannerVisualRoles, useTokens, type DesignTokens } from '../../theme';
import { FailedRow } from './FolderContextParts';
import { GroupedGlassSheet } from './GroupedGlassSheet';
import { PlannerSectionHeader } from './PlannerSectionHeader';
import { useExecutionDefaultsNames, useFolderContextChain, usePageSessionDefaults } from './useFolderContext';

/** Read-only summary of the folder's guidance, references and execution defaults with one 「설정」 entry. */
export function FolderContextSection({ api, folderId, folderPageId, folders, active, onOpenSettings }: {
  api: ApiClient | null;
  folderId: string;
  folderPageId: string;
  folders: readonly Folder[];
  active: boolean;
  onOpenSettings?: () => void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const chain = useFolderContextChain(api, folderId, folders, active);
  const defaults = usePageSessionDefaults(api, folderPageId, folders, active);
  const names = useExecutionDefaultsNames(api, defaults.data?.defaults ?? null);
  const guidance = chain.data?.guidance.map((item) => item.text).join('\n\n') ?? '';
  const references = chain.data?.atomReferences.map((item) => item.nodeTitle).join(' · ') ?? '';
  const defaultsSummary = defaults.data ? formatExecutionDefaultsSummary(names) : '';
  const loading = chain.loading || defaults.loading;
  const failed = Boolean(chain.error ?? defaults.error);
  const retry = () => { chain.retry(); defaults.retry(); };
  const value = (text: string, lines: number, pending: boolean) => pending
    ? <ActivityIndicator style={styles.loading} color={t.colors.accent} />
    : <Text selectable style={[text ? styles.value : styles.empty, styles.keepAll]} numberOfLines={lines} lineBreakStrategyIOS="hangul-word">{text || translate('folders:settings.none')}</Text>;
  return (
    <View style={styles.group}>
      <PlannerSectionHeader title={translate('folders:settings.context')} testID="planner-section-header-context"
        actionLabel={onOpenSettings ? translate('folders:settings.settings') : undefined} onAction={onOpenSettings} />
      <GroupedGlassSheet testID="folder-context-summary">
        {failed ? [
          <FailedRow key="failed" testID="folder-context-failed" message={translate('folders:context.loadError')} onRetry={retry} />,
        ] : [
          <View key="guidance" testID="folder-context-guidance" style={[styles.row, styles.top]}>
            <Text style={styles.label}>{translate('folders:settings.guidance')}</Text>
            {value(guidance, 2, chain.loading)}
          </View>,
          <View key="references" testID="folder-context-references" style={styles.row}>
            <Text style={styles.label}>{translate('folders:settings.references')}</Text>
            {value(references, 1, chain.loading)}
          </View>,
          <View key="defaults" testID="folder-context-defaults" style={styles.row}>
            <Text style={styles.label}>{translate('app-planner:context.defaultsLabel')}</Text>
            {value(defaultsSummary, 1, loading || names.loading)}
          </View>,
        ]}
      </GroupedGlassSheet>
    </View>
  );
}

function makeStyles(t: DesignTokens) {
  const planner = createPlannerVisualRoles(t);
  return StyleSheet.create({
    group: { gap: t.spacing.sm },
    row: {
      minHeight: planner.minHeight.context,
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.uiSpacing.sm,
      paddingHorizontal: t.cardLayout.padding,
      paddingVertical: t.uiSpacing.sm,
    },
    top: { alignItems: 'flex-start' },
    label: { width: planner.statusColumn + planner.contentIconFrame, color: t.colors.textSecondary, ...planner.typography.meta },
    value: { flex: 1, color: t.colors.textPrimary, ...planner.typography.body },
    empty: { flex: 1, color: t.colors.textTertiary, ...planner.typography.body },
    keepAll: Platform.OS === 'web' ? { wordBreak: 'keep-all', overflowWrap: 'anywhere' } as object : {},
    loading: { flex: 1, alignItems: 'flex-start' },
  });
}
