import { useCallback, useEffect, useMemo } from "react";
import {
  selectUsageSummaryNode,
  usageSummaryLoadState,
  weeklyUsageGauges,
  type UsageSummaryGauge,
  type UsageSummaryLoadState,
  type UsageSummaryNode,
  type UsageSummarySnapshot,
} from "@seosoyoung/soul-ui";

import { emptyUsageState, retryUsageSummary, subscribeUsageSummary, useUsageSummaryStore } from "../store/usage-summary-store";

export type UseUsageSummaryOptions = {
  enabled: boolean;
  nodeId: string | null;
  selectedNodeId?: string | null;
  scopeKey: string;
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
}: UseUsageSummaryOptions): UseUsageSummaryResult {
  const state = useUsageSummaryStore();
  useEffect(() => {
    if (enabled) return subscribeUsageSummary(scopeKey);
  }, [enabled, scopeKey]);
  const retry = useCallback(() => retryUsageSummary(scopeKey), [scopeKey]);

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
