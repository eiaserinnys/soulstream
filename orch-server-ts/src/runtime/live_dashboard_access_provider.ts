import { usageViewer, type UsageViewer } from "../usage/usage_access.js";
import { multiUserState } from "../settings/multi_user.js";
import { settingsGrants } from "../admin/settings_grants.js";
import type { AdminAccessProvider } from "../admin/admin_access.js";
import { setupPayload, type BackendSetup } from "../admin/backend_setup.js";
import type {FolderPolicy} from "../board/folder_policy.js";
import type { ProfileUseAccess, ProfileUseActor } from "../session/profile_use_access.js";
import { isServiceCaller, type ServiceCaller } from "../auth/service_caller.js";
import type { FastifyRequest } from "fastify";

import {
  AUTH_COOKIE_NAME,
  type AuthJwtHelper,
  type AuthJwtPayload,
  type AuthTokenAccessResult,
  type AuthUserPayloadExtra,
} from "../auth/auth_routes.js";
import { resolveTailscaleIdentity } from "../auth/tailscale_identity.js";
import { resolveEnabledLoginMethods } from "../auth/login_mode.js";
import {
  isLegacySystemRequest,
  systemBearer,
  serviceBearerFailure,
  verifyServiceBearerAuthorization,
} from "../auth/service_bearer.js";
import type { NodeCredentialResolver } from "../node_credentials/types.js";
import type { BoardItemAccessProvider } from "../board/board_item_routes.js";
import type { MarkdownDocumentAccessProvider } from "../board/markdown_document_routes.js";
import type { FolderAccessProvider } from "../folders/folder_routes.js";
import type { OAuthResourceAccess } from "../oauth/oauth_access.js";
import type { LiveConfigProviderBoundary } from "./live_provider_dependencies.js";
import {
  extractDashboardBearerToken,
  extractDashboardJwtCookieToken,
  type LiveDashboardTokenVerifier,
} from "./live_authenticated_user_resolver.js";


export type DashboardAccess = {
  readonly usageViewer?: UsageViewer;
  readonly restricted: boolean;
  readonly policy?: FolderPolicy;
  readonly allowedFolderIds: readonly string[];
  readonly resolveProfileUse?: () => Promise<(agentId: string) => boolean>;
  readonly requireProfileUse?: (agentId: string) => Promise<void>;
};

export type DashboardUserRecord = {
  readonly id?: string;
  readonly disabled?: boolean;
  readonly email: string;
  readonly isAdmin: boolean;
  readonly slackId?: string | null;
  readonly policy?: FolderPolicy;
  readonly allowedFolderIds: readonly string[];
};

export type DashboardUserRepository = {
  readonly roleSql?: AdminAccessProvider["roleSql"];
  readonly findUserByEmail: (
    email: string,
  ) => DashboardUserRecord | null | Promise<DashboardUserRecord | null>;
  readonly close?: () => Promise<void>;
};

export type CreateLiveDashboardAccessProviderOptions = {
  readonly backendSetup?: BackendSetup;
  readonly profileUse?: ProfileUseAccess;
  readonly resolveOwnerAlias?: (email: string) => Promise<string | null>;
  readonly single?: (() => Promise<boolean>) | undefined;
  readonly hasOidc?: () => Promise<boolean>;
  readonly configProvider: LiveConfigProviderBoundary;
  readonly jwt: AuthJwtHelper;
  readonly repository: DashboardUserRepository;
  /** How long a found user row is reused; `0` reads the repository every time. */
  readonly cacheTtlMs?: number;
  readonly cookieName?: string;
  readonly verifyDashboardToken?: LiveDashboardTokenVerifier;
  readonly resolveOAuthAccess?: (request: FastifyRequest) => Promise<OAuthResourceAccess | null>;
  /** Node pairing credentials; `null` is explicit outside production composition. */
  readonly nodeCredentials: NodeCredentialResolver | null;
  readonly resolveAgentAccess?: (sessionId: string, nodeId?: string) => Promise<DashboardAccess | null>;
};

export type DashboardAccessResolveContext = {
  readonly usage?: boolean;
  readonly accessEmail?: string | null;
};

export type LiveDashboardAccessProvider =
  {
    readonly isAdminEmail: (email: string) => Promise<boolean>;
    readonly resolveAccess: (
      request: FastifyRequest | ServiceCaller,
      context?: DashboardAccessResolveContext,
    ) => Promise<DashboardAccess>;
    readonly userPayloadExtra: AuthUserPayloadExtra;
    readonly close: () => Promise<void>;
  } & FolderAccessProvider & BoardItemAccessProvider & MarkdownDocumentAccessProvider;

type AccessIdentity =
  | { readonly mode: "service_token"; readonly systemCaller?: boolean; readonly accessEmail: string | null }
  | { readonly mode: "agent"; readonly sessionId: string; readonly nodeId?: string }
  | { readonly mode: "dashboard"; readonly email: string };

export class DashboardAccessError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode: number) {
    super(message);
    this.name = "DashboardAccessError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function createLiveDashboardAccessProvider(
  options: CreateLiveDashboardAccessProviderOptions,
): LiveDashboardAccessProvider {
  if (options.repository === undefined) {
    throw new Error("repository is required");
  }
  const repository = options.repository;
  const findUser = async (email: string) => await repository.findUserByEmail(email);
  const cookieName = options.cookieName ?? AUTH_COOKIE_NAME;
  function withProfileUse(access: DashboardAccess, actor: ProfileUseActor): DashboardAccess {
    const profileUse = options.profileUse;
    return profileUse ? {
      ...access,
      resolveProfileUse: async () => (await profileUse.resolve(actor)).allows,
      requireProfileUse: agentId => profileUse.require(actor, agentId, "sessionId" in actor ? "mcp" : "web"),
    } : access;
  }

  return {
    async isAdminEmail(email) {
      const user = await findUser(normalizeDashboardEmail(email));
      return user?.isAdmin === true && !user.disabled;
    },
    async resolveAccess(
      request: FastifyRequest | ServiceCaller,
      context?: DashboardAccessResolveContext,
    ) {
      const identity = await resolveAccessIdentity({
        request,
        configProvider: options.configProvider,
        jwt: options.jwt,
        verifyDashboardToken: options.verifyDashboardToken,
        resolveOAuthAccess: options.resolveOAuthAccess,
        cookieName,
        accessEmail: context?.accessEmail,
        nodeCredentials: options.nodeCredentials,
        single: options.single,
        hasOidc: options.hasOidc,
        resolveOwnerAlias: options.resolveOwnerAlias,
        agentAccessEnabled: options.resolveAgentAccess !== undefined,
      });
      if (identity.mode === "agent") {
        const access = await options.resolveAgentAccess?.(identity.sessionId, identity.nodeId);
        if (context?.usage && access?.restricted && repository.roleSql &&
            (await multiUserState(await repository.roleSql())).enabled) {
          throw new DashboardAccessError("USAGE_ACCESS_DENIED", "Restricted session", 403);
        }
        return access ? withProfileUse(access, { sessionId: identity.sessionId })
          : withProfileUse(restrictedAccess([]), { user: "" });
      }
      if (identity.mode === "service_token" && identity.accessEmail === null) {
        return identity.systemCaller ? unrestrictedAccess() : withProfileUse(restrictedAccess([]), { user: "" });
      }
      const email = identity.mode === "service_token"
        ? identity.accessEmail
        : identity.email;
      const user = await findUser(normalizeDashboardEmail(email));
      const access = withProfileUse(accessForUser(user), { user: normalizeDashboardEmail(email) });
      if (context?.usage && user && !user.disabled && repository.roleSql) {
        return { ...access, usageViewer: await usageViewer(await repository.roleSql(), user.email) };
      }
      return access;
    },
    async userPayloadExtra(payload: AuthJwtPayload) {
      const email = normalizeDashboardEmail(payload.email);
      const user = await findUser(email);
      const pages = user && !user.disabled && !user.isAdmin && repository.roleSql
        ? [...new Set((await settingsGrants(await repository.roleSql(), user.email)).map(g => g.settingsId))] : [];
      return {
        ...(pages.length ? { settingsPages: pages } : {}),
        isAdmin: user?.isAdmin === true,
        canUsePlanner: !!user && !user.disabled && (user.isAdmin || !!repository.roleSql && (await multiUserState(await repository.roleSql())).enabled),
        ...setupPayload(user?.isAdmin === true && !user.disabled, await options.backendSetup?.policy(email) ?? null),
        slackId: user?.slackId ?? null,
        dashboardAccess: accessPayload(accessForUser(user)),
      };
    },
    async close() {
      await repository.close?.();
    },
  };
}

export function normalizeDashboardEmail(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

async function resolveAccessIdentity(input: {
  readonly resolveOwnerAlias?: (email: string) => Promise<string | null>;
  readonly single?: (() => Promise<boolean>) | undefined;
  readonly hasOidc?: () => Promise<boolean>;
  readonly request: FastifyRequest | ServiceCaller;
  readonly configProvider: LiveConfigProviderBoundary;
  readonly jwt: AuthJwtHelper;
  readonly verifyDashboardToken?: LiveDashboardTokenVerifier;
  readonly resolveOAuthAccess?: (request: FastifyRequest) => Promise<OAuthResourceAccess | null>;
  readonly cookieName: string;
  readonly accessEmail?: string | null;
  readonly nodeCredentials: NodeCredentialResolver | null;
  readonly agentAccessEnabled: boolean;
}): Promise<AccessIdentity> {
  if (isServiceCaller(input.request)) return { mode: "service_token", accessEmail: input.accessEmail ?? null };
  const snapshot = await input.configProvider.getConfig();
  const system = systemBearer(input.request, snapshot.system_bearer_token);
  if (system === "denied") throw new DashboardAccessError("AUTHENTICATION_REQUIRED", "System token cannot act as a session", 403);
  if (system) return { mode: "service_token", accessEmail: null, systemCaller: true };
  const configuredBearer = optionalConfigString(snapshot, "auth_bearer_token");
  const environment = requiredSnapshotString(snapshot, "environment");
  const sessionId = input.request.headers["x-soulstream-agent-session-id"];
  if (input.agentAccessEnabled && sessionId !== undefined) {
    const credential = verifyServiceBearerAuthorization(input.request.headers.authorization, {
      configuredToken: configuredBearer ?? "", environment, nodeCredentials: input.nodeCredentials,
    });
    const claimedNode = input.request.headers["x-soulstream-node-id"];
    if (!credential.ok || credential.developmentBypass || typeof sessionId !== "string" || !sessionId.trim()
      || (claimedNode !== undefined && (typeof claimedNode !== "string" || !claimedNode.trim()))
      || (credential.principal && claimedNode !== undefined && claimedNode !== credential.principal.node_id)) {
      throw new DashboardAccessError("AUTHENTICATION_REQUIRED", "Session requires a node credential", 403);
    }
    return { mode: "agent", sessionId: sessionId.trim(), nodeId: credential.principal?.node_id ?? claimedNode };
  }
  const oidcEnabled = await input.hasOidc?.() ?? false;
  const loginMethods = resolveEnabledLoginMethods({
    tailscale_auth_enabled: snapshot.tailscale_auth_enabled === true,
    dashboard_admin_password:
      optionalConfigString(snapshot, "dashboard_admin_password") ?? "",
  });
  const accessEmail = input.accessEmail ?? null;

  if (oidcEnabled || loginMethods.includes("password")) {
    const cookieToken = extractDashboardJwtCookieToken(input.request, input.cookieName);
    if (cookieToken) {
      const payload = await verifyDashboardToken({ ...input, request: input.request }, cookieToken);
      if (payload) {
        return { mode: "dashboard", email: normalizeDashboardEmail(payload.email) };
      }
    }
  }

  const bearer = await verifyServiceBearer(
    input.request,
    configuredBearer ?? "",
    environment,
    input.nodeCredentials,
    snapshot.legacy_service_access,
    input.single,
    oidcEnabled || loginMethods.includes("password") || loginMethods.includes("tailscale"),
  );
  if (bearer.ok) return { mode: "service_token", accessEmail, systemCaller: bearer.systemCaller };

  if (loginMethods.includes("tailscale")) {
    const email = resolveTailscaleIdentity(input.request.headers, optionalConfigString(snapshot, "tailscale_allowed_login") ?? "");
    if (email && (!input.single || await input.single())) return { mode: "dashboard", email: await input.resolveOwnerAlias?.(email) ?? email };
  }

  if (oidcEnabled) {
    const dashboardToken = extractDashboardBearerToken(input.request);
    if (dashboardToken) {
      const payload = await verifyDashboardToken({ ...input, request: input.request }, dashboardToken);
      if (payload) {
        return { mode: "dashboard", email: normalizeDashboardEmail(payload.email) };
      }
    }
  }

  const oauthAccess = await input.resolveOAuthAccess?.(input.request);
  if (oauthAccess) return { mode: "dashboard", email: normalizeDashboardEmail(oauthAccess.email) };

  throw new DashboardAccessError(
    "AUTHENTICATION_REQUIRED",
    bearer.detail,
    bearer.statusCode ?? 401,
  );
}

async function verifyDashboardToken(
  input: {
    readonly request: FastifyRequest;
    readonly jwt: AuthJwtHelper;
    readonly verifyDashboardToken?: LiveDashboardTokenVerifier;
  },
  token: string,
): Promise<AuthJwtPayload | null> {
  return input.verifyDashboardToken === undefined
    ? await input.jwt.verifyToken(token)
    : await input.verifyDashboardToken(input.request, token);
}

function accessForUser(user: DashboardUserRecord | null): DashboardAccess {
  if (user?.disabled) throw new DashboardAccessError("AUTHENTICATION_REQUIRED", "User is disabled", 401);
  if (user === null) return restrictedAccess([]);
  if (user.isAdmin) return {...unrestrictedAccess(),policy:user.policy};
  if (user.policy) return {restricted:true,policy:user.policy,allowedFolderIds:user.policy.visible};
  return restrictedAccess(user.allowedFolderIds);
}

function accessPayload(access: DashboardAccess): DashboardAccess {
  return {
    restricted: access.restricted,
    allowedFolderIds: [...access.allowedFolderIds],
  };
}

function unrestrictedAccess(): DashboardAccess {
  return { restricted: false, allowedFolderIds: [] };
}


function restrictedAccess(allowedFolderIds: readonly string[]): DashboardAccess {
  return { restricted: true, allowedFolderIds: [...allowedFolderIds] };
}


async function verifyServiceBearer(
  request: FastifyRequest,
  configuredBearer: string,
  environment: string,
  nodeCredentials: NodeCredentialResolver | null,
  legacyMode: unknown,
  single: (() => Promise<boolean>) | undefined,
  rejectDevelopmentBypass: boolean,
): Promise<AuthTokenAccessResult & { systemCaller?: boolean }> {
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
  return verification.ok
    ? { ok: true, systemCaller: await isLegacySystemRequest(request, verification, legacyMode, single) }
    : serviceBearerFailure(verification);
}

function requiredSnapshotString(
  snapshot: Readonly<Record<string, unknown>>,
  key: string,
): string {
  const value = snapshot[key];
  if (typeof value !== "string") throw new Error(`${key} must be a string`);
  return value;
}

function optionalConfigString(
  snapshot: Readonly<Record<string, unknown>>,
  key: string,
): string | undefined {
  const value = snapshot[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new Error(`${key} must be a string`);
  return value;
}
