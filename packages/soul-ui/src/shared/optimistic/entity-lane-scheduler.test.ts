import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EntityLaneScheduler,
  OptimisticReconcileEngine,
  type MutationInput,
  type MutationTransportResult,
  type PendingMutation,
} from "./index";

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

const mutation = (
  id: string,
  patch: Partial<Card>,
  extra: Partial<MutationInput<Card>> = {},
): MutationInput<Card> => ({
  clientMutationId: id,
  idempotencyKey: `key-${id}`,
  entityType: "card",
  entityId: "card-1",
  opKind: "patch",
  payload: patch,
  applyOptimistic: (base) => base && { ...base, ...patch },
  ...extra,
});

const success = (entity: Card): MutationTransportResult<Card> => ({
  kind: "success",
  receipt: { entity },
});

function setup() {
  const engine = new OptimisticReconcileEngine<Card>();
  engine.hydrateConfirmed([
    { id: "card-1", entity: card(10) },
    { id: "card-2", entity: card(1) },
  ]);
  const calls: Array<{
    mutation: PendingMutation<Card>;
    resolve: (result: MutationTransportResult<Card>) => void;
  }> = [];
  const scheduler = new EntityLaneScheduler<Card>({
    engine,
    transport: (sent) => new Promise((resolve) => calls.push({ mutation: sent, resolve })),
  });
  return { engine, scheduler, calls };
}

const flush = () => vi.advanceTimersByTimeAsync(0);

describe("EntityLaneScheduler", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(["sse-first", "http-first"] as const)(
    "reconciles exactly once with %s arrival and never flickers",
    async (order) => {
      const { engine, calls } = setup();
      const seen: Card[] = [];
      engine.subscribe(() => seen.push(engine.getEffective("card-1")!));
      engine.enqueue(mutation("m-1", { status: "done" }));
      await flush();

      const server = card(11, { status: "done" });
      const sse = () => engine.applyConfirmed("card-1", { ...server }, "m-1");
      const http = async () => {
        calls[0]!.resolve(success({ ...server }));
        await flush();
      };

      if (order === "sse-first") sse();
      else await http();
      const notificationsAfterFirst = seen.length;
      const effectiveAfterFirst = engine.getEffective("card-1");
      if (order === "sse-first") await http();
      else sse();

      expect(seen).toHaveLength(notificationsAfterFirst);
      expect(engine.getEffective("card-1")).toBe(effectiveAfterFirst);
      expect(engine.getConfirmed("card-1")).toEqual(server);
      expect(engine.getPending()).toEqual([]);
      expect(seen.every((value) => value.status === "done")).toBe(true);
      expect(seen.map((value) => value.version)).toEqual(
        seen.map((value) => value.version).sort((a, b) => a - b),
      );
      expect(calls).toHaveLength(1);
    },
  );

  it("keeps another client's SSE change when a mutation is rejected", async () => {
    const { engine, calls } = setup();
    engine.enqueue(mutation("m-1", { status: "done" }));
    await flush();

    engine.applyConfirmed("card-1", card(11, { title: "changed elsewhere" }));
    expect(engine.getEffective("card-1")).toEqual(
      card(11, { title: "changed elsewhere", status: "done" }),
    );

    calls[0]!.resolve({ kind: "permanent", status: 422, message: "rejected" });
    await flush();

    expect(engine.getEffective("card-1")).toEqual(card(11, { title: "changed elsewhere" }));
    expect(engine.getConfirmed("card-1")).toEqual(card(11, { title: "changed elsewhere" }));
    expect(engine.getPending().map((item) => item.status)).toEqual(["failed"]);
  });

  it("coalesces five rapid mutations with one key into a single request", async () => {
    const { engine, calls } = setup();
    for (let index = 1; index <= 5; index += 1) {
      engine.enqueue(mutation(`m-${index}`, { title: `title ${index}` }, { coalesceKey: "title" }));
    }
    expect(engine.getEffective("card-1")?.title).toBe("title 5");
    await flush();

    expect(calls).toHaveLength(1);
    expect(calls[0]!.mutation.clientMutationId).toBe("m-5");
  });

  it("serializes a lane, runs other lanes in parallel and sends expectedVersion only on request", async () => {
    const { engine, calls } = setup();
    engine.enqueue(mutation("transition", { status: "running" }));
    engine.enqueue(mutation("reorder-1", { title: "first" }, { sendExpectedVersion: true }));
    engine.enqueue(mutation("reorder-2", { title: "second" }, { sendExpectedVersion: true }));
    engine.enqueue(mutation("other", { status: "done" }, { entityId: "card-2" }));
    await flush();

    expect(calls.map((call) => call.mutation.clientMutationId)).toEqual(["transition", "other"]);
    expect(calls[0]!.mutation.sentExpectedVersion).toBeUndefined();

    calls[0]!.resolve(success(card(11, { status: "running" })));
    await flush();
    expect(calls[2]!.mutation.sentExpectedVersion).toBe(11);

    calls[2]!.resolve(success(card(12, { status: "running", title: "first" })));
    await flush();
    expect(calls[3]!.mutation.sentExpectedVersion).toBe(12);
  });

  it("retries a version conflict once on top of currentEntity", async () => {
    const { engine, calls } = setup();
    engine.enqueue(
      mutation("m-1", { status: "done" }, {
        sendExpectedVersion: true,
        autoRetryOnVersionConflict: true,
      }),
    );
    await flush();
    calls[0]!.resolve({ kind: "conflict", currentEntity: card(12, { title: "newer" }) });
    await flush();

    expect(calls).toHaveLength(2);
    expect(calls[1]!.mutation.sentExpectedVersion).toBe(12);
    expect(engine.getEffective("card-1")).toEqual(card(12, { title: "newer", status: "done" }));

    calls[1]!.resolve({ kind: "conflict", currentEntity: card(13, { title: "newest" }) });
    await flush();

    expect(calls).toHaveLength(2);
    expect(engine.getPending().map((item) => item.status)).toEqual(["failed"]);
    expect(engine.getEffective("card-1")).toEqual(card(13, { title: "newest" }));
  });

  it("fails a non-commutative mutation on the first version conflict", async () => {
    const { engine, calls } = setup();
    engine.enqueue(mutation("m-1", { status: "done" }, { sendExpectedVersion: true }));
    await flush();
    calls[0]!.resolve({ kind: "conflict", currentEntity: card(12) });
    await flush();

    expect(calls).toHaveLength(1);
    expect(engine.getPending().map((item) => item.status)).toEqual(["failed"]);
    expect(engine.getEffective("card-1")).toEqual(card(12));
  });

  it("resends a transient failure with the same idempotency key", async () => {
    const { engine, calls } = setup();
    engine.enqueue(mutation("m-1", { status: "done" }));
    await flush();
    calls[0]!.resolve({ kind: "transient", status: 503 });
    await flush();
    expect(engine.getPending().map((item) => item.status)).toEqual(["retrying"]);
    expect(engine.getEffective("card-1")?.status).toBe("done");

    await vi.advanceTimersByTimeAsync(499);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);

    expect(calls).toHaveLength(2);
    expect(calls[1]!.mutation.idempotencyKey).toBe(calls[0]!.mutation.idempotencyKey);
  });

  it("cancels the resend when SSE settles the mutation during backoff", async () => {
    const { engine, calls } = setup();
    engine.enqueue(mutation("m-1", { status: "done" }));
    engine.enqueue(mutation("m-2", { title: "next" }));
    await flush();
    calls[0]!.resolve({ kind: "transient", message: "network" });
    await flush();

    engine.applyConfirmed("card-1", card(11, { status: "done" }), "m-1");
    await vi.advanceTimersByTimeAsync(10_000);

    expect(calls.map((call) => call.mutation.clientMutationId)).toEqual(["m-1", "m-2"]);
  });
});
