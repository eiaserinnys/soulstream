import { translateShared } from '../i18n/appI18n';
import { cardBoardStatusLabel } from '../../../packages/soul-ui/src/lib/card-board-status-labels';
import type { CardDto } from '../api/cardTypes';
import { sortCardsInStatus } from '../../../packages/soul-ui/src/cards/card-order';

export const PERSISTENT_SESSION_TASK_STATUSES = ['running', 'blocked', 'awaiting_verification', 'supervisor_review', 'review', 'queued', 'todo'] as const;
export type PersistentSessionTaskStatus = typeof PERSISTENT_SESSION_TASK_STATUSES[number];

export interface PersistentSessionTaskGroup {
  status: PersistentSessionTaskStatus;
  label: string;
  cards: CardDto[];
}

export function groupPersistentSessionTasks(cards: readonly CardDto[]): PersistentSessionTaskGroup[] {
  return PERSISTENT_SESSION_TASK_STATUSES.flatMap((status) => {
    const matching = sortCardsInStatus(cards.filter((card) => card.status === status));
    if (matching.length === 0) return [];
    const label = cardBoardStatusLabel(status, translateShared);
    return [{ status, label, cards: matching }];
  });
}
