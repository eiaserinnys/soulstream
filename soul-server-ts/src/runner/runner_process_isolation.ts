import { join, relative, isAbsolute } from "node:path";

import type { AgentProfile } from "@soulstream/agent-profile-contract";
import type { BackendId } from "../engine/protocol.js";
import type {
  IsolationBackend,
  PreparedIsolationPlan,
} from "../security/session_isolation_contract.js";
import type { Task } from "../task/task_models.js";

import {
  RESTRICTED_ENV_REMOVED_KEYS,
  buildRestrictedSessionEnv,
} from "./session_env.js";
import { SessionIsolationUnavailableError } from "./session_filesystem_errors.js";
import { runnerIsolationIdentityFromConfig, type RunnerIsolationChildConfig } from "./runner_isolation_config.js";
import type { SpawnRunnerProcessInput } from "./runner_process_spawn.js";
import type { TaskRunnerRuntime } from "./task_runner_runtime.js";
import { READKIT_MCP_FLAG, READKIT_RG_FLAG } from "../readkit/launch.js";
import { sanitizeStdioServer } from "../security/restricted_mcp_config.js";

/** 저장된 자식 설정의 격리 정체성을 복구 런타임에 보존한다. */
export function withRecoveredRunnerIsolation(
  runtime: TaskRunnerRuntime,
  isolation: RunnerIsolationChildConfig | undefined,
): TaskRunnerRuntime {
  const identity = runnerIsolationIdentityFromConfig(isolation);
  return identity ? { ...runtime, isolation: identity } : runtime;
}

/**
 * B1·B2가 쓰는 호스트 실행 파일 경로. 모두 절대 경로다.
 * netns helper는 호스트 도구가 아니라 릴리스 스냅샷 산출물이므로 스폰 조립이
 * `snapshotPath` 기준으로 정한다.
 */
export interface IsolationToolPaths {
  bwrap: string;
  pasta: string;
  unshare: string;
  setpriv: string;
  nft: string;
}

/** 자식 설정이 받는 도구 경로. helper는 그 러너의 릴리스 스냅샷 안에 있다. */
export interface IsolationChildToolPaths extends IsolationToolPaths {
  netnsHelper: string;
}

/** 호스트가 이번 러너를 위해 한 번 준비한 결과. 비밀은 `plan.env`에만 있다. */
export interface PreparedRunnerIsolation {
  plan: PreparedIsolationPlan;
  wsl: boolean;
  tools: IsolationToolPaths;
  /** prepare가 실제로 mount한 워크트리 id. 재사용 판정과 같은 수집 함수에서 나온다. */
  attachedWorktreeIds: readonly string[];
}

export interface RunnerIsolationPreparationRequest {
  task: Task;
  agent: AgentProfile;
  backend: BackendId;
}

/**
 * restricted 러너 준비 경로. 이 객체가 팩토리에 주입될 때만
 * `isolationSupported`가 true가 된다.
 */
export interface RunnerIsolationHost {
  prepare(request: RunnerIsolationPreparationRequest): Promise<PreparedRunnerIsolation>;
}

/** restricted 실행을 실제로 지원하는 백엔드만 통과시킨다. */
export function restrictedIsolationBackend(backend: BackendId): IsolationBackend {
  if (backend === "claude" || backend === "codex" || backend === "opencode") {
    return backend;
  }
  throw new SessionIsolationUnavailableError(
    `SESSION_ISOLATION_UNAVAILABLE: backend ${backend} has no isolated runner path`,
  );
}

/** base 환경에서 host full 관리 자격 값을 모은다. 값은 오류 메시지에 넣지 않는다. */
export function fullManagementSecrets(
  baseEnv: Readonly<Record<string, string | undefined>>,
): string[] {
  const secrets: string[] = [];
  for (const key of RESTRICTED_ENV_REMOVED_KEYS) {
    const value = baseEnv[key];
    if (typeof value === "string" && value.length > 0) secrets.push(value);
  }
  return secrets;
}

const MODEL_PRESET_ENV_REFERENCE = /^\$\{([^}\s]+)\}$/;

/**
 * 이 세션 env가 참조하는 이름. 모델 preset(또는 preset이 없으면 프로필 env)의
 * `${VAR}`은 호스트 프로세스가 풀고, 에이전트 프로필 provider의 `api_key_env`는
 * 러너 자식 안에서 읽힌다. 둘 다 그 세션의 restricted 자식 base에 있어야 한다.
 */
export function restrictedSessionEnvKeys(
  task: Pick<Task, "modelPresetBackend" | "modelPresetEnv">,
  agent: Pick<AgentProfile, "env" | "agents_sdk">,
): string[] {
  const keys = new Set<string>();
  const presetEnv = task.modelPresetBackend !== undefined
    ? task.modelPresetEnv
    : agent.env;
  for (const value of Object.values(presetEnv ?? {})) {
    const reference = MODEL_PRESET_ENV_REFERENCE.exec(value);
    if (reference?.[1] !== undefined) keys.add(reference[1]);
  }
  const providerKey = agent.agents_sdk?.provider?.api_key_env;
  if (providerKey !== undefined) keys.add(providerKey);
  return [...keys].sort();
}

/** restricted 러너 자식 프로세스 환경. host full 관리 자격은 여기서 끝난다. */
export function buildRestrictedRunnerChildEnv(input: {
  baseEnv: Readonly<Record<string, string | undefined>>;
  plan: PreparedIsolationPlan;
  wsl: boolean;
  sessionKeys?: readonly string[];
}): NodeJS.ProcessEnv {
  const restrictedCredential = input.plan.env.AUTH_BEARER_TOKEN;
  if (!restrictedCredential) {
    throw new SessionIsolationUnavailableError(
      "SESSION_ISOLATION_UNAVAILABLE: prepared isolation plan is missing its restricted credential",
    );
  }
  return buildRestrictedSessionEnv({
    baseEnv: input.baseEnv,
    sessionKeys: input.sessionKeys ?? [],
    additions: input.plan.env,
    restrictedCredential,
    fullSecrets: fullManagementSecrets(input.baseEnv),
    wsl: input.wsl,
  });
}

/** 부모가 자식에게 넘기는 격리 설정. 비밀값은 담지 않는다. */
export function isolationChildConfigFromPlan(input: {
  plan: PreparedIsolationPlan;
  tools: IsolationChildToolPaths;
  wsl: boolean;
  attachedWorktreeIds: readonly string[];
}): RunnerIsolationChildConfig {
  return {
    spec: input.plan.spec,
    resolvConfPath: input.plan.resolvConfPath,
    wsl: input.wsl,
    tools: input.tools,
    envKeys: Object.keys(input.plan.env).sort(),
    contextNotice: input.plan.contextNotice,
    attachedWorktreeIds: [...new Set(input.attachedWorktreeIds)].sort(),
  };
}

/**
 * restricted 턴의 스폰 입력을 만드는 유일한 조립 경로. full 턴은 받은 입력을
 * 그대로 돌려주고 host를 부르지 않는다. 지원하지 않는 backend는 prepare 전에
 * 거부해 호스트 부수효과를 만들지 않는다.
 */
export async function applyRestrictedRunnerIsolation(
  base: SpawnRunnerProcessInput,
  context: {
    task: Task;
    agent: AgentProfile;
    isolationHost: RunnerIsolationHost | undefined;
  },
): Promise<SpawnRunnerProcessInput> {
  if (context.task.executionSecurity?.tier !== "restricted") return base;
  const { isolationHost } = context;
  if (!isolationHost) {
    throw new SessionIsolationUnavailableError(
      "SESSION_ISOLATION_UNAVAILABLE: restricted execution requires an isolation host",
    );
  }
  const backend = restrictedIsolationBackend(base.backend);
  if (backend === "codex" && base.codexAdapterMode !== "app-server") {
    throw new SessionIsolationUnavailableError(
      "SESSION_ISOLATION_UNAVAILABLE: backend codex has no isolated runner path",
    );
  }
  const prepared = await isolationHost.prepare({
    task: context.task,
    agent: context.agent,
    backend,
  });
  const readkit = base.resolvedMcpServers?.slice().reverse().find((server) => server.name === "readkit"
    && server.type === "stdio" && server.command === process.execPath
    && server.args?.[0] === join(base.snapshotPath, "runner_entry.js")
    && server.args?.[1] === READKIT_MCP_FLAG);
  const rg = readkit?.type === "stdio" && readkit.args?.[2] === READKIT_RG_FLAG ? readkit.args[3] : undefined;
  const paths = readkit ? [base.snapshotPath, ...(rg && isAbsolute(rg) ? [rg] : [])] : [];
  const rebindings = paths.filter((target) => prepared.plan.spec.masks.some((mask) => {
    const path = relative(mask.path, target);
    return mask.kind === "directory" && !path.startsWith("..") && !isAbsolute(path);
  })).map((target) => ({ source: target, destination: target, writable: false }));
  const spec = rebindings.length
    ? { ...prepared.plan.spec, bindings: [...prepared.plan.spec.bindings, ...rebindings] }
    : prepared.plan.spec;
  // 계정 풀은 restricted Claude OAuth에서만 유지한다. 그 경로는 선택 계정의
  // 접근 토큰만 받고 config 디렉터리는 sandbox 설정으로 치환된다. 나머지
  // restricted 경로에서는 풀이 CLAUDE_CONFIG_DIR·토큰을 바꾸지 못하게 끈다.
  const keepClaudeAccountPool = base.backend === "claude"
    && prepared.plan.spec.authKind === "claude-oauth-token"
    && base.claudeAccountPool?.enabled === true;
  return {
    ...base,
    resolvedMcpServers: [...prepared.plan.sanitizedServers,
      ...(readkit?.type === "stdio" ? [sanitizeStdioServer(readkit)] : [])],
    claudeAccountPool: keepClaudeAccountPool ? base.claudeAccountPool : undefined,
    childProcessEnv: buildRestrictedRunnerChildEnv({
      baseEnv: base.childProcessEnv ?? {},
      plan: prepared.plan,
      wsl: prepared.wsl,
      sessionKeys: restrictedSessionEnvKeys(context.task, context.agent),
    }),
    isolation: isolationChildConfigFromPlan({
      plan: { ...prepared.plan, spec },
      tools: {
        ...prepared.tools,
        // 헬퍼는 이 러너가 실제로 실행될 릴리스 스냅샷 안에 있다.
        netnsHelper: join(base.snapshotPath, "session-netns-helper.py"),
      },
      wsl: prepared.wsl,
      attachedWorktreeIds: prepared.attachedWorktreeIds,
    }),
  };
}
