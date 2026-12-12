import { useEffect, useState } from "react";
import type { Update } from "@tauri-apps/plugin-updater";
import { getServerUrl, setServerUrl } from "./utils/config";
import { checkReachability, describeError } from "./utils/url";
import { decideStartup } from "./utils/launch";
import { registerDashboardOrigin } from "./utils/origin";
import { checkForUpdate } from "./utils/updater";
import { useDesktopTranslation } from "./i18n";
import Setup from "./pages/Setup";
import Settings from "./pages/Settings";
import ErrorPage from "./pages/Error";
import UpdateBanner from "./components/UpdateBanner";

type AppState = "loading" | "setup" | "connecting" | "settings" | "error";

function App() {
  const { t } = useDesktopTranslation();
  const [state, setState] = useState<AppState>("loading");
  const [savedUrl, setSavedUrl] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState("");
  const [update, setUpdate] = useState<Update | null>(null);
  const [updateDismissed, setUpdateDismissed] = useState(false);

  useEffect(() => {
    const updateCheck = checkForUpdate();
    updateCheck.then(setUpdate);
    loadConfig(updateCheck);
  }, []);

  async function loadConfig(updateCheck: Promise<Update | null>) {
    try {
      const url = await getServerUrl();
      setSavedUrl(url);
      const search = window.location.search;
      const availableUpdate = url ? await updateCheck : null;
      const action = decideStartup({
        savedUrl: url,
        search,
        updateAvailable: availableUpdate !== null,
      });
      if (action === "setup") setState("setup");
      else if (action === "settings") setState("settings");
      else if (action === "navigate" && url) navigateToServer(url);
    } catch {
      setState("setup");
    }
  }

  async function navigateToServer(url: string) {
    setState("connecting");
    try {
      await checkReachability(url, 10000);
      // Tauri 측 외부 navigation 가드(`set_dashboard_origin` command)가 dashboard origin을
      // 알도록 등록한다. 등록 실패 시 catch로 떨어져 error 페이지로 전환 — 가드 미등록 상태로
      // dashboard에 진입하면 SPA 라우팅까지 외부로 분류되어 OS 브라우저로 빠져나간다
      // (design-principles §4 명시적 실패).
      await registerDashboardOrigin(url);
      // Navigate the entire WebView to the server URL. This unloads the React app;
      // the native "서버 주소 설정…" menu (src-tauri/src/settings_menu.rs) brings it back.
      window.location.href = url;
    } catch (e) {
      setErrorMessage(describeError(e));
      setState("error");
    }
  }

  async function handleConnect(url: string) {
    try {
      await setServerUrl(url);
    } catch {
      setErrorMessage(t("desktop.app.saveFailed"));
      setState("error");
      return;
    }
    setSavedUrl(url);
    navigateToServer(url);
  }

  function handleRetry() {
    if (savedUrl) {
      navigateToServer(savedUrl);
    }
  }

  function handleChangeUrl() {
    setState("setup");
  }

  function handleUpdateDismiss() {
    setUpdateDismissed(true);
    if (savedUrl && state === "loading") navigateToServer(savedUrl);
  }

  function handleOpenSettings() {
    setState("settings");
  }

  function handleBackFromSettings() {
    if (savedUrl) {
      navigateToServer(savedUrl);
    } else {
      setState("setup");
    }
  }

  const showBanner = update && !updateDismissed;

  return (
    <>
      {showBanner && (
        <UpdateBanner
          update={update}
          onDismiss={handleUpdateDismiss}
        />
      )}

      <div className={showBanner ? "pt-12" : ""}>
        {(state === "loading" || state === "connecting") && (
          <div className="flex items-center justify-center min-h-screen">
            <div className="text-center">
              <div className="w-8 h-8 border-2 border-[var(--color-primary)] border-t-transparent rounded-full animate-spin mx-auto mb-4" />
              <p className="text-[var(--color-text-muted)]">
                {state === "loading"
                  ? t("settings.loading")
                  : t("desktop.app.connecting")}
              </p>
            </div>
          </div>
        )}

        {state === "error" && (
          <ErrorPage
            message={errorMessage}
            onRetry={handleRetry}
            onChangeUrl={handleChangeUrl}
          />
        )}

        {state === "settings" && (
          <Settings
            currentUrl={savedUrl ?? ""}
            onSave={handleConnect}
            onBack={handleBackFromSettings}
          />
        )}

        {state === "setup" && (
          <Setup
            onConnect={handleConnect}
            onSettings={savedUrl ? handleOpenSettings : undefined}
          />
        )}
      </div>
    </>
  );
}

export default App;
