import { busyButtonClassName } from "../config/busy-button";
import { useEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { Badge, Button } from "@seosoyoung/soul-ui";

import type { SettingsDraftNotice } from "../config/settings-draft";
import "./agent-settings.css";

export function SettingsSaveBar({ summary, busy, saveBlocked, notice, onDiscard, onSave }: {
  summary: string;
  busy: boolean;
  saveBlocked?: boolean;
  notice: SettingsDraftNotice | null;
  onDiscard(): void;
  onSave(): void;
}) {
  const { t } = useTranslation();
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (saveBlocked && !busy) root.current?.querySelector<HTMLElement>(".agent-save-message button")?.focus();
  }, [saveBlocked, busy]);
  return (
    <div ref={root} className="agent-save-bar">
      {notice ? <SettingsDraftMessage notice={notice} /> : null}
      <p className="agent-save-summary">
        <span>{summary}</span>
        <Badge variant="info" size="sm">{t("agents.editor.changed")}</Badge>
      </p>
      <div className="agent-save-actions">
        <Button type="button" variant="outline" disabled={busy} onClick={onDiscard}>{t("agents.editor.discard")}</Button>
        <Button type="button" data-testid="agent-save-button" data-footer-focus=""
          className={busyButtonClassName} aria-disabled={busy || undefined} disabled={!busy && saveBlocked}
          onClick={() => { if (!busy) onSave(); }}>
          {busy ? t("settings.saving") : t("agents.editor.save")}
        </Button>
      </div>
    </div>
  );
}

export function SettingsLeaveConfirm({ count, destination, busy, saveBlocked, onStay, onDiscard, onSave }: {
  count: number;
  destination: string;
  busy: boolean;
  saveBlocked?: boolean;
  onStay(): void;
  onDiscard(): void;
  onSave(): void;
}) {
  const { t } = useTranslation();
  const stay = useRef<HTMLButtonElement>(null);
  useEffect(() => stay.current?.focus(), []);
  return (
    <div className="agent-save-bar" role="alert">
      <p className="agent-save-summary">
        <strong>{t("agents.editor.leaveTitle", { count })}</strong>
        <span>{t("agents.editor.leaveDetail", { destination })}</span>
      </p>
      <div className="agent-save-actions">
        <Button ref={stay} type="button" variant="outline" disabled={busy} onClick={onStay}>{t("settings.continueEditing")}</Button>
        <Button type="button" variant="destructive" disabled={busy} onClick={onDiscard}>{t("agents.editor.discardAndMove")}</Button>
        <Button type="button"
          className={busyButtonClassName} aria-disabled={busy || undefined} disabled={!busy && saveBlocked}
          onClick={() => { if (!busy) onSave(); }}>{busy ? t("settings.saving") : t("agents.editor.saveAndMove")}</Button>
      </div>
    </div>
  );
}

function runKeepingFocus(button: HTMLElement, run: () => void) {
  const footer = button.closest('[data-slot="dialog-footer"]');
  flushSync(run);
  footer?.querySelector<HTMLElement>("[data-footer-focus]")?.focus();
}

export function SettingsDraftMessage({ notice }: { notice: SettingsDraftNotice }) {
  return (
    <div className="agent-save-message" data-tone={notice.tone}>
      <p role={notice.tone === "error" ? "alert" : "status"} data-v3-selectable-content="true">{notice.text}</p>
      {notice.action ? <Button type="button" size="sm" variant="outline" onClick={(event) => runKeepingFocus(event.currentTarget, notice.action!.run)}>{notice.action.label}</Button> : null}
    </div>
  );
}
