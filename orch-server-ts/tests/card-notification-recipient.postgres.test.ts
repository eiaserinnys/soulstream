import { expect, it } from "vitest";
import { cardNotificationRecipients } from "../src/cards/card_question_board.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";

it("resolves a single-user legacy card and a recurring-job card without a node fallback", async () => {
  const db = await openIsolatedPostgres();
  const { sql } = db;
  try {
    await sql`INSERT INTO users(email) VALUES ('owner@local')`;
    const lookup = cardNotificationRecipients(async () => sql as unknown as LivePostgresSql, {
      cardCreatorActor: async id => id === "scheduled-card" ? {
        actor_session_id: "timer", actor_user_id: null, direct_team: false, original_caller_email: null,
      } : null,
      findUserByEmail: async () => null,
      resolveSessionOwner: async () => null,
    });
    const card = { id: "legacy", assignee_user_id: null, assignee_session_id: null };
    expect(await lookup.resolveRecipient(card)).toBe("owner@local");

    const [member] = await sql`INSERT INTO users(email) VALUES ('member@example.test') RETURNING id`;
    expect(await lookup.resolveRecipient(card)).toBeNull();
    expect(await lookup.resolveRecipient({ ...card, assignee_user_id: String(member?.id) })).toBe("member@example.test");

    await sql`INSERT INTO folders(id,name) VALUES ('jobs','Jobs')`;
    await sql`INSERT INTO sessions(session_id) VALUES ('timer')`;
    await sql`INSERT INTO recurring_jobs (
      job_id, owner_user_id, owner_email, execution_caller, name, prompt, schedule_expressions,
      timezone, node_id, agent_id, folder_id, created_idempotency_key, created_by, updated_by
    ) VALUES (
      'job', ${member!.id}, 'member@example.test', '{}', 'Job', 'Prompt', '["0 9 * * *"]',
      'UTC', 'local', 'agent', 'jobs', 'job-create', 'member@example.test', 'member@example.test'
    )`;
    await sql`INSERT INTO recurring_job_runs (
      run_id, job_id, trigger, scheduled_for, session_id, job_snapshot, state
    ) VALUES ('run', 'job', 'scheduled', now(), 'timer', '{}', 'running')`;
    expect(await lookup.resolveRecipient({ ...card, id: "scheduled-card" })).toBe("member@example.test");
  } finally {
    await db.cleanup();
  }
}, 120000);
