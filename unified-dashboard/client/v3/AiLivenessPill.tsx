import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, DashboardIconCap, Popover, PopoverPopup, PopoverTrigger } from "@seosoyoung/soul-ui";
import { RotateCcw } from "lucide-react";
import { refreshUsageSummary } from "../lib/usage-summary";
import { isCriticalAiState, type AiLiveness } from "./useAiLiveness";

import { aiProviderLabels } from "./AiCriticalDot";

export function AiLivenessPill({ status, canManage, onOpenSettings }: {
  status: AiLiveness;
  canManage: boolean;
  onOpenSettings: (tab: "coding_agents" | "nodes") => void;
}) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const nodeGroups = new Map<string, AiLiveness["providers"]>();
  for (const row of status.providers) {
    const rows = nodeGroups.get(row.nodeId) ?? [];
    rows.push(row);
    nodeGroups.set(row.nodeId, rows);
  }
  const label = t(`cards.aiLiveness.state.${status.state}`);
  const pillLabel = status.state === "authenticated" ? t("cards.aiLiveness.live") : `AI · ${label}`;
  const queuedLabel = status.queuedCount > 0 ? t("cards.aiLiveness.queued", { count: status.queuedCount }) : null;
  const refresh = async () => {
    setRefreshing(true);
    setRefreshFailed(false);
    try {
      await refreshUsageSummary();
    } catch {
      setRefreshFailed(true);
    } finally {
      setRefreshing(false);
    }
  };

  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger render={<button type="button" className="v3-cockpit-ai-pill" data-ai-state={status.state}
      aria-label={queuedLabel ? `${pillLabel} · ${queuedLabel}` : undefined}
      title={queuedLabel ?? undefined} />}>
      <span className="v3-cockpit-ai-dot" aria-hidden="true" />
      {pillLabel}
      {status.queuedCount > 0 && <span> · {status.queuedCount}</span>}
    </PopoverTrigger>
    <PopoverPopup align="start" className="v3-popup-chrome">
      <div className="v3-surface v3-cockpit-ai-popup">
        <div className="v3-cockpit-ai-heading">
          <strong>{t("cards.aiLiveness.title")}</strong>
          <DashboardIconCap size="small" label={t("cards.aiLiveness.refresh")} disabled={refreshing} onClick={() => void refresh()}>
            <RotateCcw className="size-4" aria-hidden="true" />
          </DashboardIconCap>
        </div>
        {status.providers.length === 0 && <p>{label}</p>}
        {Array.from(nodeGroups, ([nodeId, rows]) => <section key={nodeId}>
          {nodeGroups.size > 1 && <strong>{nodeId}</strong>}
          {rows.map(row => <div key={row.backend} data-ai-state={row.state}>
          <div><span className="v3-cockpit-ai-dot" aria-hidden="true" /> {aiProviderLabels[row.backend]} · {t(`cards.aiLiveness.state.${row.state}`)}</div>
          {row.limitRejectedUntil && <div>{t("cards.aiLiveness.resets", { time: new Intl.DateTimeFormat(i18n.language, { hour: "numeric", minute: "2-digit" }).format(new Date(row.limitRejectedUntil)) })}</div>}
          {row.accounts && <div>{t("cards.aiLiveness.accounts", { live: row.accounts.live, total: row.accounts.total })}</div>}
          {row.queuedCount > 0 && <div>{t("cards.aiLiveness.queued", { count: row.queuedCount })}</div>}
          </div>)}
        </section>)}
        {refreshFailed && <p role="status">{t("cards.aiLiveness.refreshFailed")}</p>}
        {!canManage && isCriticalAiState(status.state) && <p>{t("cards.aiLiveness.askAdmin")}</p>}
        <Button variant="outline" onClick={() => { setOpen(false); onOpenSettings(canManage ? "coding_agents" : "nodes"); }}>
          {t(canManage ? "cards.aiLiveness.fix" : "cards.aiLiveness.viewNodes")}
        </Button>
      </div>
    </PopoverPopup>
  </Popover>;
}
