import type { Logger } from "pino";

import { fetchOrchResponse } from "../control_plane/persistence_host_transport.js";
import type { OrchProxyConfig } from "../mcp/runtime.js";
import { hostMessages, readAccountScopes, TurnAccessUnavailableError, type HostDecision } from "../security/host_access.js";

export interface WorkerTurnAccessPolicy {
  readonly name: string;
  readonly attemptTimeoutMs: number;
  readonly totalBudgetMs?: number;
  readonly maxAttempts?: number;
  readonly retryDelayMs: (failedAttempt: number) => number;
}

export const WORKER_TURN_START_ACCESS_POLICY: WorkerTurnAccessPolicy = {
  name: "turn-start",
  attemptTimeoutMs: 10_000,
  totalBudgetMs: 45_000,
  retryDelayMs: failedAttempt => Math.min(250 * 2 ** (failedAttempt - 1), 2_000),
};

export const WORKER_NOTIFICATION_ACCESS_POLICY: WorkerTurnAccessPolicy = {
  name: "notification",
  attemptTimeoutMs: 2_000,
  maxAttempts: 2,
  retryDelayMs: () => 250,
};

export interface WorkerTurnAccessOptions {
  readCodexIdentity?: () => Promise<string>;
  logger: Pick<Logger, "warn" | "info">;
  now?: () => number;
  delay?: (delayMs: number) => Promise<void>;
}

type AccessFailureKind = "timeout" | "connection" | "body-read" | "invalid-body" | "http" | "error";

interface FailedAttempt {
  ok: false;
  failureKind: AccessFailureKind;
  retryable: boolean;
  status?: number;
  errorCode?: string;
  cause: unknown;
}

interface SuccessfulAttempt {
  ok: true;
  decision: HostDecision;
}

type AttemptOutcome = FailedAttempt | SuccessfulAttempt;

interface FailureCause {
  name?: unknown;
  code?: unknown;
  message?: unknown;
  cause?: unknown;
}

const TIMEOUT_ERROR_CODES: ReadonlySet<string> = new Set([
  "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
]);

const CONNECTION_ERROR_CODES: ReadonlySet<string> = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "EPIPE",
  "ECONNABORTED",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "EAI_AGAIN",
  "UND_ERR_SOCKET",
  "UND_ERR_CLOSED",
]);

export async function readWorkerTurnAccess(
  orchProxyConfig: OrchProxyConfig,
  sessionId: string,
  deliveryIds: readonly string[] | undefined,
  policy: WorkerTurnAccessPolicy,
  options: WorkerTurnAccessOptions,
): Promise<HostDecision> {
  const query = new URLSearchParams({ turn_session: sessionId });
  for (const id of new Set(deliveryIds)) query.append("delivery_id", id);
  const path = `/api/agent-profiles/runtime?${query}`;
  const now = options.now ?? Date.now;
  const delay = options.delay ?? defaultDelay;
  const { logger } = options;
  const startedAtMs = now();
  let attempts = 0;
  let lastFailure: FailedAttempt | undefined;
  for (;;) {
    if (policy.maxAttempts !== undefined && attempts >= policy.maxAttempts) break;
    let attemptTimeoutMs = policy.attemptTimeoutMs;
    if (policy.totalBudgetMs !== undefined) {
      const remainingMs = policy.totalBudgetMs - (now() - startedAtMs);
      if (remainingMs <= 0) break;
      attemptTimeoutMs = Math.min(attemptTimeoutMs, remainingMs);
    }
    attempts += 1;
    const attemptStartedAtMs = now();
    const outcome = await attemptWorkerTurnAccess(orchProxyConfig, path, deliveryIds, attemptTimeoutMs, await options.readCodexIdentity?.());
    if (outcome.ok) {
      if (attempts > 1) {
        logger.info(
          { sessionId, policy: policy.name, attempts, elapsedMs: now() - startedAtMs },
          "worker turn access recovered after retry",
        );
      }
      return outcome.decision;
    }
    lastFailure = outcome;
    logger.warn({
      sessionId,
      policy: policy.name,
      attempt: attempts,
      failureKind: outcome.failureKind,
      ...(outcome.status === undefined ? {} : { status: outcome.status }),
      ...(outcome.errorCode === undefined ? {} : { errorCode: outcome.errorCode }),
      attemptElapsedMs: Math.max(0, now() - attemptStartedAtMs),
    }, "worker turn access attempt failed");
    if (!outcome.retryable) break;
    if (policy.maxAttempts !== undefined && attempts >= policy.maxAttempts) break;
    const retryDelayMs = policy.retryDelayMs(attempts);
    if (policy.totalBudgetMs !== undefined) {
      const remainingMs = policy.totalBudgetMs - (now() - startedAtMs);
      if (remainingMs <= 0) break;
      await delay(Math.min(retryDelayMs, remainingMs));
    } else {
      await delay(retryDelayMs);
    }
  }
  const failure = lastFailure;
  logger.warn({
    sessionId,
    policy: policy.name,
    attempts,
    ...(failure === undefined ? {} : {
      failureKind: failure.failureKind,
      ...(failure.status === undefined ? {} : { status: failure.status }),
      ...(failure.errorCode === undefined ? {} : { errorCode: failure.errorCode }),
    }),
    elapsedMs: Math.max(0, now() - startedAtMs),
  }, "worker turn access failed");
  throw new TurnAccessUnavailableError(
    hostMessages().hostUnavailable,
    failure === undefined ? undefined : { cause: failure.cause },
  );
}

async function attemptWorkerTurnAccess(
  orchProxyConfig: OrchProxyConfig,
  path: string,
  deliveryIds: readonly string[] | undefined,
  timeoutMs: number,
  identity?: string,
): Promise<AttemptOutcome> {
  let response: Response;
  try {
    response = await fetchOrchResponse(orchProxyConfig, "GET", path, undefined, { timeoutMs, ...(identity ? { headers: { "x-codex-identity": identity } } : {}) });
  } catch (error) {
    return classifyRequestFailure(error);
  }
  if (!response.ok) {
    return {
      ok: false,
      failureKind: "http",
      retryable: response.status === 408 || response.status === 429 || response.status >= 500,
      status: response.status,
      cause: new Error(`worker turn access failed with HTTP ${response.status}`),
    };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    return classifyBodyReadFailure(error);
  }
  try {
    return { ok: true, decision: parseWorkerTurnAccess(payload, deliveryIds) };
  } catch (error) {
    const errorCode = readErrorCode(error);
    return {
      ok: false,
      failureKind: "invalid-body",
      retryable: false,
      ...(errorCode === undefined ? {} : { errorCode }),
      cause: error,
    };
  }
}

function parseWorkerTurnAccess(
  payload: unknown,
  deliveryIds: readonly string[] | undefined,
): HostDecision {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error(hostMessages().hostUnavailable);
  }
  const {
    nonAdminOwner,
    profileAllowListed,
    summaryRun,
    requiredTier,
    scopedSteering,
    profiles,
    deniedDeliveryIds,
    accountScopeByBackend,
  } = payload as Record<string, unknown>;
  if (deniedDeliveryIds !== undefined && (!Array.isArray(deniedDeliveryIds) ||
      !deniedDeliveryIds.every(id => typeof id === "string" && deliveryIds?.includes(id)))) {
    throw new Error(hostMessages().hostUnavailable);
  }
  const scopes = accountScopeByBackend === undefined ? {} : { accountScopeByBackend: readAccountScopes(accountScopeByBackend) };
  // Older orchestrators return the normal catalog for an unknown query parameter.
  if (nonAdminOwner === undefined && profileAllowListed === undefined && Array.isArray(profiles)) {
    return { ...scopes, nonAdminOwner: true, profileAllowListed: false, requiredTier: "restricted" };
  }
  if (typeof nonAdminOwner !== "boolean" || typeof profileAllowListed !== "boolean") {
    throw new Error(hostMessages().hostUnavailable);
  }
  if ((summaryRun !== undefined && typeof summaryRun !== "boolean") ||
      (summaryRun === true && (profileAllowListed || requiredTier !== "restricted"))) {
    throw new Error(hostMessages().hostUnavailable);
  }
  if (requiredTier !== undefined && requiredTier !== "restricted") {
    throw new Error(hostMessages().hostUnavailable);
  }
  return {
    ...scopes,
    ...(deniedDeliveryIds ? { deniedDeliveryIds } : {}),
    nonAdminOwner,
    profileAllowListed,
    ...(summaryRun === true ? { summaryRun } : {}),
    ...(scopedSteering === true ? { scopedSteering: true } : {}),
    requiredTier: nonAdminOwner ? "restricted" : requiredTier,
  };
}

function classifyRequestFailure(error: unknown): FailedAttempt {
  const errorCode = readErrorCode(error);
  const withCode = errorCode === undefined ? {} : { errorCode };
  if (isTimeoutFailure(error)) {
    return { ok: false, failureKind: "timeout", retryable: true, ...withCode, cause: error };
  }
  if (isConnectionFailure(error)) {
    return { ok: false, failureKind: "connection", retryable: true, ...withCode, cause: error };
  }
  return { ok: false, failureKind: "error", retryable: false, ...withCode, cause: error };
}

function classifyBodyReadFailure(error: unknown): FailedAttempt {
  const errorCode = readErrorCode(error);
  const withCode = errorCode === undefined ? {} : { errorCode };
  if (error instanceof SyntaxError) {
    return { ok: false, failureKind: "invalid-body", retryable: false, ...withCode, cause: error };
  }
  if (isTimeoutFailure(error)) {
    return { ok: false, failureKind: "timeout", retryable: true, ...withCode, cause: error };
  }
  return { ok: false, failureKind: "body-read", retryable: true, ...withCode, cause: error };
}

function isTimeoutFailure(error: unknown): boolean {
  return failureCauses(error).some(cause =>
    cause.name === "TimeoutError"
    || cause.name === "AbortError"
    || (typeof cause.code === "string" && TIMEOUT_ERROR_CODES.has(cause.code))
    || (typeof cause.message === "string" && /timed? ?out/i.test(cause.message)));
}

function isConnectionFailure(error: unknown): boolean {
  return failureCauses(error).some(cause =>
    (typeof cause.code === "string" && CONNECTION_ERROR_CODES.has(cause.code))
    || (typeof cause.message === "string"
      && /socket hang up|other side closed|ECONNREFUSED|ECONNRESET|fetch failed|terminated/i.test(cause.message)));
}

function readErrorCode(error: unknown): string | undefined {
  const causes = failureCauses(error);
  for (const cause of causes) {
    if (typeof cause.code === "string") return cause.code;
  }
  for (const cause of causes) {
    if (typeof cause.name === "string" && cause.name !== "Error") return cause.name;
  }
  return undefined;
}

function failureCauses(error: unknown): FailureCause[] {
  const causes: FailureCause[] = [];
  if (error !== null && typeof error === "object") causes.push(error as FailureCause);
  let current = (error as { cause?: unknown } | null | undefined)?.cause;
  for (let depth = 0; depth < 5 && current !== null && typeof current === "object"; depth += 1) {
    const cause = current as FailureCause;
    causes.push(cause);
    current = cause.cause;
  }
  return causes;
}

function defaultDelay(delayMs: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, delayMs));
}
