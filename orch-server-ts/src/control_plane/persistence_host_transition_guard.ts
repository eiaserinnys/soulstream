/**
 * transition_session의 운영 호출은 오케스트레이션 판정 세션의 running 표시 하나뿐이다.
 * 라우트는 그 꼴({ status: "running" }) 밖의 값을 저장소를 부르기 전에 거절한다.
 */
const RUNNING_MARK = "running";

export function transitionSessionRejection(args: readonly unknown[]): string | null {
  const request = args[0];
  const fields = request !== null && typeof request === "object"
    ? (request as { fields?: unknown }).fields
    : undefined;
  if (fields === null || typeof fields !== "object" || Array.isArray(fields)) {
    return "transition_session fields must be an object";
  }
  const keys = Object.keys(fields);
  if (keys.length !== 1 || keys[0] !== "status") {
    return `transition_session accepts only the status field: ${keys.join(", ") || "(empty)"}`;
  }
  if ((fields as { status?: unknown }).status !== RUNNING_MARK) {
    return "transition_session accepts only status running";
  }
  return null;
}
