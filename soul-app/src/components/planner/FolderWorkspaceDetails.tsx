import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import type { PlannerFolder } from '../../api/plannerTypes';
import { createPlannerVisualRoles, useTokens, type DesignTokens } from '../../theme';
import { GroupedGlassSheet } from './GroupedGlassSheet';
import { FOLDER_STATUS_LABEL } from './PlannerFolderRow';

/** Status and assignee of the folder. Guidance, references and defaults live in FolderContextSection. */
export function FolderWorkspaceDetails({
  folderSummary,
  onEditTitle,
}: {
  folderSummary: PlannerFolder;
  onEditTitle?: () => void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const planner = useMemo(() => createPlannerVisualRoles(t), [t]);
  const styles = useMemo(() => makeStyles(t), [t]);

  return (
    <GroupedGlassSheet testID="task-workspace-details-group">
      <View testID="task-workspace-status-row" style={styles.row}>
        <Text style={styles.label}>{translate('cards:statusLabel')}</Text>
        <Text style={[styles.value, { color: planner.statusTone[folderSummary.status] }]}>
          {translate(FOLDER_STATUS_LABEL[folderSummary.status].key)}
        </Text>
        {onEditTitle ? (
          <TouchableOpacity
            testID="task-workspace-title-edit-action"
            accessibilityLabel={translate('folders:title.edit')}
            style={styles.action}
            onPress={onEditTitle}
          >
            <Text style={styles.link}>{translate('app-planner:folder.editTitle')}</Text>
          </TouchableOpacity>
        ) : null}
      </View>
      <View testID="task-workspace-assignee-row" style={styles.row}>
        <Text style={styles.label}>{translate('app-cards:author.assignee')}</Text>
        <Text style={styles.value} numberOfLines={1} ellipsizeMode="tail">
          {folderSummary.assignee === null ? translate('cards:unassigned') : folderSummary.assignee || translate('agents:unassigned')}
        </Text>
      </View>
    </GroupedGlassSheet>
  );
}

function makeStyles(t: DesignTokens) {
  const planner = createPlannerVisualRoles(t);
  return StyleSheet.create({
    row: {
      minHeight: planner.minHeight.context,
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.uiSpacing.sm,
      paddingHorizontal: t.cardLayout.padding,
      paddingVertical: t.uiSpacing.sm,
    },
    label: {
      width: planner.statusColumn + planner.contentIconFrame,
      color: t.colors.textSecondary,
      ...planner.typography.meta,
    },
    value: { flex: 1, color: t.colors.textPrimary, ...planner.typography.body },
    action: {
      minWidth: t.hitTarget.min,
      minHeight: t.hitTarget.min,
      alignItems: 'center',
      justifyContent: 'center',
    },
    link: { color: t.colors.accent, ...planner.typography.label },
  });
}
