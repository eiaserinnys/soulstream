import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { openIsolatedPostgres, type IsolatedPostgres } from "./isolated_postgres_harness.js";
import { registerAdminSurfaces } from "../src/admin/admin_access.js";
import { createBackendSetup, type BackendSetup } from "../src/admin/backend_setup.js";
import {
  registerNodeClaudeAuthRoutes,
  type NodeClaudeAuthRouteOptions,
} from "../src/node/node_claude_auth_routes.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";

let db: IsolatedPostgres, app: FastifyInstance, setup: BackendSetup, role: string;
function grant(backend: string, key: string | null, effect = "allow", level = "manage") {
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
const user = "starter@test",
  base = "/api/nodes/n/agent-logins",
  url = base + "/id";
let state: string;
let workerFailure = false;
const sent = vi.fn(),
  cancelled = vi.fn();
const entries = () =>
  db.sql`SELECT account_key,effect,level FROM role_entries WHERE role_id=${role} ORDER BY account_key,level`;
beforeAll(async () => {
  db = await openIsolatedPostgres();
  role = (await db.sql`INSERT INTO roles(name) VALUES ('Engineering') RETURNING id`)[0]!.id;
  await db.sql`INSERT INTO users(email,is_admin) VALUES (${user},false)`;
  await db.sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) SELECT ${role},'user',id FROM users WHERE email=${user}`;
});
afterAll(async () => {
  await db.cleanup();
});
afterEach(async () => {
  await app.close();
});
beforeEach(async () => {
  vi.clearAllMocks();
  workerFailure = false;
  state = "url_ready";
  await db.sql`UPDATE users SET disabled=false WHERE email=${user}`;
  await db.sql`DELETE FROM role_entries WHERE role_id=${role}`;
  await grant("antigravity", "node:n");
  await grant("antigravity", "node:n", "allow", "use");
  await grant("antigravity", "node:m", "deny");
  await grant("antigravity", "node:x");
  await grant("antigravity", null, "allow", "use");
  setup = createBackendSetup(
    { resolveSql: async () => db.sql as unknown as LivePostgresSql },
    { recordRefusal: vi.fn() },
  );
  const provider = {
    currentEmail: (req: FastifyRequest) => String(req.headers.user),
    isAdminEmail: () => false,
    backendSetup: setup,
  };
  const routes = {
    adminAccess: provider,
    registry: {
      getConnectedNode: () => ({ nodeId: "n", capabilities: { agent_login_v1: true } }),
      createCommand: (_: string, c: object) => c,
    },
    bridge: {
      async sendPendingCommand({ command }: { command: { type: string } }) {
        if (command.type.endsWith("_cancel")) {
          cancelled();
          state = "cancelled";
        }
        if (command.type.endsWith("_submit_code")) {
          sent(command, await entries());
          if (workerFailure) throw new Error("offline");
          state = "verifying";
        }
        return { success: true, data: { login_id: "id", state, expects_code: true } };
      },
    },
  } as unknown as NodeClaudeAuthRouteOptions;
  app = Fastify();
  registerAdminSurfaces(app, provider, undefined, { nodeClaudeAuthRoutes: routes });
  registerNodeClaudeAuthRoutes(app, routes);
});
const start = () => call(base + "/antigravity", "POST");
const submit = (accountChoice?: string) => call(url + "/code", "POST", user, { code: "fake", accountChoice });
it.each(["same", "different"])("records %s before forwarding only the code", async (choice) => {
  const original = await entries();
  const question = (await start()).json().account_question;
  expect(question.roles).toEqual(["Engineering"]);
  const missing = await submit();
  expect(missing.statusCode).toBe(409);
  expect(missing.json()).toEqual({ code: "account_choice_required", account_question: question });
  expect(sent).not.toHaveBeenCalled();
  expect((await submit(choice)).statusCode).toBe(200);
  const expected = original.filter((r) => choice === "same" || r.account_key !== "node:n");
  expect(sent).toHaveBeenCalledWith(
    { type: "agent_login_submit_code", login_id: "id", code: "fake" },
    expected,
  );
  expect(await entries()).toEqual(expected);
  expect(
    await db.sql`SELECT action FROM audit_entries WHERE action=${"backend.antigravity." + choice}`,
  ).toHaveLength(1);
  state = "done";
  expect((await call(url)).json().state).toBe("done");
});
it("cancels even after self-removal when disabled", async () => {
  await start();
  await submit("different");
  await db.sql`UPDATE users SET disabled=true WHERE email=${user}`;
  await setup.notify();
  expect(cancelled).toHaveBeenCalled();
  expect((await call(url)).statusCode).toBe(403);
});
it.each([true, false])("reports retained removal on worker failure (immediate %s)", async (immediate) => {
  await start();
  workerFailure = immediate;
  let result = await submit("different");
  if (!immediate) {
    state = "failed";
    await setup.notify();
    result = await call(url);
  }
  expect(result.json().permissions_removed).toBe(true);
  expect((await entries()).some((row) => row.account_key === "node:n")).toBe(false);
});
it("rejects a revoked starter before removal", async () => {
  await start();
  await db.sql`DELETE FROM role_entries WHERE role_id=${role} AND account_key='node:n' AND level='manage'`;
  const before = await entries();
  expect((await submit("different")).statusCode).toBe(403);
  expect(cancelled).toHaveBeenCalled();
  expect(sent).not.toHaveBeenCalled();
  expect(await entries()).toEqual(before);
});
it.each(["done", "cancelled", "expired"])("preserves permissions on %s", async (end) => {
  const before = await entries();
  if (end === "done") state = end;
  await start();
  if (end === "cancelled") await call(url, "DELETE");
  if (end === "expired") {
    state = end;
    await submit("different");
  }
  expect(sent).not.toHaveBeenCalled();
  expect(await entries()).toEqual(before);
});
it("does not forward after a failed removal", async () => {
  await start();
  vi.spyOn(setup, "accountChoice").mockRejectedValueOnce(new Error("failed"));
  expect((await submit("different")).statusCode).toBe(500);
  expect(sent).not.toHaveBeenCalled();
});

it("rejects an account choice on a tracked Codex login", async () => {
  await grant("codex", null);
  expect((await call(base + "/codex", "POST")).statusCode).toBe(202);
  expect((await submit("same")).statusCode).toBe(422);
  expect(sent).not.toHaveBeenCalled();
});
