import { isSoulstreamInternalMcpServer } from "./soulstream_internal_mcp.js";
import type {
  Options as ClaudeSdkOptions,
  Query,
  SpawnedProcess,
} from "@anthropic-ai/claude-agent-sdk";
import type { Logger } from "pino";

import { normalizeMcpToolRule } from "../security/host_access.js";
import type { RunnerIsolationChildConfig } from "../runner/runner_isolation_config.js";
import type { ClaudeRunOptions } from "./claude_adapter.js";
import type { ClaudeClientEvent } from "./claude_client_event.js";
import type { EventQueue } from "./claude_sdk_event_queue.js";
import type { ClaudeSdkEventMapper } from "./claude_sdk_event_mapper.js";
import { buildClaudeSdkHooks } from "./claude_sdk_hooks.js";
import { externalizeClaudeMcpConfig } from "./claude_mcp_config_file.js";
import { buildMcpOptions } from "./claude_sdk_mcp_options.js";
import { makeCacheableSystemPrompt } from "./claude_sdk_prompt.js";
import type { ClaudeRuntimeState } from "./claude_sdk_runtime_state.js";
import type { ClaudeSdkToolPermissionController } from "./claude_sdk_tool_permissions.js";
import type { InternalMcpTarget } from "./internal_mcp_readiness.js";
import { isolationError, launchIsolatedChild } from "./isolated_session_launch.js";
import { spawnClaudeSessionEngine } from "./session_engine_oom_score.js";

const CLAUDE_CODE_EXECPATH_ENV = "CLAUDE_CODE_EXECPATH";
const CLAUDE_ALWAYS_DISALLOWED_TOOLS = ["Monitor"];

export interface ClaudeIsolationWiring {
  /** SDK 옵션으로 펼칠 격리 배선. off면 빈 객체다. */
  options(abortController: AbortController): {
    isolation?: RunnerIsolationChildConfig;
    onIsolationFailure?: (error: Error) => void;
    onIsolationReady?: (ready: Promise<void>) => void;
  };
  /** 준비 실패로 중단된 턴의 오류. 없으면 undefined. */
  failure(): Error | undefined;
  waitForFailure(): Promise<Error | undefined>;
}

const ISOLATION_READY_WAIT_TIMEOUT_MS = 2_000;

/**
 * 격리 준비 실패를 턴 오류로 고정하고 실행을 즉시 중단한다. 중단된 턴이
 * full 실행으로 흐르지 않도록 실패를 호출자가 읽을 수 있게 보관한다.
 */
export function claudeIsolationWiring(
  isolation: RunnerIsolationChildConfig | undefined,
): ClaudeIsolationWiring {
  let failure: Error | undefined;
  let readySettled: Promise<void> | undefined;
  return {
    options: (abortController) => isolation
      ? {
          isolation,
          onIsolationFailure: (error: Error) => {
            failure = error;
            abortController.abort();
          },
          onIsolationReady: (ready: Promise<void>) => {
            readySettled = ready.then(() => undefined, () => undefined);
          },
        }
      : {},
    failure: () => failure,
    waitForFailure: async () => {
      if (failure !== undefined) return failure;
      if (readySettled === undefined) return undefined;
      await waitForSettle(readySettled);
      return failure;
    },
  };
}

async function waitForSettle(promise: Promise<void>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      promise,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ISOLATION_READY_WAIT_TIMEOUT_MS);
        timer.unref();
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

interface BuildClaudeSdkOptionsParams {
  options: ClaudeRunOptions;
  abortController: AbortController;
  output: EventQueue<ClaudeClientEvent>;
  logger: Logger;
  resolveClaudeExecutablePath: () => string | undefined;
  eventMapper: ClaudeSdkEventMapper;
  runtimeState: ClaudeRuntimeState;
  toolPermissionController: ClaudeSdkToolPermissionController;
  onChildProcessClosed?: (closed: Promise<void>) => void;
  getQuery?: () => Query | null;
  getInternalMcpTarget?: () => InternalMcpTarget | null;
}

export function buildClaudeSdkOptions({
  options,
  abortController,
  output,
  logger,
  resolveClaudeExecutablePath,
  eventMapper,
  runtimeState,
  toolPermissionController,
  onChildProcessClosed,
  getQuery,
  getInternalMcpTarget,
}: BuildClaudeSdkOptionsParams): ClaudeSdkOptions {
  const externalAllowed = options.sandboxAllowedTools;
  const externalDenied = options.disallowedTools;
  const externalPrefixes: string[] = [];
  if (options.explicitTools || options.summaryRun) {
    const servers = (options.resolvedMcpServers ?? []).filter(isSoulstreamInternalMcpServer);
    const optedIn = !options.summaryRun && options.useMcp !== false && options.isolation?.spec.systemFilesOnly === true
      ? (options.resolvedMcpServers ?? []).filter(server => !isSoulstreamInternalMcpServer(server) &&
          server.type !== "stdio" && server.allow_in_sandbox === true)
      : [];
    for (const server of optedIn) {
      const toolNamespace = server.name?.trim().replace(/[^A-Za-z0-9_-]/g, "_");
      if (toolNamespace) externalPrefixes.push("mcp__" + toolNamespace + "__");
    }
    const tools = options.explicitTools ?? [];
    // 내장 도구가 없어도 CLI가 사용자 글의 @경로 파일·폴더를 읽어 대화에 붙이므로 자동 첨부를 끈다.
    options = { ...options, explicitTools: tools, resolvedMcpServers: [...servers, ...optedIn],
      env: { ...(options.env ?? {}), CLAUDE_CODE_DISABLE_ATTACHMENTS: "1" },
      allowedTools: servers.flatMap(server => tools.map(tool => `mcp__${server.name?.trim()}__${tool}`)) };
  }
  const executablePath =
    options.env?.[CLAUDE_CODE_EXECPATH_ENV]?.trim()
    || resolveClaudeExecutablePath();
  const systemPromptSource = options.systemPromptBlocks ?? options.systemPrompt;
  const systemPrompt = systemPromptSource
    ? makeCacheableSystemPrompt(systemPromptSource)
    : undefined;
  const permissionMode = options.explicitTools ? "default" : options.claudePermissionMode ?? "bypassPermissions";

  return {
    abortController,
    cwd: options.workspaceDir,
    spawnClaudeCodeProcess: (spawnOptions) => {
      const mcpConfig = externalizeClaudeMcpConfig(
        spawnOptions.args,
        options.isolation?.spec.sandboxDirectory ?? options.mcpConfigDirectory,
      );
      let child: SpawnedProcess;
      try {
        if (options.isolation) {
          const launch = launchIsolatedChild({
            isolation: options.isolation,
            command: spawnOptions.command,
            args: mcpConfig.args,
            cwd: spawnOptions.cwd,
            env: spawnOptions.env,
            stdio: "pipe",
            ...(spawnOptions.signal ? { signal: spawnOptions.signal } : {}),
            logger,
          });
          const readyHandled = launch.ready.catch((error: unknown) => {
            options.onIsolationFailure?.(isolationError(error));
          });
          options.onIsolationReady?.(readyHandled);
          child = launch.child;
        } else {
          child = spawnClaudeSessionEngine(
            { ...spawnOptions, args: mcpConfig.args },
            logger,
            options.trackChildExit ? onChildProcessClosed : undefined,
          );
        }
      } catch (error) {
        mcpConfig.cleanup();
        throw error;
      }
      child.once("exit", mcpConfig.cleanup);
      child.once("error", mcpConfig.cleanup);
      return child;
    },
    ...(options.env !== undefined ? { env: options.env } : {}),
    permissionMode,
    ...(permissionMode === "bypassPermissions" ? { allowDangerouslySkipPermissions: true } : {}),
    settingSources: ["project"],
    ...(options.autoMemoryEnabled !== undefined
      ? { settings: { autoMemoryEnabled: options.autoMemoryEnabled } }
      : {}),
    promptSuggestions: true,
    includePartialMessages: true,
    toolConfig: { askUserQuestion: { previewFormat: "markdown" } },
    canUseTool: toolPermissionController.makeCanUseTool(output, options),
    hooks: buildClaudeSdkHooks({
      output,
      systemPrompt,
      eventMapper,
      runtimeState,
      logger,
      getQuery,
      getInternalMcpTarget,
    }),
    ...(options.model ? { model: options.model } : {}),
    ...(options.effort ? { effort: options.effort } : {}),
    ...(systemPrompt ? { systemPrompt } : {}),
    ...(options.resumeSessionId ? { resume: options.resumeSessionId } : {}),
    ...(executablePath ? { pathToClaudeCodeExecutable: executablePath } : {}),
    ...(options.allowedTools !== undefined ? { allowedTools: options.allowedTools } : {}),
    disallowedTools: [...new Set([
      ...(options.disallowedTools ?? []),
      ...CLAUDE_ALWAYS_DISALLOWED_TOOLS,
    ])],
    ...(options.maxTurns !== undefined ? { maxTurns: options.maxTurns } : {}),
    ...buildMcpOptions(options, logger),
    ...(options.explicitTools ? {
      tools: [],
      settingSources: [],
      settings: { autoMemoryEnabled: false },
      canUseTool: (name: string, input: Record<string, unknown>) =>
        Promise.resolve((options.allowedTools?.includes(name) ||
          (externalPrefixes.some(prefix => name.startsWith(prefix)) &&
            (!externalAllowed || externalAllowed.some(rule => matchesExternalTool(rule, name))) &&
            !externalDenied?.some(rule => matchesExternalTool(rule, name))))
          ? { behavior: "allow" as const, updatedInput: input }
          : { behavior: "deny" as const, message: "HOST_TOOL_DENIED" }),
    } : {}),
  };
}

function matchesExternalTool(rule: string, name: string): boolean {
  const normalized = normalizeMcpToolRule(rule);
  return normalized === name ||
    (normalized.endsWith("*") && name.startsWith(normalized.slice(0, -1)));
}
