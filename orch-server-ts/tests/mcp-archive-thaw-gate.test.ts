import { describe, expect, it, vi } from "vitest";
import { ARCHIVE_THAW_WAIT_MS, type CallToolResult } from "@soulstream/mcp-contract";
import { sessionQueryHandlers } from "../src/mcp/session_query_handlers.js";
import type { ThawResult, ThawService } from "../src/archive/thaw_service.js";
import type { McpHostOptions } from "../src/mcp/types.js";

const sessionId = "test-session";
type InternalContext = { principal: "internal"; callerSessionId: null; nodeId: string };

function setup(thawResult: ThawResult) {
  const getSession = vi.fn(async () => ({
    session_id: sessionId,
    display_name: null,
    status: "closed",
    session_type: "agent",
    model_preset: null,
    created_at: new Date(0),
    updated_at: new Date(0),
    event_count: 0,
    caller_session_id: null,
    last_event_id: null,
    away_summary: null,
    agent_id: null,
    node_id: "test-node",
  }));
  const readEvents = vi.fn();
  const countEvents = vi.fn();
  const readOneEvent = vi.fn();
  const loadTurnSummaryRange = vi.fn();
  const loadTurnTranscript = vi.fn();
  const repositories = {
    sessionReads: { getSession },
    eventReads: { readEvents, countEvents, readOneEvent },
    storyReads: { loadTurnSummaryRange, loadTurnTranscript },
    deliveries: {},
  };
  const ensureThawed = vi.fn(async () => thawResult);
  const archiveThaw: ThawService = { ensureThawed };
  const options = {
    sessions: { repositoryProvider: async () => repositories, archiveThaw },
  } as unknown as McpHostOptions;
  const context: InternalContext = { principal: "internal", callerSessionId: null, nodeId: "test-node" };
  return { options, context, ensureThawed, readEvents, countEvents, readOneEvent, loadTurnSummaryRange, loadTurnTranscript };
}

type Setup = ReturnType<typeof setup>;

const reads = [
  {
    tool: "list_session_events",
    args: { session_id: sessionId },
    spies: (s: Setup) => [s.readEvents, s.countEvents],
  },
  {
    tool: "get_session_event",
    args: { session_id: sessionId, event_id: 1 },
    spies: (s: Setup) => [s.readOneEvent],
  },
  {
    tool: "expand_session_turn",
    args: { session_id: sessionId, turn: 1 },
    spies: (s: Setup) => [s.loadTurnSummaryRange, s.loadTurnTranscript],
  },
] as const;

async function call(tool: typeof reads[number]["tool"], s: Setup, args: Record<string, unknown>): Promise<CallToolResult> {
  const handler = sessionQueryHandlers[tool] as unknown as (
    options: McpHostOptions,
    args: Record<string, unknown>,
    context: InternalContext,
  ) => Promise<CallToolResult>;
  return await handler(s.options, args, s.context);
}

describe("archive thaw gate on internal MCP session reads", () => {
  it.each(reads)("$tool returns a thawing error without reading", async ({ tool, args, spies }) => {
    const s = setup({ state: "thawing" });
    const result = await call(tool, s, args);
    expect(result.isError).toBe(true);
    expect(result.content).toEqual([
      { type: "text", text: "보관된 기록을 불러오는 중입니다. 잠시 뒤 다시 조회하세요." },
    ]);
    for (const spy of spies(s)) expect(spy).not.toHaveBeenCalled();
    expect(s.ensureThawed).toHaveBeenCalledWith(sessionId, {
      userKey: "mcp-internal",
      waitMs: ARCHIVE_THAW_WAIT_MS,
    });
  });

  it.each(reads)("$tool returns the unavailable reason without reading", async ({ tool, args, spies }) => {
    const s = setup({ state: "unavailable", reason: "restore_failed" });
    const result = await call(tool, s, args);
    expect(result.isError).toBe(true);
    expect(result.content).toEqual([
      { type: "text", text: "보관된 기록을 불러오지 못했습니다(restore_failed)." },
    ]);
    for (const spy of spies(s)) expect(spy).not.toHaveBeenCalled();
  });
});
