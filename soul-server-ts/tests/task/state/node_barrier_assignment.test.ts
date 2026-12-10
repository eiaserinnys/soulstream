import { describe, expect, it } from "vitest";

import {
  NODE_BARRIER_EVENTS,
  NODE_BARRIER_STATES,
  nodeBarrierMachine,
} from "../../../src/task/state/node_barrier_machine.js";
import { applyNodeBarrier } from "../../../src/task/state/node_barrier_assignment.js";
import type { Task } from "../../../src/task/task_models.js";
import { makeTaskFixture } from "../../helpers/task_fixture.js";

type Preceding = "none" | "handoff" | "stop" | "request_only";

const pending = (): Promise<boolean> => new Promise<boolean>(() => undefined);

function taskAt(preceding: Preceding): { task: Task; request?: Promise<boolean> } {
  if (preceding === "none") return { task: makeTaskFixture() };
  const request = pending();
  const kind = preceding === "handoff" ? "intervention_handoff" : preceding === "stop" ? "stop" : undefined;
  return {
    task: Object.assign(makeTaskFixture(), { interruptRequest: request, interruptBarrierKind: kind }),
    request,
  };
}

/** 장벽 두 칸을 직접 대입하던 8짝의 (앞 장벽, 사건, 지금 대입하던 값) 표다. */
const SITES = [
  { site: "lifecycle:305 수렴한 멈춤 정리", preceding: ["none", "handoff", "stop", "request_only"], event: "STOP_DONE", expectKind: undefined, expectRequest: "cleared" },
  { site: "lifecycle:324 기다린 뒤 수렴 정리", preceding: ["none", "handoff", "stop", "request_only"], event: "STOP_DONE", expectKind: undefined, expectRequest: "cleared" },
  { site: "lifecycle:332 멈춤 재시도가 이전 멈춤을 대신", preceding: ["stop", "request_only"], event: "STOP_REQUESTED", expectKind: "stop", expectRequest: "given" },
  { site: "lifecycle:348 러너 없는 멈춤", preceding: ["none"], event: "STOP_REQUESTED", expectKind: "stop", expectRequest: "given" },
  { site: "lifecycle:373 러너 있는 멈춤", preceding: ["none"], event: "STOP_REQUESTED", expectKind: "stop", expectRequest: "given" },
  { site: "lifecycle:475 멈춤 마무리 끝", preceding: ["none", "stop", "request_only"], event: "STOP_DONE", expectKind: undefined, expectRequest: "cleared" },
  { site: "intervention:87 없음 위 넘기기", preceding: ["none"], event: "HANDOFF_BEGUN", expectKind: "intervention_handoff", expectRequest: "given" },
  { site: "intervention:87 넘기기 위 넘기기", preceding: ["handoff"], event: "HANDOFF_BEGUN", expectKind: "intervention_handoff", expectRequest: "given" },
  { site: "intervention:87 멈춤 위 넘기기(종류는 멈춤으로 남고 요청만 이어 붙음)", preceding: ["stop", "request_only"], event: "HANDOFF_BEGUN", expectKind: "stop", expectRequest: "given" },
  { site: "intervention:97 넘기기 해제", preceding: ["handoff"], event: "HANDOFF_RELEASED", expectKind: undefined, expectRequest: "cleared" },
  { site: "intervention:97 멈춤 위에 얹힌 넘기기 해제(멈춤 장벽은 남는다)", preceding: ["stop", "request_only"], event: "HANDOFF_RELEASED", expectKind: "stop", expectRequest: "kept" },
] as const;

describe("node barrier assignment", () => {
  for (const row of SITES) {
    for (const preceding of row.preceding) {
      it(`${row.site}: ${preceding} + ${row.event}`, () => {
        const { task, request } = taskAt(preceding);
        const given = pending();
        applyNodeBarrier(task, row.event, row.expectRequest === "given" ? given : undefined);
        expect(task.interruptBarrierKind).toBe(row.expectKind);
        if (row.expectRequest === "given") expect(task.interruptRequest).toBe(given);
        else if (row.expectRequest === "kept") expect(task.interruptRequest).toBe(request);
        else expect(task.interruptRequest).toBeUndefined();
      });
    }
  }

  it("defines every event in every barrier state", () => {
    for (const state of NODE_BARRIER_STATES) {
      const defined = Object.keys(nodeBarrierMachine.root.states[state]?.on ?? {});
      for (const event of NODE_BARRIER_EVENTS) {
        expect(defined, `${state} ${event}`).toContain(event);
      }
    }
  });
});
