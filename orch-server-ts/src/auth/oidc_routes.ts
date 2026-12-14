import type { FastifyInstance, FastifyRequest } from "fastify";
import { parseCookies, serializeCookie, deleteCookie } from "./auth_cookie.js";
import { AUTH_COOKIE_NAME, type AuthJwtHelper } from "./auth_routes.js";
import { finishOidcLogin, oidcCallbackUrl, startOidcLogin } from "./oidc_client.js";
import type { createOidcProviderRepository } from "./oidc_provider_repository.js";
import type { createOidcIdentityRepository } from "./oidc_identity_repository.js";
import { requireAdmin, type AdminAccessProvider } from "../admin/admin_access.js";
import { parseObjectBody } from "../http/route_validation.js";

export type OidcRouteOptions = {
  providers: ReturnType<typeof createOidcProviderRepository>;
  identities: ReturnType<typeof createOidcIdentityRepository>;
  jwt: AuthJwtHelper;
  admin: AdminAccessProvider;
};
type Params = { providerId: string };
const stateCookie = "soul_oidc_state";
const verifierCookie = "soul_oidc_verifier";
const returnCookie = "soul_oidc_return_to";

function origin(request: FastifyRequest): string {
  const forwarded = request.headers["x-forwarded-proto"];
  const protocol = typeof forwarded === "string" ? forwarded : request.protocol;
  return `${protocol}://${request.headers.host}`;
}

export function registerOidcRoutes(app: FastifyInstance, options: OidcRouteOptions): void {
  app.get("/api/admin/oidc-providers", async (request, reply) => {
    if (!await requireAdmin(request, reply, options.admin)) return reply;
    const providers = await options.providers.list();
    return { providers: providers.map(item => ({ ...item, callbackUrl: oidcCallbackUrl(origin(request), item.id) })) };
  });

  app.post("/api/admin/oidc-providers", async (request, reply) => {
    if (!await requireAdmin(request, reply, options.admin)) return reply;
    const body = parseObjectBody(request.body);
    if (!body.ok) return reply.code(400).send({ detail: body.message });
    const { name, issuer, clientId, clientSecret, enabled } = body.value;
    if (typeof name !== "string" || !name.trim() || typeof issuer !== "string" || typeof clientId !== "string" || !clientId.trim() || typeof clientSecret !== "string" || !clientSecret) return reply.code(400).send({ detail: "Provider fields are required" });
    try {
      const url = new URL(issuer);
      if (url.protocol !== "https:" || url.search || url.hash) throw new Error("invalid issuer");
      const created = await options.providers.create({ name: name.trim(), issuer, clientId: clientId.trim(), clientSecret, enabled: enabled !== false });
      return reply.code(201).send({ ...created, callbackUrl: oidcCallbackUrl(origin(request), created.id) });
    } catch (error) {
      request.log.warn({ err: error }, "OIDC provider creation failed");
      return reply.code(400).send({ detail: "Invalid or duplicate provider" });
    }
  });

  app.delete<{ Params: Params }>("/api/admin/oidc-providers/:providerId", async (request, reply) => {
    if (!await requireAdmin(request, reply, options.admin)) return reply;
    return (await options.providers.delete(request.params.providerId)) ? reply.code(204).send() : reply.code(404).send({ detail: "Provider not found" });
  });

  app.patch<{ Params: Params }>("/api/admin/oidc-providers/:providerId", async (request, reply) => {
    if (!await requireAdmin(request, reply, options.admin)) return reply;
    const body = parseObjectBody(request.body);
    if (!body.ok) return reply.code(400).send({ detail: body.message });
    const existing = await options.providers.getCredentials(request.params.providerId);
    if (!existing) return reply.code(404).send({ detail: "Provider not found" });
    const { name, issuer, clientId, clientSecret, enabled } = body.value;
    if (typeof name !== "string" || !name.trim() || typeof issuer !== "string" || typeof clientId !== "string" || !clientId.trim() || (clientSecret !== undefined && typeof clientSecret !== "string") || typeof enabled !== "boolean") return reply.code(400).send({ detail: "Invalid provider fields" });
    try {
      const url = new URL(issuer);
      if (url.protocol !== "https:" || url.search || url.hash) throw new Error("invalid issuer");
      const updated = await options.providers.update(existing.id, { name: name.trim(), issuer, clientId: clientId.trim(), clientSecret: clientSecret || existing.clientSecret, enabled });
      return updated ? { ...updated, callbackUrl: oidcCallbackUrl(origin(request), updated.id) } : reply.code(404).send({ detail: "Provider not found" });
    } catch (error) {
      request.log.warn({ err: error }, "OIDC provider update failed");
      return reply.code(400).send({ detail: "Invalid or duplicate provider" });
    }
  });

  app.get<{ Params: Params; Querystring: { return_to?: string } }>("/api/auth/oidc/:providerId/start", async (request, reply) => {
    const provider = await options.providers.getCredentials(request.params.providerId);
    if (!provider?.enabled) return reply.code(404).send({ detail: "Provider not available" });
    const callback = oidcCallbackUrl(origin(request), provider.id);
    const login = await startOidcLogin(provider, callback);
    const cookieOptions = { httpOnly: true, sameSite: "Lax" as const, secure: origin(request).startsWith("https:"), maxAge: 600 };
    const returnTo = request.query.return_to;
    const safeReturn = typeof returnTo === "string" && returnTo.startsWith("/") && !returnTo.startsWith("//") && !returnTo.includes("\\") ? returnTo : "/";
    return reply.header("set-cookie", [
      serializeCookie(stateCookie, login.state, cookieOptions),
      serializeCookie(verifierCookie, login.verifier, cookieOptions),
      serializeCookie(returnCookie, safeReturn, cookieOptions),
    ]).redirect(login.url);
  });

  app.get<{ Params: Params }>("/api/auth/oidc/:providerId/callback", async (request, reply) => {
    const cookies = parseCookies(request.headers.cookie);
    const provider = await options.providers.getCredentials(request.params.providerId);
    if (!provider?.enabled || !cookies[stateCookie] || !cookies[verifierCookie]) return reply.redirect("/?error=auth_failed");
    try {
      const callback = oidcCallbackUrl(origin(request), provider.id);
      const claims = await finishOidcLogin(provider, callback, new URL(request.url, origin(request)), cookies[verifierCookie], cookies[stateCookie]);
      const email = await options.identities.login(provider.issuer, claims.subject, claims.email, claims.emailVerified);
      if (!email) return reply.redirect("/?error=no_user");
      const token = await options.jwt.issueToken({ email, name: claims.name ?? "" });
      const returnTo = cookies[returnCookie];
      const safeReturn = returnTo?.startsWith("/") && !returnTo.startsWith("//") && !returnTo.includes("\\") ? returnTo : "/";
      return reply.header("set-cookie", [
        serializeCookie(AUTH_COOKIE_NAME, token, { httpOnly: true, sameSite: "Lax", secure: origin(request).startsWith("https:"), maxAge: 604800 }),
        deleteCookie(stateCookie), deleteCookie(verifierCookie), deleteCookie(returnCookie),
      ]).redirect(safeReturn);
    } catch (error) {
      request.log.warn({ err: error }, "OIDC login failed");
      return reply.redirect("/?error=auth_failed");
    }
  });
}
