import { describe, expect, it } from "vitest";

import {
  appliedExecutionRegistration,
  codexDefaultAgent,
  codexRunnerRegistration,
  completedNextTurnTask,
  deferred,
  makeAttachedRunnerExecutor,
  makeRecoveryScanSubject,
  scanAndSettle,
} from "../helpers/claude_runner_test_helpers.js";

/**
 * 카드 #1266 U2a 고침 A. 종료가 거절되어 거절 표시가 남은 뒤, 백그라운드 작업으로 보유한
 * 러너가 같은 등록으로 다음 턴을 돌린다. 실제 TaskExecutor가 보유 러너를 다시 쓰고, 그 턴이
 * 도는 동안 실제 RunnerRecoveryCoordinator.scanOnce를 여러 번 돌려도 새 턴의 러너가
 * 은퇴되거나 떼어지지 않아야 한다.
 */

const NOW_MS = Date.parse("2026-11-13T00:00:30.000Z");
const REGISTRATION_ID = "registration-a";
const agent = codexDefaultAgent();

function setup(registrationOwner = REGISTRATION_ID) {
  const turnGate = deferred();
  const turnStarted = deferred();
  const attached = makeAttachedRunnerExecutor({
    executeFrames: async function* () {
      turnStarted.resolve();
      await turnGate.promise;
    },
    recordExecutionRegistration: async () => appliedExecutionRegistration(
      registrationOwner,
      registrationOwner === REGISTRATION_ID ? "execute-next" : "execute-other",
    ),
    spawnRefusal: "a fresh runner must not be spawned; the retained runner is reused",
  });

  // 앞 턴의 종료가 다시 될 까닭 없이 거절됐다. 러너는 백그라운드 작업으로 보유 중이라
  // 은퇴를 미루고 표시만 남았다(task_lifecycle_transition.settleRejection).
  const task = completedNextTurnTask({
    runner: attached.runner,
    runnerRetainedForDetachedWork: true,
    rejectedTerminationRegistrationId: REGISTRATION_ID,
  });
  const scanning = makeRecoveryScanSubject({
    task,
    registrations: [codexRunnerRegistration({
      sessionId: task.agentSessionId,
      agent,
      registeredAt: "2026-11-13T00:00:00.000Z",
      executionCommandId: "execute-next",
      executionState: "running",
      progressedAt: "2026-11-13T00:00:25.000Z",
    })],
    nowMs: NOW_MS,
  });

  return {
    ...attached, ...scanning, task,
    turnRunning: turnStarted.promise, releaseTurn: () => turnGate.resolve(),
  };
}

describe("card #1266 U2a rejected-terminal mark and a new turn on the retained runner", () => {
  it("does not retire or detach the retained runner that runs the next turn across many scans", async () => {
    const subject = setup();
    const execution = subject.executor.startNewExecution(subject.task, agent);
    await subject.turnRunning;

    expect(subject.factory).not.toHaveBeenCalled();
    expect(subject.task.runner).toBe(subject.runner);

    await scanAndSettle(subject.coordinator, 4);

    expect(subject.retireTerminalRegistration).not.toHaveBeenCalled();
    expect(subject.terminate).not.toHaveBeenCalled();
    expect(subject.dispatcher.detachHost).not.toHaveBeenCalled();
    expect(subject.task.runner).toBe(subject.runner);
    expect(subject.task.rejectedTerminationRegistrationId).toBeUndefined();

    subject.releaseTurn();
    await execution;
    await subject.task.executionPromise;
  });

  it("keeps the mark when the reused runner's new registration is rejected, so the old terminal still retires", async () => {
    const subject = setup("registration-other");
    await subject.executor.startNewExecution(subject.task, agent);
    await subject.task.executionPromise;

    // 새 등록이 서지 않았다. 표시는 앞 턴의 거절된 종료를 위해 남는다.
    expect(subject.task.rejectedTerminationRegistrationId).toBe(REGISTRATION_ID);
    expect(subject.dispatcher.executeFrames).not.toHaveBeenCalled();

    await scanAndSettle(subject.coordinator, 3);
    expect(subject.retireTerminalRegistration).toHaveBeenCalledOnce();
  });
});
