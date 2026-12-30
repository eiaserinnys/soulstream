import { useEffect, useState } from "react";
import { deriveAiLiveness, type AiLivenessInput, type AiLivenessState } from "@seosoyoung/soul-ui";
import { useUsageSummary } from "../hooks/useUsageSummary";
import { useOrchestratorStore } from "../store/orchestrator-store";

export type AiLiveness = ReturnType<typeof deriveAiLiveness>;

export function isCriticalAiState(state: AiLivenessState) {
  return state === "not_authenticated" || state === "error" || state === "disconnected";
}

const noCards: AiLivenessInput["cards"] = [];

export function useAiLiveness(email: string | null | undefined, isAdmin: boolean, cards = noCards) {
  const { summary } = useUsageSummary({
    enabled: email !== undefined,
    nodeId: null,
    scopeKey: `${window.location.origin}|${email ?? "anonymous"}`,
  });
  const nodes = useOrchestratorStore(state => state.nodes);
  const connection = useOrchestratorStore(state => state.connectionStatus);
  const [, reevaluate] = useState(0);
  const liveness = summary && connection !== "connecting" ? deriveAiLiveness({
    summary,
    connectedNodeIds: new Set([...nodes.values()].filter(node => node.status === "connected").map(node => node.nodeId)),
    isAdmin,
    nowMs: Date.now(),
    cards,
    providerForPreset: (_nodeId, preset) => {
      const backend = preset.startsWith("opencode-go") ? "opencode_go" : preset.split("-")[0];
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
