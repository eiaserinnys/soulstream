import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import type { ClaudeCentralPoolAccount } from "@soulstream/wire-schema";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ClaudeAccountService } from "../../src/claude_accounts/service.js";
import type { ClaudeCentralPoolSyncPayload } from "../../src/claude_accounts/types.js";
import { buildClaudeAccountPoolEnvironment } from "../../src/engine/claude_account_pool.js";

const ACCOUNT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ACCOUNT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const NOW_MS = Date.parse("2026-12-11T00:00:00.000Z");

describe("central credentials file sync", () => {
  let root: string;
  let accountsDir: string;
  let homeDir: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "claude-central-credentials-"));
    accountsDir = path.join(root, "accounts");
    homeDir = path.join(root, "home");
    fs.mkdirSync(homeDir, { recursive: true, mode: 0o700 });
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  const createService = (): ClaudeAccountService => new ClaudeAccountService({
    accountsDir,
    homeDir,
    now: () => NOW_MS,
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

  const writeCentralTurn = (
    configDir: string,
    accountId: string,
    accessToken: string,
  ): void => {
    buildClaudeAccountPoolEnvironment({}, {
      account_id: accountId,
      config_dir: configDir,
      available_count: 1,
      source: "central",
      credential: { kind: "access-token", access_token: accessToken },
    });
  };

  const credentialsToken = (configDir: string): string =>
    JSON.parse(
      fs.readFileSync(path.join(configDir, ".credentials.json"), "utf8"),
    ).claudeAiOauth.accessToken;

  it("rewrites only the files of accounts whose synced token changed", () => {
    const svc = createService();
    const dirA = fs.mkdtempSync(path.join(root, "profile-a-"));
    const dirB = fs.mkdtempSync(path.join(root, "profile-b-"));
    writeCentralTurn(dirA, ACCOUNT_A, "token-a1");
    writeCentralTurn(dirB, ACCOUNT_B, "token-b1");

    svc.applyCentralPoolSync(syncPayload(1, [
      centralAccount({ id: ACCOUNT_A, access_token: "token-a2" }),
      centralAccount({ id: ACCOUNT_B, access_token: "token-b1" }),
    ]));
    expect(credentialsToken(dirA)).toBe("token-a2");
    expect(credentialsToken(dirB)).toBe("token-b1");

    // 같은 폴더를 다른 계정으로 다시 쓰면 그 계정을 따른다.
    writeCentralTurn(dirA, ACCOUNT_B, "token-b1");
    // A의 토큰이 또 바뀌어도 B로 쓰인 폴더는 건드리지 않는다.
    svc.applyCentralPoolSync(syncPayload(2, [
      centralAccount({ id: ACCOUNT_A, access_token: "token-a3" }),
      centralAccount({ id: ACCOUNT_B, access_token: "token-b1" }),
    ]));
    expect(credentialsToken(dirA)).toBe("token-b1");
    expect(credentialsToken(dirB)).toBe("token-b1");

    // 폴더가 사라진 항목은 다시 만들지 않고 등록부에서 내린다.
    fs.rmSync(dirB, { recursive: true, force: true });
    svc.applyCentralPoolSync(syncPayload(3, [
      centralAccount({ id: ACCOUNT_A, access_token: "token-a4" }),
      centralAccount({ id: ACCOUNT_B, access_token: "token-b2" }),
    ]));
    expect(fs.existsSync(dirB)).toBe(false);
    expect(credentialsToken(dirA)).toBe("token-b2");

    svc.applyCentralPoolSync(syncPayload(4, [
      centralAccount({ id: ACCOUNT_B, access_token: "token-b3" }),
    ]));
    expect(fs.existsSync(dirB)).toBe(false);
    expect(credentialsToken(dirA)).toBe("token-b3");
  });
});
