import type { FastifyInstance } from "fastify";
import { requireAdmin, type AdminAccessProvider } from "./admin_access.js";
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
  const prefs = async (email: string) => normalizeUserPreferences((await options.preferences.get(email))?.prefs);
  app.post("/api/backend-setup/skip", async (request, reply) => {
    const email = await requireAdmin(request, reply, options);
    if (!email) return reply;
    await options.preferences.put(email, { ...await prefs(email), backendSetupSkipped: true }, { clearBackground: false });
    return { skipped: true };
  });
  app.get("/api/backend-setup", async (request, reply) => {
    const email = await requireAdmin(request, reply, options);
    if (!email) return reply;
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
        if (id !== "antigravity" && state === "unknown" && provider?.status === "error") usageError = true;
        return { id, state, accounts: id === "claude" && state === "connected"
          ? provider?.accounts?.map(account => account.email) ?? [] : [] };
      });
      return { name: node.nodeId, system: node.osPlatform ?? "unknown",
        sandbox: node.capabilities?.non_admin_sandbox_v1 === true, backends };
    });
    const rows = nodes.flatMap(node => node.backends);
    const eligible = !rows.some(row => row.state === "connected")
      && !await options.hasSessions() && !(await prefs(email)).backendSetupSkipped;
    const pending = eligible && (!nodes.length || rows.some(row => row.id !== "antigravity" && row.state === "unknown"));
    const show = eligible && !pending && rows.some(row => ["terms_required", "not_connected"].includes(row.state));
    return { show, pending, usageError, nodes };
  });
}
