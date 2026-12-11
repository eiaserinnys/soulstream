import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { exportSession } from "../src/archive/index.js";
import { createArchiveStorageSettings } from "../src/archive/settings.js";
import { EventReadRepository } from "../src/control_plane/repositories/event_read_repository.js";
import { SessionReadRepository } from "../src/control_plane/repositories/session_read_repository.js";
import { listTurnUsage } from "../src/control_plane/repositories/turn_usage_repository.js";
import { serializeSessionRow } from "../src/runtime/live_session_serialization.js";
import { createFullSchemaPostgresHarness, type FullSchemaPostgresHarness } from "./board_yjs_postgres_harness.js";

const TRACE_EVENT_TYPES = ["tool_result", "claude_runtime_hook_event", "progress", "tool_start", "thinking", "debug", "system_message"];
const hasDocker = Boolean(process.env.TEST_DATABASE_URL?.trim()) ||
  spawnSync("docker", ["--version"], { stdio: "ignore" }).status === 0;
const describePostgres = hasDocker ? describe : describe.skip;

describePostgres("archive read model", () => {
  let db: FullSchemaPostgresHarness;
  let root: string;
  let settings: ReturnType<typeof createArchiveStorageSettings>;
  let events: EventReadRepository;
  let sessions: SessionReadRepository;

  beforeAll(async () => {
    db = await createFullSchemaPostgresHarness();
    root = await mkdtemp(join(tmpdir(), "archive-read-model-"));
    settings = createArchiveStorageSettings(async () => db.sql);
    const current = await settings.getSettings();
    await settings.updateSettings({ kind: "local_fs", rootPath: root }, current.version, "test");
    events = new EventReadRepository(db.sql as never, undefined, undefined, undefined, settings);
    sessions = new SessionReadRepository(db.sql as never);
  }, 60_000);

  afterAll(async () => {
    await db?.cleanup();
    if (root) await rm(root, { recursive: true, force: true });
  });

  async function put(sessionId: string, id: number, eventType: string, payload: Record<string, unknown> | null = {}) {
    await db.sql`INSERT INTO events(session_id, id, event_type, payload)
      VALUES (${sessionId}, ${id}, ${eventType}, ${payload === null ? null : db.sql.json(payload as never)})`;
  }

  async function archiveCommitted(sessionId: string, deleteTraceRows = true) {
    await exportSession(db.sql, settings, sessionId);
    if (deleteTraceRows) {
      await db.sql.begin(async tx => {
        await tx`SET LOCAL soulstream.skip_event_search_index = 'on'`;
        await tx`DELETE FROM events WHERE session_id = ${sessionId} AND event_type = ANY(${TRACE_EVENT_TYPES}::text[])`;
      });
    }
    await db.sql`UPDATE session_event_archives SET state = 'committed' WHERE session_id = ${sessionId}`;
  }

  function shape(rows: Array<{ id: number; event_type: string; payload_text: string | null }>) {
    return rows.map(row => ({
      id: row.id,
      event_type: row.event_type,
      payload: row.payload_text === null ? null : JSON.parse(row.payload_text),
    }));
  }

  it("serves committed archive rows together with live rows without touching the database", async () => {
    const sessionId = "Readmodel_stream";
    await db.sql`INSERT INTO sessions(session_id) VALUES (${sessionId})`;
    await put(sessionId, 1, "user_message", { text: "한글 😀\n역슬래시\\", decimal: 0.125, nested: { value: null } });
    await put(sessionId, 2, "assistant_message", { text: "reply", large: "x".repeat(4096) });
    await put(sessionId, 3, "tool_start", { tool_name: "read_file" });
    await put(sessionId, 4, "tool_result", { ok: true });
    await put(sessionId, 5, "thinking", { text: "hmm" });
    await put(sessionId, 6, "progress", { step: 1 });
    await put(sessionId, 7, "debug", { detail: "d" });
    await put(sessionId, 8, "system_message", { text: "system" });
    await put(sessionId, 9, "claude_runtime_hook_event", { hook: "pre" });
    await put(sessionId, 10, "user_message", null);

    const before = await events.streamEventsRaw(sessionId);
    expect(before).toHaveLength(10);

    await archiveCommitted(sessionId);
    const rowCount = await db.sql`SELECT count(*)::int AS count FROM events WHERE session_id = ${sessionId}`;
    const states = await db.sql`SELECT part_seq, state FROM session_event_archives WHERE session_id = ${sessionId} ORDER BY part_seq`;

    const after = await events.streamEventsRaw(sessionId);
    expect(shape(after)).toEqual(shape(before));

    const rowCountAfter = await db.sql`SELECT count(*)::int AS count FROM events WHERE session_id = ${sessionId}`;
    const statesAfter = await db.sql`SELECT part_seq, state FROM session_event_archives WHERE session_id = ${sessionId} ORDER BY part_seq`;
    expect(rowCountAfter).toEqual(rowCount);
    expect(statesAfter).toEqual(states);

    await put(sessionId, 11, "user_message", { text: "after archive" });
    const withNew = await events.streamEventsRaw(sessionId);
    expect(withNew.at(-1)).toMatchObject({ id: 11, event_type: "user_message" });
    expect(shape(withNew.slice(0, 10))).toEqual(shape(before));

    const middle = await events.streamEventsRaw(sessionId, 6);
    expect(middle.map(row => row.id)).toEqual([7, 8, 9, 10, 11]);
  });

  it("rejects a changed archive object without returning partial rows", async () => {
    const sessionId = "Readmodel_corrupt";
    await db.sql`INSERT INTO sessions(session_id) VALUES (${sessionId})`;
    await put(sessionId, 1, "user_message", { text: "first" });
    await put(sessionId, 2, "tool_start", { tool_name: "read_file" });
    await put(sessionId, 3, "assistant_message", { text: "last" });
    await archiveCommitted(sessionId);
    const [part] = await db.sql`SELECT object_key FROM session_event_archives WHERE session_id = ${sessionId} ORDER BY part_seq LIMIT 1`;
    await writeFile(join(root, String(part!.object_key)), "corrupt");

    await expect(events.streamEventsRaw(sessionId)).rejects.toMatchObject({
      code: expect.stringMatching(/^(hash_mismatch|size_mismatch|invalid_archive)$/),
    });
  });

  it("keeps the session list event count and reports historyArchived", async () => {
    const sessionId = "Readmodel_list";
    await db.sql`INSERT INTO sessions(session_id, display_name) VALUES (${sessionId}, ${sessionId})`;
    await put(sessionId, 1, "user_message", { text: "one" });
    await put(sessionId, 2, "tool_start", { tool_name: "read_file" });
    await put(sessionId, 3, "assistant_message", { text: "two" });
    await put(sessionId, 4, "debug", { detail: "d" });

    const listRow = async () => {
      const page = await sessions.listSessionsSummary({ search: sessionId, limit: 10, offset: 0 });
      return page.sessions.find(row => row.session_id === sessionId);
    };
    const before = await listRow();
    expect(before).toBeDefined();
    expect(Number(before!.event_count)).toBe(4);
    expect(before!.history_archived).toBe(false);
    expect(serializeSessionRow(before as Record<string, unknown>).historyArchived).toBe(false);

    await archiveCommitted(sessionId);

    const after = await listRow();
    expect(Number(after!.event_count)).toBe(4);
    expect(after!.history_archived).toBe(true);
    expect(serializeSessionRow(after as Record<string, unknown>).historyArchived).toBe(true);
  });

  it("omits tool_calls for a no_usage turn overlapping a committed archive", async () => {
    const archivedId = "Readmodel_usage_archived";
    const liveId = "Readmodel_usage_live";
    for (const sessionId of [archivedId, liveId]) {
      await db.sql`INSERT INTO sessions(session_id) VALUES (${sessionId})`;
      await put(sessionId, 1, "user_message", { text: "turn one" });
      await put(sessionId, 2, "tool_start", { tool_name: "read_file" });
      await put(sessionId, 3, "session_ended", { termination_reason: "limit_hit" });
    }
    await archiveCommitted(archivedId);

    const { rows } = await listTurnUsage(db.sql as never, {
      until: new Date(Date.now() + 86_400_000),
      cursor: 0,
      limit: 100,
    });
    const archivedTurn = rows.find(row => row.session_id === archivedId && row.kind === "no_usage");
    const liveTurn = rows.find(row => row.session_id === liveId && row.kind === "no_usage");
    expect(archivedTurn).toBeDefined();
    expect(archivedTurn).not.toHaveProperty("tool_calls");
    expect(liveTurn).toBeDefined();
    expect(liveTurn).toMatchObject({ tool_calls: 1 });
  });
});
