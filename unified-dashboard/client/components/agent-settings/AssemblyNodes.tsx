import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { RotateCw } from "lucide-react";
import { readServerError } from "@seosoyoung/soul-ui/lib/server-http-error";
import { Button, DashboardIconCap, FrameLoading, FrameNotice } from "@seosoyoung/soul-ui";

import { AgentContextAssemblyView } from "../AgentContextAssemblyView";
import { buildRows, type PreviewResponse } from "../agent-context-assembly-model";
import { AgentSectionHead } from "./AgentFormRow";
import { AgentNodeRow, focusNodeRow } from "./AgentNodeRow";
import type { AgentProfileEditor } from "./useAgentProfileEditor";

type NodeResult =
  | { status: "loading" }
  | { status: "ready"; included: number; excluded: number }
  | { status: "error"; message: string | null };

export function AssemblyNodes({ editor, request, nodeIds, onTitles }: {
  editor: AgentProfileEditor;
  request: typeof fetch;
  nodeIds: string[];
  onTitles(titles: Record<string, string>): void;
}) {
  const { t } = useTranslation();
  const { draft, nodeAgent, lists, connectedNodeIds } = editor;
  const [results, setResults] = useState<Record<string, NodeResult>>({});
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [round, setRound] = useState(0);
  const requested = useRef(new Map<string, number>());
  const section = useRef<HTMLElement>(null);
  const agentId = nodeAgent?.id ?? draft!.agent_id;

  const listedBackend = (nodeId: string) => lists[nodeId]?.find((agent) => agent.id === agentId)?.backend;
  const backendOf = (nodeId: string) => draft?.backend ?? nodeAgent?.backend ?? listedBackend(nodeId) ?? "claude";

  useEffect(() => {
    const target = section.current?.querySelector<HTMLElement>("button[aria-expanded]");
    section.current?.scrollIntoView?.({ block: "nearest" });
    target?.focus({ preventScroll: true });
  }, []);

  const preview = async (nodeId: string, backend: string, ticket: number) => {
    const settle = (result: NodeResult) => {
      if (requested.current.get(nodeId) === ticket) setResults((current) => ({ ...current, [nodeId]: result }));
    };
    settle({ status: "loading" });
    const session = { source: "browser", backend, agent: agentId };
    const specs = draft ? editor.effectiveContexts : null;
    try {
      const response = await request(`/api/nodes/${encodeURIComponent(nodeId)}/agents/context-preview`, {
        method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
        body: JSON.stringify(specs ? { atom_contexts: specs.map(({ context }) => context), session } : { agent_id: agentId, session }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(readServerError(body).message);
      if (!body.manifest || !Array.isArray(body.sections)) throw new Error();
      const data = body as PreviewResponse;
      const rows = buildRows(specs, data, "");
      const included = rows.filter((row) => row.status === "ok").length;
      onTitles(Object.fromEntries(rows.flatMap((row) => row.title ? [[row.nodeId, row.title]] : [])));
      settle({ status: "ready", included, excluded: rows.length - included });
    } catch (caught) {
      settle({ status: "error", message: caught instanceof Error && caught.message ? caught.message : null });
    }
  };

  useEffect(() => {
    for (const nodeId of nodeIds) {
      if (!connectedNodeIds.includes(nodeId) || requested.current.get(nodeId) === round) continue;
      if (!draft?.backend && !nodeAgent?.backend && !lists[nodeId]) continue;
      requested.current.set(nodeId, round);
      void preview(nodeId, backendOf(nodeId), round);
    }
  }, [nodeIds.join("\n"), connectedNodeIds, lists, round]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (nodeId: string) => setExpanded((current) => {
    const next = new Set(current);
    if (next.has(nodeId)) next.delete(nodeId); else next.add(nodeId);
    return next;
  });
  const retry = (nodeId: string) => {
    const ticket = requested.current.get(nodeId) ?? round;
    void preview(nodeId, backendOf(nodeId), ticket);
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
          {nodeIds.map((nodeId) => {
            const connected = connectedNodeIds.includes(nodeId);
            const result = results[nodeId] ?? { status: "loading" };
            const entry = lists[nodeId]?.find((agent) => agent.id === agentId);
            return (
              <AgentNodeRow
                key={nodeId}
                nodeId={nodeId}
                connected={connected}
                expanded={connected && expanded.has(nodeId)}
                onToggle={connected ? () => toggle(nodeId) : undefined}
                summary={!connected ? <span>{t("agents.node.disconnected")}</span>
                  : result.status === "loading" ? <span role="status">{t("agents.assembly.loading")}</span>
                    : result.status === "ready" ? <><span>{t("agents.assembly.includedCount", { count: result.included })}</span><span>{t("agents.assembly.excludedCount", { count: result.excluded })}</span></>
                      : null}
                note={connected && result.status === "error" ? (
                  <>
                    <span role="alert" className="agent-node-error" data-v3-selectable-content="true">{result.message ?? t("agents.assembly.error")}</span>
                    <Button type="button" size="sm" variant="outline" onClick={(event) => { focusNodeRow(event.currentTarget); retry(nodeId); }}>{t("agents.retry")}</Button>
                  </>
                ) : null}
              >
                {!lists[nodeId] ? <FrameLoading inline label={t("agents.profile.loadingNodeAgents")} /> : (
                  <AgentContextAssemblyView
                    key={`${agentId}:${nodeId}`}
                    target={draft ? { kind: "central", agentId, specs: editor.effectiveContexts } : { kind: "node", agentId }}
                    nodeId={nodeId}
                    initialBackend={backendOf(nodeId)}
                    presentOnNode={Boolean(entry) || Boolean(nodeAgent)}
                    request={request}
                  />
                )}
              </AgentNodeRow>
            );
          })}
        </div>
      )}
    </section>
  );
}
