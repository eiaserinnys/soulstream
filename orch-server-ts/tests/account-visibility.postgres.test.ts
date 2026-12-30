import Fastify from "fastify";
import { beforeAll, afterAll, beforeEach, expect, it } from "vitest";
import { openIsolatedPostgres, type IsolatedPostgres } from "./isolated_postgres_harness.js";
import { createClaudeAuthHarness } from "./node-claude-auth-test-helpers.js";
import { registerNodeClaudeAuthRoutes } from "../src/node/node_claude_auth_routes.js";
import { registerClaudeCentralRoutes, type ClaudeCentralRouteService } from "../src/claude_central/routes.js";
import { registerUsageSummaryRoutes } from "../src/usage/usage_summary_routes.js";
import { createBackendPermissionResolver } from "../src/session/backend_permission.js";
import { createAccessChangeNotifier } from "../src/runtime/access_change_notifier.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { summarizeProvider } from "../src/usage/usage_summary_service.js";
import { NOT_CONFIGURED_PROVIDER_LIMITS } from "../src/usage/provider_usage_wire.js";
import { projectProviderUsageForScope } from "../src/usage/account_visibility.js";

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
const claude = {
  ...summarizeProvider(raw, null, false),
  unavailable: true as const,
  authRequired: true,
  limitRejectedUntil: "2099-01-01T00:00:00Z",
};
const snapshot = {
  generatedAt: "now",
  collectedAt: null,
  nodes: [
    {
      nodeId: "fake-node",
      stale: false,
      staleSince: null,
      fetchedAt: null,
      providers: { claude, codex: null, antigravity: null, opencode_go: null },
    },
  ],
};
let db: IsolatedPostgres, user: string, role: string;
const resolve = createBackendPermissionResolver(
  async () => db.sql as unknown as LivePostgresSql,
  async () => "oauth:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
);
async function viewer() {
  const [row] = await db.sql`SELECT is_admin,disabled FROM users WHERE id=${user}`;
  if (!row || row.disabled) return null;
  return row.is_admin ? ("admin" as const) : resolve({ kind: "user", id: user });
}
async function rule(key: string | null, effect = "allow", level = "use", backend = "claude") {
  await db.sql`INSERT INTO role_entries(role_id,resource_kind,backend_id,account_key,level,effect,account_identity_hash) VALUES(${role},${key ? "backend_account" : "backend"},${backend},${key},${level},${effect},${backend === "codex" ? "oauth:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" : null})`;
}
const app = Fastify();
const harness = createClaudeAuthHarness({
  claudeAccountPoolEnabled: true,
  usageSummary: { refreshNode: async () => snapshot },
  ackFor: (m) => ({
    data: m.type === "provider_usage_get" && !m.provider ? { providers: { claude: raw } } : raw,
  }),
});
registerNodeClaudeAuthRoutes(app, { ...harness.routeOptions, viewer });
registerClaudeCentralRoutes(app, {
  viewer,
  service: {
    getAccountList: async () => raw,
    patchAccount: async () => raw,
  } as unknown as ClaudeCentralRouteService,
});
let publish: (() => void) | undefined;
const accessChanges = createAccessChangeNotifier();
registerUsageSummaryRoutes(app, {
  accessChanges,
  viewer,
  service: {
    getSummary: () => snapshot,
    collectOnce: async () => {},
    subscribe(listener) {
      publish = () => listener(snapshot);
      return () => { publish = undefined; };
    },
  },
});
beforeAll(async () => {
  db = await openIsolatedPostgres();
  const [u] = await db.sql`INSERT INTO users(email) VALUES ('viewer@test') RETURNING id`;
  user = u!.id;
  const [r] = await db.sql`INSERT INTO roles(name) VALUES ('Visible') RETURNING id`;
  role = r!.id;
  await db.sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES(${role},'user',${user})`;
  await app.listen({ host: "127.0.0.1", port: 0 });
});
beforeEach(async () => {
  await db.sql`DELETE FROM role_entries WHERE role_id=${role}`;
  await db.sql`UPDATE users SET is_admin=false, disabled=false WHERE id=${user}`;
});
afterAll(async () => {
  await app.close();
  await harness.app.close();
  await db.cleanup();
});
const node = "/api/nodes/fake-node",
  local = node + "/claude-auth/accounts",
  central = "/api/claude-auth/central/accounts";
function onlyA(value: typeof claude) {
  expect(value.accounts).toMatchObject([{ id: a, can_use: true }]);
  expect(value.pool).toMatchObject({
    total_count: 1,
    available_count: 1,
    best_weekly_remaining_percent: 40,
    best_weekly_resets_at: expect.stringContaining("2099-02-01"),
  });
}
it.each([true, false])("filters every read and change, explicit grant %s", async (explicit) => {
  await rule(explicit ? a : null);
  if (!explicit) await rule(b, "deny");
  for (const [method, url] of [
    ["GET", "/api/usage/summary"],
    ["POST", "/api/usage/refresh"],
    ["GET", node + "/provider-usage"],
    ["GET", node + "/provider-usage/claude"],
    ["GET", local],
    ["GET", node + "/claude-auth/profiles"],
    ["GET", central],
    ["PATCH", central + "/" + a],
    ["PATCH", local + "/" + a],
    ["DELETE", local + "/" + a],
  ] as const) {
    const res = await app.inject({
      method,
      url,
      ...(method === "PATCH" ? { payload: { enabled: true } } : {}),
    });
    expect(res.statusCode, url + res.body).toBe(200);
    expect(res.body, url).not.toContain(b);
    expect(res.body, url).not.toMatch(/secret@example|2099-03/);
    const body = res.json();
    const data = body.nodes?.[0].providers.claude ?? body.providers?.claude ?? body;
    onlyA(data);
    if (body.nodes)
      expect(data).toMatchObject({
        shortRemainingPercent: 68,
        weeklyRemainingPercent: 40,
        weeklyResetAt: Date.parse("2099-02-01T00:00:00Z") / 1000,
      });
    if (url.includes("provider-usage"))
      expect(data).toMatchObject({ shortUsedPercent: 32, weeklyUsedPercent: 60 });
  }
});
it("separates management, use and Admin", async () => {
  const read = async () => (await app.inject("/api/usage/summary")).json().nodes[0].providers.claude;
  const unauthorized = await read();
  expect(unauthorized).toMatchObject({
    can_use: false,
    can_manage: false,
    status: "auto",
    accounts: [],
    pool: null,
    weeklyRemainingPercent: null,
  });
  for (const field of ["authRequired", "limitRejectedUntil", "unavailable"]) {
    expect(unauthorized).not.toHaveProperty(field);
  }
  await rule(null, "allow", "manage");
  await rule(b, "deny");
  expect((await read()).accounts[1]).toMatchObject({ id: b, can_use: false, can_manage: true });
  await rule(b, "deny", "manage");
  expect((await read()).accounts).toMatchObject([{ id: a }]);
  await db.sql`UPDATE users SET is_admin=true WHERE id=${user}`;
  expect(await read()).toEqual(claude);
});
it("uses node keys and hides legacy under all except", async () => {
  await rule(null);
  await rule(b, "deny");
  for (const backend of ["codex", "antigravity"] as const) await rule("node:local", "allow", "use", backend);
  const access = await resolve({ kind: "user", id: user });
  const single = summarizeProvider(
    { ...NOT_CONFIGURED_PROVIDER_LIMITS, status: "auto", weeklyUsedPercent: 10 },
    null,
    false,
  );
  for (const backend of ["codex", "antigravity"] as const) {
    expect(projectProviderUsageForScope(single, backend, "local", access, 0).weeklyRemainingPercent).toBe(90);
    const unauthorized = projectProviderUsageForScope({
      ...single, unavailable: true, authRequired: true, limitRejectedUntil: claude.limitRejectedUntil,
    }, backend, "other", access, 0);
    expect(unauthorized).toMatchObject({
      status: "auto", weeklyRemainingPercent: null, can_use: false, can_manage: false,
    });
    for (const field of ["authRequired", "limitRejectedUntil", "unavailable"]) {
      expect(unauthorized).not.toHaveProperty(field);
    }
  }
  expect(
    projectProviderUsageForScope({ ...single, mode: "legacy" }, "claude", "local", access, 0)
      .weeklyRemainingPercent,
  ).toBeNull();
});
it("reprojects immediately on revocation and closes on disable", async () => {
  await rule(a);
  const url = app.listeningOrigin + "/api/usage/stream";
  const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  const event = async () =>
    JSON.parse((await reader.read()).value!.split("data: ")[1]!).nodes[0].providers.claude;
  onlyA(await event());
  await rule(b);
  publish!();
  expect((await event()).accounts).toHaveLength(2);
  await db.sql`DELETE FROM role_entries WHERE role_id=${role} AND account_key=${b}`;
  await accessChanges.notify();
  onlyA(await event());
  await db.sql`UPDATE users SET disabled=true WHERE id=${user}`;
  await accessChanges.notify();
  expect((await reader.read()).done).toBe(true);
  expect((await app.inject("/api/usage/stream")).statusCode).toBe(401);
});
