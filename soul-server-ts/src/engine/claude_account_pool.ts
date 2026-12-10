import type {
  ClaudeAccountAccessTokenCredential,
  ClaudeAccountAuthFailureInput,
  ClaudeAccountRejectInput,
  ClaudeAccountReleaseInput,
  ClaudeAccountScope,
  ClaudeAccountSelectionExhausted,
  ClaudeAccountSelectionInput,
  ClaudeAccountSelectionResult,
} from "../claude_accounts/types.js";
import type { RateLimitStopInfo } from "./claude_sdk_rate_limit_stop_failure.js";
import {
  removeCentralAccountMarker,
  writeCentralAccountMarker,
  writeCentralCredentialsFile,
} from "../claude_accounts/central_credentials_file.js";

/**
 * 격리 러너는 선택 응답에 접근 토큰을 받는다. 이 값은 엔진 안에서만 쓰고
 * 턴 상태·이벤트·로그·영속 설정에 남기지 않는다.
 */
export type ClaudeAccountTurnSelection = ClaudeAccountSelectionResult & {
  credential?: ClaudeAccountAccessTokenCredential;
};

export type ClaudeAccountTurnResponse =
  | ClaudeAccountTurnSelection
  | ClaudeAccountSelectionExhausted;

export type ClaudeAccountPoolTurn = ClaudeAccountTurnSelection;

export interface ClaudeAccountTurnPort {
  select(input: ClaudeAccountSelectionInput): Promise<ClaudeAccountTurnResponse>;
  reject(input: ClaudeAccountRejectInput): Promise<void>;
  reportAuthFailure(input: ClaudeAccountAuthFailureInput): Promise<void>;
  release(input: ClaudeAccountReleaseInput): Promise<void>;
  restoreActiveBinding?(input: { session_id: string; account_id: string }): Promise<void>;
}

export interface ClaudeAccountTurnState {
  turn_id: string;
  account_id: string;
  attempted_ids: string[];
  continuation_uuid: string | null;
  continuation_sent: boolean;
}

export interface ClaudeAccountTurnStatePort {
  read(): ClaudeAccountTurnState | null;
  write(state: ClaudeAccountTurnState): Promise<void>;
  clear(turnId: string): Promise<void>;
  close?(): void;
}

export function accountScopeForRateLimit(
  info: RateLimitStopInfo,
  scopeKey: string | undefined,
): ClaudeAccountScope {
  if (info.rateLimitType === "five_hour" || info.rateLimitType === "seven_day") return "all";
  return scopeKey ?? "all";
}

export function accountSelectionModel(
  model: string | undefined,
  usageModelId: string | undefined,
): Pick<ClaudeAccountSelectionInput, "model" | "usage_model_id"> {
  return {
    ...(model ? { model } : {}),
    ...(usageModelId ? { usage_model_id: usageModelId } : {}),
  };
}

const CREDENTIAL_ENV_KEYS = [
  "ANTHROPIC_API_KEY",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_AUTH_TOKEN_PATH",
] as const;

const FORBIDDEN_OVERRIDE_ENV_KEYS = [
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_AUTH_TOKEN_PATH",
  "CLAUDE_CODE_OAUTH_TOKEN",
] as const;

export function assertClaudeAccountPoolOverrides(
  extraEnv: Record<string, string> | undefined,
): void {
  for (const key of FORBIDDEN_OVERRIDE_ENV_KEYS) {
    if (extraEnv && Object.hasOwn(extraEnv, key)) {
      throw new Error(`Claude account pool does not allow ${key}`);
    }
  }
}

export function buildClaudeAccountPoolEnvironment(
  baseEnv: Record<string, string> | undefined,
  turn: ClaudeAccountPoolTurn,
): Record<string, string> {
  if (!turn.config_dir.trim()) {
    throw new Error("Claude account pool selection has an empty config_dir");
  }
  const env = { ...(baseEnv ?? {}) };
  for (const key of CREDENTIAL_ENV_KEYS) delete env[key];
  env.CLAUDE_CONFIG_DIR = turn.config_dir;
  if (turn.source === "central" && turn.credential) {
    // 중앙 토큰은 env가 아니라 config_dir의 자격 파일로 준다. CLI는 요청마다
    // 이 파일을 다시 읽으므로, 노드가 동기화로 새 토큰을 받으면 도는 CLI도 따라온다.
    writeCentralCredentialsFile({
      configDir: turn.config_dir,
      accessToken: turn.credential.access_token,
      expiresAt: turn.credential.expires_at,
    });
    // 호스트 동기화는 다른 프로세스에 있으므로, 어느 계정으로 쓴 폴더인지
    // 파일로 남겨 호스트가 표지를 보고 자격을 다시 쓰게 한다.
    writeCentralAccountMarker(turn.config_dir, turn.account_id);
  } else {
    removeCentralAccountMarker(turn.config_dir);
    if (turn.credential) {
      env.CLAUDE_CODE_OAUTH_TOKEN = turn.credential.access_token;
    }
  }
  return env;
}
