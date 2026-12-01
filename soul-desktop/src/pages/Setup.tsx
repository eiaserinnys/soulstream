import { useState } from "react";
import { normalizeUrl, checkReachability, describeError } from "../utils/url";
import { useDesktopTranslation } from "../i18n";

interface SetupProps {
  onConnect: (url: string) => void;
  onSettings?: () => void;
}

export default function Setup({ onConnect, onSettings }: SetupProps) {
  const { t } = useDesktopTranslation();
  const [urlInput, setUrlInput] = useState("");
  const [error, setError] = useState("");
  const [connecting, setConnecting] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");

    let fullUrl: string;
    try {
      fullUrl = normalizeUrl(urlInput);
    } catch {
      setError(t("desktop.invalidUrl"));
      return;
    }

    setConnecting(true);
    try {
      await checkReachability(fullUrl, 5000);
      onConnect(fullUrl);
    } catch (e) {
      setError(describeError(e));
      setConnecting(false);
    }
  }

  return (
    <div className="flex items-center justify-center min-h-screen p-8">
      <div className="w-full max-w-md">
        <div className="text-center mb-8">
          <h1 className="text-3xl font-bold mb-2">Soulstream</h1>
          <p className="text-[var(--color-text-muted)]">
            {t("desktop.setup.prompt")}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label
              htmlFor="server-url"
              className="block text-sm font-medium mb-1.5"
            >
              {t("desktop.setup.serverUrl")}
            </label>
            <input
              id="server-url"
              type="text"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="https://soul.example.com"
              className="w-full px-3 py-2 rounded-floor border border-[var(--color-border)] bg-[var(--color-bg)] text-[var(--color-text)] placeholder:text-[var(--color-text-muted)] focus:outline-none focus:border-[var(--color-primary)] transition-colors"
              disabled={connecting}
              autoFocus
            />
            <p className="mt-1.5 text-sm text-[var(--color-text-muted)]">
              {t("desktop.setup.schemeHint")}
            </p>
          </div>

          {error && (
            <p className="text-sm text-[var(--color-error)]">{error}</p>
          )}

          <button
            type="submit"
            disabled={connecting || !urlInput.trim()}
            className="w-full py-2.5 px-4 rounded-full bg-[var(--color-primary)] hover:bg-[var(--color-primary-hover)] text-white font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {connecting ? t("desktop.setup.connecting") : t("accounts.common.connect")}
          </button>
        </form>

        {onSettings && (
          <div className="mt-6 text-center">
            <button
              onClick={onSettings}
              className="text-sm text-[var(--color-text-muted)] hover:text-[var(--color-text)] transition-colors"
            >
              {t("settings.title")}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
