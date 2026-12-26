import { createServer } from "node:http";
import fastify from "fastify";
import { expect, it } from "vitest";
import { createAtomAutoSync, readAtomAutoSync, readEnabledAtomAutoSync } from "../src/atom/atom_auto_sync.js";
import { registerAtomConnectionRoutes } from "../src/atom/atom_connection_routes.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";

it("sends changed access, keeps edits local through an outage, and resumes persisted retries", async () => {
  const db = await openIsolatedPostgres({ max: 4 });
  const sql = db.sql as unknown as LivePostgresSql;
  const reads: string[] = [];
  const observedSql = new Proxy(sql, {
    apply(target, receiver, args) {
      if (Array.isArray(args[0])) {
        const query = args[0].join("?").replace(/\s+/g, " ").trim();
        if (query.startsWith("SELECT") && query.includes("FROM atom_connection")) reads.push(query);
      }
      return Reflect.apply(target, receiver, args);
    },
  });
  const app = fastify();
  const issuer = "https://soulstream.example.test";
  const branch = "f4f74cae-b32e-4e6c-8ce0-818de556b326";
  const fingerprint = "a".repeat(64);
  const problem = { problem: "email_in_use", email: "manual@example.test", can_take_over: true };
  type Person = { email: string; take_over?: boolean; grants: { node_id: string; level: string }[] };
  const applied: Person[][] = [];
  const requests: string[] = [];
  let time = new Date("2026-01-01T00:00:00Z").getTime();
  let down = false;
  let moved = false;
  let holdApply: Promise<void> | undefined;
  let enteredApply: (() => void) | undefined;
  const server = createServer(async (request, response) => {
    const path = request.url ?? "";
    requests.push(path);
    response.setHeader("Content-Type", "application/json");
    if (down) return response.destroy();
    if (path.endsWith("/status")) return response.end(JSON.stringify({ version: 1, oidc_issuer: issuer }));
    if (path.endsWith("/nodes")) return response.end(JSON.stringify([
      { id: branch, title: "Branch", parent_node_id: null, has_children: false },
    ]));
    let body = "";
    for await (const chunk of request) body += chunk;
    const preview = { fingerprint, problems: [problem], changes: [], retained: [], everyone: [], shortfalls: [], accounts: [] };
    if (path.endsWith("/apply")) {
      enteredApply?.();
      await holdApply;
      if (moved) return response.writeHead(409).end(JSON.stringify({ error: "changed", preview }));
      const { people } = JSON.parse(body) as { people: Person[] };
      applied.push(people);
    }
    return response.end(JSON.stringify(preview));
  });
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing Atom test address");
    const url = `http://127.0.0.1:${address.port}`;
    const dependencies = {
      sql: async () => observedSql,
      config: async () => ({ atom_enabled: true, atom_server_url: url }),
      issuer,
      now: () => new Date(time),
      warn: (message: string) => { throw new Error(message); },
    };
    registerAtomConnectionRoutes(app, {
      currentEmail: () => "owner@local",
      isAdminEmail: () => true,
    }, dependencies, issuer);
    let worker = createAtomAutoSync(dependencies);
    const call = (method: "GET" | "POST" | "PUT" | "DELETE", suffix: string, payload?: object) =>
      app.inject({ method, url: "/api/admin/atom" + suffix, payload });
    const version = async () => (await readAtomAutoSync(sql))!.version;
    const turn = async (ms = 30_000) => { time += ms; await worker.tick(); };
    const lastMember = () => applied.at(-1)?.find(person => person.email === "member@example.test");
    const level = () => lastMember()?.grants[0]?.level;
    const mapTo = async (folderId: string) => expect((await call("PUT", "/mapping", {
      version: await version(), branchId: branch, ancestorIds: [], folderId, previousBranchId: branch,
    })).statusCode).toBe(204);
    await sql`INSERT INTO atom_connection (server_url, admin_key, import_decision, import_decided_at)
      VALUES (${url}, 'fixture-secret', 'skipped', now())`;
    await sql`INSERT INTO users (email, is_admin) VALUES ('owner@local', TRUE)`;
    await sql`INSERT INTO folders (id, name) VALUES ('parent', 'Parent'), ('other', 'Other')`;
    await sql`INSERT INTO folders (id, name, parent_folder_id) VALUES ('child', 'Child', 'parent')`;
    await sql`INSERT INTO atom_branch_mappings (atom_node_id, atom_node_title, folder_id) VALUES (${branch}, 'Branch', 'child')`;
    const [member] = await sql<{ id: string }[]>`INSERT INTO users (email) VALUES ('member@example.test') RETURNING id`;
    await sql`INSERT INTO users (email) VALUES ('manual@example.test')`;
    const [group] = await sql<{ id: string }[]>`INSERT INTO groups (name) VALUES ('Readers') RETURNING id`;
    const [role] = await sql<{ id: string }[]>`INSERT INTO roles (name) VALUES ('Reader') RETURNING id`;
    await sql`INSERT INTO role_assignments (role_id, principal_kind, principal_id) VALUES (${role!.id}, 'group', ${group!.id})`;
    await sql`INSERT INTO role_entries (role_id, resource_kind, resource_id, level) VALUES (${role!.id}, 'folder', 'parent', 'view')`;

    await turn();
    expect(requests).toEqual([]);
    expect(reads.splice(0)).toEqual([expect.stringMatching(/sync_ancestors .*FROM atom_connection WHERE auto_sync$/)]);
    expect((await call("GET", "/auto-sync")).json()).toMatchObject({ enabled: false, available: false });
    expect(reads).toContainEqual(expect.stringMatching(/SELECT .*auto_sync.* FROM atom_connection$/));
    expect(reads.join(" ")).not.toContain("sync_ancestors");
    expect((await call("PUT", "/auto-sync", { version: await version(), enabled: true })).json()).toEqual({ code: "sync_required" });
    const manual = (await call("POST", "/sync/preview", {})).json();
    expect((await call("POST", "/sync/apply", { version: manual.version, fingerprint, acknowledged: true })).json().state).toBe("applied");
    expect((await call("PUT", "/auto-sync", { version: await version(), enabled: true })).statusCode).toBe(204);
    requests.length = 0;
    const initialTree = (await readEnabledAtomAutoSync(sql))!;
    expect(initialTree.sync_ancestors).toContainEqual([branch, [], "Branch"]);
    expect((await readEnabledAtomAutoSync(sql, initialTree.revision))?.sync_ancestors).toBeNull();
    await turn();
    await turn();
    expect(requests).toEqual([]);

    await sql`INSERT INTO group_members (group_id, user_id) VALUES (${group!.id}, ${member!.id})`;
    await turn();
    expect(level()).toBe("read");
    const refreshedTree = await readEnabledAtomAutoSync(sql, initialTree.revision);
    expect(refreshedTree?.revision).not.toBe(initialTree.revision);
    expect(refreshedTree?.sync_ancestors).toEqual(initialTree.sync_ancestors);
    await sql`UPDATE role_entries SET level = 'edit' WHERE role_id = ${role!.id}`;
    await turn();
    expect(level()).toBe("write");
    await sql`INSERT INTO role_entries (role_id, resource_kind, resource_id, effect)
      VALUES (${role!.id}, 'folder', 'child', 'deny')`;
    await turn();
    expect(level()).toBeUndefined();
    await sql`DELETE FROM role_entries WHERE role_id = ${role!.id} AND resource_id = 'child'`;
    await turn();
    expect(level()).toBe("write");
    await sql`UPDATE folders SET parent_folder_id = 'other' WHERE id = 'child'`;
    await turn();
    expect(level()).toBeUndefined();
    await mapTo("parent");
    await turn();
    expect(level()).toBe("write");

    await sql`UPDATE users SET disabled = TRUE WHERE id = ${member!.id}`;
    moved = true;
    const beforeConflict = applied.length;
    await turn();
    expect(applied).toHaveLength(beforeConflict);
    moved = false;
    await turn();
    expect(lastMember()).toBeUndefined();
    expect(applied.at(-1)?.find(person => person.email === problem.email)?.take_over).toBeUndefined();
    expect((await call("GET", "/auto-sync")).json()).toMatchObject({ problems: [problem], behindSince: null });

    await sql`UPDATE users SET disabled = FALSE WHERE id = ${member!.id}`;
    const entered = new Promise<void>(resolve => { enteredApply = resolve; });
    let release!: () => void;
    holdApply = new Promise<void>(resolve => { release = resolve; });
    time += 30_000;
    const running = worker.tick();
    try {
      await Promise.race([entered, running.then(() => { throw new Error("sync ended before apply"); })]);
      expect((await call("POST", "/sync/preview", {})).json()).toEqual({ code: "sync_running" });
      await mapTo("child");
      await sql`UPDATE users SET disabled = TRUE WHERE id = ${member!.id}`;
      await sql`DELETE FROM group_members WHERE user_id = ${member!.id}`;
      await sql`UPDATE role_entries SET level = 'view' WHERE role_id = ${role!.id}`;
      await sql`INSERT INTO role_entries (role_id, resource_kind, resource_id, effect)
        VALUES (${role!.id}, 'folder', 'child', 'deny')`;
      await sql`UPDATE folders SET parent_folder_id = 'parent' WHERE id = 'child'`;
    } finally {
      release();
      await running;
      holdApply = undefined;
    }
    down = true;
    await turn();
    const delays = [30_000, 60_000, 120_000, 240_000, 300_000, 300_000];
    for (const [index, delay] of delays.entries()) {
      const state = await readEnabledAtomAutoSync(sql);
      expect(state?.last_error).toBe("unavailable");
      expect(state?.sync_retry_at?.getTime()).toBe(time + delay);
      if (index === 0) worker = createAtomAutoSync(dependencies);
      const requestsBefore = requests.length;
      await turn(delay - 1);
      expect(requests).toHaveLength(requestsBefore);
      if (index === delays.length - 1) {
        await mapTo("parent");
        await sql`UPDATE users SET disabled = FALSE WHERE id = ${member!.id}`;
        await sql`INSERT INTO group_members (group_id, user_id) VALUES (${group!.id}, ${member!.id})`;
        down = false;
      }
      await turn(1);
    }
    expect(level()).toBe("read");
    expect(await readAtomAutoSync(sql)).toMatchObject({ last_error: null, sync_behind_since: null });
    const audit = await sql<{ channel: string; user_id: string | null }[]>`
      SELECT channel, user_id FROM audit_entries WHERE action = 'atom.permissions.auto_apply'`;
    expect(audit).toHaveLength(applied.length - 1);
    expect(audit.every(entry => entry.channel === "system" && entry.user_id === null)).toBe(true);
    const [toggle] = await sql`SELECT a.channel, a.reason, u.email FROM audit_entries a
      JOIN users u ON u.id = a.user_id WHERE a.action = 'atom.auto_sync.toggle'`;
    expect(toggle).toMatchObject({ channel: "web", reason: '{"enabled":true}', email: "owner@local" });

    expect((await call("PUT", "/connection", { version: await version(), key: "replacement" })).statusCode).toBe(204);
    expect((await call("GET", "/auto-sync")).json()).toMatchObject({ enabled: false, available: false });
    const newManual = (await call("POST", "/sync/preview", {})).json();
    expect((await call("POST", "/sync/apply", { version: newManual.version, fingerprint, acknowledged: true })).json().state).toBe("applied");
    expect((await call("PUT", "/auto-sync", { version: await version(), enabled: true })).statusCode).toBe(204);
    const sent = requests.length;
    expect((await call("DELETE", "/mapping", { version: await version(), branchId: branch })).statusCode).toBe(204);
    await turn();
    expect(requests).toHaveLength(sent);
    expect((await call("GET", "/auto-sync")).json()).toMatchObject({ enabled: false });
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await app.close();
    await db.cleanup();
  }
}, 20_000);
