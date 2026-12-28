import { FrameLoading } from '../components/FrameLoading';
import { usePlannerAccess } from '../components/settings/useDashboardAdminStatus';
import { useTranslation } from 'react-i18next';
import { useLayoutEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { PlannerFolder } from '../api/plannerTypes';
import type { Folder } from '../api/types';
import { SettingsSegmentedControl } from '../components/settings/SettingsSegmentedControl';
import { createPlannerVisualRoles, useTokens } from '../theme';
import { ProjectListScreen } from './ProjectListScreen';
import { StarredFoldersScreen } from './StarredFoldersScreen';
import { useDuoSideBand } from '../navigation/duoSideBand';

export type FolderListTab = 'starred' | 'all';

/** The picker control owns the same typography and hit targets in both surfaces. */
export function FolderListScreen({ active = true, onOpenFolder, onOpenProject, onTabChange, selectedTab }: {
  active?: boolean;
  onOpenFolder?: (folder: PlannerFolder) => void;
  onOpenProject?: (folder: Folder, projectPageId: string) => void;
  onTabChange?: (tab: FolderListTab) => void;
  selectedTab?: FolderListTab;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const duo = useDuoSideBand();
  const [internalTab, setTab] = useState<FolderListTab>('starred');
  const allowed = usePlannerAccess();
  const tab = allowed === false ? 'all' : selectedTab ?? internalTab;
  const [allVisited, setAllVisited] = useState(false);
  const styles = useMemo(() => {
    const planner = createPlannerVisualRoles(t);
    return StyleSheet.create({
      frame: { flex: 1 },
      tabs: { paddingHorizontal: planner.pageInset, paddingTop: t.uiSpacing.lg },
      content: { flex: 1 },
      hidden: { display: 'none' },
    });
  }, [t]);
  useLayoutEffect(() => { if (allowed !== null) onTabChange?.(tab); }, [allowed, onTabChange, tab]);
  useLayoutEffect(() => { if (tab === 'all') setAllVisited(true); }, [tab]);
  return <View testID="folder-list-screen" style={styles.frame}>
    {allowed === null ? <FrameLoading testID="planner-access-loading" /> : null}
    {allowed && !duo ? <View testID="folder-list-tabs" style={styles.tabs}>
      <SettingsSegmentedControl<FolderListTab> id="folder-list" value={tab} onChange={(next) => {
        if (next === 'all') setAllVisited(true);
        setTab(next);
      }} options={[{ value: 'starred', label: translate('sessions:importantWork') }, { value: 'all', label: translate('folders:mobile.allFolders') }]} />
    </View> : null}
    <View style={[styles.content, tab !== 'starred' && styles.hidden]}>
      {allowed ? <StarredFoldersScreen embedded active={active && tab === 'starred'} onOpenFolder={onOpenFolder} /> : null}
    </View>
    {allVisited ? <View style={[styles.content, tab !== 'all' && styles.hidden]}>
      <ProjectListScreen embedded onOpenProject={onOpenProject} />
    </View> : null}
  </View>;
}
