import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { requestContextForPrincipal, withMcpRequestContext } from "../../src/mcp/request_context.js";
import { cardAt, makeRuntime, runSequence, stubHost } from "./tool_sequence_harness.js";

const roots: string[] = [];
const HEAD = "0123456789abcdef0123456789abcdef01234567";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const FAKE_APPROVE = `import os, sys, time
deploy_id = sys.argv[sys.argv.index("--deploy-id") + 1]
open(os.path.join(os.environ["SCRATCH_WORKSPACE_DIR"], "launched-" + deploy_id), "w").close()
if deploy_id == "attribution":
    print(os.environ["HANIEL_REPORTED_BY"])
    sys.exit(0)
if deploy_id == "refuse":
    print("refused")
    sys.exit(3)
if deploy_id == "big":
    print("x" * 60000)
    sys.stderr.write("y" * 60000)
    sys.exit(0)
time.sleep(30)
`;

async function approve(deployId: string, expectHead = HEAD, budgetMs?: number, ownerIsAdmin = true, ownerEmail: string | null = "admin@example.com", extraArgs = {}) {
  const root = mkdtempSync(join(tmpdir(), "tool-sequence-scripts-"));
  roots.push(root);
  const scripts = join(root, "common", "skills", "seal", "scripts");
  mkdirSync(scripts, { recursive: true });
  writeFileSync(join(scripts, "haniel_approve.py"), FAKE_APPROVE);
  const commonFilesDir = join(root, "common");
  const calls = stubHost((tool) => cardAt(tool === "get_card" ? 20 : 21));
  const runtime = makeRuntime({
    taskManager: { listTasks: () => [], getTask: () => ({ resolvedWorkspaceDir: root, profileId: "release-agent" }) },
    getSessionOwnerAdmin: async (id: string) => id === "automated-card-run" && ownerIsAdmin
      ? (ownerEmail === null ? {} : { email: ownerEmail }) : undefined,
    ...(budgetMs === undefined ? {} : { toolSequenceBudgetMs: budgetMs }),
    effectiveEnv: { agentCommonFilesDir: commonFilesDir },
  });
  const result = await withMcpRequestContext(
    requestContextForPrincipal({ tier: "full", sessionId: "automated-card-run" }, undefined),
    () => runSequence(runtime, {
    card_id: "card-1",
    card_version: 20,
    steps: [
      { id: "approve", tool: "haniel_approve", args: { deploy_id: deployId, expect_head: expectHead, pr_repo: "owner/repo", pr: 7, ...extraArgs } },
      { id: "now", tool: "update_card_now", args: { now: "배포 중", turn: "outside" } },
    ],
  }));
  return { result, calls, launched: existsSync(join(root, `launched-${deployId}`)) };
}

const statuses = (result: Record<string, any>) => result.structuredContent.steps.map((step: any) => step.status);

describe("run_tool_sequence script steps", () => {
  it("passes verified attribution to the approval wrapper", async () => {
    vi.stubEnv("HANIEL_REPORTED_BY", '{"person":"inherited"}');
    const { result } = await approve("attribution");
    expect(statuses(result)).toEqual(["ok", "ok"]);
    expect(JSON.parse(result.structuredContent.steps[0].output.stdout)).toEqual({
      agent: "release-agent",
      session: "automated-card-run",
      person: "admin@example.com",
    });
  });

  it("keeps approval working with an older orchestrator response", async () => {
    const { result } = await approve("attribution", HEAD, undefined, true, null);
    expect(statuses(result)).toEqual(["ok", "ok"]);
    expect(JSON.parse(result.structuredContent.steps[0].output.stdout)).toEqual({
      agent: "release-agent",
      session: "automated-card-run",
    });
  });
  it("rejects caller-supplied attribution before launching the wrapper", async () => {
    const { result, launched } = await approve("attribution", HEAD, undefined, true, null, {
      reported_by: { person: "unverified" },
    });
    expect(result.structuredContent.code).toBe("SEQUENCE_INVALID");
    expect(launched).toBe(false);
  });

  it("denies a member card run before executing the script or reading the card", async () => {
    const { result, calls, launched } = await approve("big", HEAD, undefined, false);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("Admin session required");
    expect(launched).toBe(false);
    expect(calls).toEqual([]);
  });

  it("keeps the first and last lines of a long seal failure", async () => {
    const root = mkdtempSync(join(tmpdir(), "tool-sequence-seal-"));
    roots.push(root);
    const scripts = join(root, "common", "skills", "seal", "scripts");
    const spec = join(root, ".local", "tmp", "card1", "unit", "spec.yaml");
    mkdirSync(scripts, { recursive: true });
    mkdirSync(join(root, ".projects"), { recursive: true });
    mkdirSync(join(root, ".local", "tmp", "card1", "unit"), { recursive: true });
    writeFileSync(spec, "spec");
    writeFileSync(join(scripts, "seal.py"), `import sys\nfor i in range(7):\n    print("빠진 검사: " + str(i) + " " + "x" * 220)\nprint("마지막 오류")\nsys.exit(1)\n`);
    const runtime = makeRuntime({
      taskManager: { listTasks: () => [], getTask: () => ({ resolvedWorkspaceDir: root }) },
      effectiveEnv: { agentCommonFilesDir: join(root, "common") },
    });
    const result = await runSequence(runtime, { steps: [{ id: "seal", tool: "seal_spec", args: { spec } }] });
    const error = result.structuredContent.steps[0].error;
    expect(error.message).toContain("빠진 검사: 0 " + "x".repeat(220));
    expect(error.message).toContain("마지막 오류");
  });

  it("fails on a normal refusal exit and leaves later steps unrun", async () => {
    const { result, calls } = await approve("refuse");
    expect(statuses(result)).toEqual(["failed", "not_run"]);
    expect(result.structuredContent.steps[0].error.message).toContain("refused");
    expect(calls.map((call) => call.tool)).toEqual(["get_card"]);
  });

  it("rejects a short SHA before launching the script", async () => {
    const { result, calls, launched } = await approve("refuse", "abc1234");
    expect(result.structuredContent.code).toBe("SEQUENCE_INVALID");
    expect(launched).toBe(false);
    expect(calls).toEqual([]);
  });

  it("accepts a zero exit after more than 16KB of output", async () => {
    const { result } = await approve("big");
    expect(statuses(result)).toEqual(["ok", "ok"]);
    expect(result.isError).not.toBe(true);
  });

  it("reports a timed-out approval as unknown without retry steps", async () => {
    const { result, calls } = await approve("slow", HEAD, 1500);
    expect(statuses(result)).toEqual(["unknown", "not_run"]);
    expect(result.isError).toBe(true);
    expect(result.structuredContent.retry_steps).toBeUndefined();
    expect(calls.map((call) => call.tool)).toEqual(["get_card"]);
  });
});
