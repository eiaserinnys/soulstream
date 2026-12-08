import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, FrameLoading, FrameNotice } from "@seosoyoung/soul-ui";

import { AgentAtomContextFields, SectionHeading, inputClassName, useRowFocus, type AgentAtomContext } from "../AgentAtomContextFields";
import { AgentContextAssemblyView } from "../AgentContextAssemblyView";
import { ExecNodeSelect } from "../config/ExecNodeSelect";
import type { ProfileDraft } from "./agent-profile-model";
import type { AgentProfileEditor } from "./useAgentProfileEditor";

export function InstructionsTab({ editor, request }: { editor: AgentProfileEditor; request: typeof fetch }) {
  const { t } = useTranslation();
  const { draft, nodeAgent, tabNodeId, tabNodeIds, lists } = editor;
  const listed = lists[tabNodeId];
  const nodeEntry = listed?.find((agent) => agent.id === (nodeAgent?.id ?? draft?.agent_id));
  return (
    <>
      {draft && <BundleSection draft={draft} editor={editor} />}
      {draft && <AtomSection draft={draft} editor={editor} />}
      <section className="agent-assembly">
        <ExecNodeSelect value={tabNodeId} nodeIds={tabNodeIds} onChange={editor.setExecNodeId} />
        {!tabNodeId ? (
          <FrameNotice>{t("agents.assignment.noNodes")}</FrameNotice>
        ) : !listed ? (
          <FrameLoading label={t("agents.profile.loadingNodeAgents")} />
        ) : nodeAgent ? (
          <AgentContextAssemblyView
            key={`node:${nodeAgent.id}`}
            target={{ kind: "node", agentId: nodeAgent.id }}
            nodeId={tabNodeId}
            initialBackend={nodeAgent.backend ?? "claude"}
            presentOnNode
            request={request}
          />
        ) : draft ? (
          <AgentContextAssemblyView
            key={`central:${draft.agent_id}`}
            target={{ kind: "central", agentId: draft.agent_id, specs: editor.effectiveContexts }}
            nodeId={tabNodeId}
            initialBackend={nodeEntry?.backend ?? "claude"}
            presentOnNode={Boolean(nodeEntry)}
            request={request}
          />
        ) : null}
      </section>
    </>
  );
}

function BundleSection({ draft, editor }: { draft: ProfileDraft; editor: AgentProfileEditor }) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState("");
  const move = (index: number, offset: -1 | 1) => {
    const next = [...draft.context_bundles];
    [next[index], next[index + offset]] = [next[index + offset]!, next[index]!];
    editor.change({ context_bundles: next });
  };
  return (
    <section>
      <SectionHeading title={t("agents.bundle.title")} />
      <p className="mb-2 agent-help text-xs">{t("agents.bundle.editHelp")}</p>
      <div className="space-y-2">
        {draft.context_bundles.map((bundleId, index) => {
          const bundle = editor.bundles.find((candidate) => candidate.bundle_id === bundleId);
          return (
            <div key={bundleId} className="flex items-center gap-2 rounded-floor border border-border bg-muted/10 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1 truncate" title={bundle?.description} data-v3-selectable-content="true">
                <strong>{bundleId}</strong>{bundle?.description ? ` · ${bundle.description}` : ""}
              </span>
              <Button type="button" size="sm" variant="ghost" aria-label={t("agents.bundle.moveUpLabel", { bundleId })} disabled={index === 0} onClick={() => move(index, -1)}>{t("agents.moveUp")}</Button>
              <Button type="button" size="sm" variant="ghost" aria-label={t("agents.bundle.moveDownLabel", { bundleId })} disabled={index === draft.context_bundles.length - 1} onClick={() => move(index, 1)}>{t("agents.moveDown")}</Button>
              <Button type="button" size="sm" variant="ghost" aria-label={t("agents.bundle.removeLabel", { bundleId })} onClick={() => editor.change({ context_bundles: draft.context_bundles.filter((_, current) => current !== index) })}>{t("agents.remove")}</Button>
            </div>
          );
        })}
        {draft.context_bundles.length === 0 && <p className="agent-help text-xs">{t("agents.bundle.noReferences")}</p>}
        <div className="flex items-end gap-2">
          <label className="min-w-0 flex-1 text-xs font-medium">
            {t("agents.bundle.select")}
            <select aria-label={t("agents.bundle.toAdd")} className={inputClassName} value={selected} onChange={(event) => setSelected(event.target.value)}>
              <option value="">{t("agents.bundle.selectToAdd")}</option>
              {editor.bundles.filter((bundle) => !draft.context_bundles.includes(bundle.bundle_id)).map((bundle) => (
                <option key={bundle.bundle_id} value={bundle.bundle_id}>{bundle.bundle_id} · {bundle.description}</option>
              ))}
            </select>
          </label>
          <Button type="button" variant="outline" disabled={!selected} onClick={() => {
            editor.change({ context_bundles: [...draft.context_bundles, selected] });
            setSelected("");
          }}>{t("agents.bundle.add")}</Button>
        </div>
      </div>
    </section>
  );
}

function AtomSection({ draft, editor }: { draft: ProfileDraft; editor: AgentProfileEditor }) {
  const { t } = useTranslation();
  const atomRows = useRowFocus(draft.atom_contexts.length);
  const update = (index: number, next: AgentAtomContext) =>
    editor.change({ atom_contexts: draft.atom_contexts.map((current, row) => row === index ? next : current) });
  return (
    <section>
      <div ref={atomRows.add}>
        <SectionHeading
          title={t("agents.context.atom")}
          actionLabel={t("agents.context.addSource")}
          onAction={() => {
            atomRows.focusRow(draft.atom_contexts.length);
            editor.change({ atom_contexts: [...draft.atom_contexts, { node_id: "", mode: "full" }] });
          }}
        />
      </div>
      <div ref={atomRows.rows} className="space-y-3">
        {draft.atom_contexts.map((context, index) => (
          <AgentAtomContextFields
            key={index}
            context={context}
            index={index}
            onChange={(next) => update(index, next)}
            onRemove={() => {
              atomRows.focusRow(index);
              editor.change({ atom_contexts: draft.atom_contexts.filter((_, current) => current !== index) });
            }}
          />
        ))}
        {draft.atom_contexts.length === 0 && <p className="agent-help text-xs">{t("agents.context.noSources")}</p>}
      </div>
    </section>
  );
}
