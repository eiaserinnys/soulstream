import { isRecord } from "@soulstream/wire-schema/json-record";
import { canManageProfile } from "./agent_role_policy.js";
import { multiUserState } from "../settings/multi_user.js";
import { registerSetupChecks } from "./backend_setup_checks.js";
import type { SetupRoutes } from "./backend_logins.js";
import type { BackendSetup } from "./backend_setup.js";
import { isWorkerRequest, verifyServiceBearerAuthorization, type ServiceBearerOptions } from "../auth/service_bearer.js";
import type { FastifyReply, FastifyRequest } from "fastify";

import { settingsGrants, type SettingsPage } from "./settings_grants.js";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";

export type AdminAccessProvider = {
  roleSql?: () => Promise<LivePostgresSql>;
  broadcastAccessChange?: () => Promise<void> | void;
  backendSetup?: BackendSetup;
  agentActor?: (request: FastifyRequest) => Promise<string | null> | string | null;
  currentEmail: (
    request: FastifyRequest,
  ) => Promise<string | null | undefined> | string | null | undefined;
  isAdminEmail: (email: string) => Promise<boolean> | boolean;
};

export async function requireAdmin(
  request: FastifyRequest,
  reply: FastifyReply,
  provider: AdminAccessProvider,
): Promise<string | undefined> {
  const actor = await provider.agentActor?.(request);
  const email = normalizedEmail(actor ?? await provider.currentEmail(request));
  if (!email) {
    reply.code(401).send({ detail: "Authentication required" });
    return undefined;
  }
  if (!(await provider.isAdminEmail(email))) {
    reply.code(403).send({ detail: "Admin access required" });
    return undefined;
  }
  return email;
}

export async function requireSettingsPage(
  request: FastifyRequest, reply: FastifyReply, provider: AdminAccessProvider, page: SettingsPage,
): Promise<string | undefined> {
  const actor = await provider.agentActor?.(request);
  const agent = actor != null || request.headers["x-soulstream-agent-session-id"] !== undefined;
  const email = normalizedEmail(agent ? actor : await provider.currentEmail(request));
  if (email && await provider.isAdminEmail(email)) return email;
  if (email && !agent && request.method === "GET" && provider.roleSql) {
    const grants = await settingsGrants(await provider.roleSql(), email);
    if (grants.some(grant => grant.settingsId === page)) return email;
  }
  if (!email && !agent) reply.code(401).send({ detail: "Authentication required" });
  else reply.code(403).send({ detail: "Admin access required" });
  return undefined;
}

function normalizedEmail(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const email = value.trim().toLowerCase();
  return email || undefined;
}

const delegatedSummaryWrites = new WeakSet<FastifyRequest>();

export function isDelegatedSummaryWrite(request: FastifyRequest): boolean {
  return delegatedSummaryWrites.has(request);
}

export const plannerAdmins = new WeakMap<FastifyRequest, { kind: "agent" | "browser"; email: string }>();

export function registerAdminSurfaces(app: import("fastify").FastifyInstance, provider: AdminAccessProvider, auth?: ServiceBearerOptions, routes: SetupRoutes = {}) {
  registerSetupChecks(app, provider, routes);
  const surface = /^\/api\/(?:agent-profiles|context-bundles|skill-guides|planner|atom)(?:\/|$)/;
  app.addHook("onRequest", async (request, reply) => {
    const routeUrl = request.routeOptions.url;
    const workerRuntimeSurface = (request.method === "GET" && routeUrl === "/api/agent-profiles/runtime")
      || (request.method === "POST" && routeUrl === "/api/agent-profiles/runtime/steering-turn");
    const profileUseSurface = request.method === "POST" && routeUrl === "/api/agent-profiles/:agent_id/use";
    if (auth && (workerRuntimeSurface || profileUseSurface)) {
      const credential = verifyServiceBearerAuthorization(request.headers.authorization, auth);
      if (workerRuntimeSurface ? isWorkerRequest(request.headers, credential) : credential.ok) return;
    }
    if (routeUrl?.startsWith("/api/planner/")) {
      if (request.headers["x-soulstream-agent-session-id"] !== undefined) {
        const actor = await provider.agentActor?.(request);
        if (!actor || !await provider.isAdminEmail(actor)) return reply.code(403).send({detail:"Admin access required"});
        plannerAdmins.set(request, { kind: "agent", email: actor });
        return;
      }
      if (provider.roleSql && (await multiUserState(await provider.roleSql())).enabled) {
        if (!normalizedEmail(await provider.currentEmail(request))) return reply.code(401).send({detail:"Authentication required"});
        return;
      }
      const email = await requireAdmin(request, reply, provider);
      if (!email) return reply;
      plannerAdmins.set(request, { kind: "browser", email });
      return;
    }
    if (isProfilePut(request)) return;
    if (surface.test(routeUrl ?? "") && !await requireAdmin(request, reply, provider)) return reply;
  });
  app.addHook("preValidation", async (request, reply) => {
    if (!isProfilePut(request)) return;
    const body = request.body;
    if (!isRecord(body) || !("summary_mode" in body || "summary_result_form" in body)) {
      if (!await requireAdmin(request, reply, provider)) return reply;
      return;
    }
    if (request.headers["x-soulstream-agent-session-id"] !== undefined || await provider.agentActor?.(request)) {
      return reply.code(403).send({ detail: "Profile manage access required" });
    }
    const email = normalizedEmail(await provider.currentEmail(request));
    if (!email) return reply.code(401).send({ detail: "Authentication required" });
    if (await provider.isAdminEmail(email)) return;
    const { agent_id: agentId } = request.params as { agent_id: string };
    if (body.expected_version !== null && Object.keys(body).every(key =>
      key === "expected_version" || key === "summary_mode" || key === "summary_result_form")
      && provider.roleSql && await canManageProfile(await provider.roleSql(), email, agentId)) {
      delegatedSummaryWrites.add(request);
      return;
    }
    return reply.code(403).send({ detail: "Profile manage access required" });
  });
}

function isProfilePut(request: FastifyRequest): boolean {
  return request.method === "PUT" && request.routeOptions.url === "/api/agent-profiles/:agent_id";
}
