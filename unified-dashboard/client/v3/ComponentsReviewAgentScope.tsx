import { useState } from "react";

import { AgentFormRow } from "../components/agent-settings/AgentFormRow";
import { AgentNodeRow } from "../components/agent-settings/AgentNodeRow";
import { NodeMatrix, type MatrixColumn, type MatrixRow } from "../components/agent-settings/NodeMatrix";
import { ScopePill } from "../components/agent-settings/ScopePill";
import { CatalogSelectionField } from "../components/CatalogSelectionField";

const options = [{ value: "", label: "기본값 따름" }, { value: "codex", label: "codex" }];

const row = (key: string, label: string, base: string | null, values: Record<string, string>): MatrixRow => ({
  key,
  label,
  base,
  cell: (nodeId, render) => render(values[nodeId]
    ? { text: values[nodeId]!, tone: "differs", source: "node", open: () => undefined }
    : { text: "같음", value: base ?? "", tone: "same", source: "default", open: () => undefined }),
});

export function AgentScopeReviewSample() {
  const [open, setOpen] = useState(true);
  const [backend, setBackend] = useState("codex");
  const [placed, setPlaced] = useState<string[]>(["node-a", "node-b"]);
  const columns: MatrixColumn[] = ["node-a", "node-b", "node-c"]
    .map((nodeId) => ({ nodeId, placed: placed.includes(nodeId), connected: nodeId !== "node-b" }));
  return <>
    <div className="v3-components-sample" data-component="ScopePill">
      <p className="v3-components-label">ScopePill · 모든 노드 같음 · 노드별 다름 · 펼침</p>
      <div className="flex flex-wrap gap-2">
        <ScopePill field="최대 턴" count={0} expanded={false} onToggle={() => undefined}/>
        <ScopePill field="모델" count={2} expanded={open} onToggle={() => setOpen(!open)}/>
      </div>
    </div>
    <div className="v3-components-sample" data-component="NodeOverrideRows">
      <p className="v3-components-label">노드 줄 · 칸 아래 전폭 · 기본값 칸과 같은 폭 · 끊긴 노드</p>
      <AgentFormRow label="백엔드" scope={{
        field: "backend",
        pill: <ScopePill field="백엔드" count={backend ? 1 : 0} expanded={open} onToggle={() => setOpen(!open)}/>,
        rows: open ? <div className="agent-scope-rows">
          {["node-a", "node-b"].map((nodeId) => <AgentNodeRow key={nodeId} variant="field" nodeId={nodeId} connected={nodeId === "node-a"}
            control={<CatalogSelectionField label={`${nodeId} 백엔드`} ariaLabel={`${nodeId} 백엔드`} labelClassName="sr-only" className="agent-node-select"
              value={nodeId === "node-a" ? backend : ""} selectedLabel={nodeId === "node-a" && backend ? backend : "기본값 따름"}
              options={options} onValueChange={nodeId === "node-a" ? setBackend : () => undefined}/>}/>)}
        </div> : null,
      }}>
        <CatalogSelectionField label="백엔드" ariaLabel="견본 백엔드" labelClassName="sr-only" value="claude" selectedLabel="claude"
          options={[{ value: "claude", label: "claude" }]} onValueChange={() => undefined}/>
      </AgentFormRow>
    </div>
    <div className="v3-components-sample" data-component="NodeMatrix">
      <p className="v3-components-label">NodeMatrix · 덮어쓴 값 · 같음 · 배치 안 됨 · 연결 끊김 · 좁은 폭은 노드별 구역</p>
      <NodeMatrix columns={columns} onPlace={(nodeId) => setPlaced([...placed, nodeId])} rows={[
        row("default_preset", "모델", "sample-sol", { "node-a": "sample-a" }),
        row("max_turns", "최대 턴", "24", { "node-b": "8" }),
      ]}/>
    </div>
  </>;
}
