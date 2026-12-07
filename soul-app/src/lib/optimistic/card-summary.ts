import type { CardDto } from '../../api/cardTypes';

const REQUEST_PREVIEW_LENGTH = 200;
const UNREAD_ITEM = {
  result: null, evidence: [], caveat: null, rev: 0, fixOpen: 0,
  reopened: null, from: null, createdAt: '', reportedAt: null,
};

export function completeCardSummary(card: CardDto, known?: CardDto): CardDto {
  if (card.brief !== undefined && !card.summaryOnly) return card;
  const knownItems = new Map(known?.items?.map((item) => [item.id, item]));
  const { summaryOnly: _summaryOnly, ...summary } = card;
  const keepsRequest = known && summary.request.length >= REQUEST_PREVIEW_LENGTH
    && known.request.startsWith(summary.request);
  const sameAssignee = known && known.assigneeAgentId === summary.assigneeAgentId;
  return {
    ...summary,
    brief: known?.brief ?? '',
    request: keepsRequest ? known.request : summary.request,
    ...(summary.items ? {
      items: summary.items.map((item) => {
        const previous = knownItems.get(item.id);
        if (!previous) return { ...UNREAD_ITEM, ...item };
        const { title, state, display, confirmed } = item;
        return { ...previous, title, state, display, confirmed };
      }),
    } : {}),
    ...(summary.assigneeAgent === undefined && sameAssignee && known.assigneeAgent !== undefined
      ? { assigneeAgent: known.assigneeAgent } : {}),
    ...(summary.latestActivity === undefined && known?.latestActivity !== undefined
      ? { latestActivity: known.latestActivity } : {}),
    ...(known && !known.summaryOnly ? {} : { summaryOnly: true as const }),
  };
}
