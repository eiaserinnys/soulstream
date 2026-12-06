import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFullSchemaPostgresHarness, type FullSchemaPostgresHarness } from "./board_yjs_postgres_harness.js";
import { installCurrentSchema } from "./helpers/schema_test_setup.js";

describe("conversation schema contract", () => {
  let db: FullSchemaPostgresHarness;
  beforeAll(async () => { db = await createFullSchemaPostgresHarness(); }, 60_000);
  afterAll(async () => { await db?.cleanup(); });
  it("gives a new binding empty notices and no initial-instruction flag", async () => {
    const [binding] = await db.sql`INSERT INTO conversation_bindings(account_id,namespace,external_key,session_id,selected_model,phase)
      VALUES ('person','n','defaults','default-binding','sol','complete')
      RETURNING notices, first_input_is_initial_instruction, active_session_id`;
    expect(binding).toMatchObject({ notices: [], first_input_is_initial_instruction: false, active_session_id: null });
    const [execution] = await db.sql`INSERT INTO conversation_executions(thread_id,session_id,ordinal)
      VALUES ('default-binding','default-binding',0) RETURNING phase, notices, release_pending, first_input_is_initial_instruction`;
    expect(execution).toMatchObject({ phase: "complete", notices: [], release_pending: false, first_input_is_initial_instruction: false });
  });
  it("backfills each existing binding and receipt when the schema is applied without executions", async () => {
    await db.sql`DROP TABLE conversation_executions`;
    await db.sql`ALTER TABLE conversation_bindings DROP COLUMN active_session_id`;
    await db.sql`ALTER TABLE conversation_message_receipts DROP COLUMN target_session_id`;
    await db.sql`INSERT INTO conversation_bindings(account_id,namespace,external_key,session_id,selected_model,phase,first_input_is_initial_instruction)
      VALUES ('person','n','k','old-execution','sol','complete',true)`;
    await db.sql`INSERT INTO conversation_message_receipts(session_id,request_id,request_hash,delivery_id,caller_info,status)
      VALUES ('old-execution','req','hash','delivery','{}'::jsonb,'accepted')`;
    await installCurrentSchema(db.sql);
    const [binding] = await db.sql`SELECT active_session_id FROM conversation_bindings WHERE session_id='old-execution'`;
    const [execution] = await db.sql`SELECT session_id,ordinal,first_input_is_initial_instruction FROM conversation_executions WHERE thread_id='old-execution'`;
    const [receipt] = await db.sql`SELECT target_session_id FROM conversation_message_receipts WHERE session_id='old-execution'`;
    expect(binding?.active_session_id).toBe("old-execution");
    expect(execution).toMatchObject({session_id:"old-execution",ordinal:0,first_input_is_initial_instruction:true});
    expect(receipt?.target_session_id).toBe("old-execution");
  }, 60_000);
  it("reapplying the schema preserves an active replacement and receipt targets", async () => {
    await db.sql`INSERT INTO conversation_bindings(account_id,namespace,external_key,session_id,active_session_id,selected_model,phase)
      VALUES ('person','n','reapply','schema-old','schema-new','sol','complete')`;
    await db.sql`INSERT INTO conversation_executions(thread_id,session_id,predecessor_session_id,ordinal) VALUES
      ('schema-old','schema-old',NULL,0),('schema-old','schema-new','schema-old',1)`;
    await db.sql`INSERT INTO conversation_message_receipts(session_id,request_id,request_hash,delivery_id,caller_info,status,target_session_id)
      VALUES ('schema-old','req','hash','schema-delivery','{}'::jsonb,'accepted','schema-new')`;
    await installCurrentSchema(db.sql);
    const [binding] = await db.sql`SELECT active_session_id FROM conversation_bindings WHERE session_id='schema-old'`;
    const executions = await db.sql`SELECT session_id FROM conversation_executions WHERE thread_id='schema-old' ORDER BY ordinal`;
    const [receipt] = await db.sql`SELECT target_session_id FROM conversation_message_receipts WHERE session_id='schema-old'`;
    expect(binding?.active_session_id).toBe("schema-new");
    expect(executions.map(row => row.session_id)).toEqual(["schema-old","schema-new"]);
    expect(receipt?.target_session_id).toBe("schema-new");
  }, 60_000);
});
