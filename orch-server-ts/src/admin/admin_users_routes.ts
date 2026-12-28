import { registerPlacement, type PlacementProvider } from "./page_placement_routes.js";
import { registerAtomConnectionRoutes, type AtomConnectionDependencies } from "../atom/atom_connection_routes.js";
import { agentOwnersRequirements, registerAgentOwnersRoutes } from "./agent_owners_routes.js";
import { accessExplainRequirements, registerAccessExplainRoutes } from "./access_explain_routes.js";
import { parseSlackId } from "../auth/slack_id.js";
import { PasswordLoginEnabledError } from "../settings/password_login_settings.js";
import { ContradictionsFound, registerRoleRoutes, roleCatalog, roleRequirements, userRoleEdit } from "./role_routes.js";
import type {LivePostgresSql} from "../runtime/live_db_sql.js";
import type { AgentOwnerAccessChange } from "./agent_owner_access_change.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  adminSettingsRouteAuthRequirements,
  registerAdminSettingsRoutes,
  type AdminSettingsProvider,
} from "./admin_settings_routes.js";
import {
  requireAdmin,
  type AdminAccessProvider,
} from "./admin_access.js";
import { LOCAL_OWNER_EMAIL } from "../auth/first_login_access.js";
import {
  badRequest,
  hasOwn,
  optionalStringOrNull,
  parseObjectBody,
  type Validation,
} from "../http/route_validation.js";

export { requireAdmin, type AdminAccessProvider } from "./admin_access.js";

export type AdminDashboardUser = {
  id?: string;
  disabled?: boolean;
  email: string;
  displayName: string | null;
  slackId?: string | null;
  isAdmin: boolean;
  createdAt: string;
  createdBy: string | null;
};


export type AdminUserUpdateInput = {
  disabled?: boolean;
  displayName?: string | null;
  slackId?: string | null;
  isAdmin?: boolean | null;
  roleIds?: string[];
  confirmContradictions?: boolean;
};

export type AdminUsersRouteProvider = PlacementProvider & {
  backendPermissions?: ReturnType<typeof import("../session/backend_permission.js").createBackendPermissionResolver>;
  connectedNodes?: () => import("../node/registry.js").NodeConnectionSnapshot[];
  backendSetup?: AdminAccessProvider["backendSetup"];
  agentOwnerAccessChange?: AgentOwnerAccessChange;
  codexIdentity?: (node: string) => Promise<string | null>;
  atomConfig?: import("../runtime/live_provider_dependencies.js").LiveConfigProviderBoundary["getConfig"];
  homeHandover?: import("../folders/homes.js").HomeHandover;
  roleSql?: () => Promise<LivePostgresSql>;
  atomConnection?: AtomConnectionDependencies;
  agentActor?: AdminAccessProvider["agentActor"];
  currentEmail: AdminAccessProvider["currentEmail"];
  isAdminEmail: AdminAccessProvider["isAdminEmail"];
  listUsers: () => Promise<readonly AdminDashboardUser[]> | readonly AdminDashboardUser[];
  listFolders: () => Promise<readonly unknown[]> | readonly unknown[];
  updateUser: (
    email: string,
    update: AdminUserUpdateInput,
    actor?: string,
    agentOwnerAccessChange?: AgentOwnerAccessChange,
  ) => Promise<AdminDashboardUser>;
  deleteUser: (email: string, actor?: string) => Promise<void>;
  canRemoveAdmin: (email: string) => Promise<boolean> | boolean;
  broadcastAccessChange: () => Promise<void> | void;
} & Pick<AdminSettingsProvider, "getSessionReviewPolicy" | "updateSessionReviewPolicy" | "auditRetention">;

export type AdminUsersRouteOptions = {
  invitations?: import("../auth/invitations.js").Invitations | undefined;
  provider: AdminUsersRouteProvider;
};

export class AdminUsersRouteError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode: number) {
    super(message);
    this.name = "AdminUsersRouteError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

type AdminUsersParams = {
  email: string;
};

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const LAST_ADMIN_DETAIL = "At least one admin user is required";

export const adminUsersRouteAuthRequirements = {
  ...adminSettingsRouteAuthRequirements, ...roleRequirements,
  ...accessExplainRequirements,
  ...agentOwnersRequirements,
  "GET /api/admin/users": true,
  "POST /api/admin/invitations": true,
  "GET /api/admin/invitations": true,
  "DELETE /api/admin/invitations/:id": true,
  "PATCH /api/admin/users/:email": true,
  "DELETE /api/admin/users/:email": true,
} as const;

export function registerAdminUsersRoutes(
  app: FastifyInstance,
  options: AdminUsersRouteOptions,
  issuer?: string,
): void {
  registerAdminSettingsRoutes(app, options.provider);
  registerRoleRoutes(app,options.provider);
  if (options.provider.atomConnection) {
    registerAtomConnectionRoutes(app, options.provider, options.provider.atomConnection, issuer);
  }
  registerAccessExplainRoutes(app, options.provider);
  registerPlacement(app, options.provider);
  registerAgentOwnersRoutes(app, options.provider);
  app.get("/api/admin/users", async (request, reply) => {
    const adminEmail = await requireAdmin(request, reply, options.provider);
    if (adminEmail === undefined) return reply;

    const [users, folders] = await Promise.all([
      options.provider.listUsers(),
      options.provider.listFolders(),
    ]);
    if (!options.provider.roleSql) return reply.send({users,folders});
    const catalog=await roleCatalog(await options.provider.roleSql(), options.provider.codexIdentity);
    return reply.send({...catalog,folders,users:users.map(u=>({...u,roleIds:catalog.assignments.filter(a=>a.principalKind==="user" && a.principalId===u.id).map(a=>a.roleId)}))});
  });

  const invites = options.invitations;
  if (invites) {
    app.get("/api/admin/invitations", async (request, reply) => {
      if (await requireAdmin(request, reply, options.provider) === undefined) return reply;
      return invites.list();
    });
    app.post("/api/admin/invitations", async (request, reply) => {
      const actor = await requireAdmin(request, reply, options.provider);
      if (actor === undefined) return reply;
      const body = parseObjectBody(request.body);
      if (!body.ok || Object.keys(body.value).some(key => key !== "email" && key !== "members") ||
          ("members" in body.value && typeof body.value.members !== "boolean"))
        return badRequest(reply, "Expected email and optional boolean members");
      const email = normalizeEmail(body.value.email);
      if (!email.ok || !EMAIL_RE.test(email.value)) return badRequest(reply, "Invalid email");
      try {
        return reply.code(201).send(await invites.create(actor, email.value, body.value.members === true));
      } catch (error) { return sendProviderError(reply, error, 409); }
    });
    app.delete<{ Params: { id: string } }>("/api/admin/invitations/:id", async (request, reply) => {
      const actor = await requireAdmin(request, reply, options.provider);
      if (actor === undefined) return reply;
      try {
        await invites.revoke(request.params.id, actor);
        return reply.send({ ok: true });
      } catch (error) { return sendProviderError(reply, error, 409); }
    });
  }

  app.patch<{ Params: AdminUsersParams }>(
    "/api/admin/users/:email",
    async (request, reply) => {
      const adminEmail = await requireAdmin(request, reply, options.provider);
      if (adminEmail === undefined) return reply;

      const targetEmail = normalizeEmail(adminUsersParams(request).email);
      if (!targetEmail.ok) return badRequest(reply, targetEmail.message);

      const body = parseObjectBody(request.body, { allowEmpty: true });
      if (!body.ok) return badRequest(reply, body.message);
      const update = parsePatchBody(body.value);
      if (!update.ok) return badRequest(reply, update.message);

      if (update.value.disabled === true || (update.value.isAdmin === false && targetEmail.value !== adminEmail)) {
        const target = (await options.provider.listUsers()).find(user => user.email === targetEmail.value);
        if (target?.isAdmin && !target.disabled && !(await options.provider.canRemoveAdmin(targetEmail.value))) {
          return reply.code(400).send({ detail: LAST_ADMIN_DETAIL });
        }
      }

      if (
        targetEmail.value === adminEmail &&
        hasOwn(body.value, "isAdmin") &&
        update.value.isAdmin === false &&
        !(await options.provider.canRemoveAdmin(targetEmail.value))
      ) {
        return reply.code(400).send({ detail: LAST_ADMIN_DETAIL });
      }

      try {
        const provider = options.provider;
        const user = provider.agentOwnerAccessChange
          ? await provider.updateUser(targetEmail.value, update.value, adminEmail, provider.agentOwnerAccessChange)
          : await provider.updateUser(targetEmail.value, update.value, adminEmail);
        await options.provider.broadcastAccessChange();
        return reply.send({ user });
      } catch (error) {
        return sendProviderError(reply, error, 400);
      }
    },
  );

  app.delete<{ Params: AdminUsersParams }>(
    "/api/admin/users/:email",
    async (request, reply) => {
      const adminEmail = await requireAdmin(request, reply, options.provider);
      if (adminEmail === undefined) return reply;

      const targetEmail = normalizeEmail(adminUsersParams(request).email);
      if (!targetEmail.ok) return badRequest(reply, targetEmail.message);

      if (
        targetEmail.value === adminEmail &&
        !(await options.provider.canRemoveAdmin(targetEmail.value))
      ) {
        return reply.code(400).send({ detail: LAST_ADMIN_DETAIL });
      }

      try {
        await options.provider.deleteUser(targetEmail.value, adminEmail);
        await options.provider.broadcastAccessChange();
        return reply.send({ success: true });
      } catch (error) {
        return sendProviderError(reply, error, 400);
      }
    },
  );
}

function parsePatchBody(
  body: Record<string, unknown>,
): Validation<AdminUserUpdateInput> {
  const roles = userRoleEdit.safeParse(body);
  if (!roles.success) return { ok: false, message: roles.error.message };
  const update: AdminUserUpdateInput = roles.data;
  if (hasOwn(body, "slackId")) {
    const slackId = parseSlackId(body.slackId);
    if (slackId === undefined) return { ok: false, message: "Invalid Slack ID" };
    update.slackId = slackId;
  }
  if (hasOwn(body, "displayName")) {
    const displayName = optionalStringOrNull(body, "displayName");
    if (!displayName.ok) return displayName;
    update.displayName = displayName.value ?? null;
  }
  if (hasOwn(body, "isAdmin")) {
    const isAdmin = optionalBooleanOrNull(body, "isAdmin");
    if (!isAdmin.ok) return isAdmin;
    update.isAdmin = isAdmin.value ?? null;
  }
  if (hasOwn(body, "disabled")) {
    if (typeof body.disabled !== "boolean") return { ok: false, message: "disabled must be a boolean" };
    update.disabled = body.disabled;
  }
  return { ok: true, value: update };
}

function optionalBooleanOrNull(
  body: Record<string, unknown>,
  key: string,
): Validation<boolean | null | undefined> {
  if (!hasOwn(body, key)) return { ok: true, value: undefined };
  const value = body[key];
  if (value === null || typeof value === "boolean") return { ok: true, value };
  return { ok: false, message: `${key} must be a boolean or null` };
}


function normalizeEmail(value: unknown): Validation<string> {
  if (typeof value !== "string") return { ok: false, message: "Invalid email" };
  const email = value.trim().toLowerCase();
  if (email !== LOCAL_OWNER_EMAIL && (!email || !EMAIL_RE.test(email))) {
    return { ok: false, message: "Invalid email" };
  }
  return { ok: true, value: email };
}


function sendProviderError(
  reply: FastifyReply,
  error: unknown,
  fallbackStatusCode: number,
): FastifyReply {
  if (error instanceof Error && ["LEGACY_SERVICE_ACCESS_ENABLED", "MEMBERS_UNAVAILABLE"].includes(error.message)) return reply.code(409).send({ code: error.message, detail: error.message });
  if (error instanceof ContradictionsFound) {
    return reply.code(409).send({ detail: error.message, contradictions: error.contradictions });
  }
  if (error instanceof PasswordLoginEnabledError) {
    return reply.code(fallbackStatusCode).send({ code: error.code, detail: error.message });
  }
  if (error instanceof AdminUsersRouteError) {
    return reply.code(error.statusCode).send({ detail: error.message });
  }
  const message = error instanceof Error ? error.message : "Admin users route failed";
  return reply.code(fallbackStatusCode).send({ detail: message });
}

function adminUsersParams(request: FastifyRequest): AdminUsersParams {
  return request.params as AdminUsersParams;
}
