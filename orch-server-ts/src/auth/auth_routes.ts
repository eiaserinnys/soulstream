import type { createAuthAudit } from "../audit/auth_audit.js";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import { parseObjectBody } from "../http/route_validation.js";
import type { DashboardLoginMode } from "./login_mode.js";
import { AUTH_COOKIE_NAME, deleteCookie, extractCookieToken, serializeCookie } from "./auth_cookie.js";
import { resolveTailscaleIdentity } from "./tailscale_identity.js";
import { extractBearerToken } from "./service_bearer.js";
import { LOCAL_OWNER_EMAIL, LOCAL_OWNER_NAME } from "./first_login_access.js";
import { directorySettings, type createDirectory } from "./directory.js";
import { registerOidcRoutes, type OidcRouteOptions } from "./oidc_routes.js";
import { requireAdmin, type AdminAccessProvider } from "../admin/admin_access.js";

export { AUTH_COOKIE_NAME } from "./auth_cookie.js";
export const OAUTH_STATE_COOKIE_NAME = "soul_oauth_state";
export const RETURN_TO_COOKIE_NAME = "soul_return_to";
export const DEV_DEFAULT_AVATAR_URL_TEMPLATE =
  "https://api.dicebear.com/7.x/identicon/svg?seed={seed}";

export type AuthRouteConfig = {
  loginMode: DashboardLoginMode;
  loginMethods?: readonly DashboardLoginMode[];
  tailscaleAllowedLogin?: string;
  devModeEnabled: boolean;
  /** SHA-256 hex digest of DASHBOARD_ADMIN_PASSWORD; empty outside password mode. */
  dashboardAdminPasswordSha256: string;
  jwtSecretConfigured: boolean;
  cookieName?: string;
};

function hasLogin(config: AuthRouteConfig, mode: DashboardLoginMode): boolean {
  return (config.loginMethods ?? [config.loginMode]).includes(mode);
}

export type AuthRouteConfigProvider = {
  getConfig: () => AuthRouteConfig | Promise<AuthRouteConfig>;
};

export type AuthTokenAccessResult =
  | { ok: true }
  | { ok: false; detail: string; statusCode?: number };

export type AuthTokenResolver = (
  request: FastifyRequest,
) => AuthTokenAccessResult | Promise<AuthTokenAccessResult>;

export type AuthUserPayload = {
  email: string;
  name?: string;
  picture?: string;
  [key: string]: unknown;
};

export type AuthJwtPayload = {
  sub?: string;
  uid?: string;
  email: string;
  name?: string;
  picture?: string;
  exp?: number;
  [key: string]: unknown;
};

export type AuthJwtHelper = {
  issueToken: (user: AuthUserPayload) => string | Promise<string>;
  verifyToken: (token: string) => AuthJwtPayload | null | Promise<AuthJwtPayload | null>;
};

export type AuthHttpPostRequest = {
  url: string;
  data: Record<string, string>;
};

export type AuthHttpGetRequest = {
  url: string;
  headers: Record<string, string>;
};

export type AuthHttpResponse = {
  statusCode: number;
  body: unknown;
};

export type AuthHttpClient = {
  post: (request: AuthHttpPostRequest) => Promise<AuthHttpResponse>;
  get: (request: AuthHttpGetRequest) => Promise<AuthHttpResponse>;
};

export type AuthUserAuthorizer = (
  user: AuthUserPayload,
) => string | null | undefined | Promise<string | null | undefined>;

export type AuthUserPayloadExtra = (
  payload: AuthJwtPayload,
) => Record<string, unknown> | Promise<Record<string, unknown>>;

export type AuthLocalOwnerEnsurer = () => Promise<void>;

export type AuthNoLoginUserResolver = (
  request: FastifyRequest,
) => Promise<AuthJwtPayload | null>;

export type AuthRouteOptions = {
  audit?: Pick<ReturnType<typeof createAuthAudit>, "success" | "refusal" | "close">
    & Partial<Pick<ReturnType<typeof createAuthAudit>, "recordRefusal" | "recordRead" | "recordSearch">>;
  passwordSettings?: { legacy?: () => Promise<boolean>; enabled(): Promise<boolean>; configured(): Promise<boolean>; set(enabled: boolean, actorEmail: string): Promise<boolean>; admin: AdminAccessProvider; serviceAuthorized(request: FastifyRequest): Promise<boolean> };
  directory?: ReturnType<typeof createDirectory>;
  oidc?: OidcRouteOptions;
  configProvider: AuthRouteConfigProvider;
  resolveTokenAccess: AuthTokenResolver;
  jwt: AuthJwtHelper;
  httpClient: AuthHttpClient;
  generateState?: () => string;
  authorizeUser?: AuthUserAuthorizer;
  userPayloadExtra?: AuthUserPayloadExtra;
  ensureLocalOwner?: AuthLocalOwnerEnsurer;
  resolvePasswordOwnerEmail?: () => Promise<string | null>;
  resolveNoLoginUser?: AuthNoLoginUserResolver;
  resolveAuthenticatedUser?: AuthNoLoginUserResolver;
};

export const authRouteAuthRequirements = {
  "GET /api/auth/token": true,
  "GET /api/auth/config": false,
  "GET /api/auth/oidc/:providerId/start": false,
  "GET /api/auth/oidc/:providerId/callback": false,
  "GET /api/auth/link/oidc/:providerId/start": true,
  "PATCH /api/auth/me/email": true,
  "PATCH /api/auth/me/slack-id": true,
  "PATCH /api/admin/users/:id/email": true,
  "POST /api/auth/oidc/native/exchange": false,
  "GET /api/admin/oidc-clients": true,
  "POST /api/admin/oidc-clients": true,
  "PATCH /api/admin/oidc-clients/:id": true,
  "POST /api/admin/oidc-clients/:id/rotate-secret": true,
  "DELETE /api/admin/oidc-clients/:id": true,
  "GET /api/admin/oidc-providers": true,
  "GET /api/admin/oidc-providers/new": true,
  "POST /api/admin/oidc-providers": true,
  "PATCH /api/admin/oidc-providers/:providerId": true,
  "DELETE /api/admin/oidc-providers/:providerId": true,
  "GET /api/auth/status": false,
  "POST /api/auth/logout": false,
  "POST /api/auth/dev-login": false,
  "POST /api/auth/ldap-login": false,
  "GET /api/admin/auth/directory": true,
  "PUT /api/admin/auth/directory": true,
  "POST /api/auth/password-login": false,
  "GET /api/admin/auth/password-login": true,
  "PUT /api/admin/auth/password-login": true,
  "GET /api/internal/auth/password-status": true,
} as const;

export function registerAuthRoutes(app: FastifyInstance, options: AuthRouteOptions): void {
  if (options.passwordSettings) {
    const settings = options.passwordSettings;
    const directory = options.directory;
    if (directory) {
      app.get("/api/admin/auth/directory", async (request,reply) => {
        if (!await requireAdmin(request,reply,settings.admin)) return reply;
        return directory.read();
      });
      app.put("/api/admin/auth/directory", async (request,reply) => {
        const actor = await requireAdmin(request,reply,settings.admin);
        if (!actor) return reply;
        const parsed = directorySettings.safeParse(request.body);
        if (!parsed.success) return routeError(reply,400,"Invalid directory settings");
        const current = await directory.config();
        if (current.enabled && !await settings.enabled() && Object.entries(current).some(([k,v]) => parsed.data.config[k as keyof typeof current] !== v))
          return routeError(reply,409,"Enable password login before changing LDAP settings");
        await directory.save(parsed.data, actor);
        return directory.read();
      });
    }
    app.get("/api/internal/auth/password-status", async (request, reply) => {
      if (!await settings.serviceAuthorized(request)) return reply.code(401).send({ detail: "Authentication required" });
      return { password_login_enabled: await settings.enabled() };
    });
    app.get("/api/admin/auth/password-login", async (request, reply) => {
      if (!await requireAdmin(request, reply, settings.admin)) return reply;
      return { legacyServiceAccess: await settings.legacy?.(), password_login_enabled: await settings.enabled(), password_configured: await settings.configured() };
    });
    app.put("/api/admin/auth/password-login", async (request, reply) => {
      const actor = await requireAdmin(request, reply, settings.admin);
      if (!actor) return reply;
      const body = parseObjectBody(request.body);
      if (!body.ok || typeof body.value.password_login_enabled !== "boolean") return reply.code(400).send({ detail: "Expected password_login_enabled" });
      if (body.value.password_login_enabled && !await settings.configured()) return reply.code(409).send({ detail: "Set DASHBOARD_ADMIN_PASSWORD to use password login.", code: "password_not_configured" });
      if (!await settings.set(body.value.password_login_enabled, actor)) return reply.code(409).send({ detail: "먼저 외부 로그인으로 로그인해 주세요" });
      return { password_login_enabled: await settings.enabled() };
    });
  }
  if (options.audit) app.addHook("onClose", async () => options.audit?.close());
  if (options.oidc) registerOidcRoutes(app, { ...options.oidc, audit: options.audit });
  app.get("/api/auth/token", async (request, reply) => {
    const access = await options.resolveTokenAccess(request);
    if (!access.ok) {
      return routeError(reply, access.statusCode ?? 401, access.detail);
    }
    const authConfig = await options.configProvider.getConfig();
    const token = (hasLogin(authConfig, "password") || options.oidc ? extractCookieToken(request, cookieName(authConfig)) : undefined)
      ?? extractBearerToken(request.headers.authorization);
    if (!token) return routeError(reply, 401, "No auth token in session");
    return { token };
  });

  app.get("/api/auth/config", async () => {
    const authConfig = await options.configProvider.getConfig();
    const ldapLoginEnabled = (await options.directory?.config())?.enabled ?? false;
    const providers = (await options.oidc?.providers.list() ?? []).filter(provider => provider.enabled).map(({ id, name }) => ({ id, name }));
    return {
      ...(ldapLoginEnabled ? {ldapLoginEnabled:true} : {}),
      authEnabled: ldapLoginEnabled || providers.length > 0 || !hasLogin(authConfig, "none"),
      devModeEnabled: authConfig.devModeEnabled,
      passwordLoginEnabled: hasLogin(authConfig, "password") && (await options.passwordSettings?.enabled() ?? true),
      oidcProviders: providers,
      ...(hasLogin(authConfig, "tailscale") ? { tailscaleAuthEnabled: true } : {}),
    };
  });

  app.get("/api/auth/status", async (request) => {
    const authConfig = await options.configProvider.getConfig();
    const oidcEnabled = (await options.directory?.config())?.enabled || (await options.oidc?.providers.list() ?? []).some(provider => provider.enabled);
    if (hasLogin(authConfig, "none") && !oidcEnabled) {
      if (!authConfig.devModeEnabled) return { authenticated: false, user: null };
      const defaultUser = await options.resolveNoLoginUser?.(request);
      if (!defaultUser) return { authenticated: options.resolveNoLoginUser === undefined, user: null };
      const payloadExtra = await options.userPayloadExtra?.(defaultUser);
      return {
        authenticated: true,
        user: {
          email: defaultUser.email,
          name: defaultUser.name,
          picture: defaultUser.picture ?? "",
          ...(payloadExtra ?? {}),
        },
      };
    }

    if (hasLogin(authConfig, "tailscale") && (!(hasLogin(authConfig, "password") || oidcEnabled) || (!extractCookieToken(request, cookieName(authConfig)) && !extractBearerToken(request.headers.authorization)))) {
      const email = options.resolveAuthenticatedUser ? (await options.resolveAuthenticatedUser(request))?.email : resolveTailscaleIdentity(request.headers, authConfig.tailscaleAllowedLogin ?? "");
      if (!email) return { authenticated: false, user: null };
      const payload = { email, name: email };
      const payloadExtra = await options.userPayloadExtra?.(payload);
      return { authenticated: true, user: { email, name: email, picture: "", ...(payloadExtra ?? {}) } };
    }

    // Native clients use the same signed dashboard JWT as the cookie flow, but
    // carry it as a bearer token. Service bearer tokens fail jwt.verifyToken and
    // never gain a dashboard/admin identity. The bearer carrier belongs to the
    // OIDC login uses the same signed dashboard JWT as the cookie flow.
    const cookieToken = extractCookieToken(request, cookieName(authConfig));
    const bearerToken = extractBearerToken(request.headers.authorization);
    let payload = cookieToken
      ? await options.jwt.verifyToken(cookieToken)
      : null;
    if (!payload && oidcEnabled && bearerToken && bearerToken !== cookieToken) {
      payload = await options.jwt.verifyToken(bearerToken);
    }
    if (options.resolveAuthenticatedUser) payload = await options.resolveAuthenticatedUser(request);
    if (!payload) return { authenticated: false, user: null };

    const payloadExtra = await options.userPayloadExtra?.(payload);
    return {
      authenticated: true,
      user: {
        email: payload.email,
        name: payload.name ?? "",
        picture: payload.picture ?? "",
        ...(payloadExtra ?? {}),
      },
    };
  });

  app.post("/api/auth/logout", async (request, reply) => {
    if (options.audit) {
      try {
        const user = await options.resolveAuthenticatedUser?.(request);
        if (user) await options.audit.success("auth.sign_out", user.email);
      } catch (error) {
        request.log.error({ err: error }, "Could not record sign-out audit event");
      }
    }
    const authConfig = await options.configProvider.getConfig();
    return reply
      .header("set-cookie", deleteCookie(cookieName(authConfig)))
      .send({ success: true });
  });

  app.post("/api/auth/dev-login", async (request, reply) => {
    const authConfig = await options.configProvider.getConfig();
    if (!authConfig.devModeEnabled) {
      return routeError(reply, 403, "Dev login not available");
    }
    if (!authConfig.jwtSecretConfigured) {
      return routeError(reply, 500, "JWT_SECRET not configured");
    }
    const body = parseObjectBody(request.body);
    if (!body.ok) return routeError(reply, 400, body.message);
    const email = normalizeOptionalString(body.value.email);
    if (!email) return routeError(reply, 400, "Email is required");

    const name = normalizeOptionalString(body.value.name) ?? "Developer";
    const picture = normalizeOptionalString(body.value.picture)
      ?? devDefaultAvatarUrl(email);
    const user = { email, name, picture };
    const authError = await authorizeUser(options, user);
    if (authError) return routeError(reply, 403, authError);

    const token = await options.jwt.issueToken(user);
    return reply
      .header(
        "set-cookie",
        serializeCookie(cookieName(authConfig), token, {
          httpOnly: true,
          sameSite: "Lax",
          maxAge: 7 * 24 * 3600,
        }),
      )
      .send({ success: true });
  });

  app.post("/api/auth/ldap-login", async (request,reply) => {
    const directory = options.directory;
    if (!directory || !(await directory.config()).enabled) return routeError(reply,404,"LDAP unavailable");
    const config = await options.configProvider.getConfig();
    if (!config.jwtSecretConfigured) return routeError(reply, 500, "JWT_SECRET not configured");
    const body = parseObjectBody(request.body);
    if (!body.ok || typeof body.value.username !== "string" || typeof body.value.password !== "string")
      return routeError(reply,400,"Credentials required");
    const invitation = body.value.invitation;
    if (invitation !== undefined && typeof invitation !== "string") return routeError(reply,400,"Invalid invitation");
    const email = await directory.login(body.value.username,body.value.password,invitation);
    if (!email) {
      options.audit?.refusal("auth.sign_in.ldap", body.value.username);
      return routeError(reply,401,"Directory login failed");
    }
    const user = { email, name:"", picture:"" };
    const error = await authorizeUser(options,user);
    if (error) {
      options.audit?.refusal("auth.sign_in.ldap", body.value.username);
      return routeError(reply,403,error);
    }
    const token = await options.jwt.issueToken(user);
    return reply.header("set-cookie",serializeCookie(cookieName(config),token,{
      httpOnly:true,sameSite:"Lax",maxAge:7*24*3600,
    })).send({success:true});
  });

  app.post("/api/auth/password-login", async (request, reply) => {
    const authConfig = await options.configProvider.getConfig();
    if (!hasLogin(authConfig, "password") || !(await options.passwordSettings?.enabled() ?? true)) {
      return routeError(reply, 404, "Password login not available");
    }
    if (!authConfig.jwtSecretConfigured) {
      return routeError(reply, 500, "JWT_SECRET not configured");
    }
    const body = parseObjectBody(request.body);
    if (!body.ok) return routeError(reply, 400, body.message);
    const password = body.value.password;
    if (typeof password !== "string" || password.length === 0) {
      return routeError(reply, 400, "Password is required");
    }
    if (!passwordMatches(password, authConfig.dashboardAdminPasswordSha256)) {
      options.audit?.refusal("auth.sign_in.password", typeof body.value.email === "string" ? body.value.email : LOCAL_OWNER_EMAIL);
      return reply.code(401).send({ detail: "비밀번호가 맞지 않습니다", code: "invalid_password" });
    }

    await options.ensureLocalOwner?.();
    const email = options.resolvePasswordOwnerEmail ? await options.resolvePasswordOwnerEmail() : LOCAL_OWNER_EMAIL;
    if (!email) return routeError(reply, 403, "no_user");
    const user = { email, name: LOCAL_OWNER_NAME, picture: "" };
    const authError = await authorizeUser(options, user);
    if (authError) return routeError(reply, 403, authError);
    const token = await options.jwt.issueToken(user);
    await options.audit?.success("auth.sign_in.password", email);
    return reply
      .header(
        "set-cookie",
        serializeCookie(cookieName(authConfig), token, {
          httpOnly: true,
          sameSite: "Lax",
          maxAge: 7 * 24 * 3600,
        }),
      )
      .send({ success: true });
  });
}

async function authorizeUser(
  options: AuthRouteOptions,
  user: AuthUserPayload,
): Promise<string | null> {
  const result = await options.authorizeUser?.(user);
  return result ? String(result) : null;
}

function cookieName(config: AuthRouteConfig): string {
  return config.cookieName ?? AUTH_COOKIE_NAME;
}

function routeError(reply: FastifyReply, statusCode: number, detail: string): FastifyReply {
  return reply.code(statusCode).send({ detail });
}

function normalizeOptionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function passwordMatches(password: string, configuredDigestHex: string): boolean {
  if (configuredDigestHex.length === 0) return false;
  const provided = createHash("sha256").update(password, "utf8").digest();
  const configured = Buffer.from(configuredDigestHex, "hex");
  if (configured.length !== provided.length) return false;
  return timingSafeEqual(provided, configured);
}

function devDefaultAvatarUrl(email: string): string {
  return DEV_DEFAULT_AVATAR_URL_TEMPLATE.replace("{seed}", encodeURIComponent(email));
}

type DesktopAuth = Pick<AuthRouteOptions, "configProvider" | "jwt" | "authorizeUser">;

/** Only orch writes the dashboard session. A ticket leaves the map before any await. */
export function registerDesktopHandoff(
  app: FastifyInstance,
  auth: DesktopAuth,
  consumeAccess: (token: string) => Promise<AuthUserPayload | undefined>,
): void {
  const tickets = new Map<string, { user: AuthUserPayload; expires: number }>();
  app.post("/api/oauth/desktop/ticket", async (request, reply) => {
    reply.header("cache-control", "no-store");
    const bearer = extractBearerToken(request.headers.authorization);
    const user = bearer && await consumeAccess(bearer);
    if (!user) return reply.code(401).send();
    if (await auth.authorizeUser?.(user)) return reply.code(403).send();
    const ticket = randomBytes(32).toString("base64url");
    tickets.set(ticket, { user, expires: Date.now() + 60_000 });
    setTimeout(() => tickets.delete(ticket), 60_000).unref();
    return { ticket };
  });
  app.get<{ Querystring: { ticket?: string } }>("/api/oauth/desktop/redeem", async (request, reply) => {
    reply.header("cache-control", "no-store").header("referrer-policy", "no-referrer");
    if (request.headers["sec-fetch-site"] === "cross-site") return reply.code(403).send();
    const ticket = request.query.ticket;
    const entry = ticket && tickets.get(ticket);
    if (!entry) return reply.code(401).send();
    tickets.delete(ticket);
    if (entry.expires <= Date.now()) return reply.code(401).send();
    if (await auth.authorizeUser?.(entry.user)) return reply.code(403).send();
    const config = await auth.configProvider.getConfig();
    const token = await auth.jwt.issueToken(entry.user);
    return reply.header("set-cookie", serializeCookie(cookieName(config), token, {
      httpOnly: true, sameSite: "Lax", maxAge: 7 * 24 * 3600, secure: request.protocol === "https",
    })).redirect("/");
  });
}
