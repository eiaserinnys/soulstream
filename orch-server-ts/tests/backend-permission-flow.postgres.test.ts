import Fastify from "fastify";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { registerClaudeCentralRoutes, type ClaudeCentralRouteService } from "../src/claude_central/routes.js";
import { registerUsageSummaryRoutes } from "../src/usage/usage_summary_routes.js";
import { createBackendPermissionResolver } from "../src/session/backend_permission.js";
import { createAccessChangeNotifier } from "../src/runtime/access_change_notifier.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { summarizeProvider } from "../src/usage/usage_summary_service.js";
import { NOT_CONFIGURED_PROVIDER_LIMITS } from "../src/usage/provider_usage_wire.js";
const a = "a0000000-0000-4000-8000-000000000001",
  b = "b0000000-0000-4000-8000-000000000002";
const accounts = [a, b].map((id) => ({
  id,
  email: id === a ? "a@example.org" : "secret@example.org",
  enabled: true,
  auth_state: "ok" as const,
  plan: null,
  priority: null,
  blocked: null,
  active_sessions: 0,
  observed_at: null,
  usage: {
    five_hour: { used_percent: id === a ? 32 : 2, resets_at: "2099-01-01T00:00:00Z" },
    seven_day: {
      used_percent: id === a ? 60 : 1,
      resets_at: id === a ? "2099-02-01T00:00:00Z" : "2099-03-01T00:00:00Z",
    },
  },
}));
const raw = {
  ...NOT_CONFIGURED_PROVIDER_LIMITS,
  status: "auto" as const,
  weeklyUsedPercent: 1,
  mode: "pool" as const,
  accounts,
  pool: null,
  scoped_pools: {},
};
import { expect, it } from "vitest";
import { registerRoleRoutes } from "../src/admin/role_routes.js";
import { registerSetupChecks } from "../src/admin/backend_setup_checks.js";
import { createBackendSetup } from "../src/admin/backend_setup.js";
import { resolveAgentEffectivePermission } from "../src/session/agent_effective_permission.js";
import { SessionCommandRouter, selectTurnAccounts } from "../src/session/session_command_router.js";
import { InMemoryNodeRegistry } from "../src/node/registry.js";
import { allowsAccount } from "@soulstream/wire-schema/account-scope";

it("uses saved role rules for launch, worker scope, usage and setup", async () => {
  const { sql, cleanup } = await openIsolatedPostgres();
  const app = Fastify();
  try {
    const [member] =
      await sql`INSERT INTO users(email,is_admin) VALUES('member@test',false),('admin@test',true) RETURNING id`;
    const [profile] =
      await sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id) VALUES('test','Test',${member!.id}) RETURNING principal_id`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) SELECT id,'agent_profile',${profile!.principal_id} FROM roles WHERE system_key='admin'`;
    const resolveSql = async () => sql as unknown as LivePostgresSql;
    const resolve = createBackendPermissionResolver(resolveSql, async () => null);
    const viewer = () => resolve({ kind: "user", id: member!.id });
    registerRoleRoutes(app, {
      roleSql: resolveSql,
      currentEmail: () => "admin@test",
      isAdminEmail: () => true,
      broadcastAccessChange: () => {},
    });
    const setup = createBackendSetup({ resolveSql }, { recordRefusal: async () => {} });
    registerSetupChecks(
      app,
      { currentEmail: () => "member@test", isAdminEmail: () => false, backendSetup: setup },
      {},
    );
    registerClaudeCentralRoutes(app, {
      viewer,
      service: {
        getAccountList: async () => raw,
        patchAccount: async () => raw,
      } as unknown as ClaudeCentralRouteService,
    });
    registerUsageSummaryRoutes(app, {
      viewer,
      accessChanges: createAccessChangeNotifier(),
      service: {
        getSummary: () => ({
          generatedAt: "now",
          collectedAt: null,
          nodes: [
            {
              nodeId: "local",
              stale: false,
              staleSince: null,
              fetchedAt: null,
              providers: {
                claude: summarizeProvider(raw, null, false),
                codex: null,
                antigravity: null,
                opencode_go: null,
              },
            },
          ],
        }),
        collectOnce: async () => {},
        subscribe: () => () => {},
      },
    });
    const registry = new InMemoryNodeRegistry();
    registry.registerNode({
      type: "node_register",
      node_id: "local",
      agents: [{ id: "test", backend: "claude" }],
      supported_backends: ["claude"],
      capabilities: { account_scope_v1: true, non_admin_sandbox_v1: true },
    });
    const node = registry.getConnectedNode("local")!;
    const router = new SessionCommandRouter({
      registry,
      resolveExecutionTier: async (id, launch) => {
        const permission = await resolveAgentEffectivePermission(sql, id, launch);
        return {
          tier: "restricted",
          steeringNextTurn: false,
          backend: "claude",
          accounts: {
            scopes: await permission.resolveAccountScopes(resolve),
            customEndpoint: () => false,
            reportDenied: () => {},
          },
        };
      },
    });
    const start = async () => {
      await router.prepareExecutionCommand(node, {
        type: "create_session",
        agentSessionId: "new",
        profile: "test",
        caller_info: { email: "member@test" },
      });
      const turn = await selectTurnAccounts([], node, async () => ({
        backend: "claude",
        accounts: {
          scopes: await (await resolveAgentEffectivePermission(sql, "s")).resolveAccountScopes(resolve),
          customEndpoint: () => false,
          reportDenied: () => {},
        },
      }));
      return turn.accounts.scopes.claude;
    };
    const save = async (entries: unknown[], id?: string) => {
      const r = await app.inject({
        method: "POST",
        url: "/api/admin/roles",
        payload: { id, name: "Team", entries, replaceBackendEntries: true },
      });
      expect(r.statusCode, r.body).toBe(200);
      return r.json().id;
    };
    const all = { kind: "backend", backendId: "claude", effect: "allow", level: "use" };
    const deny = { ...all, kind: "backend_account", accountKey: b, effect: "deny" };
    const id = await save([all]);
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES(${id},'user',${member!.id})`;
    await sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id) VALUES('s','test',${member!.id})`;
    const usage = async () =>
      (await app.inject("/api/usage/summary")).json().nodes[0].providers.claude.accounts;
    expect(await usage()).toHaveLength(2);
    await save([{ ...all, kind: "backend_account", accountKey: a }], id);
    expect(await start()).toEqual({ kind: "accounts", accountIds: [a] });
    expect(await usage()).toMatchObject([{ id: a }]);
    await save([all, deny, { ...all, level: "manage" }, { ...deny, level: "manage" }], id);
    const scope = await start();
    expect(scope).toEqual({ kind: "all_except", deniedAccountIds: [b] });
    expect(await usage()).toMatchObject([{ id: a }]);
    const c = "c0000000-0000-4000-8000-000000000003";
    accounts.push({ ...accounts[0]!, id: c });
    expect(allowsAccount(scope, c)).toBe(true);
    expect(await usage()).toMatchObject([{ id: a }, { id: c }]);
    const base = "/api/claude-auth/central";
    expect((await app.inject(base + "/accounts")).json().accounts).toMatchObject([{ id: a }, { id: c }]);
    for (const method of ["PATCH", "DELETE", "POST"] as const) {
      const res = await app.inject({
        method,
        url: base + (method === "POST" ? "/logins" : "/accounts/" + b),
        payload: method === "POST" ? { account_id: b } : method === "PATCH" ? { enabled: false } : undefined,
      });
      expect(res.statusCode, res.body).toBe(403);
    }
    expect(
      (await app.inject({ method: "PATCH", url: base + "/accounts/" + a, payload: { enabled: false } }))
        .statusCode,
    ).toBe(200);
  } finally {
    await app.close();
    await cleanup();
  }
});
