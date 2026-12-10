import { useState } from "react";

import type { AgentTab } from "./agent-profile-model";
import type { OverrideField } from "../../../../packages/wire-schema/src/agent_profile";
import { overrideTab } from "../../../../packages/wire-schema/src/agent_profile_overrides";

export function useScopeNavigation(setTab: (tab: AgentTab) => void, initialMcpNodeId: string | undefined) {
  const [openScopes, setOpenScopes] = useState<ReadonlySet<OverrideField>>(new Set());
  const [revealField, setRevealField] = useState<OverrideField | null>(null);
  const [mcpFocusNodeId, setMcpFocusNodeId] = useState(initialMcpNodeId);
  const [assemblyFocusNodeId, setAssemblyFocusNodeId] = useState<string | undefined>(undefined);

  return {
    openScopes,
    revealField,
    mcpFocusNodeId,
    assemblyFocusNodeId,
    closeScopes: () => setOpenScopes(new Set()),
    toggleScope(field: OverrideField) {
      setOpenScopes((current) => {
        const next = new Set(current);
        if (next.has(field)) next.delete(field); else next.add(field);
        return next;
      });
    },
    openField(field: OverrideField) {
      setTab(overrideTab(field));
      setOpenScopes((current) => new Set(current).add(field));
      setRevealField(field);
    },
    openMcpNode(nodeId: string) {
      document.getElementById("agent-profile-pane-mcp")?.focus();
      setTab("mcp");
      setMcpFocusNodeId(nodeId);
    },
    openAssemblyNode(nodeId: string) {
      setTab("instructions");
      setAssemblyFocusNodeId(nodeId);
    },
    clearReveal: () => setRevealField(null),
    clearMcpFocus: () => setMcpFocusNodeId(undefined),
    clearAssemblyFocus: () => setAssemblyFocusNodeId(undefined),
  };
}
