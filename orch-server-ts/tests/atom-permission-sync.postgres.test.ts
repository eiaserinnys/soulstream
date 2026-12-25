import { createServer } from "node:http";
import { expect, it } from "vitest";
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
  try {
    await sql`INSERT INTO folders (id, name) VALUES ('parent', 'Parent')`;
    await sql`INSERT INTO folders (id, name, parent_folder_id) VALUES ('child', 'Child', 'parent')`;
    await sql`INSERT INTO atom_connection (server_url, admin_key) VALUES ('https://atom.example.test', 'fixture')`;
    await sql`INSERT INTO atom_branch_mappings (atom_node_id, atom_node_title, folder_id)
      VALUES (${parent}, 'Parent', 'parent'), (${child}, 'Child', 'child')`;
    const [member] = await sql<{ id: string }[]>`
      INSERT INTO users (email, display_name) VALUES ('member@example.test', 'Member') RETURNING id`;
    await sql`INSERT INTO users (email, disabled) VALUES ('disabled@example.test', true)`;
    const [role] = await sql<{ id: string }[]>`INSERT INTO roles (name) VALUES ('Test access') RETURNING id`;
    await sql`INSERT INTO role_assignments (role_id, principal_kind, principal_id)
      VALUES (${role!.id}, 'user', ${member!.id})`;
    await sql`INSERT INTO role_entries (role_id, resource_kind, resource_id, level)
      VALUES (${role!.id}, 'folder', 'parent', 'use'), (${role!.id}, 'folder', 'child', 'none')`;

    const { description } = await readAtomPermissionSnapshot(sql, issuer, new Map([[child, [parent]]]), new Set());
    const oauth = await findOAuthUser(db.sql, member!.id);
    const policy = await readFolderPolicy(sql, member!.id);
    expect(policy.explain("parent").level).toBe("use");
    expect(policy.explain("child").level).toBe("none");
    expect(description.people.find(person => person.subject === member!.id)).toEqual({
      issuer, subject: oauth!.id, email: oauth!.email, name: "Member", admin: false,
      grants: [{ node_id: child, level: "none" }, { node_id: parent, level: "read" }],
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
