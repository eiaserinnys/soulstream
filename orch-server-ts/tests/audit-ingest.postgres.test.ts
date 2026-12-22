import Fastify from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerAuditIngestRoutes } from "../src/audit/audit_ingest_routes.js";
import { createOidcClientRepository } from "../src/auth/oidc_client_repository.js";
import { createAuditRetention } from "../src/audit/audit_retention.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { openIsolatedPostgres, type IsolatedPostgres } from "./isolated_postgres_harness.js";

describe("audit ingest", () => {
  const app = Fastify();
  let db: IsolatedPostgres;
  let allowed: string;
  let noPermission: string;
  let disabled: string;
  let wrongSecret: string;
  beforeAll(async () => {
    db = await openIsolatedPostgres();
    const resolver = { resolveSql: async () => db.sql as unknown as LivePostgresSql, close: async () => {} };
    const clients = createOidcClientRepository(resolver);
    const create = (enabled: boolean, allowAuditIngest: boolean) => clients.create({
      name: "Hub", redirect_uris: ["https://hub.test/callback"], first_party: false,
      enabled, allowAuditIngest, token_endpoint_auth_method: "client_secret_basic",
    }, "admin");
    const header = (id: unknown, secret: unknown) => "Basic " + Buffer.from(id + ":" + secret).toString("base64");
    const active = (await create(true, true))!;
    const ordinary = (await create(true, false))!;
    const inactive = (await create(false, true))!;
    allowed = header(active.client_id, active.client_secret);
    noPermission = header(ordinary.client_id, ordinary.client_secret);
    disabled = header(inactive.client_id, inactive.client_secret);
    wrongSecret = header(active.client_id, "wrong");
    await createAuditRetention(resolver).set(30, "admin");
    registerAuditIngestRoutes(app, db.sql);
  }, 120000);
  afterAll(async () => { await app.close(); await db?.cleanup(); }, 30000);

  const entry = (entry_id: string) => ({
    entry_id, occurred_at: new Date().toISOString(), entry_type: "change",
    action: "apply", result: "allowed", actor: { kind: "person", name: "Dana" }, target: "config",
  });
  const send = (authorization: string | undefined, payload: object) => app.inject({
    method: "POST", url: "/api/audit/ingest", headers: authorization ? { authorization } : {}, payload,
  });

  it("stores Haniel rows and counts concurrent replays as duplicates", async () => {
    const entries = [entry("one"), { ...entry("two"), action: "haniel.remove", node_id: "local" }];
    const responses = await Promise.all([send(allowed, { entries }), send(allowed, { entries })]);
    expect(responses.map(response => response.statusCode)).toEqual([200, 200]);
    expect(responses.map(response => response.json())).toEqual(expect.arrayContaining([
      { accepted: 2, duplicates: 0, rejected: [] },
      { accepted: 0, duplicates: 2, rejected: [] },
    ]));
    expect(await db.sql`
      SELECT channel, action, item_kind, item_id FROM audit_entries
      WHERE source_entry_id IN ('one', 'two') ORDER BY source_entry_id
    `).toEqual([
      { channel: "haniel", action: "haniel.apply", item_kind: "haniel", item_id: "config" },
      { channel: "haniel", action: "haniel.remove", item_kind: "haniel_node", item_id: "config" },
    ]);
  });

  it("requires enabled clients with permission and the correct secret", async () => {
    for (const header of [noPermission, disabled, wrongSecret, undefined]) {
      expect((await send(header, { entries: [entry("denied")] })).statusCode).toBe(401);
    }
    expect(await db.sql`SELECT id FROM audit_entries WHERE source_entry_id = 'denied'`).toEqual([]);
  });

  it("rejects invalid and expired entries and keeps reported identities unverified", async () => {
    const [user] = await db.sql<{ id: string }[]>`INSERT INTO users (email) VALUES ('actor@example.test') RETURNING id`;
    const id = user!.id;
    const reported_by = { agent: "agent", session: id, person: id };
    const response = await send(allowed, { entries: [
      { ...entry("bad"), entry_type: "invalid" },
      { ...entry("expired"), occurred_at: new Date(Date.now() - 31 * 86_400_000).toISOString() },
      { ...entry("reported"), reported_by },
      { ...entry("known"), actor: { kind: "person", name: "Known", user_id: id } },
    ] });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ accepted: 2, duplicates: 0, rejected: [
      { entry_id: "bad", reason: "entry_type" },
      { entry_id: "expired", reason: "older than audit retention" },
    ] });
    expect(await db.sql`
      SELECT user_id, agent_session_id, agent_profile_id, actor_label, reported_by
      FROM audit_entries WHERE source_entry_id IN ('known', 'reported') ORDER BY source_entry_id
    `).toEqual([
      { user_id: id, agent_session_id: null, agent_profile_id: null, actor_label: "Known", reported_by: null },
      { user_id: null, agent_session_id: null, agent_profile_id: null, actor_label: "Dana", reported_by },
    ]);
  });

  it("rejects malformed batch bodies", async () => {
    for (const payload of [{}, { entries: [] }, { entries: Array(501).fill(null) }]) {
      expect((await send(allowed, payload)).statusCode).toBe(400);
    }
  });
});
