import Fastify from "fastify";
import type { Viewer } from "../src/usage/account_visibility.js";
import { registerUsageSummaryRoutes } from "../src/usage/usage_summary_routes.js";
import { describe, expect, it, vi } from "vitest";

import {
  UsageSummaryService,
  type UsageSummaryBridge,
  type UsageSummaryRegistry,
  type UsageSummaryServiceOptions,
  type UsageSummarySnapshot,
} from "../src/usage/usage_summary_service.js";
import { resolvePresetAvailability } from "../src/model/model_preset_availability.js";
import { mergeClaudePoolObservations } from "../src/usage/claude_account_pool_observation.js";
import { createApp, parseOrchServerConfig } from "../src/index.js";

type BridgeCall = { node: { nodeId: string }; command: { message: { provider?: string } } };
type Blocked = { until: string; scope: "all" | "mike" };

const T0 = "2026-07-20T10:00:00.000Z";
const POOL_AGGREGATE = {
  available_count: 1,
  total_count: 1,
  best_weekly_remaining_percent: 84,
  best_weekly_resets_at: null,
  earliest_available_at: null,
};

async function openUsageStream(service: UsageSummaryService, viewer: Viewer) {
  const app = Fastify();
  let ready!: () => void;
  const subscribed = new Promise<void>(resolve => { ready = resolve; });
  let endStream!: () => void;
  let closing = false;
  registerUsageSummaryRoutes(app, {
    viewer: async () => closing ? null : viewer,
    service: {
      getSummary: () => service.getSummary(),
      collectOnce: () => service.collectOnce(),
      subscribe(listener) {
        endStream = () => listener(service.getSummary());
        const unsubscribe = service.subscribe(listener);
        ready();
        return unsubscribe;
      },
    },
  });
  const response = app.inject("/api/usage/stream").then(value => value);
  await subscribed;
  return async (): Promise<UsageSummarySnapshot[]> => {
    // The route resolves viewer permissions before writing queued frames.
    await new Promise<void>(resolve => setImmediate(resolve));
    closing = true;
    endStream();
    const { body } = await response;
    await app.close();
    return body.split("\n").filter(line => line.startsWith("data: ")).map(line => JSON.parse(line.slice(6)));
  };
}

describe("UsageSummaryService", () => {
  it("streams each runtime transition once after the initial projected snapshot", async () => {
    const service = serviceFor(fakeRegistry(["node-a"]), () => threeProviderResponse(), { now: () => new Date(T0) });
    await service.collectOnce();
    const frames = await openUsageStream(service, {
      useScope: () => ({ kind: "all" }),
      canSetUp: () => false,
    });
    const rejectAuth = (createdAt: string) => service.observeProviderExecution({
      nodeId: "node-a", eventType: "error", createdAt,
      payload: { type: "error", usage_provider: "codex", error_code: "codex_auth_required" },
    });
    const first = "2026-07-20T11:00:00.000Z";
    const second = "2026-07-20T12:00:00.000Z";
    rejectAuth(T0);
    rejectAuth("2026-07-20T10:00:01.000Z");
    service.signedIn("node-a", "codex");
    service.signedIn("node-a", "codex");
    service.observeProviderExecution(codexLimitError("five_hour", first, T0));
    service.observeProviderExecution(codexLimitError("five_hour", first, "2026-07-20T10:00:01.000Z"));
    service.observeProviderExecution(codexLimitError("five_hour", second, "2026-07-20T10:00:02.000Z"));
    const success = {
      nodeId: "node-a", eventType: "complete", createdAt: "2026-07-20T10:00:03.000Z",
      payload: { type: "complete", raw_event_type: "turn/completed", status: "completed" },
    };
    service.observeProviderExecution(success);
    service.observeProviderExecution(success);
    const values = (await frames()).map(frame => {
      const { authRequired, limitRejectedUntil } = frame.nodes[0]!.providers.codex!;
      return [authRequired ?? false, limitRejectedUntil ?? null];
    });
    expect(values).toEqual([[false, null], [true, null], [false, null], [false, first], [false, second], [false, null]]);
  });

  it("streams Claude pool rejection changes and recovery using only visible accounts", async () => {
    const nodeId = "node-a";
    const service = serviceFor(poolRegistry([nodeId]),
      () => pooledResponse(10, [poolAccount("affected"), poolAccount("other")]), { now: () => new Date(T0) });
    await service.collectOnce();
    const viewer = (accountIds: string[]): Viewer => ({
      useScope: () => ({ kind: "accounts", accountIds }),
      canSetUp: () => false,
    });
    const affected = await openUsageStream(service, viewer(["affected"]));
    const mixed = await openUsageStream(service, viewer(["affected", "other"]));
    const hidden = await openUsageStream(service, viewer(["other"]));
    const admin = await openUsageStream(service, "admin");

    const reject = (scope: string, createdAt: string) => service.observeProviderExecution({
      nodeId, eventType: "error", createdAt,
      payload: {
        type: "error", error_code: "claude_rate_limit_stop_failure", account_id: "affected",
        scope, resets_at: "2099-01-01T00:00:00.000Z", rate_limit_type: "five_hour",
      },
    });
    const recover = (scope: string, createdAt: string) => service.observeProviderExecution({
      nodeId, eventType: "result", createdAt,
      payload: { type: "result", success: true, account_id: "affected", scope },
    });
    reject("all", T0);
    reject("all", "2026-07-20T10:00:01.000Z");
    recover("all", "2026-07-20T10:00:02.000Z");
    recover("all", "2026-07-20T10:00:03.000Z");
    reject("mike", "2026-07-20T10:00:04.000Z");
    recover("mike", "2026-07-20T10:00:05.000Z");

    const claudeFrames = async (read: typeof affected) => (await read()).map(frame => frame.nodes[0]!.providers.claude!);
    const [one, both, other, all] = await Promise.all([
      claudeFrames(affected), claudeFrames(mixed), claudeFrames(hidden), claudeFrames(admin),
    ]);
    expect(one.map(row => row.pool?.available_count)).toEqual([1, 0, 1, 1, 1]);
    expect(one[3]!.scoped_pools?.mike?.available_count).toBe(0);
    expect(one[4]!.scoped_pools?.mike).toBeUndefined();
    expect(both.map(row => row.pool?.available_count)).toEqual([2, 1, 2, 2, 2]);
    expect(both[3]!.scoped_pools?.mike?.available_count).toBe(1);
    expect(other.map(row => row.pool?.available_count)).toEqual([1, 1, 1, 1, 1]);
    expect(other.every(row => row.accounts?.length === 1 && row.accounts[0]?.id === "other"
      && row.scoped_pools?.mike === undefined)).toBe(true);
    expect(all[1]!.pool?.available_count).toBe(1);
    for (const row of [...one, ...both, ...other, ...all]) expect(row).not.toHaveProperty("limitRejectedUntil");
  });

  it("masks disabled Antigravity after applying live state before the first sample", async () => {
    let enabled = true;
    const registry = { ...fakeRegistry(["node-a"]), isAntigravityEnabled: () => enabled };
    let finishSample!: (sample: ReturnType<typeof threeProviderResponse>) => void;
    const sample = new Promise<ReturnType<typeof threeProviderResponse>>(resolve => { finishSample = resolve; });
    const service = serviceFor(registry, () => sample, { now: () => new Date(T0) });
    const pending = service.collectOnce();
    const frames = await openUsageStream(service, "admin");
    const reject = (createdAt: string) => service.observeProviderExecution({
      nodeId: "node-a", eventType: "error", createdAt,
      payload: { usage_provider: "antigravity", error_code: "antigravity_auth_required" },
    });
    reject(T0);
    expect(service.getSummary().nodes[0]?.providers.antigravity?.authRequired).toBe(true);
    enabled = false;
    service.signedIn("node-a", "antigravity");
    reject("2026-07-20T10:00:01.000Z");
    expect(service.getSummary().nodes[0]?.providers.antigravity).toBeNull();
    const snapshots = await frames();
    expect(snapshots.map(frame => frame.nodes[0]?.providers.antigravity?.authRequired ?? null))
      .toEqual([null, true, null, null]);
    finishSample(threeProviderResponse());
    await pending;
    expect(service.getSummary().nodes[0]?.providers.antigravity).toBeNull();
  });

  it("preserves existing availability for an operating node with all three providers", async () => {
    const now = new Date(T0);
    const service = serviceFor(fakeRegistry(["node-a"]), () => threeProviderResponse(), { now: () => now });
    await service.collectOnce();
    for (const backend of ["claude", "codex", "antigravity"] as const) {
      expect(resolvePresetAvailability("node-a", { id: backend, label: backend, backend, available: true, usage_provider: backend }, service.getSummary(), now)).toMatchObject({ available: true, reason: null, usage_warning: false });
    }
  });

  it("fills login_supported on codex and antigravity from the node's agent_login_v1 capability only", async () => {
    const registry = fakeRegistry(["login-node", "plain-node"]);
    registry.getConnectedNode("login-node")!.capabilities = { agent_login_v1: true };
    const service = serviceFor(registry, () => threeProviderResponse());
    await service.collectOnce();

    const nodes = Object.fromEntries(service.getSummary().nodes.map((node) => [node.nodeId, node.providers]));
    expect(nodes["login-node"]?.codex?.login_supported).toBe(true);
    expect(nodes["login-node"]?.antigravity?.login_supported).toBe(true);
    expect(nodes["plain-node"]?.codex?.login_supported).toBe(false);
    expect(nodes["plain-node"]?.antigravity?.login_supported).toBe(false);
    for (const providers of Object.values(nodes)) {
      expect(providers.claude).not.toHaveProperty("login_supported");
      expect(providers.opencode_go ?? {}).not.toHaveProperty("login_supported");
    }

    registry.getConnectedNode("login-node")!.capabilities = {};
    expect(service.getSummary().nodes.find((node) => node.nodeId === "login-node")?.providers.codex?.login_supported).toBe(false);
  });

  it("keeps an error when there has never been a successful provider sample", async () => {
    const response = successResponse(10);
    Object.assign(response.data.providers.codex, providerErrorLimits());
    const service = serviceFor(fakeRegistry(["node-a"]), () => response);
    await service.collectOnce();
    expect(service.getSummary().nodes[0]?.providers.codex?.status).toBe("error");
  });

  it.each(["claude", "codex", "antigravity"] as const)("unblocks %s after login through POST /api/usage/refresh", async (provider) => {
    let loggedIn = false;
    const now = new Date(T0);
    const service = serviceFor(fakeRegistry(["node-a"]), () => {
      const response = successResponse(10, 10);
      Object.assign(response.data.providers[provider], loggedIn ? limits(10, 10, []) : { ...limits(null, null, []), status: "not_configured" });
      return response;
    }, { now: () => now });
    const app = createApp({ config: parseOrchServerConfig({ environment: "test", databaseUrl: "postgres://soulstream_test@localhost/soulstream_test", authBearerToken: "test-token" }), usageSummaryRoutes: { service } });
    const preset = { id: `${provider}-test`, label: provider, backend: provider, available: true, usage_provider: provider };
    await service.collectOnce();
    expect(resolvePresetAvailability("node-a", preset, service.getSummary(), now)).toMatchObject({ available: false, reason: "not_authenticated" });
    loggedIn = true;
    expect((await app.inject({ method: "POST", url: "/api/usage/refresh" })).statusCode).toBe(200);
    expect(resolvePresetAvailability("node-a", preset, service.getSummary(), now)).toMatchObject({ available: true, reason: null });
    await app.close();
  });

  it.each(["claude", "codex", "antigravity"] as const)("keeps %s success on errors, but applies logout, in both collection paths", async (provider) => {
    let status: "auto" | "error" | "not_configured" = "auto";
    const service = serviceFor(fakeRegistry(["node-a"]), ({ command }) => {
      const value = { ...limits(10, 10, []), status };
      if (command.message.provider) return { success: true, data: command.message.provider === provider ? value : limits(10, 10, []) };
      const response = successResponse(10, 10);
      Object.assign(response.data.providers[provider], value);
      return response;
    });
    const current = () => service.getSummary().nodes[0]?.providers[provider]?.status;
    await service.collectOnce();
    status = "error";
    await service.collectOnce();
    expect(current()).toBe("auto");
    await service.refreshNode("node-a");
    expect(current()).toBe("auto");
    status = "not_configured";
    await service.refreshNode("node-a");
    expect(current()).toBe("not_configured");
    status = "auto";
    await service.collectOnce();
    status = "not_configured";
    await service.collectOnce();
    expect(current()).toBe("not_configured");
  });

  it("preserves source observation rather than collector time and wakes after a committed collection", async () => {
    const response = successResponse(16);
    Object.assign(response.data.providers.claude, { source: "claude-api", sourceKind: "remote", observedAt: "2026-07-20T09:59:00.000Z" });
    Object.assign(response.data.providers.claude.quotas[0]!, { source: "claude-api", purpose: "execution" });
    const onCollected = vi.fn();
    const service = serviceFor(fakeRegistry(["node"]), () => response, { now: () => new Date("2026-07-20T10:00:00Z"), onCollected });
    await service.collectOnce();
    const claude = service.getSummary().nodes[0]?.providers.claude;
    expect(claude).toMatchObject({ observedAt: "2026-07-20T09:59:00.000Z", source: "claude-api", sourceKind: "remote", quotas: [{ source: "claude-api", purpose: "execution" }] });
    for (const key of ["mode", "accounts", "pool", "scoped_pools"]) expect(claude).not.toHaveProperty(key);
    expect(onCollected).toHaveBeenCalledOnce();
    expect(onCollected.mock.calls[0]?.[0].collectedAt).toBe("2026-07-20T10:00:00.000Z");
  });

  it("preserves Claude account-pool fields through parser and summary projection", async () => {
    const account = poolAccount("account-a");
    const pool = { ...POOL_AGGREGATE, best_weekly_resets_at: "2026-07-21T10:00:00.000Z" };
    const poolFields = pooledClaude([account], pool, { mike: { ...pool, best_weekly_remaining_percent: 72 } });
    const response = successResponse(16);
    Object.assign(response.data.providers.claude, poolFields);
    const service = serviceFor(poolRegistry(["node-a"]), () => response);

    await service.collectOnce();

    expect(service.getSummary().nodes[0]?.providers.claude).toMatchObject(poolFields);
  });

  it("collects pool usage per node while retaining legacy shared-provider projection", async () => {
    const registry = poolRegistry(["pool-node", "legacy-node"], ["pool-node"]);
    const service = serviceFor(registry, ({ node }) => {
      const response = successResponse(node.nodeId === "pool-node" ? 10 : 30);
      if (node.nodeId === "pool-node") Object.assign(response.data.providers.claude, pooledClaude([poolAccount("pool-account")]));
      return response;
    }, { sharedAccountGroups: [{ provider: "claude", nodeIds: ["pool-node", "legacy-node"] }] });

    await service.collectOnce();

    expect(registry.createCommand).toHaveBeenCalledTimes(2);
    expect(service.getSummary().nodes).toMatchObject([
      { nodeId: "legacy-node", providers: { claude: { weeklyRemainingPercent: 70 } } },
      { nodeId: "pool-node", providers: { claude: { weeklyRemainingPercent: 90, mode: "pool", accounts: [{ id: "pool-account" }] } } },
    ]);
    expect(service.getSummary().nodes.find((node) => node.nodeId === "legacy-node")?.providers.claude)
      .not.toHaveProperty("accounts");
  });

  it("uses the freshest observation for a same-UUID pool account without copying sibling accounts", async () => {
    const accountId = "11111111-1111-4111-8111-111111111111";
    const nullObservationId = "44444444-4444-4444-8444-444444444444";
    const localAccount = observedAccount(accountId, 30, "2026-10-28T03:00:00.000Z", { until: "2026-10-28T05:00:00.000Z", scope: "all" });
    const newerAccount = observedAccount(accountId, 85, "2026-10-28T03:30:00.000Z");
    const localOnlyAccount = poolAccount("22222222-2222-4222-8222-222222222222");
    const siblingOnlyAccount = poolAccount("33333333-3333-4333-8333-333333333333");
    const localNullObservationAccount = observedAccount(nullObservationId, 20, "2026-10-28T03:15:00.000Z", { until: "2026-10-28T06:00:00.000Z", scope: "mike" });
    const nullObservationPeerAccount = observedAccount(nullObservationId, 99, null, { until: "2026-10-28T08:00:00.000Z", scope: "mike" });
    const registry = poolRegistry(["pool-a", "pool-b", "legacy-node"], ["pool-a", "pool-b"]);
    const service = serviceFor(registry, ({ node }) => {
      const response = successResponse(0);
      if (node.nodeId !== "legacy-node") {
        Object.assign(response.data.providers.claude, pooledClaude(node.nodeId === "pool-a"
          ? [localAccount, localOnlyAccount, localNullObservationAccount]
          : [newerAccount, siblingOnlyAccount, nullObservationPeerAccount]));
      }
      return response;
    }, {
      sharedAccountGroups: [{ provider: "claude", nodeIds: ["pool-a", "pool-b", "legacy-node"] }],
      now: () => new Date("2026-10-28T04:00:00.000Z"),
    });
    await service.collectOnce();
    expect(registry.getConnectedNode("pool-b")?.capabilities)
      .toMatchObject({ claude_account_pool_v1: true });
    expect(service.getSummary().nodes.find((node) => node.nodeId === "pool-b")?.providers.claude)
      .toMatchObject({ mode: "pool", accounts: [
        { id: accountId, observed_at: newerAccount.observed_at },
        { id: siblingOnlyAccount.id },
        { id: nullObservationId, observed_at: null },
      ] });

    const summaryAccounts = service.getSummary().nodes
      .find((node) => node.nodeId === "pool-a")?.providers.claude?.accounts ?? [];
    const correlated = service.getClaudePoolAccountsForAvailability("pool-a", summaryAccounts);

    expect(correlated).toMatchObject([
      { id: accountId, usage: newerAccount.usage, observed_at: newerAccount.observed_at, blocked: localAccount.blocked },
      { id: localOnlyAccount.id },
      {
        id: nullObservationId,
        usage: localNullObservationAccount.usage,
        observed_at: localNullObservationAccount.observed_at,
        blocked: nullObservationPeerAccount.blocked,
      },
    ]);
    expect(service.getSummary().nodes.find((node) => node.nodeId === "pool-a")?.providers.claude?.accounts)
      .toMatchObject([
        { id: accountId, usage: localAccount.usage, observed_at: localAccount.observed_at, blocked: localAccount.blocked },
        { id: localOnlyAccount.id },
        { id: nullObservationId, usage: localNullObservationAccount.usage, blocked: localNullObservationAccount.blocked },
      ]);
    expect(correlated.map((account) => account.id)).not.toContain(siblingOnlyAccount.id);
    expect(correlated[2]?.peer_blocks).toEqual([
      { scope: "mike", until: "2026-10-28T08:00:00.000Z" },
    ]);
  });

  it("merges central pool accounts across every node regardless of shared account groups", async () => {
    const centralId = "11111111-1111-4111-8111-111111111111";
    const localOnlyId = "22222222-2222-4222-8222-222222222222";
    const centralLocal = { ...observedAccount(centralId, 10, "2026-10-28T03:00:00.000Z"), source: "central" as const };
    const localOnly = observedAccount(localOnlyId, 40, "2026-10-28T03:00:00.000Z");
    const centralFresh = { ...observedAccount(centralId, 90, "2026-10-28T03:30:00.000Z"), source: "central" as const };
    const sameLocalIdOnPeer = observedAccount(localOnlyId, 99, "2026-10-28T03:30:00.000Z");
    const service = serviceFor(poolRegistry(["pool-a", "pool-b"]), ({ node }) => {
      const response = successResponse(0);
      Object.assign(response.data.providers.claude, pooledClaude(node.nodeId === "pool-a"
        ? [centralLocal, localOnly]
        : [centralFresh, sameLocalIdOnPeer]));
      return response;
    }, { now: () => new Date("2026-10-28T04:00:00.000Z") });
    await service.collectOnce();

    const summaryAccounts = service.getSummary().nodes
      .find((node) => node.nodeId === "pool-a")?.providers.claude?.accounts ?? [];
    const correlated = service.getClaudePoolAccountsForAvailability("pool-a", summaryAccounts);

    expect(correlated).toMatchObject([
      { id: centralId, source: "central", usage: centralFresh.usage, observed_at: centralFresh.observed_at },
      { id: localOnlyId, usage: localOnly.usage, observed_at: localOnly.observed_at },
    ]);
    expect(correlated).toHaveLength(2);
  });

  it("retains a later Mike peer block alongside an earlier all-scope local block", () => {
    const accountId = "11111111-1111-4111-8111-111111111111";
    const local = { ...poolAccount(accountId), blocked: { scope: "all" as const, until: "2026-10-28T05:00:00.000Z" } };
    const peer = { ...poolAccount(accountId), blocked: { scope: "mike" as const, until: "2026-10-28T07:00:00.000Z" } };

    expect(mergeClaudePoolObservations([local], [[peer]])[0]).toMatchObject({
      blocked: { scope: "mike", until: "2026-10-28T07:00:00.000Z" },
      peer_blocks: [{ scope: "mike", until: "2026-10-28T07:00:00.000Z" }],
    });
  });

  it("refreshes the target node providers and publishes the exact GET snapshot", async () => {
    const registry = poolRegistry(["node-a", "node-b"], ["node-a"]);
    let refreshedAccounts = [poolAccount("account-a")];
    const onCollected = vi.fn();
    const service = serviceFor(registry, ({ node, command }) => {
      if (command.message.provider === "claude") {
        const response = providerSuccessResponse("claude", 10);
        Object.assign(response.data, pooledClaude(refreshedAccounts));
        return response;
      }
      if (command.message.provider) return providerSuccessResponse(command.message.provider, 80);
      return successResponse(node.nodeId === "node-a" ? 20 : 40);
    }, { onCollected, now: () => new Date("2026-10-28T04:00:00.000Z") });
    await service.collectOnce();
    const published: unknown[] = [];
    const unsubscribe = service.subscribe((snapshot) => published.push(snapshot));
    refreshedAccounts = [poolAccount("account-b")];

    const returned = await service.refreshNode("node-a");
    const providersOf = (nodeId: string) => returned.nodes.find((node) => node.nodeId === nodeId)?.providers;

    expect(returned).toEqual(service.getSummary());
    expect(providersOf("node-a")?.claude).toMatchObject({ mode: "pool", accounts: [{ id: "account-b" }] });
    expect(providersOf("node-a")?.codex).toMatchObject({ weeklyRemainingPercent: 20 });
    expect(providersOf("node-b")?.claude).toMatchObject({ weeklyRemainingPercent: 60 });
    expect(published).toEqual([returned]);
    expect(onCollected).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it("marks cached usage stale and notifies subscribers when a refresh fails", async () => {
    let failRefresh = false;
    const onCollected = vi.fn();
    const { service, setNow } = clocked(poolRegistry(["node-a"]), ({ command }) => {
      if (failRefresh && command.message.provider === "claude") throw new Error("provider unavailable");
      return command.message.provider === "claude"
        ? providerSuccessResponse("claude", 16)
        : pooledResponse(16, [poolAccount("account-a")]);
    }, "2026-10-28T04:00:00.000Z", { onCollected });
    await service.collectOnce();
    const published: UsageSummarySnapshot[] = [];
    const unsubscribe = service.subscribe((snapshot) => published.push(snapshot));
    failRefresh = true;
    setNow("2026-10-28T04:11:00.000Z");

    await expect(service.refreshNode("node-a")).rejects.toThrow("provider unavailable");

    expect(service.getSummary().nodes[0]).toMatchObject({
      fetchedAt: "2026-10-28T04:00:00.000Z",
      stale: true,
      staleSince: "2026-10-28T04:10:46.000Z",
      providers: { claude: { mode: "pool", accounts: [{ id: "account-a" }] } },
    });
    expect(published).toHaveLength(1);
    expect(published[0]?.nodes[0]?.stale).toBe(true);
    expect(onCollected).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it("hides cached pool fields as soon as a connected node stops advertising pool capability", async () => {
    const registry = poolRegistry(["node-a"]);
    const response = pooledResponse(16, [poolAccount("account-a")]);
    const service = serviceFor(registry, () => response);
    await service.collectOnce();
    const pooled = service.getSummary().nodes[0]?.providers.claude;
    expect(pooled?.mode).toBe("pool");

    registry.getConnectedNode("node-a")!.capabilities = {};
    const legacy = service.getSummary().nodes[0]?.providers.claude;

    expect(legacy).toEqual({
      status: "auto",
      source: null,
      sourceKind: "unknown",
      observedAt: null,
      planType: null,
      weeklyRemainingPercent: 84,
      weeklyResetAt: 1_753_100_000,
      shortRemainingPercent: 70,
      shortResetAt: 1_753_000_000,
      quotas: [{
        source: null,
        purpose: "other",
        id: "claude:weekly_scoped:mike",
        label: "mike",
        window: "weekly_scoped",
        model: "mike",
        remainingPercent: 84,
        resetAt: 1_753_100_000,
        usedPercent: null,
        unit: null,
        used: null,
        remaining: null,
        limit: null,
      }],
      stale: false,
      fetchedAt: expect.any(String),
    });
    for (const key of ["mode", "accounts", "pool", "scoped_pools"]) expect(legacy).not.toHaveProperty(key);
  });

  it("shares durable rejection memory by configured provider account across collections", async () => {
    const service = serviceFor(fakeRegistry(["node-a", "node-b"]), () => successResponse(16), {
      sharedAccountGroups: [{ provider: "codex", nodeIds: ["node-b", "node-a"] }],
      now: () => new Date(T0),
    });

    service.observeProviderExecution(codexLimitError("five_hour", "2026-07-20T11:00:00.000Z", "2026-07-20T09:59:00.000Z"));
    const rejection = service.getLimitRejection("node-b", "codex");
    expect(rejection).toMatchObject({
      rejectedUntil: "2026-07-20T11:00:00.000Z",
      observedAt: "2026-07-20T09:59:00.000Z",
    });

    await service.collectOnce();

    expect(service.getLimitRejection("node-a", "codex")).toEqual(rejection);
    expect(service.getLimitRejection("node-b", "codex")).toEqual(rejection);
  });

  it.each([
    { outcome: "clears", resetAt: "2026-07-27T10:00:00.000Z", remainingPercent: 100, kept: false },
    { outcome: "keeps", resetAt: "2026-07-23T10:00:01.000Z", remainingPercent: 0, kept: true },
  ])("$outcome a Codex rejection after observing the seven-day window", async ({ resetAt, remainingPercent, kept }) => {
    const response = successResponse(10);
    Object.assign(response.data.providers.codex, {
      ...limits(100 - remainingPercent, null, [{
        id: "codex:seven_day",
        label: "seven_day",
        window: "seven_day",
        model: null,
        remainingPercent,
        resetAt: Date.parse(resetAt) / 1_000,
      }]),
      observedAt: "2026-07-20T11:00:00.000Z",
    });
    const service = serviceFor(fakeRegistry(["node-a"]), () => response, { now: () => new Date("2026-07-20T11:00:00.000Z") });
    service.observeProviderExecution(codexLimitError("seven_day", "2026-07-23T10:00:00.000Z", "2026-07-20T10:00:00.000Z"));
    const rejection = service.getLimitRejection("node-a", "codex");
    expect(rejection).not.toBeNull();

    await service.collectOnce();

    expect(service.getLimitRejection("node-a", "codex")).toEqual(kept ? rejection : null);
  });

  it("fans out to connected nodes in parallel and projects remaining percentages", async () => {
    const pending = new Map<string, (value: unknown) => void>();
    const registry = fakeRegistry(["node-b", "node-a"]);
    const bridge = {
      sendPendingCommand: vi.fn(async ({ node }: BridgeCall) =>
        await new Promise((resolve) => pending.set(node.nodeId, resolve))),
    } as unknown as UsageSummaryBridge;
    const service = new UsageSummaryService({ registry, bridge, pollIntervalMs: 300_000, sharedAccountGroups: [], now: () => new Date(T0) });

    const collection = service.collectOnce();
    await Promise.resolve();
    expect(bridge.sendPendingCommand).toHaveBeenCalledTimes(2);

    pending.get("node-a")?.(successResponse(16));
    pending.get("node-b")?.(successResponse(20));
    await collection;

    expect(service.getSummary()).toMatchObject({
      collectedAt: T0,
      nodes: [
        {
          nodeId: "node-a",
          fetchedAt: T0,
          stale: false,
          staleSince: null,
          providers: {
            claude: {
              weeklyRemainingPercent: 84,
              shortRemainingPercent: 70,
              quotas: [{ model: "mike", remainingPercent: 84 }],
            },
            codex: { weeklyRemainingPercent: 20 },
          },
        },
        { nodeId: "node-b", stale: false },
      ],
    });
    expectUsageQuery(registry, "node-a");
  });

  it("preserves the last success and marks only failed nodes stale", async () => {
    let failNodeA = false;
    const { service, setNow } = clocked(fakeRegistry(["node-a", "node-b"]), ({ node }) => {
      if (node.nodeId === "node-a" && failNodeA) throw new Error("timeout");
      return successResponse(node.nodeId === "node-a" ? 16 : 30);
    });

    await service.collectOnce();
    failNodeA = true;
    setNow("2026-07-20T10:05:00.000Z");
    await service.collectOnce();

    expect(service.getSummary().nodes).toMatchObject([
      { nodeId: "node-a", fetchedAt: T0, stale: false, staleSince: null, providers: { claude: { weeklyRemainingPercent: 84 } } },
      { nodeId: "node-b", fetchedAt: "2026-07-20T10:05:00.000Z", stale: false, staleSince: null },
    ]);

    setNow("2026-07-20T10:11:00.000Z");
    await service.collectOnce();

    expect(service.getSummary().nodes).toMatchObject([
      { nodeId: "node-a", fetchedAt: T0, stale: true, staleSince: "2026-07-20T10:10:46.000Z", providers: { claude: { weeklyRemainingPercent: 84 } } },
      { nodeId: "node-b", fetchedAt: "2026-07-20T10:11:00.000Z", stale: false, staleSince: null },
    ]);
  });

  it.each([
    { name: "stays fresh within staleAfterMs after a failed cycle", at: "2026-07-20T10:05:00.000Z", stale: false, staleSince: null },
    { name: "marks only the provider stale past staleAfterMs and derives staleSince from its fetchedAt", at: "2026-07-20T10:11:00.000Z", stale: true, staleSince: "2026-07-20T10:10:46.000Z" },
  ])("keeps the last Claude value when its query throws and $name", async ({ at, stale, staleSince }) => {
    let failClaude = false;
    const registry = fakeRegistry(["node-a"]);
    registry.getConnectedNode("node-a")!.supportedBackends = ["claude", "codex"];
    const { service, setNow } = clocked(registry, ({ command }) => {
      if (failClaude && command.message.provider === "claude") throw new Error("timeout");
      return providerSuccessResponse(command.message.provider!, command.message.provider === "claude" ? 16 : 20);
    });

    await service.collectOnce();
    failClaude = true;
    setNow(at);
    await service.collectOnce();

    expect(service.getSummary().nodes[0]).toMatchObject({
      fetchedAt: T0,
      stale,
      staleSince,
      providers: {
        claude: { weeklyRemainingPercent: 84, stale, fetchedAt: T0 },
        codex: { weeklyRemainingPercent: 80, stale: false, fetchedAt: at },
      },
    });
  });

  it("keeps the last successful value and freshness when a fulfilled snapshot reports provider status error", async () => {
    let failClaude = false;
    const onWarning = vi.fn();
    const { service, setNow } = clocked(fakeRegistry(["node-a"]), () => claudeStatusErrorResponse(failClaude), T0, { onWarning });

    await service.collectOnce();
    failClaude = true;
    setNow("2026-07-20T10:05:00.000Z");
    await service.collectOnce();

    const summary = service.getSummary();
    expect(summary.nodes[0]).toMatchObject({
      fetchedAt: T0,
      stale: false,
      staleSince: null,
      providers: {
        claude: { status: "auto", weeklyRemainingPercent: 84, stale: false, fetchedAt: T0 },
        codex: { status: "auto", weeklyRemainingPercent: 20, stale: false, fetchedAt: "2026-07-20T10:05:00.000Z" },
      },
    });
    expect(onWarning).toHaveBeenCalledTimes(1);
    expect(onWarning.mock.calls[0]?.[0])
      .toBe("Usage summary collection failed for node node-a (claude: status error)");
    const availability = resolvePresetAvailability(
      "node-a",
      { id: "claude-tango", label: "Sonnet", backend: "claude", available: true, usage_provider: "claude" },
      summary,
      new Date("2026-07-20T10:05:00.000Z"),
    );
    expect(availability).toMatchObject({ available: true, reason: null, usage_warning: false });
  });

  it("marks only the provider stale when its status errors persist past staleAfterMs", async () => {
    let failClaude = false;
    const { service, setNow } = clocked(fakeRegistry(["node-a"]), () => claudeStatusErrorResponse(failClaude));

    await service.collectOnce();
    failClaude = true;
    setNow("2026-07-20T10:05:00.000Z");
    await service.collectOnce();
    setNow("2026-07-20T10:11:00.000Z");
    await service.collectOnce();

    expect(service.getSummary().nodes[0]).toMatchObject({
      stale: true,
      staleSince: "2026-07-20T10:10:46.000Z",
      providers: {
        claude: { weeklyRemainingPercent: 84, stale: true, fetchedAt: T0 },
        codex: { weeklyRemainingPercent: 20, stale: false, fetchedAt: "2026-07-20T10:11:00.000Z" },
      },
    });
  });

  it("keeps the previous Claude value when a manual refresh receives a status error", async () => {
    let failRefresh = false;
    const { service, setNow } = clocked(fakeRegistry(["node-a"]), ({ command }) => {
      if (command.message.provider === "claude") {
        return failRefresh
          ? { type: "provider_usage_result", success: true, data: providerErrorLimits(), provider: "claude" }
          : providerSuccessResponse("claude", 16);
      }
      if (command.message.provider) return providerSuccessResponse(command.message.provider, 80);
      return successResponse(16);
    });

    await service.collectOnce();
    failRefresh = true;
    setNow("2026-07-20T10:05:00.000Z");

    const summary = await service.refreshNode("node-a");

    expect(summary.nodes[0]).toMatchObject({
      fetchedAt: T0,
      stale: false,
      staleSince: null,
      providers: {
        claude: {
          status: "auto",
          weeklyRemainingPercent: 84,
          quotas: [expect.objectContaining({ id: "claude:weekly_scoped:mike", remainingPercent: 84 })],
          stale: false,
          fetchedAt: T0,
        },
      },
    });
  });

  it("represents a first-cycle failure without inventing provider data", async () => {
    const service = serviceFor(fakeRegistry(["node-a"]), () => { throw new Error("offline"); }, { now: () => new Date(T0) });

    expect(service.getSummary()).toMatchObject({ collectedAt: null, nodes: [] });
    await service.collectOnce();
    const errorProvider = {
      status: "error",
      source: null,
      sourceKind: "unknown",
      observedAt: null,
      planType: null,
      weeklyRemainingPercent: null,
      weeklyResetAt: null,
      shortRemainingPercent: null,
      shortResetAt: null,
      quotas: [],
      stale: true,
      fetchedAt: null,
    };
    expect(service.getSummary().nodes).toEqual([
      {
        nodeId: "node-a",
        fetchedAt: null,
        stale: true,
        staleSince: T0,
        providers: {
          claude: errorProvider,
          codex: { ...errorProvider, login_supported: false },
          antigravity: { ...errorProvider, login_supported: false },
          opencode_go: { ...errorProvider, status: "not_configured", stale: false, fetchedAt: T0 },
        },
      },
    ]);
  });

  it("requests OpenCode Go only from nodes that advertise the preset and keeps the snapshot command count", async () => {
    const registry = fakeRegistry(["go-node", "plain-node"]);
    registry.getConnectedNode("go-node")!.modelPresets = [
      {
        id: "deepseek-uniform-4.1",
        label: "DeepSeek - Flash 4.1",
        backend: "claude",
        available: true,
        usage_provider: "opencode_go",
      },
    ];
    registry.getConnectedNode("plain-node")!.modelPresets = [];
    const goLimits = {
      status: "auto",
      source: "https://opencode.ai/inference/go/v1/usage",
      sourceKind: "remote",
      observedAt: "2026-07-20T09:59:00.000Z",
      weeklyUsedPercent: 18,
      weeklyResetAt: 1_800_000_000,
      shortUsedPercent: 2,
      shortResetAt: 1_799_000_000,
      quotas: [
        { id: "opencode_go:rolling", label: "5시간", window: "5h", model: null, remainingPercent: 98, resetAt: 1_799_000_000 },
        { id: "opencode_go:weekly", label: "7일", window: "7d", model: null, remainingPercent: 82, resetAt: 1_800_000_000 },
        { id: "opencode_go:monthly", label: "월", window: "monthly", model: null, remainingPercent: 91, resetAt: 1_810_000_000 },
      ],
    };
    const service = serviceFor(registry, ({ node, command }) => {
      const provider = command.message.provider;
      if (provider !== undefined) throw new Error(`unexpected provider query: ${provider}`);
      const response = successResponse(10, 20);
      if (node.nodeId === "go-node") Object.assign(response.data.providers, { opencode_go: goLimits });
      return response;
    }, { now: () => new Date(T0) });

    await service.collectOnce();

    expect(registry.createCommand).toHaveBeenCalledTimes(2);
    expect((registry.createCommand as unknown as { mock: { calls: unknown[][] } }).mock.calls
      .map(([, payload]) => payload)).toEqual([
      { type: "provider_usage_get" },
      { type: "provider_usage_get" },
    ]);
    const nodes = service.getSummary().nodes;
    expect(nodes[0]).toMatchObject({
      nodeId: "go-node",
      providers: { opencode_go: { weeklyRemainingPercent: 82 } },
    });
    expect(nodes[0]?.providers.opencode_go?.quotas.map((quota) => quota.id))
      .toEqual(["opencode_go:rolling", "opencode_go:weekly", "opencode_go:monthly"]);
    expect(nodes[1]).toMatchObject({
      nodeId: "plain-node",
      providers: { opencode_go: { status: "not_configured", weeklyRemainingPercent: null, quotas: [] } },
    });
  });

  it("starts immediately and repeats at the configured interval", async () => {
    vi.useFakeTimers();
    try {
      const registry = fakeRegistry([]);
      const service = serviceFor(registry, () => undefined);

      service.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(registry.listConnectedNodes).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(299_999);
      expect(registry.listConnectedNodes).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(registry.listConnectedNodes).toHaveBeenCalledTimes(2);
      await service.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("queries shared providers once and copies their limits to connected group members", async () => {
    const registry = fakeRegistry(["node-c", "node-b", "node-a"]);
    const usedPercentByQuery: Readonly<Record<string, number>> = {
      "node-a:claude": 40,
      "node-b:antigravity": 50,
    };
    const service = serviceFor(registry, ({ node, command }) => {
      const provider = command.message.provider;
      if (provider === undefined) return successResponse(10, 20);
      const usedPercent = usedPercentByQuery[`${node.nodeId}:${provider}`];
      if (usedPercent === undefined) throw new Error("unexpected provider query");
      return providerSuccessResponse(provider, usedPercent);
    }, {
      sharedAccountGroups: [
        { provider: "claude", nodeIds: ["node-c", "node-b"] },
        { provider: "codex", nodeIds: ["node-c", "node-b", "node-a"] },
        { provider: "antigravity", nodeIds: ["node-c", "node-a"] },
      ],
      now: () => new Date(T0),
    });

    await service.collectOnce();

    expect(registry.createCommand).toHaveBeenCalledTimes(3);
    expectUsageQuery(registry, "node-c");
    expectUsageQuery(registry, "node-a", "claude");
    expectUsageQuery(registry, "node-b", "antigravity");
    expect(service.getSummary().nodes).toMatchObject([
      {
        nodeId: "node-a",
        providers: {
          claude: { weeklyRemainingPercent: 60 },
          codex: { weeklyRemainingPercent: 80 },
          antigravity: { status: "not_configured", weeklyRemainingPercent: null },
        },
      },
      {
        nodeId: "node-b",
        providers: {
          claude: { weeklyRemainingPercent: 90 },
          codex: { weeklyRemainingPercent: 80 },
          antigravity: { weeklyRemainingPercent: 50 },
        },
      },
      {
        nodeId: "node-c",
        providers: {
          claude: { weeklyRemainingPercent: 90 },
          codex: { weeklyRemainingPercent: 80 },
          antigravity: { status: "not_configured", weeklyRemainingPercent: null },
        },
      },
    ]);
  });

  it("uses the first connected member in configured order as the shared representative", async () => {
    const registry = fakeRegistry(["node-a", "node-z"]);
    const service = serviceFor(registry, () => successResponse(10, 20), {
      sharedAccountGroups: (["claude", "codex", "antigravity"] as const).map((provider) => ({ provider, nodeIds: ["node-z", "node-a"] })),
      now: () => new Date(T0),
    });

    await service.collectOnce();

    expect(registry.createCommand).toHaveBeenCalledTimes(1);
    expectUsageQuery(registry, "node-z");
  });

  it("keeps every member stale when the shared representative query fails", async () => {
    let failRepresentative = false;
    const registry = fakeRegistry(["node-b", "node-a"]);
    const { service, setNow } = clocked(registry, ({ node, command }) => {
      if (node.nodeId === "node-a" && failRepresentative) throw new Error("timeout");
      const provider = command.message.provider;
      return provider === undefined
        ? successResponse(10, 20)
        : providerSuccessResponse(provider, provider === "claude" ? 40 : 50);
    }, T0, { sharedAccountGroups: [{ provider: "codex", nodeIds: ["node-a", "node-b"] }] });

    await service.collectOnce();
    failRepresentative = true;
    setNow("2026-07-20T10:05:00.000Z");
    await service.collectOnce();

    expect(service.getSummary().nodes).toMatchObject([
      { nodeId: "node-a", fetchedAt: T0, stale: false, staleSince: null, providers: { codex: { weeklyRemainingPercent: 80 } } },
      {
        nodeId: "node-b",
        fetchedAt: T0,
        stale: false,
        staleSince: null,
        providers: {
          claude: { fetchedAt: "2026-07-20T10:05:00.000Z", stale: false },
          codex: { weeklyRemainingPercent: 80, fetchedAt: T0, stale: false },
          antigravity: { fetchedAt: "2026-07-20T10:05:00.000Z", stale: false },
        },
      },
    ]);

    setNow("2026-07-20T10:11:00.000Z");
    await service.collectOnce();

    expect(service.getSummary().nodes).toMatchObject([
      {
        nodeId: "node-a",
        fetchedAt: T0,
        stale: true,
        staleSince: "2026-07-20T10:10:46.000Z",
        providers: { codex: { weeklyRemainingPercent: 80, stale: true } },
      },
      {
        nodeId: "node-b",
        fetchedAt: T0,
        stale: true,
        staleSince: "2026-07-20T10:10:46.000Z",
        providers: {
          claude: { fetchedAt: "2026-07-20T10:11:00.000Z", stale: false },
          codex: { weeklyRemainingPercent: 80, stale: true },
        },
      },
    ]);
    expect(registry.createCommand).not.toHaveBeenCalledWith(
      "node-b",
      expect.objectContaining({ provider: "codex" }),
      expect.anything(),
    );
  });

  it("marks a disconnected node stale immediately and clears the mark on reconnect", async () => {
    const connected = (connectionId: string) => ({
      nodeId: "node-a",
      connectionId,
      connected: true,
      supportedBackends: ["claude", "codex", "antigravity"],
    });
    const nodes = new Map([["node-a", connected("connection-node-a")]]);
    const { service, setNow } = clocked(registryOver(nodes), () => successResponse(16));

    await service.collectOnce();
    nodes.delete("node-a");
    setNow("2026-07-20T10:05:00.000Z");
    await service.collectOnce();

    expect(service.getSummary().nodes[0]).toMatchObject({
      fetchedAt: T0,
      stale: true,
      staleSince: "2026-07-20T10:05:00.000Z",
      providers: {
        claude: { weeklyRemainingPercent: 84, stale: true },
        codex: { weeklyRemainingPercent: 20, stale: true },
      },
    });

    nodes.set("node-a", connected("connection-node-a-2"));
    setNow("2026-07-20T10:06:00.000Z");
    await service.collectOnce();

    expect(service.getSummary().nodes[0]).toMatchObject({
      fetchedAt: "2026-07-20T10:06:00.000Z",
      stale: false,
      staleSince: null,
    });
  });
});

function serviceFor(
  registry: UsageSummaryRegistry,
  send: (call: BridgeCall) => unknown,
  options: Partial<UsageSummaryServiceOptions> = {},
): UsageSummaryService {
  return new UsageSummaryService({
    registry,
    bridge: { sendPendingCommand: vi.fn(async (call: BridgeCall) => send(call)) } as unknown as UsageSummaryBridge,
    pollIntervalMs: 300_000,
    sharedAccountGroups: [],
    ...options,
  });
}

function clocked(
  registry: UsageSummaryRegistry,
  send: (call: BridgeCall) => unknown,
  startIso = T0,
  options: Partial<UsageSummaryServiceOptions> = {},
) {
  let now = new Date(startIso);
  const service = serviceFor(registry, send, { now: () => now, ...options });
  return { service, setNow: (iso: string) => { now = new Date(iso); } };
}

function expectUsageQuery(registry: UsageSummaryRegistry, nodeId: string, provider?: string): void {
  expect(registry.createCommand).toHaveBeenCalledWith(
    nodeId,
    provider === undefined ? { type: "provider_usage_get" } : { type: "provider_usage_get", provider },
    { timeoutMs: 46_000 },
  );
}

function codexLimitError(rateLimitType: string, resetsAt: string, createdAt: string) {
  return {
    nodeId: "node-a",
    eventType: "error",
    payload: { type: "error", error_code: "codex_usage_limit_exceeded", rate_limit_type: rateLimitType, resets_at: resetsAt },
    createdAt,
  };
}

function claudeStatusErrorResponse(failClaude: boolean) {
  const response = successResponse(16);
  if (!failClaude) return response;
  return { ...response, data: { providers: { ...response.data.providers, claude: providerErrorLimits() } } };
}

function registryOver(nodes: Map<string, { nodeId: string; connectionId: string; connected: boolean; supportedBackends: string[] }>): UsageSummaryRegistry {
  return {
    listConnectedNodes: vi.fn(() => [...nodes.values()]),
    getConnectedNode: vi.fn((nodeId: string) => nodes.get(nodeId)),
    createCommand: fakeCreateCommand(),
  } as unknown as UsageSummaryRegistry;
}

function fakeRegistry(nodeIds: readonly string[]): UsageSummaryRegistry {
  return registryOver(new Map(nodeIds.map((nodeId) => [nodeId, {
    nodeId,
    connectionId: `connection-${nodeId}`,
    connected: true,
    supportedBackends: ["claude", "codex", "antigravity"],
  }])));
}

function poolRegistry(nodeIds: readonly string[], poolNodeIds: readonly string[] = nodeIds): UsageSummaryRegistry {
  const registry = fakeRegistry(nodeIds);
  for (const nodeId of poolNodeIds) registry.getConnectedNode(nodeId)!.capabilities = { claude_account_pool_v1: true };
  return registry;
}

function fakeCreateCommand() {
  return vi.fn((nodeId: string, payload: { type: string }, options?: { timeoutMs?: number }) => ({
    fireAndForget: false,
    requestId: `request-${nodeId}`,
    commandType: payload.type,
    message: { ...payload, requestId: `request-${nodeId}` },
    result: Promise.resolve({ type: "provider_usage_result" }),
    createdAtMs: 0,
    expiresAtMs: options?.timeoutMs ?? 0,
    timeoutMs: options?.timeoutMs ?? 0,
  }));
}

function successResponse(
  claudeWeeklyUsedPercent: number,
  codexWeeklyUsedPercent = 80,
) {
  return {
    type: "provider_usage_result",
    success: true,
    data: {
      generatedAt: "2026-07-20T09:59:59.000Z",
      providers: {
        claude: limits(claudeWeeklyUsedPercent, 30, [{
          id: "claude:weekly_scoped:mike",
          label: "mike",
          window: "weekly_scoped",
          model: "mike",
          remainingPercent: 84,
          resetAt: 1_753_100_000,
        }]),
        codex: limits(codexWeeklyUsedPercent, null, []),
        antigravity: { status: "not_configured", weeklyUsedPercent: null, weeklyResetAt: null, shortUsedPercent: null, shortResetAt: null, quotas: [] },
      },
    },
  };
}

function threeProviderResponse() {
  const response = successResponse(10, 10);
  Object.assign(response.data.providers.antigravity, limits(10, 10, []));
  return response;
}

function pooledResponse(claudeWeeklyUsedPercent: number, accounts: readonly unknown[]) {
  const response = successResponse(claudeWeeklyUsedPercent);
  Object.assign(response.data.providers.claude, pooledClaude(accounts, POOL_AGGREGATE, { mike: POOL_AGGREGATE }));
  return response;
}

function pooledClaude(accounts: readonly unknown[], pool: unknown = null, scopedPools: unknown = {}) {
  return { mode: "pool", accounts, pool, scoped_pools: scopedPools };
}

function poolAccount(id: string) {
  return {
    id,
    email: `${id}@example.com`,
    plan: null,
    enabled: true,
    priority: null,
    auth_state: "ok",
    usage: { five_hour: null, seven_day: null, scoped: [] },
    observed_at: null,
    blocked: null,
    active_sessions: 0,
  } as const;
}

function observedAccount(id: string, fiveHourUsedPercent: number, observedAt: string | null, blocked: Blocked | null = null) {
  return {
    ...poolAccount(id),
    usage: { five_hour: { used_percent: fiveHourUsedPercent, resets_at: null }, seven_day: null, scoped: [] },
    observed_at: observedAt,
    blocked,
  };
}

function providerSuccessResponse(provider: string, weeklyUsedPercent: number) {
  return {
    type: "provider_usage_result",
    success: true,
    data: limits(weeklyUsedPercent, null, []),
    provider,
  };
}

function limits(
  weeklyUsedPercent: number | null,
  shortUsedPercent: number | null,
  quotas: readonly Record<string, unknown>[],
) {
  return {
    status: "auto",
    weeklyUsedPercent,
    weeklyResetAt: 1_753_100_000,
    shortUsedPercent,
    shortResetAt: 1_753_000_000,
    quotas,
  };
}

function providerErrorLimits() {
  return {
    status: "error",
    weeklyUsedPercent: null,
    weeklyResetAt: null,
    shortUsedPercent: null,
    shortResetAt: null,
    quotas: [],
  };
}

it("projects Antigravity and fills only its absence in full snapshots", async () => {
  // Preserve compatibility when a full snapshot omits the added provider.
  const { antigravity: _antigravity, ...legacyProviders } = successResponse(16).data.providers;
  let response: unknown = { ...successResponse(16), data: { providers: legacyProviders } };
  const service = serviceFor(fakeRegistry(["node-a"]), () => response);
  await service.collectOnce();
  expect(service.getSummary().nodes[0]?.providers.antigravity).toMatchObject({ status: "not_configured", quotas: [] });
  response = { ...successResponse(16), data: { providers: { ...successResponse(16).data.providers, antigravity: limits(10, 20, [{ id: "antigravity:gemini:weekly", label: "7일", window: "7d", model: null, remainingPercent: 90, resetAt: 1_753_100_000 }]) } } };
  await service.collectOnce();
  expect(service.getSummary().nodes[0]?.providers.antigravity).toMatchObject({ status: "auto", weeklyRemainingPercent: 90, shortRemainingPercent: 80, quotas: [{ window: "7d", model: null }] });
  expect(service.getSummary().nodes[0]?.stale).toBe(false);
});

it.each([false, true])("keeps existing usage fresh without requesting an unadvertised Antigravity backend (shared account: %s)", async (shared) => {
  const registry = fakeRegistry(["node-a", "node-b"]);
  registry.getConnectedNode("node-b")!.supportedBackends = ["claude", "codex", "gemini"];
  const onWarning = vi.fn();
  const service = serviceFor(registry, ({ node, command }) => {
    const provider = command.message.provider;
    if (node.nodeId === "node-b" && provider === "antigravity") {
      return { success: false, error: "provider must be one of: claude, codex, gemini" };
    }
    return provider === undefined
      ? successResponse(10, 20)
      : providerSuccessResponse(provider, provider === "claude" ? 10 : provider === "codex" ? 20 : 30);
  }, { sharedAccountGroups: shared ? [{ provider: "codex", nodeIds: ["node-a", "node-b"] }] : [], onWarning });

  await service.collectOnce();

  expect(registry.createCommand).not.toHaveBeenCalledWith("node-b", expect.objectContaining({ provider: "antigravity" }), expect.anything());
  expect(service.getSummary().nodes.find((node) => node.nodeId === "node-b")).toMatchObject({
    stale: false, staleSince: null,
    providers: {
      claude: { status: "auto", weeklyRemainingPercent: 90 },
      codex: { status: "auto", weeklyRemainingPercent: 80 },
      antigravity: { status: "not_configured", quotas: [] },
    },
  });
  expect(onWarning).not.toHaveBeenCalled();
});

it("preserves collection errors from an advertised Antigravity backend", async () => {
  const service = serviceFor(fakeRegistry(["node-a", "node-b"]), ({ command }) => {
    const provider = command.message.provider;
    if (provider === "antigravity") return { success: true, data: { ...limits(null, null, []), status: "error" } };
    return provider === undefined ? successResponse(10, 20) : providerSuccessResponse(provider, 10);
  }, { sharedAccountGroups: [{ provider: "codex", nodeIds: ["node-a", "node-b"] }] });
  await service.collectOnce();
  expect(service.getSummary().nodes.find((node) => node.nodeId === "node-b")?.providers.antigravity).toMatchObject({ status: "error", quotas: [] });
});

it("ignores the legacy Gemini key at the snapshot boundary even when it is malformed", async () => {
  const response = successResponse(16);
  const service = serviceFor(fakeRegistry(["node-a"]), () => ({ ...response, data: { providers: { ...response.data.providers, gemini: "retired" } } }));
  await service.collectOnce();
  const node = service.getSummary().nodes[0]!;
  expect(node.stale).toBe(false);
  expect(Object.keys(node.providers)).toEqual(["claude", "codex", "antigravity", "opencode_go"]);
});

it("requests only Claude and Codex from a worker that does not advertise Antigravity", async () => {
  const registry = fakeRegistry(["legacy"]);
  registry.getConnectedNode("legacy")!.supportedBackends = ["claude", "codex"];
  const service = serviceFor(registry, ({ command }) => providerSuccessResponse(command.message.provider!, 20));
  await service.collectOnce();
  expect((registry.createCommand as ReturnType<typeof vi.fn>).mock.calls.map((call) => call[1].provider)).toEqual(["claude", "codex"]);
});

describe("node-local sign-in failures", () => {
  const preset = { id: "codex", label: "Codex", backend: "codex", available: true, usage_provider: "codex" } as const;
  it.each(["refresh", "collect"])("keeps a good sample on timeout but replaces it on refusal via %s", async path => {
    let failure = "";
    const service = serviceFor(fakeRegistry(["a", "b"]), ({ node, command }) => {
      const value = node.nodeId === "a" && failure
        ? { ...providerErrorLimits(), unavailable: failure === "refused" }
        : limits(10, 10, []);
      if (command.message.provider) return { success: true, data: command.message.provider === "codex" ? value : limits(10, 10, []) };
      const response = successResponse(10, 10);
      Object.assign(response.data.providers.codex, value);
      return response;
    }, { now: () => new Date(T0), sharedAccountGroups: [{ provider: "codex", nodeIds: ["a", "b"] }] });
    const poll = () => path === "refresh" ? service.refreshNode("a") : service.collectOnce();
    const availability = (node: string) => resolvePresetAvailability(node, preset, service.getSummary(), new Date(T0));
    await service.collectOnce();
    failure = "timeout";
    await poll();
    expect(service.getSummary().nodes.find(n => n.nodeId === "a")?.providers.codex?.status).toBe("auto");
    failure = "refused";
    await poll();
    expect(availability("a")).toMatchObject({ available: false, reason: "not_authenticated" });
    expect(availability("b").available).toBe(true);
    await service.collectOnce();
    expect(availability("a").available).toBe(false);
    expect(availability("b").available).toBe(true);
  });

  it("requires changed credentials, sign-in, or a later attributed success and never shares the gate", async () => {
    let fingerprint = "one";
    const service = serviceFor(fakeRegistry(["a", "b"]), ({ node, command }) => {
      const value = { ...limits(10, 10, []), credentialFingerprint: node.nodeId === "a" ? fingerprint : "peer" };
      if (command.message.provider) return { success: true, data: value };
      const response = successResponse(10, 10);
      Object.assign(response.data.providers.codex, value);
      return response;
    }, { sharedAccountGroups: [{ provider: "codex", nodeIds: ["a", "b"] }] });
    const reject = () => service.observeProviderExecution({ nodeId: "a", eventType: "error", createdAt: T0,
      payload: { type: "error", usage_provider: "codex", error_code: "codex_auth_required" } });
    const success = (usage_provider: string | null, offset: number) => service.observeProviderExecution({
      nodeId: "a", eventType: "complete", createdAt: new Date(Date.parse(T0) + offset).toISOString(),
      payload: { type: "complete", status: "completed", usage_provider },
    });
    await service.collectOnce();
    expect(JSON.stringify(service.getSummary())).not.toContain("credentialFingerprint");
    reject();
    await service.collectOnce();
    expect(service.isAuthRequired("a", "codex")).toBe(true);
    expect(service.isAuthRequired("b", "codex")).toBe(false);
    fingerprint = "two";
    await service.refreshNode("a");
    expect(service.isAuthRequired("a", "codex")).toBe(false);
    reject();
    service.signedIn("a", "codex");
    expect(service.isAuthRequired("a", "codex")).toBe(false);
    reject();
    success(null, 1000);
    success("codex", 0);
    expect(service.isAuthRequired("a", "codex")).toBe(true);
    success("codex", 1000);
    expect(service.isAuthRequired("a", "codex")).toBe(false);
  });

  it("does not gate a Claude account pool", () => {
    const service = serviceFor(poolRegistry(["a"]), () => successResponse(10));
    service.observeProviderExecution({ nodeId: "a", eventType: "error", createdAt: T0,
      payload: { type: "error", usage_provider: "claude", error_code: "claude_accounts_need_relogin" } });
    expect(service.isAuthRequired("a", "claude")).toBe(false);
  });
});

it("ignores a poll already running at rejection and establishes the first later fingerprint as baseline", async () => {
  let fingerprint = "before";
  const service = serviceFor(fakeRegistry(["a"]), () => {
    const response = successResponse(10);
    Object.assign(response.data.providers.codex, { credentialFingerprint: fingerprint });
    return response;
  });
  const pending = service.collectOnce();
  service.observeProviderExecution({ nodeId: "a", eventType: "error", createdAt: T0,
    payload: { usage_provider: "codex", error_code: "codex_auth_required" } });
  await pending;
  fingerprint = "baseline";
  await service.collectOnce();
  expect(service.isAuthRequired("a", "codex")).toBe(true);
  fingerprint = "replacement";
  await service.collectOnce();
  expect(service.isAuthRequired("a", "codex")).toBe(false);
});
