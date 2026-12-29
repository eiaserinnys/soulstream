import type { ApiRequestContext } from './clientCore';
import type { CompletedCardParams } from '../../../packages/soul-ui/src/cards/completed-cards';
import type { CardAttachment } from '../../../packages/wire-schema/src/card_attachments';
import type { CardStatus } from '../../../packages/wire-schema/generated/typescript/index';
import type { CardDetail, CardDetailWire, CardMutationResult, CardDto, CardPatch, CardComment, CardAssignment, CardExecutionResult } from './cardTypes';
import { completeCardSummary } from '../lib/optimistic/card-summary';

export type CardQuestionAnswerInput =
  | { mode: 'choice'; option: string; idempotencyKey: string }
  | { mode: 'text'; answer: string; idempotencyKey: string };

export type CardCommentInput = { body: string; itemId?: number; questionId?: string; idempotencyKey: string };

export const mapCardSession = (session: CardDetailWire['sessions'][number]) => ({
  ...session, agentSessionId: session.sessionId, nodeId: session.nodeId ?? undefined,
  updatedAt: session.updatedAt ?? session.createdAt,
});

const completeCards = <T extends { cards: CardDto[] }>(result: T): T => ({
  ...result, cards: result.cards.map(card => completeCardSummary(card)),
});

export function createCardEndpoints({ base, authFetch, readJson }: ApiRequestContext) {
  const path = (id: string) => `${base}/api/cards/${encodeURIComponent(id)}`;
  const write = (url: string, body: unknown, method = 'POST') => authFetch(url, {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }).then((response) => readJson<CardMutationResult>(response, 'cardMutation'));
  return {
    listCards: (folderId?: string, options?:{includeCompleted?:boolean;status?:string;limit?:number;view?:'summary'}) => authFetch(`${base}/api/cards?${new URLSearchParams({...folderId?{folderId}:{},...options?.includeCompleted!==undefined?{includeCompleted:String(options.includeCompleted)}:{},...options?.status?{status:options.status}:{},...options?.limit!==undefined?{limit:String(options.limit)}:{},...options?.view?{view:options.view}:{}})}`.replace(/\?$/,''))
      .then((response) => readJson<{ cards: CardDto[] }>(response, 'listCards')).then(completeCards),
    listCompletedCards: (params:CompletedCardParams & {view?:'summary'}) => authFetch(`${base}/api/cards?${new URLSearchParams({status:'done',...Object.fromEntries(Object.entries(params).filter(([,value])=>value!==undefined).map(([key,value])=>[key,String(value)]))})}`)
      .then(response=>readJson<{cards:CardDto[];nextCursor:string|null}>(response,'listCompletedCards')).then(completeCards),
    getCard: (id: string) => authFetch(path(id)).then((response) => readJson<CardDetailWire>(response, 'getCard'))
      .then((raw): CardDetail => ({ ...raw, card: { ...raw.card, attachments: raw.card.attachments ?? [], items: raw.card.items ?? [], now: raw.card.now ?? null },
        notes: raw.notes ?? [], nowHistory: raw.nowHistory ?? [], sessions: raw.sessions.map(mapCardSession),
        detachAgents: raw.detachAgents ?? null, detachedSessions: (raw.detachedSessions ?? []).map(mapCardSession),
        descendantSessions: (raw.descendantSessions ?? []).map(mapCardSession) })),
    detachCardAgents: (id: string) => authFetch(`${path(id)}/detach-agents`, { method: "POST" })
      .then(response => readJson<{card: CardDto; detached: string[]; stopUnconfirmed: string[]}>(response, "detachCardAgents")),
    getCardProgress: (id: string) => authFetch(`${path(id)}/progress`)
      .then(response => readJson<import('../../../packages/soul-ui/src/lib/pas-report-thread-core').CardProgress>(response, 'getCardProgress')),
    confirmCardItem: (id: string, itemId: number, confirmed: boolean) =>
      write(`${path(id)}/items/${itemId}/confirm`, { confirmed }),
    addCardComment: (id: string, body: CardCommentInput) =>
      authFetch(`${path(id)}/comments`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
        .then((response) => readJson<CardComment>(response, 'addCardComment')),
    createCard: (body: { folderId: string; title: string; request: string; queue?: boolean;
      assignee?: CardPatch['assignee']; nodeId?: string | null; modelPreset?: string | null; attachments?: CardAttachment[]; closeWhen?: 'machine'; idempotencyKey: string }) => write(`${base}/api/cards`, { ...body, attachments: body.attachments ?? [] }),
    executeCard: (id:string,expectedVersion:number,idempotencyKey:string)=>authFetch(path(id)+'/execute',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({expectedVersion,idempotencyKey})})
      .then(response=>readJson<CardExecutionResult>(response,'executeCard')).then(result=>({...result,folderId:result.card.folderId})),
    getCardExecution: (id:string,requestId:string)=>authFetch(path(id)+'/execution?requestId='+encodeURIComponent(requestId))
      .then(response=>readJson<CardExecutionResult>(response,'getCardExecution')).then(result=>({...result,folderId:result.card.folderId})),
    saveCardExecutionSettings:(id:string,value:CardAssignment,expectedVersion:number,idempotencyKey:string)=>write(path(id)+'/execution-settings',{...value,expectedVersion,idempotencyKey}),
    setCardStatus: (id: string, status: CardStatus, expectedVersion: number, idempotencyKey: string, reason?: string) =>
      write(`${path(id)}/status`, { status, expectedVersion, idempotencyKey, ...(reason ? { reason } : {}) }),
    updateCard: (id: string, patch: CardPatch, expectedVersion: number, idempotencyKey: string) =>
      write(path(id), { ...patch, expectedVersion, idempotencyKey }, 'PATCH'),
    moveCard: (id: string, folderId: string, expectedVersion: number, idempotencyKey: string) =>
      write(`${path(id)}/move`, { folderId, expectedVersion, idempotencyKey }),
    reorderCardQueue: (id: string, afterCardId: string | null, expectedVersion: number, idempotencyKey: string) =>
      write(`${path(id)}/queue-position`, { afterCardId, expectedVersion, idempotencyKey }),
    answerCardQuestion: (id: string, questionId: string, input: CardQuestionAnswerInput) =>
      write(`${path(id)}/questions/${encodeURIComponent(questionId)}/answer`, input),
  };
}
