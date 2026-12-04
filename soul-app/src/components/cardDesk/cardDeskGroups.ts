import { sortByStatusChange } from '../../../../packages/soul-ui/src/cards/card-order';
import type { CardDto } from '../../api/cardTypes';
import { groupPersistentSessionTasks, PERSISTENT_SESSION_TASK_STATUSES, type PersistentSessionTaskStatus } from '../../lib/persistent-session-tasks';

export type CardDeskGroupKey = PersistentSessionTaskStatus | 'archived';
export const CARD_DESK_GROUP_KEYS: readonly CardDeskGroupKey[] = [...PERSISTENT_SESSION_TASK_STATUSES, 'archived'];
export function groupCardDesk(cards: readonly CardDto[], now = Date.now()) {
  const groups = groupPersistentSessionTasks(cards).map(group => ({ key: group.status as CardDeskGroupKey, label: group.label, cards: group.cards }));
  const archived = sortByStatusChange(cards.filter(card => card.status === 'on_hold' ||
    ((card.status === 'done' || card.status === 'cancelled') && Date.parse(card.statusChangedAt ?? card.updatedAt) >= now - 24 * 60 * 60 * 1000)));
  if (archived.length) groups.push({ key: 'archived', label: '', cards: archived });
  return groups;
}
