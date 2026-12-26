import { randomUUID } from "node:crypto";
import fastify from "fastify";
import { expect, it, vi } from "vitest";
import { registerAtomConnectionRoutes } from "../src/atom/atom_connection_routes.js";
import { classifyAtomManualGrants } from "../src/atom/atom_permission_import.js";
import { readFolderPolicy } from "../src/board/folder_policy.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";

it("previews and imports confirmed grants once, then retries handover until applied", async () => {
  const db = await openIsolatedPostgres();
  const sql = db.sql as unknown as LivePostgresSql;
  const app = fastify();
  const issuer = "https://soulstream.example.test";
  const url = "https://atom.example.test";
  const node = randomUUID();
  const child = randomUUID();
  const blocked = randomUUID();
  const atomPerson = randomUUID();
  const grantId = randomUUID();
  const adminPerson = randomUUID();
  const adminGrant = randomUUID();
  const blockedBranch = randomUUID();
  const blockedGrant = randomUUID();
  const fingerprint = "a".repeat(64);
  let failApply = true;
  let level = "read";
  const appliedRequests: object[] = [];
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const endpoint = new URL(String(input));
    switch (endpoint.pathname.split("/").at(-1)) {
      case "status": return Response.json({ version: 1, oidc_issuer: issuer });
      case "nodes": return Response.json(endpoint.searchParams.has("parent")
        ? [{ id: child, parent_node_id: node, title: "Child", has_children: false },
          { id: blockedBranch, parent_node_id: node, title: "Also mapped", has_children: false },
          { id: blocked, parent_node_id: node, title: "Blocked in Atom", has_children: false }]
        : [{ id: node, parent_node_id: null, title: "Root", has_children: true }]);
      case "people": return Response.json([{ id: atomPerson, email: "different@example.test",
        role: "editor", access_scope: "branches", is_active: true,
        identities: [{ issuer, subject: member, confirmed: true }] },
        { id: adminPerson, email: "admin@example.test", role: "editor", access_scope: "branches",
          is_active: true, identities: [{ issuer, subject: owner, confirmed: true }] }]);
      case "grants": return Response.json([{ id: grantId, node_id: node, level, source: "manual",
        user_id: atomPerson, key_id: null, group_id: null, everyone: false },
        { id: adminGrant, node_id: node, level: "read", source: "manual",
          user_id: adminPerson, key_id: null, group_id: null, everyone: false },
        { id: blockedGrant, node_id: blockedBranch, level: "read", source: "manual",
          user_id: atomPerson, key_id: null, group_id: null, everyone: false },
        { id: blocked, node_id: blocked, level: "none", source: "manual",
          user_id: atomPerson, key_id: null, group_id: null, everyone: false }]);
      case "apply": {
        appliedRequests.push(JSON.parse(String(init?.body)));
        if (failApply) return new Response(null, { status: 503 });
        break;
      }
    }
    return Response.json({ fingerprint, changes: [], retained: [], everyone: [],
      shortfalls: [], accounts: [], problems: [] });
  });
  let member: string;
  let owner: string;
  try {
    const [user] = await sql<{ id: string }[]>`
      INSERT INTO users(email) VALUES ('member@example.test') RETURNING id`;
    member = user!.id;
    await sql`INSERT INTO users(email, is_admin) VALUES ('owner@local', true) ON CONFLICT DO NOTHING`;
    const [admin] = await sql<{ id: string }[]>`SELECT id FROM users WHERE email = 'owner@local'`;
    owner = admin!.id;
    await sql`INSERT INTO folders(id, name) VALUES ('root', 'Root')`;
    await sql`INSERT INTO folders(id,name,parent_folder_id,kind,home_user_id) VALUES
      ('people','People','root','people_root',NULL),
      ('home','Home','people','home',${member}),
      ('inside','Inside','home','normal',NULL),
      ('other','Other','people','home',${owner})`;
    await sql`INSERT INTO folders(id, name, parent_folder_id)
      VALUES ('child', 'Child', 'root'), ('atom-none', 'Blocked in Atom', 'root')`;
    await sql`INSERT INTO atom_connection(server_url, admin_key) VALUES (${url}, 'fixture-secret')`;
    await sql`INSERT INTO atom_branch_mappings(atom_node_id, atom_node_title, folder_id)
      VALUES (${node}, 'Root', 'root'), (${child}, 'Child', 'child'), (${blocked}, 'Blocked in Atom', 'atom-none'),
        (${blockedBranch}, 'Also mapped', 'atom-none')`;
    await sql`INSERT INTO cards(id, folder_id, position_key, title) VALUES ('import-card', 'root', 'a', 'Imported visibility')`;
    await sql`INSERT INTO sessions(session_id, agent_id, folder_id, created_by_user_id)
      VALUES ('import-session', 'fixture', 'root', ${member})`;
    const [personal] = await sql<{ id: string }[]>`INSERT INTO roles(name) VALUES ('Existing personal role') RETURNING id`;
    await sql`INSERT INTO role_assignments(role_id, principal_kind, principal_id)
      VALUES (${personal!.id}, 'user', ${member})`;
    await sql`INSERT INTO folders(id, name, parent_folder_id)
      VALUES ('denied', 'Denied', 'root'), ('existing', 'Existing', 'root')`;
    const [bystander] = await sql<{ id: string }[]>`
      INSERT INTO users(email) VALUES ('bystander@example.test') RETURNING id`;
    const [shared] = await sql<{ id: string }[]>`INSERT INTO roles(name) VALUES ('Shared role') RETURNING id`;
    await sql`INSERT INTO role_assignments(role_id, principal_kind, principal_id)
      VALUES (${shared!.id}, 'user', ${member}), (${shared!.id}, 'user', ${bystander!.id})`;
    await sql`INSERT INTO role_entries(role_id, resource_kind, resource_id, effect, level)
      VALUES (${shared!.id}, 'folder', 'denied', 'deny', NULL),
        (${shared!.id}, 'folder', 'existing', 'allow', 'manage'),
        (${shared!.id}, 'folder', 'child', 'allow', 'view'),
        (${shared!.id}, 'folder', 'atom-none', 'allow', 'view')`;
    const sharedBefore = await sql`SELECT * FROM role_entries WHERE role_id = ${shared!.id} ORDER BY id`;
    registerAtomConnectionRoutes(app, {
      currentEmail: request => String(request.headers["test-email"] ?? ""),
      isAdminEmail: email => email === "owner@local",
    }, { sql: async () => sql, config: async () => ({ atom_enabled: true, atom_server_url: url }) }, issuer);
    const call = (path: string, payload: object = {}, email = "owner@local") => app.inject({
      method: "POST", url: "/api/admin/atom/" + path, payload, headers: { "test-email": email },
    });
    expect((await call("import/preview", {}, "member@example.test")).statusCode).toBe(403);
    expect((await call("sync/preview")).json()).toEqual({ code: "import_required" });
    await sql`UPDATE users SET is_admin = true WHERE id = ${member}`;
    const adminPreview = (await call("import/preview")).json();
    expect(adminPreview).toMatchObject({ state: "preview", empty: true, autoComplete: false, people: [] });
    expect(adminPreview.retained).toEqual(expect.arrayContaining([
      expect.objectContaining({ grant: expect.objectContaining({ id: grantId }), reason: "soulstream_admin" }),
    ]));
    expect(await sql`SELECT import_decision FROM atom_connection`).toEqual([{ import_decision: null }]);
    await sql`UPDATE users SET is_admin = false WHERE id = ${member}`;
    const excluded = [{ userId: member, folderId: "child" }];
    const preview = (await call("import/preview", { excluded })).json();
    expect(preview.retained).toEqual(expect.arrayContaining([
      expect.objectContaining({ grant: expect.objectContaining({ id: adminGrant }), reason: "soulstream_admin" }),
      expect.objectContaining({ grant: expect.objectContaining({ id: blockedGrant }), reason: "atom_none" }),
    ]));
    expect(preview).toMatchObject({ state: "preview", people: [{ userId: member,
      changes: [{ id: "root", before: "none", after: "view", cards: 1, sessions: 1 }],
      closed: [{ id: "denied", reason: "soulstream_deny" }] }] });
    expect((await readFolderPolicy(sql, member)).explain("root").level).toBe("none");
    level = "write";
    const withoutExclusion = (await call("import/preview")).json();
    expect(withoutExclusion.people[0].changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "child", before: "view", after: "edit" }),
    ]));
    expect(withoutExclusion.people[0].changes.map((entry: { id: string }) => entry.id))
      .not.toContain("existing");
    const changed = (await call("import/apply", { ...preview, excluded })).json();
    expect(changed.state).toBe("changed");
    expect(changed.people[0].changes.map((entry: { id: string }) => entry.id)).toEqual(["root"]);
    expect((await readFolderPolicy(sql, member)).explain("root").level).toBe("none");
    await sql`CREATE FUNCTION reject_handover() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'fixture handover failure'; END $$`;
    await sql`CREATE TRIGGER reject_handover BEFORE INSERT ON atom_import_handovers
      FOR EACH ROW EXECUTE FUNCTION reject_handover()`;
    expect((await call("import/apply", { ...changed, excluded })).statusCode).toBe(500);
    expect((await readFolderPolicy(sql, member)).explain("root").level).toBe("none");
    expect(await sql`SELECT import_decision FROM atom_connection`).toEqual([{ import_decision: null }]);
    expect(await sql`SELECT id FROM roles WHERE name LIKE 'Atom import %'`).toEqual([]);
    await sql`DROP TRIGGER reject_handover ON atom_import_handovers`;
    const accepted = await call("import/apply", { ...changed, excluded });
    expect(accepted.json()).toMatchObject({ state: "imported" });
    const policy = await readFolderPolicy(sql, member);
    expect(policy.explain("root").level).toBe("edit");
    expect(changed.people[0].changes).toMatchObject([{id:"root",after:policy.explain("root").level}]);
    expect(await sql`SELECT resource_id AS id, level AS "after" FROM role_entries
      WHERE role_id = ${personal!.id} AND resource_id = 'root'`)
      .toEqual(changed.people[0].changes.map(({id, after}: {id:string; after:string}) => ({id, after})));
    expect(["people","home","inside","other"].map(id => policy.explain(id).level))
      .toEqual(["none","manage","manage","none"]);
    expect(await sql`SELECT resource_id, level FROM role_entries WHERE role_id = ${personal!.id}
      AND resource_id IN ('people','home','inside','other')`).toEqual([]);
    expect(policy.explain("root").decidingEntry?.role_id).toBe(personal!.id);
    expect(policy.explain("child").level).toBe("view");
    expect(policy.explain("atom-none").level).toBe("view");
    expect(policy.explain("denied").level).toBe("none");
    expect(policy.explain("existing").level).toBe("manage");
    expect((await readFolderPolicy(sql, bystander!.id)).visible.sort()).toEqual(["atom-none", "child", "existing"]);
    expect(await sql`SELECT * FROM role_entries WHERE role_id = ${shared!.id} ORDER BY id`).toEqual(sharedBefore);
    expect(await sql`SELECT is_admin FROM users WHERE id = ${member}`).toEqual([{ is_admin: false }]);
    expect((await call("import/apply", { ...changed, excluded })).statusCode).toBe(409);

    const sync = (await call("sync/preview", { takeOverSubjects: [member] })).json();
    const apply = { version: sync.version, fingerprint, acknowledged: true, takeOverSubjects: [member] };
    expect((await call("sync/apply", apply)).statusCode).toBe(502);
    failApply = false;
    expect((await call("sync/apply", apply)).json()).toMatchObject({ state: "applied" });
    const adopt = [{ id: grantId, node_id: node, subject: "user", subject_id: atomPerson, level: "write" }];
    expect(appliedRequests).toEqual([
      expect.objectContaining({ adopt }), expect.objectContaining({ adopt }),
    ]);
    expect(JSON.stringify(appliedRequests)).not.toContain("take_over");
    const later = (await call("sync/preview")).json();
    expect((await call("sync/apply", { ...apply, version: later.version, takeOverSubjects: [] })).json()).toMatchObject({ state: "applied" });
    expect(appliedRequests[2]).not.toHaveProperty("adopt");
    await sql`DELETE FROM role_assignments WHERE role_id = ${shared!.id} AND principal_id = ${member}`;
    const afterRevocation = await readFolderPolicy(sql, member);
    expect(afterRevocation.explain("root").level).toBe("edit");
    for (const folder of ["child", "atom-none", "existing", "denied"]) {
      expect(afterRevocation.explain(folder).level).toBe("none");
    }
    await sql`UPDATE atom_connection SET import_decision = NULL, import_decided_at = NULL, import_decided_by = NULL`;
    expect((await call("import/skip", { version: later.version })).json()).toMatchObject({ state: "skipped" });
    expect((await call("sync/preview")).json()).toMatchObject({ state: "preview" });
  } finally {
    fetch.mockRestore();
    await app.close();
    await db.cleanup();
  }
});

it("retains grants that are ineligible for import and ignores matching email", () => {
  const issuer = "https://soulstream.example.test";
  const account = randomUUID();
  const branch = randomUUID();
  const user = randomUUID();
  const base = { id: account, email: "same@example.test", access_scope: "branches" as const,
    role: "viewer" as const, is_active: true,
    identities: [{ issuer, subject: user, confirmed: true }] };
  const grant = { id: randomUUID(), node_id: branch, level: "write" as const,
    user_id: account, key_id: null, group_id: null, everyone: false, source: "manual" as const };
  const classify = (
    person: Parameters<typeof classifyAtomManualGrants>[1][number],
    row: Parameters<typeof classifyAtomManualGrants>[2][number] = grant,
  ) => classifyAtomManualGrants(issuer, [person], [row], new Set([user]), new Set([branch]))[0];
  expect(classify({ ...base, identities: [] })).toMatchObject({ reason: "unlinked" });
  expect(classify({ ...base, identities: [{ issuer, subject: user, confirmed: false }] })).toMatchObject({ reason: "unlinked" });
  expect(classify({ ...base, identities: [{ issuer: "https://other.test", subject: user, confirmed: true }] })).toMatchObject({ reason: "unlinked" });
  expect(classify({ ...base, is_active: false })).toMatchObject({ reason: "inactive" });
  expect(classify({ ...base, access_scope: "all" })).toMatchObject({ reason: "whole_tree" });
  expect(classify({ ...base, role: "admin" })).toMatchObject({ reason: "admin" });
  expect(classify(base, { ...grant, user_id: null, group_id: randomUUID() })).toMatchObject({ reason: "group" });
  expect(classify(base, { ...grant, user_id: null, key_id: randomUUID() })).toMatchObject({ reason: "key" });
  expect(classify(base, { ...grant, user_id: null, everyone: true })).toMatchObject({ reason: "everyone" });
  expect(classify(base, { ...grant, level: "none" })).toMatchObject({ reason: "none" });
  expect(classify(base, { ...grant, node_id: randomUUID() })).toMatchObject({ reason: "unmapped" });
  expect(classify(base, { ...grant, source: "api" })).toBeUndefined();
  expect(classify(base)).toMatchObject({ userId: user, level: "view" });
});
