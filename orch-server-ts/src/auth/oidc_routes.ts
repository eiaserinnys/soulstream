import type { createAuthAudit } from "../audit/auth_audit.js";
import { parseSlackId } from "./slack_id.js";
import { registerClientRoutes } from "./oidc_client_routes.js";
import { invitationHash, type Invitations } from "./invitations.js";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { DiscoveryRequestOptions } from "openid-client";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { AUTH_COOKIE_NAME, parseCookies, serializeCookie, deleteCookie } from "./auth_cookie.js";
import type { AuthJwtHelper, AuthJwtPayload } from "./auth_routes.js";
import { finishOidcLogin, oidcCallbackUrl, startOidcLogin } from "./oidc_client.js";
import type { createOidcProviderRepository } from "./oidc_provider_repository.js";
import type { createOidcIdentityRepository } from "./oidc_identity_repository.js";
import { requireAdmin, type AdminAccessProvider } from "../admin/admin_access.js";
import { parseObjectBody } from "../http/route_validation.js";
import { EmailInUseError, EmailUnverifiedError, UserNotFoundError, type createUserEmailRepository } from "./user_email_repository.js";

export type OidcRouteOptions = {
  audit?: Pick<ReturnType<typeof createAuthAudit>, "success" | "refusal" | "close">;
  invitations?: Invitations | undefined;
  syncGroups?: (email:string,kind:"oidc",issuer:string,groups:string[])=>Promise<void>;
  canChangeProvider?: (actorEmail: string, providerId: string) => Promise<boolean>;
  clients?: Parameters<typeof registerClientRoutes>[1];
  providers: ReturnType<typeof createOidcProviderRepository>;
  identities: Pick<ReturnType<typeof createOidcIdentityRepository>, "login"> & Partial<Pick<ReturnType<typeof createOidcIdentityRepository>, "link">>;
  jwt: AuthJwtHelper;
  admin: AdminAccessProvider;
  publicOrigin?: () => Promise<string>;
  clientOptions?: DiscoveryRequestOptions;
  resolveUser?: (request: FastifyRequest) => Promise<AuthJwtPayload | null>;
  resolveUserId?: (email: string) => Promise<string | null>;
  setSlackId?: (uid: string, slackId: string | null) => Promise<void>;
  emails?: ReturnType<typeof createUserEmailRepository>;
};
type Params = { providerId: string };
const stateCookie = "soul_oidc_state";
const callbackOriginCookie = "soul_oidc_callback_origin";
const verifierCookie = "soul_oidc_verifier";
const returnCookie = "soul_oidc_return_to";
const nativeChallengeCookie = "soul_oidc_native_challenge";
const linkCookie = "soul_oidc_link";
const invitationCookie = "soul_invite";

function invitationHashFromState(cookies: Record<string, string>): string | undefined {
  const state = cookies[stateCookie];
  const [boundState, hash] = (cookies[invitationCookie] ?? "").split(".");
  return state && boundState === state && /^[a-f0-9]{64}$/.test(hash ?? "") ? hash : undefined;
}

function origin(request: FastifyRequest): string {
  const forwarded = request.headers["x-forwarded-proto"];
  const protocol = typeof forwarded === "string" ? forwarded : request.protocol;
  return `${protocol}://${request.headers.host}`;
}

function startUrl(base: string, providerId: string, request: FastifyRequest, link = false): string {
  const prefix = link ? "/api/auth/link/oidc/" : "/api/auth/oidc/";
  const url = new URL(prefix + encodeURIComponent(providerId) + "/start", base);
  url.search = new URL(request.url, base).search;
  return url.href;
}

function parseCallbackOrigin(value: unknown): string | null {
  if (value === null || value === "") return null;
  if (typeof value !== "string") throw new Error("Invalid callback origin");
  const url = new URL(value);
  if (url.protocol !== "https:" || (value !== url.origin && value !== url.origin + "/")) {
    throw new Error("Invalid callback origin");
  }
  return url.origin;
}

export function registerOidcRoutes(app: FastifyInstance, options: OidcRouteOptions): void {
  if (options.clients) registerClientRoutes(app, options.clients, options.admin);
  const callbackOrigin = async (request: FastifyRequest) => options.publicOrigin ? await options.publicOrigin() : origin(request);
  const invitationErrorUrl = async (request: FastifyRequest, providerId: string) => {
    const path = "/?invitation_retry=" + encodeURIComponent(providerId);
    const publicBase = await callbackOrigin(request);
    return origin(request) === publicBase ? path : new URL(path, publicBase).href;
  };
  const nativeCodes = new Map<string, { token: string; challenge: string; expires: number }>();
  const linkStates = new Map<string, { uid: string; expires: number }>();
  const currentUserId = async (request: FastifyRequest) => {
    const user = await options.resolveUser?.(request);
    return user ? user.uid ?? await options.resolveUserId?.(user.email) ?? null : null;
  };
  const rename = async (request: FastifyRequest, reply: import("fastify").FastifyReply, id: string, requireVerified: boolean) => {
    const body = parseObjectBody(request.body);
    const email = body.ok && typeof body.value.email === "string" ? body.value.email.trim().toLowerCase() : "";
    if (!email || !/^[^\s@]+@[^\s@]+$/.test(email)) return reply.code(400).send({ detail: "Valid email required" });
    try {
      return { email: await options.emails!.rename(id, email, { requireVerified }) };
    } catch (error) {
      if (error instanceof EmailInUseError) return reply.code(409).send({ detail: "Email already in use" });
      if (error instanceof EmailUnverifiedError) return reply.code(422).send({ detail: "Email must be verified by a linked identity" });
      if (error instanceof UserNotFoundError) return reply.code(404).send({ detail: "User not found" });
      throw error;
    }
  };
  if (options.setSlackId) {
    app.patch("/api/auth/me/slack-id", async (request, reply) => {
      const uid = await currentUserId(request);
      if (!uid) return reply.code(401).send({ detail: "Sign in required" });
      const slackId = parseSlackId((request.body as { slackId?: unknown } | null)?.slackId);
      if (slackId === undefined) return reply.code(400).send({ detail: "Invalid Slack ID" });
      await options.setSlackId!(uid, slackId);
      return { slackId };
    });
  }
  if (options.resolveUser && options.emails) {
    app.patch("/api/auth/me/email", async (request, reply) => {
      const uid = await currentUserId(request);
      if (!uid) return reply.code(401).send({ detail: "Sign in required" });
      return rename(request, reply, uid, true);
    });
    app.patch<{ Params: { id: string } }>("/api/admin/users/:id/email", async (request, reply) => {
      if (!await requireAdmin(request, reply, options.admin)) return reply;
      if (!/^[0-9a-f-]{36}$/i.test(request.params.id)) return reply.code(400).send({ detail: "Invalid user id" });
      return rename(request, reply, request.params.id, false);
    });
    app.get<{ Params: Params }>("/api/auth/link/oidc/:providerId/start", async (request, reply) => {
      const uid = await currentUserId(request);
      if (!uid) return reply.code(401).send({ detail: "Sign in required" });
      const provider = await options.providers.getCredentials(request.params.providerId);
      if (!provider?.enabled) return reply.code(404).send({ detail: "Provider not available" });
      const base = provider.callbackOrigin ?? await callbackOrigin(request);
      if (origin(request) !== base) return reply.redirect(startUrl(base, provider.id, request, true));
      const login = await startOidcLogin(provider, oidcCallbackUrl(base, provider.id), options.clientOptions);
      for (const [state, entry] of linkStates) if (entry.expires <= Date.now()) linkStates.delete(state);
      linkStates.set(login.state, { uid, expires: Date.now() + 600_000 });
      const cookieOptions = { httpOnly: true, sameSite: "Lax" as const, secure: origin(request).startsWith("https:"), maxAge: 600 };
      return reply.header("set-cookie", [serializeCookie(stateCookie, login.state, cookieOptions), serializeCookie(verifierCookie, login.verifier, cookieOptions), serializeCookie(linkCookie, "1", cookieOptions), serializeCookie(callbackOriginCookie, encodeURIComponent(base), cookieOptions)]).redirect(login.url);
    });
  }
  app.post("/api/auth/oidc/native/exchange", async (request, reply) => {
    const body = parseObjectBody(request.body);
    if (!body.ok || typeof body.value.code !== "string" || typeof body.value.verifier !== "string") return reply.code(400).send({ detail: "Code and verifier are required" });
    const entry = nativeCodes.get(body.value.code);
    if (!entry || entry.expires <= Date.now()) {
      nativeCodes.delete(body.value.code);
      return reply.code(400).send({ detail: "Invalid or expired code" });
    }
    const actual = createHash("sha256").update(body.value.verifier).digest();
    const expected = Buffer.from(entry.challenge, "base64url");
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return reply.code(400).send({ detail: "Invalid code verifier" });
    nativeCodes.delete(body.value.code);
    return { token: entry.token };
  });
  app.get("/api/admin/oidc-providers", async (request, reply) => {
    if (!await requireAdmin(request, reply, options.admin)) return reply;
    const providers = await options.providers.list();
    const base = await callbackOrigin(request);
    return { defaultCallbackOrigin: base, providers: providers.map(item => ({ ...item, callbackUrl: oidcCallbackUrl(item.callbackOrigin ?? base, item.id) })) };
  });

  app.get("/api/admin/oidc-providers/new", async (request, reply) => {
    if (!await requireAdmin(request, reply, options.admin)) return reply;
    const id = randomUUID();
    const base = await callbackOrigin(request);
    return { id, defaultCallbackOrigin: base, callbackUrl: oidcCallbackUrl(base, id) };
  });

  app.post("/api/admin/oidc-providers", async (request, reply) => {
    if (!await requireAdmin(request, reply, options.admin)) return reply;
    const body = parseObjectBody(request.body);
    if (!body.ok) return reply.code(400).send({ detail: body.message });
    const { id, name, issuer, clientId, clientSecret, enabled, callbackOrigin: requestedOrigin } = body.value;
    if ((id !== undefined && (typeof id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))) || typeof name !== "string" || !name.trim() || typeof issuer !== "string" || typeof clientId !== "string" || !clientId.trim() || typeof clientSecret !== "string" || !clientSecret) return reply.code(400).send({ detail: "Provider fields are required" });
    try {
      const url = new URL(issuer);
      if (url.protocol !== "https:" || url.search || url.hash) throw new Error("invalid issuer");
      const created = await options.providers.create({ ...(typeof id === "string" ? { id } : {}), name: name.trim(), issuer, clientId: clientId.trim(), clientSecret, enabled: enabled !== false, callbackOrigin: parseCallbackOrigin(requestedOrigin ?? null) });
      return reply.code(201).send({ ...created, callbackUrl: oidcCallbackUrl(created.callbackOrigin ?? await callbackOrigin(request), created.id) });
    } catch (error) {
      request.log.warn({ err: error }, "OIDC provider creation failed");
      return reply.code(400).send({ detail: "Invalid or duplicate provider" });
    }
  });

  app.delete<{ Params: Params }>("/api/admin/oidc-providers/:providerId", async (request, reply) => {
    const actor = await requireAdmin(request, reply, options.admin);
    if (!actor) return reply;
    if (options.canChangeProvider && !await options.canChangeProvider(actor, request.params.providerId)) return reply.code(409).send({ detail: "Enable password login before changing your last login provider" });
    return (await options.providers.delete(request.params.providerId)) ? reply.code(204).send() : reply.code(404).send({ detail: "Provider not found" });
  });

  app.patch<{ Params: Params }>("/api/admin/oidc-providers/:providerId", async (request, reply) => {
    const actor = await requireAdmin(request, reply, options.admin);
    if (!actor) return reply;
    if (options.canChangeProvider && !await options.canChangeProvider(actor, request.params.providerId)) return reply.code(409).send({ detail: "Enable password login before changing your last login provider" });
    const body = parseObjectBody(request.body);
    if (!body.ok) return reply.code(400).send({ detail: body.message });
    const existing = await options.providers.getCredentials(request.params.providerId);
    if (!existing) return reply.code(404).send({ detail: "Provider not found" });
    const { name, issuer, clientId, clientSecret, enabled, callbackOrigin: requestedOrigin } = body.value;
    if (typeof name !== "string" || !name.trim() || typeof issuer !== "string" || typeof clientId !== "string" || !clientId.trim() || (clientSecret !== undefined && typeof clientSecret !== "string") || typeof enabled !== "boolean") return reply.code(400).send({ detail: "Invalid provider fields" });
    try {
      const url = new URL(issuer);
      if (url.protocol !== "https:" || url.search || url.hash) throw new Error("invalid issuer");
      const updated = await options.providers.update(existing.id, { name: name.trim(), issuer, clientId: clientId.trim(), clientSecret: clientSecret || existing.clientSecret, enabled,
        callbackOrigin: requestedOrigin === undefined ? existing.callbackOrigin : parseCallbackOrigin(requestedOrigin),
      });
      return updated ? { ...updated, callbackUrl: oidcCallbackUrl(updated.callbackOrigin ?? await callbackOrigin(request), updated.id) } : reply.code(404).send({ detail: "Provider not found" });
    } catch (error) {
      request.log.warn({ err: error }, "OIDC provider update failed");
      return reply.code(400).send({ detail: "Invalid or duplicate provider" });
    }
  });

  app.get<{ Params: Params; Querystring: { invitation?: string; invitation_retry?: string; return_to?: string; native_challenge?: string } }>("/api/auth/oidc/:providerId/start", async (request, reply) => {
    const provider = await options.providers.getCredentials(request.params.providerId);
    if (!provider?.enabled) return reply.code(404).send({ detail: "Provider not available" });
    const base = provider.callbackOrigin ?? await callbackOrigin(request);
    if (origin(request) !== base) return reply.redirect(startUrl(base, provider.id, request));
    const invitation = request.query.invitation;
    if (invitation !== undefined && (typeof invitation !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(invitation))) return reply.code(400).send();
    const retry = request.query.invitation_retry === "1";
    const hash = invitation ? invitationHash(invitation)
      : retry ? invitationHashFromState(parseCookies(request.headers.cookie)) : undefined;
    if (retry && !hash) return reply.redirect(await invitationErrorUrl(request, provider.id));
    const callback = oidcCallbackUrl(base, provider.id);
    const login = await startOidcLogin(provider, callback, options.clientOptions, retry);
    const cookieOptions = { httpOnly: true, sameSite: "Lax" as const, secure: origin(request).startsWith("https:"), maxAge: 600 };
    const returnTo = request.query.return_to;
    const nativeChallenge = request.query.native_challenge;
    if (nativeChallenge !== undefined && !/^[A-Za-z0-9_-]{43}$/.test(nativeChallenge)) return reply.code(400).send({ detail: "Invalid native challenge" });
    const safeReturn = typeof returnTo === "string" && returnTo.startsWith("/") && !returnTo.startsWith("//") && !returnTo.includes("\\") ? returnTo : "/";
    return reply.header("set-cookie", [
      serializeCookie(stateCookie, login.state, cookieOptions),
      serializeCookie(verifierCookie, login.verifier, cookieOptions),
      serializeCookie(callbackOriginCookie, encodeURIComponent(base), cookieOptions),
      serializeCookie(returnCookie, encodeURIComponent(safeReturn), cookieOptions),
      deleteCookie(linkCookie),
      hash ? serializeCookie(invitationCookie, login.state + "." + hash, cookieOptions) : deleteCookie(invitationCookie),
      ...(nativeChallenge ? [serializeCookie(nativeChallengeCookie, nativeChallenge, cookieOptions)] : [deleteCookie(nativeChallengeCookie)]),
    ]).redirect(login.url);
  });

  app.get<{ Params: Params }>("/api/auth/oidc/:providerId/callback", async (request, reply) => {
    const cookies = parseCookies(request.headers.cookie);
    const provider = await options.providers.getCredentials(request.params.providerId);
    if (!provider?.enabled || !cookies[stateCookie] || !cookies[verifierCookie]) return reply.redirect(cookies[linkCookie] ? "/?account_link=failed" : "/?error=auth_failed");
    try {
      const storedOrigin = cookies[callbackOriginCookie];
      const base = storedOrigin ? decodeURIComponent(storedOrigin) : await callbackOrigin(request);
      if (storedOrigin && origin(request) !== base) throw new Error("OIDC callback origin mismatch");
      const callback = oidcCallbackUrl(base, provider.id);
      const claims = await finishOidcLogin(provider, callback, new URL(request.url, base), cookies[verifierCookie], cookies[stateCookie], options.clientOptions, error => request.log.warn({ err: error }, "OIDC userinfo failed"));
      const link = linkStates.get(cookies[stateCookie]);
      if (cookies[linkCookie] && !link) return reply.redirect("/?account_link=failed");
      if (link) {
        linkStates.delete(cookies[stateCookie]);
        const current = await currentUserId(request);
        if (link.expires <= Date.now() || current !== link.uid) return reply.redirect("/?account_link=failed");
        const linked = await options.identities.link?.(link.uid, provider.issuer, claims.subject, claims.email, claims.emailVerified);
        return reply.header("set-cookie", [deleteCookie(stateCookie), deleteCookie(verifierCookie), deleteCookie(callbackOriginCookie), deleteCookie(linkCookie)]).redirect(linked ? "/?account_link=success" : "/?account_link=in_use");
      }
      const invitation = cookies[invitationCookie];
      const hash = invitationHashFromState(cookies);
      const email = invitation
        ? hash && await options.invitations?.accept(hash, "oidc", provider.issuer, claims.subject, claims.email, claims.emailVerified)
        : await options.identities.login(provider.issuer, claims.subject, claims.email, claims.emailVerified);
      if (!email) {
        options.audit?.refusal("auth.sign_in.oidc", claims.email ?? claims.subject);
        return reply.redirect(invitation ? await invitationErrorUrl(request, provider.id) : "/?error=no_user");
      }
      if (!invitation) await options.syncGroups?.(email,"oidc",provider.issuer,claims.groups);
      const token = await options.jwt.issueToken({ email, name: claims.name ?? "" });
      const nativeChallenge = cookies[nativeChallengeCookie];
      if (nativeChallenge && /^[A-Za-z0-9_-]{43}$/.test(nativeChallenge)) {
        const now = Date.now();
        for (const [code, entry] of nativeCodes) if (entry.expires <= now) nativeCodes.delete(code);
        const code = randomBytes(32).toString("base64url");
        nativeCodes.set(code, { token, challenge: nativeChallenge, expires: now + 60_000 });
        return reply.header("set-cookie", [deleteCookie(stateCookie), deleteCookie(verifierCookie), deleteCookie(callbackOriginCookie), deleteCookie(returnCookie), deleteCookie(nativeChallengeCookie), deleteCookie(invitationCookie)])
          .redirect(`soulstream://oauth?code=${encodeURIComponent(code)}`);
      }
      const returnTo = cookies[returnCookie] ? decodeURIComponent(cookies[returnCookie]) : undefined;
      const safeReturn = returnTo?.startsWith("/") && !returnTo.startsWith("//") && !returnTo.includes("\\") ? returnTo : "/";
      return reply.header("set-cookie", [
        serializeCookie(AUTH_COOKIE_NAME, token, { httpOnly: true, sameSite: "Lax", secure: origin(request).startsWith("https:"), maxAge: 604800 }),
        deleteCookie(stateCookie), deleteCookie(verifierCookie), deleteCookie(callbackOriginCookie), deleteCookie(returnCookie), deleteCookie(invitationCookie),
      ]).redirect(safeReturn);
    } catch (error) {
      request.log.warn({ err: error }, "OIDC login failed");
      return reply.redirect(cookies[linkCookie] ? "/?account_link=failed" : "/?error=auth_failed");
    }
  });
}
