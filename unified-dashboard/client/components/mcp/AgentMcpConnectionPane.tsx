import { Fragment, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ExternalLink } from "lucide-react";
import {
  Button, DashboardIconCap, Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPopup, DialogTitle, FrameLoading, FrameNotice,
} from "@seosoyoung/soul-ui";

import { McpApiError, mcpRequestErrorText, type McpConfig } from "../../lib/mcp-api";
import { AgentSectionHead } from "../agent-settings/AgentFormRow";
import { AgentNodeRow } from "../agent-settings/AgentNodeRow";
import { CatalogSelectionField } from "../CatalogSelectionField";
import { SettingsAlert } from "../config/SettingsListDetail";
import type { AgentMcpDraft } from "./AgentMcpDraft";
import { AgentMcpPreview } from "./AgentMcpPreview";

export const mcpProfileName = (config: McpConfig, id: string) => {
  const profile = config.profiles.find((item) => item.id === id);
  if (!profile?.name) return id;
  return config.profiles.filter((other) => other.name === profile.name).length > 1 ? id : profile.name;
};

export function AgentMcpConnectionPane({ mcp, placedNodeIds, openNodeId, onFocusHandled, onEditProfile }: {
  mcp: AgentMcpDraft;
  placedNodeIds: string[];
  openNodeId?: string;
  onFocusHandled?(): void;
  onEditProfile(profileId?: string): void;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set(openNodeId ? [openNodeId] : []));
  const [forking, setForking] = useState<{ nodeId: string; profileId: string } | null>(null);
  const [forkOpen, setForkOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [forked, setForked] = useState(false);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const triggers = useRef(new Map<string, HTMLButtonElement>());
  const { config } = mcp;

  useEffect(() => {
    if (!openNodeId || !config) return;
    const frame = requestAnimationFrame(() => {
      const target = triggers.current.get(openNodeId) ?? document.getElementById("agent-profile-pane-mcp");
      target?.scrollIntoView?.({ block: "nearest" });
      target?.focus();
      onFocusHandled?.();
    });
    return () => cancelAnimationFrame(frame);
  }, [openNodeId, config, onFocusHandled]);

  if (!config) {
    const cause = mcp.loadFailure?.cause;
    if (!cause) return <FrameLoading inline label={t("mcp.loading")} />;
    if (cause instanceof McpApiError && cause.status === 403) return <p className="agent-node-text">{t("mcp.adminOnly")}</p>;
    return (
      <SettingsAlert>
        <span className="agent-node-inline">
          <span>{mcpRequestErrorText(cause, t)}</span>
          <Button type="button" size="sm" variant="outline" onClick={() => void mcp.reload()}>{t("mcp.reload")}</Button>
        </span>
      </SettingsAlert>
    );
  }

  const managedIds = new Set(config.managed_nodes.map((node) => node.node_id));
  const unmanaged = placedNodeIds.filter((nodeId) => !managedIds.has(nodeId));
  const toggle = (nodeId: string) => setExpanded((current) => {
    const next = new Set(current);
    if (next.has(nodeId)) next.delete(nodeId); else next.add(nodeId);
    return next;
  });
  const fork = async () => {
    if (!forking) return;
    setBusy(true);
    setForked(await mcp.fork(forking.nodeId));
    setBusy(false);
    setForkOpen(false);
  };

  return (
    <>
      <AgentSectionHead title={t("mcp.mcpProfile")} note={t("agents.mcpTab.noDefault")}>
        <Button type="button" size="sm" variant="ghost" className="agent-link-button" onClick={() => onEditProfile()}>
          <span>{t("agents.mcpTab.editInSettings")}</span><ExternalLink aria-hidden="true" />
        </Button>
      </AgentSectionHead>
      {forked ? <p role="status" className="agent-node-text">{t("mcp.profileForked")}</p> : null}
      {config.managed_nodes.length === 0 ? <FrameNotice>{t("agents.mcpTab.noManagedNodes")}</FrameNotice> : (
        <div className="agent-node-rows" data-testid="agent-mcp-nodes">
          {config.managed_nodes.map(({ node_id: nodeId, connected }) => {
            const profileId = mcp.choice(nodeId);
            const label = t("agents.mcpTab.nodeProfile", { node: nodeId });
            const others = profileId ? config.bindings.filter((item) => item.mcp_profile_id === profileId && item.agent_id !== mcp.agentId) : [];
            return (
              <AgentNodeRow
                key={nodeId}
                nodeId={nodeId}
                connected={connected}
                expanded={expanded.has(nodeId)}
                onToggle={() => toggle(nodeId)}
                control={(
                  <>
                    <CatalogSelectionField
                      label={label}
                      ariaLabel={label}
                      labelClassName="sr-only"
                      className="agent-node-select"
                      triggerRef={(element) => { if (element) triggers.current.set(nodeId, element); else triggers.current.delete(nodeId); }}
                      value={profileId}
                      selectedLabel={profileId ? mcpProfileName(config, profileId) : t("mcp.noConnection")}
                      options={[{ value: "", label: t("mcp.noConnection") }, ...config.profiles.map((item) => ({ value: item.id, label: mcpProfileName(config, item.id) }))]}
                      onValueChange={(next) => { setForked(false); mcp.choose(nodeId, next); }}
                    />
                    <span className="agent-node-action">
                      {profileId ? (
                        <DashboardIconCap size="small" label={t("agents.mcpTab.editNodeProfile", { node: nodeId })} onClick={() => onEditProfile(profileId)}>
                          <ExternalLink className="size-4" aria-hidden="true" />
                        </DashboardIconCap>
                      ) : null}
                    </span>
                  </>
                )}
                note={others.length ? (
                  <>
                    <span className="agent-node-note-text" data-v3-selectable-content="true">
                      {t("mcp.sameProfile")}{others.map((item, index) => (
                        <Fragment key={`${item.agent_id}:${item.node_id}`}>
                          {" "}<span className="agent-node-pair">{item.agent_id} ({item.node_id}){index < others.length - 1 ? "," : ""}</span>
                        </Fragment>
                      ))}
                    </span>
                    <Button type="button" size="sm" variant="outline" disabled={mcp.changeCount > 0}
                      onClick={() => { setForked(false); setForking({ nodeId, profileId }); setForkOpen(true); }}>{t("mcp.forkForAgent")}</Button>
                    {mcp.changeCount > 0 ? <span className="agent-node-note-text">{t("agents.mcpTab.forkAfterSave")}</span> : null}
                  </>
                ) : null}
              >
                <AgentMcpPreview mcp={mcp} nodeId={nodeId} />
              </AgentNodeRow>
            );
          })}
        </div>
      )}
      {unmanaged.length ? (
        <p className="agent-node-unmanaged" data-v3-selectable-content="true">{t("agents.mcpTab.unmanaged")}: {unmanaged.join(", ")}</p>
      ) : null}
      <Dialog open={forkOpen} onOpenChange={setForkOpen}>
        <DialogPopup className="approved-dialog" initialFocus={cancelButton} finalFocus={() => (forking && triggers.current.get(forking.nodeId)) || true}>
          <DialogHeader>
            <DialogTitle>{t("mcp.forkProfile")}</DialogTitle>
            <DialogDescription>{t("mcp.confirmFork", { node: forking?.nodeId ?? "", profile: forking ? mcpProfileName(config, forking.profileId) : "" })}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button ref={cancelButton} type="button" variant="outline" onClick={() => setForkOpen(false)}>{t("mcp.cancel")}</Button>
            <Button type="button" disabled={busy} onClick={() => void fork()}>{t("mcp.fork")}</Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}
