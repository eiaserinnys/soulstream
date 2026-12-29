import {orchestratorFetch,registerConnectionRecovery} from "../lib/orchestrator-connection";
/**
 * AuthProvider - 인증 상태 Context Provider
 *
 * /api/auth/config에서 authEnabled, devModeEnabled를 확인합니다.
 * - authEnabled: false → 인증 없이 접근 허용 (isAuthenticated: true)
 * - authEnabled: true → /api/auth/status로 인증 상태 확인
 * 서버 통신 실패 시 인증을 거부해 로그인 화면으로 보냅니다.
 *
 * 쿠키는 same-origin 요청에서 자동으로 전송되므로,
 * 별도의 Authorization 헤더 없이 인증이 동작합니다.
 */

import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useRef,
  type ReactNode,
} from "react";
import { resetCardExecutions } from "../cards/card-execution";
import { readServerError, ServerHttpError } from "../lib/server-http-error";
import { clearAllDetailCursorStores } from "./detail-cursor-store";
import { clearBootstrapCache, consumeBootstrapSection, fetchBootstrap } from "../lib/bootstrap-client";

export interface DashboardAccess {
  restricted: boolean;
  /** Exact effective scope for this response. Never expand descendants on the client. */
  allowedFolderIds: readonly string[];
}

export interface AuthUser {
  email: string;
  name: string;
  picture?: string;
  isAdmin?: boolean;
  canUsePlanner?: boolean;
  settingsPages?: string[];
  manageableBackends?: ("claude" | "codex" | "antigravity")[];
  canManageAccounts?: boolean;
  dashboardAccess?: DashboardAccess;
}

export interface AuthContextValue {
  /** 인증 상태 로딩 중 */
  isLoading: boolean;
  /** 인증 활성화 여부 (false = 바이패스 모드) */
  authEnabled: boolean;
  /** dev-login 사용 가능 여부 (서버 플래그 기반) */
  devModeEnabled: boolean;
  /** 설치 비밀번호 로그인 사용 가능 여부 (서버 플래그 기반) */
  ldapLoginEnabled?: boolean;
  ldapLogin?: (username:string,password:string)=>Promise<void>;
  passwordLoginEnabled: boolean;
  tailscaleAuthEnabled: boolean;
  oidcProviders: Array<{ id: string; name: string }>;
  /** 인증 완료 여부 */
  isAuthenticated: boolean;
  /** 현재 사용자 정보 */
  user: AuthUser | null;
  /** 서버의 현재 인증 상태를 다시 확인 */
  refreshAuthStatus: () => Promise<void>;
  /** 로그아웃 */
  logout: () => Promise<void>;
  /** Dev 로그인 (devModeEnabled: true일 때만 사용) */
  devLogin: (email: string, name?: string) => Promise<void>;
  /** 설치 비밀번호 로그인 */
  passwordLogin: (password: string) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function shouldRecheckAuth(input: RequestInfo | URL): boolean {
  if (typeof window === "undefined") return false;

  let url: URL;
  try {
    const requestUrl = typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url;
    url = new URL(requestUrl, window.location.origin);
  } catch {
    return false;
  }

  return url.origin === window.location.origin
    && url.pathname.startsWith("/api/")
    && url.pathname !== "/api/bootstrap"
    && url.pathname !== "/api/auth/config"
    && url.pathname !== "/api/auth/status";
}

function readAuthenticatedStatus(status: unknown): boolean {
  if (typeof status !== "object" || status === null) {
    throw new Error("Invalid auth status response");
  }
  const authenticated = (status as { authenticated?: unknown }).authenticated;
  if (typeof authenticated !== "boolean") {
    throw new Error("Invalid auth status response");
  }
  return authenticated;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within an AuthProvider");
  return ctx;
}

interface AuthProviderProps {
  children: ReactNode;
}

export function AuthProvider({ children }: AuthProviderProps) {
  const [isLoading, setIsLoading] = useState(true);
  const [authEnabled, setAuthEnabled] = useState(false);
  const [devModeEnabled, setDevModeEnabled] = useState(false);
  const [ldapLoginEnabled,setLdapLoginEnabled] = useState(false);
  const [passwordLoginEnabled, setPasswordLoginEnabled] = useState(false);
  const [tailscaleAuthEnabled, setTailscaleAuthEnabled] = useState(false);
  const [oidcProviders, setOidcProviders] = useState<Array<{ id: string; name: string }>>([]);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [user, setUser] = useState<AuthUser | null>(null);
  const isAuthenticatedRef = useRef(false);
  const authRejectedRef = useRef(false);
  const refreshPromiseRef = useRef<Promise<void> | null>(null);
  const lifecycleGenerationRef = useRef(0);
  const isProviderMountedRef = useRef(false);

  const refreshAuthStatus = useCallback(() => {
    if (!isProviderMountedRef.current) return Promise.resolve();
    if (refreshPromiseRef.current) return refreshPromiseRef.current;
    const generation = lifecycleGenerationRef.current;

    const request = (async () => {
      const res = await orchestratorFetch(fetch,"/api/auth/status", { credentials: "same-origin" });
      if (!res.ok) throw new Error(`Auth status check failed: ${res.status}`);
      const status = await res.json();
      if (!isProviderMountedRef.current || lifecycleGenerationRef.current !== generation) return;
      const authenticated = readAuthenticatedStatus(status);

      if (!authenticated && isAuthenticatedRef.current) {
        clearBootstrapCache();
        clearAllDetailCursorStores();
        resetCardExecutions();
      }
      isAuthenticatedRef.current = authenticated;
      authRejectedRef.current = !authenticated;
      setIsAuthenticated(authenticated);
      setUser(status.user ?? null);
    })();

    const promise = request.finally(() => {
      if (refreshPromiseRef.current === promise) refreshPromiseRef.current = null;
    });
    refreshPromiseRef.current = promise;
    return promise;
  }, []);

  useEffect(() => { resetCardExecutions(); }, [isAuthenticated, user?.email]);

  const logout = useCallback(async () => {
    const res = await orchestratorFetch(fetch,"/api/auth/logout", {
      method: "POST",
      credentials: "same-origin",
    });
    if (!res.ok) throw new Error(`Logout failed: ${res.status}`);
    clearBootstrapCache();
    clearAllDetailCursorStores();
    resetCardExecutions();
    isAuthenticatedRef.current = false;
    authRejectedRef.current = true;
    setIsAuthenticated(false);
    setUser(null);
  }, []);

  const devLogin = useCallback(
    async (email: string, name?: string) => {
      const res = await orchestratorFetch(fetch,"/api/auth/dev-login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, name }),
        credentials: "same-origin",
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({ error: "Unknown error" }));
        throw new Error(data.error ?? `Dev login failed: ${res.status}`);
      }
      await refreshAuthStatus();
    },
    [refreshAuthStatus],
  );

  const ldapLogin = useCallback(async (username:string,password:string) => {
    const res = await orchestratorFetch(fetch,"/api/auth/ldap-login", {
      method:"POST", headers:{"Content-Type":"application/json"},
      body:JSON.stringify({username,password,invitation:new URLSearchParams(window.location.hash.slice(1)).get("invitation") ?? undefined}), credentials:"same-origin",
    });
    if (!res.ok) throw new ServerHttpError(res.status,readServerError(await res.json().catch(()=>null)));
    if (window.location.hash.startsWith("#invitation=")) window.history.replaceState(null,"","/");
    await refreshAuthStatus();
  },[refreshAuthStatus]);

  const passwordLogin = useCallback(
    async (password: string) => {
      const res = await orchestratorFetch(fetch,"/api/auth/password-login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
        credentials: "same-origin",
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new ServerHttpError(res.status, readServerError(data));
      }
      await refreshAuthStatus();
    },
    [refreshAuthStatus],
  );

  useEffect(() => {
    let isMounted = true;
    const generation = ++lifecycleGenerationRef.current;
    isProviderMountedRef.current = true;
    const originalFetch = globalThis.fetch;
    const observedFetch: typeof fetch = async (input, init) => {
      const response = await originalFetch.call(globalThis, input, init);
      if (isMounted && response.status === 401 && !authRejectedRef.current && shouldRecheckAuth(input)) {
        // A transient failure in the status check must not log the user out.
        void refreshAuthStatus().catch(() => undefined);
      }
      return response;
    };
    globalThis.fetch = observedFetch;

    async function readAuthJson(path: string, label: string) {
      const response = await orchestratorFetch(fetch, path, { credentials: "same-origin" });
      if (!response.ok) throw Object.assign(new Error(`${label} fetch failed: ${response.status}`), {status: response.status});
      return response.json();
    }

    async function initialize(recovery = false) {
      try {
        if (!recovery) await fetchBootstrap();
        if (!isMounted) return;
        const boot = recovery ? null : consumeBootstrapSection("auth");
        const config = boot?.config ?? await readAuthJson("/api/auth/config", "Config");

        if (!isMounted) return;

        setAuthEnabled(config.authEnabled);
        setDevModeEnabled(config.devModeEnabled ?? false);
        setLdapLoginEnabled(config.ldapLoginEnabled === true);
        setPasswordLoginEnabled(config.passwordLoginEnabled ?? false);
        setTailscaleAuthEnabled(config.tailscaleAuthEnabled ?? false);
        setOidcProviders(config.oidcProviders ?? []);

        if (config.authEnabled) {
          const status = boot?.status ?? await readAuthJson("/api/auth/status", "Status");

          if (!isMounted) return;
          const authenticated = readAuthenticatedStatus(status);
          isAuthenticatedRef.current = authenticated;
          authRejectedRef.current = !isAuthenticatedRef.current;
          setIsAuthenticated(authenticated);
          setUser((status.user ?? null) as AuthUser | null);
        } else {
          // 인증 비활성 → 바이패스 (로그인 없이 접근)
          isAuthenticatedRef.current = true;
          authRejectedRef.current = false;
          setIsAuthenticated(true);
          setUser(null);
        }
      } catch (err) {
        if (recovery) throw err;
        // 통신 실패 시 폴백: 접근 거부 (fail-closed)
        console.error("Auth initialization failed:", err);
        if (isMounted) {
          isAuthenticatedRef.current = false;
          authRejectedRef.current = true;
          setIsAuthenticated(false);
        }
      } finally {
        if (isMounted) {
          setIsLoading(false);
        }
      }
    }

    initialize();
    const unregisterRecovery = registerConnectionRecovery(() => initialize(true));

    return () => {
      unregisterRecovery();
      resetCardExecutions();
      isMounted = false;
      isProviderMountedRef.current = false;
      if (lifecycleGenerationRef.current === generation) lifecycleGenerationRef.current += 1;
      refreshPromiseRef.current = null;
      if (globalThis.fetch === observedFetch) globalThis.fetch = originalFetch;
    };
  }, [refreshAuthStatus]);

  return (
    <AuthContext.Provider
      value={{
        isLoading,
        authEnabled,
        devModeEnabled,
        ldapLoginEnabled,
        ldapLogin,
        passwordLoginEnabled,
        tailscaleAuthEnabled,
        oidcProviders,
        isAuthenticated,
        user,
        refreshAuthStatus,
        logout,
        devLogin,
        passwordLogin,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}
