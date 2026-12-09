import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { createMcpApi, McpApiError, type McpConfig } from "../../lib/mcp-api";

type Binding = McpConfig["bindings"][number];

const bindingOf = (config: McpConfig | null, agentId: string, nodeId: string): Binding | undefined =>
  config?.bindings.find((binding) => binding.agent_id === agentId && binding.node_id === nodeId);

const isConflict = (error: unknown) => error instanceof McpApiError && error.status === 409;

export function useAgentMcpDraft({ agentId, active, request }: {
  agentId: string;
  active: boolean;
  request: typeof fetch;
}) {
  const api = useMemo(() => createMcpApi(request), [request]);
  const [config, setConfig] = useState<McpConfig | null>(null);
  const [loadFailure, setLoadFailure] = useState<{ cause: unknown } | null>(null);
  const [owned, setOwned] = useState<{ agentId: string; choices: Record<string, string> }>({ agentId, choices: {} });
  const [failure, setFailure] = useState<{ cause: unknown } | null>(null);
  const latestLoad = useRef(0);

  const choices = owned.agentId === agentId ? owned.choices : {};
  const savedProfile = (nodeId: string) => bindingOf(config, agentId, nodeId)?.mcp_profile_id ?? "";
  const changedNodeIds = config
    ? config.managed_nodes.map((node) => node.node_id).filter((nodeId) => nodeId in choices && choices[nodeId] !== savedProfile(nodeId))
    : [];

  const load = useCallback(async () => {
    const ticket = ++latestLoad.current;
    try {
      const next = await api.config();
      if (ticket !== latestLoad.current) return;
      if (!Array.isArray(next.managed_nodes)) throw new Error();
      setConfig(next);
      setLoadFailure(null);
    } catch (cause) {
      if (ticket === latestLoad.current) setLoadFailure({ cause });
    }
  }, [api]);

  const pending = changedNodeIds.length > 0;
  useEffect(() => { setFailure(null); }, [agentId]);
  useEffect(() => {
    if (active && agentId && !pending) void load();
  }, [active, agentId, load]); // eslint-disable-line react-hooks/exhaustive-deps

  const write = async (nodeIds: string[], profileId: string, base: McpConfig, fork = false) => {
    const version = nodeIds.map((nodeId) => bindingOf(base, agentId, nodeId)?.version).find((value) => value !== undefined);
    const response = await api.setAgentMcpBinding(agentId, {
      node_ids: nodeIds,
      mcp_profile_id: profileId || null,
      ...(version === undefined ? {} : { expected_version: version }),
      expected_revision: base.current_revision,
      ...(fork ? { fork: true } : {}),
    });
    const kept = base.bindings.filter((binding) => binding.agent_id !== agentId || !nodeIds.includes(binding.node_id));
    const written = profileId ? nodeIds.map((nodeId) => response.bindings.find((binding) => binding.node_id === nodeId)
      ?? { agent_id: agentId, node_id: nodeId, mcp_profile_id: profileId, version: (bindingOf(base, agentId, nodeId)?.version ?? 0) + 1 }) : [];
    const next = { ...base, current_revision: response.current_revision, bindings: [...kept, ...written] };
    setConfig(next);
    return next;
  };

  return {
    api,
    agentId,
    config,
    loadFailure,
    failure,
    conflict: isConflict(failure?.cause),
    changeCount: changedNodeIds.length,
    savedProfile,
    choice: (nodeId: string) => choices[nodeId] ?? savedProfile(nodeId),
    binding: (nodeId: string) => bindingOf(config, agentId, nodeId),
    choose(nodeId: string, profileId: string) {
      setOwned({ agentId, choices: { ...choices, [nodeId]: profileId } });
    },
    discard() {
      if (isConflict(failure?.cause)) void load();
      setOwned({ agentId, choices: {} });
      setFailure(null);
    },
    clearFailure() {
      setFailure(null);
    },
    load,
    async reload() {
      setFailure(null);
      await load();
    },
    async save(): Promise<boolean> {
      if (!config || !changedNodeIds.length) return true;
      if (isConflict(failure?.cause)) return false;
      setFailure(null);
      const groups = new Map<string, string[]>();
      for (const nodeId of changedNodeIds) groups.set(choices[nodeId]!, [...groups.get(choices[nodeId]!) ?? [], nodeId]);
      try {
        let current = config;
        for (const [profileId, nodeIds] of groups) current = await write(nodeIds, profileId, current);
      } catch (cause) {
        setFailure({ cause });
        return false;
      }
      setOwned({ agentId, choices: {} });
      await load();
      return true;
    },
    async fork(nodeId: string): Promise<boolean> {
      if (!config) return false;
      setFailure(null);
      try {
        await write([nodeId], savedProfile(nodeId), config, true);
      } catch (cause) {
        setFailure({ cause });
        return false;
      }
      setOwned({ agentId, choices: {} });
      await load();
      return true;
    },
  };
}

export type AgentMcpDraft = ReturnType<typeof useAgentMcpDraft>;
