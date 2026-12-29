import { createI18n, resolveLanguage, type Translate } from "@soulstream/i18n";
import { getI18n } from "react-i18next";
import { readServerError, ServerHttpError } from "../lib/server-http-error";
import {orchestratorFetch} from "../lib/orchestrator-connection";
import type { CardAssignment, CardRow } from "./card-types";
import { sortByStatusChange, sortCardsInStatus } from "./card-order";
export type CardTranslate = Translate;

export class CardApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?:string, readonly serverDetail?:string, readonly hasServerMessage = true, readonly issues?: unknown[],
    readonly reason?: string, readonly params?: Record<string, unknown>) {
    super(message);
  }
}

export function cardErrorTranslationKey(code: string | undefined, reason?: string): string | undefined {
  switch (code) {
    case "CARD_QUESTION_OPTION_INVALID": return "cards.requestReason.questionOption";
    case "CARD_QUESTION_CLOSED": return "cards.requestReason.questionClosed";
    case "CARD_QUESTION_REPLY_FAILED": return "cards.requestReason.questionReplyFailed";
    case "INVALID_CARD_REQUEST":
      switch (reason) {
        case "comment_empty": return "cards.requestReason.commentEmpty";
        case "comment_upload_unavailable": return "cards.requestReason.commentUploadUnavailable";
        case "message_empty": return "cards.requestReason.messageEmpty";
        case "message_session_missing": return "cards.requestReason.messageSessionMissing";
        case "message_delivery_unavailable": return "cards.requestReason.messageDeliveryUnavailable";
      }
  }
  return undefined;
}
async function sendCardRequest<T>(path: string, method: string, body?: object, signal?: AbortSignal): Promise<T> {
  const response = await orchestratorFetch(fetch,path, { method, credentials: "same-origin", headers: { Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), ...(signal ? { signal } : {}) });
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw new ServerHttpError(response.status, readServerError(payload));
  }
  return response.json() as Promise<T>;
}

type ListWaiter = { resolve(value: unknown): void; reject(reason: unknown): void };
type ListLane = { running: boolean; scheduled: boolean; waiters: Set<ListWaiter> };
const listLanes = new Map<string, ListLane>();
const isCardListRead = (path: string, method: string, body?: object) =>
  method === "GET" && !body && (path === "/api/cards" || path.startsWith("/api/cards?"));

/** 목록 요청은 URL마다 한 줄로 세운다. 진행 중 요청이 있으면 그것이 끝난 뒤 시작할 다음 요청 하나를 그동안 들어온 호출이 함께 기다리므로, 모든 호출은 자기 호출 뒤에 시작한 요청의 응답을 받는다. */
function runListLane(path: string, lane: ListLane) {
  lane.scheduled = false;
  if (lane.waiters.size === 0) { listLanes.delete(path); return; }
  lane.running = true;
  const batch = [...lane.waiters];
  lane.waiters.clear();
  sendCardRequest<unknown>(path, "GET").then(
    value => batch.forEach(waiter => waiter.resolve(structuredClone(value))),
    failure => batch.forEach(waiter => waiter.reject(failure)),
  ).finally(() => { lane.running = false; runListLane(path, lane); });
}

/** abort는 그 호출의 기다림만 끊는다. 합쳐진 요청 자체는 다른 호출이 기다리므로 끊지 않는다. */
function coalescedListRead<T>(path: string, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) return Promise.reject(signal.reason);
  let lane = listLanes.get(path);
  if (!lane) { lane = { running: false, scheduled: false, waiters: new Set() }; listLanes.set(path, lane); }
  const joined = lane;
  return new Promise<T>((resolve, reject) => {
    const waiter: ListWaiter = {
      resolve: value => { signal?.removeEventListener("abort", onAbort); resolve(value as T); },
      reject: reason => { signal?.removeEventListener("abort", onAbort); reject(reason); },
    };
    const onAbort = () => { joined.waiters.delete(waiter); waiter.reject(signal!.reason); };
    signal?.addEventListener("abort", onAbort, { once: true });
    joined.waiters.add(waiter);
    if (!joined.running && !joined.scheduled) { joined.scheduled = true; queueMicrotask(() => runListLane(path, joined)); }
  });
}

export function cardRequest<T>(path: string, method = "GET", body?: object, signal?: AbortSignal, t?: CardTranslate): Promise<T> {
  const request = isCardListRead(path, method, body) ? coalescedListRead<T>(path, signal) : sendCardRequest<T>(path, method, body, signal);
  return request.catch(error => {
    if (!(error instanceof ServerHttpError)) throw error;
    const documentLanguage = typeof document === "undefined" ? "" : document.documentElement.lang;
    const translate = t ?? (documentLanguage
      ? createI18n(resolveLanguage(documentLanguage, [documentLanguage])).t
      : getI18n()?.t ?? createI18n("en").t);
    const { status, failure: body } = error;
    const key = cardErrorTranslationKey(body.code, body.reason);
    const message = key ? translate(key) : body.message ?? translate("cards.requestError", { status });
    throw new CardApiError(message, status, body.code, body.nestedMessage, body.message !== undefined, body.issues, body.reason, body.params);
  });
}
export function createCardInput(request: string, selection: CardAssignment, idempotencyKey: string) {
  return { folderId: selection.folderId, title: request.trim().split(/\r?\n/)[0].slice(0, 60), request,
    assignee: { kind: "agent" as const, agentId: selection.agentId }, nodeId: selection.nodeId,
    modelPreset: selection.modelPreset || null, queue: true, idempotencyKey };
}
export function groupCards<T extends { id: string; status: string; updatedAt: string; statusChangedAt?: string | null; archived?: boolean; queuePositionKey?: string | null }>(cards: readonly T[]) {
  const visible = cards.filter(c => !c.archived);
  return { attention: sortByStatusChange(visible.filter(c => c.status === "review" || c.status === "blocked")),
    running: sortByStatusChange(visible.filter(c => c.status === "running")),
    queued: sortCardsInStatus(visible.filter(c => c.status === "queued")) };
}
export function queueAfterId(ids: readonly string[], movedId: string) { return ids[ids.indexOf(movedId) - 1] ?? null; }
export const cardPath = (id: string) => `/api/cards/${encodeURIComponent(id)}`;
export const cardMutationKey = () => `card-web:${crypto.randomUUID()}`;
/** 카드 #1197 화면 계약 2절: 질문 답은 선택과 글 두 꼴이고 idempotencyKey는 보내는 쪽이 더한다. */
export type CardQuestionAnswerRequest = { mode: "choice"; option: string } | { mode: "text"; answer: string };
export const cardQuestionChoiceAnswer = (option: string): CardQuestionAnswerRequest => ({ mode: "choice", option });
export const cardQuestionTextAnswer = (answer: string): CardQuestionAnswerRequest => ({ mode: "text", answer });
export function confirmCardItem(cardId: string, itemId: number, confirmed: boolean, t?:CardTranslate, idempotencyKey?: string): Promise<{card:CardRow}> {
  return cardRequest<{card:CardRow}>(`${cardPath(cardId)}/items/${encodeURIComponent(String(itemId))}/confirm`, "POST", {confirmed, ...(idempotencyKey === undefined ? {} : {idempotencyKey})}, undefined, t);
}
export async function fetchCards(folderId: string, t?:CardTranslate): Promise<CardRow[]> {
  return (await cardRequest<{cards: CardRow[]}>(`/api/cards?${new URLSearchParams({folderId})}`, "GET", undefined, undefined, t)).cards;
}

export function detachCardAgents(id: string) {
  return cardRequest<{card: CardRow; detached: string[]; stopUnconfirmed: string[]}>(`${cardPath(id)}/detach-agents`, "POST");
}
