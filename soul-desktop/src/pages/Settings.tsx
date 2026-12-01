import { useState, useEffect } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { normalizeUrl } from "../utils/url";
import { useDesktopTranslation } from "../i18n";

interface SettingsProps {
  currentUrl: string;
  onSave: (url: string) => void;
  onBack: () => void;
}

export default function Settings({ currentUrl, onSave, onBack }: SettingsProps) {
  const { t } = useDesktopTranslation();
  const [urlInput, setUrlInput] = useState(currentUrl);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  const [version, setVersion] = useState("");

  useEffect(() => {
    getVersion().then(setVersion).catch(() => setVersion("unknown"));
  }, []);

  function handleSave() {
    setError("");
    try {
      const fullUrl = normalizeUrl(urlInput);
      onSave(fullUrl);
    } catch {
      setError(t("desktop.invalidUrl"));
    }
  }

  return (
    <div className="flex items-center justify-center min-h-screen p-8">
      <div className="w-full max-w-md">
        <div className="flex items-center mb-8">
          <button
            onClick={onBack}
            className="mr-3 p-1.5 rounded-full hover:bg-[var(--color-surface)] transition-colors"
            title={t("desktop.settings.back")}
          >
            <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
              <path d="M12.5 15L7.5 10L12.5 5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
          </button>
          <h1 className="text-2xl font-bold">{t("settings.title")}</h1>
        </div>

        <div className="space-y-6">
          <section className="rounded-root border border-[var(--color-border)] bg-[var(--color-surface)] p-4">
            <h2 className="text-sm font-medium text-[var(--color-text-muted)] mb-3">
              {t("desktop.settings.connection")}
            </h2>

            {editing ? (
              <div className="space-y-3">
                <input
                  type="text"
                  value={urlInput}
                  onChange={(e) => {
                    setUrlInput(e.target.value);
                    setError("");
                  }}
                  className="w-full px-3 py-2 rounded-floor border border-[var(--color-border)] bg-[var(--color-bg)] text-[var(--color-text)] focus:outline-none focus:border-[var(--color-primary)] transition-colors"
                  autoFocus
                />
                {error && (
                  <p className="text-sm text-[var(--color-error)]">{error}</p>
                )}
                <div className="flex gap-2">
                  <button
                    onClick={handleSave}
                    disabled={!urlInput.trim()}
                    className="flex-1 py-2 px-3 rounded-full bg-[var(--color-primary)] hover:bg-[var(--color-primary-hover)] text-white text-sm font-medium transition-colors disabled:opacity-50"
                  >
                    {t("desktop.settings.saveAndConnect")}
                  </button>
                  <button
                    onClick={() => {
                      setUrlInput(currentUrl);
                      setEditing(false);
                      setError("");
                    }}
                    className="py-2 px-3 rounded-full border border-[var(--color-border)] text-sm hover:bg-[var(--color-bg)] transition-colors"
                  >
                    {t("ui.common.cancel")}
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-between">
                <span className="text-sm truncate mr-3">{currentUrl}</span>
                <button
                  onClick={() => setEditing(true)}
                  className="shrink-0 text-sm text-[var(--color-primary)] hover:text-[var(--color-primary-hover)] transition-colors"
                >
                  {t("jobs.common.edit")}
                </button>
              </div>
            )}
          </section>

          <section className="rounded-root border border-[var(--color-border)] bg-[var(--color-surface)] p-4">
            <h2 className="text-sm font-medium text-[var(--color-text-muted)] mb-3">
              {t("folders.sections.information")}
            </h2>
            <div className="flex items-center justify-between">
              <span className="text-sm">{t("desktop.settings.version")}</span>
              <span className="text-sm text-[var(--color-text-muted)]">
                {version || "..."}
              </span>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
