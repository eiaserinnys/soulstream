import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { effectiveContexts, type AssemblyTarget } from '../../../../../packages/wire-schema/src/agent_profile_context';
import { SettingsSection } from '../SettingsSection';
import { AgentAssemblySection } from './AgentAssemblySection';
import { AgentAtomSection } from './AgentAtomSection';
import { AgentBundleSection } from './AgentBundleSection';
import type { AgentEditor } from './useAgentEditor';
import { useContextBundles } from './useContextBundles';

/** 지침 탭: 번들 순서, Atom 항목, 배치 노드별 조립 결과. 노드 설정 에이전트는 조립 결과만 보인다. */
export function AgentInstructionsTab({ serverUrl, editor, agentId, placedNodeIds, connectedNodeIds, focusNodeId, onFocusHandled }: {
  serverUrl: string;
  editor: AgentEditor;
  agentId: string;
  placedNodeIds: string[];
  connectedNodeIds: string[];
  /** 노드 탭에서 건너온 조립 줄. */
  focusNodeId?: string;
  onFocusHandled(): void;
}) {
  const { t: translate } = useTranslation();
  const { draft } = editor;
  const list = useContextBundles(serverUrl, !!draft);
  const target = useMemo<AssemblyTarget>(() => draft
    ? { kind: 'central', agentId: draft.agent_id, specs: effectiveContexts(draft.context_bundles, list.bundles ?? [], draft.atom_contexts, translate('agents:profile.label')) }
    : { kind: 'node', agentId }, [draft, list.bundles, agentId, translate]);
  return <SettingsSection id="agent-instructions" title="" flattened fullWidthChildIndexes={[0, 1, 2]}>
    {draft ? <AgentBundleSection draft={draft} list={list} onChange={context_bundles => editor.change({ context_bundles })}/> : null}
    {draft ? <AgentAtomSection contexts={draft.atom_contexts} onChange={atom_contexts => editor.change({ atom_contexts })}/> : null}
    <AgentAssemblySection serverUrl={serverUrl} target={target} draft={draft} nodeIds={placedNodeIds} connectedNodeIds={connectedNodeIds}
      focusNodeId={!draft || !draft.context_bundles.length || list.bundles || list.failed ? focusNodeId : undefined} onFocusHandled={onFocusHandled}/>
  </SettingsSection>;
}
