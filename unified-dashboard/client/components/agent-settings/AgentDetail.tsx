import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft } from "lucide-react";
import { Button, FrameLoading, FrameNotice } from "@seosoyoung/soul-ui";

import { AgentProfileExecutionFields } from "../AgentProfileExecutionFields";
import { AgentProfileNodeBindingsFields } from "../AgentProfileNodeBindingsFields";
import { AgentProfileToolLimitFields } from "../AgentProfileToolLimitFields";
import { SectionHeading } from "../AgentAtomContextFields";
import { ExecNodeSelect } from "../config/ExecNodeSelect";
import { SettingsDetailHeader } from "../config/SettingsListDetail";
import { AgentMcpConnectionPane } from "../mcp/AgentMcpConnectionPane";
import { AgentFormRow } from "./AgentFormRow";
import { AgentAvatar } from "./AgentList";
import { AgentTabs } from "./AgentTabs";
import { InstructionsTab } from "./InstructionsTab";
import { ModelPresetPicker } from "./ModelPresetPicker";
import { OverviewTab } from "./OverviewTab";
import type { ModelPresetUnion } from "./model-preset-union";
import type { AgentProfileEditor } from "./useAgentProfileEditor";

export function AgentDetail({ editor, union, request, onEditMcpProfile }: {
  editor: AgentProfileEditor;
  union: ModelPresetUnion;
  request: typeof fetch;
  onEditMcpProfile(profileId: string): void;
}) {
  const { t } = useTranslation();
  const root = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(editor.detailOpen);
  const { draft, saved, nodeAgent, tab } = editor;

  useEffect(() => {
    if (wasOpen.current === editor.detailOpen) return;
    wasOpen.current = editor.detailOpen;
    if (editor.detailOpen) {
      if (!root.current?.contains(document.activeElement)) back.current?.focus();
    } else {
      root.current?.closest("[data-testid='agent-profile-settings']")
        ?.querySelector<HTMLElement>("aside [data-settings-list-row][aria-current]")?.focus();
    }
  }, [editor.detailOpen]);

  if (!draft && !nodeAgent) return <div className="agent-detail" data-testid="agent-profile-editor"><FrameNotice>{t("agents.profile.empty")}</FrameNotice></div>;

  const id = nodeAgent?.id ?? draft!.agent_id;
  const title = (nodeAgent?.name ?? saved?.name) || t("agents.editor.newAgent");
  const places = nodeAgent ? nodeAgent.nodeIds.length : saved?.node_bindings.length ?? 0;
  const portraitUrl = editor.savedPortraitUrl(id, nodeAgent ? Boolean(nodeAgent.portraitUrl) : draft!.has_portrait);

  return (
    <div ref={root} className="agent-detail" data-testid="agent-profile-editor" onFocusCapture={() => editor.setDetailOpen(true)}>
      <Button ref={back} type="button" variant="ghost" size="sm" className="agent-back lg:hidden" onClick={() => editor.setDetailOpen(false)}>
        <ArrowLeft aria-hidden="true" />{t("agents.editor.backToList")}
      </Button>
      <SettingsDetailHeader
        title={title}
        selectableTitle
        subtitle={[id, t("agents.editor.runsOn", { count: places })].filter(Boolean).join(" · ")}
        leadingIcon={<AgentAvatar name={title} url={id ? portraitUrl : ""} />}
      />
      <AgentTabs value={tab} changes={editor.changes} enabled={editor.tabEnabled} onChange={editor.setTab} />
      <div key={tab} id="agent-profile-pane-panel" role="tabpanel" aria-labelledby={`agent-profile-pane-${tab}`} className="agent-panel">
        {nodeAgent && editor.tabNodeId && !editor.lists[editor.tabNodeId] ? <FrameLoading label={t("agents.profile.loadingNodeAgents")} /> : <>
        {tab === "overview" && <OverviewTab editor={editor} union={union} />}
        {tab === "execution" && draft && (
          <>
            <AgentFormRow label={t("agents.profile.execution.model")}>
              <ModelPresetPicker label={t("agents.profile.execution.model")} value={draft.default_preset ?? ""} emptyLabel={t("agents.unassigned")}
                union={union} onChange={(presetId) => editor.change({ default_preset: presetId || null })} />
            </AgentFormRow>
            <AgentProfileExecutionFields value={draft} onChange={editor.change} />
          </>
        )}
        {tab === "instructions" && <InstructionsTab key={id} editor={editor} request={request} />}
        {tab === "tools" && draft && (
          <section data-testid="agent-profile-tool-limits">
            <SectionHeading title={t("agents.profile.toolLimit.title")} />
            <AgentProfileToolLimitFields value={draft} onChange={editor.change} />
          </section>
        )}
        {tab === "mcp" && (
          <>
            <ExecNodeSelect value={editor.tabNodeId} nodeIds={editor.tabNodeIds} onChange={editor.setExecNodeId} />
            {editor.tabNodeId
              ? <AgentMcpConnectionPane key={`${id}:${editor.tabNodeId}`} agentId={id} nodeId={editor.tabNodeId} request={request}
                  onEditProfile={onEditMcpProfile} focusOnMount={editor.focusMcpTarget} onFocusHandled={() => editor.setFocusMcpTarget(false)} />
              : <FrameNotice>{t("agents.assignment.noNodes")}</FrameNotice>}
          </>
        )}
        {tab === "nodes" && draft && (
          <AgentProfileNodeBindingsFields value={draft.node_bindings} nodeIds={editor.connectedNodeIds}
            savedNodeIds={saved?.node_bindings.map(({ node_id }) => node_id) ?? []} validate={editor.validateBindings}
            onChange={(node_bindings) => editor.change({ node_bindings })} />
        )}
        </>}
      </div>
    </div>
  );
}
