import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { SqlClient } from "../src/control_plane/control_plane_types.js";
import { SessionStartAbortRepository } from "../src/session/session_start_abort_repository.js";
import { sessionStartAbortDeliveryId } from "../src/session/session_start_abort_check.js";
import {
  createFullSchemaPostgresHarness,
  type FullSchemaPostgresHarness,
} from "./board_yjs_postgres_harness.js";

describe("session start abort check against postgres", () => {
  let h: FullSchemaPostgresHarness;
  let repo: SessionStartAbortRepository;

  beforeAll(async () => {
    h = await createFullSchemaPostgresHarness();
    repo = new SessionStartAbortRepository(async () => h.sql as unknown as SqlClient);
  }, 60_000);

  beforeEach(async () => {
    await h.sql`TRUNCATE sessions, session_deliveries RESTART IDENTITY CASCADE`;
    await h.sql`INSERT INTO sessions(session_id, status) VALUES ('root', 'running')`;
  });

  afterAll(async () => {
    await h?.cleanup();
  });

  type Seed = {
    id: string;
    status?: string;
    ageMinutes?: number;
    registration?: string | null;
    terminationEventId?: number | null;
    terminationDetail?: string | null;
    caller?: string | null;
    notify?: boolean;
    userMessage?: boolean;
  };

  async function seed(options: Seed): Promise<void> {
    const at = new Date(Date.now() - (options.ageMinutes ?? 30) * 60_000);
    await h.sql`INSERT INTO sessions(
        session_id, node_id, status, execution_registration_id, termination_event_id,
        termination_detail, caller_session_id, notify_completion, created_at, updated_at
      ) VALUES (
        ${options.id}, 'node-a', ${options.status ?? "initializing"}, ${options.registration ?? null},
        ${options.terminationEventId ?? null}, ${options.terminationDetail ?? null},
        ${options.caller === undefined ? "root" : options.caller}, ${options.notify ?? true}, ${at}, ${at}
      )`;
    if (options.userMessage === true) {
      await h.sql`INSERT INTO events(session_id, id, event_type, payload, created_at)
        VALUES (${options.id}, 1, 'user_message', '{}'::jsonb, ${at})`;
    }
  }

  async function closedByServer(options: Seed): Promise<void> {
    await seed({
      status: "interrupted",
      terminationDetail: "startup_reconciliation",
      ageMinutes: 5,
      ...options,
    });
  }

  it("lists only initializing sessions without registration or user_message older than ten minutes", async () => {
    await seed({ id: "stuck" });
    await seed({ id: "resumed", userMessage: true });
    await seed({ id: "registered", registration: "reg-1" });
    await seed({ id: "fresh", ageMinutes: 3 });
    await seed({ id: "running", status: "running" });

    const candidates = await repo.listCandidates();

    expect(candidates.map((row) => row.sessionId)).toEqual(["stuck"]);
    expect(candidates[0]).toMatchObject({
      nodeId: "node-a",
      status: "initializing",
      executionRegistrationId: null,
      executionCommandId: null,
    });
    expect(typeof candidates[0]!.updatedAt).toBe("string");
  });

  it("lists only unstarted sessions closed by the server with a notifiable distinct caller inside one hour, not yet notified", async () => {
    await closedByServer({ id: "target" });
    await closedByServer({ id: "already-sent" });
    await h.sql`INSERT INTO session_deliveries(
        delivery_id, target_session_id, relation_key, intent, source, payload_hash, state, aggregate_state
      ) VALUES (
        ${sessionStartAbortDeliveryId("already-sent")}, 'root', ${sessionStartAbortDeliveryId("already-sent")},
        'human_live_steer', 'session_start_abort', ${"a".repeat(64)}, 'pending', 'pending'
      )`;
    await closedByServer({ id: "muted", notify: false });
    await closedByServer({ id: "self-call", caller: "self-call" });
    await closedByServer({ id: "no-caller", caller: null });
    await closedByServer({ id: "ended-by-node", terminationEventId: 7 });
    await closedByServer({ id: "old", ageMinutes: 90 });
    await closedByServer({ id: "started", userMessage: true });
    await seed({ id: "still-initializing", ageMinutes: 5 });

    const targets = await repo.listNotifyTargets();

    expect(targets).toEqual([{ sessionId: "target", callerSessionId: "root" }]);
  });
});
