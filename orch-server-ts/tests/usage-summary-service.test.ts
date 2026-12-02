import { describe, expect, it, vi } from "vitest";

import {
  UsageSummaryService,
  type UsageSummaryBridge,
  type UsageSummaryRegistry,
  type UsageSummarySnapshot,
} from "../src/usage/usage_summary_service.js";
import { resolvePresetAvailability } from "../src/model/model_preset_availability.js";
import { mergeClaudePoolObservations } from "../src/usage/claude_account_pool_observation.js";
import { createApp, parseOrchServerConfig } from "../src/index.js";

describe("UsageSummaryService", () => {
  it("preserves existing availability for an operating node with all three providers", async () => {
    const response = successResponse(10, 10);
    Object.assign(response.data.providers.antigravity, limits(10, 10, []));
    const now = new Date("2026-07-20T10:00:00.000Z");
    const service = new UsageSummaryService({ registry: fakeRegistry(["node-a"]), bridge: { sendPendingCommand: vi.fn(async () => response) } as unknown as UsageSummaryBridge, pollIntervalMs: 300_000, sharedAccountGroups: [], now: () => now });
    await service.collectOnce();
    for (const backend of ["claude", "codex", "antigravity"] as const) {
      expect(resolvePresetAvailability("node-a", { id: backend, label: backend, backend, available: true, usage_provider: backend }, service.getSummary(), now)).toMatchObject({ available: true, reason: null, usage_warning: false });
    }
  });

  it("fills login_supported on codex and antigravity from the node's agent_login_v1 capability only", async () => {
    const response = successResponse(10, 10);
    Object.assign(response.data.providers.antigravity, limits(10, 10, []));
    const registry = fakeRegistry(["login-node", "plain-node"]);
    registry.getConnectedNode("login-node")!.capabilities = { agent_login_v1: true };
    const service = new UsageSummaryService({ registry, bridge: { sendPendingCommand: vi.fn(async () => response) } as unknown as UsageSummaryBridge, pollIntervalMs: 300_000, sharedAccountGroups: [] });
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
    const service = new UsageSummaryService({ registry: fakeRegistry(["node-a"]), bridge: { sendPendingCommand: vi.fn(async () => response) } as unknown as UsageSummaryBridge, pollIntervalMs: 300_000, sharedAccountGroups: [] });
    await service.collectOnce();
    expect(service.getSummary().nodes[0]?.providers.codex?.status).toBe("error");
  });
  it.each(["claude", "codex", "antigravity"] as const)("unblocks %s after login through POST /api/usage/refresh", async (provider) => {
    let loggedIn = false;
    const registry = fakeRegistry(["node-a"]);
    const bridge = { sendPendingCommand: vi.fn(async () => {
      const response = successResponse(10, 10);
      Object.assign(response.data.providers[provider], loggedIn ? limits(10, 10, []) : { ...limits(null, null, []), status: "not_configured" });
      return response;
    }) } as unknown as UsageSummaryBridge;
    const now = new Date("2026-07-20T10:00:00.000Z");
    const service = new UsageSummaryService({ registry, bridge, pollIntervalMs: 300_000, sharedAccountGroups: [], now: () => now });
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
    const registry = fakeRegistry(["node-a"]);
    const bridge = { sendPendingCommand: vi.fn(async ({ command }: { command: { message: { provider?: string } } }) => {
      const value = { ...limits(10, 10, []), status };
      if (command.message.provider) return { success: true, data: command.message.provider === provider ? value : limits(10, 10, []) };
      const response = successResponse(10, 10);
      Object.assign(response.data.providers[provider], value);
      return response;
    }) } as unknown as UsageSummaryBridge;
    const service = new UsageSummaryService({ registry, bridge, pollIntervalMs: 300_000, sharedAccountGroups: [] });
    await service.collectOnce();
    status = "error";
    await service.collectOnce();
    expect(service.getSummary().nodes[0]?.providers[provider]?.status).toBe("auto");
    await service.refreshNode("node-a");
    expect(service.getSummary().nodes[0]?.providers[provider]?.status).toBe("auto");
    status = "not_configured";
    await service.refreshNode("node-a");
    expect(service.getSummary().nodes[0]?.providers[provider]?.status).toBe("not_configured");
    status = "auto";
    await service.collectOnce();
    status = "not_configured";
    await service.collectOnce();
    expect(service.getSummary().nodes[0]?.providers[provider]?.status).toBe("not_configured");
  });
  it("preserves source observation rather than collector time and wakes after a committed collection", async () => {
    const response = successResponse(16);
    Object.assign(response.data.providers.claude, { source: "claude-api", sourceKind: "remote", observedAt: "2026-07-20T09:59:00.000Z" });
    Object.assign(response.data.providers.claude.quotas[0]!, { source: "claude-api", purpose: "execution" });
    const onCollected = vi.fn();
    const service = new UsageSummaryService({ registry: fakeRegistry(["node"]), bridge: { sendPendingCommand: vi.fn(async () => response) } as unknown as UsageSummaryBridge, pollIntervalMs: 300_000, sharedAccountGroups: [], now: () => new Date("2026-07-20T10:00:00Z"), onCollected });
    await service.collectOnce();
    const claude = service.getSummary().nodes[0]?.providers.claude;
    expect(claude).toMatchObject({ observedAt: "2026-07-20T09:59:00.000Z", source: "claude-api", sourceKind: "remote", quotas: [{ source: "claude-api", purpose: "execution" }] });
    expect(claude).not.toHaveProperty("mode");
    expect(claude).not.toHaveProperty("accounts");
    expect(claude).not.toHaveProperty("pool");
    expect(claude).not.toHaveProperty("fable_pool");
    expect(onCollected).toHaveBeenCalledOnce();
    expect(onCollected.mock.calls[0]?.[0].collectedAt).toBe("2026-07-20T10:00:00.000Z");
  });

  it("preserves Claude account-pool fields through parser and summary projection", async () => {
    const response = successResponse(16);
    const registry = fakeRegistry(["node-a"]);
    registry.getConnectedNode("node-a")!.capabilities = { claude_account_pool_v1: true };
    const account = poolAccount("account-a");
    const pool = {
      available_count: 1,
      total_count: 1,
      best_weekly_remaining_percent: 84,
      best_weekly_resets_at: "2026-07-21T10:00:00.000Z",
      earliest_available_at: null,
    };
    Object.assign(response.data.providers.claude, {
      mode: "pool",
      accounts: [account],
      pool,
      fable_pool: { ...pool, best_weekly_remaining_percent: 72 },
    });
    const service = new UsageSummaryService({
      registry,
      bridge: { sendPendingCommand: vi.fn(async () => response) } as unknown as UsageSummaryBridge,
      pollIntervalMs: 300_000,
      sharedAccountGroups: [],
    });

    await service.collectOnce();

    expect(service.getSummary().nodes[0]?.providers.claude).toMatchObject({
      mode: "pool",
      accounts: [account],
      pool,
      fable_pool: { ...pool, best_weekly_remaining_percent: 72 },
    });
  });

  it("collects pool usage per node while retaining legacy shared-provider projection", async () => {
    const registry = fakeRegistry(["pool-node", "legacy-node"]);
    registry.getConnectedNode("pool-node")!.capabilities = { claude_account_pool_v1: true };
    const bridge = {
      sendPendingCommand: vi.fn(async ({ node }: { node: { nodeId: string } }) => {
        const response = successResponse(node.nodeId === "pool-node" ? 10 : 30);
        if (node.nodeId === "pool-node") {
          Object.assign(response.data.providers.claude, {
            mode: "pool",
            accounts: [poolAccount("pool-account")],
            pool: null,
            fable_pool: null,
          });
        }
        return response;
      }),
    } as unknown as UsageSummaryBridge;
    const service = new UsageSummaryService({
      registry,
      bridge,
      pollIntervalMs: 300_000,
      sharedAccountGroups: [{ provider: "claude", nodeIds: ["pool-node", "legacy-node"] }],
    });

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
    const localAccount = {
      ...poolAccount(accountId),
      usage: { five_hour: { used_percent: 30, resets_at: null }, seven_day: null, fable_weekly: null },
      observed_at: "2026-10-28T03:00:00.000Z",
      blocked: { until: "2026-10-28T05:00:00.000Z", scope: "all" as const },
    };
    const newerAccount = {
      ...poolAccount(accountId),
      usage: { five_hour: { used_percent: 85, resets_at: null }, seven_day: null, fable_weekly: null },
      observed_at: "2026-10-28T03:30:00.000Z",
      blocked: null,
    };
    const localOnlyAccount = poolAccount("22222222-2222-4222-8222-222222222222");
    const siblingOnlyAccount = poolAccount("33333333-3333-4333-8333-333333333333");
    const nullObservationId = "44444444-4444-4444-8444-444444444444";
    const localNullObservationAccount = {
      ...poolAccount(nullObservationId),
      usage: { five_hour: { used_percent: 20, resets_at: null }, seven_day: null, fable_weekly: null },
      observed_at: "2026-10-28T03:15:00.000Z",
      blocked: { until: "2026-10-28T06:00:00.000Z", scope: "fable" as const },
    };
    const nullObservationPeerAccount = {
      ...poolAccount(nullObservationId),
      usage: { five_hour: { used_percent: 99, resets_at: null }, seven_day: null, fable_weekly: null },
      observed_at: null,
      blocked: { until: "2026-10-28T08:00:00.000Z", scope: "fable" as const },
    };
    const registry = fakeRegistry(["pool-a", "pool-b", "legacy-node"]);
    registry.getConnectedNode("pool-a")!.capabilities = { claude_account_pool_v1: true };
    registry.getConnectedNode("pool-b")!.capabilities = { claude_account_pool_v1: true };
    const bridge = {
      sendPendingCommand: vi.fn(async ({ node }: { node: { nodeId: string } }) => {
        const response = successResponse(0);
        if (node.nodeId !== "legacy-node") {
          Object.assign(response.data.providers.claude, {
            mode: "pool",
            accounts: node.nodeId === "pool-a"
              ? [localAccount, localOnlyAccount, localNullObservationAccount]
              : [newerAccount, siblingOnlyAccount, nullObservationPeerAccount],
            pool: null,
            fable_pool: null,
          });
        }
        return response;
      }),
    } as unknown as UsageSummaryBridge;
    const service = new UsageSummaryService({
      registry,
      bridge,
      pollIntervalMs: 300_000,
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
      {
        id: accountId,
        usage: newerAccount.usage,
        observed_at: newerAccount.observed_at,
        blocked: localAccount.blocked,
      },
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
      { scope: "fable", until: "2026-10-28T08:00:00.000Z" },
    ]);
  });

  it("merges central pool accounts across every node regardless of shared account groups", async () => {
    const centralId = "11111111-1111-4111-8111-111111111111";
    const localOnlyId = "22222222-2222-4222-8222-222222222222";
    const centralLocal = {
      ...poolAccount(centralId),
      source: "central" as const,
      usage: { five_hour: { used_percent: 10, resets_at: null }, seven_day: null, fable_weekly: null },
      observed_at: "2026-10-28T03:00:00.000Z",
    };
    const localOnly = {
      ...poolAccount(localOnlyId),
      usage: { five_hour: { used_percent: 40, resets_at: null }, seven_day: null, fable_weekly: null },
      observed_at: "2026-10-28T03:00:00.000Z",
    };
    const centralFresh = {
      ...poolAccount(centralId),
      source: "central" as const,
      usage: { five_hour: { used_percent: 90, resets_at: null }, seven_day: null, fable_weekly: null },
      observed_at: "2026-10-28T03:30:00.000Z",
    };
    const sameLocalIdOnPeer = {
      ...poolAccount(localOnlyId),
      usage: { five_hour: { used_percent: 99, resets_at: null }, seven_day: null, fable_weekly: null },
      observed_at: "2026-10-28T03:30:00.000Z",
    };
    const registry = fakeRegistry(["pool-a", "pool-b"]);
    registry.getConnectedNode("pool-a")!.capabilities = { claude_account_pool_v1: true };
    registry.getConnectedNode("pool-b")!.capabilities = { claude_account_pool_v1: true };
    const bridge = {
      sendPendingCommand: vi.fn(async ({ node }: { node: { nodeId: string } }) => {
        const response = successResponse(0);
        Object.assign(response.data.providers.claude, {
          mode: "pool",
          accounts: node.nodeId === "pool-a"
            ? [centralLocal, localOnly]
            : [centralFresh, sameLocalIdOnPeer],
          pool: null,
          fable_pool: null,
        });
        return response;
      }),
    } as unknown as UsageSummaryBridge;
    const service = new UsageSummaryService({
      registry,
      bridge,
      pollIntervalMs: 300_000,
      sharedAccountGroups: [],
      now: () => new Date("2026-10-28T04:00:00.000Z"),
    });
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

  it("retains a later Fable peer block alongside an earlier all-scope local block", () => {
    const accountId = "11111111-1111-4111-8111-111111111111";
    const local = {
      ...poolAccount(accountId),
      blocked: { scope: "all" as const, until: "2026-10-28T05:00:00.000Z" },
    };
    const peer = {
      ...poolAccount(accountId),
      observed_at: null,
      blocked: { scope: "fable" as const, until: "2026-10-28T07:00:00.000Z" },
    };

    expect(mergeClaudePoolObservations([local], [[peer]])[0]).toMatchObject({
      blocked: { scope: "fable", until: "2026-10-28T07:00:00.000Z" },
      peer_blocks: [{ scope: "fable", until: "2026-10-28T07:00:00.000Z" }],
    });
  });

  it("refreshes the target node providers and publishes the exact GET snapshot", async () => {
    const registry = fakeRegistry(["node-a", "node-b"]);
    registry.getConnectedNode("node-a")!.capabilities = { claude_account_pool_v1: true };
    let refreshedAccounts = [poolAccount("account-a")];
    const bridge = {
      sendPendingCommand: vi.fn(async ({ node, command }: {
        node: { nodeId: string };
        command: { message: { provider?: string } };
      }) => {
        if (command.message.provider === "claude") {
          const response = providerSuccessResponse("claude", 10);
          Object.assign(response.data, {
            mode: "pool",
            accounts: refreshedAccounts,
            pool: null,
            fable_pool: null,
          });
          return response;
        }
        if (command.message.provider) return providerSuccessResponse(command.message.provider, 80);
        return successResponse(node.nodeId === "node-a" ? 20 : 40);
      }),
    } as unknown as UsageSummaryBridge;
    const onCollected = vi.fn();
    const service = new UsageSummaryService({
      registry,
      bridge,
      pollIntervalMs: 300_000,
      sharedAccountGroups: [],
      onCollected,
      now: () => new Date("2026-10-28T04:00:00.000Z"),
    });
    await service.collectOnce();
    const published: unknown[] = [];
    const unsubscribe = service.subscribe((snapshot) => published.push(snapshot));
    refreshedAccounts = [poolAccount("account-b")];

    const returned = await service.refreshNode("node-a");

    expect(returned).toEqual(service.getSummary());
    expect(returned.nodes.find((node) => node.nodeId === "node-a")?.providers.claude)
      .toMatchObject({ mode: "pool", accounts: [{ id: "account-b" }] });
    expect(returned.nodes.find((node) => node.nodeId === "node-a")?.providers.codex)
      .toMatchObject({ weeklyRemainingPercent: 20 });
    expect(returned.nodes.find((node) => node.nodeId === "node-b")?.providers.claude)
      .toMatchObject({ weeklyRemainingPercent: 60 });
    expect(published).toEqual([returned]);
    expect(onCollected).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it("marks cached usage stale and notifies subscribers when a refresh fails", async () => {
    let now = new Date("2026-10-28T04:00:00.000Z");
    let failRefresh = false;
    const registry = fakeRegistry(["node-a"]);
    registry.getConnectedNode("node-a")!.capabilities = { claude_account_pool_v1: true };
    const bridge = {
      sendPendingCommand: vi.fn(async ({ command }: {
        command: { message: { provider?: string } };
      }) => {
        if (failRefresh && command.message.provider === "claude") throw new Error("provider unavailable");
        const response = successResponse(16);
        Object.assign(response.data.providers.claude, {
          mode: "pool",
          accounts: [poolAccount("account-a")],
          pool: { available_count: 1, total_count: 1, best_weekly_remaining_percent: 84, best_weekly_resets_at: null, earliest_available_at: null },
          fable_pool: { available_count: 1, total_count: 1, best_weekly_remaining_percent: 84, best_weekly_resets_at: null, earliest_available_at: null },
        });
        return command.message.provider === "claude"
          ? providerSuccessResponse("claude", 16)
          : response;
      }),
    } as unknown as UsageSummaryBridge;
    const onCollected = vi.fn();
    const service = new UsageSummaryService({
      registry,
      bridge,
      pollIntervalMs: 300_000,
      sharedAccountGroups: [],
      now: () => now,
      onCollected,
    });
    await service.collectOnce();
    const published: UsageSummarySnapshot[] = [];
    const unsubscribe = service.subscribe((snapshot) => published.push(snapshot));
    failRefresh = true;
    now = new Date("2026-10-28T04:11:00.000Z");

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
    const registry = fakeRegistry(["node-a"]);
    registry.getConnectedNode("node-a")!.capabilities = { claude_account_pool_v1: true };
    const response = successResponse(16);
    Object.assign(response.data.providers.claude, {
      mode: "pool",
      accounts: [poolAccount("account-a")],
      pool: { available_count: 1, total_count: 1, best_weekly_remaining_percent: 84, best_weekly_resets_at: null, earliest_available_at: null },
      fable_pool: { available_count: 1, total_count: 1, best_weekly_remaining_percent: 84, best_weekly_resets_at: null, earliest_available_at: null },
    });
    const service = new UsageSummaryService({
      registry,
      bridge: { sendPendingCommand: vi.fn(async () => response) } as unknown as UsageSummaryBridge,
      pollIntervalMs: 300_000,
      sharedAccountGroups: [],
    });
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
      weeklyRemainingPercent: 84,
      weeklyResetAt: 1_753_100_000,
      shortRemainingPercent: 70,
      shortResetAt: 1_753_000_000,
      quotas: [{
        source: null,
        purpose: "other",
        id: "claude:weekly_scoped:fable",
        label: "fable",
        window: "weekly_scoped",
        model: "fable",
        remainingPercent: 84,
        resetAt: 1_753_100_000,
      }],
      stale: false,
      fetchedAt: expect.any(String),
    });
    expect(legacy).not.toHaveProperty("mode");
    expect(legacy).not.toHaveProperty("accounts");
    expect(legacy).not.toHaveProperty("pool");
    expect(legacy).not.toHaveProperty("fable_pool");
  });

  it("shares durable rejection memory by configured provider account across collections", async () => {
    const service = new UsageSummaryService({
      registry: fakeRegistry(["node-a", "node-b"]),
      bridge: {
        sendPendingCommand: vi.fn(async () => successResponse(16)),
      } as unknown as UsageSummaryBridge,
      pollIntervalMs: 300_000,
      sharedAccountGroups: [{ provider: "codex", nodeIds: ["node-b", "node-a"] }],
      now: () => new Date("2026-07-20T10:00:00.000Z"),
    });

    service.observeProviderExecution({
      nodeId: "node-a",
      eventType: "error",
      payload: {
        type: "error",
        error_code: "codex_usage_limit_exceeded",
        rate_limit_type: "five_hour",
        resets_at: "2026-07-20T11:00:00.000Z",
      },
      createdAt: "2026-07-20T09:59:00.000Z",
    });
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
    const service = new UsageSummaryService({
      registry: fakeRegistry(["node-a"]),
      bridge: { sendPendingCommand: vi.fn(async () => response) } as unknown as UsageSummaryBridge,
      pollIntervalMs: 300_000,
      sharedAccountGroups: [],
      now: () => new Date("2026-07-20T11:00:00.000Z"),
    });
    service.observeProviderExecution({
      nodeId: "node-a",
      eventType: "error",
      payload: {
        type: "error",
        error_code: "codex_usage_limit_exceeded",
        rate_limit_type: "seven_day",
        resets_at: "2026-07-23T10:00:00.000Z",
      },
      createdAt: "2026-07-20T10:00:00.000Z",
    });
    const rejection = service.getLimitRejection("node-a", "codex");
    expect(rejection).not.toBeNull();

    await service.collectOnce();

    expect(service.getLimitRejection("node-a", "codex")).toEqual(kept ? rejection : null);
  });
  it("fans out to connected nodes in parallel and projects remaining percentages", async () => {
    const pending = new Map<string, (value: unknown) => void>();
    const registry = fakeRegistry(["node-b", "node-a"]);
    const bridge = {
      sendPendingCommand: vi.fn(async ({ node }: { node: { nodeId: string } }) =>
        await new Promise((resolve) => pending.set(node.nodeId, resolve))),
    } as unknown as UsageSummaryBridge;
    const service = new UsageSummaryService({
      registry,
      bridge,
      pollIntervalMs: 300_000,
      sharedAccountGroups: [],
      now: () => new Date("2026-07-20T10:00:00.000Z"),
    });

    const collection = service.collectOnce();
    await Promise.resolve();
    expect(bridge.sendPendingCommand).toHaveBeenCalledTimes(2);

    pending.get("node-a")?.(successResponse(16));
    pending.get("node-b")?.(successResponse(20));
    await collection;

    expect(service.getSummary()).toMatchObject({
      collectedAt: "2026-07-20T10:00:00.000Z",
      nodes: [
        {
          nodeId: "node-a",
          fetchedAt: "2026-07-20T10:00:00.000Z",
          stale: false,
          staleSince: null,
          providers: {
            claude: {
              weeklyRemainingPercent: 84,
              shortRemainingPercent: 70,
              quotas: [{ model: "fable", remainingPercent: 84 }],
            },
            codex: { weeklyRemainingPercent: 20 },
          },
        },
        { nodeId: "node-b", stale: false },
      ],
    });
    expect(registry.createCommand).toHaveBeenCalledWith(
      "node-a",
      { type: "provider_usage_get" },
      { timeoutMs: 46_000 },
    );
  });

  it("preserves the last success and marks only failed nodes stale", async () => {
    let now = new Date("2026-07-20T10:00:00.000Z");
    let failNodeA = false;
    const registry = fakeRegistry(["node-a", "node-b"]);
    const bridge = {
      sendPendingCommand: vi.fn(async ({ node }: { node: { nodeId: string } }) => {
        if (node.nodeId === "node-a" && failNodeA) throw new Error("timeout");
        return successResponse(node.nodeId === "node-a" ? 16 : 30);
      }),
    } as unknown as UsageSummaryBridge;
    const service = new UsageSummaryService({
      registry,
      bridge,
      pollIntervalMs: 300_000,
      sharedAccountGroups: [],
      now: () => now,
    });

    await service.collectOnce();
    failNodeA = true;
    now = new Date("2026-07-20T10:05:00.000Z");
    await service.collectOnce();

    expect(service.getSummary().nodes).toMatchObject([
      {
        nodeId: "node-a",
        fetchedAt: "2026-07-20T10:00:00.000Z",
        stale: false,
        staleSince: null,
        providers: { claude: { weeklyRemainingPercent: 84 } },
      },
      {
        nodeId: "node-b",
        fetchedAt: "2026-07-20T10:05:00.000Z",
        stale: false,
        staleSince: null,
      },
    ]);

    now = new Date("2026-07-20T10:11:00.000Z");
    await service.collectOnce();

    expect(service.getSummary().nodes).toMatchObject([
      {
        nodeId: "node-a",
        fetchedAt: "2026-07-20T10:00:00.000Z",
        stale: true,
        staleSince: "2026-07-20T10:10:46.000Z",
        providers: { claude: { weeklyRemainingPercent: 84 } },
      },
      {
        nodeId: "node-b",
        fetchedAt: "2026-07-20T10:11:00.000Z",
        stale: false,
        staleSince: null,
      },
    ]);
  });

  it("keeps the last value and stays fresh within staleAfterMs after a failed cycle", async () => {
    let now = new Date("2026-07-20T10:00:00.000Z");
    let failClaude = false;
    const registry = fakeRegistry(["node-a"]);
    registry.getConnectedNode("node-a")!.supportedBackends = ["claude", "codex"];
    const bridge = {
      sendPendingCommand: vi.fn(async ({ command }: { command: { message: { provider: string } } }) => {
        if (failClaude && command.message.provider === "claude") throw new Error("timeout");
        return providerSuccessResponse(
          command.message.provider,
          command.message.provider === "claude" ? 16 : 20,
        );
      }),
    } as unknown as UsageSummaryBridge;
    const service = new UsageSummaryService({
      registry,
      bridge,
      pollIntervalMs: 300_000,
      sharedAccountGroups: [],
      now: () => now,
    });

    await service.collectOnce();
    failClaude = true;
    now = new Date("2026-07-20T10:05:00.000Z");
    await service.collectOnce();

    expect(service.getSummary().nodes[0]).toMatchObject({
      fetchedAt: "2026-07-20T10:00:00.000Z",
      stale: false,
      staleSince: null,
      providers: {
        claude: { weeklyRemainingPercent: 84, stale: false, fetchedAt: "2026-07-20T10:00:00.000Z" },
        codex: { weeklyRemainingPercent: 80, stale: false, fetchedAt: "2026-07-20T10:05:00.000Z" },
      },
    });
  });

  it("keeps the last successful value and freshness when a fulfilled snapshot reports provider status error", async () => {
    let now = new Date("2026-07-20T10:00:00.000Z");
    let failClaude = false;
    const registry = fakeRegistry(["node-a"]);
    const onWarning = vi.fn();
    const bridge = {
      sendPendingCommand: vi.fn(async () => {
        const response = successResponse(16);
        if (!failClaude) return response;
        return {
          ...response,
          data: { providers: { ...response.data.providers, claude: providerErrorLimits() } },
        };
      }),
    } as unknown as UsageSummaryBridge;
    const service = new UsageSummaryService({
      registry,
      bridge,
      pollIntervalMs: 300_000,
      sharedAccountGroups: [],
      now: () => now,
      onWarning,
    });

    await service.collectOnce();
    failClaude = true;
    now = new Date("2026-07-20T10:05:00.000Z");
    await service.collectOnce();

    const summary = service.getSummary();
    expect(summary.nodes[0]).toMatchObject({
      fetchedAt: "2026-07-20T10:00:00.000Z",
      stale: false,
      staleSince: null,
      providers: {
        claude: { status: "auto", weeklyRemainingPercent: 84, stale: false, fetchedAt: "2026-07-20T10:00:00.000Z" },
        codex: { status: "auto", weeklyRemainingPercent: 20, stale: false, fetchedAt: "2026-07-20T10:05:00.000Z" },
      },
    });
    expect(onWarning).toHaveBeenCalledTimes(1);
    expect(onWarning.mock.calls[0]?.[0])
      .toBe("Usage summary collection failed for node node-a (claude: status error)");
    const availability = resolvePresetAvailability(
      "node-a",
      { id: "claude-sonnet", label: "Sonnet", backend: "claude", available: true, usage_provider: "claude" },
      summary,
      now,
    );
    expect(availability).toMatchObject({ available: true, reason: null, usage_warning: false });
  });

  it("marks only the provider stale when its status errors persist past staleAfterMs", async () => {
    let now = new Date("2026-07-20T10:00:00.000Z");
    let failClaude = false;
    const registry = fakeRegistry(["node-a"]);
    const bridge = {
      sendPendingCommand: vi.fn(async () => {
        const response = successResponse(16);
        if (!failClaude) return response;
        return {
          ...response,
          data: { providers: { ...response.data.providers, claude: providerErrorLimits() } },
        };
      }),
    } as unknown as UsageSummaryBridge;
    const service = new UsageSummaryService({
      registry,
      bridge,
      pollIntervalMs: 300_000,
      sharedAccountGroups: [],
      now: () => now,
    });

    await service.collectOnce();
    failClaude = true;
    now = new Date("2026-07-20T10:05:00.000Z");
    await service.collectOnce();
    now = new Date("2026-07-20T10:11:00.000Z");
    await service.collectOnce();

    expect(service.getSummary().nodes[0]).toMatchObject({
      stale: true,
      staleSince: "2026-07-20T10:10:46.000Z",
      providers: {
        claude: { weeklyRemainingPercent: 84, stale: true, fetchedAt: "2026-07-20T10:00:00.000Z" },
        codex: { weeklyRemainingPercent: 20, stale: false, fetchedAt: "2026-07-20T10:11:00.000Z" },
      },
    });
  });

  it("keeps the previous Claude value when a manual refresh receives a status error", async () => {
    let now = new Date("2026-07-20T10:00:00.000Z");
    let failRefresh = false;
    const registry = fakeRegistry(["node-a"]);
    const bridge = {
      sendPendingCommand: vi.fn(async ({ command }: {
        command: { message: { provider?: string } };
      }) => {
        if (command.message.provider === "claude") {
          return failRefresh
            ? { type: "provider_usage_result", success: true, data: providerErrorLimits(), provider: "claude" }
            : providerSuccessResponse("claude", 16);
        }
        if (command.message.provider) return providerSuccessResponse(command.message.provider, 80);
        return successResponse(16);
      }),
    } as unknown as UsageSummaryBridge;
    const service = new UsageSummaryService({
      registry,
      bridge,
      pollIntervalMs: 300_000,
      sharedAccountGroups: [],
      now: () => now,
    });

    await service.collectOnce();
    failRefresh = true;
    now = new Date("2026-07-20T10:05:00.000Z");

    const summary = await service.refreshNode("node-a");

    expect(summary.nodes[0]).toMatchObject({
      fetchedAt: "2026-07-20T10:00:00.000Z",
      stale: false,
      staleSince: null,
      providers: {
        claude: {
          status: "auto",
          weeklyRemainingPercent: 84,
          quotas: [expect.objectContaining({ id: "claude:weekly_scoped:fable", remainingPercent: 84 })],
          stale: false,
          fetchedAt: "2026-07-20T10:00:00.000Z",
        },
      },
    });
  });

  it("marks only the stale provider past staleAfterMs and derives staleSince from its fetchedAt", async () => {
    let now = new Date("2026-07-20T10:00:00.000Z");
    let failClaude = false;
    const registry = fakeRegistry(["node-a"]);
    registry.getConnectedNode("node-a")!.supportedBackends = ["claude", "codex"];
    const bridge = {
      sendPendingCommand: vi.fn(async ({ command }: { command: { message: { provider: string } } }) => {
        if (failClaude && command.message.provider === "claude") throw new Error("timeout");
        return providerSuccessResponse(
          command.message.provider,
          command.message.provider === "claude" ? 16 : 20,
        );
      }),
    } as unknown as UsageSummaryBridge;
    const service = new UsageSummaryService({
      registry,
      bridge,
      pollIntervalMs: 300_000,
      sharedAccountGroups: [],
      now: () => now,
    });

    await service.collectOnce();
    failClaude = true;
    now = new Date("2026-07-20T10:11:00.000Z");
    await service.collectOnce();

    expect(service.getSummary().nodes[0]).toMatchObject({
      fetchedAt: "2026-07-20T10:00:00.000Z",
      stale: true,
      staleSince: "2026-07-20T10:10:46.000Z",
      providers: {
        claude: { weeklyRemainingPercent: 84, stale: true, fetchedAt: "2026-07-20T10:00:00.000Z" },
        codex: { weeklyRemainingPercent: 80, stale: false, fetchedAt: "2026-07-20T10:11:00.000Z" },
      },
    });
  });

  it("represents a first-cycle failure without inventing provider data", async () => {
    const registry = fakeRegistry(["node-a"]);
    const service = new UsageSummaryService({
      registry,
      bridge: {
        sendPendingCommand: vi.fn(async () => { throw new Error("offline"); }),
      } as unknown as UsageSummaryBridge,
      pollIntervalMs: 300_000,
      sharedAccountGroups: [],
      now: () => new Date("2026-07-20T10:00:00.000Z"),
    });

    expect(service.getSummary()).toMatchObject({ collectedAt: null, nodes: [] });
    await service.collectOnce();
    const errorProvider = {
      status: "error",
      source: null,
      sourceKind: "unknown",
      observedAt: null,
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
        staleSince: "2026-07-20T10:00:00.000Z",
        providers: {
          claude: errorProvider,
          codex: { ...errorProvider, login_supported: false },
          antigravity: { ...errorProvider, login_supported: false },
          opencode_go: {
            ...errorProvider,
            status: "not_configured",
            stale: false,
            fetchedAt: "2026-07-20T10:00:00.000Z",
          },
        },
      },
    ]);
  });

  it("requests OpenCode Go only from nodes that advertise the preset and keeps the snapshot command count", async () => {
    const registry = fakeRegistry(["go-node", "plain-node"]);
    registry.getConnectedNode("go-node")!.modelPresets = [
      {
        id: "deepseek-flash-4.1",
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
    const bridge = {
      sendPendingCommand: vi.fn(async ({ node, command }: {
        node: { nodeId: string };
        command: { message: { provider?: string } };
      }) => {
        const provider = command.message.provider;
        if (provider === undefined) {
          const response = successResponse(10, 20);
          if (node.nodeId === "go-node") {
            Object.assign(response.data.providers, { opencode_go: goLimits });
          }
          return response;
        }
        throw new Error(`unexpected provider query: ${provider}`);
      }),
    } as unknown as UsageSummaryBridge;
    const service = new UsageSummaryService({
      registry,
      bridge,
      pollIntervalMs: 300_000,
      sharedAccountGroups: [],
      now: () => new Date("2026-07-20T10:00:00.000Z"),
    });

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
      const service = new UsageSummaryService({
        registry,
        bridge: { sendPendingCommand: vi.fn() } as unknown as UsageSummaryBridge,
        pollIntervalMs: 300_000,
        sharedAccountGroups: [],
      });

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
    const bridge = {
      sendPendingCommand: vi.fn(async ({ node, command }: {
        node: { nodeId: string };
        command: { message: { provider?: string } };
      }) => {
        const provider = command.message.provider;
        if (provider === undefined) return successResponse(10, 20);
        const usedPercentByQuery: Readonly<Record<string, number>> = {
          "node-a:claude": 40,
          "node-b:antigravity": 50,
        };
        const usedPercent = usedPercentByQuery[`${node.nodeId}:${provider}`];
        if (usedPercent === undefined) throw new Error("unexpected provider query");
        return providerSuccessResponse(provider, usedPercent);
      }),
    } as unknown as UsageSummaryBridge;
    const service = new UsageSummaryService({
      registry,
      bridge,
      pollIntervalMs: 300_000,
      sharedAccountGroups: [
        { provider: "claude", nodeIds: ["node-c", "node-b"] },
        { provider: "codex", nodeIds: ["node-c", "node-b", "node-a"] },
        { provider: "antigravity", nodeIds: ["node-c", "node-a"] },
      ],
      now: () => new Date("2026-07-20T10:00:00.000Z"),
    });

    await service.collectOnce();

    expect(registry.createCommand).toHaveBeenCalledTimes(3);
    expect(registry.createCommand).toHaveBeenCalledWith(
      "node-c",
      { type: "provider_usage_get" },
      { timeoutMs: 46_000 },
    );
    expect(registry.createCommand).toHaveBeenCalledWith(
      "node-a",
      { type: "provider_usage_get", provider: "claude" },
      { timeoutMs: 46_000 },
    );
    expect(registry.createCommand).toHaveBeenCalledWith(
      "node-b",
      { type: "provider_usage_get", provider: "antigravity" },
      { timeoutMs: 46_000 },
    );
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
    const bridge = {
      sendPendingCommand: vi.fn(async () => successResponse(10, 20)),
    } as unknown as UsageSummaryBridge;
    const service = new UsageSummaryService({
      registry,
      bridge,
      pollIntervalMs: 300_000,
      sharedAccountGroups: [
        { provider: "claude", nodeIds: ["node-z", "node-a"] },
        { provider: "codex", nodeIds: ["node-z", "node-a"] },
        { provider: "antigravity", nodeIds: ["node-z", "node-a"] },
      ],
      now: () => new Date("2026-07-20T10:00:00.000Z"),
    });

    await service.collectOnce();

    expect(registry.createCommand).toHaveBeenCalledTimes(1);
    expect(registry.createCommand).toHaveBeenCalledWith(
      "node-z",
      { type: "provider_usage_get" },
      { timeoutMs: 46_000 },
    );
  });

  it("keeps every member stale when the shared representative query fails", async () => {
    let now = new Date("2026-07-20T10:00:00.000Z");
    let failRepresentative = false;
    const registry = fakeRegistry(["node-b", "node-a"]);
    const bridge = {
      sendPendingCommand: vi.fn(async ({ node, command }: {
        node: { nodeId: string };
        command: { message: { provider?: string } };
      }) => {
        if (node.nodeId === "node-a" && failRepresentative) throw new Error("timeout");
        const provider = command.message.provider;
        return provider === undefined
          ? successResponse(10, 20)
          : providerSuccessResponse(provider, provider === "claude" ? 40 : 50);
      }),
    } as unknown as UsageSummaryBridge;
    const service = new UsageSummaryService({
      registry,
      bridge,
      pollIntervalMs: 300_000,
      sharedAccountGroups: [
        { provider: "codex", nodeIds: ["node-a", "node-b"] },
      ],
      now: () => now,
    });

    await service.collectOnce();
    failRepresentative = true;
    now = new Date("2026-07-20T10:05:00.000Z");
    await service.collectOnce();

    expect(service.getSummary().nodes).toMatchObject([
      {
        nodeId: "node-a",
        fetchedAt: "2026-07-20T10:00:00.000Z",
        stale: false,
        staleSince: null,
        providers: { codex: { weeklyRemainingPercent: 80 } },
      },
      {
        nodeId: "node-b",
        fetchedAt: "2026-07-20T10:00:00.000Z",
        stale: false,
        staleSince: null,
        providers: {
          claude: { fetchedAt: "2026-07-20T10:05:00.000Z", stale: false },
          codex: { weeklyRemainingPercent: 80, fetchedAt: "2026-07-20T10:00:00.000Z", stale: false },
          antigravity: { fetchedAt: "2026-07-20T10:05:00.000Z", stale: false },
        },
      },
    ]);

    now = new Date("2026-07-20T10:11:00.000Z");
    await service.collectOnce();

    expect(service.getSummary().nodes).toMatchObject([
      {
        nodeId: "node-a",
        fetchedAt: "2026-07-20T10:00:00.000Z",
        stale: true,
        staleSince: "2026-07-20T10:10:46.000Z",
        providers: { codex: { weeklyRemainingPercent: 80, stale: true } },
      },
      {
        nodeId: "node-b",
        fetchedAt: "2026-07-20T10:00:00.000Z",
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
    let now = new Date("2026-07-20T10:00:00.000Z");
    const nodes = new Map([["node-a", {
      nodeId: "node-a",
      connectionId: "connection-node-a",
      connected: true,
      supportedBackends: ["claude", "codex", "antigravity"],
    }]]);
    const registry = {
      listConnectedNodes: vi.fn(() => [...nodes.values()]),
      getConnectedNode: vi.fn((nodeId: string) => nodes.get(nodeId)),
      createCommand: fakeCreateCommand(),
    } as unknown as UsageSummaryRegistry;
    const service = new UsageSummaryService({
      registry,
      bridge: {
        sendPendingCommand: vi.fn(async () => successResponse(16)),
      } as unknown as UsageSummaryBridge,
      pollIntervalMs: 300_000,
      sharedAccountGroups: [],
      now: () => now,
    });

    await service.collectOnce();
    nodes.delete("node-a");
    now = new Date("2026-07-20T10:05:00.000Z");
    await service.collectOnce();

    expect(service.getSummary().nodes[0]).toMatchObject({
      fetchedAt: "2026-07-20T10:00:00.000Z",
      stale: true,
      staleSince: "2026-07-20T10:05:00.000Z",
      providers: {
        claude: { weeklyRemainingPercent: 84, stale: true },
        codex: { weeklyRemainingPercent: 20, stale: true },
      },
    });

    nodes.set("node-a", {
      nodeId: "node-a",
      connectionId: "connection-node-a-2",
      connected: true,
      supportedBackends: ["claude", "codex", "antigravity"],
    } as never);
    now = new Date("2026-07-20T10:06:00.000Z");
    await service.collectOnce();

    expect(service.getSummary().nodes[0]).toMatchObject({
      fetchedAt: "2026-07-20T10:06:00.000Z",
      stale: false,
      staleSince: null,
    });
  });
});

function fakeRegistry(nodeIds: readonly string[]): UsageSummaryRegistry {
  const nodes = new Map(nodeIds.map((nodeId) => [nodeId, {
    nodeId,
    connectionId: `connection-${nodeId}`,
    connected: true,
    supportedBackends: ["claude", "codex", "antigravity"],
  }]));
  return {
    listConnectedNodes: vi.fn(() => [...nodes.values()]),
    getConnectedNode: vi.fn((nodeId: string) => nodes.get(nodeId)),
    createCommand: fakeCreateCommand(),
  } as unknown as UsageSummaryRegistry;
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
          id: "claude:weekly_scoped:fable",
          label: "fable",
          window: "weekly_scoped",
          model: "fable",
          remainingPercent: 84,
          resetAt: 1_753_100_000,
        }]),
        codex: limits(codexWeeklyUsedPercent, null, []),
        antigravity: { status: "not_configured", weeklyUsedPercent: null, weeklyResetAt: null, shortUsedPercent: null, shortResetAt: null, quotas: [] },
      },
    },
  };
}

function poolAccount(id: string) {
  return {
    id,
    email: `${id}@example.com`,
    plan: null,
    enabled: true,
    priority: null,
    auth_state: "ok",
    usage: { five_hour: null, seven_day: null, fable_weekly: null },
    observed_at: null,
    blocked: null,
    active_sessions: 0,
  } as const;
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
  const service = new UsageSummaryService({ registry: fakeRegistry(["node-a"]), bridge: { sendPendingCommand: vi.fn(async () => response) } as unknown as UsageSummaryBridge, pollIntervalMs: 300_000, sharedAccountGroups: [] });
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
  const bridge = {
    sendPendingCommand: vi.fn(async ({ node, command }: {
      node: { nodeId: string };
      command: { message: { provider?: string } };
    }) => {
      const provider = command.message.provider;
      if (node.nodeId === "node-b" && provider === "antigravity") {
        return { success: false, error: "provider must be one of: claude, codex, gemini" };
      }
      return provider === undefined
        ? successResponse(10, 20)
        : providerSuccessResponse(provider, provider === "claude" ? 10 : provider === "codex" ? 20 : 30);
    }),
  } as unknown as UsageSummaryBridge;
  const service = new UsageSummaryService({
    registry, bridge, pollIntervalMs: 300_000,
    sharedAccountGroups: shared ? [{ provider: "codex", nodeIds: ["node-a", "node-b"] }] : [],
    onWarning,
  });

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
  const registry = fakeRegistry(["node-a", "node-b"]);
  const bridge = {
    sendPendingCommand: vi.fn(async ({ command }: { command: { message: { provider?: string } } }) => {
      const provider = command.message.provider;
      if (provider === "antigravity") return { success: true, data: { ...limits(null, null, []), status: "error" } };
      return provider === undefined ? successResponse(10, 20) : providerSuccessResponse(provider, 10);
    }),
  } as unknown as UsageSummaryBridge;
  const service = new UsageSummaryService({
    registry, bridge, pollIntervalMs: 300_000,
    sharedAccountGroups: [{ provider: "codex", nodeIds: ["node-a", "node-b"] }],
  });
  await service.collectOnce();
  expect(service.getSummary().nodes.find((node) => node.nodeId === "node-b")?.providers.antigravity).toMatchObject({ status: "error", quotas: [] });
});

it("ignores the legacy Gemini key at the snapshot boundary even when it is malformed", async () => {
  const response = successResponse(16);
  const service = new UsageSummaryService({ registry: fakeRegistry(['node-a']),
    bridge: { sendPendingCommand: vi.fn(async () => ({ ...response, data: { providers: { ...response.data.providers, gemini: 'retired' } } })) } as unknown as UsageSummaryBridge,
    pollIntervalMs: 300_000, sharedAccountGroups: [] });
  await service.collectOnce();
  const node = service.getSummary().nodes[0]!;
  expect(node.stale).toBe(false);
  expect(Object.keys(node.providers)).toEqual(['claude', 'codex', 'antigravity', 'opencode_go']);
});

it("requests only Claude and Codex from a worker that does not advertise Antigravity", async () => {
  const registry = fakeRegistry(['legacy']);
  registry.getConnectedNode('legacy')!.supportedBackends = ['claude', 'codex'];
  const service = new UsageSummaryService({ registry,
    bridge: { sendPendingCommand: vi.fn(async ({ command }: { command: { message: { provider: string } } }) => providerSuccessResponse(command.message.provider, 20)) } as unknown as UsageSummaryBridge,
    pollIntervalMs: 300_000, sharedAccountGroups: [] });
  await service.collectOnce();
  expect((registry.createCommand as ReturnType<typeof vi.fn>).mock.calls.map(call => call[1].provider)).toEqual(['claude', 'codex']);
});
