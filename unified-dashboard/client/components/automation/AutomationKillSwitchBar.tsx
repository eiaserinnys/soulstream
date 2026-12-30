import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Switch } from "@seosoyoung/soul-ui";
import type { KillSwitchFolderEntry, KillSwitchView } from "../../lib/automation-api";
import { SettingsMultilineField } from "../config/SettingsListDetail";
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
  const controlRef = useRef<HTMLDivElement>(null);
  const wasDialogOpenRef = useRef(false);

  const focusSwitch = () => {
    controlRef.current?.querySelector<HTMLElement>('[role="switch"]')?.focus();
  };
  useEffect(() => {
    if (dialog) {
      wasDialogOpenRef.current = true;
      reasonRef.current?.focus();
      return;
    }
    if (!wasDialogOpenRef.current || pending) return;
    wasDialogOpenRef.current = false;
    focusSwitch();
  }, [dialog, pending]);

  const folderMode = mode === "folder";
  const entry = folderMode ? killSwitch.folderEntry ?? killSwitch.folderEntries[folderId ?? ""] ?? null : null;
  const globalEntry: KillSwitchFolderEntry | null = folderMode
    ? null
    : killSwitch.globalEntry ?? (
      killSwitch.updatedBy || killSwitch.updatedAt || killSwitch.reason
        ? { stopped: killSwitch.global, updatedBy: killSwitch.updatedBy, updatedAt: killSwitch.updatedAt, reason: killSwitch.reason }
        : null
    );
  const meta = entry ?? globalEntry;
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
  const cancel = () => {
    focusSwitch();
    setDialog(null);
  };
  const confirm = () => {
    if (!dialog) return;
    const next = dialog.next;
    const trimmed = reason.trim();
    focusSwitch();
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
        <div ref={controlRef} className="automation-kill-switch-control">
          <span className="automation-kill-switch-label">{label}</span>
          <Switch aria-label={label} checked={checked} disabled={disabled} onCheckedChange={openDialog} />
        </div>
      </div>
      {meta && (meta.updatedBy || meta.updatedAt || meta.reason) ? (
        <div className="automation-kill-meta" data-testid="automation-kill-meta" data-v3-selectable-content="true">
          {meta.updatedBy ? <span>{t("automation.killSwitch.metaUpdatedBy", { email: meta.updatedBy })}</span> : null}
          {meta.updatedAt ? <span>{t("automation.killSwitch.metaUpdatedAt", { date: formatDateTime(meta.updatedAt, i18n.language) })}</span> : null}
          {meta.reason ? <span>{t("automation.killSwitch.metaReason", { reason: meta.reason })}</span> : null}
        </div>
      ) : null}
      {dialog ? (
        <div className="automation-confirm" data-testid="automation-kill-confirm" role="group"
          aria-label={dialog.next ? t("automation.killSwitch.stopTitle") : t("automation.killSwitch.resumeTitle")}>
          <p className="automation-confirm-title">
            {dialog.next ? t("automation.killSwitch.stopTitle") : t("automation.killSwitch.resumeTitle")}
          </p>
          <div className="automation-dialog-body">
            <SettingsMultilineField label={t("automation.killSwitch.reasonLabel")} labelHidden value={reason} rows={3}
              maxLength={500} textareaRef={reasonRef} placeholder={t("automation.killSwitch.reasonPlaceholder")}
              onChange={setReason} />
          </div>
          <div className="automation-confirm-actions">
            <Button type="button" variant="ghost" disabled={pending} onClick={cancel}>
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
