import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge, Button, FrameLoading } from "@seosoyoung/soul-ui";

import { McpApiError, mcpRequestErrorText, type McpPreviewResult } from "../../lib/mcp-api";
import { DetailTabs } from "../../v3/DetailTabs";
import { focusNodeRow } from "../agent-settings/AgentNodeRow";
import { SettingsAlert } from "../config/SettingsListDetail";
import type { AgentMcpDraft } from "./AgentMcpDraft";
import { McpIconTile } from "./McpIcons";

type Variant = "normal" | "restricted";

export function AgentMcpPreview({ mcp, nodeId }: { mcp: AgentMcpDraft; nodeId: string }) {
  const { t } = useTranslation();
  const [preview, setPreview] = useState<McpPreviewResult | null>(null);
  const [failure, setFailure] = useState<{ cause: unknown } | null>(null);
  const [variant, setVariant] = useState<Variant>("normal");
  const [attempt, setAttempt] = useState(0);
  const { api, agentId } = mcp;
  const profileId = mcp.choice(nodeId);
  const saved = mcp.savedProfile(nodeId);
  const disconnecting = !profileId && Boolean(saved);
  const override = profileId && profileId !== saved ? profileId : undefined;

  useEffect(() => {
    setPreview(null);
    setFailure(null);
    if (disconnecting) return;
    let active = true;
    void api.previewAgentMcp(agentId, nodeId, override).then((result) => {
      if (!active) return;
      setPreview(result);
      if (!result.isolation_enabled) setVariant("normal");
    }).catch((cause) => { if (active) setFailure({ cause }); });
    return () => { active = false; };
  }, [api, agentId, nodeId, disconnecting, override, mcp.config?.current_revision, attempt]);

  if (disconnecting) return <p className="agent-node-text">{t("mcp.disconnectOnSave")}</p>;
  if (failure) {
    const down = failure.cause instanceof McpApiError && failure.cause.status === 503;
    return (
      <SettingsAlert>
        <span className="agent-node-inline">
          <span>{down ? t("agents.node.disconnected") : mcpRequestErrorText(failure.cause, t)}</span>
          <Button type="button" size="sm" variant="outline" onClick={(event) => { focusNodeRow(event.currentTarget); setAttempt((value) => value + 1); }}>{t("mcp.retry")}</Button>
        </span>
      </SettingsAlert>
    );
  }
  const current = preview?.[variant];
  if (!preview || !current) return <FrameLoading inline label={t("mcp.loadingPreview")} />;
  const upToDate = preview.applied_mode === "central" && preview.applied_revision === preview.current_revision;
  const panelId = `agent-mcp-preview-${nodeId}`;
  return (
    <>
      {preview.isolation_enabled ? (
        <DetailTabs<Variant> id={`agent-mcp-variant-${nodeId}`} label={t("mcp.sessionType")} panelId={panelId}
          tabs={[["normal", t("agents.mcpTab.normal")], ["restricted", t("agents.mcpTab.restricted")]] as const} value={variant} onChange={setVariant} />
      ) : null}
      <div className="agent-node-inline agent-node-meta">
        <span data-v3-selectable-content="true">{preview.default_preset ? t("mcp.defaultPreset", { preset: preview.default_preset }) : t("mcp.noDefaultPreset")}{" · "}{t("mcp.backend", { backend: preview.effective_backend })}</span>
        <Badge variant={upToDate ? "success" : "warning"} size="sm">
          {preview.applied_mode !== "central" ? t("mcp.localSettings")
            : upToDate ? t("mcp.centralRevision", { revision: preview.applied_revision })
              : t("mcp.olderRevision", { applied: preview.applied_revision, current: preview.current_revision })}
        </Badge>
      </div>
      <div id={panelId} role="tabpanel" aria-label={t("mcp.preview")}>
        {!current.runnable ? <SettingsAlert>{current.blocked_reason ?? t("mcp.cannotRun")}</SettingsAlert> : (
          <ul className="agent-mcp-servers">
            {current.servers.map((row) => (
              <li key={row.server_id} className="agent-mcp-server">
                <McpIconTile id={row.server_id} icon={row.icon ?? null} small />
                <span className="agent-mcp-server-name" data-v3-selectable-content="true"><strong>{row.name}</strong> <span>{row.type}</span></span>
                <span className="agent-node-inline">
                  {row.node_override ? <Badge variant="info" size="sm">{t("mcp.nodeOverrideApplied")}</Badge> : null}
                  {variant === "restricted" && row.server_id === "soulstream" ? <Badge variant="info" size="sm">{t("mcp.requiredForIsolation")}</Badge> : null}
                  <Badge variant={row.included ? "success" : "warning"} size="sm">{row.included ? t("mcp.included") : t("mcp.excluded")}</Badge>
                  {!row.included && row.excluded_reason ? <span data-v3-selectable-content="true" className="agent-node-meta">{row.excluded_reason}</span> : null}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
