import type { CardSearchHit, SearchScope } from '../../../../packages/search-contract/src/search_model';
import type { SessionSearchRow } from '../../../../packages/search-contract/src/session_search_rows';

export type SearchListItem =
  | { kind: 'session'; row: SessionSearchRow }
  | { kind: 'card'; hit: CardSearchHit }
  | { kind: 'section'; section: 'Cards' | 'Sessions' }
  | { kind: 'more-cards' };

export const ALL_CARD_ROW_LIMIT = 4;

export function buildSearchListItems(
  scope: SearchScope,
  cardHits: readonly CardSearchHit[],
  hasMoreCards: boolean,
  rows: readonly SessionSearchRow[],
): SearchListItem[] {
  const items: SearchListItem[] = [];
  if (cardHits.length > 0) {
    if (scope === 'all') items.push({ kind: 'section', section: 'Cards' });
    for (const hit of cardHits) items.push({ kind: 'card', hit });
    if (scope === 'all' && hasMoreCards) items.push({ kind: 'more-cards' });
    if (scope === 'all' && rows.length > 0) items.push({ kind: 'section', section: 'Sessions' });
  }
  for (const row of rows) items.push({ kind: 'session', row });
  return items;
}

export function searchListItemKey(item: SearchListItem): string {
  switch (item.kind) {
    case 'card': return `card:${item.hit.id}`;
    case 'session': return `session:${item.row.session_id}`;
    case 'section': return `section:${item.section}`;
    case 'more-cards': return item.kind;
  }
}
