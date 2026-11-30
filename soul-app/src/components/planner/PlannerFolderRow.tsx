import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import type { PlannerFolder } from '../../api/plannerTypes';
import type { PlannerFolderStatus } from '../../../../packages/soul-ui/src/lib/planner-folder-status';
import { splitPlannerContentLabel } from '../../lib/planner-project-tree';
import { createPlannerVisualRoles, useTokens, type DesignTokens } from '../../theme';
import { GroupedGlassRow } from './GroupedGlassSheet';

export const FOLDER_STATUS_LABEL: Record<PlannerFolderStatus, { mark: string; key: string }> = {
  open: { mark: '○', key: 'folders:planner.folderOpen' },
  in_progress: { mark: '●', key: 'app-planner:row.statusRunning' },
  review: { mark: '◆', key: 'folders:planner.review' },
  completed: { mark: '✓', key: 'folders:planner.completed' },
};

export type PlannerFolderRowVariant = 'list' | 'sidebar';

export function PlannerFolderRow({
  folder,
  onPress,
  onLongPress,
  parentNavigation = false,
  variant = 'list',
}: {
  folder: PlannerFolder;
  onPress?: () => void;
  onLongPress?: () => void;
  parentNavigation?: boolean;
  /** sidebar: 이모지가 없으면 앞 칸을 비우지 않고, 상태 칸을 글자 폭으로 둔다. */
  variant?: PlannerFolderRowVariant;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const planner = useMemo(() => createPlannerVisualRoles(t), [t]);
  const styles = useMemo(() => makeStyles(t), [t]);
  const label = splitPlannerContentLabel(folder.page.title);
  const meta = [
    folder.assignee === null ? translate('cards:unassigned') : folder.assignee,
    folder.progress == null ? null : `${folder.progress}%`,
    folder.contextCount > 0 ? translate('app-planner:row.contextCount', { count: folder.contextCount }) : null,
  ].filter(Boolean).join(' · ');
  const sidebar = variant === 'sidebar';
  const showLeading = !sidebar || parentNavigation || Boolean(label.emoji);
  return (
    <GroupedGlassRow
      testID={`planner-task-row-${folder.page.id}`}
      accessibilityLabel={parentNavigation ? translate('app-planner:row.parentFolderNamed', { title: folder.page.title }) : folder.page.title}
      onPress={onPress}
      onLongPress={onLongPress}
      style={styles.row}
    >
      {showLeading ? <View testID={`planner-task-leading-${folder.page.id}`} style={styles.leading}>
        {parentNavigation ? <Ionicons name="folder-outline" size={t.iconSize.prominent} color={t.colors.textMuted} />
          : label.emoji ? <Text style={styles.emoji}>{label.emoji}</Text> : null}
      </View> : null}
      <View style={styles.copy}>
        {parentNavigation ? <Text style={styles.caption}>{translate('folders:workspace.parentFolder')}</Text> : null}
        <Text
          testID={`planner-task-title-${folder.page.id}`}
          style={styles.title}
          numberOfLines={1}
          ellipsizeMode="tail"
        >
          {label.title}
        </Text>
        {!parentNavigation ? <Text
          testID={`planner-task-meta-${folder.page.id}`}
          style={styles.meta}
          numberOfLines={1}
          ellipsizeMode="tail"
        >
          {meta}
        </Text> : null}
      </View>
      {parentNavigation ? <View testID="planner-task-parent-arrow" style={styles.parentArrow}>
        <Ionicons name="arrow-up" size={t.iconSize.standard} color={t.colors.textMuted} />
      </View> : <Text
        testID={`planner-task-status-${folder.page.id}`}
        style={[styles.status, !sidebar && styles.statusColumn, { color: planner.statusTone[folder.status] }]}
        numberOfLines={1}
      >
        {`${FOLDER_STATUS_LABEL[folder.status].mark} ${translate(FOLDER_STATUS_LABEL[folder.status].key)}`}
      </Text>}
    </GroupedGlassRow>
  );
}

function makeStyles(t: DesignTokens) {
  const planner = createPlannerVisualRoles(t);
  return StyleSheet.create({
    row: {
      minHeight: planner.minHeight.folder,
      paddingHorizontal: t.cardLayout.padding,
      paddingVertical: t.uiSpacing.sm,
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.uiSpacing.sm,
    },
    leading: {
      width: planner.contentIconFrame,
      height: planner.contentIconFrame,
      alignItems: 'center',
      justifyContent: 'center',
    },
    emoji: { ...planner.typography.body },
    copy: { flex: 1, minWidth: 0, gap: t.uiSpacing.xxs },
    title: { color: t.colors.textPrimary, ...planner.typography.cardTitle },
    meta: { color: t.colors.textSecondary, ...planner.typography.meta },
    caption: { color: t.colors.textSecondary, ...planner.typography.meta },
    parentArrow: { width: planner.statusColumn, flexShrink: 0, alignItems: 'flex-end', justifyContent: 'center' },
    status: {
      flexShrink: 0,
      textAlign: 'right',
      ...planner.typography.label,
    },
    statusColumn: { width: planner.statusColumn },
  });
}
