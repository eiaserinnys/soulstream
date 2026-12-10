import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { renameWithTransientRetrySync } from "@soulstream/atomic-file-rename";
import type { ClaudeCentralPoolAccount } from "@soulstream/wire-schema";

interface CentralCredentialsEntry {
  accountId: string;
  accessToken: string;
}

/**
 * 이 프로세스가 중앙 계정 턴으로 쓴 config_dir별 (계정, 마지막으로 쓴 토큰).
 * 오케스트레이터 동기화가 그 계정의 새 토큰을 주면 폴더의 자격 파일을 다시 쓴다.
 */
const registry = new Map<string, CentralCredentialsEntry>();

export function centralCredentialsFilePath(configDir: string): string {
  return path.join(path.resolve(configDir), ".credentials.json");
}

function serializeCentralCredentials(
  accessToken: string,
  expiresAt: string | null | undefined,
): string {
  const expiresAtMs = expiresAt ? Date.parse(expiresAt) : Number.NaN;
  return JSON.stringify({
    claudeAiOauth: {
      accessToken,
      expiresAt: Number.isFinite(expiresAtMs) ? expiresAtMs : null,
      scopes: ["user:inference", "user:profile"],
    },
  });
}

/** 같은 폴더의 임시 파일(0600)을 rename으로 갈아 끼운다. 링크 대상은 건드리지 않는다. */
export function writeCentralCredentialsFile(params: {
  configDir: string;
  accessToken: string;
  expiresAt?: string | null;
}): void {
  const targetPath = centralCredentialsFilePath(params.configDir);
  const parentDir = path.dirname(targetPath);
  const suffix = `${process.pid}-${Date.now()}-${randomBytes(6).toString("hex")}`;
  const tmpPath = path.join(parentDir, `.credentials.json.${suffix}.tmp`);
  try {
    fs.writeFileSync(
      tmpPath,
      serializeCentralCredentials(params.accessToken, params.expiresAt),
      { encoding: "utf8", mode: 0o600, flag: "wx" },
    );
    try {
      fs.chmodSync(tmpPath, 0o600);
    } catch {
      // Ignore chmod errors on platforms that do not support POSIX permissions
    }
    renameWithTransientRetrySync(tmpPath, targetPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // Best-effort cleanup
    }
    throw err;
  }
}

export function rememberCentralCredentialsFile(
  configDir: string,
  accountId: string,
  accessToken: string,
): void {
  registry.set(path.resolve(configDir), { accountId, accessToken });
}

export function forgetCentralCredentialsFile(configDir: string): void {
  registry.delete(path.resolve(configDir));
}

/**
 * 중앙 동기화 뒤 등록된 폴더를 훑어, 계정의 토큰이 마지막으로 쓴 것과 다르면
 * 같은 방식으로 다시 쓴다. 폴더가 사라진 항목은 다시 만들지 않고 내린다.
 * 쓰기 실패는 onError로만 알리고 나머지 항목과 동기화를 막지 않는다.
 */
export function syncCentralCredentialsFiles(
  accounts: ClaudeCentralPoolAccount[],
  onError?: (error: unknown, configDir: string) => void,
): void {
  const accountsById = new Map(accounts.map((account) => [account.id, account]));
  for (const [configDir, entry] of [...registry]) {
    if (!fs.existsSync(configDir)) {
      registry.delete(configDir);
      continue;
    }
    const account = accountsById.get(entry.accountId);
    if (!account) continue;
    const token = account.access_token;
    if (typeof token !== "string" || token.length === 0) continue;
    if (token === entry.accessToken) continue;
    try {
      writeCentralCredentialsFile({
        configDir,
        accessToken: token,
        expiresAt: account.expires_at,
      });
      registry.set(configDir, { accountId: entry.accountId, accessToken: token });
    } catch (err) {
      onError?.(err, configDir);
    }
  }
}

export function resetCentralCredentialsFileRegistryForTests(): void {
  registry.clear();
}
