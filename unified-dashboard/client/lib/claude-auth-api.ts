import { useEffect, useMemo, useState } from "react";
import type { useTranslation } from "react-i18next";
import type {
  ClaudeAccountList,
  ClaudeAccount as WireAccount,
  ClaudeAuthError,
  ClaudeAuthLoginFlow,
} from "../../../packages/wire-schema/generated/typescript/index";
import type { ClaudeCentralSettings } from "@seosoyoung/soul-ui";
import { isRecord } from "../../../packages/wire-schema/src/json_record";

export type ClaudeAccount = WireAccount & { can_use?: boolean; can_manage?: boolean };
export type SetupAccess = { admin: boolean; email: string; backends: readonly string[]; canManage: boolean };
export type AccountRoles = { backend: string; key: string; allowed: string[]; denied: string[]; savedCodexRoles?: string[]; allowedByBackend: string[] };
type RoleSummary = { accounts: AccountRoles[]; claude?: string[] };

export function useAccountRoles(request: typeof fetch, enabled: boolean, nodes: { name: string; backends: readonly string[] }[], ids: string[]) {
  const params = new URLSearchParams();
  for (const node of nodes) {
    for (const backend of node.backends) {
      if (backend === "codex" || backend === "antigravity") params.append(backend, "node:" + node.name);
    }
  }
  for (const id of ids) params.append("claude", id);
  const url = "/api/backend-setup/account-roles?" + params;
  const [result, setResult] = useState<{ url: string; data?: RoleSummary }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void request(url).then(async response => {
      if (!response.ok) throw new Error(response.statusText);
      const data = await response.json();
      if (active) setResult({ url, data: Array.isArray(data.accounts) ? data : { accounts: [] } });
    }).catch(() => { if (active) setResult({ url }); });
    return () => { active = false; };
  }, [url, request, enabled, attempt]);
  const current = enabled && result?.url === url ? result : undefined;
  return {
    roles: current?.data,
    pending: enabled && !current,
    failed: !!current && !current.data,
    retry: () => { setResult(undefined); setAttempt(n => n + 1); },
  };
}

export function useSetupRequest(request: typeof fetch, refresh?: () => Promise<void>, onDenied?: (url: string) => void) {
  return useMemo((): typeof fetch => {
    if (!refresh) return request;
    const refusedReads = new Set<string>();
    return async (input, init) => {
      const response = await request(input, init);
      const url = String(input);
      if (response.ok) refusedReads.delete(url);
      if (response.status === 403 && (await response.clone().json().catch(() => null))?.code === "BACKEND_SETUP_DENIED") {
        const read = !init?.method || init.method === "GET";
        if (!read || !refusedReads.has(url)) {
          if (read) refusedReads.add(url);
          onDenied?.(url);
          void refresh().catch(() => undefined);
        }
      }
      return response;
    };
  }, [request, refresh, onDenied]);
}

export type ClaudeAccountPatch = {
  enabled?: boolean;
  priority?: number | null;
};

/**
 * 같은 풀 줄이 그리는 대상. 노드는 그 노드의 계정 API를, 중앙은 오케스트레이터의
 * 중앙 풀 API를 쓴다. 경로 문자열을 만드는 곳은 이 파일 하나뿐이다.
 */
export type ClaudeAccountTarget =
  | { readonly scope: "node"; readonly nodeId: string }
  | { readonly scope: "central" };

export const CENTRAL_CLAUDE_TARGET: ClaudeAccountTarget = { scope: "central" };

export function nodeClaudeTarget(nodeId: string): ClaudeAccountTarget {
  return { scope: "node", nodeId };
}

export type AccountQuestion = { roles: string[]; retained: string[] };
type ClaudeHttpError = ClaudeAuthError & { reason?: string; account_question?: AccountQuestion; permissions_removed?: boolean };

export class ClaudeAuthRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly apiError: ClaudeHttpError | null,
    readonly invalidResponse = false,
  ) {
    super(message);
    this.name = "ClaudeAuthRequestError";
  }
}

function parseApiError(value: unknown): ClaudeHttpError | null {
  if (!isRecord(value) || typeof value.code !== "string") return null;
  return {
    ...(isRecord(value.account_question) && Array.isArray(value.account_question.roles) && Array.isArray(value.account_question.retained)
      ? { account_question: { roles: value.account_question.roles, retained: value.account_question.retained } } : {}),
    ...(value.permissions_removed === true ? { permissions_removed: true } : {}),
    code: value.code,
    message: typeof value.message === "string" ? value.message : "",
    ...(typeof value.reason === "string" ? { reason: value.reason } : {}),
    ...(typeof value.existing_account_id === "string"
      ? { existing_account_id: value.existing_account_id }
      : {}),
  };
}

export async function requestClaudeAuthData<T>(
  request: typeof fetch,
  path: string,
  options: { method?: string; body?: unknown } = {},
): Promise<T> {
  const response = await request(path, {
    method: options.method ?? "GET",
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
      ...(options.body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });

  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const apiError = parseApiError(payload);
    throw new ClaudeAuthRequestError(
      apiError?.message || `HTTP ${response.status}`,
      response.status,
      apiError,
    );
  }

  if (!isRecord(payload)) {
    throw new ClaudeAuthRequestError("Invalid Claude account response", response.status, null, true);
  }
  return payload as T;
}

export function claudeAccountsPath(target: ClaudeAccountTarget): string {
  return target.scope === "central"
    ? "/api/claude-auth/central/accounts"
    : `/api/nodes/${encodeURIComponent(target.nodeId)}/claude-auth/accounts`;
}

export function claudeLoginsPath(target: ClaudeAccountTarget): string {
  return target.scope === "central"
    ? "/api/claude-auth/central/logins"
    : `/api/nodes/${encodeURIComponent(target.nodeId)}/claude-auth/logins`;
}

export function claudeCentralSettingsPath(): string {
  return "/api/claude-auth/central/settings";
}

export async function getClaudeAccounts(
  request: typeof fetch,
  target: ClaudeAccountTarget,
): Promise<ClaudeAccountList> {
  return requestClaudeAuthData<ClaudeAccountList>(request, claudeAccountsPath(target));
}

export async function getClaudeCentralSettings(
  request: typeof fetch,
): Promise<ClaudeCentralSettings> {
  return requestClaudeAuthData<ClaudeCentralSettings>(request, claudeCentralSettingsPath());
}

/** 응답은 그 노드가 새 설정을 이미 받은 상태이므로 그대로 화면 값으로 쓴다. */
export async function putClaudeCentralReceive(
  request: typeof fetch,
  nodeId: string,
  receive: boolean,
): Promise<ClaudeCentralSettings> {
  return requestClaudeAuthData<ClaudeCentralSettings>(request, claudeCentralSettingsPath(), {
    method: "PUT",
    body: { nodes: { [nodeId]: receive } },
  });
}

export function accountPath(target: ClaudeAccountTarget, accountId: string): string {
  return `${claudeAccountsPath(target)}/${encodeURIComponent(accountId)}`;
}

export function loginPath(target: ClaudeAccountTarget, loginId: string): string {
  return `${claudeLoginsPath(target)}/${encodeURIComponent(loginId)}`;
}

export async function cancelClaudeAccountLogin(
  request: typeof fetch,
  target: ClaudeAccountTarget,
  loginId: string,
): Promise<ClaudeAuthLoginFlow> {
  return requestClaudeAuthData<ClaudeAuthLoginFlow>(request, loginPath(target, loginId), { method: "DELETE" });
}

export function replaceAccount(
  current: ClaudeAccountList,
  accountId: string,
  update: (account: ClaudeAccount) => ClaudeAccount,
): ClaudeAccountList {
  return {
    ...current,
    accounts: current.accounts.map((account) => account.id === accountId ? update(account) : account),
  };
}

const invalidClaudeRequestKeys = new Map([
  ["account_id", "accounts.claude.invalidAccountId"],
  ["account_patch", "accounts.claude.invalidPatch"],
  ["login_request", "accounts.claude.invalidLogin"],
  ["login_code", "accounts.claude.invalidCode"],
]);

const claudeErrorKeys = new Map([
  ["account_exists", "accounts.claude.accountExists"],
  ["account_identity_mismatch", "accounts.claude.identityMismatch"],
  ["account_not_found", "accounts.claude.accountNotFound"],
  ["login_not_found", "accounts.claude.loginNotFound"],
  ["login_flow_required", "accounts.claude.loginRequired"],
  ["login_in_progress", "accounts.claude.loginInProgress"],
  ["login_session_conflict", "accounts.claude.loginInProgress"],
  ["login_not_ready", "accounts.claude.loginNotReady"],
  ["invalid_code", "accounts.claude.invalidCode"],
  ["invalid_login_code", "accounts.claude.invalidCode"],
  ["node_not_connected", "accounts.claude.nodeOffline"],
  ["claude_account_pool_unsupported", "accounts.claude.poolUnsupported"],
  ["node_command_timeout", "accounts.claude.nodeRequestFailed"],
  ["node_command_failed", "accounts.claude.nodeRequestFailed"],
  ["node_command_rejected", "accounts.claude.requestRejected"],
  ...["account_update_failed", "account_delete_failed", "login_spawn_failed", "login_stdin_failed",
    "login_process_failed", "auth_status_failed", "account_uuid_missing", "login_verification_failed",
    "login_timed_out", "login_flow_failed"].map(code => [code, "accounts.claude.requestRejected"] as const),
]);

export function claudeAuthErrorMessage(error: ClaudeHttpError | null | undefined, t: ReturnType<typeof useTranslation>["t"], fallback = t("accounts.claude.authFailed")): string {
  if (!error) return fallback;
  if (error.code === "BACKEND_SETUP_DENIED") return t("accounts.access.revoked");
  const key = error.code === "invalid_request" && error.reason
    ? invalidClaudeRequestKeys.get(error.reason)
    : claudeErrorKeys.get(error.code);
  return key ? t(key) : error.message || fallback;
}

export function requestErrorMessage(error: unknown, t: ReturnType<typeof useTranslation>["t"]): string {
  if (error instanceof ClaudeAuthRequestError) {
    if (error.apiError) return claudeAuthErrorMessage(error.apiError, t,
      t("accounts.claude.requestStatus", { value: error.status }));
    if (error.invalidResponse) return t("accounts.claude.invalidResponse");
    return t("accounts.claude.requestStatus", { value: error.status });
  }
  return error instanceof Error ? error.message : t("accounts.claude.requestFailed");
}

export function codexAccessNote(roles: AccountRoles | undefined, admin: boolean, t: ReturnType<typeof useTranslation>["t"]) {
  const notes = [];
  if (roles?.allowedByBackend.length) notes.push(t("accounts.access.codex", { roles: roles.allowedByBackend.join(", ") }));
  if (roles?.savedCodexRoles?.length) notes.push(t("accounts.access.codexSingle", { roles: roles.savedCodexRoles.join(", ") }));
  if (!notes.length) return undefined;
  return [...notes, t(admin ? "accounts.access.change" : "accounts.access.ask")].join(" ");
}
