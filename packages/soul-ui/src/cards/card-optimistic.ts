import { generateKeyBetween } from "@soulstream/fractional-position";

import { EntityLaneScheduler, OptimisticReconcileEngine } from "../shared/optimistic";
import { CardApiError } from "./card-api";
import { sortCardsInStatus } from "./card-order";
import type { CardCheckItem, CardQuestion, CardRow } from "./card-types";

export type CardPatch = (card: CardRow) => CardRow;

export interface CardWrite {
  cardId: string;
  idempotencyKey: string;
  patch?: CardPatch;
  sendExpectedVersion?: boolean;
  retry?: boolean;
  send(expectedVersion: number | undefined): Promise<CardRow | undefined>;
}

export function createCardWrites(publish: (cardId: string, card: CardRow) => void) {
  const engine = new OptimisticReconcileEngine<CardRow>({ mergeSameVersion: (_existing, incoming) => incoming });
  const errors = new Map<string, unknown>();
  const waiting = new Map<string, { resolve(): void; reject(error: unknown): void }>();
  let silent = false;
  const quietly = (apply: () => void) => {
    silent = true;
    try { apply(); } finally { silent = false; }
  };
  const scheduler = new EntityLaneScheduler<CardRow>({
    engine,
    transport: async mutation => {
      const write = mutation.payload as CardWrite;
      try {
        const saved = await write.send(mutation.sentExpectedVersion);
        const confirmed = engine.getConfirmed(write.cardId)!;
        const entity = saved ? { ...confirmed, ...saved } : write.patch?.(confirmed) ?? confirmed;
        return { kind: "success", receipt: { entity } };
      } catch (error) {
        errors.set(mutation.clientMutationId, error);
        return { kind: failureKind(error, write.retry) };
      }
    },
  });
  engine.subscribe(cardIds => {
    if (!silent) for (const cardId of cardIds) {
      const card = engine.getEffective(cardId);
      if (card) publish(cardId, card);
    }
    for (const [mutationId, waiter] of waiting) {
      const pending = engine.findPending(mutationId);
      if (pending && pending.status !== "failed") continue;
      waiting.delete(mutationId);
      if (!pending) { waiter.resolve(); continue; }
      engine.dismissFailed(mutationId);
      waiter.reject(errors.get(mutationId));
      errors.delete(mutationId);
    }
  });
  const hasPending = (cardId: string) => engine.getPending().some(mutation => mutation.entityId === cardId);

  return {
    confirmed: (cardId: string) => hasPending(cardId) ? engine.getConfirmed(cardId) : undefined,
    project(card: CardRow): CardRow {
      if (!hasPending(card.id)) return card;
      quietly(() => engine.applyConfirmed(card.id, card));
      return engine.getEffective(card.id) ?? card;
    },
    run(base: CardRow, write: CardWrite): Promise<void> {
      if (!hasPending(write.cardId)) quietly(() => engine.hydrateConfirmed([{ id: write.cardId, entity: base }]));
      const clientMutationId = crypto.randomUUID();
      return new Promise((resolve, reject) => {
        waiting.set(clientMutationId, { resolve, reject });
        engine.enqueue({
          clientMutationId,
          idempotencyKey: write.idempotencyKey,
          entityType: "card",
          entityId: write.cardId,
          opKind: "card",
          payload: write,
          sendExpectedVersion: write.sendExpectedVersion,
          applyOptimistic: card => card && write.patch ? write.patch(card) : card,
        });
      });
    },
    dispose: () => scheduler.dispose(),
  };
}

function failureKind(error: unknown, retry: boolean | undefined) {
  if (error instanceof CardApiError) return error.status === 409 ? "conflict" as const : "permanent" as const;
  return retry === false ? "permanent" as const : "transient" as const;
}

const PATCHABLE = ["title", "brief", "color", "snoozedUntil", "archived"] as const;

export function statusPatch(status: CardRow["status"]): CardPatch {
  const statusChangedAt = new Date().toISOString();
  return card => card.status === status ? card : { ...card, status, statusChangedAt };
}

export function cardPatch(cardId: string, suffix: string, body: Record<string, unknown>, cards: readonly CardRow[]): CardPatch | undefined {
  if (suffix === "/status") return statusPatch(body.status as CardRow["status"]);
  if (suffix === "/move") return card => ({ ...card, folderId: body.folderId as string });
  if (suffix === "/queue-position") {
    const queuePositionKey = queueKeyAfter(cards, cardId, (body.afterCardId ?? null) as string | null);
    return card => ({ ...card, queuePositionKey });
  }
  if (suffix !== "") return undefined;
  const fields = Object.fromEntries(PATCHABLE.filter(key => body[key] !== undefined).map(key => [key, body[key]]));
  return card => ({ ...card, ...fields });
}

function queueKeyAfter(cards: readonly CardRow[], movedId: string, afterId: string | null): string {
  const queue = sortCardsInStatus(cards.filter(card => card.status === "queued" && !card.archived && card.id !== movedId));
  const at = afterId === null ? -1 : queue.findIndex(card => card.id === afterId);
  const before = queue[at]?.queuePositionKey ?? null;
  const after = queue[at + 1]?.queuePositionKey ?? null;
  return before !== null && before === after ? before : generateKeyBetween(before, after);
}

const itemPatch = (itemId: number, change: (item: CardCheckItem) => CardCheckItem): CardPatch => card =>
  ({ ...card, items: card.items?.map(item => item.id === itemId ? change(item) : item) });

export function confirmItemPatch(itemId: number, confirmed: boolean): CardPatch {
  const at = new Date().toISOString();
  return itemPatch(itemId, item => confirmed
    ? { ...item, state: "done", confirmed: { at, rev: item.rev }, display: "confirmed" }
    : { ...item, state: "doing", confirmed: null, display: "changed" });
}

export function itemCommentPatch(itemId: number): CardPatch {
  return itemPatch(itemId, item => ({ ...item, state: "doing", confirmed: null, fixOpen: item.fixOpen + 1, display: "fix" }));
}

export function answeredQuestion(question: CardQuestion, body: Record<string, unknown>): CardQuestion {
  const option = typeof body.option === "string" ? body.option : null;
  return { ...question, answer: option ?? String(body.answer ?? ""), selectedOption: option, answeredAt: new Date().toISOString() };
}
