import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Switch } from "@seosoyoung/soul-ui";
import type { KillSwitchView } from "../../lib/automation-api";
import { formatDateTime } from "./automation-controls";
import type { AutomationMode } from "./useAutomationSettings";

export function AutomationKillSwitchBar({
  mode,
  folderId,
  killSwitch,
  pending,
  onToggle,
}: {
  mode: AutomationMode;
  folderId?: string;
  killSwitch: KillSwitchView;
  pending: boolean;
  onToggle(stopped: boolean, reason?: string): void;
}) {
  const { t, i18n } = useTranslation();
  const [dialog, setDialog] = useState<{ next: boolean } | null>(null);
  const [reason, setReason] = useState("");
  const reasonRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (dialog) reasonRef.current?.focus();
  }, [dialog]);

  const folderMode = mode === "folder";
  const entry = folderMode ? killSwitch.folderEntry ?? killSwitch.folderEntries[folderId ?? ""] ?? null : null;
  const globalStopped = killSwitch.global;
  const checked = folderMode
    ? killSwitch.stopped ?? (globalStopped || killSwitch.folders.includes(folderId ?? "") || entry?.stopped === true)
    : globalStopped;
  const disabled = pending || (folderMode && globalStopped);
  const label = folderMode ? t("automation.killSwitch.labelFolder") : t("automation.killSwitch.labelGlobal");
  const description = folderMode ? t("automation.killSwitch.folderDescription") : t("automation.killSwitch.globalDescription");

  const openDialog = (next: boolean) => {
    setReason("");
    setDialog({ next });
  };
  const confirm = () => {
    if (!dialog) return;
    const next = dialog.next;
    const trimmed = reason.trim();
    setDialog(null);
    onToggle(next, trimmed || undefined);
  };

  return (
    <section className="automation-kill-switch" data-testid="automation-kill-switch" data-stopped={checked ? "true" : "false"}>
      <div className="automation-kill-switch-main">
        <div className="automation-kill-switch-copy">
          <h3>{t("automation.killSwitch.title")}</h3>
          <p>{description}</p>
          {folderMode && globalStopped ? <p className="automation-kill-hint">{t("automation.killSwitch.globalStoppedHint")}</p> : null}
        </div>
        <div className="automation-kill-switch-control">
          <span className="automation-kill-switch-label">{label}</span>
          <Switch aria-label={label} checked={checked} disabled={disabled} onCheckedChange={openDialog} />
        </div>
      </div>
      {checked ? <div className="automation-kill-banner" role="status">{t("automation.killSwitch.stoppedBanner")}</div> : null}
      {folderMode && entry && (entry.updatedBy || entry.updatedAt || entry.reason) ? (
        <div className="automation-kill-meta" data-testid="automation-kill-meta" data-v3-selectable-content="true">
          {entry.updatedBy ? <span>{t("automation.killSwitch.metaUpdatedBy", { email: entry.updatedBy })}</span> : null}
          {entry.updatedAt ? <span>{t("automation.killSwitch.metaUpdatedAt", { date: formatDateTime(entry.updatedAt, i18n.language) })}</span> : null}
          {entry.reason ? <span>{t("automation.killSwitch.metaReason", { reason: entry.reason })}</span> : null}
        </div>
      ) : null}
      {dialog ? (
        <div className="automation-confirm" data-testid="automation-kill-confirm" role="group"
          aria-label={dialog.next ? t("automation.killSwitch.stopTitle") : t("automation.killSwitch.resumeTitle")}>
          <p className="automation-confirm-title">
            {dialog.next ? t("automation.killSwitch.stopTitle") : t("automation.killSwitch.resumeTitle")}
          </p>
          <p className="automation-confirm-desc">{description}</p>
          <div className="automation-dialog-body">
            <label className="automation-label" htmlFor="automation-kill-reason">{t("automation.killSwitch.reasonLabel")}</label>
            <textarea ref={reasonRef} id="automation-kill-reason" className="automation-textarea" rows={3} maxLength={500}
              aria-label={t("automation.killSwitch.reasonLabel")} placeholder={t("automation.killSwitch.reasonPlaceholder")}
              value={reason} onChange={event => setReason(event.target.value)} />
          </div>
          <div className="automation-confirm-actions">
            <Button type="button" variant="ghost" disabled={pending} onClick={() => setDialog(null)}>
              {t("automation.common.cancel")}
            </Button>
            <Button type="button" variant={dialog.next ? "destructive-outline" : "default"} disabled={pending} onClick={confirm}>
              {pending ? t("automation.killSwitch.pending") : dialog.next ? t("automation.killSwitch.confirmStop") : t("automation.killSwitch.confirmResume")}
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
