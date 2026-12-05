import { describe, expect, it, vi } from "vitest";

import { chooseUsablePresetId } from "@soulstream/model-catalog";

import { resolvePresetAvailability, type ModelPresetAvailability, type StaticModelPreset, ModelPresetAvailabilityService } from "../src/model/model_preset_availability.js";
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

const now = new Date("2026-07-28T03:00:00.000Z");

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

function summary(
  claude: UsageSummaryProvider | null,
  stale = false,
): UsageSummarySnapshot {
  return {
    generatedAt: now.toISOString(),
    collectedAt: now.toISOString(),
    nodes: [
      {
        nodeId: "node-a",
        fetchedAt: now.toISOString(),
        stale,
        staleSince: stale ? now.toISOString() : null,
        providers: {
          claude: markProviderStale(claude, stale),
          codex: null,
          antigravity: null,
          opencode_go: null,
        },
      },
    ],
  };
}

function markProviderStale(
  value: UsageSummaryProvider | null,
  stale: boolean,
): UsageSummaryProvider | null {
  return value === null || !stale ? value : { ...value, stale: true };
}

function quotaSummary(
  providerName: "claude" | "codex",
  quota: UsageSummaryQuota,
): UsageSummarySnapshot {
  const providers = {
    claude: null,
    codex: null,
    antigravity: null,
    opencode_go: null,
  } as {
    claude: UsageSummaryProvider | null;
    codex: UsageSummaryProvider | null;
    antigravity: UsageSummaryProvider | null;
    opencode_go: UsageSummaryProvider | null;
  };
  providers[providerName] = provider({ quotas: [quota] });
  return {
    ...summary(null),
    nodes: [{
      nodeId: "node-a",
      fetchedAt: now.toISOString(),
      stale: false,
      staleSince: null,
      providers,
    }],
  };
}

describe("resolvePresetAvailability", () => {
  it("blocks statically unresolved env before applying usage", () => {
    expect(resolvePresetAvailability(
      "node-a",
      { ...preset, available: false, reason: "env_unresolved" },
      summary(provider()),
      now,
    )).toEqual({
      id: "claude-mike",
      label: "Claude - Mike",
      backend: "claude",
      available: false,
      reason: "env_unresolved",
      reason_label: "키 미설정",
      resets_at: null,
      usage_warning: false,
      weekly_headroom: {
        status: "unavailable",
        headroom: null,
        remaining_percent: null,
        window_remaining_percent: null,
        resets_at: null,
        observed_at: null,
        quota_label: null,
        blocking_quota: null,
      },
    });
  });

  it("blocks not_configured as not_authenticated", () => {
    expect(resolvePresetAvailability(
      "node-a",
      preset,
      summary(provider({ status: "not_configured" })),
      now,
    )).toMatchObject({
      available: false,
      reason: "not_authenticated",
      reason_label: "미인증",
      usage_warning: false,
    });
  });

  it("keeps a pool node available when another authenticated account remains usable", () => {
    const result = resolvePresetAvailability(
      "node-a",
      preset,
      summary(poolProvider([poolAccount("account-a"), poolAccount("account-b")])),
      now,
      null,
      [{ accountId: "account-a", scope: "all", rejection: rejection("2026-07-28T04:00:00.000Z", "five_hour") }],
    );

    expect(result).toMatchObject({ available: true, reason: null, usage_warning: false });
  });

  it("applies a Mike-only rejection to Mike and leaves other Claude models available", () => {
    const usage = summary(poolProvider([poolAccount("account-a")]));
    const mikeRejection = [{
      accountId: "account-a",
      scope: "mike" as const,
      rejection: rejection("2026-07-28T04:00:00.000Z", "seven_day"),
    }];

    expect(resolvePresetAvailability("node-a", preset, usage, now, null, mikeRejection))
      .toMatchObject({ available: false, reason: "limit_rejected" });
    expect(resolvePresetAvailability(
      "node-a",
      { ...preset, id: "claude-tango", label: "Claude - Tango", usage_model_id: "model-tango" },
      usage,
      now,
      null,
      mikeRejection,
    )).toMatchObject({ available: true, reason: null });
  });

  it("uses each account's maximum applicable reset and the pool's earliest finite reset", () => {
    const accounts = [
      poolAccount("account-a", { until: "2026-07-28T05:00:00.000Z", scope: "all" }),
      poolAccount("account-b", { until: "2026-07-28T04:00:00.000Z", scope: "all" }),
    ];
    const result = resolvePresetAvailability(
      "node-a",
      preset,
      summary(poolProvider(accounts)),
      now,
      null,
      [
        { accountId: "account-a", scope: "mike", rejection: rejection("2026-07-28T07:00:00.000Z", "seven_day") },
        { accountId: "account-b", scope: "mike", rejection: rejection("2026-07-28T06:00:00.000Z", "seven_day") },
      ],
    );

    expect(result).toMatchObject({
      available: false,
      reason: "limit_rejected",
      resets_at: "2026-07-28T06:00:00.000Z",
    });
  });

  it("uses worker scope summaries for separate all and Mike recovery times", () => {
    const account = poolAccount("account-a", { until: "2026-07-28T05:00:00.000Z", scope: "all" });
    const usage = summary(poolProvider([account], {
      pool: poolAggregate(0, 1, "2026-07-28T05:00:00.000Z"),
      scoped_pools: { mike: poolAggregate(0, 1, "2026-07-28T07:00:00.000Z") },
    }));
    const allScopeEvent = [{
      accountId: account.id,
      scope: "all" as const,
      rejection: rejection("2026-07-28T05:00:00.000Z", "five_hour"),
    }];

    expect(resolvePresetAvailability("node-a", preset, usage, now))
      .toMatchObject({ available: false, reason: "limit_rejected", resets_at: "2026-07-28T07:00:00.000Z" });
    expect(resolvePresetAvailability("node-a", preset, usage, now, null, allScopeEvent))
      .toMatchObject({ available: false, reason: "limit_rejected", resets_at: "2026-07-28T07:00:00.000Z" });
    expect(resolvePresetAvailability(
      "node-a",
      { ...preset, id: "claude-tango", label: "Claude - Tango", usage_model_id: "model-tango" },
      usage,
      now,
    )).toMatchObject({ available: false, reason: "limit_rejected", resets_at: "2026-07-28T05:00:00.000Z" });
    expect(resolvePresetAvailability(
      "node-a",
      preset,
      usage,
      new Date("2026-07-28T07:00:00.000Z"),
    )).toMatchObject({ available: true, reason: null });
  });

  it("keeps known auth failures and scoped rejection evidence when usage is stale", () => {
    for (const authState of ["needs_relogin", "logging_in"] as const) {
      expect(resolvePresetAvailability(
        "node-a",
        preset,
        summary(poolProvider([poolAccount("account-a", null, authState)]), true),
        now,
      )).toMatchObject({
        available: false,
        reason: "not_authenticated",
        usage_warning: true,
      });
    }

    expect(resolvePresetAvailability(
      "node-a",
      preset,
      summary(poolProvider([poolAccount("account-a")], {
        pool: poolAggregate(0, 1, "2026-07-28T05:00:00.000Z"),
        scoped_pools: { mike: poolAggregate(0, 1, "2026-07-28T07:00:00.000Z") },
      }), true),
      now,
    )).toMatchObject({
      available: false,
      reason: "limit_rejected",
      resets_at: "2026-07-28T07:00:00.000Z",
      usage_warning: true,
    });
  });

  it("keeps a finite recovery when another account is blocked indefinitely", () => {
    const result = resolvePresetAvailability(
      "node-a",
      preset,
      summary(poolProvider([
        poolAccount("account-a", { until: null, scope: "all" }),
        poolAccount("account-b", { until: "2026-07-28T06:00:00.000Z", scope: "all" }),
      ])),
      now,
    );

    expect(result).toMatchObject({ available: false, reason: "limit_rejected", resets_at: "2026-07-28T06:00:00.000Z" });
    expect(resolvePresetAvailability(
      "node-a", preset, summary(poolProvider([poolAccount("account-a", { until: null, scope: "all" })])), now,
    )).toMatchObject({ available: false, reason: "limit_rejected", resets_at: null });
  });

  it("treats idle accounts as runnable and fully disabled or unauthenticated pools as unavailable", () => {
    expect(resolvePresetAvailability(
      "node-a", preset, summary(poolProvider([poolAccount("account-a", null, "idle")])), now,
    )).toMatchObject({ available: true, reason: null, usage_warning: true });
    expect(resolvePresetAvailability(
      "node-a", preset, summary(poolProvider([poolAccount("account-a", null, "needs_relogin")])), now,
    )).toMatchObject({ available: false, reason: "not_authenticated" });
    expect(resolvePresetAvailability(
      "node-a", preset, summary(poolProvider([poolAccount("account-a", null, "ok", false)])), now,
    )).toMatchObject({ available: false, reason: "not_authenticated" });
  });

  it("uses a fresh provider authentication failure before a remembered rejection", () => {
    expect(resolvePresetAvailability(
      "node-a",
      preset,
      summary(provider({ status: "not_configured" })),
      now,
      rejection("2026-07-28T04:00:00.000Z", "five_hour"),
    )).toMatchObject({
      available: false,
      reason: "not_authenticated",
      reason_label: "미인증",
    });
  });

  it.each([
    ["fresh usage", summary(provider()), "한도 거부 중"],
    ["stale usage", summary(provider(), true), "한도 거부 중"],
    ["missing provider", summary(null, true), "한도 거부 중"],
    ["provider error", summary(provider({ status: "error" })), "한도 거부 중"],
  ] as const)("blocks a live rejection despite %s", (_label, usage, expectedLabel) => {
    expect(resolvePresetAvailability(
      "node-a",
      preset,
      usage,
      now,
      rejection("2026-07-28T04:00:00.000Z", "unknown"),
    )).toMatchObject({
      available: false,
      reason: "limit_rejected",
      reason_label: expectedLabel,
      resets_at: "2026-07-28T04:00:00.000Z",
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
    expect(resolvePresetAvailability(
      "node-a",
      preset,
      summary(null, true),
      now,
      rejection("2026-07-28T04:00:00.000Z", rateLimitType),
    ).reason_label).toBe(expected);
  });

  it.each([
    ["five_hour", "five_hour"],
    ["seven_day", "seven_day"],
    ["seven_day_primary", "seven_day"],
    ["custom", null],
    [null, null],
  ] as const)("reports the %s rejection window without a quota label", (rateLimitType, reasonWindow) => {
    expect(resolvePresetAvailability(
      "node-a",
      preset,
      summary(null, true),
      now,
      rejection("2026-07-28T04:00:00.000Z", rateLimitType),
    )).toMatchObject({ reason: "limit_rejected", reason_window: reasonWindow, quota_label: null });
  });

  it("reports the rejected window for an account pool rejection", () => {
    expect(resolvePresetAvailability("node-a", preset, summary(poolProvider([poolAccount("account-a")])), now, null, [
      { accountId: "account-a", scope: "mike" as const, rejection: rejection("2026-07-28T04:00:00.000Z", "seven_day") },
    ])).toMatchObject({ reason: "limit_rejected", reason_window: "seven_day", quota_label: null });
  });

  it.each([
    ["5h", "five_hour"],
    ["7d", "seven_day"],
    ["168h", "seven_day"],
    ["monthly", null],
  ] as const)("reports the %s quota window and the provider quota label", (window, reasonWindow) => {
    expect(resolvePresetAvailability(
      "node-a",
      preset,
      summary(provider({ quotas: [{ id: "claude:weekly_scoped:mike", label: "Mike", window, model: "Mike",
        remainingPercent: 0, resetAt: Math.floor(now.getTime() / 1_000) + 3_600 }] })),
      now,
    )).toMatchObject({ reason: "quota_exhausted", reason_window: reasonWindow, quota_label: "Mike" });
  });

  it("expires a remembered rejection when now equals resetAt", () => {
    expect(resolvePresetAvailability(
      "node-a",
      preset,
      summary(provider()),
      now,
      rejection(now.toISOString(), "five_hour"),
    )).toMatchObject({ available: true, reason: null, usage_warning: false });
  });

  it("allows an active matching quota and exposes its reset as ISO", () => {
    const resetAt = Math.floor(Date.parse("2026-07-28T04:00:00.000Z") / 1_000);
    expect(resolvePresetAvailability(
      "node-a",
      preset,
      summary(provider({
        quotas: [
          {
            id: "claude:weekly_scoped:mike",
            label: "Mike",
            window: "7d",
            model: "Mike",
            remainingPercent: 0,
            resetAt,
          },
        ],
      })),
      now,
    )).toMatchObject({
      available: true,
      reason: "quota_exhausted",
      reason_label: "7일 (Mike) 사용량 제한",
      resets_at: "2026-07-28T04:00:00.000Z",
    });
  });

  it("uses the collector quota label instead of exposing raw window identities", () => {
    const resetAt = Math.floor(Date.parse("2026-07-28T04:00:00.000Z") / 1_000);
    expect(resolvePresetAvailability(
      "node-a",
      {
        id: "codex-5.6-quebec",
        label: "Codex - 5.6 Quebec",
        backend: "codex",
        available: true,
        usage_provider: "codex",
        usage_model_id: "gpt-model-p",
      },
      {
        ...summary(null),
        nodes: [{
          nodeId: "node-a",
          fetchedAt: now.toISOString(),
          stale: false,
          staleSince: null,
          providers: {
            claude: null,
            codex: provider({
              quotas: [{
                id: "codex:weekly",
                label: "7일",
                window: "168h",
                model: null,
                remainingPercent: 0,
                resetAt,
              }],
            }),
            antigravity: null,
            opencode_go: null,
          },
        }],
      },
      now,
    )).toMatchObject({
      available: true,
      reason_label: "7일 사용량 제한",
    });
  });

  it.each([
    {
      name: "Claude 5h",
      preset,
      providerName: "claude" as const,
      quota: {
        id: "claude:five_hour",
        label: "5시간",
        window: "5h",
        model: null,
        remainingPercent: 0,
        resetAt: Math.floor(Date.parse("2026-07-28T04:00:00.000Z") / 1_000),
      },
      expected: "5시간 사용량 제한",
    },
    {
      name: "Claude 7d",
      preset,
      providerName: "claude" as const,
      quota: {
        id: "claude:seven_day",
        label: "7일",
        window: "7d",
        model: null,
        remainingPercent: 0,
        resetAt: Math.floor(Date.parse("2026-07-28T04:00:00.000Z") / 1_000),
      },
      expected: "7일 사용량 제한",
    },
    {
      name: "Claude weekly_scoped Mike",
      preset,
      providerName: "claude" as const,
      quota: {
        id: "claude:weekly_scoped:mike",
        label: "Mike",
        window: "7d",
        model: "Mike",
        remainingPercent: 0,
        resetAt: Math.floor(Date.parse("2026-07-28T04:00:00.000Z") / 1_000),
      },
      expected: "7일 (Mike) 사용량 제한",
    },
    {
      name: "Codex 7d",
      preset: {
        id: "codex-5.6-quebec",
        label: "Codex - 5.6 Quebec",
        backend: "codex" as const,
        available: true,
        usage_provider: "codex" as const,
        usage_model_id: "gpt-model-p",
      },
      providerName: "codex" as const,
      quota: {
        id: "codex:7d",
        label: "7일",
        window: "168h",
        model: null,
        remainingPercent: 0,
        resetAt: Math.floor(Date.parse("2026-07-28T04:00:00.000Z") / 1_000),
      },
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
      providerName: "codex" as const,
      quota: {
        id: "codex:gpt-5.3-codex-spark:primary",
        label: "GPT-5.3-Codex-Spark 5시간",
        window: "168h",
        model: "gpt-5.3-codex-spark",
        remainingPercent: 0,
        resetAt: Math.floor(Date.parse("2026-07-28T04:00:00.000Z") / 1_000),
      },
      expected: "GPT-5.3-Codex-Spark 5시간 사용량 제한",
    },
  ])("renders the live quota label for $name", ({
    preset: casePreset,
    providerName,
    quota,
    expected,
  }) => {
    expect(resolvePresetAvailability(
      "node-a",
      casePreset,
      quotaSummary(providerName, quota),
      now,
    ).reason_label).toBe(expected);
  });

  it("self-releases an exhausted quota after its reset before the next poll", () => {
    const resetAt = Math.floor(Date.parse("2026-07-28T02:59:59.000Z") / 1_000);
    expect(resolvePresetAvailability(
      "node-a",
      preset,
      summary(provider({
        quotas: [
          {
            id: "claude:five_hour",
            label: "5시간",
            window: "5h",
            model: null,
            remainingPercent: 0,
            resetAt,
          },
        ],
      })),
      now,
    )).toMatchObject({
      available: true,
      reason: null,
      usage_warning: false,
    });
  });

  it("does not apply a model-scoped Codex quota to a different preset", () => {
    const usage: UsageSummarySnapshot = {
      ...summary(null),
      nodes: [{
        nodeId: "node-a",
        fetchedAt: now.toISOString(),
        stale: false,
        staleSince: null,
        providers: {
          claude: null,
          codex: provider({
            quotas: [
              {
                id: "codex:model:lunar",
                label: "Oscarr",
                window: "7d",
                model: "gpt-model-or",
                remainingPercent: 0,
                resetAt:
                  Math.floor(Date.parse("2026-07-28T04:00:00.000Z") / 1_000),
              },
            ],
          }),
          antigravity: null,
          opencode_go: null,
        },
      }],
    };
    expect(resolvePresetAvailability(
      "node-a",
      {
        id: "codex-5.6-quebec",
        label: "Codex - 5.6 Quebec",
        backend: "codex",
        available: true,
        usage_provider: "codex",
        usage_model_id: "gpt-model-p",
      },
      usage,
      now,
    )).toMatchObject({
      available: true,
      reason: null,
      usage_warning: false,
    });
  });

  it("uses the lowest applicable 7-day candidate and excludes short or other-model quotas", () => {
    const weeklyResetAt = now.getTime() / 1_000 + 565_488;
    const quotaResetAt = now.getTime() / 1_000 + 7 * 24 * 60 * 60;
    const availability = resolvePresetAvailability(
      "node-a",
      preset,
      summary(provider({
        weeklyRemainingPercent: 83,
        weeklyResetAt,
        observedAt: now.toISOString(),
        quotas: [
          {
            id: "claude:five_hour",
            label: "5시간",
            window: "5h",
            model: null,
            remainingPercent: 0,
            resetAt: now.getTime() / 1_000 + 60,
          },
          {
            id: "claude:weekly:other",
            label: "Other model",
            window: "7d",
            model: "Other",
            remainingPercent: 1,
            resetAt: quotaResetAt,
          },
          {
            id: "claude:weekly:mike",
            label: "Mike",
            window: "168h",
            model: "Mike",
            remainingPercent: 30,
            resetAt: quotaResetAt,
          },
        ],
      })),
      now,
    );

    expect(availability.weekly_headroom).toEqual({
      status: "ok",
      headroom: -70,
      remaining_percent: 30,
      window_remaining_percent: 100,
      resets_at: new Date(quotaResetAt * 1_000).toISOString(),
      observed_at: now.toISOString(),
      quota_label: "Mike",
      blocking_quota: { label: "5시간 사용량 제한", resets_at: new Date((now.getTime() / 1_000 + 60) * 1_000).toISOString() },
    });
  });

  it("returns null headroom when the preset has no usage provider", () => {
    expect(resolvePresetAvailability(
      "node-a",
      { ...preset, usage_provider: null },
      summary(provider({ weeklyRemainingPercent: 80 })),
      now,
    ).weekly_headroom).toBeNull();
  });

  it("keeps the last successful value and marks it stale with a stale node snapshot", () => {
    const resetAt = now.getTime() / 1_000 + 7 * 24 * 60 * 60;
    expect(resolvePresetAvailability(
      "node-a",
      preset,
      summary(provider({
        weeklyRemainingPercent: 61,
        weeklyResetAt: resetAt,
        observedAt: now.toISOString(),
      }), true),
      now,
    ).weekly_headroom).toMatchObject({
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
    expect(resolvePresetAvailability("node-a", preset, usage, now).weekly_headroom)
      .toMatchObject({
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
    expect(resolvePresetAvailability("node-a", preset, usage, now)).toMatchObject({
      available: true,
      reason: null,
      usage_warning: true,
    });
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
      ...poolAccount("account-b", { until: "2026-07-28T06:00:00.000Z", scope: "mike" }),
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
      scoped_pools: { mike: poolAggregate(0, 3, "2026-07-28T06:00:00.000Z") },
    }));
    const rejections = [
      { accountId: "account-a", scope: "all" as const, rejection: rejection("2026-07-28T05:00:00.000Z", "five_hour") },
      { accountId: "account-b", scope: "all" as const, rejection: rejection("2026-07-28T02:00:00.000Z", null) },
    ];
    const sonnetPreset = { ...preset, id: "claude-tango", label: "Claude - Tango", usage_model_id: "model-tango" };

    expect(resolvePresetAvailability("node-a", sonnetPreset, usage, now, null, rejections).account_pool).toEqual({
      available_count: 1,
      total_count: 3,
      accounts: [
        {
          id: "account-a",
          email: "account-a@example.com",
          plan: null,
          enabled: true,
          auth_state: "ok",
          active_sessions: 0,
          remaining_percent: 60,
          resets_at: "2026-07-29T03:00:00.000Z",
          blocked: true,
          blocked_until: "2026-07-28T05:00:00.000Z",
        },
        {
          id: "account-b",
          email: "account-b@example.com",
          plan: null,
          enabled: true,
          auth_state: "ok",
          active_sessions: 0,
          remaining_percent: 0,
          resets_at: null,
          blocked: false,
          blocked_until: null,
        },
        {
          id: "account-c",
          email: "account-c@example.com",
          plan: null,
          enabled: true,
          auth_state: "ok",
          active_sessions: 0,
          remaining_percent: null,
          resets_at: null,
          blocked: true,
          blocked_until: null,
        },
      ],
    });

    expect(resolvePresetAvailability("node-a", preset, usage, now, null, rejections).account_pool).toEqual({
      available_count: 0,
      total_count: 3,
      accounts: [
        {
          id: "account-a",
          email: "account-a@example.com",
          plan: null,
          enabled: true,
          auth_state: "ok",
          active_sessions: 0,
          remaining_percent: 80,
          resets_at: "2026-07-30T03:00:00.000Z",
          blocked: true,
          blocked_until: "2026-07-28T05:00:00.000Z",
        },
        {
          id: "account-b",
          email: "account-b@example.com",
          plan: null,
          enabled: true,
          auth_state: "ok",
          active_sessions: 0,
          remaining_percent: null,
          resets_at: null,
          blocked: true,
          blocked_until: "2026-07-28T06:00:00.000Z",
        },
        {
          id: "account-c",
          email: "account-c@example.com",
          plan: null,
          enabled: true,
          auth_state: "ok",
          active_sessions: 0,
          remaining_percent: null,
          resets_at: null,
          blocked: true,
          blocked_until: null,
        },
      ],
    });
  });

  it("warns only for the preset whose provider is stale on the same node", () => {
    const usage: UsageSummarySnapshot = {
      generatedAt: now.toISOString(),
      collectedAt: now.toISOString(),
      nodes: [{
        nodeId: "node-a",
        fetchedAt: now.toISOString(),
        stale: true,
        staleSince: now.toISOString(),
        providers: {
          claude: provider({ stale: false, fetchedAt: now.toISOString() }),
          codex: provider({ stale: true, fetchedAt: null }),
          antigravity: null,
          opencode_go: null,
        },
      }],
    };
    const codexPreset: StaticModelPreset = {
      id: "codex-6.1-quebec",
      label: "Codex - 6.1 Quebec",
      backend: "codex",
      available: true,
      usage_provider: "codex",
      usage_model_id: "gpt-model-q",
    };

    expect(resolvePresetAvailability("node-a", preset, usage, now)).toMatchObject({
      available: true,
      usage_warning: false,
    });
    expect(resolvePresetAvailability("node-a", codexPreset, usage, now)).toMatchObject({
      available: true,
      usage_warning: true,
    });
  });
});

describe("ModelPresetAvailabilityService static offline resolution", () => {
  it("uses the node's cached static catalog to normalize an offline target", () => {
    const service = new ModelPresetAvailabilityService({
      getConnectedNode: () => undefined,
      getNodeState: () => ({
        nodeId: "node-offline", modelPresets: [{
          id: "codex-next", label: "Codex Next", backend: "codex", model: "gpt-codex-next",
          available: true, usage_provider: "codex", supported_efforts: ["high"], default_effort: "high",
        }],
      } as unknown as NodeConnectionSnapshot),
    }, {
      getSummary: () => summary(null),
      getLimitRejection: () => null,
      getClaudePoolAccountsForAvailability: () => [],
    }, catalog);

    expect(service.resolveStaticForNode("node-offline", "codex-next", { requireAvailable: false }))
      .toMatchObject({ id: "codex-next", model: "gpt-codex-next", default_effort: "high" });
    expect(() => service.resolveStaticForNode("node-offline", "missing", { requireAvailable: false }))
      .toThrow("not advertised by node node-offline");
  });

  it("falls back to the shared static catalog when a remote node has never connected", () => {
    const service = new ModelPresetAvailabilityService({
      getConnectedNode: () => undefined,
      getNodeState: () => undefined,
    }, {
      getSummary: () => summary(null),
      getLimitRejection: () => null,
      getClaudePoolAccountsForAvailability: () => [],
    }, catalog);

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
    const activeRejection = rejection("2026-07-28T04:00:00.000Z", "five_hour");
    const service = new ModelPresetAvailabilityService(
      {
        getConnectedNode: () => ({
          nodeId: "node-a",
          capabilities: { claude_account_pool_v1: true },
          modelPresets: [preset],
        } as unknown as NodeConnectionSnapshot),
      },
      {
        getSummary: () => summary(provider()),
        getLimitRejection: () => activeRejection,
        getClaudePoolAccountsForAvailability: (_nodeId, accounts) => accounts,
      },
      catalog, () => now,
    );

    expect(service.listForNode("node-a")?.[0]).toMatchObject({
      available: false,
      reason: "limit_rejected",
      reason_label: "5시간 한도 거부 중",
      resets_at: "2026-07-28T04:00:00.000Z",
    });
    expect(() => service.requireAvailable("node-a", preset.id)).toThrowError(
      `Model preset '${preset.id}' is unavailable on node node-a: 5시간 한도 거부 중 (resets_at: 2026-07-28T04:00:00.000Z)`,
    );
    expect(service.requireAvailable("node-a", preset.id, { allowLimitRejected: true }))
      .toMatchObject({ available: false, reason: "limit_rejected" });
  });

  it("uses UUID-correlated account observations when resolving pool availability", () => {
    const account = poolAccount("account-a");
    const observedAccount = {
      ...account,
      blocked: { until: "2026-07-28T04:00:00.000Z", scope: "all" as const },
      peer_blocks: [{ until: "2026-07-28T04:00:00.000Z", scope: "all" as const }],
      observed_at: "2026-07-28T03:30:00.000Z",
    };
    const getClaudePoolAccountsForAvailability = vi.fn(
      (_nodeId: string, accounts: readonly typeof account[]) =>
        accounts.map((candidate) => candidate.id === account.id ? observedAccount : candidate),
    );
    const service = new ModelPresetAvailabilityService(
      {
        getConnectedNode: () => ({
          nodeId: "node-a",
          capabilities: { claude_account_pool_v1: true },
          modelPresets: [preset],
        } as unknown as NodeConnectionSnapshot),
      },
      {
        getSummary: () => summary(poolProvider([account])),
        getLimitRejection: () => null,
        getClaudePoolAccountsForAvailability,
      },
      catalog, () => now,
    );

    expect(service.listForNode("node-a")?.[0]).toMatchObject({
      available: false,
      reason: "limit_rejected",
      resets_at: "2026-07-28T04:00:00.000Z",
    });
    expect(getClaudePoolAccountsForAvailability).toHaveBeenCalledWith("node-a", [account]);
  });

  it("uses legacy scalar availability immediately after pool capability is withdrawn", () => {
    const node = {
      nodeId: "node-a",
      capabilities: {},
      modelPresets: [preset],
    } as unknown as NodeConnectionSnapshot;
    const getClaudePoolAccountsForAvailability = vi.fn(
      (_nodeId: string, accounts: readonly ReturnType<typeof poolAccount>[]) => accounts,
    );
    const service = new ModelPresetAvailabilityService(
      { getConnectedNode: () => node },
      {
        getSummary: () => summary(poolProvider([
          poolAccount("account-a", { until: "2026-07-28T07:00:00.000Z", scope: "all" }),
        ], {
          pool: poolAggregate(0, 1, "2026-07-28T07:00:00.000Z"),
          scoped_pools: { mike: poolAggregate(0, 1, "2026-07-28T07:00:00.000Z") },
        })),
        getLimitRejection: () => null,
        getClaudePoolAccountsForAvailability,
      },
      catalog, () => now,
    );

    expect(service.listForNode("node-a")?.[0]).toEqual({
      id: "claude-mike",
      label: "Claude - Mike",
      backend: "claude",
      available: true,
      reason: null,
      reason_label: null,
      resets_at: null,
      usage_warning: false,
      weekly_headroom: {
        status: "unavailable",
        headroom: null,
        remaining_percent: null,
        window_remaining_percent: null,
        resets_at: null,
        observed_at: null,
        quota_label: null,
        blocking_quota: null,
      },
    });
    expect(getClaudePoolAccountsForAvailability).not.toHaveBeenCalled();
  });
});

describe("ModelPresetAvailabilityService usable preset selection", () => {
  const candidateIds = ["gemini-4-argon", "claude-sigma", "codex-6.1-quebec"];

  it.each([
    ["keeps the first preset when it has headroom", [
      presetAvailability("gemini-4-argon", true, 50),
      presetAvailability("claude-sigma", true, 60),
      presetAvailability("codex-6.1-quebec", true, 80),
    ], "gemini-4-argon"],
    ["keeps the first preset when no weekly quota is reported", [
      presetAvailability("gemini-4-argon", true, null),
      presetAvailability("claude-sigma", true, 60),
      presetAvailability("codex-6.1-quebec", true, 80),
    ], "gemini-4-argon"],
    ["moves past the first preset below the weekly floor", [
      presetAvailability("gemini-4-argon", true, 0.33),
      presetAvailability("claude-sigma", true, 60),
      presetAvailability("codex-6.1-quebec", true, 80),
    ], "claude-sigma"],
    ["uses the third preset when the first two are unavailable", [
      presetAvailability("gemini-4-argon", true, 0.33),
      presetAvailability("claude-sigma", false, null),
      presetAvailability("codex-6.1-quebec", true, 83),
    ], "codex-6.1-quebec"],
    ["uses the third preset when the first two are limit-rejected", [
      presetAvailability("gemini-4-argon", false, null),
      presetAvailability("claude-sigma", false, null),
      presetAvailability("codex-6.1-quebec", true, 83),
    ], "codex-6.1-quebec"],
    ["falls back to the first available preset when all are below the floor", [
      presetAvailability("gemini-4-argon", true, 0.33),
      presetAvailability("claude-sigma", true, 0.5),
      presetAvailability("codex-6.1-quebec", true, 0.75),
    ], "gemini-4-argon"],
  ])("%s", (_label, availability, expected) => {
    const service = createSelectionService(availability as ModelPresetAvailability[]);
    expect(service.chooseUsablePreset("node-a", candidateIds)).toBe(expected);
  });

  it("skips candidate presets the node does not advertise", () => {
    const service = createSelectionService([
      presetAvailability("claude-sigma", true, 60),
      presetAvailability("codex-6.1-quebec", true, 80),
    ]);
    expect(service.chooseUsablePreset("node-a", candidateIds)).toBe("claude-sigma");
  });

  it("chooses the first candidate when none is available", () => {
    const service = createSelectionService([
      presetAvailability("gemini-4-argon", false, null),
      presetAvailability("claude-sigma", false, null),
      presetAvailability("codex-6.1-quebec", false, null),
    ]);
    expect(service.chooseUsablePreset("node-a", candidateIds)).toBe("gemini-4-argon");
  });
});

describe("chooseUsablePresetId", () => {
  const candidates = ["gemini-4-argon", "claude-sigma", "codex-6.1-quebec"];

  it("dedupes candidate ids preserving the first occurrence order", () => {
    const presets = [
      presetAvailability("gemini-4-argon", false, null),
      presetAvailability("claude-sigma", true, 60),
      presetAvailability("codex-6.1-quebec", true, 80),
    ];
    expect(chooseUsablePresetId([...candidates, "claude-sigma"], presets)).toBe("claude-sigma");
  });

  it("keeps the first preset when it is available with headroom or no weekly quota", () => {
    expect(chooseUsablePresetId(candidates, [
      presetAvailability("gemini-4-argon", true, 50),
      presetAvailability("claude-sigma", true, 60),
      presetAvailability("codex-6.1-quebec", true, 80),
    ])).toBe("gemini-4-argon");
    expect(chooseUsablePresetId(candidates, [
      presetAvailability("gemini-4-argon", true, null),
      presetAvailability("claude-sigma", true, 60),
      presetAvailability("codex-6.1-quebec", true, 80),
    ])).toBe("gemini-4-argon");
  });

  it("moves past presets below the weekly floor or unavailable", () => {
    expect(chooseUsablePresetId(candidates, [
      presetAvailability("gemini-4-argon", true, 0.33),
      presetAvailability("claude-sigma", false, null),
      presetAvailability("codex-6.1-quebec", true, 83),
    ])).toBe("codex-6.1-quebec");
  });

  it("falls back to the first available preset when all are below the floor", () => {
    expect(chooseUsablePresetId(candidates, [
      presetAvailability("gemini-4-argon", true, 0.33),
      presetAvailability("claude-sigma", true, 0.5),
      presetAvailability("codex-6.1-quebec", true, 0.75),
    ])).toBe("gemini-4-argon");
  });

  it("skips candidate presets the node does not advertise", () => {
    expect(chooseUsablePresetId(candidates, [
      presetAvailability("claude-sigma", true, 60),
      presetAvailability("codex-6.1-quebec", true, 80),
    ])).toBe("claude-sigma");
  });

  it("chooses the first candidate when nothing is advertised or available", () => {
    expect(chooseUsablePresetId(candidates, [])).toBe("gemini-4-argon");
    expect(chooseUsablePresetId(candidates, [
      presetAvailability("gemini-4-argon", false, null),
      presetAvailability("claude-sigma", false, null),
      presetAvailability("codex-6.1-quebec", false, null),
    ])).toBe("gemini-4-argon");
  });

  it("honors a custom headroom floor", () => {
    expect(chooseUsablePresetId(candidates, [
      presetAvailability("gemini-4-argon", true, 50),
      presetAvailability("claude-sigma", true, 60),
    ], 60)).toBe("claude-sigma");
  });
});

function createSelectionService(availability: ModelPresetAvailability[]) {
  const service = new ModelPresetAvailabilityService(
    { getConnectedNode: () => undefined },
    {
      getSummary: () => summary(null),
      getLimitRejection: () => null,
      getClaudePoolAccountsForAvailability: (_nodeId, accounts) => accounts,
    },
    catalog, () => now,
  );
  vi.spyOn(service, "listForNode").mockReturnValue(availability);
  return service;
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

it("uses Antigravity group quotas for both presets and existing availability states", () => {
  const usage = summary(null);
  const agy = provider({ quotas: [{ id: "antigravity:gemini:weekly", label: "7일", window: "7d", model: null, remainingPercent: 90, resetAt: now.getTime()/1000 + 86400 }] });
  const nodes = [{ ...usage.nodes[0]!, providers: { ...usage.nodes[0]!.providers, antigravity: agy } }];
  for (const id of ["gemini-3.8-uniform", "gemini-4-argon"]) {
    const agyPreset = { ...preset, id, backend: "antigravity" as const, usage_provider: "antigravity" as const, usage_model_id: id };
    const result = resolvePresetAvailability("node-a", agyPreset, { ...usage, nodes }, now);
    expect(result.available).toBe(true);
    expect(result.weekly_headroom?.headroom).toEqual(expect.any(Number));
    expect(resolvePresetAvailability("node-a", agyPreset, {
      ...usage,
      nodes: [{
        ...nodes[0]!,
        stale: true,
        providers: { ...nodes[0]!.providers, antigravity: { ...agy, stale: true } },
      }],
    }, now).usage_warning).toBe(true);
    expect(resolvePresetAvailability("node-a", agyPreset, { ...usage, nodes: [{ ...nodes[0]!, providers: { ...nodes[0]!.providers, antigravity: provider({ status: "not_configured" }) } }] }, now).available).toBe(false);
    expect(resolvePresetAvailability("node-a", agyPreset, { ...usage, nodes: [{ ...nodes[0]!, providers: { ...nodes[0]!.providers, antigravity: provider({ quotas: [{ ...agy.quotas[0]!, remainingPercent: 0 }] }) } }] }, now).available).toBe(true);
  }
});

it("accepts advertised Antigravity presets in the shared node-list API availability service", () => {
  const usage = summary(null);
  const antigravity = provider({ quotas: [{ id: "antigravity:gemini:weekly", label: "7일", window: "7d", model: null, remainingPercent: 90, resetAt: now.getTime() / 1000 + 86400 }] });
  const presets = ["gemini-3.8-uniform", "gemini-4-argon"].map(id => ({ ...preset, id, backend: "antigravity", usage_provider: "antigravity", usage_model_id: id }));
  const service = new ModelPresetAvailabilityService(
    { getConnectedNode: () => ({ nodeId: "node-a", modelPresets: presets } as unknown as NodeConnectionSnapshot) },
    {
      getSummary: () => ({ ...usage, nodes: [{ ...usage.nodes[0]!, providers: { ...usage.nodes[0]!.providers, antigravity } }] }),
      getLimitRejection: () => null,
      getClaudePoolAccountsForAvailability: (_nodeId, accounts) => accounts,
    },
    catalog, () => now,
  );
  expect(service.listForNode("node-a")).toEqual(presets.map(p => expect.objectContaining({ id: p.id, backend: "antigravity", available: true, weekly_headroom: expect.objectContaining({ headroom: expect.any(Number), remaining_percent: 90 }) })));
  expect(service.requireAvailable("node-a", "gemini-4-argon").id).toBe("gemini-4-argon");
});

it("rejects an Antigravity preset after quota error and selects the usable fallback", () => {
  const memory = new Map<string, ProviderLimitRejection>();
  const resetsAt = "2026-07-28T04:00:00.000Z";
  const sharedAccountGroups: Array<{ provider: string; nodeIds: readonly string[] }> = [];
  observeProviderExecution({
    memory,
    sharedAccountGroups,
    event: {
      nodeId: "node-a",
      eventType: "error",
      payload: { type: "error", error_code: "antigravity_quota_exceeded", resets_at: resetsAt },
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
  const usage = summary(null);
  const resetSeconds = Math.floor(Date.parse(resetsAt) / 1_000);
  const service = new ModelPresetAvailabilityService(
    { getConnectedNode: () => ({ nodeId: "node-a", modelPresets: presets } as unknown as NodeConnectionSnapshot) },
    {
      getSummary: () => ({
        ...usage,
        nodes: [{
          ...usage.nodes[0]!,
          providers: {
            claude: provider({ quotas: [{ id: "claude:weekly", label: "7일", window: "7d",
              model: "claude-sigma", remainingPercent: 0, resetAt: resetSeconds }] }),
            codex: provider({ quotas: [{ id: "codex:weekly", label: "7일", window: "7d",
              model: "gpt-model-q", remainingPercent: 81, resetAt: resetSeconds }] }),
            antigravity: provider({ quotas: [{ id: "antigravity:weekly", label: "7일", window: "7d",
              model: "gemini-4-argon", remainingPercent: 90, resetAt: resetSeconds }] }),
            opencode_go: null,
          },
        }],
      }),
      getLimitRejection: (nodeId, providerName: ProviderLimitProvider) => getProviderLimitRejection({
        memory,
        sharedAccountGroups,
        nodeId,
        provider: providerName,
        now,
      }),
      getClaudePoolAccountsForAvailability: (_nodeId, accounts) => accounts,
    },
    catalog, () => now,
  );

  expect(service.resolveForNode("node-a", "gemini-4-argon")).toMatchObject({
    available: false,
    reason: "limit_rejected",
    resets_at: resetsAt,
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
  const weeklyResetAt = now.getTime() / 1_000 + 3 * 24 * 60 * 60;

  function goSummary(overrides: Partial<UsageSummaryProvider> = {}): UsageSummarySnapshot {
    return {
      generatedAt: now.toISOString(),
      collectedAt: now.toISOString(),
      nodes: [{
        nodeId: "node-a",
        fetchedAt: now.toISOString(),
        stale: false,
        staleSince: null,
        providers: {
          claude: null,
          codex: null,
          antigravity: null,
          opencode_go: provider({
            weeklyRemainingPercent: 82,
            weeklyResetAt,
            shortRemainingPercent: 98,
            shortResetAt: weeklyResetAt - 3 * 24 * 60 * 60,
            quotas: [
              { id: "opencode_go:rolling", label: "5시간", window: "5h", model: null, remainingPercent: 98, resetAt: weeklyResetAt - 3 * 24 * 60 * 60 },
              { id: "opencode_go:weekly", label: "7일", window: "7d", model: null, remainingPercent: 82, resetAt: weeklyResetAt },
              { id: "opencode_go:monthly", label: "월", window: "monthly", model: null, remainingPercent: 91, resetAt: weeklyResetAt + 20 * 24 * 60 * 60 },
            ],
            ...overrides,
          }),
        },
      }],
    };
  }

  it("resolves the weekly headroom from the collector-shaped sample", () => {
    const availability = resolvePresetAvailability("node-a", goPreset, goSummary(), now);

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
    const availability = resolvePresetAvailability("node-a", goPreset, goSummary({
      shortRemainingPercent: 0,
      quotas: [
        { id: "opencode_go:rolling", label: "5시간", window: "5h", model: null, remainingPercent: 0, resetAt: weeklyResetAt - 3 * 24 * 60 * 60 },
        { id: "opencode_go:weekly", label: "7일", window: "7d", model: null, remainingPercent: 82, resetAt: weeklyResetAt },
      ],
    }), now);

    expect(availability).toMatchObject({
      available: false,
      reason: "quota_exhausted",
      reason_label: "5시간 사용량 제한",
    });
    expect(availability.resets_at).toBe(new Date((weeklyResetAt - 3 * 24 * 60 * 60) * 1_000).toISOString());
  });

  it("reports an exhausted monthly quota as blocking_quota while the 7-day window stays ok", () => {
    const monthlyResetAt = weeklyResetAt + 20 * 24 * 60 * 60;
    const availability = resolvePresetAvailability("node-a", goPreset, goSummary({
      quotas: [
        { id: "opencode_go:weekly", label: "7일", window: "7d", model: null, remainingPercent: 82, resetAt: weeklyResetAt },
        { id: "opencode_go:monthly", label: "월", window: "monthly", model: null, remainingPercent: 0, resetAt: monthlyResetAt },
      ],
    }), now);

    expect(availability.weekly_headroom).toMatchObject({
      status: "ok",
      remaining_percent: 82,
      blocking_quota: { label: "월 사용량 제한", resets_at: new Date(monthlyResetAt * 1_000).toISOString() },
    });
    expect(availability).toMatchObject({ available: false, reason: "quota_exhausted", reason_label: "월 사용량 제한" });
  });

  it("leaves blocking_quota null when only the 7-day window is exhausted or the usage is stale", () => {
    const weeklyOut = resolvePresetAvailability("node-a", goPreset, goSummary({
      quotas: [{ id: "opencode_go:weekly", label: "7일", window: "7d", model: null, remainingPercent: 0, resetAt: weeklyResetAt }],
    }), now);
    expect(weeklyOut.reason).toBe("quota_exhausted");
    expect(weeklyOut.weekly_headroom?.blocking_quota).toBeNull();

    const stale = resolvePresetAvailability("node-a", goPreset, goSummary({
      stale: true,
      quotas: [{ id: "opencode_go:monthly", label: "월", window: "monthly", model: null, remainingPercent: 0, resetAt: weeklyResetAt + 20 * 24 * 60 * 60 }],
    }), now);
    expect(stale.weekly_headroom?.blocking_quota).toBeNull();
  });

  it("keeps the preset selectable with a warning when the Go usage request failed", () => {
    const availability = resolvePresetAvailability("node-a", goPreset, goSummary({
      status: "error",
      weeklyRemainingPercent: null,
      weeklyResetAt: null,
      quotas: [],
    }), now);

    expect(availability).toMatchObject({
      available: true,
      reason: null,
      usage_warning: true,
    });
    expect(availability.weekly_headroom).toMatchObject({ status: "unavailable", remaining_percent: null });
  });
});
