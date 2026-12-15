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
    expect(options.env).not.toHaveProperty("ATOM_API_KEY");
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
