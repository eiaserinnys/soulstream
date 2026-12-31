import { isSoulstreamInternalMcpServer } from "../engine/soulstream_internal_mcp.js";
import { defaultIsolationToolchainProbe, isolationUserNamespaceFailures } from "../runner/session_isolation_preflight.js";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

import type { AgentRegistry } from "../agent_registry.js";
import type { EffectiveWorkerEnv } from "./worker_runtime_config_merge.js";
import type { CodexCliPathResolution } from "@soulstream/executable-path";
import { createLogger } from "../logger.js";
import { localInternalMcpUrl } from "../mcp/endpoint_paths.js";
import type { McpConfigService } from "../mcp_config_service.js";
import { IsolationAuthUnavailableError, SessionIsolationUnavailableError } from "../runner/session_filesystem_errors.js";
import { prepareIsolationPlan } from "../runner/session_filesystem_plan.js";
import {
  createDefaultRunCommand,
  createIsolationHostPorts,
  type IsolationHostRunCommand,
} from "../runner/session_isolation_host_ports.js";
import { createCachedCodexVersionCommand, type CodexVersionCommand, verifyCodexGrant } from "../runner/session_isolation_host_ports_auth.js";
import { runnerProcessPaths } from "../runner/runner_process_paths.js";
import {
  restrictedIsolationBackend,
  type IsolationToolPaths,
  type PreparedRunnerIsolation,
  type RunnerIsolationHost,
  type RunnerIsolationPreparationRequest,
} from "../runner/runner_process_isolation.js";
import {
  executionPolicyDigest,
  type IsolationMask,
  type IsolationPreparationInput,
  type RegisteredRepository,
  type WorktreeAttachment,
} from "../security/session_isolation_contract.js";
import {
  createSessionIsolationRuntime,
  sessionIsolationSettingsFromEnv,
  type SessionIsolationRuntime,
} from "../security/session_isolation_runtime.js";
import type { SessionIsolationCentralDocument } from "../security/session_isolation_central_source.js";
import type { WorktreeService } from "../worktree/worktree_service.js";

export interface SessionIsolationCompositionDeps {
  env: EffectiveWorkerEnv;
  worktreeService?: Pick<
    WorktreeService,
    "listSessionAttachments" | "listRepositoryIds"
  > | undefined;
  mcpConfigService: Pick<McpConfigService, "resolveMcpProfile">;
  centralDocument: () => SessionIsolationCentralDocument | null;
  codexCliPath?: CodexCliPathResolution | undefined;
  /** 프로필 workspace_dir을 `.env` 가림 탐색 뿌리로 싣는다. */
  agentRegistry?: Pick<AgentRegistry, "list"> | undefined;
  /** 시험 주입용: restricted Codex 인증 확인의 호스트 사실. */
  codexAuthProbe?: {
    homeDirectory?: string;
    uid?: number;
    runCommand?: IsolationHostRunCommand;
    platform?: NodeJS.Platform;
  };
}

export interface SessionIsolationComposition {
  /** restricted 판정과 정책 digest의 유일한 원천. */
  runtime: SessionIsolationRuntime;
  sandboxReady(): boolean;
  /** restricted 러너 준비 경로. 팩토리에 주입될 때만 isolationSupported가 true가 된다. */
  host: RunnerIsolationHost;
  /**
   * 이 세션이 실제로 mount하는 worktree id 전체(소유+부착). prepare의 mount
   * 집합과 같은 수집 함수를 쓰므로 재사용 판정과 child config가 어긋나지 않는다.
   */
  worktreeAttachmentIds(
    sessionId: string,
    taskWorktreeId: string | undefined,
  ): Promise<readonly string[]>;
  /** restricted Codex 인증 재료가 실제로 성립하는지 확인한다. */
  verifyRestrictedCodexAuth(): Promise<boolean>;
}

/**
 * 격리 조립은 이 함수 한 곳에서만 한다. `SESSION_ISOLATION_MODE=off`면
 * undefined이고, 이때 판정 호출과 정책 파일 읽기는 0회다.
 */
export function composeSessionIsolation(
  deps: SessionIsolationCompositionDeps,
): SessionIsolationComposition | undefined {
  const { env } = deps;
  if (env.SESSION_ISOLATION_MODE === "off") return undefined;
  const runtime = createSessionIsolationRuntime({
    nodeId: env.SOULSTREAM_NODE_ID,
    settings: sessionIsolationSettingsFromEnv(env),
    centralDocument: deps.centralDocument,
  });
  const cachedCodexVersionCommand = createCachedCodexVersionCommand((command, args, options) => createDefaultRunCommand()(command, args, options));
  return {
    runtime,
    host: createRunnerIsolationHost(deps, runtime),
    sandboxReady() {
      if (process.platform !== "linux" || !env.SOUL_RUNNER_STATE_DIR) return false;
      const { bwrap, pasta, unshare, setpriv, nft } = runtime.tools;
      return isolationUserNamespaceFailures().length === 0 && [bwrap, pasta, unshare, setpriv, nft].every(
        path => typeof path === "string" && isAbsolute(path) && defaultIsolationToolchainProbe.isExecutableFile(path),
      );
    },
    worktreeAttachmentIds: async (sessionId, taskWorktreeId) => (await collectSessionWorktrees({
      worktreeService: deps.worktreeService,
      actorSessionId: sessionId,
      taskWorktreeId,
    })).worktreeIds,
    verifyRestrictedCodexAuth: async () => await verifyRestrictedCodexAuth(deps, runtime, cachedCodexVersionCommand),
  };
}

async function verifyRestrictedCodexAuth(
  deps: SessionIsolationCompositionDeps,
  runtime: SessionIsolationRuntime,
  defaultRunCommand: CodexVersionCommand,
): Promise<boolean> {
  const probe = deps.codexAuthProbe ?? {};
  if ((probe.platform ?? process.platform) === "win32") return true;
  try {
    const homeDirectory = probe.homeDirectory ?? homedir();
    const preparation = runtime.classifyAuth({ backend: "codex", homeDirectory });
    await verifyCodexGrant({
      canonicalCodexDirectory: preparation.kind === "codex-grant" ? preparation.canonicalCodexDirectory : undefined,
      homeDirectory,
      uid: probe.uid ?? posixUid(),
      codexExecutable: await resolveCodexExecutable(deps.codexCliPath?.path),
      runCommand: probe.runCommand ?? defaultRunCommand,
    });
    return true;
  } catch (error) {
    if (error instanceof IsolationAuthUnavailableError || error instanceof SessionIsolationUnavailableError) return false;
    throw error;
  }
}

function createRunnerIsolationHost(
  deps: SessionIsolationCompositionDeps,
  runtime: SessionIsolationRuntime,
): RunnerIsolationHost {
  // `.env` 가림 탐색 비용은 격리 준비에서만 쓰는 로그라 별도 인스턴스를 둔다.
  const scanLogger = createLogger(deps.env.LOG_LEVEL);
  return {
    prepare: async (request) =>
      await prepareRunnerIsolation(deps, runtime, request, scanLogger),
  };
}

type EnvMaskScanLogger = Pick<ReturnType<typeof createLogger>, "info">;

/**
 * restricted 턴 하나의 러너 준비. B2(`prepareIsolationPlan`)는 이 턴에 한 번만
 * 부르고, 세션 범위 부수효과는 B3a 포트가 전담한다.
 */
async function prepareRunnerIsolation(
  deps: SessionIsolationCompositionDeps,
  runtime: SessionIsolationRuntime,
  request: RunnerIsolationPreparationRequest,
  scanLogger: EnvMaskScanLogger,
): Promise<PreparedRunnerIsolation> {
  const { env } = deps;
  const decision = request.task.executionSecurity;
  if (!decision || decision.tier !== "restricted") {
    throw new SessionIsolationUnavailableError(
      "SESSION_ISOLATION_UNAVAILABLE: isolation host is used only for restricted turns",
    );
  }
  const backend = restrictedIsolationBackend(request.backend);
  const stateDirectory = env.SOUL_RUNNER_STATE_DIR;
  if (!stateDirectory) {
    throw new SessionIsolationUnavailableError(
      "SESSION_ISOLATION_UNAVAILABLE: SOUL_RUNNER_STATE_DIR is required for restricted runners",
    );
  }
  const tools = isolationTools(runtime);
  const homeDirectory = homedir();
  const uid = posixUid();
  const loaded = runtime.policySource.get();
  const actualInternalMcpUrl = localInternalMcpUrl(env.MCP_INTERNAL_PORT, env.MCP_PATH);
  const codexExecutable = await resolveCodexExecutable(deps.codexCliPath?.path);
  if (backend === "codex" && !codexExecutable) {
    throw new SessionIsolationUnavailableError(
      "SESSION_ISOLATION_UNAVAILABLE: restricted Codex requires its executable path",
    );
  }
  const ports = createIsolationHostPorts({
    sessionId: decision.sessionId,
    nonAdmin: decision.reason === "effective-permission",
    nodeId: env.SOULSTREAM_NODE_ID,
    hostBearerToken: env.AUTH_BEARER_TOKEN,
    actualInternalMcpUrl,
    homeDirectory,
    uid,
    agentCommonFilesDirectory: env.agentCommonFilesDir ?? null,
    // dotenv가 읽는 디렉터리는 프로세스 cwd다(main.ts의 상대 경로 계약).
    serviceEnvironmentDirectory: process.cwd(),
    codexExecutable,
  });
  const worktrees = await collectWorktreeFacts({
    worktreeService: deps.worktreeService,
    projectsRoot: env.WORKTREE_PROJECTS_ROOT,
    actorSessionId: decision.sessionId,
    taskWorktreeId: request.task.worktreeId,
    resolveCommonDir: async (repositoryPath) => await ports.resolveGitCommonDir(repositoryPath),
  });
  // 프로필 workspace_dir은 이름 규칙 없이 그대로 스캔 뿌리가 된다. 절대 경로가
  // 아닌 값은 싣지 않는다.
  const agentWorkspaceDirs = (deps.agentRegistry?.list() ?? [])
    .map((profile) => profile.workspace_dir)
    .filter((workspaceDir) => isAbsolute(workspaceDir));
  const input: IsolationPreparationInput = {
    decision,
    backend,
    workspaceDir: request.agent.workspace_dir,
    sessionDirectory: sessionDirectoryFor(stateDirectory, decision.sessionId),
    // 워크트리 턴이면 agent는 워크트리 경로로 치환돼 있다. B2의 host 검사는
    // 치환 전 프로필 경로를 기준으로 한다.
    hostWorkspaceRoot: request.task.profileWorkspaceDir ?? request.agent.workspace_dir,
    // attachment materializer와 같은 해석(상대 경로는 서비스 cwd 기준)이다.
    incomingRoot: resolve(env.INCOMING_FILE_DIR),
    ...(typeof env.AGENT_PROFILE_CACHE_PATH === "string" && env.AGENT_PROFILE_CACHE_PATH.length > 0
      ? {
          workerRuntimeConfigDirectory: join(
            dirname(resolve(env.AGENT_PROFILE_CACHE_PATH)),
            "worker-runtime-config",
          ),
        }
      : {}),
    homeDirectory,
    uid,
    policy: loaded.policy,
    policyDigest: executionPolicyDigest(loaded.digest, decision),
    resolvedServers: (deps.mcpConfigService.resolveMcpProfile(request.agent, decision.reason === "effective-permission")?.mcp_servers ?? [])
      .filter(server => !request.task.summaryRun || isSoulstreamInternalMcpServer(server)),
    actualInternalMcpUrl,
    ownedWorktrees: worktrees.owned,
    attachedWorktrees: worktrees.attached,
    registeredRepositories: worktrees.repositories,
    authPreparation: runtime.classifyAuth({
      backend,
      // 실제 턴 환경과 같은 규칙: 해석된 프리셋이 있으면 그 env만 본다.
      presetEnv: request.task.modelPresetBackend !== undefined
        ? (request.task.modelPresetEnv ?? {})
        : (request.agent.env ?? null),
      homeDirectory,
    }),
    ...(runtime.settings.claudeAccountsDir !== null
      ? { claudeAccountsDir: runtime.settings.claudeAccountsDir }
      : {}),
    ...(decision.reason !== "effective-permission" && runtime.settings.testDatabaseUrl !== null
      ? { testDatabaseUrl: runtime.settings.testDatabaseUrl }
      : {}),
    scratchWorkspaceDir: request.agent.workspace_dir,
    ...(env.WORKTREE_PROJECTS_ROOT ? { projectsRoot: env.WORKTREE_PROJECTS_ROOT } : {}),
    ...(agentWorkspaceDirs.length > 0 ? { agentWorkspaceDirs } : {}),
  };
  const plan = await prepareIsolationPlan(input, ports, {
    logEnvMaskScan: (scan) => scanLogger.info({ ...scan }, "restricted .env mask scan"),
  });
  if (backend === "codex" && codexExecutable) {
    assertCodexExecutableOutsideMasks(
      codexExecutable,
      deps.codexCliPath?.path ?? codexExecutable,
      plan.spec.masks,
    );
  }
  return {
    plan,
    wsl: await ports.detectWsl(),
    tools,
    attachedWorktreeIds: worktrees.worktreeIds,
  };
}

function isolationTools(runtime: SessionIsolationRuntime): IsolationToolPaths {
  const { bwrap, pasta, unshare, setpriv, nft } = runtime.tools;
  if (!pasta) {
    throw new SessionIsolationUnavailableError(
      "SESSION_ISOLATION_UNAVAILABLE: SESSION_ISOLATION_PASTA_PATH is required for restricted execution",
    );
  }
  return { bwrap, pasta, unshare, setpriv, nft };
}

function posixUid(): number {
  const getuid = process.getuid;
  if (typeof getuid !== "function") {
    throw new SessionIsolationUnavailableError(
      "SESSION_ISOLATION_UNAVAILABLE: restricted execution requires a POSIX uid",
    );
  }
  return getuid.call(process);
}

function sessionDirectoryFor(stateDirectory: string, sessionId: string): string {
  try {
    return runnerProcessPaths(stateDirectory, sessionId).sessionDirectory;
  } catch (error) {
    throw new SessionIsolationUnavailableError(
      "SESSION_ISOLATION_UNAVAILABLE: runner session directory is unavailable",
      error,
    );
  }
}

async function resolveCodexExecutable(path: string | undefined): Promise<string | null> {
  if (!path) return null;
  try {
    return await realpath(path);
  } catch {
    return null;
  }
}

/** 마스크 안의 실행 파일은 restricted 자식이 실행할 수 없다. */
function assertCodexExecutableOutsideMasks(
  executable: string,
  literalPath: string,
  masks: readonly IsolationMask[],
): void {
  for (const mask of masks) {
    for (const candidate of executable === literalPath
      ? [executable]
      : [executable, literalPath]) {
      const inside = mask.kind === "directory"
        ? candidate === mask.path || candidate.startsWith(`${mask.path}/`)
        : candidate === mask.path;
      if (inside) {
        throw new SessionIsolationUnavailableError(
          "SESSION_ISOLATION_UNAVAILABLE: the Codex executable lives inside a masked path",
        );
      }
    }
  }
}

interface SessionWorktreeRow {
  worktreeId: string | null;
  repoId: string;
  path: string;
  discoveryKind: string | null;
  dbState: string | null;
  ownerKind: string | null;
  ownerId: string | null;
  activeSessionId: string | null;
}

interface EligibleWorktree {
  worktreeId: string;
  repoId: string;
  path: string;
}

interface SessionWorktrees {
  owned: EligibleWorktree[];
  attached: EligibleWorktree[];
  /** 소유와 부착을 합친 실제 mount 집합. 정렬·중복 제거. */
  worktreeIds: readonly string[];
}

interface WorktreeFacts {
  owned: WorktreeAttachment[];
  attached: WorktreeAttachment[];
  repositories: RegisteredRepository[];
  worktreeIds: readonly string[];
}

/**
 * 이 세션이 소유하거나 붙은 worktree만 고른다. `listSessionAttachments`는
 * 세션 관련 레코드 행만 돌려주므로 필드 타입을 여기서 좁힌다.
 * 턴 게이트와 prepare가 이 함수 하나를 공유한다.
 */
async function collectSessionWorktrees(args: {
  worktreeService: Pick<WorktreeService, "listSessionAttachments"> | undefined;
  actorSessionId: string;
  taskWorktreeId: string | undefined;
}): Promise<SessionWorktrees> {
  if (!args.taskWorktreeId) return { owned: [], attached: [], worktreeIds: [] };
  if (!args.worktreeService) {
    throw new SessionIsolationUnavailableError(
      "SESSION_ISOLATION_UNAVAILABLE: this turn runs in a worktree but the worktree service is unavailable",
    );
  }
  let rows: Array<Record<string, unknown>>;
  try {
    rows = await args.worktreeService.listSessionAttachments({
      actorSessionId: args.actorSessionId,
      taskWorktreeId: args.taskWorktreeId,
    });
  } catch (error) {
    throw new SessionIsolationUnavailableError(
      "SESSION_ISOLATION_UNAVAILABLE: worktree inventory failed",
      error,
    );
  }
  const owned: EligibleWorktree[] = [];
  const attached: EligibleWorktree[] = [];
  for (const raw of rows) {
    const row = readWorktreeRow(raw);
    if (!row) continue;
    const worktree = eligibleWorktree(row);
    if (!worktree) continue;
    if (row.ownerKind === "session" && row.ownerId === args.actorSessionId) {
      owned.push(worktree);
      continue;
    }
    if (
      row.activeSessionId === args.actorSessionId
      || worktree.worktreeId === args.taskWorktreeId
    ) {
      attached.push(worktree);
    }
  }
  if (
    args.taskWorktreeId !== undefined
    && ![...owned, ...attached].some((worktree) => worktree.worktreeId === args.taskWorktreeId)
  ) {
    throw new SessionIsolationUnavailableError(
      "SESSION_ISOLATION_UNAVAILABLE: this turn's worktree is not usable by the session",
    );
  }
  const worktreeIds = [...new Set([...owned, ...attached].map((worktree) => worktree.worktreeId))]
    .sort();
  return { owned, attached, worktreeIds };
}

/**
 * 격리 계획 입력의 worktree 사실. 등록 리포는 부착 여부와 무관하게 이 노드가
 * 아는 전부를 넘겨, 같은 턴에 만든 새 워크트리도 바로 커밋할 수 있게 한다.
 */
async function collectWorktreeFacts(args: {
  worktreeService: Pick<
    WorktreeService,
    "listSessionAttachments" | "listRepositoryIds"
  > | undefined;
  projectsRoot: string | undefined;
  actorSessionId: string;
  taskWorktreeId: string | undefined;
  resolveCommonDir(repositoryPath: string): Promise<string>;
}): Promise<WorktreeFacts> {
  const worktrees = await collectSessionWorktrees(args);
  const repoIds = args.worktreeService
    ? [...args.worktreeService.listRepositoryIds()].sort()
    : [];
  if (worktrees.worktreeIds.length === 0 && repoIds.length === 0) {
    return { owned: [], attached: [], repositories: [], worktreeIds: [] };
  }
  const projectsRoot = args.projectsRoot;
  if (!projectsRoot) {
    throw new SessionIsolationUnavailableError(
      "SESSION_ISOLATION_UNAVAILABLE: WORKTREE_PROJECTS_ROOT is required for worktree attachments",
    );
  }
  const commonDirectories = new Map<string, string>();
  const repositories: RegisteredRepository[] = [];
  for (const repoId of repoIds) {
    // B2가 등록 리포 경로로 resolve하는 값과 같은 입력에서 받는다.
    const repositoryPath = join(projectsRoot, repoId);
    const canonicalPath = await realpath(repositoryPath).catch(() => repositoryPath);
    commonDirectories.set(repoId, await args.resolveCommonDir(canonicalPath));
    repositories.push({ repoId, canonicalPath });
  }
  return {
    owned: worktrees.owned.map((worktree) => toAttachment(worktree, commonDirectories)),
    attached: worktrees.attached.map((worktree) => toAttachment(worktree, commonDirectories)),
    repositories,
    worktreeIds: worktrees.worktreeIds,
  };
}

function readWorktreeRow(row: Record<string, unknown>): SessionWorktreeRow | null {
  if (typeof row.repoId !== "string" || typeof row.path !== "string") return null;
  return {
    worktreeId: typeof row.worktreeId === "string" ? row.worktreeId : null,
    repoId: row.repoId,
    path: row.path,
    discoveryKind: typeof row.discoveryKind === "string" ? row.discoveryKind : null,
    dbState: typeof row.dbState === "string" ? row.dbState : null,
    ownerKind: typeof row.ownerKind === "string" ? row.ownerKind : null,
    ownerId: typeof row.ownerId === "string" ? row.ownerId : null,
    activeSessionId: typeof row.activeSessionId === "string" ? row.activeSessionId : null,
  };
}

function eligibleWorktree(row: SessionWorktreeRow): EligibleWorktree | null {
  if (row.worktreeId === null) return null;
  if (row.dbState !== "ready") return null;
  if (row.discoveryKind === "managed_missing") return null;
  return { worktreeId: row.worktreeId, repoId: row.repoId, path: row.path };
}

function toAttachment(
  worktree: EligibleWorktree,
  commonDirectories: ReadonlyMap<string, string>,
): WorktreeAttachment {
  const commonDir = commonDirectories.get(worktree.repoId);
  if (!commonDir) {
    throw new SessionIsolationUnavailableError(
      "SESSION_ISOLATION_UNAVAILABLE: git common directory is unresolved",
    );
  }
  return {
    id: worktree.worktreeId,
    canonicalPath: worktree.path,
    repoId: worktree.repoId,
    commonDir,
  };
}
