import { describe, expect, it, vi } from "vitest";

import { ANTHROPIC_USAGE_URL } from "@soulstream/wire-schema/claude-oauth";
import { parseCentralUsagePayload } from "../src/claude_central/usage_projection.js";
import { ClaudeCentralUsageService } from "../src/claude_central/usage_service.js";
import type { ClaudeCentralRefreshOutcome } from "../src/claude_central/token_refresh_service.js";
import {
  CENTRAL_ACCOUNT_ID,
  CENTRAL_NOW_MS,
  InMemoryClaudeCentralAccountRepository,
  centralAccountRecord,
  jsonResponse,
} from "./claude-central-test-support.js";

const USAGE_BODY = {
  five_hour: { utilization: 12.5, resets_at: "2026-11-19T05:00:00.000Z" },
  seven_day: { utilization: 47, resets_at: "2026-11-25T03:00:00.000Z" },
  limits: [{ kind: "weekly_scoped", scope: { model: { display_name: "Mike" } }, percent: 8 }],
};

type RefreshAccountFake = (
  accountId: string,
  rejectionReason?: string,
) => Promise<ClaudeCentralRefreshOutcome>;

function createUsage(
  repository: InMemoryClaudeCentralAccountRepository,
  fetchImpl: typeof fetch,
  refreshAccount: RefreshAccountFake = vi.fn(async () => ({ status: "skipped" as const })),
) {
  const onCycleComplete = vi.fn();
  const service = new ClaudeCentralUsageService({
    repository,
    tokenRefresh: { refreshAccount },
    fetch: fetchImpl,
    usageUrl: ANTHROPIC_USAGE_URL,
    now: () => CENTRAL_NOW_MS,
    onCycleComplete,
  });
  return { service, refreshAccount, onCycleComplete };
}

describe("central Claude usage", () => {
  it("keeps the raw usage body and fetch time in memory", async () => {
    const repository = new InMemoryClaudeCentralAccountRepository([centralAccountRecord()]);
    const fetchImpl = vi.fn(async () => jsonResponse(USAGE_BODY));
    const { service, onCycleComplete } = createUsage(repository, fetchImpl as unknown as typeof fetch);

    await service.runOnce();

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const request = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(request[0]).toBe(ANTHROPIC_USAGE_URL);
    expect(request[1].headers).toMatchObject({
      Authorization: "Bearer access-token-1",
      "anthropic-beta": "oauth-2025-04-20",
      "User-Agent": "soulstream-claude-account-pool/1.0",
    });
    expect(service.getObservation(CENTRAL_ACCOUNT_ID)).toEqual({
      raw: USAGE_BODY,
      fetched_at: new Date(CENTRAL_NOW_MS).toISOString(),
    });
    expect(onCycleComplete).toHaveBeenCalledTimes(1);
  });

  it("asks the token service for one refresh on 401 and stops when it is rejected", async () => {
    const repository = new InMemoryClaudeCentralAccountRepository([centralAccountRecord()]);
    const fetchImpl = vi.fn(async () => jsonResponse({ error: "expired" }, 401));
    const refreshAccount = vi.fn(async () => ({
      status: "rejected" as const,
      account: centralAccountRecord({ authState: "needs_relogin" as const }),
    }));
    const { service } = createUsage(repository, fetchImpl as unknown as typeof fetch, refreshAccount);

    await service.runOnce();

    expect(refreshAccount).toHaveBeenCalledWith(CENTRAL_ACCOUNT_ID, "usage_rejected");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(service.getObservation(CENTRAL_ACCOUNT_ID)).toBeNull();
  });

  it("retries the usage request once with the refreshed token", async () => {
    const repository = new InMemoryClaudeCentralAccountRepository([centralAccountRecord()]);
    const tokens: string[] = [];
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      const authorization = (init.headers as Record<string, string>).Authorization ?? "";
      tokens.push(authorization);
      return authorization === "Bearer access-token-1"
        ? jsonResponse({ error: "expired" }, 403)
        : jsonResponse(USAGE_BODY);
    });
    const refreshAccount = vi.fn(async () => ({
      status: "refreshed" as const,
      account: centralAccountRecord({ accessToken: "access-token-2" }),
    }));
    const { service } = createUsage(repository, fetchImpl as unknown as typeof fetch, refreshAccount);

    await service.runOnce();

    expect(tokens).toEqual(["Bearer access-token-1", "Bearer access-token-2"]);
    expect(service.getObservation(CENTRAL_ACCOUNT_ID)?.raw).toEqual(USAGE_BODY);
  });

  it("skips accounts that are disabled or need a re-login", async () => {
    const repository = new InMemoryClaudeCentralAccountRepository([
      centralAccountRecord({ enabled: false }),
      centralAccountRecord({
        id: "22222222-2222-4222-8222-222222222222",
        authState: "needs_relogin",
        accessToken: null,
      }),
    ]);
    const fetchImpl = vi.fn(async () => jsonResponse(USAGE_BODY));
    const { service } = createUsage(repository, fetchImpl as unknown as typeof fetch);

    await service.runOnce();

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(service.getObservation(CENTRAL_ACCOUNT_ID)).toBeNull();
  });
});

const WINDOW_EPOCH_S = 1_800_000_000;
const WINDOW_ISO = new Date(WINDOW_EPOCH_S * 1000).toISOString();

const WINDOW_CASES: ReadonlyArray<[string, unknown, { used_percent: number; resets_at: string | null } | null]> = [
  ["a missing window", undefined, null],
  ["a window without a percent", { resets_at: WINDOW_ISO }, null],
  ["a non-numeric percent", { percent: "abc" }, null],
  ["a blank numeric string", { percent: "  " }, { used_percent: 0, resets_at: null }],
  ["utilization before percent", { utilization: 30, percent: 80 }, { used_percent: 30, resets_at: null }],
  ["percent before used_percent", { percent: 10, used_percent: 20 }, { used_percent: 10, resets_at: null }],
  ["used_percent before usedPercent", { used_percent: 20, usedPercent: 30 }, { used_percent: 20, resets_at: null }],
  ["usedPercent before percent_used", { usedPercent: 30, percent_used: 40 }, { used_percent: 30, resets_at: null }],
  ["percent_used before percentage", { percent_used: 40, percentage: 50 }, { used_percent: 40, resets_at: null }],
  ["percentage alone", { percentage: "50" }, { used_percent: 50, resets_at: null }],
  ["a percent above 100", { percent: 140 }, { used_percent: 100, resets_at: null }],
  ["a negative percent", { percent: -5 }, { used_percent: 0, resets_at: null }],
  ["an epoch-second reset", { percent: 1, resets_at: WINDOW_EPOCH_S }, { used_percent: 1, resets_at: WINDOW_ISO }],
  ["an epoch-millisecond reset", { percent: 1, reset_at: WINDOW_EPOCH_S * 1000 }, { used_percent: 1, resets_at: WINDOW_ISO }],
  ["a numeric string reset", { percent: 1, resetsAt: ` ${WINDOW_EPOCH_S} ` }, { used_percent: 1, resets_at: WINDOW_ISO }],
  ["a padded date string reset", { percent: 1, resetAt: " 2027-01-15T08:00:00Z " }, { used_percent: 1, resets_at: "2027-01-15T08:00:00Z" }],
  ["an unreadable reset", { percent: 1, resets_at: "soon" }, { used_percent: 1, resets_at: null }],
  ["a zero reset", { percent: 1, resets_at: 0 }, { used_percent: 1, resets_at: null }],
  ["a boolean reset", { percent: 1, resets_at: true }, { used_percent: 1, resets_at: null }],
];

describe("central Claude usage windows", () => {
  it.each(WINDOW_CASES)("reads %s", (_name, node, expected) => {
    const usage = parseCentralUsagePayload({ five_hour: node, sevenDay: node });
    expect(usage.five_hour).toEqual(expected);
    expect(usage.seven_day).toEqual(expected);
  });

  it("returns empty windows for an empty payload and reads camel-case windows with scoped limits", () => {
    for (const payload of [null, undefined, "text", {}, []]) {
      expect(parseCentralUsagePayload(payload)).toEqual({ five_hour: null, seven_day: null, scoped: [] });
    }
    expect(parseCentralUsagePayload({
      fiveHour: { percent: 5 },
      limits: [{ kind: "weekly_scoped", scope: { model: { display_name: "Mike" } }, percent: 120 }],
    })).toEqual({
      five_hour: { used_percent: 5, resets_at: null },
      seven_day: null,
      scoped: [{ key: "mike", label: "Mike", used_percent: 100, resets_at: null }],
    });
  });
});
