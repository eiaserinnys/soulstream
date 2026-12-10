import { useState } from 'react';
import type { OverrideField } from '../../../../../packages/wire-schema/src/agent_profile';
import { overrideCounter, overrideTab } from '../../../../../packages/wire-schema/src/agent_profile_overrides';
import type { AgentEditor } from './useAgentEditor';
import type { AgentModelPresets } from './useAgentModelPresets';

/** 범위 알약으로 펼친 칸과, 노드 탭에서 다른 탭의 자리로 옮겨 갈 때의 목적지. 에이전트마다 새로 시작한다. */
export function useAgentScopes({ editor, presets, connectedNodeIds }: {
  editor: AgentEditor;
  presets: AgentModelPresets;
  connectedNodeIds: string[];
}) {
  const [openFields, setOpenFields] = useState<ReadonlySet<OverrideField>>(new Set());
  const [revealField, setRevealField] = useState<OverrideField | null>(null);
  const [mcpFocusNodeId, setMcpFocusNodeId] = useState<string | undefined>(undefined);
  const [assemblyFocusNodeId, setAssemblyFocusNodeId] = useState<string | undefined>(undefined);

  return {
    editor, presets, connectedNodeIds, openFields, revealField, mcpFocusNodeId, assemblyFocusNodeId,
    overriddenNodes: overrideCounter(editor.draft),
    toggle(field: OverrideField) {
      setOpenFields(current => {
        const next = new Set(current);
        if (next.has(field)) next.delete(field); else next.add(field);
        return next;
      });
    },
    openField(field: OverrideField) {
      editor.setTab(overrideTab(field));
      setOpenFields(current => new Set(current).add(field));
      setRevealField(field);
    },
    openMcpNode(nodeId: string) {
      editor.setTab('mcp');
      setMcpFocusNodeId(nodeId);
    },
    openAssemblyNode(nodeId: string) {
      editor.setTab('instructions');
      setAssemblyFocusNodeId(nodeId);
    },
    clearReveal: () => setRevealField(null),
    clearMcpFocus: () => setMcpFocusNodeId(undefined),
    clearAssemblyFocus: () => setAssemblyFocusNodeId(undefined),
  };
}

export type AgentScopes = ReturnType<typeof useAgentScopes>;
