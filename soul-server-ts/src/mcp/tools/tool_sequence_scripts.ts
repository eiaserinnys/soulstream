import { existsSync, realpathSync } from "node:fs";
import { isAbsolute, join, sep } from "node:path";

import { AGENT_COMMON_FILES_DIR_ENV, withScratchWorkspaceEnv } from "../../engine/scratch_workspace_env.js";
import type { McpRuntime } from "../runtime.js";
import { runSequenceScript, type ScriptRun } from "./tool_sequence_process.js";
import type { StepOutcome } from "./tool_sequence_result.js";

export const SCRIPT_STEP_TOOLS = ["seal_spec", "haniel_approve"] as const;
export type ScriptStepTool = (typeof SCRIPT_STEP_TOOLS)[number];

type FieldCheck = (value: unknown) => string | undefined;

interface ScriptStep {
  script: string;
  timeoutMs: number;
  interrupted: "failed" | "unknown";
  fields: Record<string, FieldCheck>;
  argv: (args: Record<string, unknown>) => string[];
}

const SCRIPT_STEPS: Record<ScriptStepTool, ScriptStep> = {
  seal_spec: {
    script: "seal.py",
    timeoutMs: 150_000,
    interrupted: "failed",
    fields: { spec: (value) => (locateSpec(value) ? undefined : "spec은 <뿌리>/.local/tmp/card<번호>/<단위>/spec.yaml의 절대 경로이고 <뿌리>/.projects가 있어야 합니다") },
    argv: (args) => ["spec", "--spec", locateSpec(args.spec)!],
  },
  haniel_approve: {
    script: "haniel_approve.py",
    timeoutMs: 120_000,
    interrupted: "unknown",
    fields: {
      deploy_id: matching("deploy_id", /^[A-Za-z0-9._:-]{1,128}$/),
      expect_head: matching("expect_head", /^[0-9a-f]{40}$/),
      pr_repo: matching("pr_repo", /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/),
      pr: (value) => (Number.isSafeInteger(value) && (value as number) > 0 ? undefined : "pr은 양의 정수입니다"),
    },
    argv: (args) => [
      "--deploy-id", String(args.deploy_id), "--expect-head", String(args.expect_head),
      "--pr-repo", String(args.pr_repo), "--pr", String(args.pr),
    ],
  },
};

export function isScriptStepTool(tool: string): tool is ScriptStepTool {
  return (SCRIPT_STEP_TOOLS as readonly string[]).includes(tool);
}

export function scriptArgIssues(
  tool: ScriptStepTool,
  args: Record<string, unknown>,
  isPending: (value: unknown) => boolean = () => false,
): string[] {
  const { fields } = SCRIPT_STEPS[tool];
  const unknown = Object.keys(args).filter((key) => !Object.hasOwn(fields, key)).map((key) => `${tool}은 ${key}를 받지 않습니다`);
  const invalid = Object.entries(fields).flatMap(([key, check]) => {
    if (args[key] === undefined) return [`${tool}에는 ${key}가 필요합니다`];
    const issue = isPending(args[key]) ? undefined : check(args[key]);
    return issue ? [issue] : [];
  });
  return [...unknown, ...invalid];
}

export async function runScriptStep(
  runtime: McpRuntime,
  tool: ScriptStepTool,
  args: Record<string, unknown>,
  context: { callerSessionId: string | undefined; hanielOwnerEmail?: string; remainingMs: number; signal: AbortSignal },
): Promise<StepOutcome> {
  const step = SCRIPT_STEPS[tool];
  const issues = scriptArgIssues(tool, args);
  if (issues.length > 0) return failed("SCRIPT_ARGS_INVALID", issues.join("; "));
  const task = context.callerSessionId ? runtime.taskManager.getTask(context.callerSessionId) : undefined;
  const workspaceDir = task?.resolvedWorkspaceDir ?? task?.runner?.engine.workspaceDir;
  if (!workspaceDir) return failed("SCRIPT_UNAVAILABLE", "호출 세션의 작업 폴더를 알 수 없어 스크립트를 띄우지 않았습니다");
  const env = withScratchWorkspaceEnv(processEnvironment(), {
    workspaceDir,
    agentId: task?.profileId,
    agentCommonFilesDir: runtime.effectiveEnv?.agentCommonFilesDir,
  });
  const commonFilesDir = env[AGENT_COMMON_FILES_DIR_ENV];
  if (!commonFilesDir) return failed("SCRIPT_UNAVAILABLE", `${AGENT_COMMON_FILES_DIR_ENV}가 없어 스크립트를 띄우지 않았습니다`);
  for (const name of Object.keys(env)) {
    if (name.toUpperCase() === "HANIEL_REPORTED_BY") delete env[name];
  }
  if (tool === "haniel_approve") {
    const reportedBy = {
      agent: attributionValue(task?.profileId),
      session: attributionValue(context.callerSessionId),
      person: attributionValue(context.hanielOwnerEmail),
    };
    env.HANIEL_REPORTED_BY = JSON.stringify(reportedBy);
  }
  const run = await runSequenceScript(
    [join(commonFilesDir, "skills", "seal", "scripts", step.script), ...step.argv(args)],
    { cwd: workspaceDir, env, timeoutMs: Math.min(step.timeoutMs, context.remainingMs), signal: context.signal },
  );
  return scriptOutcome(tool, step, run);
}

function attributionValue(value: string | undefined): string | undefined {
  return value ? Array.from(value).slice(0, 256).join("") : undefined;
}

function scriptOutcome(tool: ScriptStepTool, step: ScriptStep, run: ScriptRun): StepOutcome {
  if (run.spawnError !== undefined) return failed("SCRIPT_UNAVAILABLE", run.spawnError);
  const output = { exit_code: run.code, stdout: run.stdout };
  if (run.interrupted || run.signal !== null) {
    return {
      status: step.interrupted,
      output,
      error: { code: "SCRIPT_INTERRUPTED", message: `${step.script}가 끝나기 전에 끊겼습니다${run.signal ? ` (${run.signal})` : ""}` },
    };
  }
  if (run.code !== 0) {
    const detail = failureDetail([run.stdout, run.stderr].map((text) => text.trim()).filter(Boolean).join("\n"));
    return {
      status: "failed",
      output: { ...output, stderr: run.stderr },
      error: { code: "SCRIPT_EXIT_NONZERO", message: `${step.script} 종료 ${run.code}: ${detail}` },
    };
  }
  if (tool !== "seal_spec") return { status: "ok", output };
  const sha256 = /^sha256 ([0-9a-f]{64})\r?\n/.exec(run.stdout)?.[1];
  return sha256
    ? { status: "ok", output: { sha256, ...output } }
    : { status: "failed", output, error: { code: "SEAL_OUTPUT_INVALID", message: "첫 줄에 sha256이 없습니다" } };
}

function failureDetail(text: string): string {
  return text.length <= 1500 ? text : `${text.slice(0, 1000)}\n…\n${text.slice(-400)}`;
}

function locateSpec(value: unknown): string | undefined {
  if (typeof value !== "string" || !isAbsolute(value)) return undefined;
  let real: string;
  try {
    real = realpathSync(value);
  } catch {
    return undefined;
  }
  const parts = real.split(sep);
  const [local, tmp, card, , file] = parts.slice(-5);
  if (local !== ".local" || tmp !== "tmp" || !/^card\d+$/.test(card ?? "") || file !== "spec.yaml") return undefined;
  return existsSync(join(parts.slice(0, -5).join(sep) || sep, ".projects")) ? real : undefined;
}

function matching(name: string, pattern: RegExp): FieldCheck {
  return (value) => (typeof value === "string" && pattern.test(value) ? undefined : `${name}는 ${pattern.source} 꼴입니다`);
}

function processEnvironment(): Record<string, string> {
  return Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
}

function failed(code: string, message: string): StepOutcome {
  return { status: "failed", error: { code, message } };
}
