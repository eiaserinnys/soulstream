import { create } from 'zustand';
import type { CardDetail, CardDto } from '../api/cardTypes';
import { captureAuthScope, subscribeAuthScope } from '../lib/auth-scope';
import { replaceEqualDeep } from '../lib/structural-sharing';

interface CardState {
  rows: Record<string, CardDto>;
  seq: number;
  rowSeq: Record<string, number>;
  listTicket: Record<string, number>;
  details: Record<string, CardDetail>;
  pendingItemConfirmations: Record<string, Record<number, { confirmed: boolean; requestId: string }>>;
  putCard(card: CardDto): void;
  putCards(cards: readonly CardDto[], snapshotSeq: number, ticket?: number): void;
  putDetail(detail: CardDetail): void;
  putMutationCard(card: CardDto): void;
  beginItemConfirmation(cardId: string, itemId: number, confirmed: boolean, requestId: string): boolean;
  finishItemConfirmation(cardId: string, itemId: number, requestId: string): void;
}
let nextListTicket = 0;

export const useCardStore = create<CardState>((set, get) => ({
  rows: {}, seq: 0, rowSeq: {}, listTicket: {}, details: {}, pendingItemConfirmations: {},
  putCard: (card) => set((state) => {
    if (state.rows[card.id]?.version > card.version) return state;
    const seq = state.seq + 1;
    const listTicket = { ...state.listTicket };
    delete listTicket[card.id];
    return {
      seq,
      listTicket,
      rowSeq: { ...state.rowSeq, [card.id]: seq },
      rows: { ...state.rows, [card.id]: card },
    };
  }),
  putCards: (cards, snapshotSeq, ticket = ++nextListTicket) => set((state) => {
    let rows = state.rows;
    const rowSeq = { ...state.rowSeq };
    const listTicket = { ...state.listTicket };
    let details = state.details;
    let seq = state.seq;
    for (const card of cards) {
      const currentVersion = rows[card.id]?.version ?? 0;
      if (currentVersion > card.version) continue;
      // 직접 변경과 더 늦게 시작한 목록은 이전 요청보다 우선한다.
      const previousTicket = state.listTicket?.[card.id];
      if (currentVersion === card.version && (state.rowSeq[card.id] ?? 0) > snapshotSeq
        && (previousTicket === undefined || previousTicket > ticket)) continue;
      const sharedCard = replaceEqualDeep(rows[card.id], card);
      const detail = details[card.id];
      const sharedDetail = detail && replaceEqualDeep(detail, { ...detail, card: sharedCard });
      seq += 1;
      rowSeq[card.id] = seq;
      listTicket[card.id] = ticket;
      if (sharedCard !== rows[card.id]) {
        if (rows === state.rows) rows = { ...rows };
        rows[card.id] = sharedCard;
      }
      if (sharedDetail && sharedDetail !== detail) {
        if (details === state.details) details = { ...details };
        details[card.id] = sharedDetail.card === sharedCard ? sharedDetail : { ...sharedDetail, card: sharedCard };
      }
    }
    return seq === state.seq ? state : { seq, rows, rowSeq, listTicket, details };
  }),
  putDetail: (detail) => set((state) => {
    if (state.rows[detail.card.id]?.version > detail.card.version) return state;
    const card = replaceEqualDeep(state.rows[detail.card.id], detail.card);
    const sharedDetail = replaceEqualDeep(state.details[card.id], card === detail.card ? detail : { ...detail, card });
    const seq = state.seq + 1;
    const listTicket = { ...state.listTicket };
    delete listTicket[detail.card.id];
    return {
      seq,
      listTicket,
      rowSeq: { ...state.rowSeq, [detail.card.id]: seq },
      rows: card === state.rows[card.id] ? state.rows : { ...state.rows, [detail.card.id]: card },
      details: sharedDetail === state.details[card.id] ? state.details : {
        ...state.details, [detail.card.id]: sharedDetail.card === card ? sharedDetail : { ...sharedDetail, card },
      },
    };
  }),
  putMutationCard: (card) => set((state) => {
    const detail = state.details[card.id];
    const newestVersion = Math.max(state.rows[card.id]?.version ?? -1, detail?.card.version ?? -1);
    if (newestVersion > card.version) return state;
    const seq = state.seq + 1;
    const listTicket = { ...state.listTicket };
    delete listTicket[card.id];
    return {
      seq,
      listTicket,
      rowSeq: { ...state.rowSeq, [card.id]: seq },
      rows: { ...state.rows, [card.id]: card },
      ...(detail ? { details: { ...state.details, [card.id]: { ...detail, card } } } : {}),
    };
  }),
  beginItemConfirmation: (cardId, itemId, confirmed, requestId) => {
    if (get().pendingItemConfirmations[cardId]?.[itemId]) return false;
    set((state) => ({ pendingItemConfirmations: {
      ...state.pendingItemConfirmations,
      [cardId]: { ...state.pendingItemConfirmations[cardId], [itemId]: { confirmed, requestId } },
    } }));
    return true;
  },
  finishItemConfirmation: (cardId, itemId, requestId) => set((state) => {
    const cardPending = state.pendingItemConfirmations[cardId];
    if (cardPending?.[itemId]?.requestId !== requestId) return state;
    const remaining = { ...cardPending };
    delete remaining[itemId];
    const pendingItemConfirmations = { ...state.pendingItemConfirmations };
    if (Object.keys(remaining).length) pendingItemConfirmations[cardId] = remaining;
    else delete pendingItemConfirmations[cardId];
    return { pendingItemConfirmations };
  }),
}));
subscribeAuthScope(() => useCardStore.setState({ rows: {}, seq: 0, rowSeq: {}, listTicket: {}, details: {}, pendingItemConfirmations: {} }));

export function beginCardListRequest() {
  return { seq: useCardStore.getState().seq, ticket: ++nextListTicket };
}

export async function refreshCard(
  api: { getCard(id: string): Promise<CardDetail>; getCardProgress?(id: string): Promise<import('../../../packages/soul-ui/src/lib/pas-report-thread-core').CardProgress> }, id: string,
) {
  const scope = captureAuthScope().generation;
  const [raw, progress] = await Promise.all([
    api.getCard(id),
    api.getCardProgress ? api.getCardProgress(id).then(value => ({ value, error: false as const }), () => ({ value: undefined, error: true as const }))
      : Promise.resolve(null),
  ]);
  const detail = progress ? { ...raw, progress: progress.value ?? useCardStore.getState().details[id]?.progress, progressError: progress.error } : raw;
  if (captureAuthScope().generation === scope) useCardStore.getState().putDetail(detail);
  return detail;
}

export function mergeCardRows(
  initial: readonly CardDto[],
  updates: Record<string, CardDto>,
  snapshot?: { seq: number; rowSeq: Record<string, number> },
) {
  const rows = new Map(initial.map((card) => [card.id, card]));
  for (const card of Object.values(updates)) {
    if (rows.has(card.id)) {
      if (rows.get(card.id)!.version <= card.version) rows.set(card.id, card);
    } else if (!snapshot || (snapshot.rowSeq[card.id] ?? 0) > snapshot.seq) {
      rows.set(card.id, card);
    }
  }
  return [...rows.values()].filter((card) => !card.archived);
}

const openCards = new Map<string, number>();
const sessionRefreshTimers = new Map<string, ReturnType<typeof setTimeout>>();

export function watchCard(id: string) {
  openCards.set(id, (openCards.get(id) ?? 0) + 1);
  return () => {
    const count = (openCards.get(id) ?? 1) - 1;
    if (count) openCards.set(id, count);
    else openCards.delete(id);
  };
}

export function updateCardSession(id: string, updates: Partial<import('../api/types').Session>) {
  if (updates.status === undefined && updates.lastActivity === undefined) return;
  useCardStore.setState(state => {
    let details = state.details;
    for (const [cardId, detail] of Object.entries(state.details)) {
      const update = (sessions: import('../api/types').Session[]) => sessions.map(session => session.agentSessionId === id
        ? { ...session, ...(updates.status === undefined ? {} : { status: updates.status }), ...(updates.lastActivity === undefined ? {} : { lastActivity: updates.lastActivity }) } : session);
      if (![...detail.sessions, ...(detail.descendantSessions ?? [])].some(session => session.agentSessionId === id)) continue;
      if (details === state.details) details = { ...details };
      details[cardId] = { ...detail, sessions: update(detail.sessions), descendantSessions: update(detail.descendantSessions ?? []) };
    }
    return details === state.details ? state : { details };
  });
}

export function refreshCardForNewSession(api: Parameters<typeof refreshCard>[0], session: import('../api/types').Session) {
  if (!session.callerSessionId) return;
  for (const [id, detail] of Object.entries(useCardStore.getState().details)) {
    const sessions = [...detail.sessions, ...(detail.descendantSessions ?? [])];
    if (!openCards.has(id) || sessionRefreshTimers.has(id) || !sessions.some(row => row.agentSessionId === session.callerSessionId)
      || sessions.some(row => row.agentSessionId === session.agentSessionId)) continue;
    sessionRefreshTimers.set(id, setTimeout(() => {
      sessionRefreshTimers.delete(id);
      if (openCards.has(id)) void refreshCard(api, id).catch(error => console.warn('[cards] card refresh failed', error));
    }, 100));
  }
}
