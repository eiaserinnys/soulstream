export const CLAUDE_RATE_LIMIT_STOP_ERROR_CODE =
  "claude_rate_limit_stop_failure";
export const CLAUDE_GATEWAY_USAGE_LIMIT_ERROR_CODE = "claude_gateway_usage_limit";
export const CODEX_USAGE_LIMIT_ERROR_CODE = "codex_usage_limit_exceeded";
export const ANTIGRAVITY_QUOTA_ERROR_CODE = "antigravity_quota_exceeded";
export const OPENCODE_RATE_LIMIT_ERROR_CODE = "opencode_rate_limit_exceeded";

export function isUsageLimitStopErrorCode(code: unknown): boolean {
  return code === CLAUDE_RATE_LIMIT_STOP_ERROR_CODE ||
    code === CLAUDE_GATEWAY_USAGE_LIMIT_ERROR_CODE ||
    code === CODEX_USAGE_LIMIT_ERROR_CODE ||
    code === ANTIGRAVITY_QUOTA_ERROR_CODE ||
    code === OPENCODE_RATE_LIMIT_ERROR_CODE;
}
