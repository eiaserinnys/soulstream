import { recordObservedChildCompletions } from "../src/control_plane/repositories/session_delivery_relation_repository.js";
import { SessionDeliveryRepository } from "../src/control_plane/repositories/session_delivery_repository.js";
import { SessionDeliveryNotificationRepository } from "../src/control_plane/repositories/session_delivery_notification_repository.js";
import { SessionDeliveryRecoveryRepository } from "../src/control_plane/repositories/session_delivery_recovery_repository.js";
import { createProfileStore } from "../src/mcp_central/profile_store.js";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createFullSchemaPostgresHarness, type FullSchemaPostgresHarness } from "./board_yjs_postgres_harness.js";
import { withQueryBudget } from "./helpers/with_query_budget.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { findMoveAccessLoss } from "../src/board/move_access_loss.js";
import { OwnedAgentService } from "../src/owned-agents/service.js";
import { SqlOwnedAgentRepository } from "../src/owned-agents/repository.js";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { resolvePageSessionDefaults } from "../src/page/page_session_defaults.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";

let h: FullSchemaPostgresHarness;
beforeAll(async () => { h = await createFullSchemaPostgresHarness(); }, 60000);
afterAll(async () => h?.cleanup());

it("keeps query budgets across owners, readers, references and cyclic mounts", async () => {
  const { sql } = h;
  const live = sql as unknown as LivePostgresSql;
  const db = createFolderContentSqlAdapter(live);
  const agents = new OwnedAgentService(new SqlOwnedAgentRepository({ resolveSql: async () => live, close: async () => {} }),
    async email => ({ email, isAdmin: false, allowedFolderIds: [] }));
  const cards = new CardControlPlaneService(db, { appendEventTx: async () => 0 }, { emitFolderUpdated: async () => {}, emitCardUpdated: async () => {} });
  const two = withQueryBudget(sql, { maxQueries: 2 });
  await sql`INSERT INTO folders(id,name) VALUES ('f','F'),('hidden','Hidden')`;
  await sql`INSERT INTO users(email) VALUES ('owner@test'),('other@test')`;
  expect((await agents.list("owner@test")).agents).toEqual([]);
  expect(await cards.resolveReferences([])).toEqual([]);
  expect(await findMoveAccessLoss(db, [], null)).toEqual([]);
  await agents.create("other@test", "other");
  await sql`INSERT INTO roles(id,name) VALUES ('00000000-0000-4000-8000-000000000001','Reader')`;
  await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level) VALUES ('00000000-0000-4000-8000-000000000001','folder','f','view')`;
  const refs: string[] = [];
  for (const n of [2, 20]) {
    for (let i = refs.length; i < n; i++) {
      const agent = await agents.create("owner@test", "agent" + i);
      const issued = await agents.issue("owner@test", agent.id);
      if (!i) await agents.revoke("owner@test", agent.id, issued.credential.id);
      const id = "item" + i;
      const [user] = await sql`INSERT INTO users(email,disabled) VALUES (${id+"@test"},${i === 0}) RETURNING id`;
      await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES ('00000000-0000-4000-8000-000000000001','user',${user!.id})`;
      const [card] = await sql`INSERT INTO cards(id,folder_id,position_key,title) VALUES (${id},${i ? "f" : "hidden"},${id},${id}) RETURNING number`;
      refs.push("#" + card!.number + ".s1");
      await sql`INSERT INTO sessions(session_id,card_id) VALUES (${id},${id})`;
    }
    const listing = await two(() => agents.list("owner@test"));
    expect(listing.agents).toHaveLength(n);
    expect(listing.agents.every(a => a.keys.length === 1)).toBe(true);
    expect(listing.agents.filter(a => a.keys[0]?.revokedAt)).toHaveLength(1);
    const results = await two(() => cards.resolveReferences(refs, id => id === "f"));
    expect(results[0]).toHaveProperty("error");
    expect(results[n-1]).toMatchObject({ id: "item" + (n-1) });
    const losses = await withQueryBudget(sql, { maxQueries: 3 })(() => findMoveAccessLoss(db, [{ folderId: "f" }], "hidden"));
    expect(losses).toHaveLength(n-1);
    expect(losses.some(loss => loss.name === "item0@test")).toBe(false);

    const root = "root" + n;
    await sql`INSERT INTO pages(id,title) SELECT ${root}::text || i, ${root}::text || i FROM generate_series(0,${n}::int) i`;
    await sql`INSERT INTO blocks(id,page_id,position_key,block_type,text_plain,properties,collapsed)
      SELECT 'd'||id,id,'a','session_defaults','','{"scope":"project","agentId":"chosen"}',false FROM pages WHERE id=${root+"1"}`;
    await sql`INSERT INTO blocks(id,page_id,parent_id,position_key,block_type,text_plain,properties,collapsed)
      SELECT id,id,CASE WHEN id=${root+"1"} THEN 'd'||id END,'b','paragraph','link','{}',false FROM pages WHERE id LIKE ${root+"%"} AND NOT EXISTS (SELECT 1 FROM blocks WHERE blocks.id=pages.id)`;
    await sql`INSERT INTO block_links(id,source_block_id,link_kind,ordinal,source_start,source_end,target_page_id,target_title,target_title_key)
      SELECT id,id,'mount',1,0,4,CASE WHEN id=${root+"0"} THEN ${root+"1"} ELSE ${root+"0"} END,id,id FROM blocks WHERE id LIKE ${root+"%"} AND NOT EXISTS (SELECT 1 FROM block_links WHERE block_links.id=blocks.id)`;
    expect(await withQueryBudget(sql, { maxQueries: 3 })(() => resolvePageSessionDefaults(db, root+"0", 1))).toBeNull();
    expect(await withQueryBudget(sql, { maxQueries: 3 })(() => resolvePageSessionDefaults(db, root+"0"))).toMatchObject({ sourcePageId: root+"1" });
  }
}, 30000);

it("batches secret writes and ordered delivery claims including missing targets", async () => {
  const { sql } = h;
  const store = createProfileStore();
  const live = sql as unknown as LivePostgresSql;
  const recovery = new SessionDeliveryRecoveryRepository(sql);
  await withQueryBudget(sql, { maxQueries: 0 })(() => store.upsertSecrets(live, new Map()));
  for (const n of [2, 20]) {
    const secrets = new Map(Array.from({ length: n }, (_, i) => ["key" + i, "value" + n]));
    await withQueryBudget(sql, { maxQueries: 1 })(() => store.upsertSecrets(live, secrets));
    expect(await sql`SELECT name FROM mcp_secrets WHERE value=${"value"+n}`).toHaveLength(n);
    const prefix = "batch" + n + "-";
    await sql`INSERT INTO sessions(session_id) VALUES (${prefix})`;
    await sql`INSERT INTO session_deliveries(delivery_id,relation_key,target_session_id,intent,source,payload_hash)
      SELECT ${prefix}::text||i,${prefix}::text||i,CASE WHEN i%2=0 THEN ${prefix}::text END,
        'durable_next_turn','test','hash' FROM generate_series(1,${n}::int) i`;
    const claims = await withQueryBudget(sql, { maxQueries: 8 })(() => recovery.claimRecoverableCompletionDeliveries("token"));
    expect(claims.map(row => row.delivery_id)).toEqual(Array.from({ length: n/2 }, (_, i) => prefix + (2*i+2)));
    expect(await sql`SELECT * FROM session_delivery_attempts WHERE delivery_id LIKE ${prefix+"%"} AND reason='no_current_target'`).toHaveLength(n/2);
  }
});

it("writes ordered binding revisions and expires attempts in batches", async () => {
  const { sql } = h;
  const store = createProfileStore();
  const live = sql as unknown as LivePostgresSql;
  const deliveries = new SessionDeliveryRepository(sql);
  const notifications = new SessionDeliveryNotificationRepository(sql);
  await sql`INSERT INTO mcp_profiles(id) VALUES ('profile')`;
  for (const n of [2, 20]) {
    const prefix = "expire" + n + "-";
    const nodes = Array.from({ length: n }, (_, i) => prefix+i);
    await sql`INSERT INTO mcp_managed_nodes(node_id) SELECT unnest(${sql.array(nodes)}::text[])`;
    const two = withQueryBudget(sql, { maxQueries: 2 });
    expect((await two(() => store.writeBindings(live, "agent", nodes, "profile"))).map(b => b.node_id)).toEqual(nodes);
    expect(await two(() => store.writeBindings(live, "agent", nodes, null))).toEqual([]);
    const revisions = await sql`SELECT snapshot FROM mcp_config_revisions WHERE target_id LIKE ${"agent:"+prefix+"%"} ORDER BY id`;
    expect(revisions).toHaveLength(2*n);
    expect(revisions[n]!.snapshot).toMatchObject({ node_id: nodes[0], deleted: true });
    await sql`INSERT INTO session_deliveries(delivery_id,relation_key,intent,source,payload_hash,state,attempt_token,attempt_expires_at)
      SELECT id,id,'durable_next_turn','test','hash','claimed','old',NOW() FROM unnest(${sql.array(nodes)}::text[]) id`;
    const budget = withQueryBudget(sql, { maxQueries: 9 });
    expect(await budget(() => deliveries.expireStaleDeliveryAttempts())).toBe(n);
    await sql`INSERT INTO session_delivery_notification_outbox(delivery_id,target_session_id,payload,disposition,attempt_expires_at)
      SELECT id,'target','{}','queued',NOW() FROM unnest(${sql.array(nodes)}::text[]) id`;
    expect(await budget(() => notifications.expireStaleNotificationAttempts(1, new Date(0)))).toBe(n);
    const attempts = await sql`SELECT * FROM session_delivery_attempts WHERE delivery_id LIKE ${prefix+"%"} ORDER BY attempt_number`;
    expect(attempts).toHaveLength(2*n);
    expect(attempts[0]).toMatchObject({ attempt_token: "old" });
    expect(attempts[n]).toMatchObject({ outcome: "rejected" });
  }
});

it("validates all child revisions before recording a batch", async () => {
  const { sql } = h;
  await sql`INSERT INTO sessions(session_id) VALUES ('parent')`;
  for (const n of [2, 20]) {
    const prefix = "child-" + n + "-";
    const batch = Array.from({ length: n }, (_, i) => ({
      childSessionId: prefix+i, callerSessionId: "parent", relationKey: prefix+i,
      completionId: prefix+i, consumedTurnId: "turn", observedRevision: 1,
    }));
    await sql`INSERT INTO sessions(session_id,caller_session_id,status,last_event_id)
      SELECT ${prefix}::text||i,'parent','completed',1 FROM generate_series(0,${n-1}::int) i`;
    const stale = batch.map((row, i) => i ? row : { ...row, observedRevision: 2 });
    expect(await recordObservedChildCompletions(sql, stale)).toMatchObject({ status: "revision_mismatch" });
    expect(await sql`SELECT * FROM session_delivery_relation_consumptions WHERE relation_key LIKE ${prefix+"%"}`).toHaveLength(0);
    expect(await withQueryBudget(sql, { maxQueries: 8 })(() => recordObservedChildCompletions(sql, batch)))
      .toEqual({ status: "recorded" });
    expect(await sql`SELECT * FROM session_delivery_relation_consumptions WHERE relation_key LIKE ${prefix+"%"}`).toHaveLength(n);
  }
});

it("prefers a nearer sibling over a grandparent and terminates without a match", async () => {
  const { sql } = h;
  const db = createFolderContentSqlAdapter(sql as unknown as LivePostgresSql);
  await sql`INSERT INTO pages(id,title) VALUES ('leaf','Leaf'),('a','A'),('b','B'),('grand','Grand')`;
  await sql`INSERT INTO blocks(id,page_id,position_key,block_type,text_plain,properties,collapsed)
    SELECT 'defaults-'||id,id,'a','session_defaults','',jsonb_build_object('scope','project','nodeId',id),false
    FROM pages WHERE id IN ('grand','b')`;
  await sql`INSERT INTO blocks(id,page_id,parent_id,position_key,block_type,text_plain,properties,collapsed)
    SELECT 'entry-'||id,id,CASE WHEN id IN ('grand','b') THEN 'defaults-'||id END,'b','paragraph','link','{}',false
    FROM pages WHERE id IN ('leaf','a','b','grand')`;
  await sql`INSERT INTO block_links(id,source_block_id,link_kind,ordinal,source_start,source_end,target_page_id,target_title,target_title_key)
    SELECT src,'entry-'||src,'mount',1,0,4,dst,dst,dst
    FROM (VALUES ('a','leaf'),('b','leaf'),('grand','a'),('leaf','grand')) edges(src,dst)`;
  const read = (limit: number) => withQueryBudget(sql, { maxQueries: 3 })(() => resolvePageSessionDefaults(db, "leaf", limit));
  expect(await read(2)).toBeNull();
  expect(await read(4)).toMatchObject({ nodeId: "b" });
  await sql`UPDATE blocks SET properties='{}' WHERE id IN ('defaults-b','defaults-grand')`;
  expect(await read(64)).toBeNull();
});
