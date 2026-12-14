import { expect, it, vi } from "vitest";
import { evaluateFolders } from "../src/board/folder_policy.js";
import { executeMcpTool } from "../src/mcp/tool_executor.js";
import type { McpHostOptions } from "../src/mcp/types.js";

const actor = { principal: "internal", callerSessionId: "sender", nodeId: "local" } as const;
const folder = "00000000-0000-4000-8000-000000000001";
const doc = "00000000-0000-4000-8000-000000000002";
const policy = evaluateFolders("owner", [{ id: folder, parent_folder_id: null }], []);
const resolveOwnerAccess = vi.fn(async () => ({ restricted: true, policy, allowedFolderIds: [] }));
const options = {
  resolveOwnerAccess,
  resolveSessionOwner: async () => ({ ownerEmail: "owner@example.com", callerInfo: {} }),
  cluster: { readSession: async () => ({ folder_id: folder }) },
  board: { host: { reads: { getMarkdownDocument: async () => ({ folderId: folder }) } } },
} as unknown as McpHostOptions;

it("denies every central family before dispatch for an inaccessible folder", async () => {
  for (const [name, input] of [
    ["list_cards", { folder_id: folder }],
    ["get_folder", { folder_id: folder }],
    ["get_session_name", { session_id: "target" }],
    ["browse_folder", { folder_id: folder }],
    ["get_markdown_document", { document_id: doc }],
    ["search_skills", { query: "test" }],
    ["get_page", { page_id: doc }],
  ] as const) {
    const result = await executeMcpTool(options, name, input, actor);
    expect(result, name).toMatchObject({ isError: true, content: [{ text: "Folder access denied" }] });
  }
});
it("uses the external credential owner for every invocation", async () => {
  const result = await executeMcpTool(
    options,
    "get_folder",
    { folder_id: folder },
    {
      principal: "external",
      callerSessionId: null,
      nodeId: "local",
      ownedAgent: { agentId: "a", credentialId: "c", ownerEmail: "personal@example.com" },
    },
  );
  expect(resolveOwnerAccess).toHaveBeenLastCalledWith("personal@example.com");
  expect(result.isError).toBe(true);
});

it("rechecks an external owner's view grant after revocation", async () => {
  const view = evaluateFolders(
    "owner",
    [{ id: folder, parent_folder_id: null }],
    [{ role_id: "reader", resource_id: folder, level: "view" }],
  );
  const token = {
    principal: "external",
    callerSessionId: null,
    nodeId: "local",
    ownedAgent: { agentId: "a", credentialId: "c", ownerEmail: "personal@example.com" },
  } as const;
  const read = () => executeMcpTool(options, "get_markdown_document", { document_id: doc }, token);
  resolveOwnerAccess.mockResolvedValueOnce({ restricted: true, policy: view, allowedFolderIds: [] });
  expect(await read()).toMatchObject({ structuredContent: { folderId: folder } });
  expect(await read()).toMatchObject({ isError: true, content: [{ text: "Folder access denied" }] });
});
