import { describe, expect, it, vi } from "vitest";

import { chooseUsablePresetId } from "@soulstream/model-catalog";

import { parseStaticPreset, resolvePresetAvailability, type ModelPresetAvailability, type StaticModelPreset, ModelPresetAvailabilityService } from "../src/model/model_preset_availability.js";
import type {
  UsageSummaryProvider,
  UsageSummaryQuota,
  UsageSummarySnapshot,
} from "../src/usage/usage_summary_service.js";
import type { UsageSummaryClaudeAccount } from "../src/usage/provider_usage_wire.js";
import {
  getProviderLimitRejection,
  observeProviderExecution,
  type ProviderLimitProvider,
  type ProviderLimitRejection,
} from "../src/usage/provider_limit_rejection.js";
import type { NodeConnectionSnapshot } from "../src/node/registry_types.js";
import { sampleModelCatalogStore } from "./helpers/model_catalog.js";

const catalog = sampleModelCatalogStore();

const preset: StaticModelPreset = {
  id: "claude-mike",
  label: "Claude - Mike",
  backend: "claude",
  available: true,
  usage_provider: "claude",
  usage_model_id: "mike",
};
const tangoPreset: StaticModelPreset = { ...preset, id: "claude-tango", label: "Claude - Tango", usage_model_id: "model-tango" };
const quebecPreset: StaticModelPreset = {
  id: "codex-5.6-quebec",
  label: "Codex - 5.6 Quebec",
  backend: "codex",
  available: true,
  usage_provider: "codex",
  usage_model_id: "gpt-model-p",
};

const now = new Date("2026-07-28T03:00:00.000Z");
const nowSeconds = now.getTime() / 1_000;
const DAY = 24 * 60 * 60;
const T04 = "2026-07-28T04:00:00.000Z";
const T05 = "2026-07-28T05:00:00.000Z";
const T06 = "2026-07-28T06:00:00.000Z";
const T07 = "2026-07-28T07:00:00.000Z";
const seconds = (iso: string) => Math.floor(Date.parse(iso) / 1_000);

const UNAVAILABLE_HEADROOM = {
  status: "unavailable",
  headroom: null,
  remaining_percent: null,
  window_remaining_percent: null,
  resets_at: null,
  observed_at: null,
  quota_label: null,
  blocking_quota: null,
};

type Providers = UsageSummarySnapshot["nodes"][number]["providers"];
type PoolRejections = NonNullable<Parameters<typeof resolvePresetAvailability>[5]>;

function provider(
  overrides: Partial<UsageSummaryProvider> = {},
): UsageSummaryProvider {
  return {
    status: "auto",
    weeklyRemainingPercent: 50,
    weeklyResetAt: null,
    shortRemainingPercent: 50,
    shortResetAt: null,
    quotas: [],
    stale: false,
    fetchedAt: now.toISOString(),
    ...overrides,
  };
}

function summaryWith(providers: Partial<Providers>, stale = false): UsageSummarySnapshot {
  return {
    generatedAt: now.toISOString(),
    collectedAt: now.toISOString(),
    nodes: [
      {
        nodeId: "node-a",
        fetchedAt: now.toISOString(),
        stale,
        staleSince: stale ? now.toISOString() : null,
        providers: { claude: null, codex: null, antigravity: null, opencode_go: null, ...providers },
      },
    ],
  };
}

function summary(claude: UsageSummaryProvider | null, stale = false): UsageSummarySnapshot {
  return summaryWith({ claude: claude !== null && stale ? { ...claude, stale: true } : claude }, stale);
}

function quota(
  id: string,
  label: string,
  window: UsageSummaryQuota["window"],
  model: string | null,
  remainingPercent: number,
  resetAt: number,
): UsageSummaryQuota {
  return { id, label, window, model, remainingPercent, resetAt };
}

function exhaustedClaude(window: UsageSummaryQuota["window"]): UsageSummarySnapshot {
  return summary(provider({
    quotas: [quota("claude:weekly_scoped:mike", "Mike", window, "Mike", 0, nowSeconds + 3_600)],
  }));
}

function resolvePreset(
  target: StaticModelPreset,
  usage: UsageSummarySnapshot,
  rejectionValue: ProviderLimitRejection | null = null,
  poolRejections: PoolRejections = [],
): ModelPresetAvailability {
  return resolvePresetAvailability("node-a", target, usage, now, rejectionValue, poolRejections);
}

function resolve(
  usage: UsageSummarySnapshot,
  rejectionValue: ProviderLimitRejection | null = null,
  poolRejections: PoolRejections = [],
): ModelPresetAvailability {
  return resolvePreset(preset, usage, rejectionValue, poolRejections);
}

function poolRejection(
  accountId: string,
  scope: "all" | "mike",
  rejectedUntil: string,
  rateLimitType: string | null,
): PoolRejections[number] {
  return { accountId, scope, rejection: rejection(rejectedUntil, rateLimitType) };
}

function createService(options: {
  node?: object;
  nodeState?: object;
  usage?: UsageSummarySnapshot;
  limitRejection?: (nodeId: string, providerName: ProviderLimitProvider) => ProviderLimitRejection | null;
  accounts?: (nodeId: string, accounts: readonly UsageSummaryClaudeAccount[]) => readonly UsageSummaryClaudeAccount[];
} = {}): ModelPresetAvailabilityService {
  return new ModelPresetAvailabilityService(
    {
      getConnectedNode: () => options.node as NodeConnectionSnapshot | undefined,
      getNodeState: () => options.nodeState as NodeConnectionSnapshot | undefined,
    },
    {
      getSummary: () => options.usage ?? summary(null),
      getLimitRejection: options.limitRejection ?? (() => null),
      getClaudePoolAccountsForAvailability: options.accounts ?? ((_nodeId, accounts) => accounts),
    },
    catalog, () => now,
  );
}

function poolNode(capabilities: object = { claude_account_pool_v1: true }, presets: readonly object[] = [preset]) {
  return { nodeId: "node-a", capabilities, modelPresets: presets };
}

describe("resolvePresetAvailability", () => {
  it("keeps a node-advertised not_authenticated preset unavailable despite healthy Codex usage", () => {
    const advertised = {
      id: "codex-6.1-quebec",
      label: "Codex - 6.1 Quebec",
      backend: "codex",
      available: false,
      reason: "not_authenticated",
      usage_provider: "codex",
    };
    expect(parseStaticPreset(advertised)).toMatchObject({
      id: "codex-6.1-quebec",
      available: false,
      reason: "not_authenticated",
    });
    const service = createService({
      node: { nodeId: "node-a", modelPresets: [advertised] },
      usage: summaryWith({
        codex: provider({
          status: "auto",
          quotas: [quota("codex:weekly", "Codex", "7d", null, 80, nowSeconds + DAY)],
        }),
      }),
    });

    expect(service.listForNode("node-a")?.[0]).toMatchObject({
      id: "codex-6.1-quebec",
      available: false,
      reason: "not_authenticated",
      reason_label: "미인증",
      resets_at: null,
      usage_warning: false,
    });
  });

  it("blocks statically unresolved env before applying usage", () => {
    expect(resolvePreset(
      { ...preset, available: false, reason: "env_unresolved" },
      summary(provider()),
    )).toEqual({
      id: "claude-mike",
      label: "Claude - Mike",
      backend: "claude",
      available: false,
      reason: "env_unresolved",
      reason_label: "키 미설정",
      resets_at: null,
      usage_warning: false,
      weekly_headroom: UNAVAILABLE_HEADROOM,
    });
  });

  it("blocks not_configured as not_authenticated", () => {
    expect(resolve(summary(provider({ status: "not_configured" })))).toMatchObject({
      available: false,
      reason: "not_authenticated",
      reason_label: "미인증",
      usage_warning: false,
    });
  });

  it("keeps a pool node available when another authenticated account remains usable", () => {
    const result = resolve(
      summary(poolProvider([poolAccount("account-a"), poolAccount("account-b")])),
      null,
      [poolRejection("account-a", "all", T04, "five_hour")],
    );

    expect(result).toMatchObject({ available: true, reason: null, usage_warning: false });
  });

  it("applies a Mike-only rejection to Mike and leaves other Claude models available", () => {
    const usage = summary(poolProvider([poolAccount("account-a")]));
    const mikeRejection = [poolRejection("account-a", "mike", T04, "seven_day")];

    expect(resolve(usage, null, mikeRejection))
      .toMatchObject({ available: false, reason: "limit_rejected" });
    expect(resolvePreset(tangoPreset, usage, null, mikeRejection))
      .toMatchObject({ available: true, reason: null });
  });

  it("uses each account's maximum applicable reset and the pool's earliest finite reset", () => {
    const accounts = [
      poolAccount("account-a", { until: T05, scope: "all" }),
      poolAccount("account-b", { until: T04, scope: "all" }),
    ];
    const result = resolve(summary(poolProvider(accounts)), null, [
      poolRejection("account-a", "mike", T07, "seven_day"),
      poolRejection("account-b", "mike", T06, "seven_day"),
    ]);

    expect(result).toMatchObject({ available: false, reason: "limit_rejected", resets_at: T06 });
  });

  it("uses worker scope summaries for separate all and Mike recovery times", () => {
    const account = poolAccount("account-a", { until: T05, scope: "all" });
    const usage = summary(poolProvider([account], scopedPools(T05, T07)));

    expect(resolve(usage))
      .toMatchObject({ available: false, reason: "limit_rejected", resets_at: T07 });
    expect(resolve(usage, null, [poolRejection(account.id, "all", T05, "five_hour")]))
      .toMatchObject({ available: false, reason: "limit_rejected", resets_at: T07 });
    expect(resolvePreset(tangoPreset, usage))
      .toMatchObject({ available: false, reason: "limit_rejected", resets_at: T05 });
    expect(resolvePresetAvailability("node-a", preset, usage, new Date(T07)))
      .toMatchObject({ available: true, reason: null });
  });

  it("keeps known auth failures and scoped rejection evidence when usage is stale", () => {
    for (const authState of ["needs_relogin", "logging_in"] as const) {
      expect(resolve(summary(poolProvider([poolAccount("account-a", null, authState)]), true)))
        .toMatchObject({ available: false, reason: "not_authenticated", usage_warning: true });
    }

    expect(resolve(summary(poolProvider([poolAccount("account-a")], scopedPools(T05, T07)), true)))
      .toMatchObject({ available: false, reason: "limit_rejected", resets_at: T07, usage_warning: true });
  });

  it("keeps a finite recovery when another account is blocked indefinitely", () => {
    const result = resolve(summary(poolProvider([
      poolAccount("account-a", { until: null, scope: "all" }),
      poolAccount("account-b", { until: T06, scope: "all" }),
    ])));

    expect(result).toMatchObject({ available: false, reason: "limit_rejected", resets_at: T06 });
    expect(resolve(summary(poolProvider([poolAccount("account-a", { until: null, scope: "all" })]))))
      .toMatchObject({ available: false, reason: "limit_rejected", resets_at: null });
  });

  it("treats idle accounts as runnable and fully disabled or unauthenticated pools as unavailable", () => {
    expect(resolve(summary(poolProvider([poolAccount("account-a", null, "idle")]))))
      .toMatchObject({ available: true, reason: null, usage_warning: true });
    expect(resolve(summary(poolProvider([poolAccount("account-a", null, "needs_relogin")]))))
      .toMatchObject({ available: false, reason: "not_authenticated" });
    expect(resolve(summary(poolProvider([poolAccount("account-a", null, "ok", false)]))))
      .toMatchObject({ available: false, reason: "not_authenticated" });
  });

  it("uses a fresh provider authentication failure before a remembered rejection", () => {
    expect(resolve(summary(provider({ status: "not_configured" })), rejection(T04, "five_hour")))
      .toMatchObject({ available: false, reason: "not_authenticated", reason_label: "미인증" });
  });

  it.each([
    ["fresh usage", summary(provider()), "한도 거부 중"],
    ["stale usage", summary(provider(), true), "한도 거부 중"],
    ["missing provider", summary(null, true), "한도 거부 중"],
    ["provider error", summary(provider({ status: "error" })), "한도 거부 중"],
  ] as const)("blocks a live rejection despite %s", (_label, usage, expectedLabel) => {
    expect(resolve(usage, rejection(T04, "unknown"))).toMatchObject({
      available: false,
      reason: "limit_rejected",
      reason_label: expectedLabel,
      resets_at: T04,
      usage_warning: false,
    });
  });

  it.each([
    ["five_hour", "5시간 한도 거부 중"],
    ["seven_day", "7일 한도 거부 중"],
    ["seven_day_primary", "7일 한도 거부 중"],
    ["custom", "한도 거부 중"],
    [null, "한도 거부 중"],
  ] as const)("labels the %s provider rejection", (rateLimitType, expected) => {
    expect(resolve(summary(null, true), rejection(T04, rateLimitType)).reason_label).toBe(expected);
  });

  it.each([
    ["five_hour", "five_hour"],
    ["seven_day", "seven_day"],
    ["seven_day_primary", "seven_day"],
    ["custom", null],
    [null, null],
  ] as const)("reports the %s rejection window without a quota label", (rateLimitType, reasonWindow) => {
    expect(resolve(summary(null, true), rejection(T04, rateLimitType)))
      .toMatchObject({ reason: "limit_rejected", reason_window: reasonWindow, quota_label: null });
  });

  it("reports the rejected window for an account pool rejection", () => {
    expect(resolve(summary(poolProvider([poolAccount("account-a")])), null, [
      poolRejection("account-a", "mike", T04, "seven_day"),
    ])).toMatchObject({ reason: "limit_rejected", reason_window: "seven_day", quota_label: null });
  });

  it.each([
    ["5h", "five_hour"],
    ["7d", "seven_day"],
    ["168h", "seven_day"],
    ["monthly", null],
  ] as const)("reports the %s quota window and the provider quota label", (window, reasonWindow) => {
    expect(resolve(exhaustedClaude(window)))
      .toMatchObject({ reason: "quota_exhausted", reason_window: reasonWindow, quota_label: "Mike" });
  });

  it("expires a remembered rejection when now equals resetAt", () => {
    expect(resolve(summary(provider()), rejection(now.toISOString(), "five_hour")))
      .toMatchObject({ available: true, reason: null, usage_warning: false });
  });

  it("allows an active matching quota and exposes its reset as ISO", () => {
    expect(resolve(summary(provider({
      quotas: [quota("claude:weekly_scoped:mike", "Mike", "7d", "Mike", 0, seconds(T04))],
    })))).toMatchObject({
      available: true,
      reason: "quota_exhausted",
      reason_label: "7일 (Mike) 사용량 제한",
      resets_at: T04,
    });
  });

  it("uses the collector quota label instead of exposing raw window identities", () => {
    expect(resolvePreset(
      quebecPreset,
      summaryWith({ codex: provider({ quotas: [quota("codex:weekly", "7일", "168h", null, 0, seconds(T04))] }) }),
    )).toMatchObject({ available: true, reason_label: "7일 사용량 제한" });
  });

  it.each([
    {
      name: "Claude 5h",
      preset,
      providers: { claude: [quota("claude:five_hour", "5시간", "5h", null, 0, seconds(T04))] },
      expected: "5시간 사용량 제한",
    },
    {
      name: "Claude 7d",
      preset,
      providers: { claude: [quota("claude:seven_day", "7일", "7d", null, 0, seconds(T04))] },
      expected: "7일 사용량 제한",
    },
    {
      name: "Claude weekly_scoped Mike",
      preset,
      providers: { claude: [quota("claude:weekly_scoped:mike", "Mike", "7d", "Mike", 0, seconds(T04))] },
      expected: "7일 (Mike) 사용량 제한",
    },
    {
      name: "Codex 7d",
      preset: quebecPreset,
      providers: { codex: [quota("codex:7d", "7일", "168h", null, 0, seconds(T04))] },
      expected: "7일 사용량 제한",
    },
    {
      name: "Codex Spark 5h",
      preset: {
        id: "codex-spark",
        label: "Codex - Spark",
        backend: "codex" as const,
        available: true,
        usage_provider: "codex" as const,
        usage_model_id: "gpt-5.3-codex-spark",
      },
      providers: {
        codex: [quota("codex:gpt-5.3-codex-spark:primary", "GPT-5.3-Codex-Spark 5시간", "168h", "gpt-5.3-codex-spark", 0, seconds(T04))],
      },
      expected: "GPT-5.3-Codex-Spark 5시간 사용량 제한",
    },
  ])("renders the live quota label for $name", ({ preset: casePreset, providers, expected }) => {
    const usage = summaryWith(Object.fromEntries(
      Object.entries(providers).map(([name, quotas]) => [name, provider({ quotas })]),
    ) as Partial<Providers>);
    expect(resolvePreset(casePreset, usage).reason_label).toBe(expected);
  });

  it("self-releases an exhausted quota after its reset before the next poll", () => {
    expect(resolve(summary(provider({
      quotas: [quota("claude:five_hour", "5시간", "5h", null, 0, seconds("2026-07-28T02:59:59.000Z"))],
    })))).toMatchObject({ available: true, reason: null, usage_warning: false });
  });

  it("does not apply a model-scoped Codex quota to a different preset", () => {
    const usage = summaryWith({
      codex: provider({ quotas: [quota("codex:model:lunar", "Oscarr", "7d", "gpt-model-or", 0, seconds(T04))] }),
    });
    expect(resolvePreset(quebecPreset, usage))
      .toMatchObject({ available: true, reason: null, usage_warning: false });
  });

  it("uses the lowest applicable 7-day candidate and excludes short or other-model quotas", () => {
    const quotaResetAt = nowSeconds + 7 * DAY;
    const availability = resolve(summary(provider({
      weeklyRemainingPercent: 83,
      weeklyResetAt: nowSeconds + 565_488,
      observedAt: now.toISOString(),
      quotas: [
        quota("claude:five_hour", "5시간", "5h", null, 0, nowSeconds + 60),
        quota("claude:weekly:other", "Other model", "7d", "Other", 1, quotaResetAt),
        quota("claude:weekly:mike", "Mike", "168h", "Mike", 30, quotaResetAt),
      ],
    })));

    expect(availability.weekly_headroom).toEqual({
      status: "ok",
      headroom: -70,
      remaining_percent: 30,
      window_remaining_percent: 100,
      resets_at: new Date(quotaResetAt * 1_000).toISOString(),
      observed_at: now.toISOString(),
      quota_label: "Mike",
      blocking_quota: { label: "5시간 사용량 제한", resets_at: new Date((nowSeconds + 60) * 1_000).toISOString() },
    });
  });

  it("returns null headroom when the preset has no usage provider", () => {
    expect(resolvePreset(
      { ...preset, usage_provider: null },
      summary(provider({ weeklyRemainingPercent: 80 })),
    ).weekly_headroom).toBeNull();
  });

  it("keeps the last successful value and marks it stale with a stale node snapshot", () => {
    expect(resolve(summary(provider({
      weeklyRemainingPercent: 61,
      weeklyResetAt: nowSeconds + 7 * DAY,
      observedAt: now.toISOString(),
    }), true)).weekly_headroom).toMatchObject({
      status: "stale",
      headroom: -39,
      remaining_percent: 61,
    });
  });

  it.each([
    ["missing provider", summary(null)],
    ["provider error", summary(provider({ status: "error" }))],
    ["missing weekly numbers", summary(provider())],
  ])("marks %s weekly data unavailable", (_label, usage) => {
    expect(resolve(usage).weekly_headroom).toMatchObject({
      status: "unavailable",
      headroom: null,
      remaining_percent: null,
      window_remaining_percent: null,
    });
  });

  it.each([
    ["provider error", summary(provider({ status: "error" }))],
    ["stale snapshot", summary(provider({ status: "not_configured" }), true)],
  ])("keeps the preset selectable with a warning for %s", (_label, usage) => {
    expect(resolve(usage)).toMatchObject({ available: true, reason: null, usage_warning: true });
  });

  it("returns the per-account pool state on Claude pool presets", () => {
    const accountA = {
      ...poolAccount("account-a"),
      usage: {
        five_hour: null,
        seven_day: { used_percent: 40, resets_at: "2026-07-29T03:00:00.000Z" },
        scoped: [{ key: "mike", label: "Mike", used_percent: 20, resets_at: "2026-07-30T03:00:00.000Z" }],
      },
    };
    const accountB = {
      ...poolAccount("account-b", { until: T06, scope: "mike" }),
      usage: {
        five_hour: null,
        seven_day: { used_percent: 110, resets_at: 123 },
        scoped: "unknown" as unknown as [],
      },
    };
    const accountC = {
      ...poolAccount("account-c", { until: null, scope: "all" }),
      usage: { five_hour: null, seven_day: null, scoped: [] },
    };
    const usage = summary(poolProvider([accountA, accountB, accountC], {
      pool: poolAggregate(1, 3, null),
      scoped_pools: { mike: poolAggregate(0, 3, T06) },
    }));
    const rejections = [
      poolRejection("account-a", "all", T05, "five_hour"),
      poolRejection("account-b", "all", "2026-07-28T02:00:00.000Z", null),
    ];

    expect(resolvePreset(tangoPreset, usage, null, rejections).account_pool).toEqual({
      available_count: 1,
      total_count: 3,
      accounts: [
        poolRow("account-a", 60, "2026-07-29T03:00:00.000Z", true, T05),
        poolRow("account-b", 0, null, false, null),
        poolRow("account-c", null, null, true, null),
      ],
    });

    expect(resolve(usage, null, rejections).account_pool).toEqual({
      available_count: 0,
      total_count: 3,
      accounts: [
        poolRow("account-a", 80, "2026-07-30T03:00:00.000Z", true, T05),
        poolRow("account-b", null, null, true, T06),
        poolRow("account-c", null, null, true, null),
      ],
    });
  });

  it("warns only for the preset whose provider is stale on the same node", () => {
    const usage = summaryWith({
      claude: provider({ stale: false, fetchedAt: now.toISOString() }),
      codex: provider({ stale: true, fetchedAt: null }),
    }, true);
    const codexPreset: StaticModelPreset = {
      id: "codex-6.1-quebec",
      label: "Codex - 6.1 Quebec",
      backend: "codex",
      available: true,
      usage_provider: "codex",
      usage_model_id: "gpt-model-q",
    };

    expect(resolve(usage)).toMatchObject({ available: true, usage_warning: false });
    expect(resolvePreset(codexPreset, usage)).toMatchObject({ available: true, usage_warning: true });
  });
});

describe("ModelPresetAvailabilityService static offline resolution", () => {
  it("uses the node's cached static catalog to normalize an offline target", () => {
    const service = createService({
      nodeState: {
        nodeId: "node-offline", modelPresets: [{
          id: "codex-next", label: "Codex Next", backend: "codex", model: "gpt-codex-next",
          available: true, usage_provider: "codex", supported_efforts: ["high"], default_effort: "high",
        }],
      },
    });

    expect(service.resolveStaticForNode("node-offline", "codex-next", { requireAvailable: false }))
      .toMatchObject({ id: "codex-next", model: "gpt-codex-next", default_effort: "high" });
    expect(() => service.resolveStaticForNode("node-offline", "missing", { requireAvailable: false }))
      .toThrow("not advertised by node node-offline");
  });

  it("falls back to the shared static catalog when a remote node has never connected", () => {
    const service = createService();

    expect(service.resolveStaticForNode("node-never-seen", "gemini-4-lima", { requireAvailable: false }))
      .toMatchObject({
        id: "gemini-4-lima",
        label: "Gemini - 4 Lima",
        backend: "antigravity",
        model: "gemini-4-lima",
        available: false,
        default_effort: "high",
      });
    expect(() => service.resolveStaticForNode("node-never-seen", "gemini-4-lima", { requireAvailable: true }))
      .toThrow("not advertised by node node-never-seen");
  });
});

describe("ModelPresetAvailabilityService limit rejection", () => {
  it("keeps availability false for settings callers and reports the reset in the create error", () => {
    const activeRejection = rejection(T04, "five_hour");
    const service = createService({
      node: poolNode(),
      usage: summary(provider()),
      limitRejection: () => activeRejection,
    });

    expect(service.listForNode("node-a")?.[0]).toMatchObject({
      available: false,
      reason: "limit_rejected",
      reason_label: "5시간 한도 거부 중",
      resets_at: T04,
    });
    expect(() => service.requireAvailable("node-a", preset.id)).toThrowError(
      `Model preset '${preset.id}' is unavailable on node node-a: 5시간 한도 거부 중 (resets_at: ${T04})`,
    );
    expect(service.requireAvailable("node-a", preset.id, { allowLimitRejected: true }))
      .toMatchObject({ available: false, reason: "limit_rejected" });
  });

  it("uses UUID-correlated account observations when resolving pool availability", () => {
    const account = poolAccount("account-a");
    const observedAccount = {
      ...account,
      blocked: { until: T04, scope: "all" as const },
      peer_blocks: [{ until: T04, scope: "all" as const }],
      observed_at: "2026-07-28T03:30:00.000Z",
    };
    const getClaudePoolAccountsForAvailability = vi.fn(
      (_nodeId: string, accounts: readonly UsageSummaryClaudeAccount[]) =>
        accounts.map((candidate) => candidate.id === account.id ? observedAccount : candidate),
    );
    const service = createService({
      node: poolNode(),
      usage: summary(poolProvider([account])),
      accounts: getClaudePoolAccountsForAvailability,
    });

    expect(service.listForNode("node-a")?.[0]).toMatchObject({
      available: false,
      reason: "limit_rejected",
      resets_at: T04,
    });
    expect(getClaudePoolAccountsForAvailability).toHaveBeenCalledWith("node-a", [account]);
  });

  it("uses legacy scalar availability immediately after pool capability is withdrawn", () => {
    const getClaudePoolAccountsForAvailability = vi.fn(
      (_nodeId: string, accounts: readonly UsageSummaryClaudeAccount[]) => accounts,
    );
    const service = createService({
      node: poolNode({}),
      usage: summary(poolProvider([poolAccount("account-a", { until: T07, scope: "all" })], scopedPools(T07, T07))),
      accounts: getClaudePoolAccountsForAvailability,
    });

    expect(service.listForNode("node-a")?.[0]).toEqual({
      id: "claude-mike",
      label: "Claude - Mike",
      backend: "claude",
      available: true,
      reason: null,
      reason_label: null,
      resets_at: null,
      usage_warning: false,
      weekly_headroom: UNAVAILABLE_HEADROOM,
    });
    expect(getClaudePoolAccountsForAvailability).not.toHaveBeenCalled();
  });
});

describe("ModelPresetAvailabilityService usable preset selection", () => {
  const candidateIds = ["gemini-4-argon", "claude-sigma", "codex-6.1-quebec"];

  it.each([
    ["keeps the first preset when it has headroom",
      advertised([true, 50], [true, 60], [true, 80]), "gemini-4-argon"],
    ["keeps the first preset when no weekly quota is reported",
      advertised([true, null], [true, 60], [true, 80]), "gemini-4-argon"],
    ["moves past the first preset below the weekly floor",
      advertised([true, 0.33], [true, 60], [true, 80]), "claude-sigma"],
    ["uses the third preset when the first two are unavailable",
      advertised([true, 0.33], [false, null], [true, 83]), "codex-6.1-quebec"],
    ["uses the third preset when the first two are limit-rejected",
      advertised([false, null], [false, null], [true, 83]), "codex-6.1-quebec"],
    ["falls back to the first available preset when all are below the floor",
      advertised([true, 0.33], [true, 0.5], [true, 0.75]), "gemini-4-argon"],
    ["skips candidate presets the node does not advertise",
      advertised(undefined, [true, 60], [true, 80]), "claude-sigma"],
    ["chooses the first candidate when none is available",
      advertised([false, null], [false, null], [false, null]), "gemini-4-argon"],
  ])("%s", (_label, availability, expected) => {
    const service = createService();
    vi.spyOn(service, "listForNode").mockReturnValue(availability);
    expect(service.chooseUsablePreset("node-a", candidateIds)).toBe(expected);
  });
});

describe("chooseUsablePresetId", () => {
  const candidates = ["gemini-4-argon", "claude-sigma", "codex-6.1-quebec"];

  it("dedupes candidate ids preserving the first occurrence order", () => {
    expect(chooseUsablePresetId(
      [...candidates, "claude-sigma"],
      advertised([false, null], [true, 60], [true, 80]),
    )).toBe("claude-sigma");
  });

  it("keeps the first preset when it is available with headroom or no weekly quota", () => {
    expect(chooseUsablePresetId(candidates, advertised([true, 50], [true, 60], [true, 80])))
      .toBe("gemini-4-argon");
    expect(chooseUsablePresetId(candidates, advertised([true, null], [true, 60], [true, 80])))
      .toBe("gemini-4-argon");
  });

  it("moves past presets below the weekly floor or unavailable", () => {
    expect(chooseUsablePresetId(candidates, advertised([true, 0.33], [false, null], [true, 83])))
      .toBe("codex-6.1-quebec");
  });

  it("falls back to the first available preset when all are below the floor", () => {
    expect(chooseUsablePresetId(candidates, advertised([true, 0.33], [true, 0.5], [true, 0.75])))
      .toBe("gemini-4-argon");
  });

  it("skips candidate presets the node does not advertise", () => {
    expect(chooseUsablePresetId(candidates, advertised(undefined, [true, 60], [true, 80])))
      .toBe("claude-sigma");
  });

  it("chooses the first candidate when nothing is advertised or available", () => {
    expect(chooseUsablePresetId(candidates, [])).toBe("gemini-4-argon");
    expect(chooseUsablePresetId(candidates, advertised([false, null], [false, null], [false, null])))
      .toBe("gemini-4-argon");
  });

  it("honors a custom headroom floor", () => {
    expect(chooseUsablePresetId(candidates, advertised([true, 50], [true, 60]), 60))
      .toBe("claude-sigma");
  });
});

type AvailabilitySpec = readonly [available: boolean, remainingPercent: number | null] | undefined;

function advertised(...specs: AvailabilitySpec[]): ModelPresetAvailability[] {
  const ids = ["gemini-4-argon", "claude-sigma", "codex-6.1-quebec"];
  return specs.flatMap((spec, index) =>
    spec === undefined ? [] : [presetAvailability(ids[index]!, spec[0], spec[1])]);
}

function presetAvailability(
  id: string,
  available: boolean,
  remainingPercent: number | null,
): ModelPresetAvailability {
  return {
    id,
    label: id,
    backend: id === "gemini-4-argon" ? "antigravity" : id === "claude-sigma" ? "claude" : "codex",
    available,
    reason: available ? null : "limit_rejected",
    reason_label: available ? null : "한도 거부 중",
    resets_at: null,
    usage_warning: false,
    weekly_headroom: remainingPercent === null ? null : {
      status: "ok",
      headroom: remainingPercent,
      remaining_percent: remainingPercent,
      window_remaining_percent: remainingPercent,
      resets_at: null,
      observed_at: now.toISOString(),
      quota_label: "7일",
      blocking_quota: null,
    },
  };
}

function rejection(rejectedUntil: string | null, rateLimitType: string | null): ProviderLimitRejection {
  return { rejectedUntil, rateLimitType, observedAt: "2026-07-28T02:59:00.000Z" };
}

function scopedPools(allAt: string, mikeAt: string) {
  return { pool: poolAggregate(0, 1, allAt), scoped_pools: { mike: poolAggregate(0, 1, mikeAt) } };
}

function poolProvider(
  accounts: readonly UsageSummaryClaudeAccount[],
  overrides: {
    pool?: NonNullable<UsageSummaryProvider["pool"]>;
    scoped_pools?: UsageSummaryProvider["scoped_pools"];
  } = {},
): UsageSummaryProvider {
  return provider({
    mode: "pool",
    accounts,
    pool: overrides.pool ?? poolAggregateForAccounts(accounts, "all"),
    scoped_pools: overrides.scoped_pools ?? { mike: poolAggregateForAccounts(accounts, "mike") },
  });
}

function poolAggregate(
  available_count: number,
  total_count: number,
  earliest_available_at: string | null,
): NonNullable<UsageSummaryProvider["pool"]> {
  return {
    available_count,
    total_count,
    best_weekly_remaining_percent: null,
    best_weekly_resets_at: null,
    earliest_available_at,
  };
}

function poolAggregateForAccounts(
  accounts: readonly UsageSummaryClaudeAccount[],
  scope: "all" | "mike",
): NonNullable<UsageSummaryProvider["pool"]> {
  const enabled = accounts.filter((account) => account.enabled);
  const eligible = enabled.filter((account) =>
    account.auth_state === "ok" || account.auth_state === "idle");
  const blocked = eligible.filter((account) => account.blocked !== null && (
    account.blocked.scope === "all" || scope === "mike"
  ));
  const available = eligible.length - blocked.length;
  const finiteResets = blocked
    .map((account) => account.blocked?.until)
    .filter((value): value is string => value !== null && value !== undefined)
    .sort((left, right) => Date.parse(left) - Date.parse(right));
  return poolAggregate(enabled.length > 0 ? available : 0, enabled.length,
    available === 0 ? finiteResets[0] ?? null : null);
}

function poolAccount(
  id: string,
  blocked: { until: string | null; scope: "all" | "mike" } | null = null,
  auth_state: "ok" | "idle" | "needs_relogin" | "logging_in" = "ok",
  enabled = true,
) {
  return {
    id,
    email: `${id}@example.com`,
    plan: null,
    enabled,
    priority: null,
    auth_state,
    usage: { five_hour: null, seven_day: null, scoped: [] },
    observed_at: null,
    blocked,
    active_sessions: 0,
  } as const;
}

function poolRow(
  id: string,
  remaining_percent: number | null,
  resets_at: string | null,
  blocked: boolean,
  blocked_until: string | null,
) {
  return {
    id,
    email: `${id}@example.com`,
    plan: null,
    enabled: true,
    auth_state: "ok",
    active_sessions: 0,
    remaining_percent,
    resets_at,
    blocked,
    blocked_until,
  };
}

const antigravityQuota = quota("antigravity:gemini:weekly", "7일", "7d", null, 90, nowSeconds + DAY);

function antigravityPreset(id: string) {
  return { ...preset, id, backend: "antigravity" as const, usage_provider: "antigravity" as const, usage_model_id: id };
}

it("uses Antigravity group quotas for both presets and existing availability states", () => {
  const agy = provider({ quotas: [antigravityQuota] });
  for (const id of ["gemini-3.8-uniform", "gemini-4-argon"]) {
    const agyPreset = antigravityPreset(id);
    const result = resolvePreset(agyPreset, summaryWith({ antigravity: agy }));
    expect(result.available).toBe(true);
    expect(result.weekly_headroom?.headroom).toEqual(expect.any(Number));
    expect(resolvePreset(agyPreset, summaryWith({ antigravity: { ...agy, stale: true } }, true)).usage_warning).toBe(true);
    expect(resolvePreset(agyPreset, summaryWith({ antigravity: provider({ status: "not_configured" }) })).available).toBe(false);
    expect(resolvePreset(agyPreset, summaryWith({
      antigravity: provider({ quotas: [{ ...antigravityQuota, remainingPercent: 0 }] }),
    })).available).toBe(true);
  }
});

it("accepts advertised Antigravity presets in the shared node-list API availability service", () => {
  const presets = ["gemini-3.8-uniform", "gemini-4-argon"].map(antigravityPreset);
  const service = createService({
    node: { nodeId: "node-a", modelPresets: presets },
    usage: summaryWith({ antigravity: provider({ quotas: [antigravityQuota] }) }),
  });
  expect(service.listForNode("node-a")).toEqual(presets.map(p => expect.objectContaining({ id: p.id, backend: "antigravity", available: true, weekly_headroom: expect.objectContaining({ headroom: expect.any(Number), remaining_percent: 90 }) })));
  expect(service.requireAvailable("node-a", "gemini-4-argon").id).toBe("gemini-4-argon");
});

it("rejects an Antigravity preset after quota error and selects the usable fallback", () => {
  const memory = new Map<string, ProviderLimitRejection>();
  const sharedAccountGroups: Array<{ provider: string; nodeIds: readonly string[] }> = [];
  observeProviderExecution({
    memory,
    sharedAccountGroups,
    event: {
      nodeId: "node-a",
      eventType: "error",
      payload: { type: "error", error_code: "antigravity_quota_exceeded", resets_at: T04 },
      createdAt: "2026-07-28T02:59:00.000Z",
    },
    now,
  });

  const presets: StaticModelPreset[] = [
    { id: "gemini-4-argon", label: "Gemini - 4 Argon", backend: "antigravity", available: true,
      usage_provider: "antigravity", usage_model_id: "gemini-4-argon" },
    { id: "claude-sigma", label: "Claude - Sigma", backend: "claude", available: true,
      usage_provider: "claude", usage_model_id: "claude-sigma" },
    { id: "codex-6.1-quebec", label: "Codex - 6.1 Quebec", backend: "codex", available: true,
      usage_provider: "codex", usage_model_id: "gpt-model-q" },
  ];
  const resetSeconds = seconds(T04);
  const service = createService({
    node: { nodeId: "node-a", modelPresets: presets },
    usage: summaryWith({
      claude: provider({ quotas: [quota("claude:weekly", "7일", "7d", "claude-sigma", 0, resetSeconds)] }),
      codex: provider({ quotas: [quota("codex:weekly", "7일", "7d", "gpt-model-q", 81, resetSeconds)] }),
      antigravity: provider({ quotas: [quota("antigravity:weekly", "7일", "7d", "gemini-4-argon", 90, resetSeconds)] }),
    }),
    limitRejection: (nodeId, providerName) => getProviderLimitRejection({
      memory,
      sharedAccountGroups,
      nodeId,
      provider: providerName,
      now,
    }),
  });

  expect(service.resolveForNode("node-a", "gemini-4-argon")).toMatchObject({
    available: false,
    reason: "limit_rejected",
    resets_at: T04,
  });
  expect(service.chooseUsablePreset("node-a", ["gemini-4-argon", "claude-sigma", "codex-6.1-quebec"]))
    .toBe("codex-6.1-quebec");
});

describe("OpenCode Go preset availability", () => {
  const goPreset: StaticModelPreset = {
    id: "deepseek-uniform-4.1",
    label: "DeepSeek - Flash 4.1",
    backend: "claude",
    available: true,
    usage_provider: "opencode_go",
    usage_model_id: "deepseek-v4.1-flash",
  };
  const weeklyResetAt = nowSeconds + 3 * DAY;
  const rollingResetAt = weeklyResetAt - 3 * DAY;
  const monthlyResetAt = weeklyResetAt + 20 * DAY;
  const rolling = (remaining: number) => quota("opencode_go:rolling", "5시간", "5h", null, remaining, rollingResetAt);
  const weekly = (remaining: number) => quota("opencode_go:weekly", "7일", "7d", null, remaining, weeklyResetAt);
  const monthly = (remaining: number) => quota("opencode_go:monthly", "월", "monthly", null, remaining, monthlyResetAt);

  function goAvailability(overrides: Partial<UsageSummaryProvider> = {}): ModelPresetAvailability {
    return resolvePreset(goPreset, summaryWith({
      opencode_go: provider({
        weeklyRemainingPercent: 82,
        weeklyResetAt,
        shortRemainingPercent: 98,
        shortResetAt: rollingResetAt,
        quotas: [rolling(98), weekly(82), monthly(91)],
        ...overrides,
      }),
    }));
  }

  it("resolves the weekly headroom from the collector-shaped sample", () => {
    const availability = goAvailability();
    expect(availability.usage_provider).toBe("opencode_go");

    expect(availability).toMatchObject({
      id: "deepseek-uniform-4.1",
      available: true,
      reason: null,
      usage_warning: false,
    });
    expect(availability.weekly_headroom).toMatchObject({
      status: "ok",
      remaining_percent: 82,
      quota_label: "7일",
    });
  });

  it("reports a rate-limited 5시간 window as quota_exhausted with its label", () => {
    const availability = goAvailability({ shortRemainingPercent: 0, quotas: [rolling(0), weekly(82)] });

    expect(availability).toMatchObject({
      available: false,
      reason: "quota_exhausted",
      reason_label: "5시간 사용량 제한",
    });
    expect(availability.resets_at).toBe(new Date(rollingResetAt * 1_000).toISOString());
  });

  it("reports an exhausted monthly quota as blocking_quota while the 7-day window stays ok", () => {
    const availability = goAvailability({ quotas: [weekly(82), monthly(0)] });

    expect(availability.weekly_headroom).toMatchObject({
      status: "ok",
      remaining_percent: 82,
      blocking_quota: { label: "월 사용량 제한", resets_at: new Date(monthlyResetAt * 1_000).toISOString() },
    });
    expect(availability).toMatchObject({ available: false, reason: "quota_exhausted", reason_label: "월 사용량 제한" });
  });

  it("leaves blocking_quota null when only the 7-day window is exhausted or the usage is stale", () => {
    const weeklyOut = goAvailability({ quotas: [weekly(0)] });
    expect(weeklyOut.reason).toBe("quota_exhausted");
    expect(weeklyOut.weekly_headroom?.blocking_quota).toBeNull();

    const stale = goAvailability({ stale: true, quotas: [monthly(0)] });
    expect(stale.weekly_headroom?.blocking_quota).toBeNull();
  });

  it("keeps the preset selectable with a warning when the Go usage request failed", () => {
    const availability = goAvailability({
      status: "error",
      weeklyRemainingPercent: null,
      weeklyResetAt: null,
      quotas: [],
    });

    expect(availability).toMatchObject({ available: true, reason: null, usage_warning: true });
    expect(availability.weekly_headroom).toMatchObject({ status: "unavailable", remaining_percent: null });
  });
});

it("limits quota to usable accounts and requires backend access for a custom endpoint", () => {
  const service = createService({
    node: poolNode(undefined, [preset, { ...preset, id: "kimi-victor" }]),
    usage: summary(poolProvider([
      { ...poolAccount("a"), usage: { five_hour: {used_percent: 100, resets_at: T05}, seven_day: null } },
      poolAccount("b"),
    ])),
  });
  const list = (ids: string[]) => service.listForNode("node-a", {
    useScope: () => ({ kind: "accounts", accountIds: ids }),
    canSetUp: () => true,
  });
  expect(list(["a"])?.[0]).toMatchObject({ available: false, account_pool: { total_count: 1 } });
  expect(list([])?.[0]).toMatchObject({ available: false, reason: "no_account_permission" });
  expect(list(["a"])?.[1]).toMatchObject({ available: false, reason: "no_account_permission" });
  expect(service.listForNode("node-a", {
    useScope: () => ({ kind: "all_except", deniedAccountIds: ["b"] }),
    canSetUp: () => false,
  })?.[1]).toMatchObject({ available: true });
});

it("keeps an idle account usable and respects a worker block on the only usable account", () => {
  const list = (account: UsageSummaryClaudeAccount) => createService({
    node: poolNode(), usage: summary(poolProvider([account, poolAccount("other")])),
  }).listForNode("node-a", {
    useScope: () => ({ kind: "accounts", accountIds: ["a"] }), canSetUp: () => false,
  })?.[0];
  expect(list(poolAccount("a", null, "idle"))?.available).toBe(true);
  expect(list(poolAccount("a", {scope: "all", until: T05}))).toMatchObject({
    available: false, resets_at: T05,
  });
});

it("scopes worker requests to the session host and excludes setup rights", async () => {
  const { default: fastify } = await import("fastify");
  const { registerNodeAgentProfileRoutes } = await import("../src/node/node_agent_profile_routes.js");
  const app = fastify();
  const service = createService({
    node: poolNode({ claude_account_pool_v1: true, non_admin_sandbox_v1: true },
      [preset, tangoPreset, { ...preset, id: "kimi-victor" }, quebecPreset]),
    usage: summary(poolProvider([poolAccount("a"), poolAccount("b", { scope: "all", until: T05 })])),
  });
  registerNodeAgentProfileRoutes(app, {
    provider: { listAgentProfiles: vi.fn(), getUserPortrait: vi.fn(), previewAgentContext: vi.fn() },
    modelPresetProvider: service,
    sessionAccess: {
      worker: request => request.headers.worker as string,
      node: async id => id === "missing" ? undefined : id === "remote" ? "node-b" : "node-a",
      viewer: async id => ({
        restricted: id !== "admin",
        canSetUp: () => true,
        useScope: () => id === "admin" ? { kind: "all" } : id === "except"
          ? { kind: "all_except", deniedAccountIds: ["a"] } : { kind: "accounts", accountIds: ["b"] },
      }),
    },
  });
  const get = (id = "", worker = "node-a") => app.inject({
    url: "/api/nodes/node-a/model-presets" + (id ? "?refresh=1&session_id=" + id : ""), headers: { worker },
  });
  try {
    expect((await get("b", "node-b")).statusCode).toBe(403);
    expect((await get("b", "")).statusCode).toBe(403);
    expect((await get("remote")).statusCode).toBe(403);
    expect((await get("missing")).statusCode).toBe(404);
    expect((await get()).json().model_presets).toEqual(service.listForNode("node-a"));
    expect((await get("b")).json().model_presets).toMatchObject([
      { available: false, resets_at: T05 }, { available: false, resets_at: T05 },
      { available: false, reason: "no_account_permission" }, { available: false },
    ]);
    expect((await get("except")).json().model_presets[2].available).toBe(true);
    expect((await get("admin")).json().model_presets.map((p: ModelPresetAvailability) => p.available))
      .toEqual([true, true, true, true]);
  } finally { await app.close(); }
});

it("keeps a rejected node unavailable without a fresh usage sample", () => {
  const service = new ModelPresetAvailabilityService({
    getConnectedNode: () => poolNode({}, [quebecPreset]) as unknown as NodeConnectionSnapshot,
  }, {
    getSummary: () => summary(null), getLimitRejection: () => null,
    getClaudePoolAccountsForAvailability: () => [],
    isAuthRequired: (node, provider) => node === "node-a" && provider === "codex",
  }, catalog, () => now);
  expect(service.resolveForNode("node-a", quebecPreset.id)).toMatchObject({ available: false, reason: "not_authenticated" });
});
