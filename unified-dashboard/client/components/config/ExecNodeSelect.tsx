import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { useOrchestratorStore } from "../../store/orchestrator-store";
import { inputClassName } from "../AgentAtomContextFields";

export function useConnectedNodeIds(): string[] {
  const nodes = useOrchestratorStore((state) => state.nodes);
  return useMemo(
    () => Array.from(nodes.values())
      .filter((node) => node.status === "connected")
      .map((node) => node.nodeId),
    [nodes],
  );
}

export function ExecNodeSelect({ value, nodeIds, onChange }: { value: string; nodeIds: string[]; onChange(nodeId: string): void }) {
  const { t } = useTranslation();
  return (
    <label className="text-xs font-medium">
      {t("agents.assignment.executionNode")}
      <select aria-label={t("agents.assignment.executionNode")} className={inputClassName} value={value} onChange={(event) => onChange(event.target.value)}>
        {nodeIds.length === 0 && <option value="">{t("agents.assignment.noNodesOption")}</option>}
        {value && !nodeIds.includes(value) && <option value={value}>{value}</option>}
        {nodeIds.map((nodeId) => <option key={nodeId} value={nodeId}>{nodeId}</option>)}
      </select>
    </label>
  );
}
