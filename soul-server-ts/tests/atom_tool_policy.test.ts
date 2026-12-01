import { afterEach, describe, expect, it, vi } from "vitest";
import { checkAtomToolPolicy, findPolicyDenial } from "../src/context/atom_tool_policy.js";

const policy = {
  disallowed: ["gh", "git push", "rm -rf", "mv", "tool:WebFetch"],
  allowed: ["gh pr view"],
};

describe("Atom tool policy", () => {
  it.each([
    ["gh --version", "gh"],
    ["cd sub && gh --version", "gh"],
    ["true && gh --version", "gh"],
    ["ls; gh --version", "gh"],
    ["gh --version | head -1", "gh"],
    ["gh --version > /dev/null 2>&1", "gh"],
    ['bash -c "gh --version"', "gh"],
    ["sh -c 'git push --dry-run'", "git push"],
    ["env gh --version", "gh"],
    ["command gh --version", "gh"],
    ["timeout 10 gh --version", "gh"],
    ["GH_PAGER=cat gh --version", "gh"],
    ["/usr/bin/gh --version", "gh"],
    ["echo --version | xargs gh", "gh"],
    ["git push --dry-run", "git push"],
    ["git  push", "git push"],
    ["git -C sub push --dry-run", "git push"],
    ["git -c core.pager=cat push --dry-run", "git push"],
    ["git --no-pager push --dry-run", "git push"],
    ["gh pr merge 1", "gh"],
    ["gh pr view 1 && gh pr merge 1", "gh"],
    ["rm -rf /tmp/x", "rm -rf"],
    ["rm -fr x", "rm -rf"],
    ["rm -r -f x", "rm -rf"],
    ["mv a b", "mv"],
  ])("denies %s with the matching rule", (command, rule) => {
    expect(findPolicyDenial(policy, { toolName: "Bash", command })).toBe(rule);
  });

  it.each([
    "git status",
    "git log --oneline -1",
    'git commit --dry-run -m "fix push logic"',
    "echo github",
    "ls ~/.config/gh",
    "grep -r push docs",
    "gh pr view 12 --json title",
    'bash -c "gh pr view 1"',
    "rm -r x",
    "rm x",
    "rm --recursive --force x",
    "rm -- -rf",
    "echo mv",
    'echo "hello && gh --version"',
  ])("allows %s", (command) => {
    expect(findPolicyDenial(policy, { toolName: "Bash", command })).toBeUndefined();
  });

  it("matches exact tool names and applies the tool allow list first", () => {
    expect(findPolicyDenial(policy, { toolName: "WebFetch" })).toBe("tool:WebFetch");
    expect(findPolicyDenial(policy, { toolName: "webfetch" })).toBeUndefined();
    expect(findPolicyDenial({
      ...policy, allowed: [...policy.allowed, "tool:WebFetch"],
    }, { toolName: "WebFetch" })).toBeUndefined();
  });

  afterEach(() => vi.unstubAllGlobals());

  it("re-reads the card for each tool and refuses non-shell tools if the card becomes invalid", async () => {
    const valid = `# Policy\n\n\`\`\`json\n${JSON.stringify(policy)}\n\`\`\``;
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ markdown: valid }))
      .mockResolvedValueOnce(Response.json({ markdown: "# Policy\nNo JSON" }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    vi.stubGlobal("fetch", fetch);
    const node = "6e0cc4f8-e92a-4153-bfb5-c7b26990d7de";
    const env = { ATOM_SERVER_URL: "http://atom.example", ATOM_API_KEY: "test-key" };
    expect(await checkAtomToolPolicy(node, env, { toolName: "Read" })).toBeUndefined();
    expect(await checkAtomToolPolicy(node, env, { toolName: "Read" })).toContain("could not read the Atom list");
    expect(await checkAtomToolPolicy(node, env)).toContain("could not read the Atom list");
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});
