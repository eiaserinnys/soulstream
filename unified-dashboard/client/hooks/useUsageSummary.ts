import { useCallback, useEffect, useMemo, useState } from "react";
import {
  applyUsageSummaryOutcome,
  selectUsageSummaryNode,
  usageSummaryLoadState,
  weeklyUsageGauges,
  type UsageSummaryGauge,
  type UsageSummaryLoadState,
  type UsageSummaryNode,
  type UsageSummarySnapshot,
} from "@seosoyoung/soul-ui";

import { HttpResponseError } from "../lib/http-response-error";
import { fetchUsageSummary } from "../lib/usage-summary";
import { emptyUsageState, retryUsageSummary, subscribeUsageSummary, useUsageSummaryStore } from "../store/usage-summary-store";

export type UseUsageSummaryOptions = {
  enabled: boolean;
  nodeId: string | null;
  selectedNodeId?: string | null;
  scopeKey: string;
  // An injected transport keeps Settings showcases on their fixture data.
  request?: typeof fetch;
};

export type UseUsageSummaryResult = {
  summary: UsageSummarySnapshot | null;
  node: UsageSummaryNode | null;
  gauges: UsageSummaryGauge[];
  loading: boolean;
  loadState: UsageSummaryLoadState;
  evaluatedAtMs: number;
  retry: () => void;
};

export function useUsageSummary({
  enabled,
  nodeId,
  selectedNodeId = null,
  scopeKey,
  request,
}: UseUsageSummaryOptions): UseUsageSummaryResult {
  const liveState = useUsageSummaryStore();
  const [fixtureState, setFixtureState] = useState(emptyUsageState);
  const [fixtureRevision, setFixtureRevision] = useState(0);
  useEffect(() => {
    if (enabled && !request) return subscribeUsageSummary(scopeKey);
  }, [enabled, request, scopeKey]);
  useEffect(() => {
    if (!enabled || !request) return;
    let active = true;
    setFixtureState(state => state.scopeKey === scopeKey
      ? { ...state, loading: true }
      : { ...emptyUsageState, scopeKey, loading: true });
    const load = async () => {
      try {
        const summary = await fetchUsageSummary(request);
        if (active) setFixtureState(state => ({
          ...applyUsageSummaryOutcome(state, { scopeKey, outcome: "success", status: null, summary }),
          evaluatedAtMs: Date.now(),
        }));
      } catch (error) {
        const status = error instanceof HttpResponseError ? error.status : null;
        if (active) setFixtureState(state => ({
          ...applyUsageSummaryOutcome(state, { scopeKey, outcome: "error", status, summary: null }),
          evaluatedAtMs: Date.now(),
        }));
      }
    };
    void load();
    return () => { active = false; };
  }, [enabled, fixtureRevision, request, scopeKey]);
  const retry = useCallback(() => {
    if (request) setFixtureRevision(revision => revision + 1);
    else retryUsageSummary(scopeKey);
  }, [request, scopeKey]);

  const state = request ? fixtureState : liveState;

  const scopedState = state.scopeKey === scopeKey ? state : emptyUsageState;
  const summary = scopedState.hideSummary ? null : scopedState.lastSuccess;
  const node = selectUsageSummaryNode(summary, nodeId, selectedNodeId);
  const gauges = useMemo(() => weeklyUsageGauges(node), [node]);
  const loadState = usageSummaryLoadState(scopedState.outcome, node !== null);

  return {
    summary,
    node,
    gauges,
    loading: scopedState.loading,
    loadState,
    evaluatedAtMs: scopedState.evaluatedAtMs,
    retry,
  };
}
