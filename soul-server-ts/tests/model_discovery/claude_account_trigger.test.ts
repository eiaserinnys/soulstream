import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import type { query } from "@anthropic-ai/claude-agent-sdk";
import { pino } from "pino";
import { expect, it, onTestFinished, vi } from "vitest";
import { ClaudeAuthService, FileClaudeAuthTokenStore } from "../../src/auth/claude_auth.js";
import { ClaudeAccountService } from "../../src/claude_accounts/index.js";
import { startNodeModelDiscovery } from "../../src/model_discovery/node_discovery.js";
import { DiscoveredModelStore } from "../../src/model_discovery/store.js";

async function setup(disabled = false) {
  const root = mkdtempSync(join(tmpdir(), "discovery-"));
  const accountsDir = join(root, "accounts");
  const logger = pino({ level: "silent" });
  const id = randomUUID();
  const email = "fixture@example.invalid";
  const usage = { five_hour: { utilization: 5 } };
  const accounts = new ClaudeAccountService({
    accountsDir, homeDir: root, fetchImpl: async () => Response.json(usage),
  });
  function credentials(dir: string) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, ".credentials.json"), JSON.stringify({
      claudeAiOauth: { accessToken: "fixture", refreshToken: "refresh", expiresAt: Date.now() + 3600000 },
    }));
  }
  function inject(enabled: boolean) {
    credentials(join(accountsDir, "profiles", id));
    writeFileSync(join(accountsDir, "accounts.json"), JSON.stringify({
      version: 1, accounts: [{ id, email, enabled, plan: null, priority: null, created_at: new Date().toISOString() }],
    }));
  }
  if (disabled) inject(false);
  const store = new DiscoveredModelStore(join(root, "models.json"), logger);
  let count = 0;
  const lookup = vi.fn(() => ({
    supportedModels: async () => [{ value: `fixture-${++count}` }],
    close() {},
  }));
  const discovery = startNodeModelDiscovery({
    store, logger, backends: ["claude"], workDirectory: root, claudeAccounts: accounts,
    claudeAuth: new ClaudeAuthService({ store: new FileClaudeAuthTokenStore(undefined) }, logger),
    claudeQuery: lookup as unknown as typeof query,
    claudeExecutablePath: undefined, codexCliPath: undefined, codexApiKey: undefined,
    antigravityCliPath: undefined, agentLogin: undefined,
  });
  onTestFinished(() => {
    discovery.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  });
  await discovery.refresh();
  async function check(n: number) {
    await setImmediate();
    await vi.waitFor(() => expect(store.models()).toEqual(n ? [{ backend: "claude", model: `fixture-${n}` }] : []));
    expect(lookup).toHaveBeenCalledTimes(n);
  }
  await check(0);
  return { store, accounts, id, email, credentials, inject, discovery, check, usage };
}

it("discovers models after first login", async () => {
  const { accounts, id, email, credentials, check } = await setup();
  const loginId = randomUUID();
  credentials(await accounts.createPendingDir(loginId));
  await accounts.registerFromPending({ loginId, id, email, plan: null });
  await check(1);
});

it("replaces existing models on relogin", async () => {
  const { accounts, id, check, store, inject } = await setup();
  await store.replace("claude", [{ backend: "claude", model: "previous" }]);
  inject(true);
  await accounts.endRelogin(id, "ok");
  await check(1);
});

it("discovers injected credentials once across usage polls", async () => {
  const { accounts, inject, check } = await setup();
  inject(true);
  await accounts.getAccountList();
  await check(1);
  await accounts.getAccountList();
  await check(1);
});

it("discovers models once across central pool revisions", async () => {
  const { accounts, id, email, check, usage } = await setup();
  const account = {
    id, email, enabled: true, plan: null, priority: 1, auth_state: "ok", relogin_reason: null,
    access_token: "fixture", expires_at: new Date(Date.now() + 3600000).toISOString(),
    usage_raw: usage, usage_fetched_at: new Date().toISOString(),
  };
  for (const revision of [1, 2]) {
    accounts.applyCentralPoolSync({ revision, receive: true, accounts: [account] });
    await check(1);
  }
});

it("discovers on enable and stops listening on close", async () => {
  const { accounts, id, discovery, check } = await setup(true);
  await accounts.updateAccount(id, { enabled: true });
  await check(1);
  discovery.close();
  await accounts.endRelogin(id, "ok");
  await check(1);
});
