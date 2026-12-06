import { describe, expect, it, vi } from "vitest";

import type { RunnerRecoveryCoordinator } from "../../src/runner/runner_recovery_coordinator.js";
import type { RunnerRegistration } from "../../src/runner/runner_process_registry.js";
import { TaskLifecycleTransition } from "../../src/task/task_lifecycle_transition.js";
import { TaskRunnerRecovery } from "../../src/task/task_runner_recovery.js";
import type { Task } from "../../src/task/task_models.js";
import {
  codexRunnerRegistration,
  createSilentLogger,
  makeRecoveryScanSubject,
  scanAndSettle,
} from "../helpers/claude_runner_test_helpers.js";

/**
 * 카드 #1266 U2a, 별건 7. 서버가 사유도 종료 사건 번호도 없이 거절하는 종료(서버가 스스로 닫은
 * 세션, 운영 첫 거절의 꼴)가 주기 훑기와 재시작에서 다시 올라가지 않는다. 시험 코드가
 * 표시 검사를 흉내 내지 않고 실제 RunnerRecoveryCoordinator.scanOnce를 돌린다.
 */

const NOW_MS = Date.parse("2026-08-11T00:00:30.000Z");

function closedRegistration(): RunnerRegistration {
  return codexRunnerRegistration({
    sessionId: "session-a",
    agent: { id: "agent-a", name: "Agent A", workspace_dir: "/workspace/a" },
    registeredAt: "2026-08-11T00:00:00.000Z",
    pidAlive: false,
    executionCommandId: "execute-a",
    executionState: "closed",
    progressedAt: "2026-08-11T00:00:20.000Z",
  });
}

/** 디스크에 남은 러너 등록 상태다. 재시작해도 이 객체는 그대로다. */
interface Disk {
  registrations: RunnerRegistration[];
}

function freshTask(): Task {
  return {
    agentSessionId: "session-a",
    prompt: "continue",
    status: "running",
    createdAt: new Date("2026-08-11T00:00:00.000Z"),
    lastEventId: 0,
    lastReadEventId: 0,
    interventionQueue: [],
  };
}

/** 노드 프로세스 하나다. 서버 쪽 세션은 이미 interrupted로 닫혀 있다. */
function boot(disk: Disk, enqueue: ReturnType<typeof vi.fn>, options: { failFirstRetire?: boolean } = {}) {
  const task = freshTask();
  let failRetire = options.failFirstRetire === true;
  const retireTerminalRegistration = vi.fn(async (_paths: unknown, registrationId: string | null) => {
    if (failRetire) {
      failRetire = false;
      throw new Error("retire failed once");
    }
    for (const entry of disk.registrations) {
      if (entry.registrationId === registrationId) entry.retiredAt = "2026-08-11T00:00:31.000Z";
    }
  });
  let coordinator!: RunnerRecoveryCoordinator;
  const lifecycle = new TaskLifecycleTransition({
    logger: createSilentLogger(),
    persistence: { enqueueTerminalTransitionAndWaitForApplication: enqueue } as never,
    retireRejectedRegistration: async (rejected, registrationId) =>
      await coordinator.retireRejectedTerminalRegistration(rejected, registrationId),
  });
  const recovery = new TaskRunnerRecovery({
    getTask: () => task,
    loadTask: async () => task,
    rememberTask: () => {},
    lifecycleTransition: lifecycle,
    logger: { warn: vi.fn() },
  });
  coordinator = makeRecoveryScanSubject({
    task,
    registrations: disk.registrations,
    nowMs: NOW_MS,
    retireTerminalRegistration,
    projectClosedRunner: async (owned: Task, detail: string) =>
      await recovery.projectClosed(owned, detail),
  }).coordinator;
  return { coordinator, task, retireTerminalRegistration };
}

/** 사유 없음, 정본 termination_event_id null, 서버 세션은 이미 interrupted/node_disconnect_timeout. */
function serverClosedRejection() {
  return vi.fn(async (..._args: unknown[]) => ({
    eventId: 247,
    applied: false,
    canonicalSession: {
      status: "interrupted",
      termination_reason: "killed",
      termination_detail: "node_disconnect_timeout",
      review_state: "not_required",
      last_assistant_text: null,
      termination_event_id: null,
      updated_at: "2026-08-11T00:00:10.000Z",
      last_event_id: 246,
    },
    canonicalExecutionRegistration: null,
  }));
}

describe("card #1266 U2a rejected terminal does not repeat", () => {
  it("submits the rejected terminal once across many periodic scans and retires its registration", async () => {
    const disk: Disk = { registrations: [closedRegistration()] };
    const enqueue = serverClosedRejection();
    const node = boot(disk, enqueue);

    await scanAndSettle(node.coordinator, 6);

    expect(enqueue).toHaveBeenCalledOnce();
    expect(node.retireTerminalRegistration).toHaveBeenCalledOnce();
    expect(disk.registrations[0]!.retiredAt).toBeDefined();
  });

  it("submits it zero more times after a restart over the same disk state", async () => {
    const disk: Disk = { registrations: [closedRegistration()] };
    const enqueue = serverClosedRejection();
    await scanAndSettle(boot(disk, enqueue).coordinator, 2);
    expect(enqueue).toHaveBeenCalledOnce();

    // 거절 직후 재시작한다. 코디네이터와 task를 새로 만들어 같은 디스크 상태를 훑는다.
    const restarted = boot(disk, enqueue);
    await scanAndSettle(restarted.coordinator, 3);

    expect(enqueue).toHaveBeenCalledOnce();
    expect(restarted.retireTerminalRegistration).not.toHaveBeenCalled();
  });

  it("retires on the next scan when the first retirement failed, still without resubmitting", async () => {
    const disk: Disk = { registrations: [closedRegistration()] };
    const enqueue = serverClosedRejection();
    const node = boot(disk, enqueue, { failFirstRetire: true });

    await scanAndSettle(node.coordinator, 4);

    expect(enqueue).toHaveBeenCalledOnce();
    expect(node.retireTerminalRegistration).toHaveBeenCalledTimes(2);
    expect(disk.registrations[0]!.retiredAt).toBeDefined();
    expect(node.task.rejectedTerminationRegistrationId).toBeUndefined();
  });
});
