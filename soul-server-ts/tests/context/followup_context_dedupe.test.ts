import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentProfile } from "@soulstream/agent-profile-contract";
import { AgentRegistry } from "../../src/agent_registry.js";
import { ExecutionContextBuilder } from "../../src/context/context_builder.js";
import type { SessionDB } from "../../src/db/session_db.js";
import { TaskTurnInputBuilder } from "../../src/task/task_turn_input_builder.js";
import type { InterventionMessage, Task } from "../../src/task/task_models.js";

const logger = pino({ level: "silent" });
const agent: AgentProfile = { id: "test", name: "Test", backend: "codex", workspace_dir: "/tmp" };
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

function setup(persistent = false) {
  let cards = [{ id: "card-1", title: "작업", status: "running", latestCommentAt: null, latestReportAt: null }];
  let collectedAt = "2026-10-22T03:00:00.000Z";
  let cpu = 12;
  let replacement: string | null = null;
  const db = {
    getSession: vi.fn(async () => replacement ? { card_id: "card-1", card_assignee_replacement: { current_assignee_session_id: replacement } } : null),
    getResumeContext: vi.fn(async () => ({ session: null, folderSessions: { sessions: [], total: 0 }, runningSessions: { sessions: [], total: 0 }, predecessor: null })),
    getAssignedCardContext: vi.fn(async () => ({ capturedAt: collectedAt, total: cards.length, omitted: 0, cards })),
  } as unknown as SessionDB;
  globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ nodes: [{ nodeId: "node-a", status: "connected", resources: {
    collectedAt, cpu: { usagePercent: cpu, cores: 4, loadAvg1m: null },
    memory: { usagePercent: 50, usedBytes: 1024, availableBytes: 1024, totalBytes: 2048 }, disk: null, diskQueue: null,
  } }] }) })) as unknown as typeof fetch;
  const contextBuilder = new ExecutionContextBuilder(db, new AgentRegistry([agent]), {
    nodeId: "node-a", atom: { enabled: false, serverUrl: "", apiKey: "" },
    nodeResources: { baseUrl: "https://orch.test", headers: {} },
  }, logger);
  const builder = new TaskTurnInputBuilder({ contextBuilder, logger, initialMessagePublisher: {
    publishInitialMessages: vi.fn(), publishContextManifestBestEffort: vi.fn(),
  } });
  const task: Task = { agentSessionId: "session-1", prompt: "요청", status: "running", createdAt: new Date(), lastEventId: 0, lastReadEventId: 0, interventionQueue: [], persistent };
  const turn = (context?: InterventionMessage["context"]) => builder.prepareFollowupTurnInput(task, agent, [{ text: "계속", user: "user", context }]);
  const keepalive = () => builder.prepareFollowupTurnInput(task, agent, [{ text: "유지", user: "scheduler", purpose: "cache_keepalive" }]);
  const initial = () => builder.prepareInitialTurnInput(task, agent);
  return { task, builder, turn, keepalive, initial, setCards: (value: typeof cards) => { cards = value; }, setStatus: (status: string) => { cards = [{ ...cards[0]!, status }]; }, setTime: (value: string) => { collectedAt = value; }, setCpu: (value: number) => { cpu = value; }, setReplacement: (value: string | null) => { replacement = value; } };
}

describe("follow-up context deduplication", () => {
  it.each([["en", "English"], ["ko", "Korean"], [undefined, undefined]] as const)("injects the initial reply language %s", async (language, name) => {
    const s = setup();
    s.task.replyLanguage = language;
    const input = await s.initial();
    if (name) {
      expect(input.prompt).toContain(`language setting is ${name}`);
      expect(input.prompt).toContain("If the user explicitly requests a language, reply in that language. Otherwise, reply in the language the user writes in.");
      expect(input.prompt).toContain(`Use ${name} when the message's language is unclear`);
      expect(input.prompt).toContain("not a reply to their message");
      expect(input.prompt).toContain("artifacts with their own language format keep their existing or required language");
    }
    else expect(input.prompt).not.toContain("<reply_language>");
  });

  it("keeps the last human language through system notices and reinjects full context", async () => {
    const s = setup();
    s.task.callerInfo = { source: "browser", email: "a@example.com", language: "en" };
    s.task.replyLanguage = "en";
    await s.initial();
    const changed = await s.builder.prepareFollowupTurnInput(s.task, agent, [
      { text: "안녕", user: "user", callerInfo: { source: "browser", language: "ko" } },
      { text: "notice", user: "system", callerInfo: { source: "system" } },
    ]);
    expect(changed.prompt).toContain("language setting is Korean (ko)");
    expect(s.task.replyLanguage).toBe("ko");
    expect(s.task.callerInfo.email).toBe("a@example.com");
    expect((await s.turn()).prompt).not.toContain("<reply_language>");
    s.task.needsFullContextReinjection = true;
    expect((await s.turn()).prompt).toContain("language setting is Korean (ko)");
  });
  it("sends assigned cards again only when they change or reappear", async () => {
    const s = setup();
    expect((await s.turn()).prompt).toContain("<assigned_cards>");
    expect((await s.turn()).prompt).not.toContain("<assigned_cards>");
    s.setStatus("review");
    expect((await s.turn()).prompt).toContain("<assigned_cards>");
    s.setCards([]);
    expect((await s.turn()).prompt).not.toContain("<assigned_cards>");
    s.setCards([{ id: "card-1", title: "작업", status: "review", latestCommentAt: null, latestReportAt: null }]);
    expect((await s.turn()).prompt).toContain("<assigned_cards>");
  });

  it("ignores only the resource measurement time", async () => {
    const s = setup(true);
    expect((await s.turn()).prompt).toContain("<node_resources>");
    s.setTime("2026-10-22T03:01:00.000Z");
    expect((await s.turn()).prompt).not.toContain("<node_resources>");
    s.setCpu(13);
    expect((await s.turn()).prompt).toContain("<node_resources>");
  });

  it("remembers a full reinjection before the next follow-up", async () => {
    const s = setup();
    s.task.needsFullContextReinjection = true;
    expect((await s.turn()).prompt).toContain("<assigned_cards>");
    expect((await s.turn()).prompt).not.toContain("<assigned_cards>");
  });

  it("records initial context and does not remember keepalive-only omissions", async () => {
    const first = setup();
    expect((await first.initial()).prompt).toContain("<assigned_cards>");
    expect((await first.turn()).prompt).not.toContain("<assigned_cards>");
    const s = setup(true);
    const keepalive = await s.keepalive();
    expect(keepalive.prompt).not.toContain("<assigned_cards>");
    expect(keepalive.prompt).not.toContain("<node_resources>");
    const next = await s.turn();
    expect(next.prompt).toContain("<assigned_cards>");
    expect(next.prompt).toContain("<node_resources>");
    s.setStatus("review");
    await s.keepalive();
    expect((await s.turn()).prompt).toContain("<assigned_cards>");
  });

  it("sends a native session ID on change and after it disappears", async () => {
    const s = setup();
    s.task.codexThreadId = "native-1";
    expect((await s.turn()).prompt).toContain("<claude_session_id_update>");
    expect((await s.turn()).prompt).not.toContain("<claude_session_id_update>");
    s.task.codexThreadId = undefined;
    await s.turn();
    s.task.codexThreadId = "native-1";
    expect((await s.turn()).prompt).toContain("<claude_session_id_update>");
  });

  it("deduplicates replacement notices and visible reports and resets absent items", async () => {
    const s = setup();
    s.setReplacement("new-session");
    const visible = [{ key: "persistent_report_visible", content: { key: "report", title: "보고" } }];
    const first = await s.turn(visible);
    expect(first.prompt).toContain("<card_assignee_replacement>");
    expect(first.prompt).toContain("<persistent_report_visible>");
    const second = await s.turn(visible);
    expect(second.prompt).not.toContain("<card_assignee_replacement>");
    expect(second.prompt).not.toContain("<persistent_report_visible>");
    const changed = [{ key: "persistent_report_visible", content: { key: "report", title: "바뀐 보고" } }];
    expect((await s.turn(changed)).prompt).toContain("바뀐 보고");
    s.setReplacement(null);
    await s.turn();
    s.setReplacement("new-session");
    const again = await s.turn(visible);
    expect(again.prompt).toContain("<card_assignee_replacement>");
    expect(again.prompt).toContain("<persistent_report_visible>");
  });
});
