import { useEffect, useMemo, useState } from "react";
import { deriveAiLiveness, type AiLivenessInput, type AiLivenessState, type useAuth } from "@seosoyoung/soul-ui";
import { fetchNodeModelPresets } from "@seosoyoung/soul-ui/shared/model-presets";
import type { ModelPresetAvailability } from "@seosoyoung/soul-ui/lib/model-preset-availability";
import { adminTranslation } from "../components/config/admin-translation";
import { useUsageSummary } from "../hooks/useUsageSummary";
import { useOrchestratorStore } from "../store/orchestrator-store";

export type AiLiveness = ReturnType<typeof deriveAiLiveness>;

export function isCriticalAiState(state: AiLivenessState) {
  return state === "not_authenticated" || state === "error" || state === "disconnected";
}

export function aiLivenessViewer({ user, authEnabled, isAuthenticated }: Pick<ReturnType<typeof useAuth>, "user" | "authEnabled" | "isAuthenticated">) {
  return {
    email: isAuthenticated ? user?.email ?? (authEnabled === false ? null : undefined) : undefined,
    isAdmin: user?.isAdmin === true || authEnabled === false,
  };
}

const noCards: AiLivenessInput["cards"] = [];

export function useAiLiveness(email: string | null | undefined, isAdmin: boolean, cards = noCards) {
  const scopeKey = `${window.location.origin}|${email ?? "anonymous"}`;
  const { summary, loadState, evaluatedAtMs } = useUsageSummary({
    enabled: email !== undefined,
    nodeId: null,
    scopeKey,
  });
  const nodes = useOrchestratorStore(state => state.nodes);
  const connection = useOrchestratorStore(state => state.connectionStatus);
  const [, reevaluate] = useState(0);
  const connectedNodeIds = useMemo(() => new Set([...nodes.values()].filter(node => node.status === "connected").map(node => node.nodeId)), [nodes]);
  const targetedNodes = useMemo(() => {
    const targets = new Set<string>();
    if (email !== undefined && summary) {
      for (const card of cards) {
        if (card.status !== "queued" && card.status !== "running") continue;
        const nodeId = card.nodeId ?? card.assigneeAgent?.nodeId;
        const preset = card.modelPreset ?? card.assigneeAgent?.modelPreset;
        if (nodeId && preset && connectedNodeIds.has(nodeId)) targets.add(nodeId);
      }
    }
    return targets;
  }, [cards, connectedNodeIds, email, summary]);
  const lookup = useMemo(() => ({
    requestedNodes: new Set<string>(),
    results: new Map<string, ModelPresetAvailability[]>(),
    controller: null as AbortController | null,
  }), [scopeKey, email, isAdmin]);
  useEffect(() => {
    const controller = new AbortController();
    lookup.controller = controller;
    return () => {
      controller.abort();
      lookup.requestedNodes.clear();
    };
  }, [lookup]);
  useEffect(() => {
    if (loadState !== "ready") return;
    const signal = lookup.controller?.signal;
    for (const nodeId of targetedNodes) {
      if (lookup.requestedNodes.has(nodeId)) continue;
      lookup.requestedNodes.add(nodeId);
      void fetchNodeModelPresets(nodeId, adminTranslation(), fetch, signal)
        .then(result => {
          if (signal?.aborted) return;
          lookup.results.set(nodeId, result);
          reevaluate(value => value + 1);
        })
        .catch(error => {
          if (signal?.aborted) return;
          lookup.requestedNodes.delete(nodeId);
          console.warn("Could not resolve AI liveness presets", error);
        });
    }
  }, [targetedNodes, lookup, evaluatedAtMs, loadState]);

  const liveness = email !== undefined && summary && loadState !== "connectionError" && connection !== "connecting" ? deriveAiLiveness({
    summary,
    connectedNodeIds,
    isAdmin,
    nowMs: Date.now(),
    cards,
    providerForPreset: (nodeId, presetId) => {
      const preset = lookup.results.get(nodeId)?.find(candidate => candidate.id === presetId);
      const backend = preset?.usage_provider === undefined ? preset?.backend : preset.usage_provider;
      if (backend === "claude" || backend === "codex" || backend === "antigravity" || backend === "opencode_go") return backend;
    },
  }) : null;
  const deadline = Math.min(...(liveness?.providers ?? []).flatMap(row => row.limitRejectedUntil ? [Date.parse(row.limitRejectedUntil)] : []));
  useEffect(() => {
    if (!Number.isFinite(deadline)) return;
    const timer = setTimeout(() => reevaluate(value => value + 1), Math.max(0, deadline - Date.now()));
    return () => clearTimeout(timer);
  }, [deadline]);
  return liveness;
}
