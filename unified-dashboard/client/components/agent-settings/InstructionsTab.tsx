import { useCallback, useEffect, useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ArrowDown, ArrowUp, ChevronDown, ExternalLink, X } from "lucide-react";
import { Button, DashboardIconCap } from "@seosoyoung/soul-ui";

import { AgentAtomContextFields, inputClassName, useRowFocus } from "../AgentAtomContextFields";
import { conditionChips, type AgentAtomContext } from "../../../../packages/wire-schema/src/agent_profile_context";
import { AgentSectionHead } from "./AgentFormRow";
import { useBundleFocus } from "./useBundleFocus";
import { AssemblyNodes } from "./AssemblyNodes";
import type { ProfileDraft } from "../../../../packages/wire-schema/src/agent_profile";
import type { AgentProfileEditor } from "./useAgentProfileEditor";

export function InstructionsTab({ editor, request, onOpenBundles }: {
  editor: AgentProfileEditor;
  request: typeof fetch;
  onOpenBundles(): void;
}) {
  const { t } = useTranslation();
  const { draft, nodeAgent } = editor;
  const [openNodeId] = useState(editor.assemblyFocusNodeId);
  const [assemblyOpen, setAssemblyOpen] = useState(Boolean(openNodeId));
  useEffect(() => editor.clearAssemblyFocus(), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [titles, setTitles] = useState<Record<string, string>>({});
  const addTitles = useCallback((next: Record<string, string>) => setTitles((current) => ({ ...current, ...next })), []);
  const nodeIds = draft ? Array.from(new Set(draft.node_bindings.map(({ node_id }) => node_id).filter(Boolean))) : nodeAgent?.nodeIds ?? [];
  const assemblyId = useId();
  const assemblyButton = (
    <Button type="button" size="sm" variant="ghost" aria-expanded={assemblyOpen} aria-controls={assemblyOpen ? assemblyId : undefined}
      onClick={() => setAssemblyOpen((open) => !open)}>
      <span>{t("agents.assembly.show")}</span><ChevronDown className="agent-disclosure-chevron" aria-hidden="true" />
    </Button>
  );
  return (
    <>
      {draft && <BundleSection draft={draft} editor={editor} onOpenBundles={onOpenBundles} />}
      {draft ? <AtomSection draft={draft} editor={editor} titles={titles} assemblyButton={assemblyButton} /> : <div>{assemblyButton}</div>}
      {assemblyOpen && (draft || nodeAgent) && (
        <div id={assemblyId}>
          <AssemblyNodes editor={editor} request={request} nodeIds={nodeIds} openNodeId={openNodeId} onTitles={addTitles} />
        </div>
      )}
    </>
  );
}

function BundleSection({ draft, editor, onOpenBundles }: { draft: ProfileDraft; editor: AgentProfileEditor; onOpenBundles(): void }) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState("");
  const focus = useBundleFocus(draft.context_bundles);
  const move = (index: number, offset: -1 | 1) => {
    const next = [...draft.context_bundles];
    [next[index], next[index + offset]] = [next[index + offset]!, next[index]!];
    focus.after(draft.context_bundles[index]!, offset < 0 ? "up" : "down");
    editor.change({ context_bundles: next });
  };
  const remove = (index: number) => {
    focus.after(draft.context_bundles[index + 1] ?? draft.context_bundles[index - 1] ?? "", "remove");
    editor.change({ context_bundles: draft.context_bundles.filter((_, current) => current !== index) });
  };
  return (
    <section>
      <AgentSectionHead title={t("agents.bundle.title")} note={draft.context_bundles.length}>
        <Button type="button" size="sm" variant="ghost" onClick={onOpenBundles}>
          <span>{t("agents.bundle.manage")}</span><ExternalLink aria-hidden="true" />
        </Button>
      </AgentSectionHead>
      <div ref={focus.list} className="agent-bundle-list">
        {draft.context_bundles.map((bundleId, index) => {
          const bundle = editor.bundles.find((candidate) => candidate.bundle_id === bundleId);
          const chips = conditionChips(bundle?.atom_contexts ?? []);
          return (
            <div key={bundleId} className="agent-bundle-row" data-bundle-id={bundleId}>
              <div className="agent-bundle-text">
                <div className="agent-bundle-name" data-v3-selectable-content="true">
                  <strong title={bundleId}>{bundleId}</strong>
                  {bundle?.description ? <small title={bundle.description}>{bundle.description}</small> : null}
                </div>
                {chips.length > 0 && (
                  <div className="agent-bundle-chips">
                    {chips.map((chip) => (
                      <span key={chip.key} className="agent-chip" data-testid="bundle-condition">
                        {chip.labelKey ? t(chip.labelKey) : chip.field} {chip.values}
                      </span>
                    ))}
                  </div>
                )}
              </div>
              <div className="agent-bundle-actions">
                <DashboardIconCap size="small" data-bundle-action="up" label={t("agents.bundle.moveUpLabel", { bundleId })} disabled={index === 0} onClick={() => move(index, -1)}>
                  <ArrowUp className="size-4" aria-hidden="true" />
                </DashboardIconCap>
                <DashboardIconCap size="small" data-bundle-action="down" label={t("agents.bundle.moveDownLabel", { bundleId })} disabled={index === draft.context_bundles.length - 1} onClick={() => move(index, 1)}>
                  <ArrowDown className="size-4" aria-hidden="true" />
                </DashboardIconCap>
                <DashboardIconCap size="small" data-bundle-action="remove" label={t("agents.bundle.removeLabel", { bundleId })} onClick={() => remove(index)}>
                  <X className="size-4" aria-hidden="true" />
                </DashboardIconCap>
              </div>
            </div>
          );
        })}
        {draft.context_bundles.length === 0 && <p className="agent-help text-xs">{t("agents.bundle.noReferences")}</p>}
        <div className="flex items-end gap-2">
          <label className="min-w-0 flex-1 text-xs font-medium">
            {t("agents.bundle.select")}
            <select data-bundle-add="" aria-label={t("agents.bundle.toAdd")} className={inputClassName} value={selected} onChange={(event) => setSelected(event.target.value)}>
              <option value="">{t("agents.bundle.selectToAdd")}</option>
              {editor.bundles.filter((bundle) => !draft.context_bundles.includes(bundle.bundle_id)).map((bundle) => (
                <option key={bundle.bundle_id} value={bundle.bundle_id}>{bundle.bundle_id} · {bundle.description}</option>
              ))}
            </select>
          </label>
          <Button type="button" variant="outline" disabled={!selected} onClick={() => {
            focus.after("", "remove");
            editor.change({ context_bundles: [...draft.context_bundles, selected] });
            setSelected("");
          }}>{t("agents.bundle.add")}</Button>
        </div>
      </div>
    </section>
  );
}

function AtomSection({ draft, editor, titles, assemblyButton }: {
  draft: ProfileDraft;
  editor: AgentProfileEditor;
  titles: Record<string, string>;
  assemblyButton: ReactNode;
}) {
  const { t } = useTranslation();
  const atomRows = useRowFocus(draft.atom_contexts.length);
  const update = (index: number, next: AgentAtomContext) =>
    editor.change({ atom_contexts: draft.atom_contexts.map((current, row) => row === index ? next : current) });
  return (
    <section>
      <AgentSectionHead title={t("agents.context.atom")} note={draft.atom_contexts.length}>
        {assemblyButton}
        <div ref={atomRows.add}>
          <Button type="button" size="sm" variant="outline" onClick={() => {
            atomRows.focusRow(draft.atom_contexts.length);
            editor.change({ atom_contexts: [...draft.atom_contexts, { node_id: "", mode: "full" }] });
          }}>{t("agents.context.addSource")}</Button>
        </div>
      </AgentSectionHead>
      <div ref={atomRows.rows} className="space-y-3">
        {draft.atom_contexts.map((context, index) => (
          <AgentAtomContextFields
            key={index}
            context={context}
            index={index}
            title={titles[context.node_id]}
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
