import type { AuthUserAuthorizer } from "../auth/auth_routes.js";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import { oauthAdapter } from "./oauth_adapter.js";

export const mcpOAuthScope = "mcp";

export const oauthScopes = [
  "conversations",
  "cards:read",
  "folders:read",
  "usage:read",
  "folders:write",
  "sessions:write",
  "agents:read",
] as const;

export type OAuthScope = (typeof oauthScopes)[number];

export type OAuthResourceAccess = {
  readonly email: string;
  readonly displayName: string;
  readonly avatarUrl?: string;
  readonly clientId: string;
  readonly clientName: string;
  readonly scopes: readonly OAuthScope[];
};

export type OAuthScopeCheck =
  | { readonly ok: true }
  | { readonly ok: false; readonly statusCode: 403; readonly detail: "Insufficient OAuth scope" };

type OAuthAccessTokenPayload = {
  aud?: unknown;
  accountId?: unknown;
  clientId?: unknown;
  scope?: unknown;
};

type OAuthClientPayload = {
  client_name?: unknown;
  soulstream_client_kind?: unknown;
  scope?: string;
};

type OAuthProfilePayload = {
  email?: unknown;
  name?: unknown;
  picture?: unknown;
};

export type OAuthAccessTokenResolver = (token: string) => Promise<OAuthResourceAccess | null>;

export async function findOAuthUser(sql: SqlClient, accountId: string) {
  const [user] = await sql<{ id: string; email: string; display_name: string | null; is_admin: boolean }[]>`
    SELECT id, lower(email) AS email, display_name, is_admin FROM users WHERE id::text = ${accountId} AND NOT disabled
  `;
  return user;
}

/** Resolves an opaque bearer through the same adapter used by oidc-provider. */
export function createOAuthAccessTokenResolver(
  sql: SqlClient,
  authorizeUser?: AuthUserAuthorizer,
): OAuthAccessTokenResolver {
  const tokens = oauthAdapter(sql)("AccessToken");
  const clients = oauthAdapter(sql)("Client");
  const profiles = oauthAdapter(sql)("OAuthProfile");
  return async (token) => {
    if (token.length === 0 || token.length > 500) return null;
    const rawToken = await tokens.find(token) as OAuthAccessTokenPayload | undefined;
    if (rawToken?.aud !== undefined) return null;
    if (typeof rawToken?.accountId !== "string" || typeof rawToken.clientId !== "string") return null;
    const user = await findOAuthUser(sql, rawToken.accountId);
    if (!user) return null;
    const { email } = user;
    if (authorizeUser && await authorizeUser({ email })) return null;
    const rawClient = await clients.find(rawToken.clientId) as OAuthClientPayload | undefined;
    if (rawClient === undefined || typeof rawClient.client_name !== "string" || rawClient.client_name.length === 0) return null;
    const rawProfile = await profiles.find(normalizeOAuthEmail(email)) as OAuthProfilePayload | undefined;
    const scopes = typeof rawToken.scope === "string"
      ? rawToken.scope.split(" ").filter((scope): scope is OAuthScope => oauthScopes.includes(scope as OAuthScope))
      : [];
    if (!scopes.length) return null;
    return {
      email,
      displayName: typeof rawProfile?.name === "string" && rawProfile.name.length > 0
        ? rawProfile.name
        : email,
      ...(typeof rawProfile?.picture === "string" && rawProfile.picture.length > 0
        ? { avatarUrl: rawProfile.picture }
        : {}),
      clientId: rawToken.clientId,
      clientName: rawClient.client_name,
      scopes,
    };
  };
}

export function createMcpOAuthAccessTokenResolver(
  sql: SqlClient,
  resource: string | undefined,
  authorizeUser?: AuthUserAuthorizer,
) {
  const tokens = oauthAdapter(sql)("AccessToken");
  const clients = oauthAdapter(sql)("Client");

  return async (token: string) => {
    if (!resource || token.length === 0 || token.length > 500) return null;
    const raw = await tokens.find(token) as OAuthAccessTokenPayload | undefined;
    if (raw?.aud !== resource || raw.scope !== mcpOAuthScope ||
        typeof raw.accountId !== "string" || typeof raw.clientId !== "string") return null;
    const user = await findOAuthUser(sql, raw.accountId);
    if (!user) return null;
    if (authorizeUser && await authorizeUser({ email: user.email })) return null;
    const client = await clients.find(raw.clientId) as OAuthClientPayload | undefined;
    if (typeof client?.client_name !== "string" || !client.client_name) return null;
    if (client.soulstream_client_kind === "admin_web" && !client.scope?.split(" ").includes(mcpOAuthScope)) return null;
    return { user, clientId: raw.clientId, clientName: client.client_name };
  };
}

export async function persistOAuthProfile(
  sql: SqlClient,
  profile: { readonly email: string; readonly name?: string; readonly picture?: string },
): Promise<void> {
  const email = normalizeOAuthEmail(profile.email);
  if (!email) return;
  const payload = {
    email,
    ...(profile.name ? { name: profile.name } : {}),
    ...(profile.picture ? { picture: profile.picture } : {}),
  };
  await oauthAdapter(sql)("OAuthProfile").upsert(email, payload, undefined);
}

function normalizeOAuthEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function oauthScopeForRoute(method: string, pathname: string): OAuthScope | null {
  const path = pathname.split("?", 1)[0] ?? pathname;
  if (path.startsWith("/api/conversations/v1/")) return "conversations";
  const upper = method.toUpperCase();
  if ((path === "/api/cards" || path.startsWith("/api/cards/")) && (upper === "GET" || upper === "POST" || upper === "PATCH"))
    return "cards:read";
  if ((upper === "GET" && (path === "/api/board-items" || path === "/api/sessions" || path === "/api/sessions/stream"))
    || ((upper === "GET" || upper === "POST") && path === "/api/markdown-documents")
    || ((upper === "GET" || upper === "PUT" || upper === "PATCH" || upper === "DELETE") && /^\/api\/markdown-documents\/[^/]+$/.test(path))
    || (upper === "PATCH" && /^\/api\/board-items\/[^/]+\/folder$/.test(path))
    || (upper === "GET" && /^\/api\/sessions\/[^/]+\/conversation$/.test(path))
    || (upper === "POST" && /^\/api\/sessions\/[^/]+\/(?:intervene|interrupt)$/.test(path))
    || (upper === "GET" && path === "/api/attachments/files")
    || (upper === "GET" && /^\/api\/attachments\/(?!files$|sessions$|worker$|agent-register$|agent-output$)[^/]+$/.test(path))
    || ((upper === "GET" || upper === "HEAD")
      && /^\/api\/attachments\/(?!files$|sessions$|worker$|agent-register$|agent-output$)[^/]+\/content$/.test(path))) return "cards:read";
  if ((upper === "POST" && path === "/api/folders")
    || (upper === "PUT" && /^\/api\/folders\/[^/]+$/.test(path))
    || (upper === "PATCH" && path === "/api/folders/reorder")
    || (upper === "POST" && /^\/api\/folders\/[^/]+\/(?:archive|unarchive|status)$/.test(path))
    || (upper === "PATCH" && /^\/api\/pages\/[^/]+\/starred$/.test(path))) return "folders:write";
  if ((upper === "POST" && path === "/api/sessions")
    || (upper === "PATCH" && (/^\/api\/sessions\/[^/]+\/display-name$/.test(path) || path === "/api/sessions/folder"))
    || (upper === "DELETE" && /^\/api\/sessions\/[^/]+$/.test(path))) return "sessions:write";
  if (upper === "GET" && (path === "/api/nodes"
    || /^\/api\/nodes\/[^/]+\/agents$/.test(path)
    || /^\/api\/nodes\/[^/]+\/model-presets$/.test(path)
    || path === "/api/agent-portraits"
    || /^\/api\/agent-portraits\/[^/]+$/.test(path)
    || /^\/api\/agents\/[^/]+\/portrait$/.test(path)
    || /^\/api\/nodes\/[^/]+\/agents\/[^/]+\/portrait$/.test(path))) return "agents:read";
  if (upper !== "GET") return null;
  if (path === "/api/usage/summary" || path === "/api/usage/stream") return "usage:read";
  if (path === "/api/session-statistics" || /^\/api\/session-statistics\/days\/[^/]+$/.test(path)) return "usage:read";
  if (path === "/api/planner/starred-folders") return "folders:read";
  if (path === "/api/folders" || path.startsWith("/api/folders/")) return "folders:read";
  return null;
}

export function requireOAuthScope(
  access: OAuthResourceAccess | null,
  scope: OAuthScope,
): OAuthScopeCheck {
  return (access?.scopes.includes(scope)
    || (scope === "folders:read"
      && (access?.scopes.includes("cards:read") || access?.scopes.includes("folders:write"))))
    ? { ok: true }
    : { ok: false, statusCode: 403, detail: "Insufficient OAuth scope" };
}
