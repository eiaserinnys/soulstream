import { useEffect, useMemo, useRef, useState } from "react";

import { responseJson } from "./agent-profile-api";
import type { NodeAgent } from "./agent-profile-model";

export interface NodeOnlyAgent extends NodeAgent {
  nodeIds: string[];
}

export function useNodeAgentLists(nodeIds: string[], request: typeof fetch) {
  const key = nodeIds.join("\n");
  const [lists, setLists] = useState<Record<string, NodeAgent[]>>({});
  const requested = useRef(new Set<string>());

  useEffect(() => {
    for (const nodeId of requested.current) {
      if (!nodeIds.includes(nodeId)) requested.current.delete(nodeId);
    }
    for (const nodeId of nodeIds) {
      if (requested.current.has(nodeId)) continue;
      requested.current.add(nodeId);
      void (async () => {
        let agents: NodeAgent[] = [];
        try {
          const response = await request(`/api/nodes/${encodeURIComponent(nodeId)}/agents`, { credentials: "same-origin" });
          const body = await responseJson(response);
          if (response.ok && Array.isArray(body.agents)) agents = body.agents as NodeAgent[];
        } catch {
          agents = [];
        }
        setLists((previous) => ({ ...previous, [nodeId]: agents }));
      })();
    }
  }, [key, request]); // eslint-disable-line react-hooks/exhaustive-deps

  const nodeOnlyAgents = useMemo(() => {
    const merged = new Map<string, NodeOnlyAgent>();
    for (const nodeId of nodeIds) {
      for (const agent of lists[nodeId] ?? []) {
        if (agent.source !== "yaml") continue;
        const known = merged.get(agent.id);
        if (known) known.nodeIds.push(nodeId);
        else merged.set(agent.id, { ...agent, nodeIds: [nodeId] });
      }
    }
    return Array.from(merged.values());
  }, [lists, key]); // eslint-disable-line react-hooks/exhaustive-deps

  return { lists, nodeOnlyAgents, allLoaded: nodeIds.every((nodeId) => lists[nodeId]) };
}
