const WAIT_FOR_USER_PROMPT = '업무 현황을 파악한 후, 사용자의 다음 지시를 대기해주세요.'; // i18n-ignore: 에이전트에게 보내는 첫 지시문이며 화면 언어와 상관없이 그대로 보낸다.
const EXECUTE_USER_PROMPT = '업무 현황을 파악한 후, 사용자의 다음 지시를 이행해주세요.'; // i18n-ignore: 에이전트에게 보내는 첫 지시문이며 서버와 대화 표시가 이 글을 그대로 맞춰 본다.

/**
 * 웹 v3 정본과 동시 갱신한다:
 * unified-dashboard/client/v3/session-initiation-prompt.ts
 */
export function buildSessionInitiationPrompt(initialInstruction: string): string {
  const normalizedInstruction = initialInstruction.trim();
  return normalizedInstruction
    ? `${EXECUTE_USER_PROMPT}\n${normalizedInstruction}`
    : WAIT_FOR_USER_PROMPT;
}
