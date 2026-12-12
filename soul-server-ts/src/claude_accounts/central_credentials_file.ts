import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { renameWithTransientRetrySync } from "@soulstream/atomic-file-rename";
import type { ClaudeCentralPoolAccount } from "@soulstream/wire-schema";

/**
 * 중앙 계정 턴으로 쓴 설정 폴더에 남기는 표지. 안에는 중앙 계정 id 한 줄만 둔다.
 * 빌더는 러너 자식 프로세스에서 돌고 동기화는 호스트에서 돌므로, 호스트는
 * 파일만 보고 어느 계정의 자격을 다시 써야 하는지 판별한다.
 */
export const CENTRAL_ACCOUNT_MARKER_FILENAME = ".soul-central-account";

export function centralCredentialsFilePath(configDir: string): string {
  return path.join(path.resolve(configDir), ".credentials.json");
}

export function centralAccountMarkerPath(configDir: string): string {
  return path.join(path.resolve(configDir), CENTRAL_ACCOUNT_MARKER_FILENAME);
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
function writeFileAtomic0600(filePath: string, body: string): void {
  const parentDir = path.dirname(filePath);
  const suffix = `${process.pid}-${Date.now()}-${randomBytes(6).toString("hex")}`;
  const tmpPath = path.join(parentDir, `${path.basename(filePath)}.${suffix}.tmp`);
  try {
    fs.writeFileSync(tmpPath, body, { encoding: "utf8", mode: 0o600, flag: "wx" });
    try {
      fs.chmodSync(tmpPath, 0o600);
    } catch {
      // Ignore chmod errors on platforms that do not support POSIX permissions
    }
    renameWithTransientRetrySync(tmpPath, filePath);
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

export function writeCentralCredentialsFile(params: {
  configDir: string;
  accessToken: string;
  expiresAt?: string | null;
}): void {
  writeFileAtomic0600(
    centralCredentialsFilePath(params.configDir),
    serializeCentralCredentials(params.accessToken, params.expiresAt),
  );
}

export function writeCentralAccountMarker(configDir: string, accountId: string): void {
  writeFileAtomic0600(centralAccountMarkerPath(configDir), `${accountId}\n`);
}

/** 로컬 계정 턴이 같은 폴더를 쓰면 중앙 표지를 내린다. 없으면 아무것도 하지 않는다. */
export function removeCentralAccountMarker(configDir: string): void {
  try {
    fs.unlinkSync(centralAccountMarkerPath(configDir));
  } catch {
    // 표지는 알림용이라 지우지 못해도 턴을 막지 않는다.
  }
}

function readCentralAccountMarker(configDir: string): string | null {
  try {
    const raw = fs.readFileSync(centralAccountMarkerPath(configDir), "utf8").trim();
    return raw.length > 0 ? raw : null;
  } catch {
    return null;
  }
}

function readCredentialsAccessToken(configDir: string): string | null {
  try {
    const parsed: unknown = JSON.parse(
      fs.readFileSync(centralCredentialsFilePath(configDir), "utf8"),
    );
    const token = (parsed as { claudeAiOauth?: { accessToken?: unknown } } | null)
      ?.claudeAiOauth?.accessToken;
    return typeof token === "string" ? token : null;
  } catch {
    return null;
  }
}

function listSubdirectories(
  parentDir: string,
  onError: ((error: unknown, dir: string) => void) | undefined,
): string[] {
  try {
    return fs
      .readdirSync(parentDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(parentDir, entry.name));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    onError?.(err, parentDir);
    return [];
  }
}

function syncConfigDir(
  configDir: string,
  accountsById: Map<string, ClaudeCentralPoolAccount>,
  onError: ((error: unknown, dir: string) => void) | undefined,
): void {
  const accountId = readCentralAccountMarker(configDir);
  if (accountId === null) return;
  const account = accountsById.get(accountId);
  if (!account) return;
  const accessToken = account.access_token;
  if (typeof accessToken !== "string" || accessToken.length === 0) return;
  if (readCredentialsAccessToken(configDir) === accessToken) return;
  try {
    writeCentralCredentialsFile({
      configDir,
      accessToken,
      expiresAt: account.expires_at,
    });
  } catch (err) {
    onError?.(err, configDir);
  }
}

export interface CentralCredentialsSyncOptions {
  accountsDir: string;
  runnerStateDir?: string | null;
  accounts: ClaudeCentralPoolAccount[];
  onError?: (error: unknown, dir: string) => void;
}

/**
 * 중앙 동기화를 받을 때마다 중앙 프로필 폴더와 러너 sandbox claude-config를
 * 훑어, 표지가 가리키는 계정의 현재 토큰과 파일이 다르면 원자 교체한다.
 * 빌더와 동기화가 엇갈려 옛 토큰이 남아도 다음 동기화에서 맞춰진다.
 * 폴더가 사라진 경우는 만들지 않고, 오류는 onError로만 알린다.
 */
export function syncCentralCredentialsFiles(options: CentralCredentialsSyncOptions): void {
  const accountsById = new Map(
    options.accounts.map((account) => [account.id, account]),
  );
  const centralProfilesDir = path.join(options.accountsDir, "central", "profiles");
  for (const configDir of listSubdirectories(centralProfilesDir, options.onError)) {
    syncConfigDir(configDir, accountsById, options.onError);
  }
  if (!options.runnerStateDir) return;
  for (const sessionDir of listSubdirectories(options.runnerStateDir, options.onError)) {
    if (path.basename(sessionDir).startsWith("_")) continue;
    syncConfigDir(
      path.join(sessionDir, "sandbox", "claude-config"),
      accountsById,
      options.onError,
    );
  }
}
