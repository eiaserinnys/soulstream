import { describe, expect, it } from "vitest";
import { deriveAiLiveness, type AiLivenessInput } from "./ai-liveness";
import type { UsageSummaryNode, UsageSummaryProvider, UsageSummaryQuota } from "./usage-summary";

const live: UsageSummaryProvider = {
  status: "auto", can_use: true, weeklyRemainingPercent: null, weeklyResetAt: null,
  shortRemainingPercent: null, shortResetAt: null, quotas: [],
};
const nowMs = Date.parse("2026-12-30T00:00:00Z");
function classify(
  claude: UsageSummaryProvider,
  overrides: Partial<AiLivenessInput> = {},
  otherProviders: Partial<Record<"antigravity" | "opencode_go", UsageSummaryProvider>> = {},
) {
  return deriveAiLiveness({
    nowMs, connectedNodeIds: new Set(["local"]), isAdmin: false, cards: [],
    providerForPreset: (_, preset) => preset === "custom-codex" ? "codex" : undefined,
    summary: {
      generatedAt: "", collectedAt: null,
      nodes: [{
        nodeId: "local", stale: false, staleSince: null, fetchedAt: null,
        providers: { claude, codex: { ...live, status: "not_configured" }, antigravity: null, opencode_go: null, ...otherProviders },
      }],
    },
    ...overrides,
  });
}

function quota(model: string | null, remainingPercent: number, resetAt: number | null = null): UsageSummaryQuota {
  return { id: model ?? "shared", label: model ?? "shared", window: null, model, remainingPercent, resetAt };
}

describe("deriveAiLiveness", () => {
  it("treats any exhausted common execution window as limiting", () => {
    expect(classify({ ...live, quotas: [quota(null, 0), quota(null, 82)] }).state).toBe("rate_limited");
    expect(classify({ ...live, quotas: [quota(null, 0, nowMs / 1000 - 1), quota(null, 82)] }).state)
      .toBe("authenticated");
    const review = { ...quota(null, 0), purpose: "code_review" as const };
    expect(classify({ ...live, quotas: [review, quota(null, 82)] }).state).toBe("authenticated");
  });

  it("requires every model window to be exhausted when only model windows exist", () => {
    expect(classify({ ...live, quotas: [quota("a", 0), quota("b", 82)] }).state).toBe("authenticated");
    expect(classify({ ...live, quotas: [quota("a", 0), quota("b", -1)] }).state).toBe("rate_limited");
    expect(classify({ ...live, quotas: [quota("a", 0), quota("b", 0, nowMs / 1000 - 1)] }).state)
      .toBe("authenticated");
  });

  it("shows OpenCode Go and its queued cards to non-admin viewers without permission flags", () => {
    const { can_use: _canUse, ...opencodeGo } = live;
    const result = classify(live, {
      cards: [{ status: "queued", nodeId: "local", modelPreset: "go" }],
      providerForPreset: (_, preset) => preset === "go" ? "opencode_go" : undefined,
    }, { opencode_go: { ...opencodeGo, quotas: [quota(null, 0), quota(null, 82)] } });
    expect(result.state).toBe("rate_limited");
    expect(result.providers).toContainEqual(expect.objectContaining({
      backend: "opencode_go", state: "rate_limited", queuedCount: 1,
    }));
    expect(result.queuedCount).toBe(1);
  });

  it.each([
    [{}, "authenticated"],
    [{ limitRejectedUntil: "2026-12-31T00:00:00Z" }, "rate_limited"],
    [{ limitRejectedUntil: "2026-12-29T00:00:00Z" }, "authenticated"],
    [{ stale: true }, "stale"],
    [{ status: "error" }, "error"],
    [{ authRequired: true }, "not_authenticated"],
    [{ status: "not_configured" }, "not_configured"],
  ] as const)("classifies provider input %j as %s", (provider, state) => {
    expect(classify({ ...live, ...provider }).state).toBe(state);
  });

  it("keeps an unused Antigravity unavailable sample out of the live rollup", () => {
    const unavailable = { ...live, unavailable: true as const, status: "not_configured" as const };
    const result = classify(live, {}, { antigravity: unavailable });
    expect(result.state).toBe("authenticated");
    expect(result.providers.map(row => row.backend)).toEqual(["claude"]);
    expect(classify(live, {}, { antigravity: { ...unavailable, authRequired: true } }).state).toBe("not_authenticated");
    expect(classify(live, {}, { antigravity: { ...unavailable, status: "error" } }).state).toBe("not_authenticated");
    expect(classify(live, {}, { antigravity: { ...unavailable, status: "auto" } }).state).toBe("not_authenticated");
  });

  it("uses an active runtime deadline ahead of stale or errored samples", () => {
    const limitRejectedUntil = "2026-12-31T00:00:00Z";
    const stale = { ...live, stale: true, limitRejectedUntil };
    expect(classify(stale).state).toBe("rate_limited");
    expect(classify({ ...stale, status: "error" }).state).toBe("rate_limited");
    expect(classify(stale, { nowMs: Date.parse(limitRejectedUntil) }).state).toBe("stale");
    expect(classify({ ...stale, authRequired: true }).state).toBe("not_authenticated");
  });

  function classifyWithOfflineWorker(
    offlineProviders: Partial<UsageSummaryNode["providers"]>,
    overrides: Partial<AiLivenessInput> = {},
  ) {
    const node = { stale: false, staleSince: null, fetchedAt: null };
    const empty = { claude: null, codex: null, antigravity: null, opencode_go: null };
    return classify(live, {
      summary: { generatedAt: "", collectedAt: null, nodes: [
        { ...node, nodeId: "local", providers: { ...empty, claude: live } },
        { ...node, nodeId: "offline", providers: { ...empty, ...offlineProviders } },
      ] },
      ...overrides,
    });
  }

  const placeholder = { ...live, status: "not_configured" } as const;
  it.each([false, true])("ignores offline Go placeholders for admin=%s", isAdmin => {
    const { can_use: _canUse, ...opencode_go } = placeholder;
    const result = classifyWithOfflineWorker({ opencode_go }, { isAdmin });
    expect(result.state).toBe("authenticated");
    expect(result.providers.map(row => row.backend)).toEqual(["claude"]);
  });

  it("ignores other offline placeholders for admins", () => {
    const result = classifyWithOfflineWorker({ codex: placeholder, antigravity: placeholder }, { isAdmin: true });
    expect(result.state).toBe("authenticated");
    expect(result.providers.map(row => row.backend)).toEqual(["claude"]);
  });

  it("still reports an outage for configured or explicitly targeted Go on an offline worker", () => {
    const { can_use: _canUse, ...configured } = live;
    const result = classifyWithOfflineWorker({ opencode_go: configured });
    expect(result.state).toBe("disconnected");
    expect(result.providers).toContainEqual(expect.objectContaining({
      nodeId: "offline", backend: "opencode_go", state: "disconnected",
    }));
    const targeted = classifyWithOfflineWorker({ opencode_go: { ...configured, status: "not_configured" } }, {
      cards: [{ status: "queued", nodeId: "offline", modelPreset: "go" }],
      providerForPreset: () => "opencode_go",
    });
    expect(targeted.state).toBe("disconnected");
    expect(targeted.queuedCount).toBe(1);
  });

  it("handles disconnected nodes", () => {
    expect(classify(live, { connectedNodeIds: new Set() }).state).toBe("disconnected");
  });

  it("suppresses an unused unconfigured provider and counts matching queued cards", () => {
    expect(classify(live).providers.map(row => row.backend)).toEqual(["claude"]);
    const target = { nodeId: "local", modelPreset: "custom-codex" };
    const result = classify(live, { cards: [
      { status: "queued", assigneeAgent: target },
      { status: "queued", nodeId: "other", assigneeAgent: target },
      { status: "running", ...target },
    ] });
    expect(result.state).toBe("not_configured");
    expect(result.queuedCount).toBe(1);
  });

  it("excludes providers outside the viewer's permissions", () => {
    const restricted = { ...live, can_use: false, authRequired: true };
    expect(classify(restricted).providers.map(row => row.backend)).toEqual(["codex"]);
    expect(classify(restricted, { isAdmin: true }).state).toBe("not_authenticated");
  });

  it.each(["needs_relogin", "logging_in"] as const)("rolls up visible central accounts in %s state", auth_state => {
    const affected = {
      id: "affected", source: "central" as const, email: "affected@example.org", plan: null,
      enabled: true, priority: null, auth_state, usage: { five_hour: null, seven_day: null },
      observed_at: null, blocked: null, active_sessions: 0,
    };
    const usable = { ...affected, id: "usable", auth_state: "idle" as const };
    const pool = { ...live, mode: "pool" as const };
    expect(classify({ ...pool, accounts: [affected] }).state).toBe("not_authenticated");
    const disabled = classify({ ...pool, accounts: [{ ...usable, enabled: false }] });
    expect(disabled.state).toBe("not_authenticated");
    expect(disabled.providers[0]?.accounts).toEqual({ live: 0, total: 0, relogin: 0 });
    expect(classify({ ...pool, accounts: [] }).state).toBe("not_configured");
    const limited = classify({ ...pool, accounts: [usable], pool: {
      available_count: 0, total_count: 1, best_weekly_remaining_percent: null,
      best_weekly_resets_at: null, earliest_available_at: null,
    } });
    expect(limited.state).toBe("rate_limited");
    expect(limited.providers[0]?.accounts).toEqual({ live: 0, total: 1, relogin: 0 });
    const mixed = classify({ ...pool, accounts: [affected, usable] });
    expect(mixed.state).toBe("authenticated");
    expect(mixed.providers[0]?.accounts).toEqual({ live: 1, total: 2, relogin: 1 });
    const projected = classify({ ...pool, accounts: [usable] });
    expect(projected.providers[0]?.accounts).toEqual({ live: 1, total: 1, relogin: 0 });
    expect(JSON.stringify(mixed)).not.toContain(affected.email);
  });
});
