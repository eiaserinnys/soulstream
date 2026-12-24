import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { AgentProfile } from "@soulstream/agent-profile-contract";
import type { ClaudeRunOptions } from "../../src/engine/claude_adapter.js";
import { buildClaudeSdkOptions } from "../../src/engine/claude_sdk_options.js";
import { runScriptedWorker } from "./scripted-worker-driver.js";

it("enforces the member's host decision at launch and during the turn", async () => {
  const directory = await mkdtemp(join(tmpdir(), "member-"));
  const file = join(directory, "host.txt");
  const agent = { id: "member", name: "Member", backend: "claude", workspace_dir: directory,
    allowed_tools: ["Bash", "Read", "Write", "mcp__soulstream__load_skill"] } as AgentProfile;
  const launched = vi.fn<(options: ClaudeRunOptions) => void>();
  try {
    await writeFile(file, "unchanged");
    const run = (profileAllowListed: boolean) =>
      runScriptedWorker(agent, file, { nonAdminOwner: true, profileAllowListed }, launched);
    expect(await run(false)).toEqual([]);
    expect(await readFile(file, "utf8")).toBe("unchanged");
    expect(launched).toHaveBeenCalledOnce();
    const options = launched.mock.calls[0]![0];
    expect(options.explicitTools).toEqual(["load_skill"]);
    const sdk = buildClaudeSdkOptions({
      options, abortController: new AbortController(),
      output: { push() {}, close() {} } as never, logger: { debug() {}, info() {}, warn() {}, error() {} } as never,
      resolveClaudeExecutablePath: () => undefined, eventMapper: {} as never, runtimeState: {} as never,
      toolPermissionController: { makeCanUseTool: () => () => undefined } as never,
    });
    expect(sdk.tools).toEqual([]);
    expect(sdk.strictMcpConfig).toBe(true);
    for (const name of ["Bash", "Write", "Read", "mcp__atom__get_card"]) {
      expect(await sdk.canUseTool!(name, {}, {} as never)).toMatchObject({ behavior: "deny" });
    }
    expect(await run(true)).toEqual(["upgrade-regression", "worker-file"]);
    expect(await readFile(file, "utf8")).toBe("worker-file");
    expect(launched.mock.calls[1]![0].explicitTools).toBeUndefined();
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it("exposes only opted-in HTTP servers alongside Soulstream and filters their tools", async () => {
  const defaultOff = { name: "default-off", type: "streamable_http" as const, url: "https://off.example.test/mcp" };
  const atom = { name: "atom", type: "streamable_http" as const, url: "https://atom.example.test/mcp",
    allow_in_sandbox: true, headers: { "x-api-key": "fake-branch-key" } };
  const internal = { name: "soulstream", type: "streamable_http" as const, url: "http://127.0.0.1:4205/mcp/internal" };
  const sdkFor = (allowInSandbox: boolean) => buildClaudeSdkOptions({
    options: {
      prompt: "", workspaceDir: "/tmp", internalMcpUrl: internal.url, explicitTools: ["load_skill"],
      isolation: { spec: { systemFilesOnly: true } } as ClaudeRunOptions["isolation"],
      resolvedMcpServers: [
        internal, defaultOff, { ...atom, allow_in_sandbox: allowInSandbox },
      ],
      sandboxAllowedTools: ["mcp__atom__get_card", "mcp__atom__delete_card"],
      disallowedTools: ["mcp__atom__delete_card"],
    },
    abortController: new AbortController(),
    output: { push() {}, close() {} } as never, logger: { debug() {}, info() {}, warn() {}, error() {} } as never,
    resolveClaudeExecutablePath: () => undefined, eventMapper: {} as never, runtimeState: {} as never,
    toolPermissionController: { makeCanUseTool: () => () => undefined } as never,
  });
  const optedIn = sdkFor(true);
  expect(Object.keys(optedIn.mcpServers ?? {})).toEqual(["soulstream", "atom"]);
  expect(optedIn.mcpServers?.atom).toMatchObject({ alwaysLoad: true, headers: { "x-api-key": "fake-branch-key" } });
  expect(await optedIn.canUseTool!("mcp__atom__get_card", {}, {} as never)).toMatchObject({ behavior: "allow" });
  for (const name of ["mcp__atom__update_card", "mcp__atom__delete_card", "mcp__default-off__get_card", "Bash"]) {
    expect(await optedIn.canUseTool!(name, {}, {} as never)).toMatchObject({ behavior: "deny" });
  }
  const optedOut = sdkFor(false);
  expect(Object.keys(optedOut.mcpServers ?? {})).toEqual(["soulstream"]);
  expect(await optedOut.canUseTool!("mcp__atom__get_card", {}, {} as never)).toMatchObject({ behavior: "deny" });
});
