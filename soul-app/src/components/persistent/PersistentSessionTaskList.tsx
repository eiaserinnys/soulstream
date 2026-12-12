import { useEffect, useMemo } from 'react';
import { FlatList, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { ApiClient } from '../../api/client';
import type { CardDto } from '../../api/cardTypes';
import type { CardStatus } from '../../../../packages/wire-schema/generated/typescript/index';
import { decodeAuthJwt } from '../../auth/jwt-payload';
import { useCardList } from '../../hooks/useCardList';
import { FrameLoading } from '../FrameLoading';
import { groupPersistentSessionTasks } from '../../lib/persistent-session-tasks';
import { useAuthStore } from '../../store/authStore';
import { useSettingsStore } from '../../store/settingsStore';
import { useTokens } from '../../theme';
import { GlassButton } from '../GlassSurface';
import { CardRow } from '../planner/CardRow';
import { PlannerSectionHeader } from '../planner/PlannerSectionHeader';

export interface PersistentSessionTaskListProps {
  api: ApiClient | null;
  onOpenCard(cardId: string): void;
  visible?: boolean;
  unreadIds?: ReadonlySet<string>;
  tracking?: boolean;
  onCardsChange?(cards: CardDto[]): void;
  list?: ReturnType<typeof useCardList>;
  /** 떠 있는 레일 캡슐 뒤로 목록을 잇기 위해 스크롤 내용에 더하는 안쪽 여백. */
  contentInset?: { top?: number; bottom?: number };
}

export function PersistentSessionTaskList(props: PersistentSessionTaskListProps) {
  return props.list ? <TaskListContent {...props} list={props.list} /> : <TaskListWithOwnData {...props} />;
}
function TaskListWithOwnData(props: PersistentSessionTaskListProps) {
  const list = useCardList(props.api, undefined, props.tracking ?? props.visible ?? true);
  return <TaskListContent {...props} list={list} />;
}
function TaskListContent({ api, onOpenCard, visible = true, contentInset, unreadIds, onCardsChange, list }: PersistentSessionTaskListProps & { list: ReturnType<typeof useCardList> }) {
  const { t: translate, i18n } = useTranslation();
  const t = useTokens();
  const serverUrl = useSettingsStore(state => state.serverUrl);
  const jwt = useAuthStore(state => state.jwt);
  const email = decodeAuthJwt(jwt)?.email;
  const collapsedTaskGroups = useSettingsStore(state => state.getPersistentSessionDevicePreference(serverUrl, email).collapsedTaskGroups);
  const setCollapsedTaskGroups = useSettingsStore(state => state.setPersistentSessionCollapsedTaskGroups);
  const { cards, loading, error, refresh } = list;
  useEffect(() => { onCardsChange?.(cards); }, [cards, onCardsChange]);
  const groups = useMemo(() => groupPersistentSessionTasks(cards), [cards, i18n.language]);
  const summaryNumberTemplate = useMemo(() => {
    let longest: string | undefined;
    for (const group of groups) for (const card of group.cards) {
      if (card.number == null) continue;
      const label = `#${card.number}`;
      if (longest == null || label.length > longest.length) longest = label;
    }
    return longest;
  }, [groups]);
  const hiddenStyle = visible ? undefined : { display: 'none' as const };
  function toggleGroup(status: CardStatus) {
    const next = collapsedTaskGroups.includes(status)
      ? collapsedTaskGroups.filter(group => group !== status)
      : [...collapsedTaskGroups, status];
    setCollapsedTaskGroups(serverUrl, email, next);
  }

  if (loading && cards.length === 0) return <View testID="persistent-task-list-loading" style={{ flex: 1, minHeight: t.foundation.minHeight.row,
    padding: t.foundation.pageInset, paddingTop: contentInset?.top, alignItems: 'center', justifyContent: 'center', ...hiddenStyle }}>
    <FrameLoading />
  </View>;
  if (error && cards.length === 0) return <View testID="persistent-task-list-error-state" style={{ paddingVertical: t.foundation.pageInset, paddingTop: contentInset?.top, gap: t.uiSpacing.sm, ...hiddenStyle }}>
    <Text testID="persistent-task-list-error" style={{ ...t.foundation.typography.body, color: t.colors.errorText }}>{translate('persistent:tasks.loadError')}</Text>
    <GlassButton variant="paper" accessibilityLabel={translate('app-sessions:taskList.reload')} onPress={refresh}>
      <Text style={{ ...t.foundation.typography.body, color: t.colors.textPrimary }}>{translate('persistent:retry')}</Text>
    </GlassButton>
  </View>;
  if (groups.length === 0) return <Text testID="persistent-task-list-empty" style={{ ...t.foundation.typography.body, color: t.colors.textSecondary, paddingTop: contentInset?.top, ...hiddenStyle }}>
    {translate('persistent:tasks.empty')}
  </Text>;

  const items = groups.flatMap((group, groupIndex) => [
    { key: `group:${group.status}`, group, card: undefined, marginTop: groupIndex > 0 ? t.uiSpacing.xxl : 0 },
    ...(collapsedTaskGroups.includes(group.status) ? []
      : group.cards.map((card, index) => ({ key: card.id, group, card, marginTop: index > 0 ? 0 : t.uiSpacing.md }))),
  ]);

  return <FlatList testID="persistent-task-list" showsVerticalScrollIndicator={false}
    style={{ marginHorizontal: -t.uiSpacing.sm, ...hiddenStyle }}
    contentContainerStyle={{ paddingHorizontal: t.uiSpacing.sm,
      paddingTop: contentInset?.top, paddingBottom: contentInset?.bottom }}
    data={items} keyExtractor={item => item.key} initialNumToRender={20}
    renderItem={({ item: { group, card, marginTop } }) => card
      ? <View style={{ marginTop }}><CardRow api={api} card={card} variant="summary"
        summaryNumberTemplate={summaryNumberTemplate} unread={unreadIds?.has(card.id)} onOpen={() => onOpenCard(card.id)} /></View>
      : <View testID={`persistent-task-group-${group.status}`} style={{ marginTop }}>
        <PlannerSectionHeader testID={`persistent-task-group-header-${group.status}`} countTestID={`persistent-task-group-count-${group.status}`}
          title={group.label} variant="quiet" count={group.cards.length} countText={translate('cards:count', { count: group.cards.length })} expanded={!collapsedTaskGroups.includes(group.status)}
          onToggle={() => toggleGroup(group.status)} />
      </View>} />;
}
