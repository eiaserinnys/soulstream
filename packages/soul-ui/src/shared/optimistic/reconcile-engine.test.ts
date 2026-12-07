import { describe, expect, it, vi } from "vitest";
import { OptimisticReconcileEngine, type MutationInput } from "./index";

interface Card {
  version: number;
  title: string;
  status: string;
}

const card = (version: number, patch: Partial<Card> = {}): Card => ({
  version,
  title: "title",
  status: "todo",
  ...patch,
});

const setStatus = (
  entityId: string,
  status: string,
  apply = (base: Card | undefined) => base && { ...base, status },
): MutationInput<Card> => ({
  clientMutationId: `mutation-${entityId}-${status}`,
  idempotencyKey: `key-${entityId}-${status}`,
  entityType: "card",
  entityId,
  opKind: "set_status",
  payload: { status },
  applyOptimistic: apply,
});

describe("OptimisticReconcileEngine", () => {
  it("rebases one entity out of 1,000 without touching the other references", () => {
    const engine = new OptimisticReconcileEngine<Card>();
    engine.hydrateConfirmed(
      Array.from({ length: 1000 }, (_, index) => ({ id: `card-${index}`, entity: card(1) })),
    );
    const before = Array.from({ length: 1000 }, (_, index) => engine.getEffective(`card-${index}`));
    const apply = vi.fn((base: Card | undefined) => base && { ...base, status: "done" });

    const startedAt = performance.now();
    engine.enqueue(setStatus("card-500", "done", apply));
    engine.applyConfirmed("card-500", card(2, { status: "done" }), "mutation-card-500-done");
    const elapsedMs = performance.now() - startedAt;

    expect(engine.getEffective("card-500")).toEqual(card(2, { status: "done" }));
    expect(apply).toHaveBeenCalledTimes(1);
    const untouched = before.filter(
      (value, index) => index !== 500 && Object.is(value, engine.getEffective(`card-${index}`)),
    );
    expect(untouched).toHaveLength(999);
    expect(elapsedMs).toBeLessThan(50);
  });
});
