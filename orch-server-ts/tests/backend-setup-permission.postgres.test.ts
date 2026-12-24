import { request as httpRequest } from "node:http";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { openIsolatedPostgres, type IsolatedPostgres } from "./isolated_postgres_harness.js";
import { registerAdminSurfaces } from "../src/admin/admin_access.js";
import { createBackendSetup, type BackendSetup } from "../src/admin/backend_setup.js";
import {
  registerAntigravityBackendRoutes,
  type AntigravityBackendRoutes,
} from "../src/admin/antigravity_backend_routes.js";
import {
  registerNodeClaudeAuthRoutes,
  type NodeClaudeAuthRouteOptions,
} from "../src/node/node_claude_auth_routes.js";
import { registerClaudeCentralRoutes, type ClaudeCentralRouteService } from "../src/claude_central/routes.js";
import { ClaudeCentralLoginService } from "../src/claude_central/login_service.js";
import { createLiveDashboardAccessProvider } from "../src/runtime/live_dashboard_access_provider.js";
import {
  InMemoryClaudeCentralAccountRepository,
  centralAccountRecord,
} from "./claude-central-test-support.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";

let db: IsolatedPostgres, app: FastifyInstance, setup: BackendSetup, role: string;
const a = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  b = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const central = "/api/claude-auth/central",
  local = "/api/nodes/n/claude-auth",
  agent = "/api/nodes/n/agent-logins";
const terms = "/api/admin/settings/antigravity-backend";
const slots = [
  { name: "central", base: central + "/logins", suffix: "" },
  { name: "computer", base: local + "/logins", suffix: "" },
  { name: "codex", base: agent, suffix: "/codex" },
  { name: "antigravity", base: agent, suffix: "/antigravity" },
];
const user = "first@test",
  other = "second@test",
  admin = "admin@test";
const flows = new Map<string, { login_id: string; state: string; error?: unknown }>();
const connected = new Set<string>();
let repo: InMemoryClaudeCentralAccountRepository;
let profile: string, duplicate: boolean;
const exchange = vi.fn(async () => ({
  statusCode: 200,
  body: { access_token: "fake", refresh_token: "fake" },
}));
const forwarded = vi.fn();
const cancel = vi.fn();
const updatedBy = vi.fn();
let unavailable = false, deferred = false, refreshFailed = false;
let startGate: (() => Promise<void>) | undefined;
beforeAll(async () => {
  db = await openIsolatedPostgres();
  const [r] = await db.sql`INSERT INTO roles(name) VALUES ('Setup') RETURNING id`;
  role = r!.id;
  await db.sql`INSERT INTO users(email,is_admin) VALUES (${user},false),(${other},false),(${admin},true)`;
  await db.sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
 SELECT ${role},'user',id FROM users WHERE email IN (${user},${other})`;
});
afterAll(async () => {
  await db.cleanup();
});
afterEach(async () => {
  await app.close();
});
function grant(backend: string | null = null, key: string | null = null, effect = "allow", level = "manage") {
  const kind = key ? "backend_account" : backend ? "backend" : "backend_root";
  return db.sql`INSERT INTO role_entries(role_id,resource_kind,backend_id,account_key,effect,level)
 VALUES(${role},${kind},${backend},${key},${effect},${level})`;
}
function call(
  url: string,
  method: "GET" | "PATCH" | "DELETE" | "PUT" | "POST" = "GET",
  email = user,
  payload?: Record<string, unknown>,
) {
  return app.inject({ method, url, headers: { user: email }, payload });
}
beforeEach(async () => {
  vi.clearAllMocks();
  flows.clear();
  connected.clear();
  profile = b;
  duplicate = false;
  unavailable = deferred = refreshFailed = false;
  startGate = undefined;
  await db.sql`DELETE FROM role_entries WHERE role_id=${role}`;
  await db.sql`DELETE FROM claude_central_accounts`;
  await db.sql`UPDATE users SET disabled=false WHERE email=${user}`;
  setup = createBackendSetup(
    { resolveSql: async () => db.sql as unknown as LivePostgresSql },
    { recordRefusal: vi.fn() },
  );
  const provider = {
    currentEmail: (req: FastifyRequest) => String(req.headers.user ?? ""),
    isAdminEmail: (email: string) => email === admin,
    backendSetup: setup,
  };
  repo = new InMemoryClaudeCentralAccountRepository([centralAccountRecord({ id: a })]);
  const service = new ClaudeCentralLoginService({
    repository: repo,
    clientId: () => "fake",
    tokenExchange: exchange,
    fetchProfile: async () => ({ status: 200, body: { account: { uuid: profile }, email: "private@test" } }),
  });
  const centralService = {
    startLogin: service.start.bind(service),
    submitLoginCode: service.submitCode.bind(service),
    getLogin: service.status.bind(service),
    cancelLogin: (id: string) => {
      cancel(id);
      return service.cancel(id);
    },
    getAccountList: async () => ({ accounts: [] }),
    patchAccount: async () => ({ accounts: [] }),
    deleteAccount: async (id: string) => repo.accounts.delete(id),
    getSettings: async () => ({}),
    updateSettings: async () => ({}),
  } as unknown as ClaudeCentralRouteService;
  const nodes = ["n", "m"].map((nodeId) => ({
    nodeId,
    capabilities: { agent_login_v1: true, claude_account_pool_v1: true },
  }));
  const nodeRoutes = {
    adminAccess: provider,
    registry: {
      getConnectedNode: (id: string) => nodes.find((n) => n.nodeId === id),
      listConnectedNodes: () => nodes,
      createCommand: (nodeId: string, cmd: object) => ({ ...cmd, nodeId }),
    },
    usageSummary: { refreshNode: async () => {
      if (refreshFailed) throw new Error("Usage unavailable");
      return { nodes: [] };
    } },
    bridge: {
      async sendPendingCommand({
        command: c,
      }: {
        command: { type: string; login_id: string; nodeId: string };
      }) {
        if (c.type.endsWith("_start")) {
          await startGate?.();
          const id = crypto.randomUUID();
          flows.set(id, { login_id: id, state: "url_ready" });
          return { success: true, data: flows.get(id) };
        }
        if (c.type === "claude_auth_accounts_list" && c.nodeId === "m" && unavailable)
          throw new Error("Worker timed out");
        if (c.type === "claude_auth_account_delete" && deferred)
          return { success: true, data: { deferred: true } };
        if (c.type.includes("_account"))
          return { success: true, data: { accounts: connected.has(c.nodeId) ? [{ id: a }] : [] } };
        const flow = flows.get(c.login_id);
        if (!flow) return { success: false, error: { code: "login_not_found" } };
        if (c.type.endsWith("_cancel")) {
          cancel(c.login_id);
          flow.state = "cancelled";
        }
        if (c.type.endsWith("_submit_code")) {
          forwarded(c.login_id);
          if (duplicate) {
            flow.error = { code: "account_exists", existing_account_id: a };
            return { success: false, error: flow.error };
          }
          flow.state = "done";
        }
        return { success: true, data: flow };
      },
    },
  } as unknown as NodeClaudeAuthRouteOptions;
  app = Fastify();
  registerAdminSurfaces(app, provider, undefined, {
    nodeClaudeAuthRoutes: nodeRoutes,
    claudeCentralRoutes: { service: centralService },
  });
  registerClaudeCentralRoutes(app, { service: centralService });
  registerNodeClaudeAuthRoutes(app, nodeRoutes);
  registerAntigravityBackendRoutes(app, {
    ...provider,
    service: {
      get: async () => ({}),
      put: async (input: { updatedBy: string }) => {
        updatedBy(input.updatedBy);
        return {};
      },
    },
  } as unknown as AntigravityBackendRoutes);
});
async function matrix(expected: number, email = user) {
  for (const base of [central, local]) {
    for (const response of [
      await call(base + "/accounts", "GET", email),
      await call(base + "/accounts/" + a, "PATCH", email, { priority: 2 }),
      await call(base + "/logins", "POST", email, { account_id: a }),
      await call(base + "/logins", "POST", email, {}),
      await call(base + "/accounts/" + a, "DELETE", email),
    ])
      expect(response.statusCode, response.body).toBe(
        expected === 200 && response.statusCode === 202 ? 202 : expected,
      );
  }
  for (const response of [
    await call(central + "/settings", "GET", email),
    await call(central + "/settings", "PUT", email, { default_receive: true }),
  ])
    expect(response.statusCode, response.body).toBe(expected);
}
it("isolates backend grants and checks terms attribution", async () => {
  await grant("codex");
  const id = (await call(agent + "/codex", "POST")).json().login_id;
  expect((await call(agent + "/" + id)).statusCode).toBe(200);
  expect((await call(agent + "/" + id, "DELETE")).statusCode).toBe(200);
  await matrix(403);
  expect((await call(terms)).statusCode).toBe(403);
  expect((await call(terms, "PUT", user, {})).statusCode).toBe(403);
  expect((await call(agent + "/antigravity", "POST")).statusCode).toBe(403);
  await grant();
  await matrix(200);
  expect((await call(terms)).statusCode).toBe(200);
  expect((await call(terms, "PUT", user, {})).statusCode).toBe(200);
  expect(updatedBy).toHaveBeenCalledWith(user);
  expect((await call(agent + "/antigravity", "POST")).statusCode).toBe(202);
  await grant("claude", null, "deny");
  await matrix(403);
});
it("requires explicit setup even with Use and preserves Admin access", async () => {
  for (const level of ["none", "use"]) {
    if (level === "use") await grant(null, null, "allow", "use");
    await matrix(403);
    for (const url of [terms, agent + "/codex", agent + "/antigravity"])
      expect((await call(url, url === terms ? "GET" : "POST")).statusCode).toBe(403);
  }
  await matrix(200, admin);
  expect((await call(terms, "PUT", admin, {})).statusCode).toBe(200);
  for (const p of ["codex", "antigravity"])
    expect((await call(agent + "/" + p, "POST", admin)).statusCode).toBe(202);
});
it("applies account denial before account lookup", async () => {
  await grant("claude");
  await grant("claude", b, "deny");
  for (const base of [central, local]) {
    for (const [key, status] of [
      [b, 403],
      [a, 200],
    ] as const) {
      expect((await call(base + "/accounts/" + key, "PATCH", user, { enabled: true })).statusCode).toBe(
        status,
      );
      expect((await call(base + "/logins", "POST", user, { account_id: key })).statusCode).toBe(
        status === 200 ? 202 : 403,
      );
      expect((await call(base + "/accounts/" + key, "DELETE")).statusCode).toBe(status);
    }
  }
});
for (const { base, suffix, name } of slots) {
  const start = (email = user) => call(base + suffix, "POST", email, {});
  const code = (url: string, email = user) => call(url + "/code", "POST", email, { code: "private" });
  it(name + " protects its slot and reuses it after completion", async () => {
    await grant();
    const first = await start();
    expect(first.statusCode).toBe(202);
    const id = first.json().login_id,
      url = base + "/" + id;
    if (base !== central + "/logins") expect((await call(url.replace("/n/", "/m/"))).statusCode).toBe(404);
    for (const res of [
      await call(url, "GET", other),
      await code(url, other),
      await call(url, "DELETE", other),
    ]) {
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe("BACKEND_SETUP_DENIED");
    }
    const conflict = await start(other);
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toEqual({ code: "login_in_progress" });
    if (base === agent)
      expect(
        (await call(agent + (suffix === "/codex" ? "/antigravity" : "/codex"), "POST", other)).statusCode,
      ).toBe(409);
    expect(cancel).not.toHaveBeenCalled();
    expect((await code(url)).json().state).toBe("done");
    expect((await start(other)).statusCode).toBe(202);
  });
  it(name + " serializes simultaneous starts and allows starter or Admin replacement", async () => {
    await grant();
    const pair = await Promise.all([start(), start(other)]);
    expect(pair.map((r) => r.statusCode).sort()).toEqual([202, 409]);
    const winner = pair[0].statusCode === 202 ? user : other;
    const original = pair.find((r) => r.statusCode === 202)!.json().login_id;
    const next = await start(winner);
    expect(next.statusCode).toBe(202);
    expect((await call(base + "/" + original, "GET", winner)).statusCode).toBe(404);
    const adminStart = await start(admin);
    expect(adminStart.statusCode).toBe(202);
    expect((await start()).statusCode).toBe(409);
    expect((await call(base + "/" + next.json().login_id, "GET", winner)).statusCode).toBe(404);
    if (base === agent || base.startsWith(local)) {
      flows.get(adminStart.json().login_id)!.state = "done";
      expect((await start()).statusCode).toBe(202);
    }
  });
  for (const disabled of [false, true])
    it(name + " cancels automatically after " + (disabled ? "disable" : "revocation"), async () => {
      await grant();
      const id = (await start()).json().login_id,
        url = base + "/" + id;
      if (disabled) await db.sql`UPDATE users SET disabled=true WHERE email=${user}`;
      else await db.sql`DELETE FROM role_entries WHERE role_id=${role}`;
      await setup.notify();
      expect(cancel).toHaveBeenCalledWith(id);
      expect((await call(url)).statusCode).toBe(403);
      expect((await code(url)).statusCode).toBe(403);
      expect(forwarded).not.toHaveBeenCalled();
      expect(exchange).not.toHaveBeenCalled();
      expect((await call(url, "DELETE")).statusCode).toBe(disabled ? 403 : 200);
      expect(
        (await db.sql`SELECT action FROM audit_entries WHERE action='backend.login.revoked_in_flight'`)
          .length,
      ).toBeGreaterThan(0);
    });
  it(name + " checks again before forwarding code without a notification", async () => {
    await grant();
    const id = (await start()).json().login_id;
    await db.sql`DELETE FROM role_entries WHERE role_id=${role}`;
    expect((await code(base + "/" + id)).statusCode).toBe(403);
    expect(cancel).toHaveBeenCalledWith(id);
    expect(forwarded).not.toHaveBeenCalled();
    expect(exchange).not.toHaveBeenCalled();
  });
}
for (const base of [central, local])
  it(base + " redacts duplicates from both errors and status", async () => {
    await grant("claude");
    await grant("claude", a, "deny");
    duplicate = true;
    profile = a;
    for (const who of [user, admin]) {
      const id = (await call(base + "/logins", "POST", who, {})).json().login_id;
      const url = base + "/logins/" + id;
      const res = await call(url + "/code", "POST", who, { code: "fake" });
      expect(res.statusCode, res.body).toBe(409);
      expect(res.json().code).toBe("account_exists");
      const status = await call(url, "GET", who);
      expect(status.statusCode).toBe(200);
      expect(status.json().error.code).toBe("account_exists");
      for (const response of [res, status]) {
        expect(response.body.includes("existing_account_id")).toBe(who === admin);
        expect(response.body.includes(a)).toBe(who === admin);
      }
    }
  });
it("preserves Deny, deletes only final Allow and checks a removed account on re-add", async () => {
  await grant("claude");
  await grant("claude", a, "allow", "use");
  await grant("claude", a);
  const [denied] = await db.sql`INSERT INTO roles(name) VALUES ('Blocked') RETURNING id`;
  await db.sql`INSERT INTO role_entries(role_id,resource_kind,backend_id,account_key,level,effect)
  VALUES(${denied!.id},'backend_account','claude',${a},'manage','deny')`;
  await db.sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) SELECT ${denied!.id},'user',id FROM users WHERE email=${user}`;
  const rules = () => db.sql`SELECT effect FROM role_entries WHERE account_key=${a}`;
  await db.sql`INSERT INTO claude_central_accounts(id,email) VALUES(${a},'fake@test')`;
  expect((await call(local + "/accounts/" + a, "DELETE", admin)).statusCode).toBe(200);
  expect(await rules()).toHaveLength(3);
  await db.sql`DELETE FROM claude_central_accounts`;
  connected.add("m");
  expect((await call(central + "/accounts/" + a, "DELETE", admin)).statusCode).toBe(200);
  expect(await rules()).toHaveLength(3);
  connected.clear();
  expect((await call(local + "/accounts/" + a, "DELETE", admin)).statusCode).toBe(200);
  expect(await rules()).toEqual([{ effect: "deny" }]);
  profile = a;
  const id = (await call(central + "/logins", "POST", user, {})).json().login_id;
  const rejected = await call(central + "/logins/" + id + "/code", "POST", user, { code: "fake" });
  expect(rejected.statusCode).toBe(403);
  expect(rejected.body).not.toContain("private@test");
  expect(repo.accounts.size).toBe(0);
  expect(await rules()).toEqual([{ effect: "deny" }]);
  await db.sql`DELETE FROM role_assignments WHERE role_id=${denied!.id}`;
});
it("a completed login never changes account grants", async () => {
  await grant();
  await grant("claude", b);
  const id = (await call(central + "/logins", "POST", user, {})).json().login_id;
  expect((await call(central + "/logins/" + id + "/code", "POST", user, { code: "fake" })).json().state).toBe(
    "done",
  );
  expect(await db.sql`SELECT effect FROM role_entries WHERE account_key=${b}`).toEqual([{ effect: "allow" }]);
});
it("returns dashboard setup capabilities for admins, no grant, backend and single account", async () => {
  const dashboard = createLiveDashboardAccessProvider({
    backendSetup: setup,
    configProvider: {} as never,
    jwt: {} as never,
    nodeCredentials: null,
    repository: { findUserByEmail: (email) => ({ email, isAdmin: email === admin, allowedFolderIds: [] }) },
  });
  async function check(email: string, manageableBackends: string[], canManageAccounts: boolean) {
    expect(await dashboard.userPayloadExtra({ email })).toMatchObject({
      manageableBackends,
      canManageAccounts,
    });
  }
  await check(admin, ["claude", "codex", "antigravity"], true);
  await check(user, [], false);
  await grant("claude", a);
  await check(user, [], true);
  expect((await call(local + "/accounts")).statusCode).toBe(200);
  expect((await call(local + "/logins", "POST", user, {})).statusCode).toBe(403);
  await grant("codex");
  await check(user, ["codex"], true);
});
it("releases a failed start and checks permission before disclosing a busy slot", async () => {
  await grant();
  expect((await call(central + "/logins", "POST", user, { account_id: b })).statusCode).toBe(404);
  expect((await call(central + "/logins", "POST", admin, {})).statusCode).toBe(202);
  await grant("claude", null, "deny");
  expect((await call(central + "/logins", "POST", user, {})).statusCode).toBe(403);
});
it("never grants setup to a non-admin agent or anonymous caller", async () => {
  await grant();
  const url = central + "/accounts";
  expect((await call(url, "GET", "")).statusCode).toBe(401);
  expect(
    (await app.inject({ url, headers: { user, "x-soulstream-agent-session-id": "agent" } })).statusCode,
  ).toBe(403);
});
it("checks an individual computer grant independently of backend setup", async () => {
  await grant("antigravity", "node:n");
  expect((await call(agent + "/antigravity", "POST")).statusCode).toBe(202);
  expect((await call(agent.replace("/n/", "/m/") + "/antigravity", "POST")).statusCode).toBe(403);
  expect((await call(terms)).statusCode).toBe(403);
});

it("releases a disconnected socket's start only after the worker settles", async () => {
  await grant();
  let enter!: () => void, finish!: () => void, closed!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const gate = new Promise<void>(resolve => { finish = resolve; });
  const disconnected = new Promise<void>(resolve => { closed = resolve; });
  startGate = () => { enter(); return gate; };
  app.server.once("request", (_request, response) => response.once("close", closed));
  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  const url = agent + "/codex";
  const client = httpRequest(address + url, { method: "POST", headers: { user } });
  client.on("error", () => {}).end();
  await entered;
  client.destroy();
  await disconnected;
  try {
    expect((await call(url, "POST", admin)).statusCode).toBe(409);
  } finally {
    finish();
  }
  await vi.waitFor(async () => {
    expect((await call(url, "POST", user)).statusCode).toBe(202);
  });
  expect((await call(url, "POST", other)).statusCode).toBe(409);
  expect((await call(url, "POST", admin)).statusCode).toBe(202);
});

for (const mode of ["unavailable worker", "deferred removal"]) {
  it("audits successful deletion and retries cleanup after " + mode, async () => {
    await grant("claude", a);
    await grant("claude", a, "deny", "use");
    deferred = mode === "deferred removal";
    unavailable = !deferred;
    if (deferred) connected.add("n");
    const rules = () => db.sql`SELECT effect FROM role_entries WHERE role_id=${role} AND account_key=${a}`;
    const audits = () => db.sql`SELECT action FROM audit_entries WHERE action='backend.setup.delete'`;
    const before = (await audits()).length;
    const response = await call((deferred ? local : central) + "/accounts/" + a, "DELETE", admin);
    expect(response.statusCode, response.body).toBe(200);
    expect(await audits()).toHaveLength(before + 1);
    expect(await rules()).toHaveLength(2);
    unavailable = false;
    connected.clear();
    await vi.waitFor(async () => expect(await rules()).toEqual([{ effect: "deny" }]), { timeout: 2500 });
  });
}

it("keeps the successful worker delete when its usage refresh fails", async () => {
  await grant("claude", a);
  refreshFailed = true;
  const result = await call(local + "/accounts/" + a, "DELETE", admin);
  expect(result.statusCode).toBe(200);
  expect(result.json().accounts).toEqual([]);
  expect(await db.sql`SELECT effect FROM role_entries WHERE role_id=${role} AND account_key=${a}`).toHaveLength(0);
});
