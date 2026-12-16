import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import pino from "pino";
import { describe, expect, it, vi } from "vitest";
import { AntigravityEngineAdapter } from "../../../src/engine/antigravity/adapter.js";
import { antigravityDefinitionName } from "../../../src/engine/antigravity/agent_definition.js";
import { antigravityWorkspacePaths } from "../../../src/engine/antigravity/default_workspace.js";
import { antigravityInternalServerName } from "../../../src/engine/antigravity/mcp_gateway.js";
import { makeTempDirSync } from "../../helpers/temp_dir.js";
import { AGENT_U_ALLOWED, AGENT_U_DENIED } from "./agent_u_policy_fixture.js";

const home = makeTempDirSync("agy-default-home-");
vi.mock("node:os", async original => ({ ...await original<typeof import("node:os")>(), homedir: () => home }));
const denied = [...AGENT_U_DENIED, "Agent(general-purpose)", "Agent(Explore)", "Agent(Plan)", "Agent(claude)", "Agent(statusline-setup)"];
const sessionId = "default-session";
const name = antigravityDefinitionName(sessionId);
const prompt = `앞 줄\n${"한글".repeat(4000)}\n${"가".repeat(7000)}끝`;
const logger = pino({ level: "silent" });

function fixture(restricted = false, lateCwd = false) {
  const dir = makeTempDirSync("agy-default-");
  const state = join(dir, "state");
  const workspace = join(home, lateCwd ? "~zzz-profile" : "a-profiles", basename(dir));
  const agents = join(workspace, ".claude", "agents");
  mkdirSync(agents, { recursive: true });
  for (const agent of ["eye", "Explore"]) writeFileSync(join(agents, `${agent}.md`), `---\nname: ${agent}\ndescription: agent\ntools: Read, Bash\n---\n본문\n`);
  const executable = join(dir, "agy.mjs");
  writeFileSync(executable, `#!/usr/bin/env node
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(join(dir, "args.json"))}, JSON.stringify(process.argv.slice(2)));
const globalAgents = ${JSON.stringify(join(home, ".gemini/config/agents"))};
writeFileSync(${JSON.stringify(join(dir, "global-agents.json"))}, JSON.stringify(existsSync(globalAgents) ? readdirSync(globalAgents) : []));
for await (const chunk of process.stdin) {}
console.log(JSON.stringify({event:'init',conversation_id:'conv'}));
console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',response:'ok'}}));
`);
  chmodSync(executable, 0o700);
  const warn = vi.fn((_fields: unknown, _message: string) => {});
  const engine = new AntigravityEngineAdapter({ workspaceDir: workspace, agentId: "agent-u", sessionDirectory: state,
    executablePath: executable, processEnv: process.env, profileWorkspaceDir: workspace,
    resolvedMcpServers: [{ name: "soulstream", type: "streamable_http", url: "http://localhost:1234/mcp", headers: { Authorization: "Bearer test" } }],
    internalMcpUrl: "http://localhost:1234/mcp",
    ...(restricted ? { allowedTools: AGENT_U_ALLOWED, disallowedTools: denied, claudePermissionMode: "dontAsk" as const } : {}),
  }, Object.assign(logger.child({}), { warn }));
  return { dir, state, workspace, engine, warn, overlay: join(state, "antigravity-workspace") };
}
async function run(engine: AntigravityEngineAdapter, extra: Record<string, unknown> = {}) {
  const events = [];
  for await (const event of engine.execute({ agentSessionId: sessionId, prompt: "요청", systemPrompt: prompt, model: "test-model", reasoningEffort: "low", ...extra })) events.push(event);
  expect(events.find(event => event.type === "complete")).toBeDefined();
}
function config(dir: string, file: string) { return JSON.parse(readFileSync(join(dir, ".agents", file), "utf8")); }
function runHook(command: string, input: unknown = {}) {
  return JSON.parse(execFileSync("/bin/sh", ["-c", command], { input: JSON.stringify(input), encoding: "utf8" }));
}
function runRawHook(command: string, input: string) {
  return JSON.parse(execFileSync("/bin/sh", ["-c", command], { input, encoding: "utf8" }));
}
function hookInput(name: string, args: object) { return { toolCall: { name, args } }; }

describe("Antigravity default workspace", () => {
  it("enforces tool and Bash denials without a restricted allowlist", async () => {
    const f = fixture();
    await run(f.engine, { disallowedTools: ["Edit", "Write", "NotebookEdit", "Bash(crontab:*)", "Bash(echo blocked)"] });
    expect(existsSync(join(f.overlay, "policy.json"))).toBe(true);
    const gate = config(f.overlay, "hooks.json")["soulstream-session"].PreToolUse[0].hooks[0].command;
    for (const tool of ["write_file", "write_to_file", "edit_file", "replace_file_content", "multi_replace_file_content", "notebook_edit"]) {
      expect(runHook(gate, hookInput(tool, { Path: "/tmp/example" })).decision).toBe("deny");
    }
    for (const command of ["crontab -l", "echo ok && (crontab -l)", "bash -c 'echo blocked'"]) {
      expect(runHook(gate, hookInput("run_command", { CommandLine: command })).decision).toBe("deny");
    }
    expect(runHook(gate, hookInput("run_command", { CommandLine: "echo blocked later" })).decision).toBe("allow");
    expect(runHook(gate, hookInput("view_file", { Path: "/tmp/example" })).decision).toBe("allow");
    expect(runHook(gate, hookInput("call_mcp_tool", { ServerName: "soulstream", ToolName: "get_card" })).decision).toBe("allow");
    await f.engine.close();
  });

  it.each([["Bash(crontab:*)", "allow"], ["Bash", "deny"]])(
    "applies %s to shell calls in a restricted workspace", async (rule, unrelatedDecision) => {
      const f = fixture(true);
      await run(f.engine, { allowedTools: ["Bash"], disallowedTools: [rule] });
      const gate = config(f.overlay, "hooks.json")["soulstream-session"].PreToolUse[0].hooks[0].command;
      expect(runHook(gate, hookInput("run_command", { CommandLine: "crontab -l" })).decision).toBe("deny");
      expect(runHook(gate, hookInput("run_command", { CommandLine: "echo ok" })).decision).toBe(unrelatedDecision);
      await f.engine.close();
    },
  );

  it("installs the gate and denies listed MCP tools in unrestricted sessions", async () => {
    const f = fixture();
    await run(f.engine, { disallowedTools: ["mcp__soulstream__get_card"] });
    const hook = config(f.overlay, "hooks.json")["soulstream-session"].PreToolUse;
    expect(hook).toHaveLength(1);
    expect(existsSync(join(f.overlay, "policy.json"))).toBe(true);
    const gate = hook[0].hooks[0].command;
    expect(runHook(gate, hookInput("call_mcp_tool", { ServerName: "soulstream", ToolName: "get_card" })).decision).toBe("deny");
    expect(runHook(gate, hookInput("call_mcp_tool", { ServerName: "soulstream", ToolName: "list_cards" })).decision).toBe("allow");
    await f.engine.close();
  });

  it("orders the workspace outside representative profile trees and falls back for late CWDs", () => {
    const state = "/home/user/migration/prod-state/runner/session";
    for (const cwd of ["/home/user/workspace", "/home/user/migration/production-staging/config/agent-workspaces/agent-u", "/home/user/workspace/.projects/worktree"]) {
      const paths = antigravityWorkspacePaths(state, cwd, "/home/user");
      expect(paths.addDir > cwd).toBe(true);
      expect(relative(cwd, paths.addDir).startsWith("..")).toBe(true);
      expect(paths.fallback).toBe(false);
    }
    for (const cwd of ["/tmp/project", "/mnt/c/project"]) {
      const paths = antigravityWorkspacePaths(state, cwd, "/home/user");
      expect(paths.addDir).toBe(join(state, "antigravity-workspace"));
      expect(paths.fallback).toBe(true);
    }
    expect(antigravityWorkspacePaths("/var/runner/session", "/home/user", "/home/user").fallback).toBe(true);
    expect(() => antigravityWorkspacePaths("/home/user/workspace/state", "/home/user/workspace", "/home/user")).toThrow(/outside the profile workspace/);
  });
  it("protects session and both workspace paths even when write and edit are unrestricted", async () => {
    const f = fixture(true); await run(f.engine, { allowedTools: ["Write", "Edit"] });
    const hooks = config(f.overlay, "hooks.json");
    const gate = hooks["soulstream-session"].PreToolUse[0].hooks[0].command;
    const paths = antigravityWorkspacePaths(f.state, f.workspace, home);
    for (const root of [f.state, f.overlay, paths.addDir]) {
      for (const tool of ["write_file", "edit_file"]) {
        expect(runHook(gate, hookInput(tool, { Path: join(root, "policy.json") }))).toMatchObject({ decision: "deny", reason: "path not allowed" });
      }
    }
    const alias = join(f.dir, "session-alias");
    symlinkSync(f.state, alias);
    expect(runHook(gate, hookInput("write_file", { Path: join(alias, "antigravity-workspace", "new", "file") }))).toMatchObject({ decision: "deny", reason: "path not allowed" });
    expect(runHook(gate, hookInput("write_file", { Path: join(dirname(f.state), "allowed.txt") })).decision).toBe("allow");
    await f.engine.close();
  });
  it("launches new conversations with add-dir and keeps model and effort, without a global definition", async () => {
    const f = fixture(); await run(f.engine);
    const args = JSON.parse(readFileSync(join(f.dir, "args.json"), "utf8"));
    expect(args).not.toContain("--agent");
    const addDir = antigravityWorkspacePaths(f.state, f.workspace, home).addDir;
    expect(antigravityWorkspacePaths(join(f.dir, "other-session"), f.workspace, home).link)
      .toBe(antigravityWorkspacePaths(f.state, f.workspace, home).link);
    expect(args.slice(args.indexOf("--add-dir"), args.indexOf("--add-dir") + 2)).toEqual(["--add-dir", addDir]);
    expect(readFileSync(join(addDir, "instructions", "chunk-000000.txt"), "utf8")).toBe(readFileSync(join(f.overlay, "instructions", "chunk-000000.txt"), "utf8"));
    expect(args.slice(args.indexOf("--model"), args.indexOf("--model") + 2)).toEqual(["--model", "test-model"]);
    expect(args.slice(args.indexOf("--effort"), args.indexOf("--effort") + 2)).toEqual(["--effort", "low"]);
    expect(JSON.parse(readFileSync(join(f.dir, "global-agents.json"), "utf8"))).not.toContain(`${name}.md`);
    expect(existsSync(join(home, ".gemini/config/agents", `${name}.md`))).toBe(false);
    await f.engine.close();
    rmSync(f.state, { recursive: true });
    expect(existsSync(addDir)).toBe(false);
  });
  it("writes equivalent MCP servers and removes them when MCP is disabled", async () => {
    const f = fixture(); await run(f.engine);
    const servers = config(f.overlay, "mcp_config.json").mcpServers;
    expect(servers[antigravityInternalServerName("agent-u")]).toEqual({ serverUrl: "http://localhost:1234/mcp/internal", headers: { Authorization: "Bearer test", "x-soulstream-agent-session-id": sessionId } });
    expect(servers["profile-agent-u"]).toMatchObject({ command: process.execPath,
      args: expect.arrayContaining(["--antigravity-mcp-gateway"]),
      env: { SOULSTREAM_ANTIGRAVITY_MCP_GATEWAY_CONFIG: join(f.state, "antigravity-mcp-gateway.json") } });
    await run(f.engine, { resumeSessionId: "conv", useMcp: false });
    expect(config(f.overlay, "mcp_config.json").mcpServers).toEqual({});
    await f.engine.close();
  });
  it("injects byte-identical UTF-8 instructions in bounded chunks through the SessionStart process", async () => {
    const f = fixture(); await run(f.engine);
    const hooks = config(f.overlay, "hooks.json");
    const hook = Object.values(hooks).flatMap((entry: any) => entry.SessionStart ?? [])[0] as any;
    const steps = runHook(hook.command).injectSteps;
    const chunks = steps.map((step: any) => step.systemMessage.systemMessage);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk: string) => Buffer.byteLength(chunk) <= 19000)).toBe(true);
    expect(chunks.join("")).toBe(prompt);
    expect(readdirSync(join(f.overlay, ".agents", "rules"))).toHaveLength(1);
    await f.engine.close();
  });
  it("enforces default deny and existing path, command and MCP policy in the actual gate", async () => {
    const f = fixture(true); await run(f.engine);
    const hooks = config(f.overlay, "hooks.json");
    const hook = Object.values(hooks).flatMap((entry: any) => entry.PreToolUse ?? [])[0] as any;
    const decide = (tool: string, args: object) => runHook(hook.hooks[0].command, hookInput(tool, args)).decision;
    for (const tool of ["swarm", "define_subagent", "search_web"]) expect(decide(tool, {})).toBe("deny");
    expect(decide("run_command", { CommandLine: "rm -rf /tmp/x" })).toBe("deny");
    expect(decide("write_file", { Path: "/etc/hosts" })).toBe("deny");
    expect(decide("read_file", { Path: "/etc/hosts" })).toBe("allow");
    expect(decide("run_command", { CommandLine: `python3 /home/user/migration/sample-bootstrap/prod-state/agent-common-files/skills/seal/scripts/seal.py spec` })).toBe("allow");
    expect(decide("call_mcp_tool", { ServerName: "soulstream", ToolName: "get_card" })).toBe("allow");
    expect(decide("invoke_subagent", { TypeName: "research", Role: "eye" })).toBe("allow");
    expect(decide("invoke_subagent", { TypeName: "other" })).toBe("deny");
    await f.engine.close();
  });
  it("applies subagent tools only to calls from a child conversation", async () => {
    const f = fixture(true); await run(f.engine);
    const hooks = config(f.overlay, "hooks.json");
    const hook = Object.values(hooks).flatMap((entry: any) => entry.PreToolUse ?? [])[0] as any;
    const decide = (conversationId: string, tool: string, args: object) =>
      runHook(hook.hooks[0].command, { conversationId, ...hookInput(tool, args) }).decision;
    const marker = join(f.state, "antigravity-default-conversation");
    const policy = JSON.parse(readFileSync(join(f.overlay, "policy.json"), "utf8"));
    expect(policy.parentConversationFile).toBe(marker);
    expect(policy.subagentTools).toEqual(["view_file", "run_command", "send_message", "finish"]);
    writeFileSync(marker, "conv");
    expect(decide("conv", "run_command", { CommandLine: "ls" })).toBe("deny");
    expect(decide("child", "run_command", { CommandLine: "ls" })).toBe("allow");
    expect(decide("child", "read_file", { Path: "/etc/hosts" })).toBe("allow");
    expect(decide("child", "write_file", { Path: "/etc/hosts" })).toBe("deny");
    expect(decide("child", "swarm", {})).toBe("deny");
    expect(decide("child", "invoke_subagent", { TypeName: "research", Role: "eye" })).toBe("deny");
    expect(decide("child", "edit_file", { Path: "/etc/hosts" })).toBe("deny");
    expect(decide("child", "search_web", {})).toBe("deny");
    expect(decide("child", "schedule", {})).toBe("deny");
    expect(runHook(hook.hooks[0].command, hookInput("run_command", { CommandLine: "ls" })).decision).toBe("deny");
    writeFileSync(marker, "  ");
    expect(decide("child", "run_command", { CommandLine: "ls" })).toBe("deny");
    unlinkSync(marker);
    expect(decide("child", "run_command", { CommandLine: "ls" })).toBe("deny");
    await f.engine.close();
  });
  it("keeps the parent's MCP allowlist for a child", async () => {
    const f = fixture(true); await run(f.engine);
    const gate = config(f.overlay, "hooks.json")["soulstream-session"].PreToolUse[0].hooks[0].command;
    const decide = (tool: string) => runHook(gate, {
      conversationId: "child", ...hookInput("call_mcp_tool", { ServerName: "soulstream", ToolName: tool }),
    }).decision;
    expect(decide("get_card")).toBe("allow");
    expect(decide("list_cards")).toBe("deny");
    await f.engine.close();
  });
  it("uses research only with an allowed role and inherited workspace and model", async () => {
    const f = fixture(true); await run(f.engine);
    const gate = config(f.overlay, "hooks.json")["soulstream-session"].PreToolUse[0].hooks[0].command;
    const decide = (args: object) => runHook(gate, hookInput("invoke_subagent", args));
    const valid = { TypeName: "research", Role: "eye" };
    expect(decide(valid).decision).toBe("allow");
    const old = decide({ TypeName: `${name}-eye`, Role: "eye" });
    expect(old.decision).toBe("deny");
    expect(old.reason).toMatch(/subagent not allowed.*research.*Role.*eye/);
    expect(decide({ TypeName: "research", Role: "Explore" }).reason).toMatch(/subagent not allowed.*research.*Role.*eye/);
    expect(decide({ TypeName: "research" }).decision).toBe("deny");
    for (const Workspace of ["branch", "share"]) expect(decide({ ...valid, Workspace }).decision).toBe("deny");
    expect(decide({ ...valid, Model: "pro" }).decision).toBe("deny");
    expect(decide({ ...valid, Workspace: "inherit" }).decision).toBe("allow");
    expect(decide({ ...valid, Model: "inherit" }).decision).toBe("allow");
    await f.engine.close();
  });
  it("injects child instructions instead of parent chunks and falls back for unreadable stdin", async () => {
    const f = fixture(true); await run(f.engine);
    const hook = config(f.overlay, "hooks.json")["soulstream-session"].SessionStart[0].command;
    const injected = (result: any) => result.injectSteps.map((step: any) => step.systemMessage.systemMessage).join("");
    const parent = injected(runHook(hook, { conversationId: "conv" }));
    expect(parent).toContain(prompt);
    expect(parent).toContain('TypeName "research"');
    expect(parent).toContain("eye");
    expect(injected(runRawHook(hook, "not json"))).toBe(parent);
    expect(injected(runHook(hook, {}))).toBe(parent);
    expect(injected(runHook(hook, { conversationId: "child" }))).toBe("본문\n");
    const marker = join(f.state, "antigravity-default-conversation");
    writeFileSync(marker, " ");
    expect(injected(runHook(hook, { conversationId: "child" }))).toBe(parent);
    writeFileSync(marker, "conv");
    expect(existsSync(join(f.overlay, ".agents", "agents"))).toBe(false);
    const rule = readFileSync(join(f.overlay, ".agents", "rules", "session-instructions.md"), "utf8");
    expect(rule).toContain('TypeName "research"');
    expect(rule).toContain("eye");
    const oldDir = join(f.overlay, ".agents", "agents");
    mkdirSync(oldDir, { recursive: true });
    writeFileSync(join(oldDir, `${name}-eye.md`), "old definition");
    writeFileSync(join(f.workspace, ".claude", "agents", "eye.md"), "---\nname: eye\ndescription: refreshed\ntools: Read, Bash\n---\n새 본문\n");
    await run(f.engine, { resumeSessionId: "conv", systemPrompt: undefined });
    expect(existsSync(oldDir)).toBe(false);
    const resumedRule = readFileSync(join(f.overlay, ".agents", "rules", "session-instructions.md"), "utf8");
    expect(resumedRule).toContain('TypeName "research"');
    expect(resumedRule).toContain("refreshed");
    expect(injected(runHook(hook, { conversationId: "child" }))).toBe("새 본문\n");
    expect(injected(runHook(hook, { conversationId: "conv" }))).toBe(parent);
    await f.engine.close();
  });
  it("keeps the child write and edit path policy when those tools are listed", async () => {
    const f = fixture(true);
    writeFileSync(join(f.workspace, ".claude", "agents", "eye.md"), "---\nname: eye\ndescription: agent\ntools: Read, Write, Edit, Bash\n---\n본문\n");
    await run(f.engine);
    const gate = config(f.overlay, "hooks.json")["soulstream-session"].PreToolUse[0].hooks[0].command;
    for (const tool of ["write_file", "edit_file"]) {
      expect(runHook(gate, { conversationId: "child", ...hookInput(tool, { Path: "/etc/hosts" }) })).toMatchObject({ decision: "deny", reason: "path not allowed" });
      expect(runHook(gate, { conversationId: "child", ...hookInput(tool, { Path: "/home/user/workspace/.local/tmp/eye.txt" }) }).decision).toBe("allow");
    }
    await f.engine.close();
  });
  it("labels multiple child bodies and tells the child to follow its Role", async () => {
    const f = fixture(true);
    writeFileSync(join(f.workspace, ".claude", "agents", "other.md"), "---\nname: other\ndescription: second\ntools: Read\n---\n다른 본문\n");
    await run(f.engine);
    const hook = config(f.overlay, "hooks.json")["soulstream-session"].SessionStart[0].command;
    const text = runHook(hook, { conversationId: "child" }).injectSteps.map((step: any) => step.systemMessage.systemMessage).join("");
    expect(text).toMatch(/Role/);
    expect(text).toMatch(/eye[\s\S]*본문/);
    expect(text).toMatch(/other[\s\S]*다른 본문/);
    expect(text).not.toContain(prompt);
    await f.engine.close();
  });
  it("resumes marked conversations with the same add-dir and rejects an unmarked conversation", async () => {
    const f = fixture(true); await run(f.engine);
    await run(f.engine, { resumeSessionId: "conv", systemPrompt: undefined });
    let args = JSON.parse(readFileSync(join(f.dir, "args.json"), "utf8"));
    expect(args).toContain("--conversation"); expect(args).toContain("conv"); expect(args).toContain(antigravityWorkspacePaths(f.state, f.workspace, home).addDir); expect(args).not.toContain("--agent");
    await f.engine.close();
    const legacy = fixture(true);
    const events = [];
    for await (const event of legacy.engine.execute({ agentSessionId: sessionId, prompt: "요청", resumeSessionId: "old" })) events.push(event);
    expect(events).toContainEqual(expect.objectContaining({ type: "error", fatal: true }));
    expect(existsSync(join(legacy.dir, "args.json"))).toBe(false);
    expect(existsSync(join(home, ".gemini/config/agents", `${name}.md`))).toBe(false);
    await legacy.engine.close();
  });
  it("warns and keeps the old location when the CWD sorts later", async () => {
    const f = fixture(false, true); await run(f.engine);
    const args = JSON.parse(readFileSync(join(f.dir, "args.json"), "utf8"));
    expect(args[args.indexOf("--add-dir") + 1]).toBe(f.overlay);
    expect(f.warn).toHaveBeenCalledOnce();
    expect(f.warn.mock.calls[0]![1]).toMatch(/workspace.*order/i);
    await f.engine.close();
  });
  it("resumes an existing marked conversation through the new path and retains its instructions", async () => {
    const f = fixture();
    mkdirSync(join(f.overlay, "instructions"), { recursive: true });
    writeFileSync(join(f.overlay, "instructions", "chunk-000000.txt"), "기존 지침");
    writeFileSync(join(f.state, "antigravity-default-conversation"), "conv");
    await run(f.engine, { resumeSessionId: "conv", systemPrompt: undefined });
    const args = JSON.parse(readFileSync(join(f.dir, "args.json"), "utf8"));
    const addDir = antigravityWorkspacePaths(f.state, f.workspace, home).addDir;
    expect(args[args.indexOf("--add-dir") + 1]).toBe(addDir);
    expect(readFileSync(join(addDir, "instructions", "chunk-000000.txt"), "utf8")).toBe("기존 지침");
    await f.engine.close();
  });
  it("rebuilds a garbage-collected restricted workspace from a durable default conversation", async () => {
    const f = fixture(true);
    await run(f.engine);
    const originalPolicy = JSON.parse(readFileSync(join(f.overlay, "policy.json"), "utf8"));
    rmSync(f.state, { recursive: true });
    await run(f.engine, { resumeSessionId: "conv", antigravityDefaultConversationId: "conv" });
    const args = JSON.parse(readFileSync(join(f.dir, "args.json"), "utf8"));
    expect(args).toContain("--conversation");
    expect(args[args.indexOf("--add-dir") + 1]).toBe(antigravityWorkspacePaths(f.state, f.workspace, home).addDir);
    expect(readFileSync(join(f.state, "antigravity-default-conversation"), "utf8")).toBe("conv");
    expect(JSON.parse(readFileSync(join(f.overlay, "policy.json"), "utf8"))).toEqual(originalPolicy);
    expect(readFileSync(join(f.overlay, "instructions", "chunk-000000.txt"), "utf8")).toContain("앞 줄");
    const gate = config(f.overlay, "hooks.json")["soulstream-session"].PreToolUse[0].hooks[0].command;
    expect(runHook(gate, { conversationId: "conv", ...hookInput("write_file", { Path: "/etc/hosts" }) }).decision).toBe("deny");
    expect(runHook(gate, { conversationId: "conv", ...hookInput("run_command", { CommandLine: "pwd" }) }).decision).toBe("deny");
    expect(runHook(gate, { conversationId: "child", ...hookInput("run_command", { CommandLine: "pwd" }) }).decision).toBe("allow");
    expect(runHook(gate, { conversationId: "conv", ...hookInput("run_command", { CommandLine: "python3 /home/user/migration/sample-bootstrap/prod-state/agent-common-files/skills/seal/scripts/seal.py spec" }) }).decision).toBe("allow");
    expect(runHook(gate, { conversationId: "conv", ...hookInput("call_mcp_tool", { ServerName: "soulstream", ToolName: "get_card" }) }).decision).toBe("allow");
    expect(runHook(gate, { conversationId: "conv", ...hookInput("call_mcp_tool", { ServerName: "soulstream", ToolName: "list_cards" }) }).decision).toBe("deny");
    await f.engine.close();
  });
});
