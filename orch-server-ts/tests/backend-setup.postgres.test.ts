import { InMemoryNodeRegistry } from "../src/node/registry.js";
import Fastify from "fastify";
import { expect, it } from "vitest";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { registerBackendSetupRoutes, type BackendSetupRoutes } from "../src/admin/backend_setup_routes.js";
import { registerUserPreferencesRoutes } from "../src/user/user_preferences_routes.js";
import { createLiveUserPreferencesRepository } from "../src/runtime/live_user_preferences_repository.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";

it("decides from advertised computers, usage, session history and individual preferences", async () => {
  const db = await openIsolatedPostgres();
  const app = Fastify();
  try {
    await db.sql`INSERT INTO users(email) VALUES ('a@example.test'), ('b@example.test')`;
    const preferences = createLiveUserPreferencesRepository({ sqlResolver: {
      resolveSql: async () => db.sql as unknown as LivePostgresSql, close: async () => {},
    } });
    let email = "a@example.test";
    const registry = new InMemoryNodeRegistry({ antigravityEnabled: () => false });
    const computer = { type: "node_register" as const, node_id: "desk", os_platform: "linux", supported_backends: ["claude","codex","antigravity"] };
    let status = "error";
    const sampled = ["desk"];
    registerBackendSetupRoutes(app, {
      currentEmail: () => email, isAdminEmail: value => value !== "member@example.test", preferences,
      nodes: () => registry.listConnectedNodesAdvertised(), enabled: () => false,
      hasSessions: async () => (await db.sql`SELECT 1 FROM sessions LIMIT 1`).length > 0,
      summary: () => ({ nodes: sampled.map(nodeId => ({
        nodeId, providers: { claude: { status }, codex: { status: "not_configured" } },
      })) } as unknown as ReturnType<BackendSetupRoutes["summary"]>),
    });
    registerUserPreferencesRoutes(app, { repository: preferences, resolveAuthenticatedEmail: () => email });
    const url = "/api/backend-setup";
    const read = async () => (await app.inject(url)).json();
    expect((await read()).show).toBe(false);
    registry.registerNode(computer);
    expect(await read()).toMatchObject({ pending: true, show: false });
    expect((await read()).usageError).toBe(true);
    status = "auto";
    expect((await read()).show).toBe(false);
    status = "not_configured";
    expect((await read()).show).toBe(true);
    expect((await read()).nodes[0].backends[2].state).toBe("terms_required");
    registry.registerNode({ ...computer, os_platform: "win32" });
    registry.registerNode({ type: "node_register", node_id: "old", supported_backends: ["claude", "codex"] });
    const result = await read();
    expect(result.nodes[0].backends[2].state).toBe("unsupported");
    expect(result.nodes[1].system).toBe("unknown");
    expect(result.nodes[1].backends[2].state).toBe("not_available");
    expect(result.pending).toBe(true);
    expect(result.usageError).toBe(false);
    sampled.push("old");
    expect((await read()).show).toBe(true);
    expect((await app.inject({ method: "POST", url: url + "/skip" })).statusCode).toBe(200);
    expect((await read()).show).toBe(false);
    expect((await app.inject({ method: "PUT", url: "/api/user/preferences", payload: { appearance: "dark" } })).statusCode).toBe(200);
    expect((await read()).show).toBe(false);
    email = "member@example.test";
    expect((await app.inject(url)).statusCode).toBe(403);
    email = "b@example.test";
    expect((await read()).show).toBe(true);
    await db.sql`INSERT INTO sessions(session_id,status) VALUES ('setup-test','running')`;
    expect((await read()).show).toBe(false);
  } finally {
    await app.close();
    await db.cleanup();
  }
}, 120000);

it("scopes startup and Skip independently of global connectivity", async () => {
  const db = await openIsolatedPostgres();
  const app = Fastify();
  try {
    await db.sql`INSERT INTO users(email) VALUES ('setup@example.test'), ('admin@example.test')`;
    let email = "setup@example.test";
    let backend = "codex";
    let connected = false;
    let deniedNode = false;
    const policy = {
      canManageAny: (id: string) => id === backend,
      canSetUp: (id: string, key?: string) => id === backend && key !== "hidden" && !(deniedNode && key === "node:desk"),
      useScope: () => ({ kind: "accounts", accountIds: [] }),
    };
    registerBackendSetupRoutes(app, {
      currentEmail: () => email, isAdminEmail: value => value === "admin@example.test",
      backendSetup: { policy: async () => policy } as unknown as BackendSetupRoutes["backendSetup"],
      preferences: createLiveUserPreferencesRepository({ sqlResolver: {
        resolveSql: async () => db.sql as unknown as LivePostgresSql, close: async () => {},
      } }),
      nodes: () => [{ nodeId: "desk", osPlatform: "linux", capabilities: {}, supportedBackends: ["claude", "codex"] }],
      enabled: () => false, hasSessions: async () => false,
      summary: () => ({ nodes: [{ nodeId: "desk", providers: {
        claude: { status: connected ? "auto" : "not_configured", accounts: [
          { id: "hidden", email: "private" }, { id: "visible", email: "shared" },
        ] }, codex: { status: "not_configured" },
      } }] } as unknown as ReturnType<BackendSetupRoutes["summary"]>),
    });
    const url = "/api/backend-setup";
    const read = async () => (await app.inject(url)).json();
    expect(await read()).toMatchObject({ show: true, nodes: [{ backends: [{ id: "codex" }] }] });
    deniedNode = true;
    expect(await read()).toMatchObject({ show: false, nodes: [] });
    deniedNode = false;
    connected = true;
    expect((await read()).show).toBe(false);
    backend = "claude";
    expect((await read()).nodes[0].backends[0].accounts).toEqual(["shared"]);
    connected = false;
    backend = "antigravity";
    expect((await read()).show).toBe(true);
    backend = "codex";
    expect((await app.inject({ method: "POST", url: url + "/skip" })).statusCode).toBe(200);
    expect((await read()).show).toBe(false);
    email = "admin@example.test";
    expect((await read()).show).toBe(true);
  } finally {
    await app.close();
    await db.cleanup();
  }
}, 120000);

it("names only applicable roles on manageable accounts, including unassigned roles", async () => {
  const db = await openIsolatedPostgres();
  const app = Fastify();
  try {
    const { sql } = db;
    const resolver = { resolveSql: async () => sql as unknown as LivePostgresSql, close: async () => {} };
    const { createBackendSetup } = await import("../src/admin/backend_setup.js");
    const [user] = await sql`INSERT INTO users(email) VALUES ('manager@test') RETURNING id`;
    const [manager, all, stale, blocked] = await sql`INSERT INTO roles(name)
      VALUES ('Setup'),('All backends'),('Old login'),('Restricted') RETURNING id`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${manager!.id},'user',${user!.id})`;
    await sql`INSERT INTO role_entries(role_id,resource_kind,backend_id,account_key,level,effect,account_identity_hash) VALUES
      (${manager!.id},'backend','codex',null,'manage','allow',null),
      (${manager!.id},'backend_account','codex','node:hidden','manage','deny',null),
      (${all!.id},'backend_root',null,null,'use','allow',null),
      (${stale!.id},'backend_account','codex','node:desk','use','allow','oauth:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
      (${blocked!.id},'backend_root',null,null,'use','allow',null),
      (${blocked!.id},'backend','codex',null,'use','deny',null),
      (${blocked!.id},'backend_account','claude','abc','use','deny',null)`;
    let email = "manager@test";
    registerBackendSetupRoutes(app, {
      currentEmail: () => email, isAdminEmail: value => value === "admin@test",
      backendSetup: createBackendSetup(resolver, { recordRefusal: () => {} }, async () => "oauth:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"),
      preferences: createLiveUserPreferencesRepository({ sqlResolver: resolver }),
      nodes: () => [], enabled: () => false, hasSessions: async () => false, summary: () => ({ nodes: [] }),
    });
    const url = "/api/backend-setup/account-roles?claude=ABC&codex=node:desk&codex=node:hidden&antigravity=node:desk";
    const read = async () => (await app.inject(url)).json();
    expect(await read()).toEqual({ accounts: [{ backend: "codex", key: "node:desk",
      allowed: ["All backends"], denied: ["Restricted"], allowedByBackend: ["All backends"], savedCodexRoles: ["Old login"] }] });
    await sql`DELETE FROM role_entries WHERE role_id=${manager!.id}`;
    expect((await app.inject(url)).statusCode).toBe(403);
    await sql`INSERT INTO role_entries(role_id,resource_kind,backend_id,account_key,level,effect)
      VALUES (${manager!.id},'backend_account','claude','abc','manage','allow')`;
    expect(await read()).toMatchObject({ accounts: [{ key: "abc", denied: ["Restricted"] }] });
    expect((await read()).claude).toBeUndefined();
    email = "admin@test";
    const result = await read();
    expect(result.accounts.map((a: {backend:string}) => a.backend)).toEqual(["claude","codex","codex","antigravity"]);
    expect(result.claude).toContain("All backends");
  } finally {
    await app.close();
    await db.cleanup();
  }
}, 120000);
