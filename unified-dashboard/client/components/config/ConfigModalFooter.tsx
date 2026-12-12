import { useEffect, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button, DialogFooter } from "@seosoyoung/soul-ui";

import { SettingsDraftMessage, SettingsLeaveConfirm, SettingsSaveBar } from "../agent-settings/SettingsSaveBar";
import type { useSettingsDraftHost } from "./settings-draft";

export function ConfigModalFooter({ host, discardPrompt, onKeepEditing, onDiscardAll, hasChanges, saving, status, showSave, onClose, onSave, result }: {
  host: ReturnType<typeof useSettingsDraftHost>;
  discardPrompt: boolean;
  onKeepEditing(): void;
  onDiscardAll(): void;
  hasChanges: boolean;
  saving: boolean;
  status: ReactNode;
  showSave: boolean;
  onClose(): void;
  onSave(): void;
  result: ReactNode;
}) {
  const { t } = useTranslation();
  const { draft, pending } = host;
  const changeCount = draft?.changeCount ?? 0;
  const mode = discardPrompt ? "discard" : pending ? "leave" : changeCount ? "draft" : "default";
  const busy = Boolean(draft?.busy);
  const footer = useRef<HTMLDivElement>(null);
  const engaged = useRef(false);

  useEffect(() => {
    const active = document.activeElement;
    const lost = !active || active === document.body || active.getAttribute("role") === "dialog";
    if (engaged.current && lost && !busy) footer.current?.querySelector<HTMLElement>("[data-footer-focus]")?.focus();
    engaged.current = mode === "draft" || mode === "leave" || busy;
  }, [mode, busy]);

  return (
    <DialogFooter ref={footer} className="config-footer">
      {result}
      {mode === "discard" ? (
        <div className="config-discard" role="alert">
          <div><strong>{t("settings.unsavedTitle")}</strong><p>{!hasChanges && changeCount ? t("agents.editor.closeDetail", { count: changeCount }) : t("settings.unsavedDetail")}</p></div>
          <Button variant="outline" onClick={onKeepEditing}>{t("settings.continueEditing")}</Button>
          <Button variant="destructive" onClick={onDiscardAll}>{t("settings.discard")}</Button>
        </div>
      ) : mode === "leave" ? (
        <SettingsLeaveConfirm count={changeCount} destination={pending!.destination} busy={busy} saveBlocked={draft!.saveBlocked}
          onStay={host.stay} onDiscard={host.discardAndLeave} onSave={() => void host.saveAndLeave()} />
      ) : mode === "draft" ? (
        <SettingsSaveBar summary={draft!.summary} busy={busy} saveBlocked={draft!.saveBlocked} notice={draft!.notice}
          onDiscard={draft!.discard} onSave={() => void draft!.save()} />
      ) : (
        <div className="config-footer-row">
          <div className="config-save-state">{draft?.notice ? <SettingsDraftMessage notice={draft.notice} /> : draft && !hasChanges ? null : status}</div>
          <Button variant="outline" data-footer-focus="" disabled={saving} onClick={onClose}>{hasChanges && showSave ? t("settings.cancel") : t("settings.done")}</Button>
          {showSave ? <Button data-testid="config-save-button" disabled={!hasChanges || saving} onClick={onSave}>
            {saving ? t("settings.saving") : t("settings.save")}
          </Button> : null}
        </div>
      )}
    </DialogFooter>
  );
}
