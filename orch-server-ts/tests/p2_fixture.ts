import { countHarness } from "../../packages/db-schema/scripts/count-harness.mjs";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import postgres from "postgres";
import { startPostgresTestContainer } from "../../packages/db-schema/scripts/postgres-test-container.mjs";
import type { createSessionOwnerResolver } from "../src/session/session_owner.js";

const read = (name: string) =>
  readFileSync(
    new URL("../../packages/db-schema/" + name, import.meta.url),
    "utf8",
  );
export async function fixture() {
  countHarness("p2.partial");
  const container = startPostgresTestContainer({
    user: "tester",
    password: "tester",
    database: "before",
  });
  const url =
    "postgres://tester:tester@127.0.0.1:" + container.port + "/before";
  const notices: string[] = [];
  const sql = postgres(url, {
    max: 1,
    onnotice: (n) => notices.push(n.message ?? ""),
  });
  const cleanup = async () => {
    try {
      await sql.end();
    } finally {
      container.stop();
    }
  };
  try {
    for (let i = 0; ; i++) {
      try {
        await sql`select 1`;
        break;
      } catch (e) {
        if (i >= 50) throw e;
        await delay(200);
      }
    }
    const migrations = JSON.parse(read("migration-manifest.json")).migrations;
    await sql.unsafe(
      read("sql/schema.sql").split("-- Phase 1 permissions")[0]!
        .replace("    is_admin BOOLEAN NOT NULL DEFAULT FALSE,", "    is_admin BOOLEAN NOT NULL DEFAULT FALSE, allowed_folder_ids TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],")
        .replace("assignee_user_id     UUID REFERENCES users(id) ON DELETE RESTRICT,", "assignee_user_id TEXT,"),
    );
    await sql.unsafe(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      migration_id TEXT PRIMARY KEY,
      checksum TEXT NOT NULL CHECK (checksum ~ '^[a-f0-9]{64}$'),
      release_id TEXT NOT NULL,
      ordinal INTEGER NOT NULL UNIQUE CHECK (ordinal > 0),
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      applied_kind TEXT NOT NULL CHECK (
        applied_kind IN ('bootstrap', 'migration', 'fresh_install', 'recovery')
      )
    )
    `);
    for (const [i, m] of migrations.slice(0, 19).entries()) {
      await sql`insert into schema_migrations(migration_id,checksum,release_id,ordinal,applied_kind)
        values(${m.id},${m.sha256},'prior',${i + 1},'fresh_install')`;
    }
    await sql.unsafe(`
      insert into users(email,is_admin,allowed_folder_ids,created_at) values
        ('admin@test',true,'{}','2020-01-01'),('renamed@test',true,'{}',now()),
        ('limited@test',false,'{yes,missing}',now()),('linked@test',false,'{}',now());
      insert into user_email_aliases select 'owner@local',id,now() from users where email='renamed@test';
      insert into user_identities(user_id,provider,issuer,subject) select id,'password','local','installation-owner' from users where email='renamed@test';
      insert into user_identities(user_id,provider,issuer,subject) select id,'google','issuer','subject' from users where email='linked@test';
      insert into folders(id,name) values ('yes','Allowed'),('no','Excluded');
      insert into external_agents(id,name,owner_email) values ('11111111-1111-4111-8111-111111111111','ext','limited@test');
      insert into sessions(session_id,metadata) values
        ('array','[{"type":"caller_info","value":{"source":"browser","email":"admin@test"}},{"type":"caller_info","value":{"source":"agent","email":" LIMITED@test "}}]'),
        ('object','{"callerInfo":{"source":"slack","email":"linked@test"}}'),
        ('ext','{"caller_info":{"source":"external-llm","agent_id":"11111111-1111-4111-8111-111111111111","email":"limited@test"}}'),
        ('alias','{"caller_info":{"source":"browser","email":"owner@local"}}'),
        ('execution',null),('unknown',null);
      insert into sessions(session_id,predecessor_session_id,caller_session_id) values ('child','array',null),('both','array','object');
      insert into cards(id,folder_id,position_key,title) values ('card','yes','a','Test');
      insert into card_execution_requests(id,idempotency_key,keys,card_id,session_id,mode,target,previous_status,actor_user_id)
        values ('r','r','{}','card','execution','create','{}','todo','linked@test');
      insert into recurring_jobs(job_id,owner_email,execution_caller,name,prompt,schedule_expressions,timezone,node_id,agent_id,folder_id,created_idempotency_key,created_by,updated_by)
        values ('job','limited@test','{}','Job','step','["0 0 * * *"]','UTC','local','a','yes','key','user','user');
      insert into webhook_subscriptions(id,owner_email,label,target_session_id,event_types,url,signing_secret)
        values(gen_random_uuid(),'limited@test','hook','child','{session.reply}','https://example.test','test');
    `);
    return {
      sql,
      cleanup,
      notices,
      url,
      container,
      migrate: () => sql.unsafe(read("sql/migrations/" + migrations[19].id)),
    };
  } catch (e) {
    await cleanup();
    throw e;
  }
}

export async function owners(
  sql: postgres.Sql,
  create: typeof createSessionOwnerResolver,
) {
  const resolve = create({
    getSession: async (id) =>
      (await sql`select * from sessions where session_id=${id}`)[0] ?? null,
    findUserByEmail: async (email) =>
      (
        await sql<
          { email: string; isAdmin: boolean; allowedFolderIds: string[] }[]
        >`select email,is_admin as "isAdmin",allowed_folder_ids as "allowedFolderIds" from users where email=${email}`
      )[0] ?? null,
    resolveOwnerAlias: async (email) =>
      (
        await sql`select u.email from user_email_aliases a join users u on u.id=a.user_id where a.email=${email}`
      )[0]?.email,
    findExternalAgent: async (id) =>
      (
        await sql<
          { id: string; ownerEmail: string }[]
        >`select id,owner_email as "ownerEmail" from external_agents where id::text=${id}`
      )[0] ?? null,
    findCardExecutionUser: async (id) =>
      (
        await sql`select actor_user_id from card_execution_requests where session_id=${id} and actor_user_id is not null order by created_at desc,id desc limit 1`
      )[0]?.actor_user_id,
  });
  const result: Record<string, string> = {};
  for (const row of await sql`select session_id from sessions`)
    result[row.session_id] =
      (await resolve(row.session_id))?.ownerEmail ?? "admin@test";
  return result;
}
