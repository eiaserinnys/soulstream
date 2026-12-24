import { expect, it, vi } from "vitest";
import { createExecutionActivation } from "../../src/task/task_models.js";
import { cellAgent, deferred, fakeRunner, flush, hydrate, makeWorld, sessionRow, track } from "./card1266_request_cells_harness.js";
import { stopTask } from "./card1266_request_cells_steps.js";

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
