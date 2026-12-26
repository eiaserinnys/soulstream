import { evaluateFolders } from "../src/board/folder_policy.js";
import Fastify from "fastify";
import { expect, it, vi } from "vitest";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { createClaudeAuthHarness } from "./node-claude-auth-test-helpers.js";
import { sampleModelCatalogStore } from "./helpers/model_catalog.js";
import { registerNodeClaudeAuthRoutes } from "../src/node/node_claude_auth_routes.js";
import { registerAgentProfileRoutes } from "../src/node/agent_profile_routes.js";
import { registerNodeAgentProfileRoutes } from "../src/node/node_agent_profile_routes.js";
import { registerUsageSummaryRoutes } from "../src/usage/usage_summary_routes.js";
import { UsageSummaryService } from "../src/usage/usage_summary_service.js";
import { NOT_CONFIGURED_PROVIDER_LIMITS as limits } from "../src/usage/provider_usage_wire.js";
import { registerAdminUsersRoutes, type AdminUsersRouteProvider } from "../src/admin/admin_users_routes.js";
import { createBackendSetup } from "../src/admin/backend_setup.js";
import { registerBackendSetupRoutes } from "../src/admin/backend_setup_routes.js";
import { createBackendPermissionResolver, turnIdentity } from "../src/session/backend_permission.js";
import { ModelPresetAvailabilityService } from "../src/model/model_preset_availability.js";
import { executeMcpTool } from "../src/mcp/tool_executor.js";
import type { McpHostOptions } from "../src/mcp/types.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";

const marker = "oauth:" + "c".repeat(64);
const other = "oauth:" + "d".repeat(64);
const node = "fake-node";
const accountKey = "node:" + node;
const rule = { kind: "backend_account", backendId: "codex", accountKey, level: "use", effect: "allow" };
const clean = (value: unknown) =>
  expect(JSON.stringify(value)).not.toMatch(new RegExp(marker + "|" + other + "|identity_hash"));

it("binds each action independently, checks the next turn and keeps labels private across the server", async () => {
  const db = await openIsolatedPostgres();
  const sql = db.sql;
  const logs: string[] = [];
  const app = Fastify({
    logger: {
      stream: {
        write(line: string) {
          logs.push(line);
        },
      },
    },
  });
  let report: string | undefined = marker;
  const harness = createClaudeAuthHarness({
    ackFor: (m) =>
      String(m.type).startsWith("agent_login_")
        ? { type: m.type + "_ack", success: true, data: { state: "done" } }
        : {
            ...(report && (!m.provider || m.provider === "codex") ? { codexIdentity: report } : {}),
            data: m.provider ? limits : { providers: { claude: limits, codex: limits, antigravity: limits } },
          },
  });
  const { registry, bridge } = harness;
  const service = new UsageSummaryService({ registry, bridge, pollIntervalMs: 60000, sharedAccountGroups: [] });
  const lookup = service.codexIdentity;
  const roleSql = async () => sql as unknown as LivePostgresSql;
  const resolve = createBackendPermissionResolver(roleSql, lookup);
  let admin = true;
  const currentEmail = () => (admin ? "admin@test" : "member@test");
  const isAdminEmail = () => admin;
  try {
    const [, member] =
      await sql`INSERT INTO users(email,is_admin) VALUES ('admin@test',true),('member@test',false) RETURNING id`;
    const principal = { kind: "user" as const, id: String(member!.id) };
    const viewer = async () => (admin ? ("admin" as const) : resolve(principal));
    const setup = createBackendSetup({ resolveSql: roleSql }, { recordRefusal: () => {} }, lookup);
    const nodes = () => registry.listConnectedNodes();
    registerAdminUsersRoutes(app, {
      provider: {
        roleSql,
        currentEmail,
        isAdminEmail,
        backendPermissions: resolve,
        connectedNodes: nodes,
        codexIdentity: lookup,
        listUsers: () => [],
        listFolders: () => [],
        broadcastAccessChange: () => {},
      } as unknown as AdminUsersRouteProvider,
    });
    registerBackendSetupRoutes(app, {
      currentEmail,
      isAdminEmail,
      backendSetup: setup,
      nodes,
      summary: () => service.getSummary(),
      preferences: { get: async () => null } as never,
      enabled: () => false,
      hasSessions: async () => true,
    });
    registerUsageSummaryRoutes(app, { viewer, service, replayOnlyForTests: true });
    const modelPresetProvider = new ModelPresetAvailabilityService(registry, service, sampleModelCatalogStore());
    const profiles = { modelPresetProvider, viewer, provider: {} as never };
    registerNodeAgentProfileRoutes(app, profiles);
    registerAgentProfileRoutes(app, {
      repository: {} as never,
      bundleRepository: {} as never,
      portraits: {} as never,
      async turnAccess(_session, host, _ids, _revision, identity) {
        const policy = await createBackendPermissionResolver(
          roleSql,
          turnIdentity(lookup, host!, identity ?? "unknown"),
        )(principal);
        return { nonAdminOwner: true, profileAllowListed: policy.explain("codex", "use", accountKey).allowed };
      },
    });
    const loginRegistry = Object.create(registry);
    loginRegistry.getConnectedNode = () => ({
      ...registry.getConnectedNode(node),
      capabilities: { agent_login_v1: true },
    });
    registerNodeClaudeAuthRoutes(app, {
      ...harness.routeOptions,
      viewer,
      registry: loginRegistry,
      usageSummary: service,
      adminAccess: { currentEmail, isAdminEmail },
      bridge,
    });
    const roles = "/api/admin/roles";
    const explain =
      "/api/admin/access/explain?userId=" + member!.id + "&backendId=codex&action=use&accountKey=" + accountKey;
    let id: string | undefined;
    const save = async (entries: unknown[], status = 200) => {
      const r = await app.inject({
        method: "POST",
        url: roles,
        payload: { id, name: "Test role", entries, replaceBackendEntries: true },
      });
      clean(r.body);
      expect(r.statusCode, r.body).toBe(status);
      if (status === 200) id = r.json().id;
      return r.json();
    };
    const refresh = async (value?: string) => {
      report = value;
      clean(await service.refreshNode(node));
      expect(await lookup(node)).toBe(value ?? "unknown");
    };
    expect(await lookup(node)).toBe("unknown");
    for (const state of [undefined, "signed_out"]) {
      await refresh(state);
      expect(await save([rule], 409)).toMatchObject({ code: "codex_identity_unavailable", accountKey });
      await save([{ ...rule, effect: "deny" }]);
    }
    await refresh(marker);
    const initial = await save([rule]);
    expect(initial.backendEntries[0].identityState).toBe("current");
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${id!},'user',${member!.id})`;
    const policy = () => resolve(principal);
    expect((await policy()).canSetUp("codex", accountKey)).toBe(false);
    const turn = async (value: string) => {
      const response = await app.inject({
        url: "/api/agent-profiles/runtime?turn_session=s",
        headers: {
          "x-soulstream-node-id": node,
          "x-codex-identity": value,
        },
      });
      clean(response.body);
      return response.json().profileAllowListed;
    };
    expect(await turn(marker)).toBe(true);
    expect(await turn(other)).toBe(false);
    expect(await turn("invalid")).toBe(false);
    expect(await lookup(node)).toBe(marker);
    for (const value of [marker, other, "api-key", "signed_out", undefined]) {
      await refresh(value);
      expect((await policy()).explain("codex", "use", accountKey).allowed).toBe(value === marker);
      const result = await save(initial.backendEntries);
      expect(result.backendEntries[0].identityState).toBe(
        value === marker ? "current" : value === other || value === "api-key" ? "different" : "unknown",
      );
      const answer = await app.inject(explain);
      clean(answer.body);
      expect(answer.statusCode, answer.body).toBe(200);
      if (value !== marker)
        expect(answer.json().staleCodex.state).toBe(
          value === other || value === "api-key" ? "different" : "unknown",
        );
    }
    expect(await save([{ ...rule, updateIdentity: true }], 409)).toMatchObject({
      code: "codex_identity_unavailable", accountKey,
    });
    await refresh("api-key");
    const updated = await save([
      { ...rule, updateIdentity: true },
      { ...rule, level: "manage" },
    ]);
    expect(updated.backendEntries.map((r: typeof rule & { identityState: string }) => r.identityState)).toEqual([
      "current",
      "current",
    ]);
    expect((await policy()).canSetUp("codex", accountKey)).toBe(true);
    await refresh(marker);
    expect((await policy()).canSetUp("codex", accountKey)).toBe(false);
    expect((await policy()).explain("codex", "use", accountKey).allowed).toBe(false);
    await sql`UPDATE role_entries SET account_identity_hash='' WHERE role_id=${id!}`;
    expect((await policy()).explain("codex", "use", accountKey).allowed).toBe(false);
    await save([
      { ...rule, effect: "deny" },
      { ...rule, level: "manage", effect: "deny" },
    ]);
    for (const value of [marker, other, "api-key", "signed_out", undefined]) {
      await refresh(value);
      for (const action of ["use", "manage"] as const)
        expect((await policy()).explain("codex", action, accountKey).deciding?.effect).toBe("deny");
    }
    await refresh(marker);
    await save([
      rule,
      { ...rule, level: "manage" },
      { kind: "backend", backendId: "claude", level: "manage", effect: "allow" },
    ]);
    const prefix = "/api/nodes/" + node;
    const login = prefix + "/agent-logins/";
    for (admin of [true, false]) {
      if (!admin) await save([rule], 403);
      for (const url of [
        "/api/usage/summary",
        "/api/usage/stream",
        "/api/usage/refresh",
        prefix + "/provider-usage",
        prefix + "/provider-usage/codex",
        prefix + "/model-presets",
        roles,
        explain,
        "/api/admin/users",
        "/api/backend-setup",
        "/api/backend-setup/account-roles?codex=" + accountKey,
      ]) {
        const r = await app.inject({ method: url.endsWith("refresh") ? "POST" : "GET", url });
        clean(r.body);
        expect(r.statusCode, url + " " + r.body).toBe(!admin && url.startsWith("/api/admin/") ? 403 : 200);
        if (url.endsWith("stream")) expect(r.body).toContain("event: usage_summary");
      }
      const callerInfo = { source: "agent", agent_node: node, agent_id: "test", email: currentEmail() };
      const result = await executeMcpTool(
        {
          cluster: {
            nodeAgentProfiles: profiles,
            readSession: async () => ({ folder_id: "f" }),
            sessions: { router: { waitForNode: async () => {} } },
          },
          resolveSessionOwner: async () => ({ ownerEmail: currentEmail(), callerInfo }),
          resolveOwnerAccess: async () => ({
            restricted: !admin,
            policy: evaluateFolders(
              "owner",
              [{ id: "f", kind: "normal" as const, home_user_id: null, parent_folder_id: null }],
              [{ role_id: "member", resource_id: "f", level: "use" }],
            ),
          }),
        } as unknown as McpHostOptions,
        "list_node_model_presets",
        { node_id: node, detail: true },
        { principal: "internal", callerSessionId: "s", nodeId: node, callerInfo },
      );
      clean(result);
      expect(JSON.stringify(result)).toContain("model_presets");
      const refreshSpy = vi.spyOn(service, "refreshNode");
      if (admin) report = other;
      for (const [method, path] of [
        ["POST", "codex"],
        ["GET", "one"],
        ["POST", "one/code"],
        ["DELETE", "one"],
      ] as const) {
        const r = await app.inject({
          method,
          url: login + path,
          ...(path.endsWith("code") ? { payload: { code: "fake" } } : {}),
        });
        clean(r.body);
        expect(r.statusCode, r.body).toBe(!admin ? 403 : path === "codex" ? 202 : 200);
      }
      expect(refreshSpy).toHaveBeenCalledTimes(admin ? 4 : 0);
      refreshSpy.mockRestore();
      if (admin) {
        expect(await lookup(node)).toBe(other);
        await refresh(marker);
      }
    }
    registry.disconnectNode(node, { connectionId: harness.connectionId });
    expect(await lookup(node)).toBe("unknown");
    expect(logs.length).toBeGreaterThan(0);
    clean(logs);
  } finally {
    await app.close();
    await harness.app.close();
    await db.cleanup();
  }
});
