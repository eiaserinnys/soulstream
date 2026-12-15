import type { AgentProfile } from "@soulstream/agent-profile-contract";
import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AgentRegistry } from "../../src/agent_registry.js";
import { ExecutionContextBuilder, type ContextBuilderConfig } from "../../src/context/context_builder.js";
import type { SessionDB } from "../../src/db/session_db.js";
import { makeTaskFixture } from "../helpers/task_fixture.js";

const agent: AgentProfile = {
  id: "agent-a", name: "Agent A", backend: "codex", workspace_dir: "/workspace/agent-a",
};

const session = {
  session_id: "sess-1", folder_id: "folder-child", card_id: "card-1", agent_id: "agent-a",
  caller_session_id: null, predecessor_session_id: null, metadata: [],
};

function folder(id: string, parent: string | null, extra: Record<string, unknown> = {}) {
  return {
    id, name: `name of ${id}`, sort_order: 0, settings: { folderPrompt: `prompt of ${id}` },
    parent_folder_id: parent, project_page_id: null, archived: false, status: "open", version: 1,
    ...extra,
  };
}

const folders = [
  folder("folder-root", null),
  folder("folder-child", "folder-root"),
  folder("folder-grandchild", "folder-child"),
  folder("folder-great", "folder-grandchild"),
  folder("folder-archived", "folder-child", { archived: true }),
];
const folderSessionCounts: Record<string, number> = { "folder-child": 20, "folder-grandchild": 3 };
const folderSessions = {
  sessions: Array.from({ length: 20 }, (_, index) => ({ session_id: `s-${index}`, display_name: null })),
  total: 20,
};
const runningSessions = {
  sessions: Array.from({ length: 18 }, (_, index) => ({ session_id: `r-${index}`, display_name: `run ${index}` })),
  total: 18,
};
const resumeContext = { session, folderSessions, runningSessions, predecessor: null };
const cardRoleMeta = {
  id: "card-1", title: "Card", status: "running", folder_id: "folder-child",
  assignee_kind: "session", assignee_session_id: "sess-1", assignee_agent_id: null,
};
const assignedCardContext = {
  capturedAt: "2026-01-01T00:00:00.000Z", total: 1, omitted: 0,
  cards: [{ id: "card-1", title: "Card", status: "running", latestCommentAt: null, latestReportAt: null }],
};
const bundle = { resumeContext, folders, folderSessionCounts, cardRoleMeta, assignedCardContext };

function individualReads() {
  return {
    getResumeContext: vi.fn(async () => resumeContext),
    getSession: vi.fn(async () => session),
    getFolderById: vi.fn(async (id: string) => folders.find((row) => row.id === id) ?? null),
    getAllFolders: vi.fn(async () => folders.filter((row) => !row.archived)),
    getCard: vi.fn(async () => ({
      card: {
        id: "card-1", title: "Card", status: "running",
        assigneeKind: "session", assigneeSessionId: "sess-1", assigneeAgentId: null,
      },
    })),
    listSessionsSummary: vi.fn(async (params: { folderId: string }) => ({
      sessions: [], total: folderSessionCounts[params.folderId] ?? 0,
    })),
    listRunningSessionsSummary: vi.fn(async () => runningSessions),
    getAssignedCardContext: vi.fn(async () => assignedCardContext),
  };
}

function builderFor(db: Record<string, unknown>, cfg: Partial<ContextBuilderConfig> = {}) {
  return new ExecutionContextBuilder(
    db as unknown as SessionDB,
    new AgentRegistry([agent]),
    { nodeId: "node-A", atom: { enabled: false, serverUrl: "", apiKey: "" }, ...cfg },
    pino({ level: "silent" }),
  );
}

const task = () => makeTaskFixture({ prompt: "user prompt", profileId: "agent-a" });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("ExecutionContextBuilder with session_start_bundle", () => {
  it("builds the same context as the individual reads without calling any of them", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const legacy = await builderFor(individualReads()).build(task(), agent);

    const reads = individualReads();
    const getSessionStartBundle = vi.fn(async () => bundle);
    const bundled = await builderFor({ ...reads, getSessionStartBundle }).build(task(), agent);

    expect(bundled.combinedContextItems).toEqual(legacy.combinedContextItems);
    expect(bundled.effectiveSystemPrompt).toEqual(legacy.effectiveSystemPrompt);
    expect(bundled.combinedContextItems.map((item) => item.key))
      .toEqual(expect.arrayContaining(["board_workspace", "running_sessions", "assigned_cards"]));
    expect(getSessionStartBundle).toHaveBeenCalledTimes(1);
    for (const [name, read] of Object.entries(reads)) {
      expect(read, name).not.toHaveBeenCalled();
    }
  });

  it("starts the cogito brief while the bundle is still in flight", async () => {
    let release!: (value: typeof bundle) => void;
    const getSessionStartBundle = vi.fn(() => new Promise<typeof bundle>((resolve) => { release = resolve; }));
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ status: "empty", nodes: [] })));
    vi.stubGlobal("fetch", fetchMock);
    const building = builderFor({ ...individualReads(), getSessionStartBundle }, {
      cogito: { baseUrl: "https://orch.test", headers: {}, timeoutMs: 1_000, maxNodes: 8, maxChars: 6_000 },
    }).build(task(), agent);

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1), { timeout: 200 });
    expect(getSessionStartBundle).toHaveBeenCalledTimes(1);

    release(bundle);
    await building;
  });
});

it.each([true, false])("scopes startup blocks by owner (admin=%s)", async admin => {
  const hidden = { ...assignedCardContext.cards[0]!, id: "hidden-card", title: "hidden-card" };
  const db = { ...individualReads(), getSessionStartBundle: async () => ({
    ...bundle,
    assignedCardContext: { ...assignedCardContext, cards: [hidden], total: 1 },
    resumeContext: { ...resumeContext, runningSessions: { total: 2, sessions: [
      { session_id: "allowed-session", folder_id: "folder-child" },
      { session_id: "hidden-session", folder_id: "folder-grandchild" },
    ] } },
  }) };
  const resolve = vi.fn().mockResolvedValue({ kind: "page-context", atomNodeIds: [], contextManifest: { sources: [], total_chars: 0, total_token_estimate: 0 },
    contextItem: { key: "page_context", content: { items: [] } } });
  const builder = new ExecutionContextBuilder(db as unknown as SessionDB, new AgentRegistry([agent]), {
    nodeId: "node-A", atom: { enabled: false, serverUrl: "", apiKey: "" },
    ownerScope: async () => admin ? { admin: true }
      : { admin: false, visible: ["folder-child"], assigned: assignedCardContext,
          bundle: await db.getSessionStartBundle() as unknown as import("../../src/control_plane/session_data_host_client.js").SessionStartBundle },
  }, pino({ level: "silent" }), { resolve });
  const { combinedContextItems } = await builder.build(task(), agent);
  const content = JSON.stringify(combinedContextItems);
  expect(content).toContain("allowed-session");
  for (const value of ["hidden-session", "folder-grandchild", "hidden-card", "page_context"])
    expect(content.includes(value), value).toBe(admin);
  expect(resolve).toHaveBeenCalledTimes(admin ? 1 : 0);
});
