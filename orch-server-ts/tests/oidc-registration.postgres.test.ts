import Fastify from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerClientRoutes } from "../src/auth/oidc_client_routes.js";
import { createOidcClientRepository } from "../src/auth/oidc_client_repository.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { openIsolatedPostgres, type IsolatedPostgres } from "./isolated_postgres_harness.js";

describe("registered web clients", () => {
  const app = Fastify();
  const url = "/api/admin/oidc-clients";
  const input = { name: "Hub", redirect_uris: ["https://hub.test/Callback?A=1"], first_party: false };
  let db: IsolatedPostgres;
  beforeAll(async () => {
    db = await openIsolatedPostgres();
    registerClientRoutes(app, createOidcClientRepository({
      resolveSql: async () => db.sql as unknown as LivePostgresSql, close: async () => {},
    }), { currentEmail: req => req.headers.cookie ?? "admin", isAdminEmail: email => email === "admin" });
  }, 120000);
  afterAll(async () => { await app.close(); await db?.cleanup(); }, 30000);

  it("denies members on every route", async () => {
    for (const [method, suffix] of [["GET",""],["POST",""],["PATCH","/id"],["POST","/id/rotate-secret"],["DELETE","/id"]] as const) {
      expect((await app.inject({ method, url: url + suffix, headers: { cookie: "member" } })).statusCode).toBe(403);
    }
  });

  it("requires explicit trust and exact HTTPS destinations", async () => {
    for (const redirect_uris of [[], ["https://ok.test","http://bad.test"], ["https://a.test/#"], ["https://user:p@a.test"], ["https://*.test"],
      ["HTTPS://hub.test"], ["https://hub.test/\x00"], ["https://hub.test/\x1f"], ["https://hub.test/\x7f"]]) {
      expect((await app.inject({ method: "POST", url, payload: { ...input, redirect_uris } })).statusCode).toBe(400);
    }
    expect((await app.inject({ method: "POST", url, payload: { ...input, first_party: undefined } })).statusCode).toBe(400);
  });

  it("reveals secrets only at issuance and revokes matching entities", async () => {
    const created = await app.inject({ method: "POST", url, payload: input });
    expect(created.statusCode).toBe(201);
    const { id, client_id, client_secret } = created.json();
    expect(client_id).toMatch(/^ss_client_/);
    expect(client_secret).toMatch(/^ss_sec_/);
    const path = url + "/" + id;
    expect((await app.inject({ method: "PATCH", url: path, payload: { redirect_uris: [] } })).statusCode).toBe(400);
    const list = (await app.inject({ method: "GET", url })).json();
    expect(list.clients[0]).toMatchObject({ ...input, client_id });
    expect(JSON.stringify(list)).not.toContain(client_secret);
    expect(list.clients[0]).not.toHaveProperty("client_secret");
    const edit = { name: "Updated", redirect_uris: ["https://hub.test/A", "https://hub.test/a"], first_party: true, token_endpoint_auth_method: "client_secret_post" };
    const updated = await app.inject({ method: "PATCH", url: path, payload: edit });
    expect(updated.json()).toMatchObject(edit);
    expect(updated.json()).not.toHaveProperty("client_secret");
    const rotated = (await app.inject({ method: "POST", url: path + "/rotate-secret" })).json();
    expect(rotated.client_secret).toMatch(/^ss_sec_/);
    expect(rotated.client_secret).not.toBe(client_secret);
    expect(await db.sql`SELECT client_secret FROM oidc_clients WHERE id = ${id}`).toEqual([{ client_secret: rotated.client_secret }]);
    for (const method of ["PATCH", "DELETE"] as const) {
      await db.sql`INSERT INTO oauth_entities(kind,id,payload) VALUES ('AccessToken','token',${db.sql.json({clientId:client_id})})`;
      const response = await app.inject({ method, url: path, ...(method === "PATCH" ? {payload:{enabled:false}} : {}) });
      expect(response.statusCode).toBe(method === "PATCH" ? 200 : 204);
      expect(response.body).not.toContain(rotated.client_secret);
      expect(await db.sql`SELECT id FROM oauth_entities WHERE id='token'`).toEqual([]);
    }
    expect((await app.inject({method:"GET",url})).json().clients).toEqual([]);
  });

  it("allows only Admins to enable audit ingest and records the change", async () => {
    const created = await app.inject({ method: "POST", url, payload: input });
    const { id, allowAuditIngest } = created.json();
    expect(allowAuditIngest).toBe(false);
    const path = url + "/" + id;
    const payload = { allowAuditIngest: true };
    expect((await app.inject({ method: "PATCH", url: path, payload, headers: { cookie: "member" } })).statusCode).toBe(403);
    expect((await app.inject({ method: "PATCH", url: path, payload })).json()).toMatchObject(payload);
    expect(await db.sql`SELECT action, channel FROM audit_entries WHERE item_id = ${id} AND action = 'oidc.client.change'`)
      .toEqual([{ action: "oidc.client.change", channel: "web" }]);
    await app.inject({ method: "DELETE", url: path });
  });

  it("revokes only this client's grants on first-party demotion", async () => {
    const created = await app.inject({ method: "POST", url, payload: { ...input, first_party: true } });
    const { id, client_id } = created.json();
    const payload = db.sql.json({ clientId: client_id });
    await db.sql`INSERT INTO oauth_entities (kind, id, payload) VALUES
      ('Grant', 'auto', ${payload}), ('AccessToken', 'active', ${payload}),
      ('Grant', 'other', '{"clientId":"another-client"}')`;
    const demote = () => app.inject({ method: "PATCH", url: url + "/" + id, payload: { first_party: false } });
    expect((await demote()).json()).toMatchObject({ first_party: false, enabled: true });
    const ids = () => db.sql`SELECT id FROM oauth_entities WHERE id IN ('auto','active','other','consented') ORDER BY id`;
    expect(await ids()).toEqual([{ id: "active" }, { id: "other" }]);

    await db.sql`INSERT INTO oauth_entities (kind, id, payload) VALUES ('Grant', 'consented', ${payload})`;
    expect((await demote()).statusCode).toBe(200);
    expect(await ids()).toEqual([{ id: "active" }, { id: "consented" }, { id: "other" }]);
    await app.inject({ method: "DELETE", url: url + "/" + id });
  });
});
