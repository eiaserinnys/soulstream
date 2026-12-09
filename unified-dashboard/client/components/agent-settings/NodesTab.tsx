import { useState } from "react";
import { useTranslation } from "react-i18next";

import { AgentProfileNodeBindingsFields } from "../AgentProfileNodeBindingsFields";
import { NodeMatrix } from "./NodeMatrix";
import { matrixRows } from "./node-matrix-rows";
import { placedNodeIds } from "../../../../packages/wire-schema/src/agent_profile_overrides";
import type { AgentProfileEditor } from "./useAgentProfileEditor";

export function NodesTab({ editor, request }: { editor: AgentProfileEditor; request: typeof fetch }) {
  const { t } = useTranslation();
  const [focusWorkspace, setFocusWorkspace] = useState<{ nodeId: string } | null>(null);
  const draft = editor.draft!;
  const placed = placedNodeIds(draft.node_bindings);
  const columns = [
    ...placed.map((nodeId) => ({ nodeId, placed: true, connected: editor.connectedNodeIds.includes(nodeId) })),
    ...editor.connectedNodeIds.filter((nodeId) => !placed.includes(nodeId)).map((nodeId) => ({ nodeId, placed: false, connected: true })),
  ];
  const rows = matrixRows({ editor, request, t, openWorkspace: (nodeId) => setFocusWorkspace({ nodeId }) });
  return (
    <>
      {columns.length > 0 && (
        <NodeMatrix columns={columns} rows={rows} onPlace={(nodeId) => {
          editor.change({ node_bindings: [...draft.node_bindings, { node_id: nodeId, workspace_dir: "" }] });
          setFocusWorkspace({ nodeId });
        }} />
      )}
      <AgentProfileNodeBindingsFields value={draft.node_bindings} nodeIds={editor.connectedNodeIds}
        savedNodeIds={editor.saved?.node_bindings.map(({ node_id }) => node_id) ?? []} validate={editor.validateBindings}
        focusWorkspace={focusWorkspace} onChange={(node_bindings) => editor.change({ node_bindings })} />
    </>
  );
}
