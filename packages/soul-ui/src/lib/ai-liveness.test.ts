import { describe, expect, it } from "vitest";
import { deriveAiLiveness, type AiLivenessInput } from "./ai-liveness";
import type { UsageSummaryProvider } from "./usage-summary";

const live: UsageSummaryProvider = {
  status: "auto", can_use: true, weeklyRemainingPercent: null, weeklyResetAt: null,
  shortRemainingPercent: null, shortResetAt: null, quotas: [],
};
const nowMs = Date.parse("2026-12-30T00:00:00Z");
function classify(claude: UsageSummaryProvider, overrides: Partial<AiLivenessInput> = {}) {
  return deriveAiLiveness({
    nowMs, connectedNodeIds: new Set(["local"]), isAdmin: false, cards: [],
    providerForPreset: (_, preset) => preset === "custom-codex" ? "codex" : undefined,
    summary: {
      generatedAt: "", collectedAt: null,
      nodes: [{
        nodeId: "local", stale: false, staleSince: null, fetchedAt: null,
        providers: { claude, codex: { ...live, status: "not_configured" }, antigravity: null, opencode_go: null },
      }],
    },
    ...overrides,
  });
}

describe("deriveAiLiveness", () => {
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
    const mixed = classify({ ...pool, accounts: [affected, usable] });
    expect(mixed.state).toBe("authenticated");
    expect(mixed.providers[0]?.accounts).toEqual({ live: 1, total: 2, relogin: 1 });
    const projected = classify({ ...pool, accounts: [usable] });
    expect(projected.providers[0]?.accounts).toEqual({ live: 1, total: 1, relogin: 0 });
    expect(JSON.stringify(mixed)).not.toContain(affected.email);
  });
});
