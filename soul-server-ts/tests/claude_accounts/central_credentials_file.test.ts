import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import type { ClaudeCentralPoolAccount } from "@soulstream/wire-schema";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { CENTRAL_ACCOUNT_MARKER_FILENAME } from "../../src/claude_accounts/central_credentials_file.js";
import { ClaudeAccountService } from "../../src/claude_accounts/service.js";
import type { ClaudeCentralPoolSyncPayload } from "../../src/claude_accounts/types.js";

const ACCOUNT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ACCOUNT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const NOW_MS = Date.parse("2026-12-11T00:00:00.000Z");

describe("central credentials file sync", () => {
  let root: string;
  let accountsDir: string;
  let homeDir: string;
  let runnerStateDir: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "claude-central-credentials-"));
    accountsDir = path.join(root, "accounts");
    homeDir = path.join(root, "home");
    runnerStateDir = path.join(root, "runner-state");
    fs.mkdirSync(homeDir, { recursive: true, mode: 0o700 });
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  const createService = (options: { runnerStateDir?: string } = {}): ClaudeAccountService =>
    new ClaudeAccountService({
      accountsDir,
      homeDir,
      now: () => NOW_MS,
      ...options,
    });

  const centralAccount = (
    overrides: Partial<ClaudeCentralPoolAccount> & Pick<ClaudeCentralPoolAccount, "id">,
  ): ClaudeCentralPoolAccount => ({
    email: `${overrides.id}@example.com`,
    plan: "max",
    enabled: true,
    priority: 1,
    auth_state: "ok",
    relogin_reason: null,
    access_token: "token",
    expires_at: "2026-12-11T04:28:13.000Z",
    usage_raw: null,
    usage_fetched_at: null,
    ...overrides,
  });

  const syncPayload = (
    revision: number,
    accounts: ClaudeCentralPoolAccount[],
  ): ClaudeCentralPoolSyncPayload => ({ revision, receive: true, accounts });

  // 빌더를 거치지 않고 러너 자식이 남긴 상태를 파일로만 재현한다.
  const seedConfigDir = (
    configDir: string,
    markerAccountId: string | null,
    accessToken: string,
    expiresAtMs = 1,
  ): void => {
    fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(
      path.join(configDir, ".credentials.json"),
      JSON.stringify({
        claudeAiOauth: { accessToken, refreshToken: "old-refresh", expiresAt: expiresAtMs },
      }),
      { mode: 0o600 },
    );
    if (markerAccountId !== null) {
      fs.writeFileSync(
        path.join(configDir, CENTRAL_ACCOUNT_MARKER_FILENAME),
        `${markerAccountId}\n`,
        { mode: 0o600 },
      );
    }
  };

  const readOauth = (configDir: string): Record<string, unknown> =>
    JSON.parse(fs.readFileSync(path.join(configDir, ".credentials.json"), "utf8"))
      .claudeAiOauth;

  it("rewrites the credentials of marked profile and sandbox folders on every sync", () => {
    const profileA = path.join(accountsDir, "central", "profiles", ACCOUNT_A);
    const profileB = path.join(accountsDir, "central", "profiles", ACCOUNT_B);
    const sandboxA = path.join(runnerStateDir, "sess-a", "sandbox", "claude-config");
    const internal = path.join(runnerStateDir, "_control", "sandbox", "claude-config");
    const markerless = path.join(runnerStateDir, "sess-b", "sandbox", "claude-config");
    seedConfigDir(profileA, ACCOUNT_A, "token-a1");
    seedConfigDir(profileB, ACCOUNT_B, "token-b1");
    seedConfigDir(sandboxA, ACCOUNT_A, "token-a1");
    seedConfigDir(internal, ACCOUNT_A, "token-a1");
    seedConfigDir(markerless, null, "keep-token");

    const svc = createService({ runnerStateDir });
    svc.applyCentralPoolSync(syncPayload(1, [
      centralAccount({
        id: ACCOUNT_A,
        access_token: "token-a2",
        expires_at: "2026-12-11T05:00:00.000Z",
      }),
      centralAccount({
        id: ACCOUNT_B,
        access_token: "token-b2",
        expires_at: "2026-12-11T06:00:00.000Z",
      }),
    ]));

    for (const configDir of [profileA, sandboxA]) {
      const oauth = readOauth(configDir);
      expect(oauth.accessToken).toBe("token-a2");
      expect(oauth.expiresAt).toBe(Date.parse("2026-12-11T05:00:00.000Z"));
      expect(oauth).not.toHaveProperty("refreshToken");
    }
    expect(readOauth(profileB).accessToken).toBe("token-b2");
    expect(readOauth(profileB).expiresAt).toBe(Date.parse("2026-12-11T06:00:00.000Z"));
    expect(readOauth(internal).accessToken).toBe("token-a1");
    expect(readOauth(markerless).accessToken).toBe("keep-token");

    // 상태 폴더가 없으면 sandbox 뿌리는 건너뛰고 프로필 뿌리만 훑는다.
    const hostOnly = createService();
    hostOnly.applyCentralPoolSync(syncPayload(2, [
      centralAccount({ id: ACCOUNT_A, access_token: "token-a3" }),
      centralAccount({ id: ACCOUNT_B, access_token: "token-b2" }),
    ]));
    expect(readOauth(profileA).accessToken).toBe("token-a3");
    expect(readOauth(sandboxA).accessToken).toBe("token-a2");
  });
});
