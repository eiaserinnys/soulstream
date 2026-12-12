import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { RotateCw } from "lucide-react";
import { Button, DashboardIconCap, FrameNotice } from "@seosoyoung/soul-ui";

import { AgentContextAssemblyView, type AssemblySummary } from "../AgentContextAssemblyView";
import type { Row } from "../../../../packages/wire-schema/src/agent_profile_context";
import { AgentSectionHead } from "./AgentFormRow";
import { AgentNodeRow, focusNodeRow } from "./AgentNodeRow";
import type { AgentProfileEditor } from "./useAgentProfileEditor";

export function assemblyProps(editor: AgentProfileEditor, nodeId: string) {
  const { draft, nodeAgent, lists } = editor;
  const agentId = nodeAgent?.id ?? draft!.agent_id;
  const fixedBackend = draft?.node_bindings.find((binding) => binding.node_id === nodeId)?.overrides?.backend
    ?? draft?.backend ?? nodeAgent?.backend;
  return {
    target: draft ? { kind: "central" as const, agentId, specs: editor.effectiveContexts } : { kind: "node" as const, agentId },
    nodeId,
    initialBackend: fixedBackend ?? lists[nodeId]?.find((agent) => agent.id === agentId)?.backend ?? "claude",
    presentOnNode: !lists[nodeId] || lists[nodeId]!.some((agent) => agent.id === agentId) || Boolean(nodeAgent),
    waiting: !fixedBackend && !lists[nodeId],
  };
}

export function AssemblyNodes({ editor, request, nodeIds, openNodeId, onTitles }: {
  editor: AgentProfileEditor;
  request: typeof fetch;
  nodeIds: string[];
  openNodeId?: string;
  onTitles(titles: Record<string, string>): void;
}) {
  const { t } = useTranslation();
  const { draft, nodeAgent, connectedNodeIds } = editor;
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set(openNodeId ? [openNodeId] : []));
  const [round, setRound] = useState(0);
  const section = useRef<HTMLElement>(null);
  const agentId = nodeAgent?.id ?? draft!.agent_id;

  const reportTitles = (rows: Row[]) =>
    onTitles(Object.fromEntries(rows.flatMap((row) => row.title ? [[row.nodeId, row.title]] : [])));

  useEffect(() => {
    const opened = Array.from(section.current?.querySelectorAll<HTMLElement>("[data-node-id]") ?? [])
      .find((row) => row.dataset.nodeId === openNodeId);
    const target = (opened ?? section.current)?.querySelector<HTMLElement>("button[aria-expanded]");
    section.current?.scrollIntoView?.({ block: "nearest" });
    target?.focus({ preventScroll: true });
  }, []);

  const toggle = (nodeId: string) => setExpanded((current) => {
    const next = new Set(current);
    if (next.has(nodeId)) next.delete(nodeId); else next.add(nodeId);
    return next;
  });

  const nodeRow = (nodeId: string, summary: AssemblySummary | null, body: ReactNode) => {
    const connected = connectedNodeIds.includes(nodeId);
    const open = connected && expanded.has(nodeId);
    const counts = summary?.counts;
    return (
      <AgentNodeRow
        nodeId={nodeId}
        connected={connected}
        expanded={open}
        onToggle={connected ? () => toggle(nodeId) : undefined}
        summary={!connected ? <span>{t("agents.node.disconnected")}</span>
          : summary?.status === "loading" ? <span role="status">{t("agents.assembly.loading")}</span>
            : counts ? (
              <>
                <span>{t("agents.assembly.includedCount", { count: counts.included })}</span>
                <span>{t("agents.assembly.excludedCount", { count: counts.excluded })}</span>
                {counts.failed > 0 && <span className="agent-node-failed">{t("agents.assembly.failedCount", { count: counts.failed })}</span>}
              </>
            ) : null}
        note={!open && summary?.status === "error" ? (
          <>
            <span role="alert" className="agent-node-error" data-v3-selectable-content="true">{summary.message ?? t("agents.assembly.error")}</span>
            <Button type="button" size="sm" variant="outline" onClick={(event) => { focusNodeRow(event.currentTarget); summary.retry(); }}>{t("agents.retry")}</Button>
          </>
        ) : null}
      >
        {body}
      </AgentNodeRow>
    );
  };

  return (
    <section ref={section} data-testid="agent-assembly-nodes" className="agent-assembly">
      <AgentSectionHead title={t("agents.assembly.title")}>
        {nodeIds.length > 0 && (
          <DashboardIconCap size="small" label={t("agents.assembly.rebuildNodes")} onClick={() => setRound((value) => value + 1)}>
            <RotateCw className="size-4" aria-hidden="true" />
          </DashboardIconCap>
        )}
      </AgentSectionHead>
      {nodeIds.length === 0 ? <FrameNotice>{t("agents.assembly.noPlacedNodes")}</FrameNotice> : (
        <div className="agent-node-rows">
          {nodeIds.map((nodeId) => connectedNodeIds.includes(nodeId) ? (
            <AgentContextAssemblyView
              key={`${agentId}:${nodeId}`}
              {...assemblyProps(editor, nodeId)}
              refreshKey={round}
              onRows={reportTitles}
              frame={(summary, body) => nodeRow(nodeId, summary, body)}
              request={request}
            />
          ) : <Fragment key={nodeId}>{nodeRow(nodeId, null, null)}</Fragment>)}
        </div>
      )}
    </section>
  );
}
