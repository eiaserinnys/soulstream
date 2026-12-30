import type { UsageSummaryProvider, UsageSummaryProviderName, UsageSummaryQuota, UsageSummarySnapshot } from "./usage-summary";

const severity = [
  "authenticated", "not_configured", "rate_limited", "stale",
  "error", "not_authenticated", "disconnected",
] as const;

export type AiLivenessState = (typeof severity)[number];

type Target = { nodeId?: string | null; modelPreset?: string | null };

export type AiLivenessInput = {
  summary: UsageSummarySnapshot | null;
  connectedNodeIds: ReadonlySet<string>;
  isAdmin: boolean;
  nowMs: number;
  cards: readonly (Target & { status: string; assigneeAgent?: Target | null })[];
  providerForPreset: (nodeId: string, preset: string) => UsageSummaryProviderName | undefined;
};

function executionQuotasExhausted(quotas: readonly UsageSummaryQuota[], nowMs: number): boolean {
  const execution = quotas.filter(quota => quota.purpose === undefined || quota.purpose === "execution");
  const common = execution.filter(quota => quota.model === null);
  const exhausted = (quota: UsageSummaryQuota) => quota.remainingPercent !== null
    && quota.remainingPercent <= 0
    && (quota.resetAt === null || quota.resetAt * 1000 > nowMs);
  return common.length > 0
    ? common.some(exhausted)
    : execution.length > 0 && execution.every(exhausted);
}

function classify(
  usage: UsageSummaryProvider,
  connected: boolean,
  backend: UsageSummaryProviderName,
  nowMs: number,
  nodeStale: boolean,
  targeted: boolean,
) {
  const poolAccounts = backend === "claude" && usage.mode === "pool" ? usage.accounts ?? [] : null;
  const enabled = (poolAccounts ?? []).filter(account => account.enabled);
  const authenticated = enabled.filter(account => account.auth_state === "ok" || account.auth_state === "idle").length;
  const live = Math.min(authenticated, usage.pool?.available_count ?? authenticated);
  const relogin = enabled.length - authenticated;
  const limitRejectedUntil = Date.parse(usage.limitRejectedUntil ?? "") > nowMs
    ? usage.limitRejectedUntil ?? null
    : null;
  const authNeeded = usage.authRequired || (usage.unavailable && usage.status !== "not_configured")
    || ((poolAccounts?.length ?? 0) > 0 && authenticated === 0);
  const limited = limitRejectedUntil !== null || (authenticated > 0 && live === 0);
  const unconfigured = (usage.status === "not_configured" || poolAccounts?.length === 0) && relogin === 0;
  let state: AiLivenessState;
  if (!connected && (targeted || !unconfigured || authNeeded || limited)) state = "disconnected";
  else if (authNeeded) state = "not_authenticated";
  else if (limited) state = "rate_limited";
  else if (unconfigured) state = "not_configured";
  else if (usage.status === "error") state = "error";
  else if (usage.stale ?? nodeStale) state = "stale";
  else if (executionQuotasExhausted(usage.quotas, nowMs)) state = "rate_limited";
  else state = "authenticated";
  return { state, limitRejectedUntil, accounts: usage.mode === "pool" ? { live, total: enabled.length, relogin } : null };
}

export function deriveAiLiveness(input: AiLivenessInput) {
  const targets = input.cards.flatMap(card => {
    if (card.status !== "queued" && card.status !== "running") return [];
    const nodeId = card.nodeId ?? card.assigneeAgent?.nodeId;
    const preset = card.modelPreset ?? card.assigneeAgent?.modelPreset;
    if (!nodeId || !preset) return [];
    const backend = input.providerForPreset(nodeId, preset);
    return backend ? [{ nodeId, backend, queued: card.status === "queued" }] : [];
  });
  const rows = (input.summary?.nodes ?? []).flatMap(node =>
    (Object.keys(node.providers) as UsageSummaryProviderName[]).flatMap(backend => {
      const usage = node.providers[backend];
      if (!usage || !(input.isAdmin || backend === "opencode_go" || usage.can_use === true || usage.can_manage === true)) return [];
      const matching = targets.filter(target => target.nodeId === node.nodeId && target.backend === backend);
      const targeted = matching.length > 0;
      const classified = classify(usage, input.connectedNodeIds.has(node.nodeId), backend, input.nowMs, node.stale, targeted);
      return [{
        nodeId: node.nodeId, backend, ...classified, targeted,
        queuedCount: classified.state === "authenticated" ? 0 : matching.filter(target => target.queued).length,
      }];
    }),
  );
  const hasLiveProvider = rows.some(row => row.state === "authenticated");
  const providers = rows.filter(row => row.state !== "not_configured" || row.targeted || !hasLiveProvider);
  const state = input.connectedNodeIds.size === 0 ? "disconnected" : providers.reduce<AiLivenessState>(
    (worst, row) => severity.indexOf(row.state) > severity.indexOf(worst) ? row.state : worst,
    input.summary && providers.length === 0 ? "not_configured" : "authenticated",
  );
  return { state, providers, queuedCount: providers.reduce((total, row) => total + row.queuedCount, 0) };
}
