import type { Translate } from "../../../i18n/src/languages";

/**
 * action-failure - 사용자가 누른 동작(멈춤, 도구 승인·거절)이 실패했을 때 보여줄 일상어 문구.
 */

export type ActionFailureKind = "interrupt" | "tool-approval";

export interface ActionFailure {
  /** HTTP 상태. 네트워크 예외나 시간 초과처럼 응답이 없으면 undefined. */
  status?: number;
  /** 실패 응답 본문(JSON 문자열 등). error.code 판별에만 쓴다. */
  body?: string;
}

/** 입력 요청이 이미 응답됐거나 만료됐거나 더 이상 대기 중이 아님을 알리는 서버 코드. */
export const INPUT_RESPONSE_ALREADY_HANDLED_CODES = [
  "INPUT_REQUEST_ALREADY_RESPONDED",
  "REQUEST_NOT_PENDING",
  "INPUT_REQUEST_EXPIRED",
] as const;

/** 실패 응답 본문에서 서버 오류 코드를 꺼낸다. 형식이 다르면 null. */
function actionFailureCode(body?: string): string | null {
  if (!body) return null;
  try {
    const parsed = JSON.parse(body) as { error?: { code?: unknown } };
    const code = parsed?.error?.code;
    return typeof code === "string" ? code : null;
  } catch {
    return null;
  }
}

/**
 * 입력 요청 응답이 422와 「이미 처리됨」 코드로 돌아왔는지 판정한다.
 * 그 밖의 422 코드(INPUT_RESPONSE_NOT_SUPPORTED 등)와 다른 상태는 실패다.
 */
export function isInputResponseAlreadyHandled(
  failure: ActionFailure = {},
): boolean {
  if (failure.status !== 422) return false;
  const code = actionFailureCode(failure.body);
  return code !== null && (
    INPUT_RESPONSE_ALREADY_HANDLED_CODES as readonly string[]
  ).includes(code);
}

export function actionFailureMessage(
  kind: ActionFailureKind,
  failure: ActionFailure,
  t: Translate,
): string {
  const { status } = failure;
  const code = actionFailureCode(failure.body);
  const unreachable = status === undefined || status === 503 || status === 504;

  if (kind === "interrupt") {
    if (status === 401) return t("shared.actionFailure.interruptUnauthorized");
    if (status === 404 || code === "SESSION_OWNER_MISSING") {
      return t("shared.actionFailure.interruptSessionMissing");
    }
    if (status === 409 || code === "SESSION_NOT_RUNNING") {
      return t("shared.actionFailure.interruptNotRunning");
    }
    if (unreachable) return t("shared.actionFailure.interruptUnreachable");
    return t("shared.actionFailure.interruptOther");
  }

  if (
    status === 404 || status === 409 ||
    code === "SESSION_OWNER_MISSING" || code === "SESSION_NOT_RUNNING" ||
    code === "APPROVAL_NOT_FOUND" || code === "APPROVAL_ALREADY_RESOLVED" ||
    code === "TOOL_APPROVAL_NOT_FOUND"
  ) {
    return t("shared.actionFailure.approvalAlreadyResolved");
  }
  if (unreachable) return t("shared.actionFailure.approvalUnreachable");
  return t("shared.actionFailure.approvalOther");
}
