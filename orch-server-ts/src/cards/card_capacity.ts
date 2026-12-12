import { SESSION_STATUSES } from "@soulstream/wire-schema";
import { isTerminalSessionStatus } from "../session/session_status.js";
import { SESSION_STATUS_LEAVES, type StoredSessionStatus } from "../session/state/session_state_value.js";

/**
 * 점유 판정이 "아직 끝나지 않은 세션"으로 보는 상태(initializing, running, unknown).
 * 저장 상태 어휘(SESSION_STATUS_LEAVES)와 wire 상태 목록(SESSION_STATUSES)에서 "none"과
 * 종료 상태를 뺀 합집합이다. 손으로 나열하지 않고, 질의는 이 목록을 = ANY로 넘겨
 * idx_sessions_status를 탄다.
 */
export const ACTIVE_SESSION_STATUSES: readonly string[] = [
  ...new Set<string>([
    ...SESSION_STATUS_LEAVES.filter((status): status is StoredSessionStatus =>
      status !== "none" && !isTerminalSessionStatus(status)),
    ...SESSION_STATUSES.filter((status) => !isTerminalSessionStatus(status)),
  ]),
];
