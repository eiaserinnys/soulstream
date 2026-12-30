import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPagePostgresHarness, type PagePostgresHarness } from "./page/page_postgres_harness.js";
import { EventReadRepository } from "../src/control_plane/repositories/event_read_repository.js";
import { readSubagentUsage } from "../src/control_plane/repositories/turn_usage_subagent_reader.js";

const SINCE = new Date("2026-10-05T01:00:00.000Z");
const UNTIL = new Date("2026-10-05T02:00:00.000Z");
const at = (time: string) => new Date(`2026-10-05T${time}Z`);

type UsagePage = { rows: Record<string, unknown>[]; total: number };
type UsageSessionRow = Record<string, unknown>;

describe("EventReadRepository turn usage reads (real Postgres)", () => {
  let h: PagePostgresHarness;
  let repository: EventReadRepository;

  async function put(sessionId: string, id: number, eventType: string, createdAt: Date, payload: Record<string, unknown>) {
    await h.sql`INSERT INTO events(session_id, id, event_type, payload, created_at)
      VALUES (${sessionId}, ${id}, ${eventType}, ${h.sql.json(payload as never)}, ${createdAt})`;
  }

  async function listTurnUsage(query: Record<string, unknown>): Promise<UsagePage> {
    return await (repository as unknown as {
      listTurnUsage(value: Record<string, unknown>): Promise<UsagePage>;
    }).listTurnUsage(query);
  }

  async function summarizeTurnUsage(query: Record<string, unknown>): Promise<UsageSessionRow[]> {
    return await (repository as unknown as {
      summarizeTurnUsage(value: Record<string, unknown>): Promise<UsageSessionRow[]>;
    }).summarizeTurnUsage(query);
  }

  beforeAll(async () => {
    h = await createPagePostgresHarness();
    repository = new EventReadRepository(h.sql);
    await h.sql`CREATE TABLE session_statistics_facts (
      session_id text, event_id bigint, part_key text, payer_kind text, payer_id text,
      account_kind text, account_id text, PRIMARY KEY(session_id,event_id,part_key))`;
    await h.sql`ALTER TABLE sessions ADD COLUMN model_preset TEXT, ADD COLUMN client_id TEXT`;
    await h.sql`INSERT INTO sessions(session_id, display_name, node_id, agent_id, model_preset, created_at)
      VALUES
        ('s-cl', 'Claude 세션', 'node-a', 'agent-a', 'claude-preset', ${at("01:00:00.000")}),
        ('s-old', '옛 세션', 'node-b', 'agent-b', 'old-preset', ${new Date("2026-10-01T00:00:00.000Z")}),
        ('s-codex', 'Codex 세션', 'node-c', 'agent-c', 'codex-preset', ${at("01:02:00.000")}),
        ('s-next', '다음 메시지 세션', 'node-d', 'agent-d', 'next-preset', ${at("01:03:00.000")})`;

    await put("s-cl", 1, "context_manifest", at("01:00:00.000"), { total_chars: 100 });
    await put("s-cl", 2, "context_manifest", at("01:00:01.000"), { total_chars: 110 });
    await put("s-cl", 3, "user_message", at("01:00:02.000"), { text: "turn one" });
    await put("s-cl", 4, "context_manifest", at("01:00:03.000"), { total_chars: 120 });
    await put("s-cl", 5, "complete", at("01:00:04.000"), {
      model: "claude-model",
      usage: { input_tokens: 10, cache_read_input_tokens: 2, cache_creation_input_tokens: 3, output_tokens: 4 },
      turn_cost_usd: 0.1256789,
      first_call: { input_tokens: 8, cached_input_tokens: 1 },
    });
    await put("s-cl", 6, "result", at("01:00:05.000"), {
      success: true,
      usage: { input_tokens: 999, cached_input_tokens: 100, output_tokens: 999 },
    });
    await put("s-cl", 7, "user_message", at("01:10:00.000"), { text: "no usage" });
    await put("s-cl", 8, "context_manifest", at("01:10:01.000"), { total_chars: 130 });
    await put("s-cl", 9, "tool_start", at("01:10:02.000"), { tool_name: "read_file" });
    await put("s-cl", 10, "session_ended", at("01:10:03.000"), { termination_reason: "limit_hit" });
    await put("s-cl", 11, "user_message", at("01:20:00.000"), { text: "still running" });

    await put("s-old", 1, "user_message", at("01:02:00.000"), { text: "old format" });
    await put("s-old", 2, "complete", at("01:02:01.000"), { model: "old-model" });
    await put("s-old", 3, "session_ended", at("01:02:02.000"), { termination_reason: "completed" });

    await put("s-codex", 1, "user_message", at("01:03:00.000"), { text: "codex complete" });
    await put("s-codex", 2, "complete", at("01:03:01.000"), {
      model: "codex-model",
      usage: { input_tokens: 20, cached_input_tokens: 5, output_tokens: 6 },
      turn_cost_usd: 0.5,
      first_call: { input_tokens: 11, cached_input_tokens: 2 },
    });
    await put("s-codex", 3, "user_message", at("01:04:00.000"), { text: "failed result" });
    await put("s-codex", 4, "result", at("01:04:01.000"), {
      success: false,
      model: "codex-model",
      usage: { input_tokens: 12, cached_input_tokens: 2, output_tokens: 3 },
      turn_cost_usd: 0.25,
    });
    await put("s-codex", 5, "user_message", at("01:05:00.000"), { text: "failed error" });
    await put("s-codex", 6, "error", at("01:05:01.000"), {
      model: "codex-model",
      usage: { input_tokens: 0, cached_input_tokens: 0, output_tokens: 1 },
      turn_cost_usd: 0.05,
    });

    await put("s-next", 1, "user_message", at("01:06:00.000"), { text: "closed by next message" });
    await put("s-next", 2, "user_message", at("01:07:00.000"), { text: "usage turn" });
    await put("s-next", 3, "complete", at("01:07:01.000"), {
      model: "next-model",
      usage: { input_tokens: 7, cache_read_input_tokens: 1, output_tokens: 2 },
      turn_cost_usd: 0.1,
    });
    await put("s-next", 4, "user_message", at("01:08:00.000"), { text: "open turn" });
  }, 60_000);

  afterAll(async () => { await h?.cleanup(); });

  it("normalizes Claude and Codex rows, keeps failed usage, and counts only closed no-usage turns", async () => {
    const { rows, total } = await listTurnUsage({
      sessionId: undefined,
      since: SINCE,
      until: UNTIL,
      cursor: 0,
      limit: 100,
    });

    expect(total).toBe(8);
    expect(rows.map((row) => `${row.session_id}#${row.event_id}:${row.kind}`)).toEqual([
      "s-cl#5:complete",
      "s-old#1:no_usage",
      "s-codex#2:complete",
      "s-codex#4:failed",
      "s-codex#6:failed",
      "s-next#1:no_usage",
      "s-next#3:complete",
      "s-cl#7:no_usage",
    ]);
    expect(rows[0]).toMatchObject({
      input_tokens: 15,
      cached_input_tokens: 2,
      cache_write_tokens: 3,
      output_tokens: 4,
      cost_usd: 0.1256789,
      first_call_input_tokens: 8,
      first_call_cached_tokens: 1,
      injection_chars: 120,
    });
    expect(rows[0]).not.toHaveProperty("ended");
    expect(rows[0]).not.toHaveProperty("tool_calls");
    expect(rows.find((row) => row.session_id === "s-codex" && row.event_id === 2)).toMatchObject({
      input_tokens: 20,
      cached_input_tokens: 5,
      output_tokens: 6,
      cost_usd: 0.5,
      first_call_input_tokens: 11,
    });
    expect(rows.find((row) => row.session_id === "s-codex" && row.event_id === 2)).not.toHaveProperty("cache_write_tokens");
    expect(rows.find((row) => row.session_id === "s-codex" && row.event_id === 4)?.kind).toBe("failed");
    expect(rows.find((row) => row.session_id === "s-codex" && row.event_id === 6)?.kind).toBe("failed");
    expect(rows.find((row) => row.session_id === "s-cl" && row.event_id === 6)).toBeUndefined();

    const closedByEnd = rows.find((row) => row.session_id === "s-cl" && row.event_id === 7)!;
    expect(closedByEnd).toMatchObject({ kind: "no_usage", injection_chars: 120, ended: "limit_hit", tool_calls: 1 });
    expect(rows.find((row) => row.session_id === "s-old" && row.event_id === 1)).toMatchObject({
      kind: "no_usage",
      ended: "completed",
      tool_calls: 0,
    });
    expect(rows.find((row) => row.session_id === "s-next" && row.event_id === 1)).toMatchObject({
      kind: "no_usage",
      tool_calls: 0,
    });
    expect(rows.find((row) => row.session_id === "s-next" && row.event_id === 1)).not.toHaveProperty("ended");
    expect(rows.find((row) => row.session_id === "s-cl" && row.event_id === 11)).toBeUndefined();
  });

  it("uses one count for paging and session-only reads include the full session", async () => {
    const page = await listTurnUsage({
      sessionId: undefined,
      since: SINCE,
      until: UNTIL,
      cursor: 2,
      limit: 2,
    });
    expect(page.total).toBe(8);
    expect(page.rows.map((row) => `${row.session_id}#${row.event_id}`)).toEqual(["s-codex#2", "s-codex#4"]);

    const singleSession = await listTurnUsage({
      sessionId: "s-cl",
      since: undefined,
      until: UNTIL,
      cursor: 0,
      limit: 100,
    });
    expect(singleSession.total).toBe(2);
    expect(singleSession.rows.map((row) => row.kind)).toEqual(["complete", "no_usage"]);
    expect(singleSession.rows[0]).toMatchObject({
      name: "Claude 세션",
      agent_id: "agent-a",
      node_id: "node-a",
      model_preset: "claude-preset",
    });
  });

  it("normalizes missing agent IDs and returns LLM client identity", async () => {
    await h.sql`INSERT INTO sessions(session_id, agent_id, session_type, client_id) VALUES
      ('s-llm-null', NULL, 'llm', 'translate'), ('s-llm-empty', '', 'llm', 'translate')`;
    await put("s-llm-null", 1, "user_message", at("01:30:00.000"), { text: "hello" });
    await put("s-llm-null", 2, "session_ended", at("01:30:01.000"), {});
    await put("s-llm-empty", 1, "user_message", at("01:30:00.000"), { text: "hello" });
    await put("s-llm-empty", 2, "session_ended", at("01:30:01.000"), {});
    const rows = await summarizeTurnUsage({ since: SINCE, until: UNTIL });
    for (const id of ["s-llm-null", "s-llm-empty"]) {
      expect(rows.find((item) => item.session_id === id)).toMatchObject({ session_type: "llm", client_id: "translate", turns_without_usage: 1 });
      expect(rows.find((item) => item.session_id === id)?.agent_id).toBeUndefined();
    }
    await h.sql`DELETE FROM sessions WHERE session_id IN ('s-llm-null', 's-llm-empty')`;
  });

  it("returns one summary row per session, including sessions with only no-usage turns", async () => {
    const rows = await summarizeTurnUsage({ since: SINCE, until: UNTIL });

    expect(rows).toHaveLength(4);
    expect(rows.find((row) => row.session_id === "s-cl")).toMatchObject({
      turns: 1,
      turns_without_usage: 1,
      input_tokens: 15,
      cached_input_tokens: 2,
      cache_write_tokens: 3,
      output_tokens: 4,
      cost_usd: 0.1256789,
      model: "claude-model",
      first_call_input_tokens: 8,
      injection_chars: 130,
      agent_id: "agent-a",
      node_id: "node-a",
      display_name: "Claude 세션",
    });
    expect(rows.find((row) => row.session_id === "s-old")).toMatchObject({ turns: 0, turns_without_usage: 1 });
    expect(rows.find((row) => row.session_id === "s-codex")).toMatchObject({ turns: 3, turns_without_usage: 0 });
    expect(rows.find((row) => row.session_id === "s-next")).toMatchObject({ turns: 1, turns_without_usage: 1 });
  });

  it("bounds no-usage enrichment at the next user message outside the selected period", async () => {
    await h.sql`INSERT INTO sessions(session_id, display_name, node_id, agent_id, model_preset, created_at)
      VALUES ('s-resumed', '재개 세션', 'node-e', 'agent-e', 'resume-preset', ${at("01:30:00.000")})`;
    await put("s-resumed", 1, "user_message", at("01:30:00.000"), { text: "closed turn" });
    await put("s-resumed", 2, "session_ended", at("01:30:01.000"), { termination_reason: "limit_hit" });
    await put("s-resumed", 3, "user_message", at("02:00:01.000"), { text: "next turn" });
    await put("s-resumed", 4, "tool_start", at("02:00:02.000"), { tool_name: "read_file" });
    await put("s-resumed", 5, "session_ended", at("02:00:03.000"), { termination_reason: "completed" });

    const { rows, total } = await listTurnUsage({
      sessionId: "s-resumed",
      since: SINCE,
      until: UNTIL,
      cursor: 0,
      limit: 100,
    });

    expect(total).toBe(1);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      event_id: 1,
      kind: "no_usage",
      ended: "limit_hit",
      tool_calls: 0,
    });
  });

  it("counts failed results and complete usage after one user message and ignores successful results", async () => {
    await h.sql`INSERT INTO sessions(session_id, display_name, node_id, agent_id, model_preset, created_at)
      VALUES ('s-result-split', '결과 분리 세션', 'node-h', 'agent-h', 'claude-preset', ${at("01:40:00.000")})`;
    await put("s-result-split", 1, "user_message", at("01:40:00.000"), { text: "one turn" });
    await put("s-result-split", 2, "result", at("01:40:01.000"), {
      success: true,
      model: "split-model",
      usage: { input_tokens: 500, output_tokens: 500 },
      turn_cost_usd: 9.9,
    });
    await put("s-result-split", 3, "result", at("01:40:02.000"), {
      success: false,
      model: "split-model",
      usage: { input_tokens: 12, output_tokens: 3 },
      turn_cost_usd: 0.25,
      first_call: { input_tokens: 4 },
    });
    await put("s-result-split", 4, "complete", at("01:40:03.000"), {
      model: "split-model",
      usage: { input_tokens: 7, output_tokens: 2 },
      turn_cost_usd: 0.1,
    });

    const rows = await summarizeTurnUsage({ since: SINCE, until: UNTIL });
    expect(rows.find((row) => row.session_id === "s-result-split")).toMatchObject({
      turns: 2,
      turns_without_usage: 0,
      input_tokens: 19,
      output_tokens: 5,
      cost_usd: 0.35,
      model: "split-model",
      first_call_input_tokens: 4,
    });

    await h.sql`DELETE FROM sessions WHERE session_id = 's-result-split'`;
  });

  it("diffs cumulative model_usage into per-turn subagent tokens and prefers the complete payload over a stale result", async () => {
    await h.sql`INSERT INTO sessions(session_id, display_name, node_id, agent_id, model_preset, created_at)
      VALUES ('s-sub', '하위 에이전트 세션', 'node-g', 'agent-g', 'claude-preset', ${at("01:50:00.000")})`;
    await put("s-sub", 1, "user_message", at("01:50:00.000"), { text: "turn one" });
    await put("s-sub", 2, "complete", at("01:50:01.000"), {
      model: "claude-opus-5-5",
      usage: { input_tokens: 800, cache_read_input_tokens: 200, output_tokens: 100 },
      turn_cost_usd: 1.0,
      model_usage: {
        "claude-opus-5-5[1m]": {
          inputTokens: 2000,
          cacheReadInputTokens: 400,
          cacheCreationInputTokens: 0,
          outputTokens: 160,
          costUSD: 1.5,
          canonicalModel: "claude-opus-5-5",
        },
        "claude-sonnet-5-5": {
          inputTokens: 500,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
          outputTokens: 40,
          costUSD: 0.25,
        },
      },
    });
    await put("s-sub", 3, "user_message", at("01:51:00.000"), { text: "turn two" });
    await put("s-sub", 4, "result", at("01:51:01.000"), {
      success: true,
      model_usage: {
        "claude-sonnet-5-5": { inputTokens: 9999, outputTokens: 9999, costUSD: 9 },
      },
    });
    await put("s-sub", 5, "complete", at("01:51:02.000"), {
      model: "claude-opus-5-5",
      usage: { input_tokens: 250, cache_read_input_tokens: 50, output_tokens: 50 },
      turn_cost_usd: 0.25,
      model_usage: {
        "claude-opus-5-5[1m]": {
          inputTokens: 2400,
          cacheReadInputTokens: 450,
          cacheCreationInputTokens: 0,
          outputTokens: 190,
          costUSD: 1.75,
          canonicalModel: "claude-opus-5-5",
        },
        "claude-sonnet-5-5": {
          inputTokens: 800,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
          outputTokens: 60,
          costUSD: 0.5,
        },
        "claude-haiku-5-5": {
          inputTokens: 100,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
          outputTokens: 10,
          costUSD: 0.125,
        },
      },
    });

    const { rows } = await listTurnUsage({
      sessionId: "s-sub",
      since: SINCE,
      until: UNTIL,
      cursor: 0,
      limit: 100,
    });

    const withoutSince = await listTurnUsage({
      sessionId: "s-sub", since: undefined, until: UNTIL, cursor: 0, limit: 100,
    });
    expect(withoutSince.total).toBe(2);
    expect(withoutSince.rows).toEqual(rows);

    expect(rows.map((row) => row.event_id)).toEqual([2, 5]);
    expect(rows[0]).toMatchObject({
      subagent_input_tokens: 1900,
      subagent_cached_input_tokens: 200,
      subagent_cache_write_tokens: 0,
      subagent_output_tokens: 100,
      subagent_cost_usd: 0.75,
    });
    expect(rows[0]?.subagent_models).toEqual([
      {
        model: "claude-opus-5-5",
        input_tokens: 1400,
        cached_input_tokens: 200,
        cache_write_tokens: 0,
        output_tokens: 60,
        cost_usd: 0.5,
      },
      {
        model: "claude-sonnet-5-5",
        input_tokens: 500,
        cached_input_tokens: 0,
        cache_write_tokens: 0,
        output_tokens: 40,
        cost_usd: 0.25,
      },
    ]);
    expect(rows[1]).toMatchObject({
      subagent_input_tokens: 550,
      subagent_cached_input_tokens: 0,
      subagent_cache_write_tokens: 0,
      subagent_output_tokens: 30,
      subagent_cost_usd: 0.375,
    });
    expect(rows[1]?.subagent_models).toEqual([
      {
        model: "claude-sonnet-5-5",
        input_tokens: 300,
        cached_input_tokens: 0,
        cache_write_tokens: 0,
        output_tokens: 20,
        cost_usd: 0.25,
      },
      {
        model: "claude-haiku-5-5",
        input_tokens: 100,
        cached_input_tokens: 0,
        cache_write_tokens: 0,
        output_tokens: 10,
        cost_usd: 0.125,
      },
      {
        model: "claude-opus-5-5",
        input_tokens: 150,
        cached_input_tokens: 0,
        cache_write_tokens: 0,
        output_tokens: 0,
        cost_usd: 0,
      },
    ]);
  });

  it("anchors the since boundary on the latest usage turn before the period", async () => {
    await h.sql`INSERT INTO sessions(session_id, display_name, node_id, agent_id, model_preset, created_at)
      VALUES ('s-anchor', '기준점 세션', 'node-h', 'agent-h', 'claude-preset', ${at("00:30:00.000")})`;
    await put("s-anchor", 1, "user_message", at("00:30:00.000"), { text: "before period" });
    await put("s-anchor", 2, "complete", at("00:30:01.000"), {
      model: "claude-opus-5-5",
      usage: { input_tokens: 900, cache_read_input_tokens: 100, output_tokens: 100 },
      turn_cost_usd: 0.9,
      model_usage: {
        "claude-opus-5-5": {
          inputTokens: 1000,
          cacheReadInputTokens: 100,
          cacheCreationInputTokens: 0,
          outputTokens: 100,
          costUSD: 1.0,
        },
      },
    });
    await put("s-anchor", 3, "user_message", at("01:00:30.000"), { text: "inside period" });
    await put("s-anchor", 4, "complete", at("01:00:31.000"), {
      model: "claude-opus-5-5",
      usage: { input_tokens: 350, cache_read_input_tokens: 50, output_tokens: 40 },
      turn_cost_usd: 0.125,
      model_usage: {
        "claude-opus-5-5": {
          inputTokens: 1600,
          cacheReadInputTokens: 150,
          cacheCreationInputTokens: 0,
          outputTokens: 150,
          costUSD: 1.25,
        },
      },
    });

    const { rows } = await listTurnUsage({
      sessionId: "s-anchor",
      since: SINCE,
      until: UNTIL,
      cursor: 0,
      limit: 100,
    });

    expect(rows.map((row) => row.event_id)).toEqual([4]);
    expect(rows[0]).toMatchObject({
      subagent_input_tokens: 250,
      subagent_cached_input_tokens: 0,
      subagent_cache_write_tokens: 0,
      subagent_output_tokens: 10,
      subagent_cost_usd: 0.125,
    });
    expect(rows[0]?.subagent_models).toEqual([
      {
        model: "claude-opus-5-5",
        input_tokens: 250,
        cached_input_tokens: 0,
        cache_write_tokens: 0,
        output_tokens: 10,
        cost_usd: 0.125,
      },
    ]);

    const summary = await summarizeTurnUsage({ since: SINCE, until: UNTIL });
    const anchorRow = summary.find((row) => row.session_id === "s-anchor");
    expect(anchorRow).toMatchObject({
      subagent_input_tokens: 250,
      subagent_output_tokens: 10,
      subagent_cost_usd: 0.125,
    });

    // Adding other sessions must not change the selected session's anchor or rollup.
    const one = await readSubagentUsage(h.sql, ["s-anchor"], { since: SINCE, until: UNTIL });
    const many = await readSubagentUsage(h.sql, ["s-anchor", "s-sub", "s-codex"], { since: SINCE, until: UNTIL });
    expect(many.get("s-anchor")).toEqual(one.get("s-anchor"));
    expect(one.get("s-anchor")?.anchorEventIds).toEqual(new Set([2]));
    expect(one.get("s-anchor")?.rollups.get(4)).toMatchObject({
      subagent_input_tokens: 250, subagent_output_tokens: 10, subagent_cost_usd: 0.125,
    });

    const sessionIds = ["s-anchor", "s-sub"];
    const before = await h.sql`
      SELECT session_id, id, created_at, event_type FROM events
      WHERE event_type IN ('complete', 'result', 'error')
        AND session_id = ANY(${sessionIds}::text[])
        AND created_at >= ${SINCE} AND created_at < ${UNTIL}
      ORDER BY session_id, id
    `;
    const after = await h.sql`
      WITH picked AS MATERIALIZED (
        SELECT session_id, id, created_at, event_type FROM events
        WHERE event_type IN ('complete', 'result', 'error')
          AND created_at >= ${SINCE} AND created_at < ${UNTIL}
      )
      SELECT * FROM picked WHERE session_id = ANY(${sessionIds}::text[])
      ORDER BY session_id, id
    `;
    expect(after).toEqual(before);
    expect(after.map((row) => `${row.session_id}#${row.id}`)).toEqual([
      "s-anchor#4", "s-sub#2", "s-sub#4", "s-sub#5",
    ]);
  });

  it("resets the diff base when the CLI process restarts and cumulative usage drops", async () => {
    await h.sql`INSERT INTO sessions(session_id, display_name, node_id, agent_id, model_preset, created_at)
      VALUES ('s-restart', '재시작 세션', 'node-i', 'agent-i', 'claude-preset', ${at("01:10:00.000")})`;
    await put("s-restart", 1, "user_message", at("01:10:00.000"), { text: "first process" });
    await put("s-restart", 2, "complete", at("01:10:01.000"), {
      model: "claude-opus-5-5",
      usage: { input_tokens: 800, output_tokens: 90 },
      turn_cost_usd: 0.9,
      model_usage: {
        "claude-opus-5-5": {
          inputTokens: 800,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
          outputTokens: 100,
          costUSD: 1.0,
        },
      },
    });
    await put("s-restart", 3, "user_message", at("01:20:00.000"), { text: "second process" });
    await put("s-restart", 4, "complete", at("01:20:01.000"), {
      model: "claude-opus-5-5",
      usage: { input_tokens: 250, output_tokens: 15 },
      turn_cost_usd: 0.25,
      model_usage: {
        "claude-opus-5-5": {
          inputTokens: 300,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
          outputTokens: 20,
          costUSD: 0.3,
        },
      },
    });

    const { rows } = await listTurnUsage({
      sessionId: "s-restart",
      since: SINCE,
      until: UNTIL,
      cursor: 0,
      limit: 100,
    });

    expect(rows.map((row) => row.event_id)).toEqual([2, 4]);
    expect(rows[0]).toMatchObject({
      subagent_input_tokens: 0,
      subagent_output_tokens: 10,
      subagent_cost_usd: 0.1,
    });
    expect(rows[1]).toMatchObject({
      subagent_input_tokens: 50,
      subagent_output_tokens: 5,
      subagent_cost_usd: 0.05,
    });
  });

  it("skips a failed result turn without a main model and does not carry its usage into the next turn", async () => {
    await h.sql`INSERT INTO sessions(session_id, display_name, node_id, agent_id, model_preset, created_at)
      VALUES ('s-failed', '실패 턴 세션', 'node-k', 'agent-k', 'claude-preset', ${at("01:40:00.000")})`;
    await put("s-failed", 1, "user_message", at("01:40:00.000"), { text: "turn one" });
    await put("s-failed", 2, "result", at("01:40:01.000"), {
      success: true,
      model_usage: {
        "claude-opus-5-5": {
          inputTokens: 200,
          outputTokens: 20,
          costUSD: 0.2,
        },
      },
    });
    await put("s-failed", 3, "complete", at("01:40:02.000"), {
      model: "claude-opus-5-5",
      usage: { input_tokens: 100, output_tokens: 10 },
      turn_cost_usd: 0.1,
    });
    await put("s-failed", 4, "result", at("01:40:03.000"), {
      success: false,
      usage: { input_tokens: 50, output_tokens: 5 },
      model_usage: {
        "claude-opus-5-5": {
          inputTokens: 260,
          outputTokens: 26,
          costUSD: 0.26,
        },
      },
    });
    await put("s-failed", 5, "result", at("01:41:00.000"), {
      success: true,
      model_usage: {
        "claude-opus-5-5": {
          inputTokens: 400,
          outputTokens: 40,
          costUSD: 0.4,
        },
      },
    });
    await put("s-failed", 6, "complete", at("01:41:01.000"), {
      model: "claude-opus-5-5",
      usage: { input_tokens: 100, output_tokens: 10 },
      turn_cost_usd: 0.1,
    });

    const { rows } = await listTurnUsage({
      sessionId: "s-failed",
      since: SINCE,
      until: UNTIL,
      cursor: 0,
      limit: 100,
    });

    expect(rows.map((row) => row.event_id)).toEqual([3, 4, 6]);
    expect(rows[0]).toMatchObject({
      subagent_input_tokens: 100,
      subagent_output_tokens: 10,
      subagent_cost_usd: 0.1,
    });
    expect(rows[1]).not.toHaveProperty("subagent_input_tokens");
    expect(rows[1]).not.toHaveProperty("subagent_output_tokens");
    expect(rows[1]).not.toHaveProperty("subagent_cost_usd");
    expect(rows[2]).toMatchObject({
      subagent_input_tokens: 40,
      subagent_output_tokens: 4,
      subagent_cost_usd: 0.04,
    });
  });

  it("reads model_usage from the paired success result when the complete payload has none", async () => {
    await h.sql`INSERT INTO sessions(session_id, display_name, node_id, agent_id, model_preset, created_at)
      VALUES ('s-legacy', '과거 형식 세션', 'node-j', 'agent-j', 'claude-preset', ${at("01:30:00.000")})`;
    await put("s-legacy", 1, "user_message", at("01:30:00.000"), { text: "turn one" });
    await put("s-legacy", 2, "result", at("01:30:01.000"), {
      success: true,
      model_usage: {
        "claude-opus-5-5": {
          inputTokens: 2000,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
          outputTokens: 160,
          costUSD: 1.5,
        },
      },
    });
    await put("s-legacy", 3, "complete", at("01:30:02.000"), {
      model: "claude-opus-5-5",
      usage: { input_tokens: 1000, output_tokens: 100 },
      turn_cost_usd: 1.0,
    });
    await put("s-legacy", 4, "user_message", at("01:31:00.000"), { text: "turn two" });
    await put("s-legacy", 5, "result", at("01:31:01.000"), {
      success: true,
      model_usage: {
        "claude-opus-5-5": {
          inputTokens: 2600,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
          outputTokens: 220,
          costUSD: 1.75,
        },
      },
    });
    await put("s-legacy", 6, "complete", at("01:31:02.000"), {
      model: "claude-opus-5-5",
      usage: { input_tokens: 250, cache_read_input_tokens: 50, output_tokens: 50 },
      turn_cost_usd: 0.125,
    });

    const { rows } = await listTurnUsage({
      sessionId: "s-legacy",
      since: SINCE,
      until: UNTIL,
      cursor: 0,
      limit: 100,
    });

    expect(rows.map((row) => row.event_id)).toEqual([3, 6]);
    expect(rows[0]).toMatchObject({
      subagent_input_tokens: 1000,
      subagent_output_tokens: 60,
      subagent_cost_usd: 0.5,
    });
    expect(rows[1]).toMatchObject({
      subagent_input_tokens: 300,
      subagent_output_tokens: 10,
      subagent_cost_usd: 0.125,
    });
  });

  it("sums subagent usage per session in the summary without counting anchor turns", async () => {
    const rows = await summarizeTurnUsage({ since: SINCE, until: UNTIL });

    const subRow = rows.find((row) => row.session_id === "s-sub");
    expect(subRow).toMatchObject({
      subagent_input_tokens: 2450,
      subagent_cached_input_tokens: 200,
      subagent_cache_write_tokens: 0,
      subagent_output_tokens: 130,
      subagent_cost_usd: 1.125,
    });
    expect(subRow?.subagent_models).toEqual([
      {
        model: "claude-opus-5-5",
        input_tokens: 1550,
        cached_input_tokens: 200,
        cache_write_tokens: 0,
        output_tokens: 60,
        cost_usd: 0.5,
      },
      {
        model: "claude-sonnet-5-5",
        input_tokens: 800,
        cached_input_tokens: 0,
        cache_write_tokens: 0,
        output_tokens: 60,
        cost_usd: 0.5,
      },
      {
        model: "claude-haiku-5-5",
        input_tokens: 100,
        cached_input_tokens: 0,
        cache_write_tokens: 0,
        output_tokens: 10,
        cost_usd: 0.125,
      },
    ]);
    expect(rows.find((row) => row.session_id === "s-legacy")).toMatchObject({
      subagent_input_tokens: 1300,
      subagent_output_tokens: 70,
      subagent_cost_usd: 0.625,
    });
    expect(rows.find((row) => row.session_id === "s-restart")).toMatchObject({
      subagent_input_tokens: 50,
      subagent_output_tokens: 15,
      subagent_cost_usd: 0.15,
    });
    expect(rows.find((row) => row.session_id === "s-cl")?.subagent_input_tokens).toBeUndefined();
  });

  it("omits Claude input totals when usage contains no numeric input fields", async () => {
    await h.sql`INSERT INTO sessions(session_id, display_name, node_id, agent_id, model_preset, created_at)
      VALUES ('s-missing-input', '입력 없음', 'node-f', 'agent-f', 'claude-preset', ${at("01:40:00.000")})`;
    await put("s-missing-input", 1, "user_message", at("01:40:00.000"), { text: "empty usage" });
    await put("s-missing-input", 2, "complete", at("01:40:01.000"), { usage: {} });
    await put("s-missing-input", 3, "user_message", at("01:41:00.000"), { text: "output only" });
    await put("s-missing-input", 4, "complete", at("01:41:01.000"), { usage: { output_tokens: 4 } });

    const { rows, total } = await listTurnUsage({
      sessionId: "s-missing-input",
      since: SINCE,
      until: UNTIL,
      cursor: 0,
      limit: 100,
    });

    expect(total).toBe(2);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ event_id: 2, kind: "complete" });
    expect(rows[0]).not.toHaveProperty("input_tokens");
    expect(rows[1]).toMatchObject({ event_id: 4, kind: "complete", output_tokens: 4 });
    expect(rows[1]).not.toHaveProperty("input_tokens");
  });
});
