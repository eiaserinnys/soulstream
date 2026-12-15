import { afterEach, expect, it, vi } from "vitest";
import { explicitTools, withoutAtomKey } from "../src/security/host_access.js";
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
  expect(explicitTools(decision, "claude", agent, {})).not.toContain("list_sessions");
});
it.each(["codex", "antigravity", "gemini"])("rejects only unlisted non-admin launches on %s", backend => {
  expect(() => explicitTools(decision, backend, agent, {})).toThrow(/allow-list/);
  expect(explicitTools({ ...decision, nonAdminOwner: false }, backend, agent, {})).toBeUndefined();
  expect(explicitTools({ ...decision, profileAllowListed: true }, backend, agent, {})).toBeUndefined();
});
it("keeps the Atom credential on the worker only and validates branch membership before compilation", async () => {
  const env = { ATOM_API_KEY: "test", OTHER: "kept" };
  expect(withoutAtomKey(env)).toEqual({ OTHER: "kept" });
  const config = { enabled: true, apiKey: env.ATOM_API_KEY, serverUrl: "http://atom.invalid", ruleRootIds: ["root"] };
  vi.stubGlobal("fetch", async (url: URL) => Response.json({
    canonical_node_id: url.searchParams.get("node_id"), nodes: [{ id: "rule", children: [] }],
  }));
  vi.mocked(keepAliveFetch).mockResolvedValueOnce(Response.json({ markdown: "rule text" }));
  expect(await readAtomRule(config, "outside", {} as never)).toBeNull();
  expect(keepAliveFetch).not.toHaveBeenCalled();
  expect(await readAtomRule(config, "rule", {} as never)).toBe("rule text");
});
