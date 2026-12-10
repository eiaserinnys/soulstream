import { createHash } from "node:crypto";

import type { ClaudeAccountSource } from "../claude_accounts/types.js";

export interface ClaudePersistentQueryAccount {
  id: string;
  source: ClaudeAccountSource;
}

/**
 * 지속 Query가 실은 설정 경로, 계정과 자격의 대조용 지문.
 *
 * 격리 세션은 계정이 바뀌어도 설정 경로가 같은 sandbox로 고정되므로, 경로만
 * 비교하면 이전 계정의 토큰을 실은 CLI를 계속 쓴다. 그래서 계정 id와 source를
 * 함께 본다. 중앙 계정의 토큰은 env가 아니라 config_dir의 자격 파일로 주므로
 * 같은 중앙 계정의 토큰 갱신만으로는 지속 Query를 다시 띄우지 않는다. env에
 * 토큰이 있는 로컬 턴은 지금처럼 해시가 바뀌면 다시 띄운다. 원문 토큰 대신
 * 해시만 메모리에 두며, 이 값은 로그·이벤트·스냅샷·오류 문구에 싣지 않는다.
 */
export interface ClaudePersistentQueryIdentity {
  configDir: string | null;
  accountId: string | null;
  accountSource: string | null;
  credentialFingerprint: string | null;
}

export function claudePersistentQueryIdentity(
  env: Record<string, string> | undefined,
  account?: ClaudePersistentQueryAccount | null,
): ClaudePersistentQueryIdentity {
  const token = env?.CLAUDE_CODE_OAUTH_TOKEN;
  return {
    configDir: env?.CLAUDE_CONFIG_DIR ?? null,
    accountId: account?.id ?? null,
    accountSource: account?.source ?? null,
    credentialFingerprint: token !== undefined && token.length > 0
      ? createHash("sha256").update(token).digest("hex")
      : null,
  };
}

/** 지속 Query를 그대로 쓸 수 있는지: 설정 경로, 계정과 자격이 모두 같아야 한다. */
export function claudePersistentQueryIdentityMatches(
  current: ClaudePersistentQueryIdentity | null,
  next: ClaudePersistentQueryIdentity,
): boolean {
  return current !== null
    && current.configDir === next.configDir
    && current.accountId === next.accountId
    && current.accountSource === next.accountSource
    && current.credentialFingerprint === next.credentialFingerprint;
}
