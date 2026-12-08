import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Dialog, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "@seosoyoung/soul-ui";

import { SettingsAlert } from "../config/SettingsListDetail";
import { VersionConflictError } from "./agent-profile-api";

export function DeleteAgentDialog({ open, name, isNew, onClose, onConfirm, onReload }: {
  open: boolean;
  name: string;
  isNew: boolean;
  onClose(): void;
  onConfirm(): Promise<void>;
  onReload(): void;
}) {
  const { t } = useTranslation();
  const cancel = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const close = () => {
    if (busy) return;
    setError(null);
    onClose();
  };
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught : new Error(t("agents.editor.deleteError")));
    } finally {
      setBusy(false);
    }
  };
  const conflict = error instanceof VersionConflictError;
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) close(); }}>
      <DialogPopup className="approved-dialog v3-surface max-w-md" data-testid="agent-delete-dialog" initialFocus={cancel}>
        <DialogHeader>
          <DialogTitle>{t("agents.editor.deleteTitle", { name })}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <p className="agent-dialog-text">{t(isNew ? "agents.editor.deleteDraftDetail" : "agents.editor.deleteDetail")}</p>
          {error && <SettingsAlert>{conflict ? t("agents.profile.conflict") : error.message}</SettingsAlert>}
        </DialogPanel>
        <DialogFooter>
          <Button ref={cancel} type="button" variant="outline" disabled={busy} onClick={close}>{t("settings.cancel")}</Button>
          {conflict
            ? <Button type="button" onClick={() => { close(); onReload(); }}>{t("agents.reloadLatest")}</Button>
            : <Button type="button" variant="destructive" disabled={busy} onClick={() => void confirm()}>{t("agents.editor.deleteConfirm")}</Button>}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
