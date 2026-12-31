import { expect, it } from "vitest";
import { completion } from "../../soul-server-ts/tests/helpers/usage_completion.js";
import { EventIngressRepository, type EventIngressSql } from "../src/node/event_ingress_repository.js";
import { createFullSchemaPostgresHarness } from "./board_yjs_postgres_harness.js";
import { sampleModelCatalogStore } from "./helpers/model_catalog.js";
import { SessionStatisticsDailyService } from "../src/usage/session_statistics_daily_service.js";
import { SessionStatisticsRepository } from "../src/usage/session_statistics_repository.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { SESSION_STATISTICS_PROJECTION_SETTING_KEY } from "../src/usage/session_statistics_backfill.js";

const stream = "018f47b7-c6de-7d64-9c8d-0b62cbbb2e10";
const at = "2026-10-19T02:00:00.000Z";
const catalog = sampleModelCatalogStore();

it("resolves started and queued actors and deduplicates worker completions at ingress", async () => {
  const h = await createFullSchemaPostgresHarness();
  const { sql } = h;
  try {
    const email = "reader@test",
      alias = "alias@test";
    const [user] = await sql`INSERT INTO users(email) VALUES (${email}) RETURNING id`;
    await sql`INSERT INTO user_email_aliases(email,user_id) VALUES (${alias},${user!.id})`;
    const [group] = await sql`INSERT INTO groups(name) VALUES ('Readers') RETURNING id`;
    await sql`INSERT INTO group_members(group_id,user_id) VALUES (${group!.id},${user!.id})`;
    await sql`INSERT INTO folders(id,name) VALUES ('private','Private')`;
    await sql`UPDATE system_settings SET value=${sql.json({ state: "ready", normalization_version: 1, covered_since: at })}
      WHERE setting_key=${SESSION_STATISTICS_PROJECTION_SETTING_KEY}`;
    const ingress = new EventIngressRepository(
      { resolveSql: async () => sql as unknown as EventIngressSql },
      undefined,
      undefined,
      { modelCatalog: catalog },
    );
    let seq = 0;
    for (const queued of [false, true])
      for (const actor of [email, alias]) {
        const id = "launch-" + ++seq;
        await sql`INSERT INTO cards(id,folder_id,position_key,title,status) VALUES (${id},'private',${id},'Task','todo')`;
        await sql`INSERT INTO sessions(session_id,card_id,node_id,status,session_type,folder_id,created_at)
        VALUES (${id},${id},'node-a','running','claude','private',${at})`;
        if (queued) {
          await sql`INSERT INTO folder_operations(id,folder_id,target_kind,target_id,operation_type,actor_kind,actor_user_id,payload_json)
          VALUES (${"q-" + id},'private','card',${id},'set_card_status','user',${actor},'{"status":"queued"}'),
                 (${"d-" + id},'private','card',${id},'dispatch_card','system',NULL,${sql.json({ session_id: id })})`;
        } else {
          await sql`INSERT INTO card_execution_requests(id,idempotency_key,keys,card_id,session_id,mode,target,previous_status,actor_user_id)
          VALUES (${id},${id},'{}',${id},${id},'create','{}','todo',${actor})`;
        }
        const payload = await completion(id);
        const batch = {
          type: "event_append_batch" as const,
          protocol_version: 1 as const,
          stream_id: stream,
          first_seq: seq,
          events: [
            {
              session_id: id,
              stream_id: stream,
              source_seq: seq,
              event_type: "complete",
              payload,
              created_at: at,
              searchable_text: null,
              semantic_dedupe_key: null,
              session_effect: null,
              payload_hash: "a".repeat(64),
            },
          ],
        };
        expect(await ingress.commitBatch("node-a", batch)).toMatchObject([{ outcome: "committed" }]);
        expect(await ingress.commitBatch("node-a", batch)).toMatchObject([{ duplicateReceipt: true }]);
        expect(
          await sql`SELECT payer_id,payer_kind,account_id,account_kind FROM session_statistics_facts
        WHERE session_id=${id} AND fact_kind='usage'`,
        ).toEqual([{ payer_id: user!.id, payer_kind: "user", account_id: "team-a", account_kind: "team" }]);
      }
    const repository = new SessionStatisticsRepository(
      createFolderContentSqlAdapter(sql as unknown as LivePostgresSql),
    );
    const service = new SessionStatisticsDailyService(async () => repository, catalog);
    service.close();
    for (const filters of [{}, { group: group!.id }, { payer: user!.id }]) {
      const overview = await service.getOverview({
        query: { period: "all", anchor: "2026-10-19", ...filters },
        timezone: "UTC",
        asOf: "2026-10-20T13:00:00Z",
        viewer: { id: user!.id, all: false },
        access: { restricted: true, allowedFolderIds: [] },
        visibleFolders: [],
        day: null,
      });
      expect(overview.totals.metrics.total_tokens).toBe(48);
      expect(overview.options.attribution?.payer).toEqual([{ value: user!.id, label: email }]);
    }
  } finally {
    await h.cleanup();
  }
}, 90000);
