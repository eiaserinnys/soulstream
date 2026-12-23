export const CLAUDE_RELOGIN_ERROR_CODE = "claude_accounts_need_relogin";

export function claudeReloginMessage(language?: string): string {
  switch (language) {
    case "ko": return "모든 Claude 계정에 다시 로그인해야 합니다.";
    case "ja": return "すべてのClaudeアカウントに再ログインしてください。";
    case "zh-Hans": return "请重新登录所有 Claude 账号。";
    default: return "All of your Claude accounts need to sign in again.";
  }
}

export const CLAUDE_RATE_LIMIT_STOP_ERROR_CODE =
  "claude_rate_limit_stop_failure";
export const CLAUDE_GATEWAY_USAGE_LIMIT_ERROR_CODE = "claude_gateway_usage_limit";
export const CODEX_USAGE_LIMIT_ERROR_CODE = "codex_usage_limit_exceeded";
export const ANTIGRAVITY_QUOTA_ERROR_CODE = "antigravity_quota_exceeded";

export function isUsageLimitStopErrorCode(code: unknown): boolean {
  return code === CLAUDE_RATE_LIMIT_STOP_ERROR_CODE ||
    code === CLAUDE_GATEWAY_USAGE_LIMIT_ERROR_CODE ||
    code === CODEX_USAGE_LIMIT_ERROR_CODE ||
    code === ANTIGRAVITY_QUOTA_ERROR_CODE;
}
