import { useState, useCallback } from "react";
import type { Update } from "@tauri-apps/plugin-updater";
import { startInstall, relaunchApp } from "../utils/updater";
import { Trans } from "react-i18next";
import { useDesktopTranslation } from "../i18n";

type BannerState = "available" | "downloading" | "ready" | "error";

interface UpdateBannerProps {
  update: Update;
  onDismiss: () => void;
}

export default function UpdateBanner({ update, onDismiss }: UpdateBannerProps) {
  const { t, i18n } = useDesktopTranslation();
  const [state, setState] = useState<BannerState>("available");
  const [progress, setProgress] = useState(0);
  const [errorMessage, setErrorMessage] = useState("");

  const handleInstall = useCallback(async () => {
    setState("downloading");
    setProgress(0);
    let downloaded = 0;

    try {
      await startInstall(update, (chunkLength, contentLength) => {
        downloaded += chunkLength;
        if (contentLength > 0) {
          setProgress(Math.min(100, Math.round((downloaded / contentLength) * 100)));
        }
      });
      setState("ready");
    } catch (e) {
      console.error("Update install failed:", e);
      setErrorMessage(
        e instanceof Error ? e.message : t("desktop.update.unknownError"),
      );
      setState("error");
    }
  }, [update, t]);

  const handleRelaunch = useCallback(async () => {
    try {
      await relaunchApp();
    } catch (e) {
      console.error("Relaunch failed:", e);
      setErrorMessage(t("desktop.update.relaunchFailed"));
      setState("error");
    }
  }, [t]);

  return (
    <div className="fixed top-0 left-0 right-0 z-50 px-4 py-3 bg-[var(--color-surface)] border-b border-[var(--color-border)]">
      <div className="max-w-2xl mx-auto flex items-center gap-3">
        {state === "available" && (
          <>
            <span className="text-sm flex-1">
              <Trans
                t={t}
                i18n={i18n}
                i18nKey="desktop.update.available"
                values={{ version: update.version }}
                components={{ version: <strong className="text-[var(--color-primary)]" /> }}
              />
            </span>
            <button
              onClick={handleInstall}
              className="px-3 py-1.5 rounded-full bg-[var(--color-primary)] hover:bg-[var(--color-primary-hover)] text-white text-sm font-medium transition-colors"
            >
              {t("desktop.update.installNow")}
            </button>
            <button
              onClick={onDismiss}
              className="px-3 py-1.5 rounded-full border border-[var(--color-border)] text-sm hover:bg-[var(--color-bg)] transition-colors"
            >
              {t("mcp.later")}
            </button>
          </>
        )}

        {state === "downloading" && (
          <>
            <span className="text-sm shrink-0">{t("desktop.update.downloading")}</span>
            <div className="flex-1 h-2 rounded-full bg-[var(--color-bg)] overflow-hidden">
              <div
                className="h-full rounded-full bg-[var(--color-primary)] transition-all duration-300"
                style={{ width: `${progress}%` }}
              />
            </div>
            <span className="text-sm text-[var(--color-text-muted)] shrink-0 w-10 text-right">
              {progress}%
            </span>
          </>
        )}

        {state === "ready" && (
          <>
            <span className="text-sm flex-1 text-[var(--color-success)]">
              {t("desktop.update.ready")}
            </span>
            <button
              onClick={handleRelaunch}
              className="px-3 py-1.5 rounded-full bg-[var(--color-success)] hover:brightness-110 text-white text-sm font-medium transition-all"
            >
              {t("desktop.update.restart")}
            </button>
          </>
        )}

        {state === "error" && (
          <>
            <span className="text-sm flex-1 text-[var(--color-error)]">
              {t("desktop.update.failed", { message: errorMessage || t("desktop.update.retryNextLaunch") })}
            </span>
            <button
              onClick={onDismiss}
              className="p-1 rounded-full hover:bg-[var(--color-bg)] transition-colors"
              title={t("ui.common.close")}
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                <path
                  d="M4 4L12 12M12 4L4 12"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          </>
        )}
      </div>
    </div>
  );
}
