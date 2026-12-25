import { createServer } from "node:http";
import fastify from "fastify";
import { registerAtomConnectionRoutes } from "../src/atom/atom_connection_routes.js";
import { createAtomAdminClient } from "../src/atom/atom_admin_client.js";
import { expect, it, vi } from "vitest";
import { readAtomPermissionSnapshot } from "../src/atom/atom_permission_description.js";
import { sendAtomPermissionDescription } from "../src/atom/atom_permission_sync.js";
import { readFolderPolicy } from "../src/board/folder_policy.js";
import { findOAuthUser } from "../src/oauth/oauth_access.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";

it("describes enabled people using their folder policy and OAuth account IDs", async () => {
  const db = await openIsolatedPostgres();
  const sql = db.sql as unknown as LivePostgresSql;
  const issuer = "https://soulstream.example.test";
  const parent = "9bb3d925-af0b-451e-8698-c87904ba6547";
  const child = "34a6cf55-4bc5-462f-afe7-e7418424bd5a";
  const denied = "cce6f0ca-a548-4abe-aa33-0420ca79254d";
  try {
    await sql`INSERT INTO folders (id, name) VALUES ('parent', 'Parent')`;
    await sql`INSERT INTO folders (id, name, parent_folder_id)
      VALUES ('child', 'Child', 'parent'), ('denied', 'Denied', 'parent')`;
    await sql`INSERT INTO atom_connection (server_url, admin_key) VALUES ('https://atom.example.test', 'fixture')`;
    await sql`INSERT INTO atom_branch_mappings (atom_node_id, atom_node_title, folder_id)
      VALUES (${parent}, 'Parent', 'parent'), (${child}, 'Child', 'child'), (${denied}, 'Denied', 'denied')`;
    const [member] = await sql<{ id: string }[]>`
      INSERT INTO users (email, display_name) VALUES ('member@example.test', 'Member') RETURNING id`;
    await sql`INSERT INTO users (email, disabled) VALUES ('disabled@example.test', true)`;
    const [role] = await sql<{ id: string }[]>`INSERT INTO roles (name) VALUES ('Test access') RETURNING id`;
    await sql`INSERT INTO role_assignments (role_id, principal_kind, principal_id)
      VALUES (${role!.id}, 'user', ${member!.id})`;
    await sql`INSERT INTO role_entries (role_id, resource_kind, resource_id, level)
      VALUES (${role!.id}, 'folder', 'parent', 'use'), (${role!.id}, 'folder', 'child', 'none')`;
    const [group] = await sql<{ id: string }[]>`INSERT INTO groups (name) VALUES ('Restricted') RETURNING id`;
    const [restriction] = await sql<{ id: string }[]>`INSERT INTO roles (name) VALUES ('Restricted role') RETURNING id`;
    await sql`INSERT INTO group_members (group_id, user_id) VALUES (${group!.id}, ${member!.id})`;
    await sql`INSERT INTO role_assignments (role_id, principal_kind, principal_id)
      VALUES (${restriction!.id}, 'group', ${group!.id})`;
    await sql`INSERT INTO role_entries (role_id, resource_kind, resource_id, effect)
      VALUES (${restriction!.id}, 'folder', 'denied', 'deny')`;

    const { description } = await readAtomPermissionSnapshot(sql, issuer, new Map([[child, [parent]], [denied, [parent]]]), new Set());
    const oauth = await findOAuthUser(db.sql, member!.id);
    const policy = await readFolderPolicy(sql, member!.id);
    expect(policy.explain("parent").level).toBe("use");
    expect(policy.explain("child").level).toBe("none");
    expect(policy.explain("denied").level).toBe("none");
    expect(description.people.find(person => person.subject === member!.id)).toEqual({
      issuer, subject: oauth!.id, email: oauth!.email, name: "Member", admin: false,
      grants: [{ node_id: child, level: "none" }, { node_id: parent, level: "read" }, { node_id: denied, level: "none" }],
    });
    expect(description.people.some(person => person.email === "disabled@example.test")).toBe(false);
    expect(description.people.filter(person => person.admin)).not.toHaveLength(0);
    expect(description.people.filter(person => person.admin).every(person => !person.grants.length)).toBe(true);
  } finally {
    await db.cleanup();
  }
});

it("sends the reviewed fingerprint and distinguishes a stale preview from a lost apply reply", async () => {
  const fingerprint = "a".repeat(64);
  const changedFingerprint = "b".repeat(64);
  const empty = { changes: [], retained: [], everyone: [], shortfalls: [], accounts: [], problems: [] };
  const calls: { url: string | undefined; payload: unknown }[] = [];
  let loseAnswer = false;
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const payload = JSON.parse(body);
    calls.push({ url: request.url, payload });
    if (loseAnswer) return response.destroy();
    response.setHeader("Content-Type", "application/json");
    if (payload.fingerprint === fingerprint) {
      response.writeHead(409).end(JSON.stringify({ error: "Permission preview is stale", preview: { ...empty, fingerprint: changedFingerprint } }));
    } else {
      response.end(JSON.stringify({ ...empty, fingerprint: payload.fingerprint ?? fingerprint }));
    }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing Atom test address");
  const url = `http://127.0.0.1:${address.port}`;
  const description = { people: [], keys: [] };
  try {
    await expect(sendAtomPermissionDescription(url, "fixture-secret", description)).resolves.toMatchObject({
      state: "preview", preview: { fingerprint },
    });
    expect(calls).toEqual([{ url: "/api/admin/v1/permissions/preview", payload: description }]);
    await expect(sendAtomPermissionDescription(url, "fixture-secret", description, fingerprint)).resolves.toMatchObject({
      state: "changed", preview: { fingerprint: changedFingerprint },
    });
    expect(calls[1]).toEqual({
      url: "/api/admin/v1/permissions/apply", payload: { ...description, fingerprint },
    });
    await expect(sendAtomPermissionDescription(url, "fixture-secret", description, changedFingerprint))
      .resolves.toMatchObject({ state: "applied" });
    loseAnswer = true;
    await expect(sendAtomPermissionDescription(url, "fixture-secret", description, changedFingerprint))
      .rejects.toMatchObject({ reason: "apply_uncertain" });
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

it("enforces the Admin gate and requires a fresh, acknowledged preview before apply", async () => {
  const db = await openIsolatedPostgres();
  const app = fastify();
  const sql = db.sql as unknown as LivePostgresSql;
  const issuer = "https://soulstream.example.test";
  const nodeId = "f4f74cae-b32e-4e6c-8ce0-818de556b326";
  let fingerprint = "a".repeat(64);
  let applied = 0;
  const requests: string[] = [];
  let fault: "refused" | "unavailable" | "issuer" | "busy" | "lost" | undefined;
  const server = createServer(async (request, response) => {
    response.setHeader("Content-Type", "application/json");
    requests.push(request.url ?? "");
    if (fault === "refused") return response.writeHead(403).end("{}");
    if (fault === "unavailable") return response.writeHead(503).end("{}");
    if (request.url?.endsWith("/status")) {
      return response.end(JSON.stringify({ version: 1, oidc_issuer: fault === "issuer" ? "https://other.example.test" : issuer }));
    }
    if (request.url?.endsWith("/nodes")) {
      return response.end(JSON.stringify([{ id: nodeId, parent_node_id: null, title: "Branch", has_children: false }]));
    }
    let body = "";
    for await (const chunk of request) body += chunk;
    if (request.url?.endsWith("/apply")) {
      expect(JSON.parse(body).fingerprint).toBe(fingerprint);
      if (fault === "busy") {
        return response.writeHead(409).end(JSON.stringify({ error: "Another permission apply is running" }));
      }
      applied++;
      if (fault === "lost") return response.destroy();
    }
    return response.end(JSON.stringify({
      fingerprint, retained: [], everyone: [], shortfalls: [], accounts: [], problems: [],
      changes: [{ subject: "user", email: "member@example.test", node_id: nodeId, before: "read", after: "none", direction: "loss" }],
    }));
  });
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing Atom test address");
    const url = `http://127.0.0.1:${address.port}`;
    await sql`INSERT INTO atom_connection (server_url, admin_key, import_decision, import_decided_at) VALUES (${url}, 'fixture-secret', 'skipped', now())`;
    await sql`INSERT INTO folders (id, name) VALUES ('folder', 'Folder')`;
    registerAtomConnectionRoutes(app, {
      currentEmail: request => String(request.headers["test-email"] ?? ""),
      isAdminEmail: email => email === "owner@local",
    }, {
      sql: async () => sql,
      config: async () => ({ atom_enabled: true, atom_server_url: url }),
    }, issuer);
    const call = (kind: string, payload: object, email = "owner@local") => app.inject({
      method: "POST", url: "/api/admin/atom/sync/" + kind, payload, headers: { "test-email": email },
    });
    expect((await call("preview", {}, "member@example.test")).statusCode).toBe(403);
    expect((await call("preview", {})).json()).toEqual({ code: "no_mappings" });
    expect(requests).toEqual([]);
    await sql`INSERT INTO atom_branch_mappings (atom_node_id, atom_node_title, folder_id)
      VALUES (${nodeId}, 'Branch', 'folder')`;
    for (const [kind, code] of [["refused", "refused"], ["unavailable", "unavailable"], ["issuer", "issuer_mismatch"]] as const) {
      fault = kind;
      requests.length = 0;
      expect((await call("preview", {})).json()).toEqual({ code });
      expect(requests).toEqual(["/api/admin/v1/status"]);
    }
    fault = undefined;
    const preview = (await call("preview", {})).json();
    expect(preview).toMatchObject({ state: "preview", preview: { fingerprint }, branches: [{ id: nodeId, folder: "Folder" }] });
    expect(applied).toBe(0);
    const input = { version: preview.version, fingerprint, acknowledged: false };
    expect((await call("apply", input)).json()).toEqual({ code: "acknowledgment_required" });
    fingerprint = "b".repeat(64);
    expect((await call("apply", { ...input, acknowledged: true })).json()).toMatchObject({ state: "changed", preview: { fingerprint } });
    expect(applied).toBe(0);
    const reviewed = { ...input, fingerprint, acknowledged: true };
    fault = "busy";
    expect((await call("apply", reviewed)).json()).toEqual({ code: "sync_running" });
    fault = "lost";
    expect((await call("apply", reviewed)).json()).toEqual({ code: "apply_uncertain" });
    fault = undefined;
    expect((await call("apply", reviewed)).json()).toMatchObject({ state: "applied", at: expect.any(String) });
    expect(applied).toBe(2);
    expect(await sql`SELECT action FROM audit_entries WHERE action = 'atom.permissions.apply'`)
      .toEqual([{ action: "atom.permissions.apply" }]);
  } finally {
    await app.close();
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    await db.cleanup();
  }
});

const branchRoots = Array.from({ length: 9 }, (_, index) => ({
  id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
  parent_node_id: null,
  title: `Root ${index}`,
  has_children: true,
}));

it("bounds concurrent Atom branch requests and includes all branches", async () => {
  let active = 0;
  let peak = 0;
  let visited = 0;
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
    const parent = new URL(String(input)).searchParams.get("parent");
    if (!parent) return Response.json(branchRoots);
    expect(branchRoots.some(root => root.id === parent)).toBe(true);
    visited++;
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    return Response.json([{
      id: parent.replace("00000000-", "10000000-"),
      parent_node_id: parent,
      title: "Child",
      has_children: false,
    }]);
  });
  try {
    const client = createAtomAdminClient("https://atom.example.test", async () => "test-key");
    const tree = await client.branchTree();
    expect(peak).toBe(4);
    expect(visited).toBe(9);
    expect(tree.size).toBe(18);
    expect(tree.get("10000000-0000-4000-8000-000000000008")).toMatchObject({
      label: "Root 8 / Child",
      ancestorIds: ["00000000-0000-4000-8000-000000000008"],
    });
  } finally {
    fetch.mockRestore();
  }
});

it("aborts an in-flight batch when the shared tree deadline expires", async () => {
  const deadline = new AbortController();
  const signals: AbortSignal[] = [];
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    if (!new URL(String(input)).searchParams.has("parent")) return Response.json(branchRoots);
    const signal = init?.signal;
    if (!signal) throw new Error("Missing request signal");
    signals.push(signal);
    if (signals.length <= 4) return Response.json([]);
    if (signals.length === 8) queueMicrotask(() => deadline.abort());
    return new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  });
  try {
    const client = createAtomAdminClient("https://atom.example.test", async () => "test-key");
    await expect(client.branchTree(deadline.signal)).rejects.toMatchObject({ reason: "unavailable" });
    expect(signals).toHaveLength(8);
    expect(signals.slice(4).every(signal => signal.aborted)).toBe(true);
  } finally {
    fetch.mockRestore();
  }
});
