import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft } from "lucide-react";
import { Button, FrameNotice, Switch } from "@seosoyoung/soul-ui";

import { AgentProfileExecutionFields } from "../AgentProfileExecutionFields";
import { AgentProfileToolLimitFields } from "../AgentProfileToolLimitFields";
import { SettingsDetailHeader } from "../config/SettingsListDetail";
import { AgentMcpConnectionPane } from "../mcp/AgentMcpConnectionPane";
import { AgentFormRow } from "./AgentFormRow";
import { AgentAvatar } from "./AgentList";
import { AgentTabs } from "./AgentTabs";
import { InstructionsTab } from "./InstructionsTab";
import { useFieldScope } from "./NodeOverrideRows";
import { NodesTab } from "./NodesTab";
import { ModelPresetPicker } from "./ModelPresetPicker";
import { ProfileCategoryFields } from "./ProfileCategoryFields";
import { OverviewTab } from "./OverviewTab";
import type { ModelPresetUnion } from "./model-preset-union";
import type { AgentProfileEditor } from "./useAgentProfileEditor";

export function AgentDetail({ editor, union, request, onEditMcpProfile, onOpenBundles }: {
  editor: AgentProfileEditor;
  union: ModelPresetUnion;
  request: typeof fetch;
  onEditMcpProfile(profileId?: string): void;
  onOpenBundles(): void;
}) {
  const { t } = useTranslation();
  const root = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(editor.detailOpen);
  const { draft, saved, nodeAgent, tab, revealField } = editor;
  const scope = useFieldScope(editor, union);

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

  useEffect(() => {
    if (!revealField) return;
    const row = root.current?.querySelector<HTMLElement>(`[data-scope-field="${revealField}"]`);
    row?.scrollIntoView?.({ block: "nearest" });
    row?.querySelector<HTMLElement>("[data-scope-pill]")?.focus({ preventScroll: true });
    editor.clearReveal();
  }, [revealField]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!draft && !nodeAgent) return <div className="agent-detail" data-testid="agent-profile-editor"><FrameNotice>{t("agents.profile.empty")}</FrameNotice></div>;

  const id = nodeAgent?.id ?? draft!.agent_id;
  const title = (nodeAgent?.name ?? saved?.name) || t("agents.editor.newAgent");
  const places = nodeAgent ? nodeAgent.nodeIds.length : saved?.node_bindings.length ?? 0;
  const placedNodeIds = nodeAgent ? nodeAgent.nodeIds : draft!.node_bindings.map(({ node_id }) => node_id).filter(Boolean);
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
        {tab === "overview" && <>
          <OverviewTab editor={editor} union={union} />
          {saved && !nodeAgent && <ProfileCategoryFields key={id} agentId={id} request={request} />}
        </>}
        {tab === "execution" && draft && (
          <>
            <AgentFormRow label={t("agents.profile.execution.model")} scope={scope("default_preset")}>
              <ModelPresetPicker label={t("agents.profile.execution.model")} value={draft.default_preset ?? ""} emptyLabel={t("agents.unassigned")}
                union={union} onChange={(presetId) => editor.change({ default_preset: presetId || null })} />
            </AgentFormRow>
            <AgentFormRow label={t("agents.profile.execution.hostAccess")} htmlFor="agent-host-access">
              <Switch aria-label={t("agents.profile.execution.hostAccess")} id="agent-host-access" checked={draft.allow_host_and_knowledge === true}
                onCheckedChange={enabled => editor.change({ allow_host_and_knowledge: enabled })} />
              <p role={draft.allow_host_and_knowledge ? "alert" : undefined} className="agent-dialog-text mt-2">{t("agents.profile.execution.hostWarning")}</p>
            </AgentFormRow>
            <AgentProfileExecutionFields value={draft} scope={scope} onChange={editor.change} />
          </>
        )}
        {tab === "instructions" && <InstructionsTab key={id} editor={editor} request={request} onOpenBundles={onOpenBundles} />}
        {tab === "tools" && draft && (
          <section data-testid="agent-profile-tool-limits">
            <AgentProfileToolLimitFields key={id} value={draft} scope={scope} onChange={editor.change} />
          </section>
        )}
        {tab === "mcp" && (
          <AgentMcpConnectionPane key={id} mcp={editor.mcp} placedNodeIds={placedNodeIds} onEditProfile={onEditMcpProfile}
            openNodeId={editor.mcpFocusNodeId} onFocusHandled={editor.clearMcpFocus} />
        )}
        {tab === "nodes" && draft && <NodesTab key={id} editor={editor} request={request} />}
      </div>
    </div>
  );
}
