import { registerSetupChecks } from "./backend_setup_checks.js";
import type { SetupRoutes } from "./backend_logins.js";
import type { BackendSetup } from "./backend_setup.js";
import { isWorkerRequest, verifyServiceBearerAuthorization, type ServiceBearerOptions } from "../auth/service_bearer.js";
import type { FastifyReply, FastifyRequest } from "fastify";

export type AdminAccessProvider = {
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

function normalizedEmail(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const email = value.trim().toLowerCase();
  return email || undefined;
}

export function registerAdminSurfaces(app: import("fastify").FastifyInstance, provider: AdminAccessProvider, auth?: ServiceBearerOptions, routes: SetupRoutes = {}) {
  registerSetupChecks(app, provider, routes);
  const surface = /^\/api\/(?:agent-profiles|context-bundles|skill-guides|pages|planner|atom)(?:\/|$)/;
  app.addHook("onRequest", async (request, reply) => {
    const routeUrl = request.routeOptions.url;
    const workerRuntimeSurface = (request.method === "GET" && routeUrl === "/api/agent-profiles/runtime")
      || (request.method === "POST" && routeUrl === "/api/agent-profiles/runtime/steering-turn");
    const profileUseSurface = request.method === "POST" && routeUrl === "/api/agent-profiles/:agent_id/use";
    if (auth && (workerRuntimeSurface || profileUseSurface)) {
      const credential = verifyServiceBearerAuthorization(request.headers.authorization, auth);
      if (workerRuntimeSurface ? isWorkerRequest(request.headers, credential) : credential.ok) return;
    }
    if (surface.test(routeUrl ?? "") && !await requireAdmin(request, reply, provider)) return reply;
  });
}
