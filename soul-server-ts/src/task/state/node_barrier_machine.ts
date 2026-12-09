import { setup } from "xstate";

/** 한 task의 일을 줄 세우는 장벽의 종류 셋이다. */
export const NODE_BARRIER_KINDS = [
  "execution_start",
  "intervention_handoff",
  "stop",
] as const;
export type NodeBarrierKind = (typeof NODE_BARRIER_KINDS)[number];

/** 장벽이 서 있는 모양이다. 멈춤 요청이 넘기기 장벽을 기다리는 중이 하나 더 있다. */
export const NODE_BARRIER_STATES = [
  "none",
  "execution_start",
  "intervention_handoff",
  "stop_waiting_handoff",
  "stop",
] as const;
export type NodeBarrierState = (typeof NODE_BARRIER_STATES)[number];

/** 멈춤 요청이 앞선 장벽을 만나 받는 처분이다. 빈 값으로 돌아가는 처분은 없다. */
export const NODE_STOP_DISPOSITIONS = [
  "stop_now",
  "stop_after_handoff",
  "already_stopping",
] as const;
export type NodeStopDisposition = (typeof NODE_STOP_DISPOSITIONS)[number];

export const NODE_BARRIER_EVENTS = [
  "START_BEGUN",
  "START_RELEASED",
  "HANDOFF_BEGUN",
  "HANDOFF_RELEASED",
  "STOP_REQUESTED",
  "STOP_DONE",
] as const;
export type NodeBarrierEventType = (typeof NODE_BARRIER_EVENTS)[number];

export interface NodeBarrierEvent {
  type: NodeBarrierEventType;
}

const stop = (disposition: NodeStopDisposition) => ({
  type: "verdict" as const,
  params: { disposition },
});

/** 상태를 바꾸지 않는 사건이다. 정의 없는 사건과 구분되도록 목표 없는 전이로 적는다. */
const ignored = (why: string) => ({
  description: why,
});

/**
 * 실행 장벽, 지시 넘기기 장벽, 멈춤 장벽의 직렬화 기계다.
 * 모든 상태가 모든 사건을 정의한다. 그대로 남는 사건도 전이로 적는다.
 * 넘기기 장벽을 기다린 멈춤은 장벽이 풀리면 멈춤 장벽으로 올라 보통 멈춤 길을 탄다.
 * 멈춤 마무리의 끝(STOP_DONE)은 서 있던 장벽이 무엇이든 지운다.
 */
export const nodeBarrierMachine = setup({
  types: {
    events: {} as NodeBarrierEvent,
  },
  actions: {
    verdict: () => {},
  },
}).createMachine({
  id: "nodeBarrier",
  initial: "none",
  description: "실행 시작, 지시 넘기기, 멈춤 장벽의 직렬화",
  states: {
    none: {
      description: "장벽 없음",
      on: {
        START_BEGUN: { target: "execution_start", description: "실행 시작 장벽을 올린다" },
        START_RELEASED: ignored("올라 있지 않은 장벽을 푼다. 그대로 둔다"),
        HANDOFF_BEGUN: { target: "intervention_handoff", description: "지시 넘기기 장벽을 올린다" },
        HANDOFF_RELEASED: ignored("올라 있지 않은 장벽을 푼다. 그대로 둔다"),
        STOP_REQUESTED: {
          target: "stop",
          actions: stop("stop_now"),
          description: "곧바로 멈춘다",
        },
        STOP_DONE: ignored("올라 있지 않은 장벽을 푼다. 그대로 둔다"),
      },
    },
    execution_start: {
      description: "실행 시작 장벽",
      on: {
        START_BEGUN: ignored("이미 올라 있다. 그대로 둔다"),
        START_RELEASED: { target: "none", description: "시작 장벽이 풀린다" },
        HANDOFF_BEGUN: ignored("운영은 시작 장벽 위에 넘기기를 올리지 않는다. 그대로 둔다"),
        HANDOFF_RELEASED: ignored("시작 장벽은 넘기기 끝으로 풀리지 않는다. 그대로 둔다"),
        STOP_REQUESTED: {
          target: "stop",
          actions: stop("stop_now"),
          description: "시작 장벽을 기다리지 않고 곧바로 멈춘다",
        },
        STOP_DONE: { target: "none", description: "멈춤이 끝나면 서 있던 장벽을 지운다" },
      },
    },
    intervention_handoff: {
      description: "지시 넘기기 장벽",
      on: {
        START_BEGUN: ignored("넘기기 중에는 시작 장벽을 올리지 않는다. 그대로 둔다"),
        START_RELEASED: ignored("그대로 둔다"),
        HANDOFF_BEGUN: ignored("넘기기 위에 넘기기가 이어 붙는다. 종류는 그대로다"),
        HANDOFF_RELEASED: { target: "none", description: "넘기기가 끝난다" },
        STOP_REQUESTED: {
          target: "stop_waiting_handoff",
          actions: stop("stop_after_handoff"),
          description: "넘기기가 끝난 뒤 보통 멈춤 길로 간다",
        },
        STOP_DONE: { target: "none", description: "이미 수렴한 멈춤이 서 있던 넘기기 장벽을 지운다" },
      },
    },
    stop_waiting_handoff: {
      description: "넘기기가 끝나기를 기다리는 멈춤",
      on: {
        START_BEGUN: ignored("그대로 둔다"),
        START_RELEASED: ignored("그대로 둔다"),
        HANDOFF_BEGUN: ignored("기다리는 멈춤 위에 넘기기가 이어 붙는다. 그대로 둔다"),
        HANDOFF_RELEASED: {
          target: "stop",
          description: "넘기기가 끝나면 멈춤 장벽을 올려 보통 멈춤 길을 탄다",
        },
        STOP_REQUESTED: {
          target: "stop_waiting_handoff",
          actions: stop("already_stopping"),
          description: "이미 멈추는 중이다",
        },
        STOP_DONE: ignored("기다리는 멈춤은 빈 장벽으로 돌아가지 않는다. 운영은 이 모양을 넘기기 종류로 읽어 넘기기 장벽의 정리가 대신한다"),
      },
    },
    stop: {
      description: "멈춤 장벽",
      on: {
        START_BEGUN: ignored("그대로 둔다"),
        START_RELEASED: ignored("그대로 둔다"),
        HANDOFF_BEGUN: ignored("멈춤 위에 넘기기가 이어 붙는다. 장벽은 멈춤으로 남는다"),
        HANDOFF_RELEASED: { target: "none", description: "멈춤 위에 얹힌 넘기기가 끝나면 장벽이 함께 풀린다(운영 동작)" },
        STOP_REQUESTED: {
          target: "stop",
          actions: stop("already_stopping"),
          description: "이미 멈추는 중이다",
        },
        STOP_DONE: { target: "none", description: "멈춤이 끝난다" },
      },
    },
  },
});
