import { useCallback, useEffect, useRef, useState } from 'react';
import {
  applyMcpBindingWrite, changedMcpNodeIds, groupMcpNodesByProfile, mcpBindingBody, mcpBindingOf, type McpConfig,
} from '../../../../../packages/wire-schema/src/agent_profile_mcp';
import { createApiClient } from '../../../api/client';
import { readAdminFailure } from '../adminSettingsFailure';

const isConflict = (cause: unknown) => readAdminFailure(cause).status === 409;

/** 에이전트의 노드별 MCP 프로필 초안. 설정은 이 훅이 읽고, 초안은 에이전트마다 따로 가진다. */
export function useAgentMcp({ serverUrl, agentId, active }: { serverUrl: string; agentId: string; active: boolean }) {
  const [config, setConfig] = useState<McpConfig | null>(null);
  const [loadFailure, setLoadFailure] = useState<{ cause: unknown } | null>(null);
  const [owned, setOwned] = useState<{ agentId: string; choices: Record<string, string> }>({ agentId, choices: {} });
  const [failure, setFailure] = useState<{ cause: unknown } | null>(null);
  const latestLoad = useRef(0);

  const choices = owned.agentId === agentId ? owned.choices : {};
  const savedProfile = (nodeId: string) => mcpBindingOf(config, agentId, nodeId)?.mcp_profile_id ?? '';
  const changedNodeIds = changedMcpNodeIds(config, agentId, choices);
  const pending = changedNodeIds.length > 0;

  const load = useCallback(async () => {
    const ticket = ++latestLoad.current;
    try {
      const next = await createApiClient(serverUrl).getMcpConfig();
      if (ticket !== latestLoad.current) return;
      if (!Array.isArray(next.managed_nodes)) throw new Error('mcp config');
      setConfig(next);
      setLoadFailure(null);
    } catch (cause) {
      if (ticket === latestLoad.current) setLoadFailure({ cause });
    }
  }, [serverUrl]);

  useEffect(() => { setFailure(null); }, [agentId]);
  useEffect(() => {
    if (active && agentId && !pending) void load();
  }, [active, agentId, load]);

  const write = async (nodeIds: string[], profileId: string, base: McpConfig, fork = false) => {
    const response = await createApiClient(serverUrl).putAgentMcpBinding(agentId, mcpBindingBody(base, agentId, nodeIds, profileId, fork));
    const next = applyMcpBindingWrite(base, agentId, nodeIds, profileId, response);
    setConfig(next);
    return next;
  };
  const clearChoices = () => setOwned({ agentId, choices: {} });

  return {
    agentId, config, loadFailure, failure,
    conflict: !!failure && isConflict(failure.cause),
    changeCount: changedNodeIds.length,
    savedProfile,
    choice: (nodeId: string) => choices[nodeId] ?? savedProfile(nodeId),
    choose: (nodeId: string, profileId: string) => setOwned({ agentId, choices: { ...choices, [nodeId]: profileId } }),
    preview: (nodeId: string, profileId?: string) => createApiClient(serverUrl).previewAgentMcp(agentId, nodeId, profileId),
    discard() {
      if (failure && isConflict(failure.cause)) void load();
      clearChoices();
      setFailure(null);
    },
    /** 새로 읽기: 초안을 버리고 설정을 다시 읽는다. */
    async reload() {
      clearChoices();
      setFailure(null);
      await load();
    },
    async save(): Promise<boolean> {
      if (!config || !changedNodeIds.length) return true;
      if (failure && isConflict(failure.cause)) return false;
      setFailure(null);
      try {
        let current = config;
        for (const [profileId, nodeIds] of groupMcpNodesByProfile(changedNodeIds, choices)) current = await write(nodeIds, profileId, current);
      } catch (cause) {
        setFailure({ cause });
        return false;
      }
      clearChoices();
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
      clearChoices();
      await load();
      return true;
    },
  };
}

export type AgentMcp = ReturnType<typeof useAgentMcp>;
