import { useEffect, useMemo } from 'react';
import { View } from 'react-native';
import { useTokens } from '../theme';
import { PostItCard } from '../components/planner/PostItCard';
import type { ApiClient } from '../api/client';
import type { CardDto } from '../api/cardTypes';
import { performCardTransition } from '../lib/card-transition';
import { createReviewApi, initialCards, makeCard } from './fixtures';

const startingCard: CardDto = { ...makeCard('todo'), id: 'postit-status-starting', nodeId: 'public-node' };
const cards: ReadonlyArray<readonly [string, CardDto]> = [
  ...initialCards.map((card) => [card.status === 'blocked' ? 'blockedQuestion' : card.status, card] as const),
  ['blocked', { ...makeCard('blocked'), id: 'postit-status-blocked', blockedKind: null }],
  ['starting', startingCard],
];

export function ReviewPostItStatus() {
  const t = useTokens();
  const api = useMemo((): ApiClient => {
    const base = createReviewApi('normal');
    return { ...base,
      getCard: async () => ({ ...await base.getCard('public-todo'), card: startingCard }),
      executeCard: () => new Promise<never>(() => {}),
    };
  }, []);
  useEffect(() => {
    void performCardTransition(api, startingCard, 'running', 'postit-status-starting').catch(() => undefined);
  }, [api]);
  return <View style={{ gap: t.uiSpacing.md, alignItems: 'flex-start' }}>
    {cards.map(([key, card]) => <View key={key} testID={`postit-status-sample-${key}`}>
      <PostItCard api={null} card={card} variant="compact" onOpen={() => {}} />
    </View>)}
  </View>;
}
