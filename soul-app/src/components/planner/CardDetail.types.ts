export type CardDetailTab = 'items' | 'comments' | 'sessions' | 'notes';

export type CardDetailVisitState = {
  cardId: string;
  initialTab: CardDetailTab;
  initiallyConfirmedIds: number[];
  newlyConfirmedIds: number[];
};
