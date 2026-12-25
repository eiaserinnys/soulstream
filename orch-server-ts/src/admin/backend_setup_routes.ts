import type { FastifyInstance } from "fastify";
import { claudePermissions } from "../usage/account_visibility.js";
import { setupPayload } from "./backend_setup.js";
import type { AdminAccessProvider } from "./admin_access.js";
import type { NodeConnectionSnapshot } from "../node/registry.js";
import type { UsageSummarySnapshot } from "../usage/usage_summary_service.js";
import { normalizeUserPreferences, type UserPreferencesRepository } from "../user/user_preferences_routes.js";

export type BackendSetupRoutes = AdminAccessProvider & {
  preferences: UserPreferencesRepository;
  hasSessions(): Promise<boolean>;
  nodes(): readonly Pick<NodeConnectionSnapshot, "nodeId" | "osPlatform" | "capabilities" | "supportedBackends">[];
  summary(): Pick<UsageSummarySnapshot, "nodes">;
  enabled(): boolean;
};

export const backendSetupAuthRequirements = {
  "GET /api/backend-setup": true,
  "POST /api/backend-setup/skip": true,
} as const;

export function registerBackendSetupRoutes(app: FastifyInstance, options: BackendSetupRoutes) {
  async function access(request: import("fastify").FastifyRequest, reply: import("fastify").FastifyReply) {
    const email = (await options.agentActor?.(request) ?? await options.currentEmail(request))?.trim().toLowerCase();
    if (!email) {
      reply.code(401).send({ detail: "Authentication required" });
      return;
    }
    const admin = await options.isAdminEmail(email);
    const policy = admin ? null : await options.backendSetup?.policy(email) ?? null;
    const { manageableBackends } = setupPayload(admin, policy);
    if (policy?.disabled || !manageableBackends.length) {
      reply.code(403).send({ detail: "Backend setup permission required" });
      return;
    }
    return { email, policy, manageableBackends };
  }
  const prefs = async (email: string) => normalizeUserPreferences((await options.preferences.get(email))?.prefs);
  app.post("/api/backend-setup/skip", async (request, reply) => {
    const caller = await access(request, reply);
    if (!caller) return reply;
    const { email } = caller;
    await options.preferences.put(email, { ...await prefs(email), backendSetupSkipped: true }, { clearBackground: false });
    return { skipped: true };
  });
  app.get("/api/backend-setup", async (request, reply) => {
    const caller = await access(request, reply);
    if (!caller) return reply;
    const { email } = caller;
    const summary = options.summary();
    let usageError = false;
    const nodes = options.nodes().map(node => {
      const usage = summary.nodes.find(row => row.nodeId === node.nodeId)?.providers;
      const backends = (["claude", "codex", "antigravity"] as const).map(id => {
        const provider = usage?.[id];
        const state = id === "antigravity" && node.osPlatform === "win32" ? "unsupported"
          : !node.supportedBackends.includes(id) ? "not_available"
          : id === "antigravity" && !options.enabled() ? "terms_required"
          : provider?.status === "auto" ? "connected"
          : provider?.status === "not_configured" ? "not_connected" : "unknown";
        if (caller.manageableBackends.includes(id) && id !== "antigravity" && state === "unknown" && provider?.status === "error") usageError = true;
        return { id, state, accounts: id === "claude" && state === "connected"
          ? provider?.accounts?.filter(account => {
            if (!caller.policy) return true;
            const flags = claudePermissions(caller.policy, account.id);
            return flags.can_manage || flags.can_use;
          }).map(account => account.email) ?? [] : [] };
      });
      return { name: node.nodeId, system: node.osPlatform ?? "unknown",
        sandbox: node.capabilities?.non_admin_sandbox_v1 === true, backends };
    });
    const rows = nodes.flatMap(node => node.backends);
    const eligible = !rows.some(row => row.state === "connected")
      && !await options.hasSessions() && !(await prefs(email)).backendSetupSkipped;
    const visible = nodes.map(node => ({ ...node, backends: node.backends.filter(row => caller.manageableBackends.includes(row.id)) }));
    const allowed = visible.flatMap(node => node.backends);
    const pending = eligible && (!nodes.length || allowed.some(row => row.id !== "antigravity" && row.state === "unknown"));
    const show = eligible && !pending && allowed.length > 0;
    return { show, pending, usageError, nodes: visible };
  });
}
