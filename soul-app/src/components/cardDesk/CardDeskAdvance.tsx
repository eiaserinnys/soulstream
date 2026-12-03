import React, { createContext, useCallback, useContext, useLayoutEffect, useRef } from 'react';
import type { CardDto } from '../../api/cardTypes';
import { attentionCardIds, nextAttentionCardId } from './cardDeskAttention';

type PlanAdvance = (cardId: string) => (() => void) | null;
const CardDeskAdvanceContext = createContext<PlanAdvance | null>(null);

export function CardDeskAdvance({ cards, selectedCardId, active, onSelect, markSeen, children }: {
  cards: readonly CardDto[]; selectedCardId: string | null; active: boolean;
  onSelect(id: string): void; markSeen(id: string): void; children: React.ReactNode;
}) {
  const live = useRef({ cards, selectedCardId, active, onSelect, markSeen, revision: 0 });
  const previous = live.current;
  live.current = { cards, selectedCardId, active, onSelect, markSeen,
    revision: previous.revision + (previous.selectedCardId !== selectedCardId || previous.active !== active ? 1 : 0) };
  useLayoutEffect(() => () => { live.current.active = false; }, []);
  const plan = useCallback<PlanAdvance>((cardId) => {
    const start = live.current;
    const order = attentionCardIds(start.cards);
    if (!start.active || start.selectedCardId !== cardId || !order.includes(cardId)) return null;
    const revision = start.revision;
    return () => {
      const current = live.current;
      if (!current.active || current.selectedCardId !== cardId || current.revision !== revision) return;
      const next = nextAttentionCardId(order, current.cards, cardId);
      if (!next) return;
      current.markSeen(cardId);
      current.onSelect(next);
    };
  }, []);
  return <CardDeskAdvanceContext.Provider value={plan}>{children}</CardDeskAdvanceContext.Provider>;
}

export function useDetailDeskAdvance(cardId: string, composing: boolean) {
  const composingRef = useRef(composing);
  composingRef.current = composing;
  const planDeskAdvance = useContext(CardDeskAdvanceContext);
  const answerAdvance = useRef<(() => void) | null>(null);
  const planAdvance = useCallback((waitForComposer = false) => {
    const advance = planDeskAdvance?.(cardId);
    return advance ? () => { if (!waitForComposer || !composingRef.current) advance(); } : null;
  }, [cardId, planDeskAdvance]);
  return { planAdvance, composingRef, answerAdvance, inCardDesk: planDeskAdvance !== null };
}
