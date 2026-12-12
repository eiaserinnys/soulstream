import { describe, expect, it, vi } from "vitest";

import {
  appliedExecutionRegistration,
  codexDefaultAgent,
  codexRunnerRegistration,
  completedNextTurnTask,
  deferred,
  makeAttachedRunnerExecutor,
  makeRecoveryScanSubject,
} from "../helpers/claude_runner_test_helpers.js";

/**
 * 카드 #1266 U6 결함 1. 종료가 기록된 등록의 러너에서 뒤이은 턴이 막 시작됐다. 러너는 붙었고
 * 실행 슬롯(executionPromise)은 잡혔지만, 중앙이 새 실행 등록을 받기 전이라 러너에는 붙은
 * 명령이 아직 없고 task는 앞 턴의 종료 기록을 그대로 들고 있다(2026-11-13 운영 관찰: 스캔이
 * 이 실행을 끝까지 기다려 195~998초 걸렸다). 스캔은 그 턴을 기다리지 않고, 그 러너를 은퇴시켜
 * 죽이지도 않으며, 옛 등록의 정리는 그 턴이 끝난 뒤의 스캔이 한다.
 */

const NOW_MS = Date.parse("2026-11-13T00:00:30.000Z");
const REGISTRATION_ID = "registration-a";
const SCAN_BUDGET_MS = 1_000;
const agent = codexDefaultAgent();

function setup() {
  // 새 실행 등록을 중앙이 받기 전에 멈춰 세운다. 이 구간이 사건의 상태다.
  const registrationGate = deferred();
  const registrationRequested = deferred();
  const turnGate = deferred();
  const attached = makeAttachedRunnerExecutor({
    executeFrames: async function* () { await turnGate.promise; },
    recordExecutionRegistration: async () => {
      registrationRequested.resolve();
      await registrationGate.promise;
      return appliedExecutionRegistration(REGISTRATION_ID, "execute-next");
    },
    spawnRefusal: "a fresh runner must not be spawned; the attached runner is reused",
  });
  const retireTerminalRegistration = vi.fn(
    async (beforeRegistrationRetired?: () => Promise<void>) => {
      await beforeRegistrationRetired?.();
    },
  );
  Object.assign(attached.dispatcher, {
    isClosed: vi.fn(() => false),
    hasActiveExecution: vi.fn(() => false),
    activeExecutionCommandId: vi.fn(() => undefined),
    dispatcherId: vi.fn(() => "dispatcher-a"),
    retireTerminalRegistration,
  });
  const dispatcher = attached.dispatcher as typeof attached.dispatcher & {
    activeExecutionCommandId(): string | undefined;
  };

  // 앞 턴이 종료됐고 그 종료가 기록됐다. 러너는 그 등록으로 붙어 있다.
  const task = completedNextTurnTask({
    terminationReason: "completed_ok",
    terminationEventRecorded: true,
    terminalEventId: 10,
    runner: attached.runner,
    // 앞 턴이 보유한 러너를 뒤이은 턴이 그대로 이어 쓴다.
    runnerRetainedForDetachedWork: true,
  });
  const scanning = makeRecoveryScanSubject({
    task,
    // 앞 턴의 종료 명령이 기록된 등록이다.
    registrations: [codexRunnerRegistration({
      sessionId: task.agentSessionId,
      agent,
      registeredAt: "2026-11-13T00:00:00.000Z",
      executionCommandId: "execute-old",
      executionState: "completed",
      progressedAt: "2026-11-13T00:00:25.000Z",
    })],
    nowMs: NOW_MS,
  });

  return {
    executor: attached.executor, runner: attached.runner, dispatcher, task,
    coordinator: scanning.coordinator, terminate: scanning.terminate,
    spawnerRetire: scanning.retireTerminalRegistration, retireTerminalRegistration,
    registrationAsked: registrationRequested.promise,
    openRegistration: () => registrationGate.resolve(),
    releaseTurn: () => turnGate.resolve(),
  };
}

async function scanWithin(
  subject: ReturnType<typeof setup>,
  budgetMs: number,
): Promise<"scanned" | "blocked"> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      subject.coordinator.scanOnce().then(() => "scanned" as const),
      new Promise<"blocked">((resolve) => {
        timer = setTimeout(() => resolve("blocked"), budgetMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

describe("card #1266 U6 scan and a successor turn on a recorded-terminal registration", () => {
  it("returns without waiting for the successor turn and leaves its runner alive", async () => {
    const subject = setup();
    const execution = subject.executor.startNewExecution(subject.task, agent);
    await subject.registrationAsked;
    // 러너는 붙었고 실행 슬롯은 잡혔지만 붙은 명령은 아직 없다.
    expect(subject.task.runner).toBe(subject.runner);
    expect(subject.task.executionPromise).toBeDefined();
    expect(subject.dispatcher.activeExecutionCommandId()).toBeUndefined();

    expect(await scanWithin(subject, SCAN_BUDGET_MS)).toBe("scanned");

    expect(subject.retireTerminalRegistration).not.toHaveBeenCalled();
    expect(subject.terminate).not.toHaveBeenCalled();
    expect(subject.dispatcher.detachHost).not.toHaveBeenCalled();
    expect(subject.dispatcher.close).not.toHaveBeenCalled();
    expect(subject.task.runner).toBe(subject.runner);

    // 정리: 중앙이 등록을 받고 턴이 끝난다.
    subject.openRegistration();
    subject.releaseTurn();
    await execution;
    await subject.task.executionPromise;
  });

  it("retires the old registration on a scan after the successor turn ended", async () => {
    const subject = setup();
    const execution = subject.executor.startNewExecution(subject.task, agent);
    await subject.registrationAsked;
    expect(await scanWithin(subject, SCAN_BUDGET_MS)).toBe("scanned");
    expect(subject.retireTerminalRegistration).not.toHaveBeenCalled();

    subject.openRegistration();
    subject.releaseTurn();
    await execution;
    await subject.task.executionPromise;
    // 뒤이은 턴이 끝나 종료가 기록됐다.
    subject.task.status = "completed";
    subject.task.terminationReason = "completed_ok";
    subject.task.terminationEventRecorded = true;
    subject.task.terminalEventId = 21;

    expect(await scanWithin(subject, SCAN_BUDGET_MS)).toBe("scanned");
    await subject.coordinator.waitForSettled();

    // 러너는 턴과 함께 떼어졌으므로 옛 등록은 등록 정리 길(spawner)로 한 번 은퇴한다.
    expect(subject.spawnerRetire).toHaveBeenCalledOnce();
    expect(subject.retireTerminalRegistration).not.toHaveBeenCalled();
  });

  it("defers a held execution whose registration carries another command number", async () => {
    const subject = setup();
    subject.task.executionPromise = new Promise<void>(() => {});
    subject.task.executionRegistration = {
      registrationId: REGISTRATION_ID,
      executionCommandId: "execute-next",
    };

    expect(await scanWithin(subject, SCAN_BUDGET_MS)).toBe("scanned");

    expect(subject.retireTerminalRegistration).not.toHaveBeenCalled();
    expect(subject.dispatcher.detachHost).not.toHaveBeenCalled();
    expect(subject.task.runner).toBe(subject.runner);
  });

  it("still waits to settle the terminal command's own held execution", async () => {
    const subject = setup();
    let settle!: () => void;
    subject.task.executionPromise = new Promise<void>((resolve) => { settle = resolve; })
      .finally(() => { subject.task.executionPromise = undefined; });
    // 종료가 적용될 때 중앙이 등록을 비웠으므로 실행 등록도 시동 장벽도 없다.
    expect(subject.task.executionRegistration).toBeUndefined();
    expect(subject.task.executionActivation).toBeUndefined();

    const scan = subject.coordinator.scanOnce();
    await vi.waitFor(() => expect(subject.retireTerminalRegistration).toHaveBeenCalledOnce());
    settle();
    await scan;
  });
});
