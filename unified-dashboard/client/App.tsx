/**
 * Unified Dashboard — Root App Component
 *
 * Orchestrator dashboard entry point.
 */

import { BackendSetupGate } from "./v3/BackendSetupScreen";
import { lazy, Suspense, useEffect, useState } from "react";
import { redirectRetiredDashboardPathname } from "./dashboard-routes";
import { usePersistentSessionStartup } from './v3/use-persistent-session-startup';
import { V3Toast } from './v3/V3Toast';
import { DashboardInternalLinks } from './v3/DashboardInternalLinks';
import { useTranslation } from "react-i18next";

const V3DashboardLayout = lazy(() =>
  import("./v3/V3DashboardLayout").then((mod) => ({
    default: mod.V3DashboardLayout,
  })),
);
const ComponentsReviewLayout = lazy(() =>
  import("./v3/ComponentsReviewLayout").then((mod) => ({
    default: mod.ComponentsReviewLayout,
  })),
);
const IosComponentsReviewPage = lazy(() =>
  import("./v3/IosComponentsReviewPage").then((mod) => ({
    default: mod.IosComponentsReviewPage,
  })),
);

const DialoguesReviewPage = lazy(() => import("./v3/DialoguesReviewPage").then(mod => ({default:mod.DialoguesReviewPage})));
const ConstellationReviewPage = lazy(() => import("./constellation/review/ConstellationReviewPage").then(mod => ({default:mod.ConstellationReviewPage})));
const ConstellationIndexPage = lazy(() => import("./constellation/index/ConstellationIndexPage").then(mod => ({ default: mod.ConstellationIndexPage })));
const ProcessControlView = lazy(() => import("./v3/ProcessControlView").then(mod => ({ default: mod.ProcessControlView })));
const PersistentSessionScreen = lazy(() => import('./v3/PersistentSessionScreen').then(mod => ({ default: mod.PersistentSessionScreen })));
const OAuthConsentPage = lazy(() => import('./v3/OAuthConsentPage').then(mod => ({ default: mod.OAuthConsentPage })));

export function App() {
  const { t } = useTranslation();
  const [pathname, setPathname] = useState(() => window.location.pathname);
  const [linkResult, setLinkResult] = useState(() => new URLSearchParams(window.location.search).get("account_link"));
  const startup = usePersistentSessionStartup(pathname);

  useEffect(() => {
    const handlePopState = () => setPathname(window.location.pathname);
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  useEffect(() => {
    redirectRetiredDashboardPathname(
      pathname,
      window.history,
      setPathname,
      window.location.href,
    );
  }, [pathname]);

  useEffect(() => {
    document.title = "Soulstream Dashboard";
  }, []);

  useEffect(() => {
    if (!linkResult) return;
    const url = new URL(window.location.href);
    url.searchParams.delete("account_link");
    window.history.replaceState(window.history.state, "", url);
    const timer = window.setTimeout(() => setLinkResult(null), 8000);
    return () => window.clearTimeout(timer);
  }, [linkResult]);

  // All three startup surfaces can create the first session from an empty dock.
  const constellation = pathname === "/constellation" || pathname === "/constellation/";
  const process = pathname === "/process" || pathname === "/process/";
  const persistent = /^\/persistent(?:\/[^/]+)?\/?$/.test(pathname);
  const checkSetup = (constellation || pathname === "/" || persistent) && startup?.checkSetup === true;
  const screen = (
    persistent
      ? <PersistentSessionScreen sessionId={pathname.split('/')[2] ? decodeURIComponent(pathname.split('/')[2]!) : undefined}/>
      : pathname === "/oauth/consent" ? <OAuthConsentPage />
      : pathname === "/dialogues/ios" || pathname === "/dialogues/ios/"
      ? <IosComponentsReviewPage section="dialogues" />
      : pathname === "/components/ios" || pathname === "/components/ios/"
      ? <IosComponentsReviewPage />
      : constellation
      ? <ConstellationIndexPage />
      : process
      ? <ProcessControlView />
      : pathname === "/components/constellation" || pathname === "/components/constellation/"
      ? <ConstellationReviewPage />
      : pathname === "/dialogues" || pathname === "/dialogues/" ? <DialoguesReviewPage />
      : pathname === "/components" ? <ComponentsReviewLayout /> : <V3DashboardLayout />
  );
  const message = linkResult
    ? t(linkResult === "success" ? "auth.account.linked" : linkResult === "in_use" ? "auth.account.identityInUse" : "auth.account.linkFailed")
    : startup?.toast ?? null;
  return (
    <DashboardInternalLinks>
      <V3Toast message={message} />
      <Suspense fallback={null}>
        {/* The signed-in person owns the dashboard state, even when permissions change. */}
        <BackendSetupGate key={startup?.email} enabled={checkSetup} isAdmin={startup?.isAdmin}
          refreshAuthStatus={startup?.refreshSetup} revoked={!startup?.eligible}
          pendingDashboard={constellation ? screen : <V3DashboardLayout />}>
          {screen}
        </BackendSetupGate>
      </Suspense>
    </DashboardInternalLinks>
  );
}
