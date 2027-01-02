import { withoutHanielEnvironment } from "../engine/agent_environment.js";
import type { EffectiveWorkerEnv } from "./worker_runtime_config_merge.js";

type WorkerProcessEnvSource = Pick<
  EffectiveWorkerEnv,
  "agentCommonFilesDir" | "ATOM_SERVER_URL" | "SESSION_ISOLATION_TEST_DATABASE_URL"
>;

type RunnerChildEnvSource = Pick<EffectiveWorkerEnv, "LOG_LEVEL" | "CODEX_API_KEY">;

function isNonBlank(value: string | undefined): value is string {
  return value !== undefined && value.trim().length > 0;
}

export function buildWorkerProcessEnv(
  env: WorkerProcessEnvSource,
  rawEnv: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const out = withoutHanielEnvironment(rawEnv);
  setOrDelete(out, "AGENT_COMMON_FILES_DIR", env.agentCommonFilesDir);
  setOrDelete(out, "ATOM_SERVER_URL", env.ATOM_SERVER_URL);
  setOrDelete(out, "SESSION_ISOLATION_TEST_DATABASE_URL", env.SESSION_ISOLATION_TEST_DATABASE_URL);
  return out;
}

export function buildRunnerChildProcessEnv(
  base: NodeJS.ProcessEnv,
  env: RunnerChildEnvSource,
): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {
    ...base,
    LOG_LEVEL: env.LOG_LEVEL,
    PLAYWRIGHT_SKIP_BROWSER_GC: "1",
  };
  setOrDelete(out, "CODEX_API_KEY", env.CODEX_API_KEY);
  return out;
}

function setOrDelete(
  out: NodeJS.ProcessEnv,
  key: string,
  value: string | undefined,
): void {
  if (isNonBlank(value)) out[key] = value;
  else delete out[key];
}
