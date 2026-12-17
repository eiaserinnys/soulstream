/**
 * Login - 인증 로그인 페이지
 *
 * 대시보드의 다크 테마(Tailwind CSS 변수)를 사용합니다.
 * - OIDC: redirects to the selected provider
 * - Dev 로그인: devModeEnabled: true일 때만 표시 (서버 플래그 기반)
 * - URL 파라미터 에러 처리: ?error=auth_failed, ?error=no_user
 */

import { useState, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "../../providers/AuthProvider";
import { AuthSurface } from "./AuthSurface";

import { ServerHttpError } from "../../lib/server-http-error";

interface LoginProps {
  title?: string;
}

export function buildOidcAuthUrl(
  providerId: string,
  location: Pick<Location, "pathname" | "search" | "hash">,
): string {
  const params = new URLSearchParams(location.search);
  const requestedReturn = params.get("return_to");
  const returnTo = requestedReturn?.startsWith("/") && !requestedReturn.startsWith("//") && !requestedReturn.includes("\\")
    ? requestedReturn : `${location.pathname}${location.search}${location.hash}`;
  const start = `/api/auth/oidc/${encodeURIComponent(providerId)}/start`;
  const invitation = new URLSearchParams(location.hash.slice(1)).get("invitation");
  if (invitation) return start + "?invitation=" + encodeURIComponent(invitation);
  if (params.get("invitation_retry") === providerId) return start + "?invitation_retry=1";
  return returnTo && returnTo !== "/"
    ? `${start}?return_to=${encodeURIComponent(returnTo)}`
    : start;
}

export function Login({ title = "Dashboard" }: LoginProps) {
  const { t } = useTranslation();
  const invitation = new URLSearchParams(window.location.hash.slice(1)).get("invitation");
  const retryProvider = new URLSearchParams(window.location.search).get("invitation_retry");
  const { ldapLoginEnabled, ldapLogin, devModeEnabled, passwordLoginEnabled, tailscaleAuthEnabled, oidcProviders, devLogin, passwordLogin } = useAuth();
  const [devEmail, setDevEmail] = useState("");
  const [devName, setDevName] = useState("");
  const [password, setPassword] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const passwordInputRef = useRef<HTMLInputElement>(null);

  const loginError = error ?? (retryProvider ? t("admin.users.invitationRetry") : null);

  // OAuth 콜백 에러 파라미터 처리
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const errorParam = params.get("error");
    if (errorParam) {
      setError(errorParam === "auth_failed" ? t("auth.authFailed") : errorParam === "no_user" ? t("auth.accountNotAllowed") : t("auth.authError"));
      window.history.replaceState({}, "", window.location.pathname);
    }
  }, []);

  const handlePasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password) {
      setError(t("auth.enterPassword"));
      return;
    }
    setIsSubmitting(true);
    setError(null);
    try {
      await passwordLogin(password);
      const returnTo = new URLSearchParams(window.location.search).get("return_to");
      if (returnTo?.startsWith("/") && !returnTo.startsWith("//") && !returnTo.includes("\\")) window.location.assign(returnTo);
      // 성공 시 AuthProvider가 isAuthenticated: true로 전환 → AuthGate에서 App 렌더링
    } catch (err) {
      if (err instanceof ServerHttpError) {
        setError(err.failure.code === "invalid_password"
          ? t("auth.invalidPassword")
          : err.failure.message ?? t("auth.passwordRequestFailed", { status: err.status }));
      } else {
        setError(err instanceof Error ? err.message : t("auth.loginFailed"));
      }
      // 제출 단추가 비활성으로 바뀌며 초점을 잃으므로, 다시 입력할 비밀번호 칸으로 돌린다.
      passwordInputRef.current?.focus();
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDevLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!devEmail.trim()) {
      setError(t("auth.enterEmail"));
      return;
    }
    setIsSubmitting(true);
    setError(null);
    try {
      await devLogin(devEmail.trim(), devName.trim() || undefined);
      // 성공 시 AuthProvider가 isAuthenticated: true로 전환 → AuthGate에서 App 렌더링
    } catch (err) {
      setError(err instanceof Error ? err.message : t("auth.loginFailed"));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      data-testid="login-page"
      className="flex items-center justify-center min-h-screen bg-background"
    >
      <AuthSurface>
        {/* 제목 */}
        <div className="text-center">
          <h1 className="text-xl font-bold text-foreground">{title}</h1>
          {!retryProvider && <p className="text-sm text-muted-foreground mt-1">{invitation ? t("admin.users.accept") : t("auth.continue")}</p>}
        </div>

        {/* 에러 메시지 */}
        {loginError && (
          <div
            className="text-xs text-accent-red py-2 px-3 rounded-floor bg-accent-red/8"
            role="alert"
          >
            {loginError}
          </div>
        )}

        {!retryProvider && tailscaleAuthEnabled && <p className="text-sm text-muted-foreground">{t("auth.tailscale")}</p>}

        {/* 설치 비밀번호 로그인 (password 모드) */}
        {!retryProvider && !invitation && passwordLoginEnabled && (
          <form onSubmit={handlePasswordLogin} className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="password-login" className="text-sm text-muted-foreground">
                {t("auth.password")}
              </label>
              <input
                type="password"
                id="password-login"
                ref={passwordInputRef}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                required
                data-testid="password-login-input"
                className="bg-input border border-border rounded-floor py-1.5 px-3 text-sm text-foreground outline-none transition-colors duration-150 focus:border-accent-blue/40"
              />
            </div>
            <button
              type="submit"
              disabled={isSubmitting}
              data-testid="password-login-button"
              className="w-full py-2 bg-accent-blue border-accent-blue text-white rounded-full text-sm font-medium hover:bg-accent-blue/90 disabled:opacity-50 disabled:cursor-not-allowed transition-colors duration-150"
            >
              {isSubmitting ? t("auth.signingIn") : t("auth.signIn")}
            </button>
          </form>
        )}

        {!retryProvider && ldapLoginEnabled && ldapLogin && (
          <form className="flex flex-col gap-3" onSubmit={async event => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            setIsSubmitting(true);
            setError(null);
            try { await ldapLogin(String(data.get("username")), String(data.get("password"))); }
            catch { setError(t("auth.loginFailed")); }
            finally { setIsSubmitting(false); }
          }}>
            <label className="flex flex-col gap-1.5 text-sm text-muted-foreground">
              {t("auth.directory.username")}
              <input name="username" placeholder={t("auth.directory.placeholder")} autoComplete="username" required
                className="bg-input border border-border rounded-floor py-1.5 px-3 text-sm text-foreground focus:border-accent-blue" />
            </label>
            <label className="flex flex-col gap-1.5 text-sm text-muted-foreground">
              {t("auth.directory.password")}
              <input type="password" name="password" autoComplete="current-password" required
                className="bg-input border border-border rounded-floor py-1.5 px-3 text-sm text-foreground focus:border-accent-blue" />
            </label>
            <button disabled={isSubmitting} className="w-full py-2 bg-accent-blue text-white rounded-full text-sm font-medium hover:bg-accent-blue/90 disabled:opacity-50">
              {t("auth.directory.signIn")}
            </button>
          </form>
        )}
        {(oidcProviders ?? []).filter(provider => !retryProvider || provider.id === retryProvider).map((provider) => (
        <button
          key={provider.id}
          type="button"
          onClick={() => { window.location.href = buildOidcAuthUrl(provider.id, window.location); }}
          data-testid="oidc-login-button"
          className="flex items-center justify-center gap-3 w-full px-4 py-2.5 bg-white text-gray-700 border border-gray-300 rounded-full hover:bg-gray-50 transition-colors duration-150 font-medium text-sm"
        >
          {t("auth.signInWithProvider", { provider: provider.name })}
        </button>
        ))}

        {retryProvider && (
          <a href="/" className="text-center text-sm text-foreground underline underline-offset-4">
            {t("admin.users.invitationNormalSignIn")}
          </a>
        )}

        {/* Dev 로그인 (devModeEnabled 서버 플래그 기반) */}
        {!retryProvider && devModeEnabled && (
          <>
            <div className="flex items-center gap-3">
              <div className="flex-1 border-t border-border" />
              <span className="text-xs text-muted-foreground">or</span>
              <div className="flex-1 border-t border-border" />
            </div>

            <div className="flex flex-col gap-3">
              <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                Development Login
              </h2>
              <form onSubmit={handleDevLogin} className="flex flex-col gap-3">
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="dev-email" className="text-sm text-muted-foreground">
                    {t("auth.email")}
                  </label>
                  <input
                    type="email"
                    id="dev-email"
                    value={devEmail}
                    onChange={(e) => setDevEmail(e.target.value)}
                    placeholder="developer@example.com"
                    required
                    data-testid="dev-email-input"
                    className="bg-input border border-border rounded-floor py-1.5 px-3 text-sm text-foreground outline-none transition-colors duration-150 focus:border-accent-blue/40"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="dev-name" className="text-sm text-muted-foreground">
                    {t("auth.nameOptional")}
                  </label>
                  <input
                    type="text"
                    id="dev-name"
                    value={devName}
                    onChange={(e) => setDevName(e.target.value)}
                    placeholder="Developer"
                    data-testid="dev-name-input"
                    className="bg-input border border-border rounded-floor py-1.5 px-3 text-sm text-foreground outline-none transition-colors duration-150 focus:border-accent-blue/40"
                  />
                </div>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  data-testid="dev-login-button"
                  className="w-full py-2 bg-accent-blue border-accent-blue text-white rounded-full text-sm font-medium hover:bg-accent-blue/90 disabled:opacity-50 disabled:cursor-not-allowed transition-colors duration-150"
                >
                  {isSubmitting ? t("auth.signingIn") : t("auth.devLogin")}
                </button>
              </form>
            </div>
          </>
        )}
      </AuthSurface>
    </div>
  );
}
