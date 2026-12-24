export const CLAUDE_RELOGIN_ERROR_CODE = "claude_accounts_need_relogin";

export const CLAUDE_UNAVAILABLE_ERROR_CODE = "claude_account_unavailable";

export function claudeAccountErrorMessage(code: unknown, language?: string, reason?: unknown): string | undefined {
  if (code === CLAUDE_UNAVAILABLE_ERROR_CODE) {
    if (reason === "no_permitted_account") {
      switch (language) {
        case "ko": return "사용 권한이 있는 Claude 계정 중 이 컴퓨터에 연결되어 켜진 계정이 없습니다.";
        case "ja": return "使用を許可されたClaudeアカウントのうち、このコンピューターに接続され有効になっているものはありません。";
        case "zh-Hans": return "你有权使用的 Claude 账号中，没有已连接到此电脑并启用的账号。";
        default: return "None of the Claude accounts you can use are connected and turned on on this computer.";
      }
    }
    switch (language) {
      case "ko": return "지금 사용할 수 있는 Claude 계정이 없습니다. 설정에서 Claude 계정을 확인한 뒤 메시지를 다시 보내세요.";
      case "ja": return "現在使用できるClaudeアカウントがありません。設定でClaudeアカウントを確認してから、もう一度メッセージを送信してください。";
      case "zh-Hans": return "当前没有可用的 Claude 账号。请在设置中检查 Claude 账号，然后重新发送消息。";
      default: return "No Claude account can be used right now. Check the Claude accounts in Settings, then send your message again.";
    }
  }
  if (code !== CLAUDE_RELOGIN_ERROR_CODE) return undefined;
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
