import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Badge, Button } from "@seosoyoung/soul-ui";

import type { SettingsDraftNotice } from "../config/settings-draft";
import "./agent-settings.css";

export function SettingsSaveBar({ summary, busy, notice, onDiscard, onSave }: {
  summary: string;
  busy: boolean;
  notice: SettingsDraftNotice | null;
  onDiscard(): void;
  onSave(): void;
}) {
  const { t } = useTranslation();
  return (
    <div className="agent-save-bar">
      {notice ? <SettingsDraftMessage notice={notice} /> : null}
      <p className="agent-save-summary">
        <span>{summary}</span>
        <Badge variant="info" size="sm">{t("agents.editor.changed")}</Badge>
      </p>
      <div className="agent-save-actions">
        <Button type="button" variant="outline" disabled={busy} onClick={onDiscard}>{t("agents.editor.discard")}</Button>
        <Button type="button" data-testid="agent-save-button" data-footer-focus="" disabled={busy} onClick={onSave}>
          {busy ? t("settings.saving") : t("agents.editor.save")}
        </Button>
      </div>
    </div>
  );
}

export function SettingsLeaveConfirm({ count, destination, busy, onStay, onDiscard, onSave }: {
  count: number;
  destination: string;
  busy: boolean;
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
        <Button type="button" disabled={busy} onClick={onSave}>{busy ? t("settings.saving") : t("agents.editor.saveAndMove")}</Button>
      </div>
    </div>
  );
}

function runKeepingFocus(button: HTMLElement, run: () => void) {
  button.closest('[data-slot="dialog-footer"]')?.querySelector<HTMLElement>("[data-footer-focus]")?.focus();
  run();
}

export function SettingsDraftMessage({ notice }: { notice: SettingsDraftNotice }) {
  return (
    <div className="agent-save-message" data-tone={notice.tone}>
      <p role={notice.tone === "error" ? "alert" : "status"} data-v3-selectable-content="true">{notice.text}</p>
      {notice.action ? <Button type="button" size="sm" variant="outline" onClick={(event) => runKeepingFocus(event.currentTarget, notice.action!.run)}>{notice.action.label}</Button> : null}
    </div>
  );
}
