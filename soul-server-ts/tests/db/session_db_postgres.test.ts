import { countHarness } from "../../../packages/db-schema/scripts/count-harness.mjs";
import { TEST_SCHEMA_PATTERN } from "../../../packages/db-schema/scripts/postgres-test-policy.mjs";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { startPostgresTestContainer } from
  "../../../packages/db-schema/scripts/postgres-test-container.mjs";
import { SessionDB } from "../../src/db/session_db.js";
import type { SqlClient } from
  "../../../orch-server-ts/src/control_plane/control_plane_types.js";
import { SessionPageBindingRepository } from
  "../../../orch-server-ts/src/control_plane/repositories/session_page_binding_repository.js";
import { SessionMutationRepository } from
  "../../../orch-server-ts/src/control_plane/repositories/session_mutation_repository.js";
import { WorktreeRepository } from
  "../../../orch-server-ts/src/control_plane/repositories/worktree_repository.js";
import { configureTestSessionDataHost } from "../helpers/session_data_test_host.js";

type HarnessSql = SqlClient & {
  json(value: unknown): ReturnType<SqlClient["json"]>;
};

function widenJson(sql: SqlClient): HarnessSql {
  const json = sql.json.bind(sql);
  return Object.assign(sql, {
    json: (value: unknown) => json(value as Parameters<SqlClient["json"]>[0]),
  });
}

const TEST_DB_NAME = "session_db_integration_test";
const TEST_USER = "session_db_integration_test";
const TEST_PASSWORD = "session_db_integration_secret";

const hasPostgresTestBackend =
  Boolean(process.env.TEST_DATABASE_URL?.trim()) || hasDockerBinary();
const describePostgres = hasPostgresTestBackend ? describe : describe.skip;

describePostgres("SessionDB PostgreSQL integration", () => {
  let harness: PostgresHarness | undefined;
  let db: SessionDB;
  let sessionMutations: SessionMutationRepository;
  let worktrees: WorktreeRepository;

  beforeAll(async () => {
    harness = await createHarness();
    await applyCurrentSchema(harness.sql);
    await harness.sql`INSERT INTO users (email, is_admin) VALUES ('harness-owner@example.test', TRUE)`;
    db = new SessionDB();
    configureTestSessionDataHost(db, harness.sql);
    db.configureSessionPageBindingHost(
      new SessionPageBindingRepository(harness.sql) as never,
    );
    sessionMutations = new SessionMutationRepository(harness.sql as never);
    worktrees = new WorktreeRepository(harness.sql as never);
  }, 45_000);

  beforeEach(async () => {
    if (!harness) return;
    await harness.sql`DELETE FROM session_mutation_receipts`;
    await harness.sql`UPDATE sessions SET worktree_id = NULL`;
    await harness.sql`DELETE FROM worktrees`;
    await harness.sql`DELETE FROM sessions`;
  }, 15_000);

  afterAll(async () => {
    if (harness) await harness.cleanup();
  }, 15_000);

  it("keeps session_get_all pagination stable for sessions with identical updated_at", async () => {
    const tiedUpdatedAt = new Date("2026-06-14T01:00:00Z");
    const oldUpdatedAt = new Date("2026-06-13T01:00:00Z");
    await harness!.sql`
      INSERT INTO sessions (created_by_user_id, session_id, updated_at, session_type, status)
      VALUES
        (creation_owner(NULL, NULL), 'sess-a', ${tiedUpdatedAt}, 'claude', 'completed'),
        (creation_owner(NULL, NULL), 'sess-c', ${tiedUpdatedAt}, 'claude', 'completed'),
        (creation_owner(NULL, NULL), 'sess-b', ${tiedUpdatedAt}, 'claude', 'completed'),
        (creation_owner(NULL, NULL), 'sess-old', ${oldUpdatedAt}, 'claude', 'completed')
    `;

    await applyCurrentSchema(harness!.sql);

    const firstPage = await harness!.sql<Array<{ session_id: string }>>`
      SELECT session_id FROM session_get_all(NULL, 2, 0)
    `;
    const secondPage = await harness!.sql<Array<{ session_id: string }>>`
      SELECT session_id FROM session_get_all(NULL, 2, 2)
    `;

    expect(firstPage.map((row) => row.session_id)).toEqual(["sess-c", "sess-b"]);
    expect(secondPage.map((row) => row.session_id)).toEqual(["sess-a", "sess-old"]);
    expect(new Set([...firstPage, ...secondPage].map((row) => row.session_id)).size).toBe(4);
  }, 45_000);

  it("persists one idempotent page-binding intent and advances its replay steps", async () => {
    await harness!.sql`
      INSERT INTO sessions (created_by_user_id, session_id, node_id, updated_at, session_type, status)
      VALUES (creation_owner(NULL, NULL), 'sess-binding', 'node-1', NOW(), 'claude', 'running')
    `;
    const repository = db.sessionPageBindings();
    const input = {
      sessionId: "sess-binding",
      nodeId: "node-1",
      targetPageId: null,
      targetBlockId: null,
      targetExpectedVersion: null,
      initialPageState: "pending" as const,
      sessionType: "claude",
      legacyFolderId: null,
    };
    const first = await repository.enqueue(input);
    const duplicate = await repository.enqueue(input);
    expect(first.page_state).toBe("pending");
    expect(duplicate.session_id).toBe(first.session_id);
    expect(await repository.listDue("node-1")).toHaveLength(1);

    await harness!.sql`
      INSERT INTO sessions (created_by_user_id, session_id, node_id, updated_at, session_type, status)
      VALUES (creation_owner(NULL, NULL), 'sess-excluded', 'node-1', NOW(), 'claude', 'running')
    `;
    const excluded = await repository.enqueue({
      ...input,
      sessionId: "sess-excluded",
      initialPageState: "bound",
    });
    expect(excluded.page_state).toBe("bound");
    expect(await repository.listDue("node-1")).toHaveLength(2);

    await repository.markPageBound("sess-binding");
    await repository.markLegacyCompleted("sess-binding");
    await repository.markLegacyCompleted("sess-excluded");
    expect(await repository.get("sess-binding")).toMatchObject({
      page_state: "bound",
      legacy_state: "completed",
    });
    expect(await repository.listDue("node-1")).toHaveLength(0);

    await harness!.sql`
      UPDATE session_page_bindings
      SET page_state = 'manual_repair', legacy_state = 'pending', next_retry_at = NOW()
      WHERE session_id = 'sess-binding'
    `;
    expect(await repository.listDue("node-1")).toHaveLength(0);
  });

  it("enforces exactly one primary session_ref across pages", async () => {
    await harness!.sql`
      INSERT INTO sessions (created_by_user_id, session_id, updated_at, session_type, status)
      VALUES (creation_owner(NULL, NULL), 'sess-primary', NOW(), 'claude', 'running')
    `;
    await harness!.sql`
      INSERT INTO pages (id, title) VALUES ('page-a', 'Page A'), ('page-b', 'Page B');
    `;
    await harness!.sql`
      INSERT INTO blocks (id, page_id, position_key, block_type, properties)
      VALUES ('block-a', 'page-a', 'a', 'session_ref', ${harness!.sql.json({
        sessionId: "sess-primary", primary: true,
      })})
    `;
    await expect(harness!.sql`
      INSERT INTO blocks (id, page_id, position_key, block_type, properties)
      VALUES ('block-b', 'page-b', 'a', 'session_ref', ${harness!.sql.json({
        sessionId: "sess-primary", primary: true,
      })})
    `).rejects.toMatchObject({ code: "23505" });
  });

  it("keeps review registration, terminal, restart, and acknowledge transitions consistent", async () => {
    const now = new Date("2026-07-12T00:00:00Z");
    await sessionMutations.registerSession({
      idempotencyKey: "register:sess-review",
      sessionId: "sess-review",
      nodeId: "node-review",
      agentId: "codex-default",
      claudeSessionId: null,
      sessionType: "claude",
      prompt: "review me",
      clientId: null,
      status: "running",
      createdAt: now,
      updatedAt: now,
      callerSessionId: null,
      predecessorSessionId: null,
      reviewRequired: true,
      reviewState: "not_required",
    });

    await sessionMutations.transitionSession({
      idempotencyKey: "transition:sess-review:completed",
      sessionId: "sess-review",
      fields: { status: "completed", reviewState: "needs_review" },
      updatedAt: new Date("2026-07-12T00:01:00Z"),
    });
    await expect(sessionMutations.acknowledgeReview({
      idempotencyKey: "ack:sess-review:1",
      sessionId: "sess-review",
      updatedAt: new Date("2026-07-12T00:02:00Z"),
    })).resolves.toBe(
      "acknowledged",
    );
    await expect(sessionMutations.acknowledgeReview({
      idempotencyKey: "ack:sess-review:2",
      sessionId: "sess-review",
      updatedAt: new Date("2026-07-12T00:03:00Z"),
    })).resolves.toBe(
      "already_acknowledged",
    );

    // 범용 갱신은 종료 줄을 running으로 되살리지 않는다 (카드 #1315).
    await sessionMutations.transitionSession({
      idempotencyKey: "transition:sess-review:running",
      sessionId: "sess-review",
      fields: { status: "running", reviewState: "acknowledged" },
      updatedAt: new Date("2026-07-12T00:04:00Z"),
    });
    await expect(db.getSession("sess-review")).resolves.toMatchObject({
      status: "completed",
      review_state: "acknowledged",
    });
    // 이어지는 끊김 정리 시험을 위해 실행 중 줄은 직접 세운다.
    await harness!.sql`
      UPDATE sessions SET status = 'running', review_state = 'acknowledged'
      WHERE session_id = 'sess-review'
    `;
    await expect(sessionMutations.reconcileNodeDisconnected(
      "node-review",
      new Date("2026-07-12T00:05:00Z"),
      "node_disconnect",
    )).resolves.toMatchObject({
      interrupted: 1,
      updates: [
        expect.objectContaining({
          sessionId: "sess-review",
          status: "interrupted",
          terminationDetail: "node_disconnect",
          reviewState: "needs_review",
        }),
      ],
    });

    await expect(db.getSession("sess-review")).resolves.toMatchObject({
      status: "interrupted",
      review_required: true,
      review_state: "needs_review",
    });
  }, 30_000);

  it("binds a worktree atomically and rejects a competing terminal resume", async () => {
    await harness!.sql`
      INSERT INTO sessions (created_by_user_id, session_id, node_id, session_type, status)
      VALUES (creation_owner(NULL, NULL), 'owner-session', 'node-worktree', 'claude', 'completed')
    `;
    const registered = await worktrees.register({
      actorSessionId: "owner-session",
      id: "worktree-db-1",
      nodeId: "node-worktree",
      repoId: "repo-a",
      canonicalPath: "/tmp/repo-a--feature",
      branch: "feature/db",
      createdFromSha: "a".repeat(40),
      setupMode: "none",
      setupRequired: false,
      setupStatus: "not_requested",
      managedPaths: [],
      worktreeIdentity: "worktree-db-1",
    });
    expect(registered).toMatchObject({
      createdBySessionId: "owner-session",
      state: "ready",
    });

    const now = new Date("2026-09-22T00:00:00Z");
    await sessionMutations.registerSessionWithWorktree({
      idempotencyKey: "register-worktree:first",
      sessionId: "worktree-session-1",
      nodeId: "node-worktree",
      agentId: "codex-default",
      claudeSessionId: null,
      sessionType: "claude",
      prompt: "first",
      clientId: null,
      status: "initializing",
      createdAt: now,
      updatedAt: now,
      callerSessionId: "owner-session",
      predecessorSessionId: null,
      callerInfo: null,
      worktreeId: "worktree-db-1",
      worktreeActorSessionId: "owner-session",
      ownerFolderId: null,
    });
    await expect(db.getSession("worktree-session-1")).resolves.toMatchObject({
      worktree_id: "worktree-db-1",
    });

    await harness!.sql`
      UPDATE sessions SET status = 'completed'
      WHERE session_id = 'worktree-session-1'
    `;
    await sessionMutations.registerSessionWithWorktree({
      idempotencyKey: "register-worktree:second",
      sessionId: "worktree-session-2",
      nodeId: "node-worktree",
      agentId: "codex-default",
      claudeSessionId: null,
      sessionType: "claude",
      prompt: "second",
      clientId: null,
      status: "initializing",
      createdAt: now,
      updatedAt: now,
      callerSessionId: "owner-session",
      predecessorSessionId: null,
      callerInfo: null,
      worktreeId: "worktree-db-1",
      worktreeActorSessionId: "owner-session",
      ownerFolderId: null,
    });
    const resume = await harness!.sql<Array<{ applied: boolean }>>`
      SELECT applied FROM session_apply_running_transition(
        'worktree-session-1', 'not_required', NULL, TRUE, NOW()
      )
    `;
    expect(resume[0]?.applied).toBe(false);
    const executionRegistration = await harness!.sql<Array<{ applied: boolean }>>`
      SELECT applied FROM session_record_execution_registration(
        'worktree-session-1', 'registration-1', 'command-1',
        'not_required', NULL, TRUE, NOW()
      )
    `;
    expect(executionRegistration[0]?.applied).toBe(false);

    const reconciled = await sessionMutations.reconcileNodeStartup(
      "node-worktree",
      [],
      new Date("2026-09-22T00:01:00Z"),
      await sessionMutations.captureNodeStartupTargets("node-worktree"),
    );
    expect(reconciled).toMatchObject({
      interrupted: 1,
      updates: [
        expect.objectContaining({
          sessionId: "worktree-session-2",
          status: "interrupted",
          terminationDetail: "startup_reconciliation",
        }),
      ],
    });
    await sessionMutations.registerSessionWithWorktree({
      idempotencyKey: "register-worktree:after-startup-recovery",
      sessionId: "worktree-session-3",
      nodeId: "node-worktree",
      agentId: "codex-default",
      claudeSessionId: null,
      sessionType: "claude",
      prompt: "after startup recovery",
      clientId: null,
      status: "initializing",
      createdAt: new Date("2026-09-22T00:02:00Z"),
      updatedAt: new Date("2026-09-22T00:02:00Z"),
      callerSessionId: "owner-session",
      predecessorSessionId: null,
      callerInfo: null,
      worktreeId: "worktree-db-1",
      worktreeActorSessionId: "owner-session",
      ownerFolderId: null,
    });
    await expect(db.getSession("worktree-session-3")).resolves.toMatchObject({
      status: "initializing",
      worktree_id: "worktree-db-1",
    });
    await expect(sessionMutations.reconcileNodeStartup(
      "node-worktree",
      ["worktree-session-3"],
      new Date("2026-09-22T00:03:00Z"),
    )).resolves.toMatchObject({ interrupted: 0, restored: 0, updates: [] });
    await expect(db.getSession("worktree-session-3")).resolves.toMatchObject({
      status: "initializing",
      worktree_id: "worktree-db-1",
    });
  }, 30_000);

  it("reprojects response-loss binding warnings from durable state after restart", async () => {
    const now = new Date("2026-07-13T00:00:00Z");
    await sessionMutations.registerSession({
      idempotencyKey: "register:sess-response-lost",
      sessionId: "sess-response-lost",
      nodeId: "node-review",
      agentId: "codex-default",
      claudeSessionId: null,
      sessionType: "claude",
      prompt: "recover me",
      clientId: null,
      status: "running",
      createdAt: now,
      updatedAt: now,
      callerSessionId: null,
      predecessorSessionId: null,
      reviewRequired: true,
      reviewState: "needs_review",
    });
    await db.sessionPageBindings().enqueue({
      sessionId: "sess-response-lost",
      nodeId: "node-review",
      targetPageId: "page-target",
      targetBlockId: "block-target",
      targetExpectedVersion: 7,
      initialPageState: "pending",
      sessionType: "claude",
      legacyFolderId: null,
    });
    await harness!.sql`
      UPDATE session_page_bindings
      SET page_state = 'manual_repair', legacy_state = 'pending'
      WHERE session_id = 'sess-response-lost'
    `;

    const restarted = new SessionDB();
    configureTestSessionDataHost(restarted, harness!.sql);
    restarted.configureSessionPageBindingHost(
      new SessionPageBindingRepository(harness!.sql) as never,
    );
    const responseLostRead = await restarted.listSessionsForUpstreamDump({
      limit: 10,
      offset: 0,
      nodeId: "node-review",
    });
    expect(responseLostRead.sessions.find(
      (session) => session.session_id === "sess-response-lost",
    )).toMatchObject({
      session_id: "sess-response-lost",
      review_required: true,
      review_state: "needs_review",
      binding_warnings: [
        { code: "PAGE_BINDING_MANUAL_REPAIR" },
        { code: "LEGACY_PROJECTION_PENDING" },
      ],
    });

    await harness!.sql`
      UPDATE session_page_bindings
      SET page_state = 'bound', legacy_state = 'completed'
      WHERE session_id = 'sess-response-lost'
    `;
    const replayed = await restarted.listSessionsForUpstreamDump({
      limit: 10,
      offset: 0,
      nodeId: "node-review",
    });
    expect(replayed.sessions.find(
      (session) => session.session_id === "sess-response-lost",
    )).toMatchObject({ binding_warnings: [] });
  }, 30_000);

});

function hasDockerBinary(): boolean {
  const result = spawnSync("docker", ["--version"], { stdio: "ignore" });
  return result.status === 0;
}

interface PostgresHarness {
  sql: HarnessSql;
  cleanup(): Promise<void>;
}

async function createHarness(): Promise<PostgresHarness> {
  countHarness("session.full");
  const externalUrl = process.env.TEST_DATABASE_URL?.trim();
  if (externalUrl) {
    await assertSafeExternalDatabase(externalUrl);
    return await connect(externalUrl, undefined);
  }

  const container = startPostgresTestContainer({
    user: TEST_USER,
    password: TEST_PASSWORD,
    database: TEST_DB_NAME,
  });

  try {
    return await connect(
      `postgres://${TEST_USER}:${TEST_PASSWORD}@127.0.0.1:${container.port}/${TEST_DB_NAME}`,
      container.stop,
    );
  } catch (err) {
    container.stop();
    throw err;
  }
}

async function connect(url: string, stopContainer: (() => void) | undefined): Promise<PostgresHarness> {
  const schema = `session_db_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const sql = widenJson(postgres(url, { max: 1, idle_timeout: 1 }) as SqlClient);
  await waitForPostgres(sql);
  await sql.unsafe(`CREATE SCHEMA ${schema}`);
  await sql.unsafe(`SET search_path TO ${schema}`);

  return {
    sql,
    async cleanup() {
      try {
        await sql.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      } finally {
        await sql.end({ timeout: 5 });
        stopContainer?.();
      }
    },
  };
}

async function applyCurrentSchema(sql: SqlClient): Promise<void> {
  const schemaSql = readFileSync(
    fileURLToPath(new URL("../../../packages/db-schema/sql/schema.sql", import.meta.url)),
    "utf8",
  );
  await sql.unsafe(schemaSql);
}

async function assertSafeExternalDatabase(url: string): Promise<void> {
  const parsed = new URL(url);
  const name = parsed.pathname.replace(/^\//, "").toLowerCase();
  const full = `${parsed.hostname}/${name}`.toLowerCase();
  const banned = ["atom_db", "reverie", "soulstream", "serendipity"];
  if (!name.includes("test")) {
    throw new Error("TEST_DATABASE_URL database name must include 'test'");
  }
  if (banned.some((token) => full.includes(token))) {
    throw new Error("TEST_DATABASE_URL points at a protected database name");
  }

  const sql = postgres(url, { max: 1, idle_timeout: 1 }) as SqlClient;
  try {
    const rows = await sql<Array<{ count: string | number }>>`
      SELECT COUNT(*)::int AS count
      FROM information_schema.tables
      WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
        AND table_schema !~ ${TEST_SCHEMA_PATTERN}
    `;
    if (Number(rows[0]?.count ?? 0) > 0) {
      throw new Error("TEST_DATABASE_URL must point at an empty test database");
    }
  } finally {
    await sql.end({ timeout: 5 });
  }
}

async function waitForPostgres(sql: SqlClient): Promise<void> {
  const deadline = Date.now() + 30_000;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      await sql`SELECT 1`;
      return;
    } catch (err) {
      lastError = err;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}
