import { applyNodeBarrier } from "../../src/task/state/node_barrier_assignment.js";
import { createSessionCommandFamily } from "../../src/upstream/session_command_family.js";
import { expect, it, vi } from "vitest";
import { createExecutionActivation } from "../../src/task/task_models.js";
import { cellAgent, deferred, fakeRunner, flush, hydrate, makeWorld, sessionRow, track } from "./card1266_request_cells_harness.js";
import { intervene, stopTask } from "./card1266_request_cells_steps.js";

it("returns the message to the queue on Stop while a queued message's first turn is prepared", async () => {
  const held = deferred();
  const buildFollowupContext = vi.fn(async () => { await held.promise; return undefined; });
  const runner = fakeRunner();
  const world = makeWorld(sessionRow(), { runner, contextBuilder: {
    buildFollowupContext, build: vi.fn(async () => undefined), buildSystemPrompt: vi.fn(async () => undefined),
    buildAssignedCardContext: vi.fn(async () => ({ key: "assigned_cards", label: "cards", content: "none" })) } });
  const task = await hydrate(world);
  task.interventionQueue.push({ text: "QUEUED", user: "browser" });
  task.status = "initializing";
  void Promise.resolve(world.executor.startNewExecution(task, cellAgent, createExecutionActivation())).catch(() => undefined);
  await flush();
  expect(buildFollowupContext).toHaveBeenCalledOnce();
  expect(task.status).toBe("running");
  const stopped = track(stopTask(world));
  await flush();
  held.resolve();
  await flush();
  expect(stopped.value).toBe(true);
  expect(task.status).toBe("interrupted");
  expect(task.interventionQueue.map(message => message.text)).toEqual(["QUEUED"]);
  expect(runner.dispatcher.executeFrames).not.toHaveBeenCalled();
});

it("discards between attempts before the next automatic resume", async () => {
  const world = makeWorld(sessionRow());
  const task = await hydrate(world);
  task.status = "error";
  task.interventionQueue.push({ text: "retry", user: "browser" });
  expect(await world.manager.cancelTask(task.agentSessionId, undefined, { discardQueued: true })).toBe(true);
  await world.manager.resumeQueuedAfterTerminal(task, world.onResume);
  await flush();
  expect(task.interventionQueue).toEqual([]);
  expect(world.resumes).toHaveLength(0);
});

async function discard(world: ReturnType<typeof makeWorld>, notifyCaller?: boolean) {
  const send = vi.fn(async (_ack: unknown) => {});
  const commands = createSessionCommandFamily({ send, taskManager: world.manager } as never);
  const cmd = { type: "interrupt_session", requestId: "stop", agentSessionId: "sess-cell",
    discardQueued: true, ...(notifyCaller === undefined ? {} : { notifyCaller }) };
  await commands.interrupt_session!(cmd);
  return send.mock.calls[0]![0];
}

it.each(["running", "error", "completed"] as const)("confirms discard while %s and on repeat", async status => {
  const world = makeWorld(sessionRow());
  const task = await hydrate(world);
  task.status = status;
  if (status === "running") task.runner = fakeRunner().runner;
  if (status !== "completed") task.interventionQueue.push({ text: "retry", user: "browser" });
  expect(await discard(world)).toMatchObject({ status: "ok", queueDiscarded: true });
  expect(await discard(world)).toMatchObject({ status: "ok", queueDiscarded: true });
  await flush();
  expect(task.interventionQueue).toEqual([]);
  expect(world.resumes).toHaveLength(0);
});

it.each([false, undefined])("applies notifyCaller %s only to the helper stop", async notify => {
  const world = makeWorld(sessionRow());
  const task = await hydrate(world);
  task.callerSessionId = "caller";
  task.runner = fakeRunner().runner;
  expect(await discard(world, notify)).toMatchObject({ queueDiscarded: true });
  expect(world.completionNotifier.notify).toHaveBeenCalledTimes(notify === false ? 0 : 1);
  expect(task.callerSessionId).toBe("caller");
});

it.each(["interrupt", "close", "ledger"])("does not confirm failed %s", async failure => {
  const world = makeWorld(sessionRow());
  const task = await hydrate(world);
  task.runner = fakeRunner({
    interrupt: async () => failure !== "interrupt",
    close: async () => { if (failure === "close") throw new Error("close failed"); },
  }).runner;
  if (failure === "ledger") task.interventionQueue.push({ text: "waiting", user: "browser", deliveryId: "delivery" });
  const ack = await discard(world);
  expect(ack).toMatchObject({ status: "error" });
  expect(ack).not.toMatchObject({ queueDiscarded: true });
});

it.each([false, true])("waits for queued preparation before confirming (prior stop: %s)", async priorStop => {
  const held = deferred();
  const runner = fakeRunner();
  const world = makeWorld(sessionRow(), { runner, contextBuilder: {
    buildFollowupContext: async () => { await held.promise; return undefined; },
    build: vi.fn(async () => undefined), buildSystemPrompt: vi.fn(async () => undefined),
    buildAssignedCardContext: vi.fn(async () => ({ key: "assigned_cards", label: "cards", content: "none" })) } });
  const task = await hydrate(world);
  task.interventionQueue.push({ text: "retry", user: "browser" });
  task.status = "initializing";
  void world.executor.startNewExecution(task, cellAgent, createExecutionActivation()).catch(() => undefined);
  await flush();
  if (priorStop) expect(await stopTask(world)).toBe(true);
  const stopped = track(discard(world));
  await flush();
  expect(stopped.settled).toBe(false);
  held.resolve();
  await flush();
  expect(stopped.value).toMatchObject({ queueDiscarded: true });
  expect(task.interventionQueue).toEqual([]);
  expect(world.resumes).toHaveLength(0);
  expect(runner.dispatcher.executeFrames).not.toHaveBeenCalled();
});

it.each(["activation", "handoff"])("waits for %s and allows a later person to resume", async phase => {
  const world = makeWorld(sessionRow());
  const task = await hydrate(world);
  const runner = fakeRunner();
  const held = deferred();
  const activation = createExecutionActivation();
  if (phase === "activation") {
    task.executionActivation = activation;
    task.status = "initializing";
  } else {
    task.runner = runner.runner;
    applyNodeBarrier(task, "HANDOFF_BEGUN", held.promise.then(() => true));
  }
  const stopped = track(discard(world));
  await flush();
  expect(stopped.settled).toBe(false);
  expect(runner.interrupt).not.toHaveBeenCalled();
  task.interventionQueue.push({ text: "waiting", user: "browser" });
  if (phase === "activation") {
    task.runner = runner.runner;
    task.status = "running";
    task.executionActivation = undefined;
    activation.resolve();
  } else {
    applyNodeBarrier(task, "HANDOFF_RELEASED");
    held.resolve();
  }
  await flush();
  expect(stopped.value).toMatchObject({ queueDiscarded: true });
  expect(runner.interrupt).toHaveBeenCalledOnce();
  expect(task.interventionQueue).toEqual([]);
  expect(world.resumes).toHaveLength(0);
  await intervene(world, "new message");
  expect(world.resumes).toHaveLength(1);
});

it("checks storage before confirming an absent session", async () => {
  const world = makeWorld(sessionRow());
  world.setCentralRow(null);
  expect(await discard(world)).toMatchObject({ status: "ok", queueDiscarded: true });
  expect(world.getSession).toHaveBeenCalled();
});

it("accepts a new intervention and stops its execution after runner close fails", async () => {
  const world = makeWorld(sessionRow());
  const task = await hydrate(world);
  task.runner = fakeRunner({
    close: async () => { throw new Error("close failed"); },
  }).runner;

  expect(await discard(world)).toMatchObject({ status: "error" });
  expect(task.interruptRequest).toBeUndefined();

  await intervene(world, "new message");
  expect(world.resumes).toHaveLength(1);
  const nextRunner = fakeRunner();
  task.runner = nextRunner.runner;
  expect(await stopTask(world)).toBe(true);
  expect(nextRunner.interrupt).toHaveBeenCalledOnce();
  expect(task.interruptRequest).toBeUndefined();
});

it("retries closing the retained runner after a failed discard", async () => {
  const world = makeWorld(sessionRow());
  const task = await hydrate(world);
  const close = vi.fn<() => Promise<void>>()
    .mockRejectedValueOnce(new Error("close failed"))
    .mockResolvedValueOnce(undefined);
  task.runner = fakeRunner({ close }).runner;

  expect(await discard(world)).toMatchObject({ status: "error" });
  expect(await discard(world)).toMatchObject({ queueDiscarded: true });
  expect(close).toHaveBeenCalledTimes(2);
  expect(task.runner).toBeUndefined();
});

it("preserves the runner and queue while detached work continues after completion", async () => {
  const world = makeWorld(sessionRow());
  const task = await hydrate(world);
  const close = vi.fn(async () => {});
  const { runner } = fakeRunner({ close });
  task.status = "completed";
  task.runner = runner;
  task.runnerRetainedForDetachedWork = true;
  task.interventionQueue.push({ text: "waiting", user: "browser" });

  expect(await discard(world)).toMatchObject({ status: "error" });
  expect(close).not.toHaveBeenCalled();
  expect(task.runner).toBe(runner);
  expect(task.interventionQueue.map(message => message.text)).toEqual(["waiting"]);
});
