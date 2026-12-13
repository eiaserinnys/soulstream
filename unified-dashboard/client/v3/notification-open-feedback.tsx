import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, FrameLoading, FrameNotice } from "@seosoyoung/soul-ui";

export function useNoticeFeedback() {
  const { t } = useTranslation();
  const [status, setStatus] = useState<"loading" | "error" | null>(null);
  useEffect(() => {
    if (status !== "error") return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setStatus(null);
    };
    window.addEventListener("keydown", dismiss, true);
    return () => window.removeEventListener("keydown", dismiss, true);
  }, [status]);
  const feedback = status && <div className="v3-workspace-scrim" data-notice-status={status}>
    <div className="v3-workspace glass-strong glass-chrome rounded-root">
      {status === "loading" ? <FrameLoading label={t("sessions.loading")} /> :
        <FrameNotice><div className="flex flex-col items-center gap-3"><div role="alert">{t("sessions.lookupFailed")}</div>
          <Button variant="outline" autoFocus onClick={() => setStatus(null)}>{t("ui.common.close")}</Button></div>
        </FrameNotice>}
    </div>
  </div>;
  return { feedback, setStatus };
}
