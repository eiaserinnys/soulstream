import { evaluateFolders } from "../src/board/folder_policy.js";
import { describe, expect, it, vi } from "vitest";
import { authorizeTool, ownerScope } from "../src/mcp/owner_access.js";
import { executeMcpTool } from "../src/mcp/tool_executor.js";
import type { McpCallContext, McpHostOptions } from "../src/mcp/types.js";

const ALLOWED = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const VIEW_ONLY = "33333333-3333-4333-8333-333333333333";
const USE_FOLDER = "44444444-4444-4444-8444-444444444444";
const CARD_USE = "card-use";
const CARD_OTHER = "card-other";
const CARD_VIEW = "card-view";
const CARD_MISSING = "card-missing";

const policy = evaluateFolders(
  "owner",
  [ALLOWED, OTHER, VIEW_ONLY, USE_FOLDER].map((id) => ({ id, kind: "normal" as const, home_user_id: null, parent_folder_id: null })),
  [
    { role_id: "r", resource_id: ALLOWED, level: "use" },
    { role_id: "r", resource_id: VIEW_ONLY, level: "view" },
    { role_id: "r", resource_id: USE_FOLDER, level: "use" },
  ],
);
const cardFolders: Record<string, string> = {
  [CARD_USE]: USE_FOLDER,
  [CARD_OTHER]: OTHER,
  [CARD_VIEW]: VIEW_ONLY,
};

const internalContext: McpCallContext = {
  principal: "internal",
  callerSessionId: "caller-session",
  nodeId: "node-test",
  callerInfo: { source: "agent", agent_node: "node-test", agent_id: "codex-default" },
};
const externalContext: McpCallContext = {
  principal: "external",
  callerSessionId: null,
  nodeId: "node-test",
  ownedAgent: { agentId: "external-agent", credentialId: "credential-1", ownerEmail: "owner@example.com" },
  callerInfo: { source: "llm", agent_node: "node-test", display_name: "External", user_id: null, avatar_url: null },
};

function fixture() {
  const prepare = vi.fn(async ({ body }: { body: Record<string, unknown> }) => ({ payload: body }));
  const createSession = vi.fn((_payload: unknown) => ({ node: { nodeId: "node-remote" } }));
  const recordRefusal = vi.fn();
  const options = {
    resolveOwnerAccess: vi.fn(async () => ({ restricted: true, policy, allowedFolderIds: [] })),
    resolveSessionOwner: vi.fn(async () => ({ ownerEmail: "owner@example.com", callerInfo: {} })),
    audit: { recordRefusal },
    cluster: {
      sessions: {
        router: {
          createSession,
          selectLaunchNode: async (request: { profileId?: string }) => ({ node: { nodeId: "node-remote" }, profileId: request.profileId }),
          waitForNode: vi.fn(async () => {}),
        },
        bridge: { sendPendingCommand: vi.fn(async () => ({ type: "session_created" })) },
        createSessionLifecycle: { prepare },
      },
      nodeAgentProfiles: {
        provider: { listAgentProfiles: vi.fn(async () => ({})) },
        modelPresetProvider: { listForNode: vi.fn(() => undefined), isRetiredPreset: () => false },
      },
      readSession: vi.fn(async () => ({ folder_id: ALLOWED })),
      logger: { warn: vi.fn() },
    },
    cards: {
      cardServiceProvider: async () => ({
        getCardAccessMeta: async (id: string) => cardFolders[id] ? { folder_id: cardFolders[id] } : null,
      }),
    },
  } as unknown as McpHostOptions;
  const call = (args: Record<string, unknown>, context: McpCallContext) =>
    executeMcpTool(options, "create_remote_agent_session", args, context);
  return { options, call, prepare, createSession, recordRefusal };
}

const internalArgs = (extra: Record<string, unknown> = {}) => ({
  node_id: "node-remote",
  agent_id: "agent-q_codex",
  prompt: "delegate",
  caller_session_id: "caller-session",
  folder_id: ALLOWED,
  ...extra,
});
const externalArgs = (extra: Record<string, unknown> = {}) => ({
  node_id: "node-remote",
  agent_id: "agent-q_codex",
  prompt: "delegate",
  folder_id: ALLOWED,
  ...extra,
});

const principals = [
  ["external", externalContext, externalArgs] as const,
  ["internal", internalContext, internalArgs] as const,
];

describe("create_remote_agent_session card_id folder access", () => {
  it.each(principals)("rejects card_id in a forbidden or view-only folder for %s", async (_kind, context, args) => {
    for (const cardId of [CARD_OTHER, CARD_VIEW]) {
      const f = fixture();
      const result = await f.call(args({ card_id: cardId }), context);
      expect(result).toMatchObject({ isError: true, content: [{ text: "Folder access denied" }] });
      expect(f.prepare).not.toHaveBeenCalled();
      expect(f.createSession).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(f.recordRefusal).toHaveBeenCalledWith(
        expect.objectContaining({ action: "mcp.create_remote_agent_session", reason: "FOLDER_ACCESS_DENIED" }),
        expect.any(String),
      ));
    }
  });

  it.each(principals)("rejects missing card_id for %s", async (_kind, context, args) => {
    const f = fixture();
    const result = await f.call(args({ card_id: CARD_MISSING }), context);
    expect(result).toMatchObject({ isError: true, content: [{ text: "Folder access denied" }] });
    expect(f.prepare).not.toHaveBeenCalled();
    expect(f.createSession).not.toHaveBeenCalled();
  });

  it.each(principals)("rejects non-string card_id for %s", async (_kind, context, args) => {
    const f = fixture();
    const scoped = await ownerScope(f.options, context);
    await expect(authorizeTool(scoped, "create_remote_agent_session", args({ card_id: 42 }), context))
      .rejects.toMatchObject({ code: "FOLDER_ACCESS_DENIED", message: "Folder access denied" });
    expect(f.prepare).not.toHaveBeenCalled();
    expect(f.createSession).not.toHaveBeenCalled();
  });

  it.each(principals)("passes a card_id in a use folder and forwards cardId for %s", async (_kind, context, args) => {
    const f = fixture();
    const result = await f.call(args({ card_id: CARD_USE }), context);
    expect(result.isError).not.toBe(true);
    expect(f.prepare).toHaveBeenCalledOnce();
    expect(f.prepare.mock.calls[0]![0].body).toMatchObject({ cardId: CARD_USE, folderId: ALLOWED });
    expect(f.createSession).toHaveBeenCalledOnce();
    expect(f.recordRefusal).not.toHaveBeenCalled();

    const omitted = fixture();
    expect((await omitted.call(args(), context)).isError).not.toBe(true);
    expect(omitted.prepare).toHaveBeenCalledOnce();
    expect(omitted.prepare.mock.calls[0]![0].body).not.toHaveProperty("cardId");
    expect(omitted.createSession).toHaveBeenCalledOnce();
  });
});
