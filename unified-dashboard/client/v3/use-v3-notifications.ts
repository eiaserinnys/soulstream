import { useTranslation } from "react-i18next";
import { useCallback, useEffect, useRef, useState } from "react";

import type { FolderTranslate } from "./folder-messages";
import { reportV3WriteFailure } from "./v3-dashboard-utils";

export function useV3Notifications(refreshAuthStatus: () => Promise<void>) {
  const { t } = useTranslation();
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const notify = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3200);
  }, []);
  const notifyWriteFailure = useCallback((action: string, error: unknown, formatDetail?: (t: FolderTranslate, error: unknown) => string) => {
    return reportV3WriteFailure({
      t,
      action,
      error,
      formatDetail,
      notify,
      refreshAuthStatus: () => {
        void refreshAuthStatus().catch((refreshError: unknown) => {
          console.error("[v3/auth] 인증 상태 갱신 실패", refreshError); // i18n-ignore: diagnostic log
        });
      },
    });
  }, [t, notify, refreshAuthStatus]);
  useEffect(() => () => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
  }, []);
  return { toast, notify, notifyWriteFailure };
}
