import { describe, expect, it } from "vitest";

import { mapAppServerNotification } from "../../../src/engine/codex_app_server/event_mapper.js";
import { trustedCodexToolPolicyHooks } from "../../../src/engine/codex_app_server/tool_policy_hook.js";

describe("Codex agent tool policies", () => {
  const discovery = [
    { source: "user", eventName: "preToolUse", key: "user", command: "owned", currentHash: "other" },
    { source: "sessionFlags", eventName: "preToolUse", key: "pre", command: "owned", currentHash: "pre-hash" },
    { source: "sessionFlags", eventName: "userPromptSubmit", key: "prompt", command: "owned", currentHash: "prompt-hash" },
  ].map((hook) => ({ ...hook, handlerType: "command" }));

  it("only approves the injected hooks and stops startup if either is missing", () => {
    expect(trustedCodexToolPolicyHooks("owned", { data: [{ hooks: discovery }] }).state)
      .toEqual({
        pre: { enabled: true, trusted_hash: "pre-hash" },
        prompt: { enabled: true, trusted_hash: "prompt-hash" },
      });
    expect(() => trustedCodexToolPolicyHooks("owned", { data: [{ hooks: discovery.slice(0, 2) }] }))
      .toThrow("Codex did not load the UserPromptSubmit hook");
  });

  it("surfaces the tool denial and a turn that was blocked before inference", () => {
    const reason = 'Soulstream tool policy: blocked by "gh".';
    const run = { source: "sessionFlags", status: "blocked", entries: [{ kind: "feedback", text: reason }] };
    const map = (eventName: string, source = run.source) => mapAppServerNotification({
      method: "hook/completed", params: { threadId: "thread", turnId: "turn", run: { ...run, eventName, source } },
    });
    expect(map("preToolUse")).toMatchObject([{ type: "tool_result", result: reason, is_error: true }]);
    expect(map("userPromptSubmit")).toMatchObject([{ type: "assistant_message", content: reason }]);
    expect(map("preToolUse", "user")).toEqual([]);
  });
});
