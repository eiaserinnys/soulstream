import {
  EntityLaneScheduler,
  OptimisticReconcileEngine,
  type MutationTransportResult,
} from '../../../../packages/soul-ui/src/shared/optimistic';
import type { CardDto, CardMutationResult } from '../../api/cardTypes';
import { ApiHttpError } from '../../api/clientCore';
import { subscribeAuthScope } from '../auth-scope';
import { completeCardSummary } from './card-summary';

export interface CardMutation<TResult extends CardMutationResult> {
  operationId: string;
  patch: Partial<CardDto>;
  send(expectedVersion: number): Promise<TResult>;
  conflictError(current: CardDto): Error | null;
}

type Transport = (expectedVersion: number) => Promise<MutationTransportResult<CardDto>>;

const listeners = new Set<(card: CardDto) => void>();
let lane = createLane();

function createLane() {
  const engine = new OptimisticReconcileEngine<CardDto>({ mergeSameVersion: (_existing, incoming) => incoming });
  engine.subscribe((ids) => {
    for (const id of ids) {
      const card = engine.getEffective(id);
      if (card) for (const listener of listeners) listener(card);
    }
  });
  const scheduler = new EntityLaneScheduler<CardDto>({
    engine,
    transport: (mutation) => (mutation.payload as Transport)(mutation.sentExpectedVersion!),
  });
  return { engine, scheduler };
}

export function subscribeCardOverlay(listener: (card: CardDto) => void): void {
  listeners.add(listener);
}

function isPending(cardId: string): boolean {
  return lane.engine.getPending().some((mutation) => mutation.entityId === cardId);
}

export function overlayPendingCard(card: CardDto): CardDto {
  if (!isPending(card.id)) return card;
  lane.engine.applyConfirmed(card.id, card);
  return lane.engine.getEffective(card.id) ?? card;
}

export function mutateCard<TResult extends CardMutationResult>(
  card: CardDto,
  mutation: CardMutation<TResult>,
): Promise<TResult> {
  const { engine } = lane;
  const { operationId, patch } = mutation;
  if (!isPending(card.id)) engine.applyConfirmedDelete(card.id);
  engine.hydrateConfirmed([{ id: card.id, entity: card }]);
  let result: TResult;
  let failure: unknown;
  const transport: Transport = async (expectedVersion) => {
    try {
      result = await mutation.send(expectedVersion);
      const saved = result.card ?? { ...card, ...patch };
      return { kind: 'success', receipt: { entity: completeCardSummary(saved, engine.getConfirmed(card.id)) } };
    } catch (error) {
      failure = error;
      const current = conflictCard(error);
      if (current) {
        const entity = completeCardSummary(current, engine.getConfirmed(card.id));
        const refusal = mutation.conflictError(entity);
        if (!refusal) return { kind: 'conflict', currentEntity: entity };
        failure = refusal;
        engine.applyConfirmed(card.id, entity);
      }
      return { kind: error instanceof TypeError ? 'transient' : 'permanent' };
    }
  };
  return new Promise((resolve, reject) => {
    const unsubscribe = engine.subscribe(() => {
      const pending = engine.findPending(operationId);
      if (pending && pending.status !== 'failed') return;
      unsubscribe();
      if (!pending) return resolve(result);
      engine.dismissFailed(operationId);
      reject(failure);
    });
    engine.enqueue({
      clientMutationId: operationId,
      idempotencyKey: operationId,
      entityType: 'card',
      entityId: card.id,
      opKind: 'status',
      sendExpectedVersion: true,
      autoRetryOnVersionConflict: true,
      payload: transport,
      applyOptimistic: (base) => base && { ...base, ...patch },
    });
  });
}

function conflictCard(error: unknown): CardDto | null {
  if (!(error instanceof ApiHttpError) || error.status !== 409) return null;
  try {
    return (JSON.parse(error.body) as { currentCard?: CardDto }).currentCard ?? null;
  } catch {
    return null;
  }
}

subscribeAuthScope(() => {
  lane.scheduler.dispose();
  lane = createLane();
});
