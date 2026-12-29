import { promisify } from "node:util";
import { createHash, generateKeyPair, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import middie from "@fastify/middie";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { errors, Provider, type Configuration } from "oidc-provider";
import { AUTH_COOKIE_NAME, registerDesktopHandoff, type AuthRouteOptions } from "../auth/auth_routes.js";
import { deleteCookie } from "../auth/auth_cookie.js";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import { oauthAdapter } from "./oauth_adapter.js";
import { registerConnectedAppsRoutes } from "./connected_apps_routes.js";
import { findOAuthUser, mcpOAuthScope, oauthScopes, persistOAuthProfile } from "./oauth_access.js";

const oidcSessionCookie = "_session";
const desktopId = "soul-desktop";
const desktopName = "Soulstream Desktop";
const identityScopes = ["openid", "profile", "email"];
const scopeSet = new Set<string>([mcpOAuthScope, ...oauthScopes]);
export const oauthRouteAuthRequirements = {
  "GET /.well-known/openid-configuration": false,
  "GET /api/oauth/userinfo": false,
  "POST /api/oauth/userinfo": false,
  "GET /.well-known/oauth-authorization-server": false,
  "GET /.well-known/oauth-protected-resource": false,
  "POST /api/oauth/desktop/ticket": false,
  "GET /api/oauth/desktop/redeem": false,
  "POST /api/oauth/register": false,
  "GET /api/oauth/authorize": false,
  "GET /api/oauth/authorize/{uid}": false,
  "GET /api/oauth/interaction/{uid}": false,
  "POST /api/oauth/interaction/{uid}": false,
  "POST /api/oauth/token": false,
  "GET /api/oauth/admins": false,
  "POST /api/audit/ingest": false,
  "POST /api/oauth/revoke": false,
  "GET /api/oauth/jwks": false,
} as const;

type Interaction = (provider: Provider, req: IncomingMessage, res: ServerResponse) => Promise<void>;
export type OAuthRouteOptions = {
  issuer: string;
  mcpResource?: string;
  sql: SqlClient;
  jwks?: NonNullable<Configuration["jwks"]>;
  cookieKeys?: string[];
  interaction?: Interaction;
  resolveDashboardPerson?: (request: FastifyRequest) => Promise<{ id: string } | null>;
  dashboardAuth?: Pick<AuthRouteOptions, "configProvider" | "jwt" | "authorizeUser">;
};

function validateClient(_ctx: unknown, _key: string, _value: unknown, metadata: Record<string, unknown>) {
  if (_ctx === undefined && metadata.soulstream_client_kind === "admin_web") {
    if (metadata.application_type !== "web" ||
        !["client_secret_basic", "client_secret_post"].includes(String(metadata.token_endpoint_auth_method)) ||
        !Array.isArray(metadata.redirect_uris) || !metadata.redirect_uris.length ||
        !metadata.redirect_uris.every(uri => typeof uri === "string" && uri.startsWith("https://") && !uri.includes("*")) ||
        ![identityScopes.join(" "), [...identityScopes, mcpOAuthScope].join(" ")].includes(String(metadata.scope))) {
      throw new errors.InvalidClientMetadata("invalid registered web client");
    }
    return;
  }
  if (metadata.soulstream_client_kind !== undefined || metadata.soulstream_first_party !== undefined ||
      !Array.isArray(metadata.grant_types) ||
      metadata.grant_types.some(type => !["authorization_code", "refresh_token"].includes(type))) {
    throw new errors.InvalidClientMetadata("unsupported client metadata or grant");
  }
  if (metadata.application_type !== "native" || metadata.token_endpoint_auth_method !== "none") {
    throw new errors.InvalidClientMetadata("only public native clients are supported");
  }
  if (!Array.isArray(metadata.redirect_uris) || !metadata.redirect_uris.length ||
      !metadata.redirect_uris.every(loopbackCallback)) {
    throw new errors.InvalidClientMetadata("redirect URIs must be HTTP loopback callback URLs");
  }
  if (metadata.sector_identifier_uri || metadata.jwks_uri) {
    throw new errors.InvalidClientMetadata("remote client metadata is not supported");
  }
  if (metadata.client_id === desktopId && metadata.scope === "desktop") return;
  if (metadata.scope === undefined) metadata.scope = [...oauthScopes, mcpOAuthScope].join(" ");
  if (typeof metadata.scope !== "string" || metadata.scope.split(" ").some(scope => !scopeSet.has(scope))) {
    throw new errors.InvalidClientMetadata("unsupported scope");
  }
}
function loopbackCallback(value: unknown): boolean {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return /^http:\/\/(?:127\.0\.0\.1|\[::1\]|localhost)(?::\d+)?(?:\/|$)/.test(value) &&
      url.protocol === "http:" && !/[?#\\]/.test(value);
  } catch { return false; }
}

export function registerOAuthRoutes(app: FastifyInstance, options: OAuthRouteOptions): void {
  registerConnectedAppsRoutes(app, options.sql, options.mcpResource, options.resolveDashboardPerson);
  let getProvider: Awaited<ReturnType<typeof createProvider>>;
  if (options.dashboardAuth) {
    app.addHook("onSend", async (request, reply, payload) => {
      if (request.method !== "POST" || request.routeOptions.url !== "/api/auth/logout" ||
          reply.statusCode !== 200 || !parseCookies(request.headers.cookie)[oidcSessionCookie]) return payload;

      const provider = await getProvider();
      const session = await provider.Session.get(provider.createContext(request.raw, reply.raw));
      if (session.accountId) await session.destroy();
      reply.header("set-cookie", [
        deleteCookie(oidcSessionCookie),
        deleteCookie(oidcSessionCookie + ".sig"),
      ]);
      return payload;
    });
  }
  app.register(async scoped => {
    getProvider = await createProvider(options);
    if (options.dashboardAuth) {
      registerDesktopHandoff(scoped, options.dashboardAuth, async token => {
        const rows = await options.sql<{ account_id: string }[]>`
          DELETE FROM oauth_entities WHERE kind = 'AccessToken' AND id = ${token}
            AND payload->>'clientId' = ${desktopId} AND payload->>'scope' = 'desktop'
            AND expires_at > now() AND consumed_at IS NULL
          RETURNING payload->>'accountId' AS account_id
        `;
        const id = rows[0]?.account_id;
        const email = id && (await findOAuthUser(options.sql, id))?.email;
        if (!email) return undefined;
        const profile = await oauthAdapter(options.sql)("OAuthProfile").find(email.trim().toLowerCase());
        return { email, name: typeof profile?.name === "string" ? profile.name : email,
          picture: typeof profile?.picture === "string" ? profile.picture : "" };
      });
    }
    await scoped.register(middie);
    scoped.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string" }, (_request, body, done) => {
      done(null, Object.fromEntries(new URLSearchParams(body.toString())));
    });
    scoped.use((req, res, next) => {
      const path = (req.url ?? "").split("?", 1)[0]!;
      if (path === "/.well-known/openid-configuration" || path === "/api/oauth/userinfo" ||
          path === "/.well-known/oauth-authorization-server" ||
          path === "/api/oauth/register" || path === "/api/oauth/token" ||
          path === "/api/oauth/revoke" || path === "/api/oauth/jwks" ||
          path === "/api/oauth/authorize" || path.startsWith("/api/oauth/authorize/")) {
        void getProvider().then(provider => provider.callback()(req, res)).catch(() => {
          res.statusCode = 500; res.end("OAuth server unavailable");
        });
        return;
      }
      next();
    });
    const handled = async () => ({ detail: "OAuth handler unavailable" });
    scoped.get("/.well-known/openid-configuration", handled);
    scoped.get("/api/oauth/userinfo", handled);
    scoped.post("/api/oauth/userinfo", handled);
    scoped.get("/.well-known/oauth-authorization-server", handled);
    scoped.get("/.well-known/oauth-protected-resource", async () => ({ resource: options.issuer, authorization_servers: [options.issuer], scopes_supported: oauthScopes, bearer_methods_supported: ["header"] }));
    scoped.post("/api/oauth/register", handled);
    scoped.get("/api/oauth/authorize", handled);
    scoped.get("/api/oauth/authorize/:uid", handled);
    scoped.post("/api/oauth/token", handled);
    scoped.get("/api/oauth/admins", async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      const deny = () => reply.code(401).header("WWW-Authenticate", 'Basic realm="Admin directory"').send();
      const encoded = /^Basic +([A-Za-z0-9+/]+={0,2})$/i.exec(request.headers.authorization ?? "")?.[1];
      if (!encoded) return deny();
      const credentials = Buffer.from(encoded, "base64").toString("utf8");
      const separator = credentials.indexOf(":");
      if (separator < 1) return deny();
      const [client] = await options.sql<{ client_secret: string }[]>`
        SELECT client_secret FROM oidc_clients
        WHERE client_id = ${credentials.slice(0, separator)} AND enabled AND allow_admin_directory`;
      if (!client) return deny();
      const supplied = Buffer.from(credentials.slice(separator + 1));
      const expected = Buffer.from(client.client_secret);
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return deny();
      const admins = await options.sql`
        SELECT id AS uid, display_name AS name, slack_id FROM users WHERE is_admin AND NOT disabled ORDER BY id`;
      return { admins };
    });
    scoped.post("/api/oauth/revoke", handled);
    scoped.get("/api/oauth/jwks", handled);
    scoped.route<{ Params: { uid: string } }>({ method: ["GET", "POST"], url: "/api/oauth/interaction/:uid", handler: async (request, reply) => {
      if (!options.interaction && !options.dashboardAuth) return reply.code(501).send({ detail: "OAuth interaction is not available" });
      const provider = await getProvider();
      if (options.interaction) {
        reply.hijack();
        await options.interaction(provider, request.raw, reply.raw);
        return;
      }
      if (request.method === "GET") {
        await handleDashboardInteractionGet(provider, request, reply, options);
      } else {
        await handleDashboardInteractionPost(provider, request, reply, options);
      }
    } });
  });
}

type DashboardInteractionDetails = {
  readonly params: Record<string, unknown>;
  readonly prompt: { readonly name: string };
  readonly session?: { readonly accountId?: string };
};

type InteractionConsentView = {
  readonly email: string;
  readonly clientName: string;
  readonly permissions: string;
  readonly csrf: string;
};

async function handleDashboardInteractionGet(
  provider: Provider,
  request: FastifyRequest<{ Params: { uid: string } }>,
  reply: FastifyReply,
  options: OAuthRouteOptions,
): Promise<void> {
  const dashboardAuth = options.dashboardAuth;
  if (!dashboardAuth) return void reply.code(501).send({ detail: "OAuth interaction is not available" });
  const principal = await dashboardPrincipal(request.headers.cookie, options);
  if (!principal) {
    const returnTo = `/api/oauth/interaction/${encodeURIComponent(request.params.uid)}`;
    return void reply.redirect(`/?return_to=${encodeURIComponent(returnTo)}`);
  }
  if (await dashboardAuth.authorizeUser?.({ email: principal.email, name: principal.name ?? "", picture: principal.picture ?? "" })) {
    return void finishOAuthAccessDenied(provider, request, reply);
  }
  await persistOAuthProfile(options.sql, principal);

  const details = await provider.interactionDetails(request.raw, reply.raw) as DashboardInteractionDetails;
  if (details.prompt.name === "login") {
    reply.hijack();
    await finishOAuthInteraction(provider, request.raw, reply.raw, principal.id);
    return;
  }
  if (details.prompt.name !== "consent" || details.session?.accountId !== principal.id) {
    return void finishOAuthAccessDenied(provider, request, reply);
  }

  const view = await interactionConsentView(options, details, principal.email);
  if (headerValue(request.headers.accept)?.includes("application/json")) {
    const csrfCookie = serializeInteractionCsrfCookie(request, request.params.uid, view.csrf);
    return void reply.header("set-cookie", csrfCookie).send(view);
  }
  return void reply.redirect(`/oauth/consent?interaction=${encodeURIComponent(request.params.uid)}`);
}

async function handleDashboardInteractionPost(
  provider: Provider,
  request: FastifyRequest<{ Params: { uid: string } }>,
  reply: FastifyReply,
  options: OAuthRouteOptions,
): Promise<void> {
  const dashboardAuth = options.dashboardAuth;
  if (!dashboardAuth) return void reply.code(501).send({ detail: "OAuth interaction is not available" });
  const form = parseOAuthInteractionFormBody(request.body);
  const csrf = typeof form.csrf === "string" ? form.csrf : "";
  const cookie = readInteractionCsrfCookie(request, request.params.uid);
  if (!cookie || !constantTimeStringEqual(csrf, cookie)) {
    return void reply.code(403).send({ detail: "Invalid CSRF token" });
  }

  const principal = await dashboardPrincipal(request.headers.cookie, options);
  if (!principal || await dashboardAuth.authorizeUser?.({ email: principal.email, name: principal.name ?? "", picture: principal.picture ?? "" })) {
    return void finishOAuthAccessDenied(provider, request, reply);
  }
  await persistOAuthProfile(options.sql, principal);
  const details = await provider.interactionDetails(request.raw, reply.raw) as DashboardInteractionDetails;
  if (details.prompt.name !== "consent" || details.session?.accountId !== principal.id) {
    return void finishOAuthAccessDenied(provider, request, reply);
  }
  const action = form.action;
  if (action !== "allow" && action !== "cancel") return void reply.code(400).send({ detail: "Invalid consent action" });

  reply.hijack();
  if (action === "cancel") {
    await provider.interactionFinished(request.raw, reply.raw, { error: "access_denied" }, { mergeWithLastSubmission: false });
    return;
  }
  await finishOAuthInteraction(provider, request.raw, reply.raw, principal.id);
}

async function dashboardPrincipal(
  cookieHeader: string | undefined,
  options: OAuthRouteOptions,
): Promise<{ id: string; email: string; name?: string; picture?: string } | null> {
  const dashboardAuth = options.dashboardAuth;
  if (!dashboardAuth) return null;
  const authConfig = await dashboardAuth.configProvider.getConfig();
  const cookieName = authConfig.cookieName ?? AUTH_COOKIE_NAME;
  const token = parseCookies(cookieHeader)[cookieName];
  if (!token) return null;
  const payload = await dashboardAuth.jwt.verifyToken(token);
  if (!payload?.email) return null;
  const user = payload.uid
    ? await findOAuthUser(options.sql, payload.uid)
    : (await options.sql<{ id: string; email: string }[]>`
        SELECT id, email FROM users WHERE email = ${payload.email.trim().toLowerCase()} AND NOT disabled
      `)[0];
  return user ? { ...user, name: payload.name, picture: payload.picture } : null;
}

async function interactionConsentView(
  options: OAuthRouteOptions,
  details: DashboardInteractionDetails,
  email: string,
): Promise<InteractionConsentView> {
  const clientId = typeof details.params.client_id === "string" ? details.params.client_id : "";
  const client = clientId === desktopId ? { client_name: desktopName } : await oauthAdapter(options.sql)("Client").find(clientId) as { client_name?: unknown } | undefined;
  if (typeof client?.client_name !== "string" || client.client_name.length === 0) {
    throw new Error("OAuth client name is unavailable");
  }
  const requestedScopes = typeof details.params.scope === "string" ? details.params.scope.split(" ") : [];
  const permissions = [
    ...(requestedScopes.includes(mcpOAuthScope) ? ["접근할 수 있는 폴더에서 이 계정으로 Soulstream MCP 도구 사용"] : []),
    ...(requestedScopes.includes("openid") ? ["사용자 ID와 관리자 여부"] : []),
    ...(requestedScopes.includes("profile") ? ["표시 이름"] : []),
    ...(requestedScopes.includes("email") ? ["이메일 주소"] : []),
    ...(clientId === desktopId ? ["Desktop dashboard sign-in"] : []),
    ...(requestedScopes.includes("conversations") ? ["작업 대화"] : []),
    ...(requestedScopes.includes("cards:read") || requestedScopes.includes("folders:read") ? ["카드와 폴더 읽기"] : []),
    ...(requestedScopes.includes("folders:write") ? ["폴더 만들기와 변경"] : []),
    ...(requestedScopes.includes("sessions:write") ? ["세션 만들기와 변경"] : []),
    ...(requestedScopes.includes("agents:read") ? ["에이전트와 모델 정보 읽기"] : []),
    ...(requestedScopes.includes("usage:read") ? ["사용량 읽기"] : []),
  ].join(", ");
  const csrf = randomBytes(32).toString("base64url");
  return { email, clientName: client.client_name, permissions, csrf };
}

async function finishOAuthAccessDenied(
  provider: Provider,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  reply.hijack();
  await provider.interactionFinished(request.raw, reply.raw, { error: "access_denied" }, { mergeWithLastSubmission: false });
}

function serializeInteractionCsrfCookie(
  request: FastifyRequest,
  uid: string,
  value: string,
): string {
  const name = interactionCsrfCookieName(uid);
  const parts = [`${name}=${value}`, "Path=/api/oauth/interaction", "HttpOnly", "SameSite=Lax"];
  if (request.protocol === "https" || headerValue(request.headers["x-forwarded-proto"]) === "https") parts.push("Secure");
  parts.push("Max-Age=600");
  return parts.join("; ");
}

function interactionCsrfCookieName(uid: string): string {
  return `soul_oauth_csrf_${createHash("sha256").update(uid).digest("hex").slice(0, 16)}`;
}

function readInteractionCsrfCookie(request: FastifyRequest, uid: string): string | undefined {
  return parseCookies(request.headers.cookie)[interactionCsrfCookieName(uid)];
}

export function parseOAuthInteractionFormBody(body: unknown): Record<string, unknown> {
  if (typeof body === "object" && body !== null && !Array.isArray(body) && !Buffer.isBuffer(body)) {
    return body as Record<string, unknown>;
  }
  if (typeof body === "string" || Buffer.isBuffer(body)) {
    return Object.fromEntries(new URLSearchParams(body.toString()));
  }
  return {};
}

function constantTimeStringEqual(left: string, right: string): boolean {
  const leftHash = createHash("sha256").update(left).digest();
  const rightHash = createHash("sha256").update(right).digest();
  return timingSafeEqual(leftHash, rightHash);
}

function parseCookies(header: string | string[] | undefined): Record<string, string> {
  const cookieHeader = Array.isArray(header) ? header.join("; ") : header;
  const result: Record<string, string> = {};
  for (const part of cookieHeader?.split(";") ?? []) {
    const index = part.indexOf("=");
    if (index > 0) result[part.slice(0, index).trim()] = part.slice(index + 1).trim();
  }
  return result;
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

async function createProvider(options: OAuthRouteOptions): Promise<() => Promise<Provider>> {
  // Bearer and desktop requests can arrive before the first provider endpoint is hit.
  const accountKinds = ["AccessToken", "RefreshToken", "AuthorizationCode", "Grant", "Session"];
  const interactionPaths = [
    ["session", "accountId"],
    ["lastSubmission", "login", "accountId"],
    ["result", "login", "accountId"],
  ];
  await options.sql.begin(async tx => {
    for (const { kinds, path } of [
      { kinds: accountKinds, path: ["accountId"] },
      ...interactionPaths.map(path => ({ kinds: ["Interaction"], path })),
    ]) {
      await tx`
        WITH accounts AS (
          SELECT lower(email) AS email, min(id::text) AS id
          FROM users GROUP BY lower(email) HAVING count(*) = 1
        )
        UPDATE oauth_entities AS e
        SET payload = jsonb_set(e.payload, ${path}::text[], to_jsonb(u.id))
        FROM accounts AS u
        WHERE e.kind = ANY(${kinds}::text[])
          AND lower(e.payload #>> ${path}::text[]) = u.email
      `;
    }
    // UUIDs contain no @. Discard residual email identities before a later
    // startup can associate them with a newly registered user.
    await tx`
      DELETE FROM oauth_entities
      WHERE (kind = ANY(${accountKinds}::text[]) AND payload->>'accountId' LIKE '%@%')
        OR (kind = 'Interaction' AND (
          payload#>>'{session,accountId}' LIKE '%@%'
          OR payload#>>'{lastSubmission,login,accountId}' LIKE '%@%'
          OR payload#>>'{result,login,accountId}' LIKE '%@%'
        ))
    `;
  });
  // Keep signing-key creation lazy and retryable as before.
  let pending: Promise<Provider> | undefined;
  return () => pending ??= initializeProvider(options).catch(error => {
    pending = undefined;
    throw error;
  });
}

async function initializeProvider(options: OAuthRouteOptions): Promise<Provider> {
  const secrets = options.jwks && options.cookieKeys
    ? { jwks: options.jwks, cookieKeys: options.cookieKeys }
    : await getOrCreateOAuthKeys(options.sql);
  const provider = new Provider(options.issuer, {
    adapter: oauthAdapter(options.sql, options.mcpResource),
    jwks: secrets.jwks,
    cookies: { keys: secrets.cookieKeys, names: { session: oidcSessionCookie } },
    clients: [{
      client_id: desktopId, client_name: desktopName, application_type: "native",
      token_endpoint_auth_method: "none", redirect_uris: ["http://127.0.0.1/callback"],
      grant_types: ["authorization_code"], response_types: ["code"], scope: "desktop",
    }],
    scopes: [...oauthScopes, mcpOAuthScope, "desktop", ...identityScopes],
    clientAuthMethods: ["none", "client_secret_basic", "client_secret_post"],
    claims: { openid: ["sub", "uid", "is_admin"], profile: ["name"], email: ["email"] },
    conformIdTokenClaims: false,
    async loadExistingGrant(ctx) {
      const { client, session, result } = ctx.oidc;
      if (!client || !session) return undefined;
      const grantId = result?.consent?.grantId || session.grantIdFor(client.clientId);
      const existing = grantId && await ctx.oidc.provider.Grant.find(grantId);
      if (existing) return existing;
      if (!session.accountId || client.soulstream_client_kind !== "admin_web" ||
          client.soulstream_first_party !== true || ctx.oidc.requestParamScopes.has(mcpOAuthScope) ||
          ctx.oidc.params?.resource === options.mcpResource && options.mcpResource !== undefined) return undefined;
      const grant = new ctx.oidc.provider.Grant({ accountId: session.accountId, clientId: client.clientId });
      grant.addOIDCScope(identityScopes.filter(scope => ctx.oidc.requestParamScopes.has(scope)).join(" "));
      await grant.save();
      return grant;
    },
    clientDefaults: { application_type: "native", token_endpoint_auth_method: "none" },
    responseTypes: ["code"],
    allowOmittingSingleRegisteredRedirectUri: false,
    pkce: { required: () => true },
    ttl: { AuthorizationCode: 300, AccessToken: 3600, RefreshToken: 30 * 24 * 60 * 60, Grant: 365 * 24 * 60 * 60 },
    rotateRefreshToken: true,
    expiresWithSession: () => false,
    issueRefreshToken: (_ctx, client) => (client.soulstream_client_kind === "admin_web" ||
      (client.applicationType === "native" && client.clientAuthMethod === "none")) && client.grantTypeAllowed("refresh_token"),
    findAccount: async (ctx, accountId) => {
      if (ctx.oidc.route === "resume" && options.dashboardAuth && !options.interaction) {
        const principal = await dashboardPrincipal(ctx.req.headers.cookie, options);
        if (principal?.id !== accountId) throw new errors.AccessDenied("Dashboard session changed");
      }
      const user = await findOAuthUser(options.sql, accountId);
      if (!user) return undefined;
      return { accountId, async claims() {
        return { sub: user.id, uid: user.id, email: user.email,
          name: user.display_name ?? user.email, is_admin: user.is_admin === true };
      } };
    },
    features: {
      resourceIndicators: {
        enabled: true,
        defaultResource(ctx, _client, candidates) {
          if (candidates) return candidates.length === 1 ? candidates[0] : candidates;
          if (!ctx.oidc.requestParamScopes.has(mcpOAuthScope)) return undefined;
          if (!options.mcpResource) throw new errors.InvalidTarget("External MCP access is disabled");
          return options.mcpResource;
        },
        getResourceServerInfo(ctx, resource, client) {
          if (resource !== options.mcpResource) throw new errors.InvalidTarget();
          if ((client.applicationType !== "native" && client.soulstream_client_kind !== "admin_web") ||
              client.clientId === desktopId ||
              !client.scope?.split(" ").includes(mcpOAuthScope)) {
            throw new errors.InvalidScope("This client cannot request MCP access", mcpOAuthScope);
          }
          const scopes = ctx.oidc.requestParamScopes;
          if (scopes.size > 0 && (scopes.size !== 1 || !scopes.has(mcpOAuthScope))) {
            throw new errors.InvalidScope("MCP access must be requested on its own", [...scopes].join(" "));
          }
          if (ctx.oidc.route !== "token" && ctx.oidc.params) ctx.oidc.params.scope = mcpOAuthScope;
          return { scope: mcpOAuthScope, accessTokenFormat: "opaque" };
        },
      },
      devInteractions: { enabled: false },
      registration: { enabled: true, issueRegistrationAccessToken: false },
      revocation: { enabled: true },
      pushedAuthorizationRequests: { enabled: false },
      rpInitiatedLogout: { enabled: false },
    },
    routes: { userinfo: "/api/oauth/userinfo", authorization: "/api/oauth/authorize", token: "/api/oauth/token", registration: "/api/oauth/register", revocation: "/api/oauth/revoke", jwks: "/api/oauth/jwks" },
    interactions: { url: (_ctx, interaction) => `/api/oauth/interaction/${interaction.uid}` },
    extraClientMetadata: { properties: ["soulstream_policy", "soulstream_client_kind", "soulstream_first_party"], validator: validateClient },
  });
  provider.proxy = true;
  provider.use(async (ctx, next) => {
    if (options.dashboardAuth && !options.interaction &&
        (ctx.path === "/api/oauth/authorize" || ctx.path.startsWith("/api/oauth/authorize/")) &&
        parseCookies(ctx.req.headers.cookie)[oidcSessionCookie]) {
      const session = await provider.Session.get(ctx);
      if (session.accountId) {
        const principal = await dashboardPrincipal(ctx.req.headers.cookie, options);
        if (session.accountId !== principal?.id) {
          await session.destroy();
          // Start authorization without the previous account. An in-flight
          // resume is still subject to the provider's session binding check.
          ctx.req.headers.cookie = ctx.req.headers.cookie?.split(";").filter(part => {
            const name = part.split("=", 1)[0]?.trim();
            return name !== oidcSessionCookie && name !== oidcSessionCookie + ".sig";
          }).join(";");
        }
      }
    }
    await next();
    if (ctx.path === "/api/oauth/register" && ctx.status === 201 && ctx.oidc.body.scope === undefined) {
      // Keep the default scopes usable together. An app can request MCP separately.
      (ctx.body as Record<string, unknown>).scope = oauthScopes.join(" ");
    }
    if (ctx.path === "/.well-known/openid-configuration" && ctx.status === 200 && ctx.body) {
      (ctx.body as Record<string, unknown>).scopes_supported = identityScopes;
    }
    if (ctx.path === "/.well-known/oauth-authorization-server" && ctx.status === 200 && typeof ctx.body === "object" && ctx.body !== null) {
      (ctx.body as Record<string, unknown>).scopes_supported = [...oauthScopes];
    }
  });
  return provider;
}

async function getOrCreateOAuthKeys(sql: SqlClient): Promise<{ jwks: NonNullable<Configuration["jwks"]>; cookieKeys: string[] }> {
  const rows = await sql<{ payload: { jwks: NonNullable<Configuration["jwks"]>; cookieKeys: string[] } }[]>`
    SELECT payload FROM oauth_entities WHERE kind = 'ServerKey' AND id = 'primary'
  `;
  if (rows[0]) return rows[0].payload;
  const key = (await promisify(generateKeyPair)("rsa", { modulusLength: 2048 })).privateKey.export({ format: "jwk" });
  const payload = { jwks: { keys: [{ ...key, use: "sig", alg: "RS256", kid: randomBytes(16).toString("hex") }] }, cookieKeys: [randomBytes(32).toString("base64url")] };
  await sql`INSERT INTO oauth_entities (kind, id, payload) VALUES ('ServerKey', 'primary', ${sql.json(payload)}) ON CONFLICT DO NOTHING`;
  const stored = await sql<{ payload: typeof payload }[]>`SELECT payload FROM oauth_entities WHERE kind = 'ServerKey' AND id = 'primary'`;
  if (!stored[0]) throw new Error("OAuth signing keys are unavailable");
  return stored[0].payload;
}

/** S2 calls this only after authenticating and obtaining consent from the person. */
export async function finishOAuthInteraction(provider: Provider, req: IncomingMessage, res: ServerResponse, accountId: string): Promise<void> {
  const details = await provider.interactionDetails(req, res);
  if (details.prompt.name === "login") {
    await provider.interactionFinished(req, res, { login: { accountId } }, { mergeWithLastSubmission: false });
    return;
  }
  if (details.prompt.name !== "consent" || details.session?.accountId !== accountId) throw new Error("OAuth interaction principal mismatch");
  const grant = new provider.Grant({ accountId, clientId: String(details.params.client_id) });
  const scopes = String(details.params.scope ?? "");
  if (scopes === mcpOAuthScope) {
    // Record the consent decision without granting MCP on the OIDC scope plane.
    grant.rejectOIDCScope(mcpOAuthScope);
    for (const resource of [details.params.resource].flat()) {
      if (typeof resource === "string") grant.addResourceScope(resource, mcpOAuthScope);
    }
  } else {
    grant.addOIDCScope(scopes);
  }
  const grantId = await grant.save();
  await provider.interactionFinished(req, res, { consent: { grantId } }, { mergeWithLastSubmission: true });
}
