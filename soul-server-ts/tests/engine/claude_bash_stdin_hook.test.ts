import pino from "pino";
import { describe, expect, it } from "vitest";
import { createEventQueue } from "../../src/engine/claude_sdk_event_queue.js";
import { ClaudeSdkEventMapper } from "../../src/engine/claude_sdk_event_mapper.js";
import { buildClaudeSdkHooks } from "../../src/engine/claude_sdk_hooks.js";
import { ClaudeRuntimeState } from "../../src/engine/claude_sdk_runtime_state.js";

function runBashPreToolUse(toolInput: Record<string, unknown>) {
  const state = new ClaudeRuntimeState();
  const hooks = buildClaudeSdkHooks({
    output: createEventQueue(),
    systemPrompt: undefined,
    eventMapper: new ClaudeSdkEventMapper(state),
    runtimeState: state,
    logger: pino({ level: "silent" }),
  });
  const bash = hooks.PreToolUse!.find((entry) => entry.matcher === "Bash")!;
  return bash.hooks[0]!(
    { hook_event_name: "PreToolUse", tool_name: "Bash", tool_use_id: "toolu-bash", tool_input: toolInput } as never,
    "toolu-bash",
    { signal: new AbortController().signal },
  );
}

describe("Claude Bash stdin hook", () => {
  it("detaches the shell stdin for a heredoc command without deciding its permission", async () => {
    const command = "cat > /tmp/x <<'EOF'\nhi\nEOF";

    const result = await runBashPreToolUse({ command, description: "d" });

    expect(result).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        updatedInput: { command: `exec </dev/null\n${command}`, description: "d" },
      },
    });
  });

  it("denies a command that kills processes by name", async () => {
    expect(await runBashPreToolUse({ command: "pkill node" })).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: expect.stringContaining("kill <PID>"),
      },
    });
  });

  it("denies a command whose waits add up past one Bash call", async () => {
    const command = "python3 a.py --timeout 400 -- x && python3 a.py --timeout 400 -- y";

    expect(await runBashPreToolUse({ command })).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: expect.stringContaining("--timeout 400, --timeout 400"),
      },
    });
  });

  it("leaves a command without a heredoc untouched", async () => {
    expect(await runBashPreToolUse({ command: "ls -la" })).toEqual({});
  });
});
