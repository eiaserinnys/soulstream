import { BackendSetupPending } from "./PersistentSessionEmptyState";
import "./backend-setup.css";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Button, FrameLoading } from "@seosoyoung/soul-ui";
import type { ClaudeAuthLoginFlow } from "../../../packages/wire-schema/generated/typescript/index";
import { ClaudeAuthLoginSheet } from "../components/claude-accounts/ClaudeAuthLoginSheet";
import { AgentLoginSheet } from "../components/claude-accounts/AgentLoginSheet";
import { AntigravityConsentDialog } from "../components/AntigravityConsentDialog";
import { useAccountRoles, useSetupRequest, codexAccessNote, ClaudeAuthRequestError, claudeLoginsPath, nodeClaudeTarget, requestClaudeAuthData, requestErrorMessage } from "../lib/claude-auth-api";
import { formatAntigravitySaveError, getAntigravityBackend, putAntigravityBackend } from "../lib/antigravity-backend-api";
import "../components/claude-accounts/claude-account-pool.css";
import "../components/antigravity-backend-row.css";

const setupFetch: typeof fetch = (input, init) => fetch(input, init);
const labels = { claude: "Claude", codex: "Codex", antigravity: "Antigravity" };
type Backend = { id: keyof typeof labels; state: "connected" | "not_connected" | "terms_required" | "not_available" | "unsupported" | "unknown"; accounts: string[] };
export type SetupComputer = { name: string; system: string; sandbox: boolean; backends: Backend[] };
type Snapshot = { show: boolean; pending: boolean; usageError?: boolean; nodes: SetupComputer[] };

async function readSetup(): Promise<Snapshot> {
  const response = await fetch("/api/backend-setup");
  if (!response.ok) throw new Error(response.statusText);
  return response.json();
}

export function BackendSetupGate({ children, pendingDashboard, isAdmin, refreshAuthStatus, revoked, enabled = true }: { enabled?: boolean; revoked?: boolean; isAdmin?: boolean; refreshAuthStatus?: () => Promise<void>; children: ReactNode; pendingDashboard?: ReactNode }) {
  const [nodes, setNodes] = useState<SetupComputer[] | "pending" | null>();
  const [manual, setManual] = useState<SetupComputer[]>();
  const [error, setError] = useState(false);
  const setupRequest = useSetupRequest(setupFetch, refreshAuthStatus);
  const { t } = useTranslation();
  useEffect(() => {
    if (!enabled) {
      setNodes(undefined);
      setManual(undefined);
      setError(false);
      return;
    }
    let active = true;
    let consecutiveErrors = 0;
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const snapshot = await readSetup();
        if (!active) return;
        if (snapshot.pending) {
          setNodes("pending");
          // An unread worker still needs its first sample. An errored one may never recover.
          consecutiveErrors = snapshot.usageError ? consecutiveErrors + 1 : 0;
          if (consecutiveErrors >= 3) setManual(snapshot.nodes);
          else timer = setTimeout(check, 2000);
        } else setNodes(snapshot.show ? snapshot.nodes : null);
      } catch {
        if (active) setNodes(null);
      }
    }
    void Promise.resolve().then(() => { if (active) return check(); });
    return () => { active = false; clearTimeout(timer); };
  }, [enabled]);

  const refresh = useCallback(async () => {
    try {
      const response = await fetch("/api/usage/refresh", { method: "POST" });
      if (!response.ok) throw new Error(response.statusText);
      const snapshot = await readSetup();
      setNodes(current => current === null ? null : snapshot.nodes);
      setError(false);
    } catch { setError(true); }
  }, []);
  async function skip() {
    if (revoked) return setNodes(null);
    try {
      const response = await setupRequest("/api/backend-setup/skip", { method: "POST" });
      if (response.status === 403) return setNodes(null);
      if (!response.ok) throw new Error(response.statusText);
      setNodes(null);
    } catch { setError(true); }
  }
  // Preserve the mounted route while the initial read settles on existing installations.
  if (!enabled) return <BackendSetupPending.Provider value={null}>{children}</BackendSetupPending.Provider>;
  if (!Array.isArray(nodes) && (pendingDashboard || nodes === null)) {
    const pending = nodes === null ? null : { openSetup: manual ? () => setNodes(manual) : undefined };
    return <BackendSetupPending.Provider value={pending}>
      {nodes === "pending" ? pendingDashboard : children}
    </BackendSetupPending.Provider>;
  }
  return <div className="v3-surface backend-setup">
    <div className="mx-auto flex min-h-full max-w-3xl flex-col justify-center p-2 sm:p-8">
      {Array.isArray(nodes) ? <BackendSetupScreen revoked={revoked} isAdmin={isAdmin} refreshAuthStatus={refreshAuthStatus} nodes={nodes} refresh={refresh} onSkip={skip} onContinue={() => setNodes(null)} />
        : <FrameLoading label={t("accounts.setup.loading")} />}
      {error && <div role="alert">{t("accounts.providers.loadError")} <Button onClick={refresh}>{t("accounts.common.retry")}</Button></div>}
    </div>
  </div>;
}

export function BackendSetupScreen({ nodes, refresh, onSkip, onContinue, isAdmin = false, refreshAuthStatus, revoked }: {
  revoked?: boolean;
  isAdmin?: boolean; refreshAuthStatus?: () => Promise<void>;
  nodes: SetupComputer[]; refresh: () => Promise<void>; onSkip: () => void; onContinue: () => void;
}) {
  const { t } = useTranslation();
  const request = useSetupRequest(setupFetch, refreshAuthStatus);
  const { roles, pending, failed, retry } = useAccountRoles(request, !revoked,
    nodes.map(n => ({ name: n.name, backends: n.backends.map(row => row.id) })), []);
  const continueButton = useRef<HTMLButtonElement>(null);
  const connected = nodes.some(node => node.backends.some(row => row.state === "connected"));
  return <section className="backend-setup-panel">
    <strong>Soulstream</strong>
    <div><h1>{t("accounts.setup.title")}</h1>
      <p className="text-muted-foreground">{t(connected ? "accounts.setup.ready" : "accounts.setup.intro")}</p></div>
    {nodes.map(node => <div className="c724-account-list" key={node.name}>
      {nodes.length > 1 && <h2 className="font-semibold break-words">{node.name} · {({ linux: "Linux", win32: "Windows", darwin: "macOS" } as Record<string,string>)[node.system] ?? t("accounts.setup.unknown")}</h2>}
      {node.backends.map(row => <SetupRow pending={pending || failed} revoked={revoked} key={row.id} request={request}
        accessNote={row.id === "claude" && roles?.claude?.length ? t("accounts.access.claude", { roles: roles.claude.join(", ") })
          : row.id === "codex" ? codexAccessNote(roles?.accounts.find(a => a.backend === "codex" && a.key === "node:" + node.name), isAdmin, t) : undefined} node={node} row={row} refresh={refresh} continueButton={continueButton} />)}
    </div>)}
    {failed && <div role="alert">{t("accounts.providers.loadError")} <Button onClick={retry}>{t("accounts.common.retry")}</Button></div>}
    {isAdmin && <p className="text-muted-foreground" data-v3-selectable-content="true">{t("accounts.access.pointer")}</p>}
    <footer className="flex flex-wrap justify-between gap-2">
      <Button variant="outline" onClick={onSkip}>{t("accounts.setup.skip")}</Button>
      <Button ref={continueButton} disabled={!connected} onClick={onContinue}>{t("accounts.setup.next")}</Button>
    </footer>
  </section>;
}

function SetupRow({ node, row, refresh, continueButton, request, accessNote, revoked, pending }: {
  pending: boolean;
  revoked?: boolean;
  request: typeof fetch; accessNote?: string;
  node: SetupComputer; row: Backend; refresh: () => Promise<void>;
  continueButton: RefObject<HTMLButtonElement | null>;
}) {
  const { t } = useTranslation();
  const trigger = useRef<HTMLButtonElement>(null);
  function closeLogin() {
    setAgent(false);
    setFlow(null);
    setConsent(false);
    setError(null);
    requestAnimationFrame(() => trigger.current?.focus());
  }
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [agent, setAgent] = useState(false);
  const [flow, setFlow] = useState<ClaudeAuthLoginFlow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const target = useMemo(() => nodeClaudeTarget(node.name), [node.name]);
  const [checking, setChecking] = useState(false);
  const restoreFocus = useRef(false);
  useEffect(() => {
    if (!restoreFocus.current || checking || busy) return;
    restoreFocus.current = false;
    // A slow refresh can outlast a move to another provider.
    if (document.activeElement === document.body) (trigger.current ?? continueButton.current)?.focus();
  });

  const complete = useCallback(async () => {
    setChecking(true);
    setFlow(null);
    setAgent(false);
    try { await refresh(); }
    finally {
      restoreFocus.current = true;
      setChecking(false);
    }
  }, [refresh]);
  const startClaude = async () => {
    const next = await requestClaudeAuthData<ClaudeAuthLoginFlow>(request, claudeLoginsPath(target), { method: "POST", body: {} });
    if (next.state === "done") await complete();
    else setFlow(next);
    return next;
  };
  async function connect() {
    setError(null);
    setMissing(false);
    if (row.state === "terms_required") return setConsent(true);
    if (row.id !== "claude") return setAgent(true);
    setBusy(true);
    try { await startClaude(); }
    catch (cause) {
      setMissing(cause instanceof ClaudeAuthRequestError && cause.apiError?.code === "cli_not_installed");
      setError(requestErrorMessage(cause, t));
    } finally { setBusy(false); }
  }
  async function enable(acknowledgement: string) {
    setBusy(true);
    try {
      const settings = await getAntigravityBackend(request);
      await putAntigravityBackend(request, { enabled: true, acknowledgement }, settings.version);
      setConsent(false);
      setError(null);
      await refresh();
      setAgent(true);
    } catch (cause) { setError(formatAntigravitySaveError(cause, t)); }
    finally { setBusy(false); }
  }
  const connected = row.state === "connected";
  const count = row.accounts.length;
  const command = "curl -fsSL https://claude.ai/install.sh | bash";
  return <div className="c724-account-row" data-provider-id={row.id}>
    <div className="c724-account-top">
      <div className="min-w-0 grow [overflow-wrap:anywhere]">
        <div className="flex flex-wrap items-center gap-2">
          <span className="c724-status-dot" style={{ background: connected ? "var(--color-emerald-400)" : row.state === "terms_required" ? "var(--color-amber-500)" : "var(--muted-foreground)" }} />
          <strong>{labels[row.id]}</strong>
          {checking && <span role="status" className="c724-meta-inline ml-auto">
            {t("accounts.login.checkingUsage", { value: labels[row.id] })}
          </span>}
          {!checking && !agent && !flow && !error && <span className="c724-meta-inline ml-auto">{t(`accounts.setup.${row.state}`)}</span>}
        </div>
        {count > 0 && <div className="pl-4">{count === 1 ? row.accounts[0] : t("accounts.setup.count", { total: count, email: row.accounts[0], more: count - 1 })}</div>}
        <div className="setup-access">
          {row.id === "antigravity" && <div>{t(row.state === "unsupported" ? "accounts.setup.windows" : "accounts.setup.linux")}</div>}
          {t(row.id === "claude" && node.sandbox ? "accounts.setup.anyone" : "accounts.setup.admin")}
        </div>
      </div>
      {!revoked && !checking && !flow && !agent && !error && (row.state === "not_connected" || row.state === "terms_required" || (connected && row.id === "claude")) &&
        <Button ref={trigger} variant="outline" size="sm" disabled={busy || (pending && row.id !== "antigravity")} onClick={connect}>{t(connected ? "accounts.setup.add" : row.state === "terms_required" ? "accounts.setup.enable" : "accounts.common.connect")}</Button>}
    </div>
    {error && !consent && <div role="alert" className="flex flex-wrap gap-2">
      <span className="c724-login-error">{error}</span>
      {missing && <><code className="break-all">{command}</code><Button onClick={() => navigator.clipboard.writeText(command)}>{t("accounts.common.copy")}</Button></>}
      {!revoked && <Button autoFocus={missing} onClick={connect}>{t("accounts.common.retry")}</Button>}
      <Button variant="outline" onClick={closeLogin}>{t("accounts.common.cancel")}</Button>
    </div>}
    {consent && <AntigravityConsentDialog open pending={busy} error={error} onOpenChange={open => { if (!open) closeLogin(); }} onConfirm={enable} />}
    {agent && row.id !== "claude" && <AgentLoginSheet nodeId={node.name} provider={row.id} request={request} accessNote={accessNote} onClose={closeLogin} onDone={complete}
      installCommand={row.id === "codex" ? "npm install -g @openai/codex" : "curl -fsSL https://antigravity.google/cli/install.sh | bash"} />}
    {flow && <ClaudeAuthLoginSheet retryLabel={t("accounts.common.retry")} target={target} account={null} request={request} accessNote={accessNote} initialFlow={flow} isAdditionalAccount={connected}
      onClose={closeLogin} onComplete={complete} onExistingAccount={complete} onRestart={startClaude} />}
  </div>;
}
