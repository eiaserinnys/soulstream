import { usePlannerAccess } from '../settings/useDashboardAdminStatus';
import { useMemo, useState } from 'react';
import { ScrollView, TextInput, View, Text } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { ApiClient } from '../../api/client';
import { usePlannerStarred } from '../../hooks/usePlannerStarred';
import { buildPlannerProjectTreeRows } from '../../lib/planner-project-tree';
import { useSessionStore } from '../../store/sessionStore';
import { useTokens } from '../../theme';
import { AppModalSurface } from '../AppModalSurface';
import { GlassButton } from '../GlassSurface';
import { SettingsSegmentedControl } from '../settings/SettingsSegmentedControl';
import { ProjectTreeSheet } from './ProjectTreeSheet';
import { StarredFolderList } from './StarredFolderList';
import { cardStyles } from './Card.styles';

export function FolderSelectionSheet({ api, onSelect, onClose }: {
  api: ApiClient | null; onSelect(folderId: string): void; onClose(): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => cardStyles(t), [t]);
  const folders = useSessionStore((state) => state.catalog.folders);
  const [tab, setTab] = useState<'starred' | 'all'>('starred');
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const allowed = usePlannerAccess();
  const starred = usePlannerStarred(api, !!allowed);
  const selectable = folders.filter((folder) => !folder.archived && folder.id !== 'llm' && folder.id !== 'claude');
  const needle = query.trim().toLocaleLowerCase();
  const allRows = buildPlannerProjectTreeRows(selectable, needle ? new Set(selectable.map((folder) => folder.id)) : expanded);
  const rows = needle ? allRows.filter((row) => row.folder.name.toLocaleLowerCase().includes(needle)) : allRows;
  const choose = (id: string) => { onSelect(id); onClose(); };
  return <AppModalSurface visible modalId="modal_card_assignment" variant="expanded" presentationStyle="pageSheet" onRequestClose={onClose}>
    <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Text style={styles.heading}>{translate('cards:selectFolder')}</Text>
      <TextInput accessibilityLabel={translate('app-cards:folder.search')} placeholder={translate('app-cards:folder.search')} value={query} onChangeText={setQuery} style={styles.input} placeholderTextColor={t.colors.textPlaceholder} />
      {allowed ? <SettingsSegmentedControl<'starred' | 'all'> id="folder-selection" value={tab} onChange={setTab} options={[{ value: 'starred', label: translate('folders:picker.starred') }, { value: 'all', label: translate('folders:picker.all') }]} /> : null}
      {allowed && tab === 'starred' ? <StarredFolderList folders={starred.data.items.filter((folder) => folder.page.title.toLocaleLowerCase().includes(needle))}
        loading={starred.loading} error={starred.error} hasMore={!!starred.data.nextCursor} onLoadMore={starred.loadMore}
        onSelect={(folder) => choose(folder.folderId)} />
        : <ProjectTreeSheet rows={rows} onToggle={(id) => setExpanded((old) => { const next = new Set(old); if (next.has(id)) next.delete(id); else next.add(id); return next; })}
          onSelectFolder={(folder) => choose(folder.id)} onOpen={(folder) => choose(folder.id)} onLongPress={() => undefined} />}
      <View style={styles.actions}><GlassButton onPress={onClose}><Text style={styles.body}>{translate('persistent:close')}</Text></GlassButton></View>
    </ScrollView>
  </AppModalSurface>;
}
