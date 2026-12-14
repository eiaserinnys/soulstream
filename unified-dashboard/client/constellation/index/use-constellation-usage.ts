import { useCallback, useEffect, useState } from "react";
import { nextUsageSummaryNodeId } from "@seosoyoung/soul-ui";
import { useUsageSummary } from "../../hooks/useUsageSummary";
import {
  readPersistentSessionDevicePreferences,
  setPersistentSessionShowWeeklyUsage,
  setPersistentSessionWeeklyUsageNodeSelection,
} from "../../lib/persistent-session-device-preferences";

export function useConstellationUsage(email: string | null, nodeId: string | null) {
  const [showUsage, setShowUsage] = useState(() => Boolean(email && readPersistentSessionDevicePreferences(email).showWeeklyUsage));
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const usage = useUsageSummary({
    enabled: Boolean(nodeId) && showUsage,
    nodeId,
    selectedNodeId,
    scopeKey: `${window.location.origin}|${email ?? "anonymous"}`,
  });
  useEffect(() => {
    if (!email || !nodeId) return;
    const selection = readPersistentSessionDevicePreferences(email).weeklyUsageNodeSelection;
    setSelectedNodeId(selection?.configuredNodeId === nodeId ? selection.selectedNodeId : null);
  }, [nodeId, email]);
  const nextUsageNode = useCallback(() => {
    if (!email || !nodeId) return;
    const next = nextUsageSummaryNodeId(usage.summary, usage.node?.nodeId ?? null);
    if (!next) return;
    setPersistentSessionWeeklyUsageNodeSelection(email, { configuredNodeId: nodeId, selectedNodeId: next });
    setSelectedNodeId(next);
  }, [nodeId, email, usage.node?.nodeId, usage.summary]);
  const toggleUsage = useCallback(() => {
    setShowUsage((current) => {
      const next = !current;
      if (email) setPersistentSessionShowWeeklyUsage(email, next);
      return next;
    });
  }, [email]);
  return { usage, showUsage, toggleUsage, nextUsageNode };
}
