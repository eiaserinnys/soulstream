import { describe, expect, it, vi } from "vitest";

import { buildClaudeSdkOptions } from "../../src/engine/claude_sdk_options.js";
import type { ClaudeRunOptions } from "../../src/engine/claude_adapter.js";

/**
 * 프로필 `claude_auto_memory_enabled: false`가 SDK `settings.autoMemoryEnabled`까지
 * 가는지, 키가 없으면 `settings` 자체가 옵션에 없는지를 고정한다.
 */
function build(
  options: Partial<ClaudeRunOptions>,
  onChildProcessClosed?: (closed: Promise<void>) => void,
) {
  return buildClaudeSdkOptions({
    options: {
      prompt: "hi",
      workspaceDir: "/tmp/auto-memory-ws",
      ...options,
    } as ClaudeRunOptions,
    abortController: new AbortController(),
    output: { push: () => {}, close: () => {} } as never,
    logger: {
      info: () => {},
      warn: () => {},
      error: () => {},
      debug: () => {},
    } as never,
    resolveClaudeExecutablePath: () => undefined,
    eventMapper: {} as never,
    runtimeState: {} as never,
    toolPermissionController: { makeCanUseTool: () => () => undefined } as never,
    ...(onChildProcessClosed ? { onChildProcessClosed } : {}),
  });
}

describe("claude sdk options auto memory", () => {
  it("passes autoMemoryEnabled=false through settings and keeps settingSources", () => {
    const built = build({ autoMemoryEnabled: false });
    expect(built.settings).toEqual({ autoMemoryEnabled: false });
    expect(built.settingSources).toEqual(["project"]);
  });

  it("omits settings entirely when the profile did not set the key", () => {
    const built = build({});
    expect(built.settings).toBeUndefined();
    expect("settings" in built).toBe(false);
  });

  it("installs the tracked process hook on pool mode even off Linux", () => {
    const built = build({ trackChildExit: true });
    expect(built.spawnClaudeCodeProcess).toBeTypeOf("function");
  });

  it("observes the actual child close with the process platform set to macOS", async () => {
    const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform")!;
    let resolveObserved!: () => void;
    const observed = new Promise<void>((resolve) => {
      resolveObserved = resolve;
    });
    const onChildProcessClosed = vi.fn((closed: Promise<void>) => {
      void closed.then(resolveObserved);
    });

    Object.defineProperty(process, "platform", { ...platformDescriptor, value: "darwin" });
    try {
      // MCP 설정 파일 외부화를 위해 프로세스 훅은 플랫폼과 무관하게 항상 건다.
      expect(build({}).spawnClaudeCodeProcess).toBeTypeOf("function");
      const built = build({ trackChildExit: true }, onChildProcessClosed);
      const child = built.spawnClaudeCodeProcess!({
        command: process.execPath,
        args: ["-e", "process.exit(0)"],
        cwd: process.cwd(),
        env: process.env as Record<string, string>,
        signal: new AbortController().signal,
      });
      await new Promise<void>((resolve, reject) => {
        child.once("error", reject);
        (child as import("node:child_process").ChildProcess).once("close", () => resolve());
      });
      await observed;
      expect(onChildProcessClosed).toHaveBeenCalledOnce();
    } finally {
      Object.defineProperty(process, "platform", platformDescriptor);
    }
  });
});

it("removes built-ins and denies any tool outside the turn allow-list", async () => {
  const built = build({ explicitTools: ["load_skill"], allowedTools: ["Bash"],
    env: { ATOM_API_KEY: "test" }, internalMcpUrl: "http://localhost:1234/mcp",
    claudePermissionMode: "bypassPermissions", resolvedMcpServers: [
      { type: "streamable_http", name: "soulstream", url: "http://localhost:1234/mcp" },
      { type: "streamable_http", name: "atom", url: "http://localhost:1234/atom" },
      { type: "stdio", name: "new", command: "example" },
    ] });
  expect(Object.keys(built.mcpServers ?? {})).toEqual(["soulstream"]);
  expect(built.env).toEqual({ ATOM_API_KEY: "test", CLAUDE_CODE_DISABLE_ATTACHMENTS: "1" });
  expect(built.allowedTools).toEqual(["mcp__soulstream__load_skill"]);
  expect(built.tools).toEqual([]);
  expect(built.permissionMode).toBe("default");
  expect(built.strictMcpConfig).toBe(true);
  for (const name of ["Read", "Bash", "mcp__atom__get_card", "mcp__soulstream__new_tool"]) {
    expect(await built.canUseTool!(name, {}, {} as never)).toMatchObject({ behavior: "deny" });
  }
  expect(await built.canUseTool!("mcp__soulstream__load_skill", {}, {} as never)).toMatchObject({ behavior: "allow" });
});

it("keeps summary runs on internal MCP even when an external server opts in to the sandbox", () => {
  const built = build({ summaryRun: true, explicitTools: ["load_skill"],
    internalMcpUrl: "http://localhost:1234/mcp",
    isolation: { spec: { systemFilesOnly: true } } as ClaudeRunOptions["isolation"],
    resolvedMcpServers: [
      { type: "streamable_http", name: "soulstream", url: "http://localhost:1234/mcp" },
      { type: "streamable_http", name: "external", url: "https://example.test/mcp", allow_in_sandbox: true },
    ],
  });
  expect(Object.keys(built.mcpServers ?? {})).toEqual(["soulstream"]);
  expect(built.allowedTools).toEqual(["mcp__soulstream__load_skill"]);
});

it("disables automatic attachments when explicit tools are set and keeps caller env", () => {
  const built = build({ explicitTools: ["load_skill"], env: { ATOM_API_KEY: "test" } });
  expect(built.env).toEqual({ ATOM_API_KEY: "test", CLAUDE_CODE_DISABLE_ATTACHMENTS: "1" });
});

it("does not disable automatic attachments when explicit tools are absent", () => {
  const built = build({ env: { ATOM_API_KEY: "test" } });
  expect(built.env).toEqual({ ATOM_API_KEY: "test" });
});
