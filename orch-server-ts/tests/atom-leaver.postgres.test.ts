import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { resolverFor } from "./sql_test_helpers.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { createIdentityAwareAdminUsersRepository } from "../src/runtime/live_admin_users_route_provider.js";
import { invitations } from "../src/auth/invitations.js";
import { createAtomAutoSync } from "../src/atom/atom_auto_sync.js";

const issuer = "https://install.example";
const email = "leaver@example.test";

async function fixture() {
  const { sql, cleanup } = await openIsolatedPostgres();
  const [user, other] = await sql`INSERT INTO users(email) VALUES (${email}), ('other@example.test') RETURNING id`;
  const people = [user!, other!].map(({ id }) => ({
    id: randomUUID(), email, role: "editor", access_scope: "branches", is_active: true,
    identities: [{ issuer, subject: id, confirmed: true }],
  }));
  const keys = [user!, other!, user!].map((_, i) => ({
    id: randomUUID(), agent_id: String(i), name: null, is_active: i !== 2, api_managed: true,
  }));
  for (const [i, key] of keys.entries()) {
    await sql`INSERT INTO mcp_profiles(id) VALUES (${key.agent_id})`;
    await sql`INSERT INTO atom_profile_keys(profile_id,atom_key_id,user_id,follow_kind)
      VALUES (${key.agent_id},${key.id},${i === 1 ? other!.id : user!.id},'user')`;
  }
  const mode = { hang: false, refusal: 0, loseReply: "", hanging: 0 };
  const server = createServer(async (req, res) => {
    if (mode.hang) { mode.hanging++; return; }
    const [, , , , path, id] = req.url!.split("/");
    const rows = path === "people" ? people : keys;
    if (!id) return res.end(JSON.stringify(rows));
    if (mode.refusal && path === "people") return res.writeHead(mode.refusal).end();
    const row = rows.find(r => r.id === id)!;
    let body = "";
    for await (const chunk of req) body += chunk;
    Object.assign(row, JSON.parse(body));
    if (mode.loseReply === path) { mode.loseReply = ""; return res.destroy(); }
    res.end(JSON.stringify(row));
  });
  const listen = (port = 0) => new Promise<void>(resolve => server.listen(port, "127.0.0.1", resolve));
  await listen();
  const { port } = server.address() as { port: number };
  const url = "http://127.0.0.1:" + port;
  await sql`INSERT INTO atom_connection(admin_key,server_url) VALUES ('fake-admin-token',${url})`;
  const config = { atom_enabled: true, atom_server_url: url, soulstream_public_url: issuer };
  const sqlResolver = resolverFor(sql as unknown as LivePostgresSql);
  const repo = createIdentityAwareAdminUsersRepository({ sqlResolver, atomConfig: async () => config });
  const state = async () => (await sql`SELECT * FROM handovers ORDER BY started_at DESC`)[0];
  const retry = async () => {
    await sql`UPDATE handovers SET atom_retry_at=now() WHERE atom_retry_at IS NOT NULL`;
    const worker = createAtomAutoSync({ sql: sqlResolver.resolveSql, config: async () => config, issuer, warn: console.warn });
    worker.start();
    await worker.stop();
  };
  const stop = () => { server.close(); server.closeAllConnections(); };
  return { sql, people, keys, mode, repo, state, retry, config, stop, restart: () => listen(port),
    user: user!.id, other: other!.id, invites: invitations(sqlResolver, { enabled: async () => false }, async () => false),
    close: async () => { stop(); await cleanup(); } };
}

it.each([false, true])("closes and restores only this person's active access (auto-sync %s)", async auto => {
  const f = await fixture();
  try {
    await f.sql`UPDATE atom_connection SET auto_sync=${auto}`;
    await f.repo.updateUser(email, { disabled: true });
    await expect.poll(f.state).toMatchObject({ atom_state: "closed", atom_key_ids: [f.keys[0]!.id] });
    expect(f.people.map(p => p.is_active)).toEqual([false, true]);
    expect(f.keys.map(k => k.is_active)).toEqual([false, true, false]);
    expect(await f.sql`SELECT auto_sync FROM atom_connection`).toMatchObject([{ auto_sync: auto }]);
    await f.repo.updateUser(email, { disabled: false });
    await expect.poll(() => f.keys[0]!.is_active).toBe(true);
    expect(f.people[0]!.is_active).toBe(true);
    expect(f.keys[2]!.is_active).toBe(false);
    f.people[0]!.is_active = false;
    await f.repo.updateUser(email, { disabled: true });
    await expect.poll(f.state).toMatchObject({ atom_state: "closed", atom_person_id: null });
    await f.repo.updateUser(email, { disabled: false });
    await expect.poll(() => f.keys[0]!.is_active).toBe(true);
    expect(f.people[0]!.is_active).toBe(false);
  } finally { await f.close(); }
});

it.each(["refused", "hang"])("commits locally before Atom replies and resumes after restart (%s)", { timeout: 20000 }, async failure => {
  const f = await fixture();
  try {
    if (failure === "hang") f.mode.hang = true;
    else f.stop();
    await f.sql`INSERT INTO oauth_entities(kind,id,payload) VALUES ('Session','s',${f.sql.json({ accountId: f.user })})`;
    const start = Date.now();
    await f.repo.updateUser(email, { disabled: true });
    expect(Date.now() - start).toBeLessThan(2000);
    expect(await f.repo.findUserByEmail(email)).toMatchObject({ disabled: true });
    expect(await f.sql`SELECT * FROM oauth_entities WHERE id='s'`).toHaveLength(0);
    await expect.poll(f.state, { timeout: 7500 }).toMatchObject({ atom_state: "waiting", atom_failures: 1 });
    if (failure === "hang") f.mode.hang = false;
    else await f.restart();
    await f.retry();
    expect(await f.state()).toMatchObject({ atom_state: "closed" });
    expect([f.people[0]!.is_active, f.keys[0]!.is_active]).toEqual([false, false]);
  } finally { await f.close(); }
});

it.each([403, 409, 0])("flags manual intervention (%s) and still closes profile keys", async status => {
  const f = await fixture();
  try {
    f.mode.refusal = status;
    if (!status) f.people[0]!.identities[0]!.confirmed = false;
    await f.repo.updateUser(email, { disabled: true });
    await expect.poll(f.state).toMatchObject({ atom_state: "manual" });
    expect(f.people[0]!.is_active).toBe(true);
    expect(f.keys[0]!.is_active).toBe(false);
  } finally { await f.close(); }
});

it("cancels retries on return and refuses a changed server", async () => {
  const f = await fixture();
  try {
    f.stop();
    await f.repo.updateUser(email, { disabled: true });
    await expect.poll(f.state).toMatchObject({ atom_failures: 1 });
    await f.repo.updateUser(email, { disabled: false });
    await f.restart();
    await f.retry();
    expect((await f.state())!.ended_at).toBeTruthy();
    expect(f.people[0]!.is_active).toBe(true);
    f.config.atom_server_url += "/changed";
    await f.repo.updateUser(email, { disabled: true });
    await expect.poll(f.state).toMatchObject({ atom_state: "not_connected" });
    expect(f.keys[0]!.is_active).toBe(true);
  } finally { await f.close(); }
});

it("protects page makers and checks Atom before deletion", async () => {
  const f = await fixture();
  try {
    await f.sql`INSERT INTO pages(id,title,created_by_user_id) VALUES ('page','Page',${f.user})`;
    await expect(f.repo.deleteUser(email)).rejects.toThrow(/page/i);
    expect(f.people[0]!.is_active).toBe(true);
    await f.sql`DELETE FROM pages WHERE id='page'`;
    f.stop();
    await expect(f.repo.deleteUser(email)).rejects.toThrow(/disable/i);
    await f.restart();
    await f.repo.deleteUser(email);
    expect(await f.repo.findUserByEmail(email)).toBeNull();
    expect([f.people[0]!.is_active, f.keys[0]!.is_active]).toEqual([false, false]);
  } finally { await f.close(); }
});

it("revokes only unused invitations from the disabled person", async () => {
  const f = await fixture();
  try {
    await f.sql`INSERT INTO invitations(email,created_by,token_hash) VALUES
      ('a@example.test',${f.user},'a'), ('b@example.test',${f.other},'b')`;
    await f.repo.updateUser(email, { disabled: true });
    await expect.poll(f.state).toMatchObject({ atom_state: "closed" });
    expect(await f.invites.accept("a","oidc",issuer,"a","a@example.test",true)).toBeNull();
    expect(await f.invites.accept("b","oidc",issuer,"b","b@example.test",true)).toBeTruthy();
  } finally { await f.close(); }
});

it("refuses deletion of a folder maker before touching Atom", async () => {
  const f = await fixture();
  try {
    await f.sql`INSERT INTO folders(id,name,created_by_user_id) VALUES ('owned','Owned',${f.user})`;
    await expect(f.repo.deleteUser(email)).rejects.toThrow(/referenced/i);
    expect(await f.repo.findUserByEmail(email)).toMatchObject({ disabled: false });
    expect([f.people[0]!.is_active, f.keys[0]!.is_active]).toEqual([true, true]);
  } finally { await f.close(); }
});

it("recovers an active user's key after a partial deletion refusal", async () => {
  const f = await fixture();
  try {
    f.mode.refusal = 403;
    await expect(f.repo.deleteUser(email)).rejects.toThrow(/disable/i);
    expect(await f.repo.findUserByEmail(email)).toMatchObject({ disabled: false });
    await expect.poll(f.state).toMatchObject({ ended_at: expect.any(Date), atom_key_ids: [f.keys[0]!.id], atom_retry_at: null });
    expect(f.people[0]!.is_active).toBe(true);
    expect(f.keys.map(k => k.is_active)).toEqual([true, true, false]);
  } finally { await f.close(); }
});

it.each(["people", "keys"])("restores access after Atom applies a PATCH but loses the %s reply", async path => {
  const f = await fixture();
  try {
    f.mode.loseReply = path;
    await f.repo.updateUser(email, { disabled: true });
    await expect.poll(f.state).toMatchObject({ atom_state: "waiting", atom_failures: 1 });
    await f.retry();
    expect(await f.state()).toMatchObject({ atom_person_id: f.people[0]!.id, atom_key_ids: [f.keys[0]!.id] });
    await f.repo.updateUser(email, { disabled: false });
    await expect.poll(() => f.keys[0]!.is_active).toBe(true);
    expect(f.people[0]!.is_active).toBe(true);
    expect(f.keys[2]!.is_active).toBe(false);
  } finally { await f.close(); }
});

it("disables during a hanging restore without waiting or losing the original access", { timeout: 20000 }, async () => {
  const f = await fixture();
  try {
    await f.repo.updateUser(email, { disabled: true });
    await expect.poll(f.state).toMatchObject({ atom_state: "closed" });
    f.mode.hang = true;
    await f.repo.updateUser(email, { disabled: false });
    await expect.poll(() => f.mode.hanging).toBeGreaterThan(0);
    const start = Date.now();
    await f.repo.updateUser(email, { disabled: true });
    expect(Date.now() - start).toBeLessThan(2000);
    f.mode.hang = false;
    await expect.poll(f.state, { timeout: 7500 }).toMatchObject({
      atom_state: "closed", atom_person_id: f.people[0]!.id, atom_key_ids: [f.keys[0]!.id],
    });
    await f.repo.updateUser(email, { disabled: false });
    await expect.poll(() => f.keys[0]!.is_active).toBe(true);
    expect(f.people[0]!.is_active).toBe(true);
  } finally { await f.close(); }
});
