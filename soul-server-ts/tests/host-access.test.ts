import { afterEach, expect, it, vi } from "vitest";
import { explicitTools } from "../src/security/host_access.js";
import { resolveExecutionSecurityDecision } from "../src/security/session_execution_policy.js";
import { readAtomRule } from "../src/context/atom_rules.js";
import { keepAliveFetch } from "../src/control_plane/keep_alive_fetch.js";

vi.mock("../src/control_plane/keep_alive_fetch.js", () => ({ keepAliveFetch: vi.fn() }));
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

const agent = { id: "writer", name: "Writer", backend: "claude" as const, workspace_dir: "/tmp" };
const decision = { nonAdminOwner: true, profileAllowListed: false };
it.each(["win32", "linux"] as const)("intersects tool permissions independently of %s isolation", async platform => {
  const security = await resolveExecutionSecurityDecision("id", "preset", {
    platform, isTrustedPreset: () => false, readNodePreset: () => null,
    readSession: async () => ({ root: null, ancestors: [] }),
  });
  expect(security.tier).toBe(platform === "win32" ? "full" : "restricted");
  const task = { executionSecurity: security, allowedTools: ["Bash", "mcp__soulstream__load_skill", "mcp__soulstream__read_atom_rule", "mcp__soulstream__search_skills"] };
  expect(explicitTools(decision, "claude", { ...agent, allowed_tools: ["mcp__soulstream__load_skill", "mcp__soulstream__search_skills"],
    disallowed_tools: ["mcp__soulstream__search_skills"] }, task)).toEqual(["load_skill"]);
  expect(explicitTools(decision, "claude", agent, {})).toContain("ask_assistant");
  expect(explicitTools(decision, "claude", agent, {})).toContain("ask_person");
  expect(explicitTools(decision, "claude", agent, {})).toContain("librarian");
  expect(explicitTools(decision, "claude", agent, {})).toContain("draft_answer");
  expect(explicitTools(decision, "claude", agent, {})).toContain("ask_team");
  expect(explicitTools(decision, "claude", agent, {})).toContain("offer_knowledge");
  expect(explicitTools(decision, "claude", agent, {})).toContain("suggest_knowledge");
  expect(explicitTools(decision, "claude", agent, {})).not.toContain("list_sessions");
});
it.each(["codex", "antigravity", "gemini"])("rejects only unlisted non-admin launches on %s", backend => {
  expect(() => explicitTools(decision, backend, agent, {})).toThrow(/allow-list/);
  expect(explicitTools({ ...decision, nonAdminOwner: false }, backend, agent, {})).toBeUndefined();
  expect(explicitTools({ ...decision, profileAllowListed: true }, backend, agent, {})).toBeUndefined();
});
it("validates branch membership before compilation", async () => {
  const config = { enabled: true, apiKey: "test", serverUrl: "http://atom.invalid", ruleRootIds: ["root"] };
  vi.stubGlobal("fetch", async (url: URL) => Response.json({
    canonical_node_id: url.searchParams.get("node_id"), nodes: [{ id: "rule", children: [] }],
  }));
  vi.mocked(keepAliveFetch).mockResolvedValueOnce(Response.json({ markdown: "rule text" }));
  expect(await readAtomRule(config, "outside", {} as never)).toBeNull();
  expect(keepAliveFetch).not.toHaveBeenCalled();
  expect(await readAtomRule(config, "rule", {} as never)).toBe("rule text");
});

it("restricts admin-owned summary runs to approved read tools", () => {
  const summary = {
    nonAdminOwner: false, profileAllowListed: false, summaryRun: true, requiredTier: "restricted" as const,
  };
  const tools = explicitTools(summary, "claude", agent, {});
  expect(tools).toContain("get_card");
  expect(tools).toContain("get_page_markdown");
  expect(tools).not.toContain("ask_assistant");
  expect(tools).not.toContain("create_agent_session");
  expect(tools).not.toContain("add_card_note");
  expect(explicitTools(summary, "claude", agent, {
    allowedTools: ["mcp__soulstream__get_card", "mcp__soulstream__create_card"],
    disallowedTools: ["mcp__soulstream__get_card"],
  })).toEqual([]);
});
