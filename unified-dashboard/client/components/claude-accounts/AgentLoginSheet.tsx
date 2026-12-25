import { type AccountQuestion, ClaudeAuthRequestError } from "../../lib/claude-auth-api";
import { useTranslation } from "react-i18next";
import { useCallback, useEffect, useRef, useState } from "react";
import { retainEqualValue } from "@seosoyoung/soul-ui/lib/structural-sharing";
import { Button, Input } from "@seosoyoung/soul-ui";
import { AlertCircle, Check, Copy, ExternalLink, Loader2, RotateCcw } from "lucide-react";
import {
  AGENT_LOGIN_PROVIDER_LABEL,
  agentLoginFailureMessage,
  agentLoginRequestErrorMessage,
  cancelAgentLogin,
  getAgentLogin,
  isTerminalAgentLoginState,
  safeAuthUrl,
  startAgentLogin,
  submitAgentLoginCode,
  type AgentLoginProvider,
} from "../../lib/agent-login-api";
import type { AgentLoginFlow } from "../../../../packages/wire-schema/generated/typescript/index";

type SheetFlow = AgentLoginFlow & { permissions_removed?: boolean; account_question?: AccountQuestion };

type Props = {
  accessNote?: string;
  installCommand?: string;
  nodeId: string;
  provider: AgentLoginProvider;
  request: typeof fetch;
  onClose: () => void;
  scrollOnStepChange?: boolean;
  /** 로그인이 끝나(done) 사용량 요약을 다시 읽을 때가 되었다. 한 번만 부른다. */
  onDone: () => void;
};

const POLL_INTERVAL_MS = 1000;

/**
 * Codex와 Antigravity 화면 로그인 시트. ClaudeAuthLoginSheet와 같은 흐름이다.
 * 열면 로그인을 시작하고, 끝나기 전에는 1초마다 상태를 읽으며, 닫거나 사라지면 진행 중인 로그인을 취소한다.
 * 일회용 코드, 인증 주소, 붙여 넣은 코드는 화면 밖(콘솔, 로그, 오류 보고)에 내보내지 않는다.
 */
export function AgentLoginSheet({ accessNote, nodeId, provider, request, onClose, onDone, installCommand, scrollOnStepChange = true }: Props) {
  const { t } = useTranslation();
  const label = AGENT_LOGIN_PROVIDER_LABEL[provider];
  const [flow, setFlow] = useState<SheetFlow | null>(null);
  const [requestError, setRequestError] = useState<{ cause: unknown } | null>(null);
  const flowRef = useRef(flow);
  const requestErrorRef = useRef(requestError);
  flowRef.current = flow;
  requestErrorRef.current = requestError;
  const [code, setCode] = useState("");
  const [choice, setChoice] = useState<"same" | "different">();
  const [removed, setRemoved] = useState(false);
  const question = provider === "antigravity" ? flow?.account_question : undefined;
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  // 열 때 한 번만 시작한다. StrictMode가 효과를 두 번 돌려도 로그인은 하나다.
  const started = useRef(false);
  const lifecycle = useRef(0);
  const activeLogin = useRef<{ loginId: string; shouldCancel: boolean } | null>(null);
  const unmounted = useRef(false);
  const doneNotified = useRef(false);
  const sheetRef = useRef<HTMLElement>(null);
  const context = useRef({ nodeId, request, onDone });
  context.current = { nodeId, request, onDone };

  const accept = useCallback((next: SheetFlow) => {
    activeLogin.current = { loginId: next.login_id, shouldCancel: !isTerminalAgentLoginState(next.state) };
    const retained = retainEqualValue(flowRef.current, next);
    if (retained !== flowRef.current) {
      if (!next.account_question) setChoice(undefined);
      flowRef.current = retained;
      setFlow(retained);
    }
    if (next.state === "done" && !doneNotified.current) {
      doneNotified.current = true;
      context.current.onDone();
    }
  }, []);

  const start = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setRequestError(null);
    setChoice(undefined);
    setRemoved(false);
    setCode("");
    setFlow(null);
    flowRef.current = null;
    doneNotified.current = false;
    try {
      const next = await startAgentLogin(context.current.request, context.current.nodeId, provider);
      if (unmounted.current) {
        // 응답을 기다리는 사이 시트가 닫혔다. 시작된 로그인을 남기지 않는다.
        if (!isTerminalAgentLoginState(next.state)) void cancelAgentLogin(context.current.request, context.current.nodeId, next.login_id).catch(() => undefined);
        return;
      }
      accept(next);
    } catch (caught) {
      if (!unmounted.current) setRequestError({ cause: caught });
    } finally {
      inFlight.current = false;
      if (!unmounted.current) setBusy(false);
    }
  }, [accept, provider]);

  useEffect(() => {
    unmounted.current = false;
    const mounted = ++lifecycle.current;
    if (!started.current) {
      started.current = true;
      void start();
    }
    return () => {
      unmounted.current = true;
      // StrictMode의 모의 해제는 곧바로 다시 마운트되므로 한 틱 뒤에 아직 해제 상태일 때만 취소한다.
      void Promise.resolve().then(() => {
        if (lifecycle.current !== mounted) return;
        const pending = activeLogin.current;
        if (!pending?.shouldCancel) return;
        const current = context.current;
        void cancelAgentLogin(current.request, current.nodeId, pending.loginId).catch(() => undefined);
      });
    };
  }, [start]);

  const polling = flow !== null && !isTerminalAgentLoginState(flow.state);
  const loginId = flow?.login_id ?? null;
  const state = flow?.state ?? null;
  useEffect(() => {
    if (!polling || !loginId) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await getAgentLogin(context.current.request, context.current.nodeId, loginId);
        if (!active) return;
        if (requestErrorRef.current !== null) setRequestError(null);
        accept(next);
      } catch (caught) {
        if (active) setRequestError({ cause: caught });
      } finally {
        if (active) timer = globalThis.setTimeout(() => void poll(), POLL_INTERVAL_MS);
      }
    };
    timer = globalThis.setTimeout(() => void poll(), POLL_INTERVAL_MS);
    return () => {
      active = false;
      globalThis.clearTimeout(timer);
    };
  }, [accept, flow, loginId, polling, provider, state]);

  async function submitCode() {
    if (!flow || inFlight.current || !code.trim() || (question && !choice)) return;
    inFlight.current = true;
    setBusy(true);
    setRequestError(null);
    const submitted = code.trim();
    // 붙여 넣은 코드는 보낸 즉시 화면 상태에서 지운다.
    setCode("");
    try {
      accept(await submitAgentLoginCode(context.current.request, context.current.nodeId, flow.login_id, submitted, question && choice));
    } catch (caught) {
      if (caught instanceof ClaudeAuthRequestError) {
        if (caught.apiError?.code === "account_choice_required" && caught.apiError.account_question) {
          setCode(submitted);
          setChoice(undefined);
          accept({ ...flow, account_question: caught.apiError.account_question });
          return;
        }
        if (caught.apiError?.permissions_removed) setRemoved(true);
      }
      setRequestError({ cause: caught });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function cancel() {
    if (inFlight.current) return;
    const pending = activeLogin.current;
    if (!pending?.shouldCancel) { onClose(); return; }
    inFlight.current = true;
    setBusy(true);
    pending.shouldCancel = false;
    try {
      await cancelAgentLogin(context.current.request, context.current.nodeId, pending.loginId);
      onClose();
    } catch (caught) {
      pending.shouldCancel = true;
      setRequestError({ cause: caught });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  // 초점은 시트가 지금 기다리는 첫 동작으로 간다. 열 때는 시트 자신(연결 단추가 비활성이 되어도 초점이 사라지지 않게),
  // 주소가 오면 「주소 열기」(Antigravity는 코드 입력칸), 실패하면 「다시 시도」.
  const focusKey = flow ? `${flow.state}:${flow.expects_code ? "code" : "open"}` : requestError ? "error" : "starting";
  useEffect(() => {
    const root = sheetRef.current;
    if (!root) return;
    const target = focusKey === "url_ready:code" ? root.querySelector<HTMLElement>("input")
      : focusKey.startsWith("url_ready") ? root.querySelector<HTMLElement>("a[href]")
        : focusKey === "error" || focusKey.startsWith("failed") || focusKey.startsWith("cancelled") ? root.querySelector<HTMLElement>("[data-retry]")
          : null;
    (target ?? root).focus({ preventScroll: true });
    // 단계가 바뀌면 시트의 키가 달라진다(주소와 코드가 오면 커진다). 초점만으로는 첫 동작만 보이므로 시트 전체를 스크롤 영역 안으로 가져온다.
    // 견본처럼 시트를 여러 개 늘어놓는 곳은 scrollOnStepChange=false로 끈다.
    if (scrollOnStepChange) root.scrollIntoView?.({ block: "nearest" });
  }, [focusKey, scrollOnStepChange]);

  const authUrl = safeAuthUrl(flow?.auth_url ?? null);
  const terminal = flow !== null && isTerminalAgentLoginState(flow.state);
  const failedText = flow?.state === "failed" ? agentLoginFailureMessage(provider, flow.error?.code, t) : null;
  const message = requestError && agentLoginRequestErrorMessage(provider, requestError.cause, t);
  const visibleError = removed || flow?.permissions_removed ? t("accounts.login.removed") : message ?? failedText ?? (flow?.state === "cancelled" ? t("accounts.login.cancelled") : null);
  const asksForCode = flow?.state === "url_ready" && flow.expects_code;
  const showsDeviceCode = flow?.state === "url_ready" && !flow.expects_code && Boolean(flow.user_code);

  return <section
    ref={sheetRef}
    tabIndex={-1}
    className="c724-auth-sheet"
    data-testid="agent-login-sheet"
    data-provider-id={provider}
    data-login-state={flow?.state ?? "starting"}
    onKeyDown={(event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      void cancel();
    }}
  >
    <div className="c724-auth-sheet-header">
      <span className="c724-auth-sheet-title">{t("accounts.login.connectTitle", { label })}</span>
      <Button variant="outline" size="sm" disabled={busy && !terminal} onClick={() => void cancel()}>{terminal && !installCommand ? t("accounts.common.close") : t("accounts.common.cancel")}</Button>
    </div>

    {accessNote && <p className="c724-auth-hint break-words">{accessNote}</p>}
    {flow === null && !message ? <div className="c724-login-state-row" role="status">
      <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
      <p className="c724-auth-hint">{t("accounts.login.preparing")}</p>
    </div> : null}
    {flow?.state === "requested" ? <div className="c724-login-state-row" role="status">
      <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
      <p className="c724-auth-hint">{t("accounts.login.preparingAddress")}</p>
    </div> : null}

    {flow?.state === "url_ready" ? <>
      <p className="c724-auth-hint">{showsDeviceCode ? t("accounts.login.openAndEnter") : asksForCode ? t("accounts.login.openAndVerify") : t("accounts.login.openAndApprove")}</p>
      {authUrl ? <Button className="c724-login-open-link" variant="outline" size="sm" render={<a href={authUrl} target="_blank" rel="noopener noreferrer" />}>
        <ExternalLink className="size-4" aria-hidden="true" />{" "}{t("accounts.login.openAddress")}
      </Button> : <p className="c724-login-error" role="alert"><AlertCircle className="size-4" aria-hidden="true" /><span>{t("accounts.login.invalidAddress")}</span></p>}
    </> : null}

    {showsDeviceCode && flow?.user_code ? <DeviceCode value={flow.user_code} expiresAt={flow.expires_at} /> : null}

    {asksForCode ? <>
      <p className="c724-auth-hint">{t("accounts.login.pasteBrowserCode")}</p>
      <div className={question ? "flex flex-col gap-3" : "c724-auth-code-row"}>
        <Input
          aria-label={t("accounts.login.codeLabel", { value: label })}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          className="flex-1"
          disabled={busy}
          placeholder={t("accounts.login.pasteCode")}
          value={code}
          onChange={(event) => setCode(event.currentTarget.value)}
          onKeyDown={(event) => { if (event.key === "Enter") void submitCode(); }}
        />
        {question && <fieldset className="min-w-0 space-y-2 rounded-floor border border-border p-3 text-sm break-words" disabled={busy}>
          <legend className="font-medium">{t("accounts.login.sameQuestion", { value: nodeId })}</legend>
          {(["same", "different"] as const).map(option => <label key={option} className="flex items-start gap-2">
            <input className="mt-1 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background" type="radio" name="accountChoice" required checked={choice === option} onChange={() => setChoice(option)} />
            {t(option === "same" ? "accounts.login.same" : "accounts.login.different")}
          </label>)}
          <p className="c724-auth-hint">{t("accounts.login.removeRoles", { roles: question.roles.join(", ") })}</p>
          {question.retained.length > 0 && <p className="c724-auth-hint">{t("accounts.login.keepRoles", { roles: question.retained.join(", ") })}</p>}
        </fieldset>}
        <Button variant="default" size="sm" disabled={busy || !code.trim() || (!!question && !choice)} onClick={() => void submitCode()}>{t("accounts.login.submit")}</Button>
      </div>
    </> : null}

    {flow?.state === "code_submitted" || flow?.state === "verifying" ? <div className="c724-login-state-row" role="status">
      <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
      <p className="c724-auth-hint">{flow.state === "code_submitted" ? t("accounts.login.verifyingCode") : t("accounts.login.checkingUsage", { value: label })}</p>
    </div> : null}

    {flow?.state === "done" ? <div className="c724-login-state-row" role="status">
      <span className="c724-badge c724-badge-accent"><Check className="size-3.5" aria-hidden="true" />{" "}{t("accounts.login.connected")}</span>
    </div> : null}

    {visibleError ? <div className="c724-login-error" role="alert">
      <AlertCircle className="size-4" aria-hidden="true" />
      <span data-v3-selectable-content="true">{visibleError}</span>
    </div> : null}

    {installCommand && (flow?.error?.code === "cli_not_installed" || (requestError?.cause instanceof ClaudeAuthRequestError && requestError.cause.apiError?.code === "cli_not_installed")) &&
      <div className="flex flex-wrap items-center gap-2"><code className="break-all">{installCommand}</code>
        <Button size="sm" variant="outline" onClick={() => navigator.clipboard.writeText(installCommand)}>{t("accounts.common.copy")}</Button></div>}
    {(flow === null && message) || (flow !== null && (flow.state === "failed" || flow.state === "cancelled")) ? <div className="c724-login-actions">
      <Button data-retry variant="outline" size="sm" disabled={busy} onClick={() => void start()}>
        <RotateCcw className="size-4" aria-hidden="true" />{" "}{t("accounts.common.retry")}
      </Button>
    </div> : null}
  </section>;
}

function DeviceCode({ value, expiresAt }: { value: string; expiresAt: string | null }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const remaining = useRemainingSeconds(expiresAt);
  return <div className="c724-device-code">
    <code className="c724-device-code-value" data-testid="agent-login-user-code" data-v3-selectable-content="true">{value}</code>
    <Button variant="outline" size="sm" onClick={() => {
      void navigator.clipboard?.writeText(value).then(() => setCopied(true)).catch(() => undefined);
    }}>
      {copied ? <><Check className="size-4" aria-hidden="true" />{" "}{t("accounts.common.copied")}</> : <><Copy className="size-4" aria-hidden="true" />{" "}{t("accounts.common.copy")}</>}
    </Button>
    {remaining !== null ? <span className="c724-meta-inline" data-testid="agent-login-remaining">{remaining > 0 ? t("accounts.login.timeRemaining", { value: formatRemaining(remaining) }) : t("accounts.login.codeExpired")}</span> : null}
  </div>;
}

function useRemainingSeconds(expiresAt: string | null): number | null {
  const target = expiresAt ? Date.parse(expiresAt) : Number.NaN;
  const valid = Number.isFinite(target);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!valid) return;
    setNow(Date.now());
    const timer = globalThis.setInterval(() => setNow(Date.now()), 1000);
    return () => globalThis.clearInterval(timer);
  }, [valid, target]);
  return valid ? Math.max(0, Math.ceil((target - now) / 1000)) : null;
}

function formatRemaining(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}
