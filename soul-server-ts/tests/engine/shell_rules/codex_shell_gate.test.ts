import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  ANTIGRAVITY_TOOL_GATE_SOURCE,
  computeAntigravityToolPolicy,
} from "../../../src/engine/antigravity/tool_policy.js";
import { installCodexShellHook } from "../../../src/engine/codex_app_server/shell_hook.js";
import { codexShellPolicy } from "../../../src/engine/shell_rules/codex_shell_policy.js";
import { makeTempDirSync } from "../../helpers/temp_dir.js";

type AgentRules = Parameters<typeof codexShellPolicy>[0];

function gate(agent: AgentRules) {
  const policy = codexShellPolicy(agent);
  if (!policy) throw new Error("expected shell rules");
  const hook = installCodexShellHook({ policy, directory: makeTempDirSync("codex-shell-gate-") });
  return (toolName: string, toolInput: unknown) => {
    const result = spawnSync(process.execPath, [hook.gatePath, hook.policyPath], {
      input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: toolName, tool_input: toolInput }),
      encoding: "utf8",
    });
    expect(result.status, result.stderr).toBe(0);
    return result.stdout;
  };
}

function expectDenied(stdout: string): void {
  const output = JSON.parse(stdout) as { hookSpecificOutput: Record<string, string> };
  expect(output.hookSpecificOutput).toMatchObject({
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
  });
  expect(output.hookSpecificOutput.permissionDecisionReason?.trim()).toBeTruthy();
}

describe("Codex PreToolUse shell gate", () => {
  it.each([
    "git push origin HEAD",
    "git -C x push origin HEAD",
    "git -C 'test repo' -c credential.helper= -c 'credential.helper=!gh auth git-credential' push origin HEAD",
    "git --git-dir=x/.git --work-tree=x --no-pager -P push origin HEAD",
    'bash -c "cd x && git -C x push origin HEAD"',
  ])("denies git push with global options in %j", (command) => {
    expectDenied(gate({ disallowed_tools: ["Bash(git push:*)"] })("Bash", { command }));
  });

  it("allows git log with global options", () => {
    expect(gate({ disallowed_tools: ["Bash(git push:*)"] })("Bash", { command: "git -C x log" })).toBe("");
  });

  const denyMerge = { disallowed_tools: ["Bash(gh pr merge:*)"] };

  it.each([
    "gh pr merge 1",
    "cd x && gh pr merge 1",
    "sudo gh pr merge 1",
    "FOO=1 gh pr merge 1",
    "git fetch\ngh pr merge 1",
    "echo $(gh pr merge 1)",
    'bash -c "gh pr merge 1"',
  ])("denies %j", (command) => {
    expectDenied(gate(denyMerge)("Bash", { command }));
  });

  it.each([
    "gh pr view 1",
    'echo "gh pr merge"',
    "gh pr merged-list",
    "cat <<'EOF' > f\ngh pr merge 1\nEOF",
  ])("passes %j with empty output", (command) => {
    expect(gate(denyMerge)("Bash", { command })).toBe("");
  });

  it("denies every shell command for a bare Bash entry and passes non-shell tools", () => {
    const run = gate({ disallowed_tools: ["Bash"] });
    expectDenied(run("Bash", { command: "ls" }));
    expectDenied(run("Bash", { command: "gh pr view 1" }));
    expect(run("apply_patch", { command: "*** Begin Patch\n*** End Patch" })).toBe("");
  });

  it("denies killing processes by name without any profile shell rule", () => {
    const run = gate({});
    const stdout = run("Bash", { command: "pkill node" });
    expectDenied(stdout);
    expect(stdout).toContain("kill <PID>");
    expect(run("Bash", { command: "kill 12345" })).toBe("");
  });

  it("denies broad search, inline python, and detached execution without any profile shell rule", () => {
    const run = gate({});
    const broad = run("Bash", { command: "find / -name x" });
    expectDenied(broad);
    expect(broad).toContain("-maxdepth");
    const inline = run("Bash", { command: `python3 -c "print(1)\nprint(2)"` });
    expectDenied(inline);
    expect(inline).toContain("heredoc");
    const detached = run("Bash", { command: "nohup x &" });
    expectDenied(detached);
    expect(detached).toContain("PID");
  });

  it("keeps the dontAsk allow list", () => {
    const run = gate({ claude_permission_mode: "dontAsk", allowed_tools: ["Bash(git status:*)"] });
    expect(run("Bash", { command: "git status -s" })).toBe("");
    expectDenied(run("Bash", { command: "git push" }));
    expectDenied(run("Bash", { command: "git status; rm x" }));
  });

  it("judges the allow list the same way as the Gemini gate", () => {
    const tables = [
      ["Bash(git status:*)", "Bash(pwd)"],
      ["Bash"],
      ["Read"],
    ];
    const commands = [
      "git status", "git status -s", "  git status  ", "git statusx", "git push", "pwd", "pwd -P",
      "git status; rm x", "git status && rm x", "git status | cat", "git status > f", "git status\nrm x",
      "git status $(rm x)", "git status `rm x`", "",
    ];
    for (const allowed of tables) {
      const codexRun = gate({ claude_permission_mode: "dontAsk", allowed_tools: allowed });
      const directory = makeTempDirSync("gemini-gate-parity-");
      const gatePath = join(directory, "tool-gate.cjs");
      const policyPath = join(directory, "policy.json");
      writeFileSync(gatePath, ANTIGRAVITY_TOOL_GATE_SOURCE);
      writeFileSync(policyPath, JSON.stringify(
        computeAntigravityToolPolicy({ allowedTools: allowed, agentId: "parity" }).gate,
      ));
      for (const command of commands) {
        const codexAllows = codexRun("Bash", { command }) === "";
        const gemini = spawnSync(process.execPath, [gatePath, policyPath], {
          input: JSON.stringify({ toolCall: { name: "run_command", args: { CommandLine: command } } }),
          encoding: "utf8",
        });
        const geminiAllows = (JSON.parse(gemini.stdout) as { decision: string }).decision === "allow";
        if (command === "" && allowed.includes("Bash")) continue;
        expect({ allowed, command, allows: codexAllows }).toEqual({ allowed, command, allows: geminiAllows });
      }
    }
  });

  it("builds a hook with no profile restriction without shell rules", () => {
    const unrestricted = { denyAll: false, deny: [], allow: null };
    expect(codexShellPolicy({})).toEqual(unrestricted);
    expect(codexShellPolicy({ disallowed_tools: ["Read", "mcp__atom__get_card"] })).toEqual(unrestricted);
    expect(codexShellPolicy({ allowed_tools: ["Read"] })).toEqual(unrestricted);
    expect(codexShellPolicy({ claude_permission_mode: "dontAsk" })).toEqual(unrestricted);
  });
});
