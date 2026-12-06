import { describe, expect, it, vi } from "vitest";

import { fetchProjectPageDetails, parseProjectPageDetails } from "./project-page-details";

describe("project page details", () => {
  it("keeps references to unknown instances", () => {
    expect(parseProjectPageDetails([block("atom_ref", "", { instance: "inst-x", nodeId: "node-1" })]).atomReferences)
      .toEqual([expect.objectContaining({ instance: "inst-x", nodeId: "node-1" })]);
  });
  it("extracts guidance, atom references, and session defaults from project blocks", () => {
    expect(parseProjectPageDetails([
      block("guidance", "프로젝트 지침", { enabled: true, scope: "project" }),
      block("guidance", "비활성 지침", { enabled: false }),
      block("atom_ref", "", {
        instance: "atom",
        nodeId: "node-soulstream",
        nodeTitle: "가상 프로젝트",
        depth: 3,
        titlesOnly: false,
        mode: "index",
        limit: 3,
      }),
      block("session_defaults", "", {
        scope: "project",
        agentId: "agent-q_codex",
        nodeId: "node-m",
        modelPreset: "preset-a",
      }),
    ])).toEqual({
      guidance: [{ blockId: "guidance-프로젝트 지침", text: "프로젝트 지침", scope: "project" }],
      atomReferences: [{
        blockId: "atom_ref-block",
        instance: "atom",
        nodeId: "node-soulstream",
        nodeTitle: "가상 프로젝트",
        depth: 3,
        titlesOnly: false,
        mode: "index",
        limit: 3,
      }],
      sessionDefaults: [{
        blockId: "session_defaults-block",
        scope: "project",
        agentId: "agent-q_codex",
        nodeId: "node-m",
        modelPreset: "preset-a",
      }],
    });
  });

  it("loads project blocks once through the include_blocks page endpoint", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(JSON.stringify({
      page: { id: "project/one", title: "Project", version: 1 },
      blocks: [block("guidance", "실제 지침", { enabled: true, scope: "project" })],
      state_vector: "AA==",
    }), { status: 200, headers: { "Content-Type": "application/json" } }));

    await expect(fetchProjectPageDetails("project/one", fetch)).resolves.toMatchObject({
      guidance: [{ blockId: "guidance-실제 지침", text: "실제 지침", scope: "project" }],
      page: { id: "project/one", version: 1 },
      stateVector: "AA==",
    });
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledWith("/api/pages/project%2Fone?include_blocks=true", {
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    });
  });

  it("keeps the legacy atom title as a display-only fallback", () => {
    expect(parseProjectPageDetails([
      block("atom_ref", "", {
        instance: "atom",
        nodeId: "planner-design",
        title: "플래너 UX 원칙",
      }),
    ]).atomReferences[0]?.nodeTitle).toBe("플래너 UX 원칙");
  });

  it("keeps a missing or invalid atom limit unlimited", () => {
    const references = parseProjectPageDetails([
      block("atom_ref", "", { instance: "atom", nodeId: "missing" }),
      block("atom_ref", "invalid", { instance: "atom", nodeId: "invalid", limit: 0 }),
    ]).atomReferences;
    expect(references.map((reference) => reference.limit)).toEqual([null, null]);
  });
});

function block(blockType: string, text: string, properties: Record<string, unknown>) {
  return {
    id: `${blockType}-${text || "block"}`,
    page_id: "project",
    parent_id: null,
    position: "a0",
    position_key: "a0",
    block_type: blockType,
    text,
    properties,
    collapsed: false,
    created_at: "2026-07-14T00:00:00Z",
    updated_at: "2026-07-14T00:00:00Z",
  };
}
