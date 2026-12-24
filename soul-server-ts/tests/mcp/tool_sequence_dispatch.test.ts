import "./admin_owner_fixture.js";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { AgentRegistry } from "../../src/agent_registry.js";
import * as sequenceInvoke from "../../src/mcp/tools/tool_sequence_invoke.js";
import { loadIsolationPolicyFile } from "../../src/security/session_isolation_policy.js";
import { accepted, cardAt, makeRuntime, runSequence, stubHost } from "./tool_sequence_harness.js";

const POLICY_PATH = fileURLToPath(new URL("../../src/policies/session-isolation.json", import.meta.url));
const WORKTREE_ID = "44444444-4444-4444-8444-444444444444";
const roots: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function sealWorkspace() {
  const root = mkdtempSync(join(tmpdir(), "tool-sequence-dispatch-"));
  roots.push(root);
  const unit = join(root, ".local", "tmp", "card2112", "unit-x");
  const scripts = join(root, "common", "skills", "seal", "scripts");
  for (const directory of [unit, scripts, join(root, ".projects")]) mkdirSync(directory, { recursive: true });
  writeFileSync(join(unit, "spec.yaml"), "unit: unit-x\n");
  writeFileSync(join(scripts, "seal.py"), `print("sha256 ${"a".repeat(64)}")\nprint("unit: unit-x")\n`);
  return { root, commonFilesDir: join(root, "common"), spec: join(unit, "spec.yaml") };
}

describe("run_tool_sequence dispatch steps", () => {
  it.each([
    { label: "inherits the sequence card", stepArgs: {}, expectedCard: "card-A" },
    { label: "preserves the step card", stepArgs: { card_id: "card-B" }, expectedCard: "card-B" },
  ])("$label when creating an agent session", async ({ stepArgs, expectedCard }) => {
    const calls = stubHost(() => Response.json({}));
    const invoke = vi.spyOn(sequenceInvoke, "callRegisteredTool");
    const createTask = vi.fn(async (params: any) => ({ agentSessionId: params.agentSessionId, status: "running" }));
    const runtime = makeRuntime({
      agentRegistry: new AgentRegistry([{ id: "agent-test", name: "Test agent", backend: "claude", workspace_dir: tmpdir() }]),
      db: { getSession: vi.fn(async () => ({ folder_id: "folder-1" })) },
      taskManager: { listTasks: () => [], getTask: () => undefined, createTask },
      taskExecutor: { startNewExecution: vi.fn() },
    });
    const result = await runSequence(runtime, {
      card_id: "card-A",
      steps: [{ id: "session", tool: "create_agent_session", args: { agent_id: "agent-test", prompt: "작업", ...stepArgs } }],
    });

    expect(result.isError, result.content[0].text).not.toBe(true);
    const dispatched = invoke.mock.calls.find((call) => call[1] === "create_agent_session")?.[2];
    expect(dispatched).toMatchObject({ card_id: expectedCard });
    expect(dispatched).not.toHaveProperty("expected_version");
    expect(createTask).toHaveBeenCalledWith(expect.objectContaining({ cardId: expectedCard }));
    expect(calls).toEqual([{ tool: "/api/agent-profiles/agent-test/use", args: {} }]);
  });

  it("feeds the seal hash and the worktree into the new agent session", async () => {
    const { root, commonFilesDir, spec } = sealWorkspace();
    const calls = stubHost(() => accepted({}));
    const createTask = vi.fn(async (params: any) => ({ agentSessionId: params.agentSessionId, status: "running" }));
    const runtime = makeRuntime({
      agentRegistry: new AgentRegistry([{ id: "agent-q", name: "라온빈", backend: "claude", workspace_dir: root }]),
      db: { getSession: vi.fn(async () => ({ folder_id: "folder-1" })) },
      taskManager: { listTasks: () => [], getTask: () => ({ resolvedWorkspaceDir: root }), createTask },
      taskExecutor: { startNewExecution: vi.fn() },
      worktreeService: { create: vi.fn(async () => ({ worktreeId: WORKTREE_ID, path: "/tmp/wt-unit-x", reused: false })) },
      effectiveEnv: { agentCommonFilesDir: commonFilesDir },
    });
    const result = await runSequence(runtime, {
      steps: [
        { id: "spec", tool: "seal_spec", args: { spec } },
        { id: "wt", tool: "create_worktree", args: { repo_id: "soulstream", branch: "unit-x", mode: "new", setup: "none" } },
        { id: "impl", tool: "create_agent_session", args: {
          agent_id: "agent-q", worktree_id: "{{steps.wt.worktreeId}}",
          prompt: "해시 {{steps.spec.sha256}} 워크트리 {{steps.wt.path}}",
        } },
      ],
    });
    expect(result.isError, result.content[0].text).not.toBe(true);
    expect(createTask).toHaveBeenCalledWith(expect.objectContaining({
      worktreeId: WORKTREE_ID,
      prompt: `해시 ${"a".repeat(64)} 워크트리 /tmp/wt-unit-x`,
    }));
    expect(result.structuredContent.steps[0].output).toMatchObject({ sha256: "a".repeat(64), exit_code: 0 });
    expect(calls).toEqual([{ tool: "/api/agent-profiles/agent-q/use", args: {} }]);
  });

  it.each([
    { label: "refused", status: 400, body: { error: "no" }, expected: "failed" },
    { label: "without a verdict", status: 200, body: { delivered: null }, expected: "unknown" },
  ])("stops after a message that is $label", async ({ status, body, expected }) => {
    const calls = stubHost((tool) => tool === "get_card"
      ? cardAt(5)
      : Response.json(body, { status }));
    const runtime = makeRuntime({
      db: {
        getSession: vi.fn(async () => ({ agent_id: "agent-q", status: "running" })),
        getSessionOwnerNode: vi.fn(async () => ({ node_id: "node-b" })),
      },
    });
    const result = await runSequence(runtime, {
      card_id: "card-1",
      card_version: 5,
      steps: [
        { id: "notify", tool: "send_message_to_session", args: { target_session_id: "target-1", message: "이어서 하라" } },
        { id: "now", tool: "update_card_now", args: { now: "기다림", turn: "outside" } },
      ],
    });
    expect(result.isError).toBe(true);
    expect(result.structuredContent.steps.map((step: any) => step.status)).toEqual([expected, "not_run"]);
    expect(result.structuredContent.retry_steps === undefined).toBe(expected === "unknown");
    expect(calls.map((call) => call.tool)).toEqual(["get_card", "/api/sessions/target-1/intervene"]);
  });

  it("does not run a step tool disabled by the profile", async () => {
    const calls = stubHost(() => cardAt(5));
    const result = await runSequence(makeRuntime(), {
      card_id: "card-1",
      card_version: 5,
      steps: [{ id: "note", tool: "add_card_note", args: { text: "노트" } }],
    }, { principal: { tier: "full", sessionId: "session-1" }, disallowedTools: new Set(["add_card_note"]) });
    expect(result.isError).toBe(true);
    expect(result.structuredContent.steps[0]).toMatchObject({ status: "failed" });
    expect(result.structuredContent.steps[0].error.message).toContain("Tool add_card_note disabled");
    expect(calls.map((call) => call.tool)).toEqual(["get_card"]);
  });

  it("is itself unavailable to a restricted session", async () => {
    const calls = stubHost(() => cardAt(5));
    const result = await runSequence(makeRuntime(), {
      card_id: "card-1",
      card_version: 5,
      steps: [{ id: "note", tool: "add_card_note", args: { text: "노트" } }],
    }, { principal: { tier: "restricted", sessionId: "session-1" }, policy: loadIsolationPolicyFile(POLICY_PATH).policy });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("Tool run_tool_sequence disabled");
    expect(calls).toEqual([]);
  });
});
