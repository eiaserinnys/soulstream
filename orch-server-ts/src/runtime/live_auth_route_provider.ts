import { createHmac, timingSafeEqual } from "node:crypto";

import { OAuth2Client } from "google-auth-library";

import { type AuthHttpClient, type AuthHttpGetRequest, type AuthJwtHelper, type AuthJwtPayload, type AuthNativeProfile, type AuthNativeVerifier, type AuthHttpPostRequest, type AuthHttpResponse, type AuthTokenResolver, type AuthUserAuthorizer, AUTH_COOKIE_NAME } from "../auth/auth_routes.js";
import { resolveTailscaleIdentity } from "../auth/tailscale_identity.js";
import { resolveEnabledLoginMethods } from "../auth/login_mode.js";
import {
  serviceBearerFailure,
  verifyServiceBearerAuthorization,
} from "../auth/service_bearer.js";
import type { NodeCredentialResolver } from "../node_credentials/types.js";
import {
  extractDashboardJwtCookieToken,
  extractDashboardJwtToken,
  type LiveAuthenticatedUserResolver,
} from "./live_authenticated_user_resolver.js";
import type { LiveConfigProviderBoundary } from "./live_provider_dependencies.js";
import type { DashboardUserRepository } from "./live_dashboard_access_provider.js";

export type LiveAuthHttpClientFetch = (
  input: string,
  init: RequestInit,
) => Promise<Response>;

export type CreateLiveAuthHttpClientOptions = {
  readonly fetch?: LiveAuthHttpClientFetch;
  readonly timeoutMs?: number;
};

export type CreateLiveAuthJwtHelperOptions = {
  readonly configProvider: LiveConfigProviderBoundary;
  readonly resolveUserId?: (email: string) => Promise<string | null>;
  readonly now?: () => Date;
  readonly expiresDays?: number;
};

export type LiveGoogleIdTokenClient = {
  readonly verifyIdToken: (options: {
    readonly idToken: string;
    readonly audience: string | string[];
  }) => Promise<{
    readonly getPayload: () => AuthNativeProfile | undefined;
  }>;
};

export type CreateLiveAuthNativeVerifierOptions = {
  readonly configProvider: LiveConfigProviderBoundary;
  readonly googleClient?: LiveGoogleIdTokenClient;
};

export type CreateLiveAuthTokenResolverOptions = {
  readonly hasOidc?: () => Promise<boolean>;
  readonly configProvider: LiveConfigProviderBoundary;
  readonly jwt?: AuthJwtHelper;
  readonly cookieName?: string;
  readonly resolveDashboardUser?: LiveAuthenticatedUserResolver;
  readonly isNoLoginAllowed?: () => Promise<boolean>;
  /** Node pairing credentials; `null` is explicit outside production composition. */
  readonly nodeCredentials: NodeCredentialResolver | null;
};

export type CreateLiveAuthUserAuthorizerOptions = {
  readonly configProvider: LiveConfigProviderBoundary;
};

const DEFAULT_AUTH_HTTP_TIMEOUT_MS = 5_000;
const JWT_ALGORITHM = "HS256";
const DEFAULT_JWT_EXPIRES_DAYS = 7;
const SECONDS_PER_DAY = 24 * 3600;

export function createLiveAuthHttpClient(
  options: CreateLiveAuthHttpClientOptions = {},
): AuthHttpClient {
  const fetch = options.fetch ?? globalThis.fetch;
  if (typeof fetch !== "function") {
    throw new Error("global fetch is required for live auth HTTP client");
  }
  const timeoutMs = normalizeAuthHttpTimeoutMs(options.timeoutMs);

  return {
    post: (request) => sendAuthPost(fetch, timeoutMs, request),
    get: (request) => sendAuthGet(fetch, timeoutMs, request),
  };
}

export function createLiveAuthJwtHelper(
  options: CreateLiveAuthJwtHelperOptions,
): AuthJwtHelper {
  const now = options.now ?? (() => new Date());
  const expiresDays = options.expiresDays ?? DEFAULT_JWT_EXPIRES_DAYS;
  if (!Number.isFinite(expiresDays)) {
    throw new Error(`JWT expiresDays must be finite: ${expiresDays}`);
  }

  return {
    issueToken: async (user) => {
      const secret = await requireNonEmptyConfigString(
        options.configProvider,
        "jwt_secret",
      );
      const exp = Math.floor(now().getTime() / 1000) +
        Math.floor(expiresDays * SECONDS_PER_DAY);
      const payload: Record<string, unknown> = {
        sub: user.email,
        email: user.email,
        name: user.name ?? "",
        exp,
      };
      if (options.resolveUserId) {
        const uid = await options.resolveUserId(user.email);
        if (!uid) throw new Error("User is missing or disabled");
        payload.uid = uid;
      }
      if (user.picture) payload.picture = user.picture;
      return signJwt(payload, secret);
    },
    verifyToken: async (token) => {
      const secret = await requireNonEmptyConfigString(
        options.configProvider,
        "jwt_secret",
      );
      return verifyJwt(token, secret, Math.floor(now().getTime() / 1000));
    },
  };
}

export function createLiveAuthNativeVerifier(
  options: CreateLiveAuthNativeVerifierOptions,
): AuthNativeVerifier {
  const googleClient = options.googleClient ?? createDefaultGoogleIdTokenClient();
  return async (idToken) => {
    const audience = await requireNonEmptyConfigString(
      options.configProvider,
      "google_ios_client_id",
    );
    const ticket = await googleClient.verifyIdToken({ idToken, audience });
    return ticket.getPayload() ?? {};
  };
}

function createDefaultGoogleIdTokenClient(): LiveGoogleIdTokenClient {
  const client = new OAuth2Client();
  return {
    verifyIdToken: async (options) => {
      const ticket = await client.verifyIdToken(options);
      return {
        getPayload: () => {
          const payload = ticket.getPayload();
          return payload === undefined ? undefined : { ...payload };
        },
      };
    },
  };
}

export function createLiveAuthTokenResolver(
  options: CreateLiveAuthTokenResolverOptions,
): AuthTokenResolver {
  const jwt = options.jwt ?? createLiveAuthJwtHelper({
    configProvider: options.configProvider,
  });
  const cookieName = options.cookieName ?? AUTH_COOKIE_NAME;

  return async (request) => {
    const snapshot = await options.configProvider.getConfig();
    const configuredBearer = optionalConfigString(snapshot, "auth_bearer_token");
    const environment = requiredSnapshotString(snapshot, "environment");
    const googleClientId = requiredSnapshotString(snapshot, "google_client_id");
    const loginMethods = resolveEnabledLoginMethods({
      google_client_id: googleClientId,
      tailscale_auth_enabled: snapshot.tailscale_auth_enabled === true,
      dashboard_admin_password:
        optionalConfigString(snapshot, "dashboard_admin_password") ?? "",
    });
    const loginMode = loginMethods[0]!;
    const oidcEnabled = await options.hasOidc?.() ?? false;

    const bearer = verifyServiceBearer(
      request,
      configuredBearer ?? "",
      environment,
      options.nodeCredentials,
      oidcEnabled || loginMethods.includes("password") || loginMethods.includes("tailscale"),
    );
    if (bearer.ok) {
      if (!oidcEnabled && loginMode === "none" && !configuredBearer && environment.toLowerCase() !== "production" && options.resolveDashboardUser) {
        if (options.isNoLoginAllowed && !await options.isNoLoginAllowed()) return { ok: false, detail: "Authentication required", statusCode: 401 };
        return await options.resolveDashboardUser(request) ? { ok: true } : { ok: false, detail: "Authentication required", statusCode: 401 };
      }
      return { ok: true };
    }

    if (loginMethods.includes("tailscale") && !options.resolveDashboardUser) {
      const login = optionalConfigString(snapshot, "tailscale_allowed_login") ?? "";
      if (resolveTailscaleIdentity(request.headers, login)) return { ok: true };
      if (!loginMethods.includes("password")) return bearer;
    }
    if (oidcEnabled || loginMode !== "none") {
      const payload = options.resolveDashboardUser === undefined
        ? await verifyDashboardToken(request, cookieName, jwt, loginMethods.includes("google"))
        : await options.resolveDashboardUser(request);
      if (payload) return { ok: true };
      if (request.headers.cookie || request.headers["tailscale-user-login"]) {
        return { ok: false, detail: "Authentication required", statusCode: 401 };
      }
    }

    return bearer;
  };
}

async function verifyDashboardToken(
  request: Parameters<AuthTokenResolver>[0],
  cookieName: string,
  jwt: AuthJwtHelper,
  allowBearer: boolean,
): Promise<AuthJwtPayload | null> {
  const dashboardToken = allowBearer
    ? extractDashboardJwtToken(request, cookieName)
    : extractDashboardJwtCookieToken(request, cookieName);
  return dashboardToken ? await jwt.verifyToken(dashboardToken) : null;
}

export function createLiveAuthUserAuthorizer(
  options: CreateLiveAuthUserAuthorizerOptions,
): AuthUserAuthorizer {
  return async (user) => {
    const snapshot = await options.configProvider.getConfig();
    const loginMethods = resolveEnabledLoginMethods({
      google_client_id: optionalConfigString(snapshot, "google_client_id") ?? "",
      dashboard_admin_password:
        optionalConfigString(snapshot, "dashboard_admin_password") ?? "",
    });
    if (!loginMethods.includes("google")) return null;
    const allowedEmail = optionalConfigString(snapshot, "allowed_email")
      ?.trim()
      .toLowerCase();
    if (!allowedEmail) return null;
    const email = user.email.trim().toLowerCase();
    return email === allowedEmail ? null : "no_user";
  };
}

/** Legacy login may issue a session only for an existing active account. */
export function createActiveAuthUserAuthorizer(
  configProvider: LiveConfigProviderBoundary,
  repository: DashboardUserRepository,
): AuthUserAuthorizer {
  const configured = createLiveAuthUserAuthorizer({ configProvider });
  return async user => {
    const snapshot = await configProvider.getConfig();
    const passwordOwner = user.email === "owner@local" && typeof snapshot.dashboard_admin_password === "string" && snapshot.dashboard_admin_password.length > 0;
    const error = passwordOwner ? null : await configured(user);
    if (error) return error;
    const account = await repository.findUserByEmail(user.email);
    return account && !account.disabled ? null : "no_user";
  };
}

async function sendAuthPost(
  fetch: LiveAuthHttpClientFetch,
  timeoutMs: number,
  request: AuthHttpPostRequest,
): Promise<AuthHttpResponse> {
  return sendAuthRequest(fetch, timeoutMs, request.url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(request.data),
  });
}

async function sendAuthGet(
  fetch: LiveAuthHttpClientFetch,
  timeoutMs: number,
  request: AuthHttpGetRequest,
): Promise<AuthHttpResponse> {
  return sendAuthRequest(fetch, timeoutMs, request.url, {
    method: "GET",
    headers: request.headers,
  });
}

async function sendAuthRequest(
  fetch: LiveAuthHttpClientFetch,
  timeoutMs: number,
  url: string,
  init: RequestInit,
): Promise<AuthHttpResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      ...init,
      signal: controller.signal,
    });
    if (response.status !== 200) {
      return {
        statusCode: response.status,
        body: await response.text(),
      };
    }
    return {
      statusCode: response.status,
      body: await response.json(),
    };
  } finally {
    clearTimeout(timer);
  }
}

function normalizeAuthHttpTimeoutMs(timeoutMs: number | undefined): number {
  const resolved = timeoutMs ?? DEFAULT_AUTH_HTTP_TIMEOUT_MS;
  if (!Number.isInteger(resolved) || resolved <= 0) {
    throw new Error(`Auth HTTP timeoutMs must be a positive integer: ${resolved}`);
  }
  return resolved;
}

async function requireNonEmptyConfigString(
  configProvider: LiveConfigProviderBoundary,
  key: string,
): Promise<string> {
  let value: unknown;
  try {
    value = await configProvider.requireConfig(key);
  } catch {
    throw new Error(`${key} is required`);
  }
  if (typeof value !== "string") {
    throw new Error(`${key} must be a string`);
  }
  if (value.length === 0) {
    throw new Error(`${key} must be configured`);
  }
  return value;
}

export function signJwt(payload: Record<string, unknown>, secret: string): string {
  const header = { alg: JWT_ALGORITHM, typ: "JWT" };
  const signingInput = `${base64UrlJson(header)}.${base64UrlJson(payload)}`;
  return `${signingInput}.${hmacSha256(signingInput, secret)}`;
}

function verifyJwt(
  token: string,
  secret: string,
  nowSeconds: number,
): AuthJwtPayload | null {
  const payload = verifySignedJwt(token, secret, nowSeconds);
  if (!payload || Object.hasOwn(payload, "purpose")) return null;
  const email = typeof payload.email === "string" ? payload.email : payload.sub;
  return typeof email === "string" ? { ...payload, email } as AuthJwtPayload : null;
}

export function verifySignedJwt(token: string, secret: string, nowSeconds: number): Record<string, unknown> | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [encodedHeader, encodedPayload, encodedSignature] = parts;
  if (!encodedHeader || !encodedPayload || !encodedSignature) return null;

  const header = decodeJsonRecord(encodedHeader);
  if (header?.alg !== JWT_ALGORITHM) return null;

  const expected = hmacSha256(`${encodedHeader}.${encodedPayload}`, secret);
  if (!constantTimeStringEqual(encodedSignature, expected)) return null;

  const payload = decodeJsonRecord(encodedPayload);
  if (!payload) return null;
  if ("exp" in payload && typeof payload.exp !== "number") return null;
  if (typeof payload.exp === "number" && payload.exp <= nowSeconds) return null;
  return payload;
}

function base64UrlJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

function decodeJsonRecord(value: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

function hmacSha256(input: string, secret: string): string {
  return createHmac("sha256", secret).update(input).digest("base64url");
}

function constantTimeStringEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  if (leftBuffer.length !== rightBuffer.length) return false;
  return timingSafeEqual(leftBuffer, rightBuffer);
}

function verifyServiceBearer(
  request: Parameters<AuthTokenResolver>[0],
  configuredBearer: string,
  environment: string,
  nodeCredentials: NodeCredentialResolver | null,
  rejectDevelopmentBypass: boolean,
): AuthTokenAccessResult {
  const verification = verifyServiceBearerAuthorization(
    request.headers.authorization,
    {
      configuredToken: configuredBearer,
      environment,
      nodeCredentials,
    },
  );
  if (verification.ok && verification.developmentBypass && rejectDevelopmentBypass) {
    return serviceBearerFailure({ ok: false, reason: "missing", statusCode: 401 });
  }
  return verification.ok ? { ok: true } : serviceBearerFailure(verification);
}

type AuthTokenAccessResult = Awaited<ReturnType<AuthTokenResolver>>;

function requiredSnapshotString(
  snapshot: Readonly<Record<string, unknown>>,
  key: string,
): string {
  const value = snapshot[key];
  if (typeof value !== "string") {
    throw new Error(`${key} must be a string`);
  }
  return value;
}

function optionalConfigString(
  snapshot: Readonly<Record<string, unknown>>,
  key: string,
): string | undefined {
  const value = snapshot[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new Error(`${key} must be a string`);
  }
  return value;
}
