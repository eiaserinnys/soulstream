import { query as defaultQuery, type Query as ClaudeSdkQuery } from "@anthropic-ai/claude-agent-sdk";
import type { Logger } from "pino";

import type { RunnerControlFrame } from "../runner/frame_protocol.js";
import type { ClaudeClient, ClaudeRunOptions } from "./claude_adapter.js";
import { AsyncMutex } from "./async_mutex.js";
import { ClaudeAccountQuerySettlement } from "./claude_account_query_settlement.js";
import { ClaudeSdkAccountTurnDriver } from "./claude_sdk_account_turn_driver.js";
import {
  compactClaudeSdkSession,
  type ClaudeSdkClientCompactOptions,
} from "./claude_sdk_client_compact.js";
import { resolveClaudeExecutableFromPath } from "./claude_executable_path.js";
import { isMissingSpawnExecutableError } from "./claude_spawn_errors.js";
import type { ClaudeClientEvent } from "./claude_client_event.js";
import { createEventQueue } from "./claude_sdk_event_queue.js";
import { ClaudeSdkEventMapper } from "./claude_sdk_event_mapper.js";
import type { ClaudeSdkClientConfig, ClaudeSdkQueryFn } from "./claude_sdk_client_config.js";
import { buildClaudeSdkOptions, claudeIsolationWiring } from "./claude_sdk_options.js";
import {
  claudePersistentQueryIdentity,
  claudePersistentQueryIdentityMatches,
  type ClaudePersistentQueryIdentity,
} from "./claude_sdk_persistent_identity.js";
import {
  ClaudeSdkPersistentSession,
  type ClaudeDetachedEventSink,
  type ClaudeRuntimeEventSink,
} from "./claude_sdk_persistent_session.js";
import { ClaudeRuntimeState } from "./claude_sdk_runtime_state.js";
import { ClaudeSdkToolPermissionController } from "./claude_sdk_tool_permissions.js";
import { ClaudeSdkRuntimeControls } from "./claude_sdk_runtime_controls.js";
import {
  ensureInternalMcpConnected,
  internalSoulstreamMcpTarget,
  waitForInternalMcpListener,
  type InternalMcpTarget,
  type InternalMcpWaitOptions,
} from "./internal_mcp_readiness.js";
import {
  DEFAULT_INPUT_REQUEST_TIMEOUT_MS,
  DEFAULT_POST_RESULT_DRAIN_MS,
} from "./claude_sdk_client_defaults.js";
import { ClaudeSdkUsageCarry } from "./claude_sdk_usage_carry.js";
import type { ClaudePersistentRuntimeActivity } from "./claude_session_runtime.js";
import type {
  ClaudeBackgroundTaskControlResult,
  CompactedContextUsage,
  EngineUserInput,
} from "./protocol.js";

export { resolveClaudeExecutableFromPath } from "./claude_executable_path.js";
export type {
  ClaudeSdkClientConfig,
  ClaudeSdkQueryFn,
  ClaudeSdkQueryParams,
} from "./claude_sdk_client_config.js";
export class ClaudeSdkClient implements ClaudeClient {
  private readonly queryFn: ClaudeSdkQueryFn;
  private readonly logger: Logger;
  private readonly postResultDrainMs: number;
  private readonly resolveClaudeExecutablePath: () => string | undefined;
  private readonly runtimeState: ClaudeRuntimeState;
  private readonly eventMapper: ClaudeSdkEventMapper;
  private readonly toolPermissionController: ClaudeSdkToolPermissionController;
  private readonly runtimeControls: ClaudeSdkRuntimeControls;
  private readonly compactContext: ClaudeSdkClientCompactOptions;
  private readonly detachedEventSink: ClaudeDetachedEventSink;
  private readonly runtimeEventSink?: ClaudeRuntimeEventSink;
  private readonly persistentTurnInactivityTimeoutMs: number;
  private readonly runtimeFollowupNoOutputTimeoutMs: number;
  private readonly internalMcpWaitOptions: InternalMcpWaitOptions;
  private activeQuery: ClaudeSdkQuery | null = null;
  private lastWorkspaceDir: string | null = null;
  private lastEnv: Record<string, string> | undefined;
  private lastRunOptions: ClaudeRunOptions | null = null;
  private persistentSession: ClaudeSdkPersistentSession | null = null;
  private persistentIdentity: ClaudePersistentQueryIdentity | null = null;
  private persistentExecutablePath: string | undefined;
  private persistentInternalMcpTarget: InternalMcpTarget | undefined;
  private readonly accountQuerySettlement: ClaudeAccountQuerySettlement;
  private readonly accountTurnDriver = new ClaudeSdkAccountTurnDriver();
  private readonly childExitPromises = new Set<Promise<void>>();
  private readonly turnMutex = new AsyncMutex();
  private isClosed = false;

  constructor(config: ClaudeSdkClientConfig = {}, logger: Logger) {
    this.queryFn = config.query ?? defaultQuery;
    this.logger = logger;
    this.accountQuerySettlement = new ClaudeAccountQuerySettlement(() => this.waitForChildExit(), logger);
    const inputRequestTimeoutMs = config.inputRequestTimeoutMs ?? DEFAULT_INPUT_REQUEST_TIMEOUT_MS;
    this.postResultDrainMs = config.postResultDrainMs ?? DEFAULT_POST_RESULT_DRAIN_MS;
    this.resolveClaudeExecutablePath = config.resolveClaudeExecutablePath
      ?? resolveClaudeExecutableFromPath;
    this.runtimeState = new ClaudeRuntimeState(config.runtimeEventSink !== undefined);
    this.eventMapper = new ClaudeSdkEventMapper(this.runtimeState, config.getModelCatalog);
    this.toolPermissionController = new ClaudeSdkToolPermissionController({
      inputRequestTimeoutMs,
      eventMapper: this.eventMapper,
    });
    this.runtimeControls = new ClaudeSdkRuntimeControls({
      logger: this.logger,
      runtimeState: this.runtimeState,
      toolPermissionController: this.toolPermissionController,
      activeQuery: () => this.activeQuery,
      persistentSession: () => this.persistentSession,
      lastRunOptions: () => this.lastRunOptions,
      closePersistentAndSettle: (persistent, reason) =>
        this.closePersistentAndSettle(persistent, reason),
      waitForChildExit: () => this.waitForChildExit(),
    });
    this.compactContext = {
      queryFn: this.queryFn,
      logger: this.logger,
      resolveClaudeExecutablePath: this.resolveClaudeExecutablePath,
      eventMapper: this.eventMapper,
      runtimeState: this.runtimeState,
      toolPermissionController: this.toolPermissionController,
      lastRunOptions: () => this.lastRunOptions,
      lastWorkspaceDir: () => this.lastWorkspaceDir,
      lastEnv: () => this.lastEnv,
      persistentSession: () => this.persistentSession,
      setActiveQuery: (query) => { this.activeQuery = query; },
      isActiveQuery: (query) => this.activeQuery === query,
      trackChildExit: (closed) => this.trackChildExit(closed),
      waitForChildExit: () => this.waitForChildExit(),
      closePersistentAndSettle: (persistent) =>
        this.closePersistentAndSettle(persistent, "explicit_cancel"),
      normalizeExecutionError: (error, executablePath) =>
        this.normalizeExecutionError(error, executablePath),
    };
    this.detachedEventSink = config.detachedEventSink ?? (async () => undefined);
    this.runtimeEventSink = config.runtimeEventSink;
    this.persistentTurnInactivityTimeoutMs =
      config.persistentTurnInactivityTimeoutMs ?? 1_200_000;
    this.runtimeFollowupNoOutputTimeoutMs = config.runtimeFollowupNoOutputTimeoutMs ?? 30_000;
    this.internalMcpWaitOptions = {
      timeoutMs: config.internalMcpReadyTimeoutMs,
      intervalMs: config.internalMcpReadyIntervalMs,
      probe: config.internalMcpReadyProbe,
    };
  }

  async *runPersistent(
    options: ClaudeRunOptions,
    signal: AbortSignal,
  ): AsyncIterable<ClaudeClientEvent> {
    if (!options.trackChildExit) {
      yield* this.runPersistentLocked(options, signal);
      return;
    }
    const releaseTurn = await this.turnMutex.acquire();
    try {
      yield* this.runPersistentLocked(options, signal);
    } finally {
      releaseTurn();
    }
  }

  private async *runPersistentLocked(
    options: ClaudeRunOptions,
    signal: AbortSignal,
  ): AsyncIterable<ClaudeClientEvent> {
    if (this.isClosed) return;
    const runPersistentAttempt = (
      attemptOptions: ClaudeRunOptions,
      attemptSignal: AbortSignal,
      usageCarry?: ClaudeSdkUsageCarry,
    ) => this.accountTurnDriver.runPersistentAttempt(
      attemptOptions,
      attemptSignal,
      usageCarry,
      this.runPersistentTurn.bind(this),
      () => this.waitForChildExitAndSettleAccountQueries(),
    );
    yield* this.accountTurnDriver.run(
      options,
      signal,
      (attemptOptions, attemptSignal, usageCarry) =>
        runPersistentAttempt(attemptOptions, attemptSignal, usageCarry),
      () => this.isClosed,
    );
  }

  private async *runPersistentTurn(
    options: ClaudeRunOptions,
    signal: AbortSignal,
    usageCarry?: ClaudeSdkUsageCarry,
    onSession?: (session: ClaudeSdkPersistentSession) => void,
  ): AsyncIterable<ClaudeClientEvent> {
    this.lastWorkspaceDir = options.workspaceDir;
    this.lastEnv = options.env;
    this.lastRunOptions = options;
    const isolationWiring = claudeIsolationWiring(options.isolation);
    let persistentSession = this.persistentSession;
    // 설정 경로가 같아도 계정 자격이 바뀌면 이전 토큰을 실은 CLI를 계속 쓰게
    // 된다. 경로와 자격이 모두 같을 때만 지속 Query를 다시 쓴다.
    const nextIdentity = claudePersistentQueryIdentity(options.env, options.account);
    if (
      options.trackChildExit
      &&
      persistentSession
      && !claudePersistentQueryIdentityMatches(this.persistentIdentity, nextIdentity)
    ) {
      await this.closePersistentAndSettle(persistentSession, "explicit_cancel");
      persistentSession = null;
    }
    if (
      persistentSession
      && persistentSession.snapshot().queryLifecycle !== "open"
    ) {
      if (options.trackChildExit) await persistentSession.settled();
      if (this.persistentSession === persistentSession) {
        this.persistentSession = null;
        this.activeQuery = null;
      }
      persistentSession = null;
      await this.waitForChildExitAndSettleAccountQueries(options.trackChildExit === true);
    }
    if (!persistentSession && options.trackChildExit) {
      await this.waitForChildExitAndSettleAccountQueries();
    }
    if (this.isClosed || (options.trackChildExit && signal.aborted)) return;
    const { maxTurns, ...persistentOptions } = options;
    if (maxTurns !== undefined) {
      this.logger.warn(
        { maxTurns },
        "Claude SDK persistent runtime ignores maxTurns",
      );
    }
    if (!persistentSession) {
      this.clearPerRunState();
      const hookOutput = createEventQueue<ClaudeClientEvent>();
      const abortController = new AbortController();
      const queryOptions = buildClaudeSdkOptions({
        options: {
          ...persistentOptions,
          ...isolationWiring.options(abortController),
        },
        abortController,
        output: hookOutput,
        logger: this.logger,
        resolveClaudeExecutablePath: this.resolveClaudeExecutablePath,
        eventMapper: this.eventMapper,
        runtimeState: this.runtimeState,
        toolPermissionController: this.toolPermissionController,
        getQuery: () => this.activeQuery,
        getInternalMcpTarget: () => this.persistentInternalMcpTarget ?? null,
        ...(options.trackChildExit
          ? { onChildProcessClosed: (closed) => this.trackChildExit(closed) }
          : {}),
      });
      // 배포로 노드 내부 MCP 리스너가 닫힌 창에 턴이 시작되면 CLI가 soulstream
      // 서버 없이 그 턴을 끝낸다. Query를 만들기 전에 리스너가 연결을 받을
      // 때까지 기다린다(열려 있으면 첫 시도에서 바로 통과).
      const internalMcpTarget = internalSoulstreamMcpTarget(
        queryOptions.mcpServers,
        persistentOptions.internalMcpUrl,
      );
      if (internalMcpTarget !== undefined) {
        await waitForInternalMcpListener(
          internalMcpTarget.url,
          this.logger,
          this.internalMcpWaitOptions,
          signal,
        );
        // 대기 중에 닫히면 아래에서 만든 세션과 CLI를 아무도 닫지 않는다.
        if (this.isClosed || (options.trackChildExit && signal.aborted)) return;
      }
      let createdSession!: ClaudeSdkPersistentSession;
      createdSession = new ClaudeSdkPersistentSession({
        createQuery: (input) => {
          let query: ClaudeSdkQuery;
          try {
            query = this.queryFn({ prompt: input, options: queryOptions });
          } catch (err) {
            throw this.normalizeExecutionError(err, queryOptions.pathToClaudeCodeExecutable);
          }
          this.activeQuery = query;
          return query;
        },
        eventMapper: this.eventMapper,
        hookOutput,
        detachedEventSink: this.detachedEventSink,
        runtimeEventSink: this.runtimeEventSink,
        accountRateLimitSwitchEnabled: options.onAccountRateLimit !== undefined,
        accountAuthFailureSwitchEnabled:
          options.onAccountAuthenticationFailure !== undefined,
        ...(usageCarry ? { usageCarry } : {}),
        logger: this.logger,
        postResultDrainMs: this.postResultDrainMs,
        turnInactivityTimeoutMs: this.persistentTurnInactivityTimeoutMs,
        runtimeFollowupNoOutputTimeoutMs: this.runtimeFollowupNoOutputTimeoutMs,
        onClosed: () => {
          if (this.persistentSession === createdSession) {
            this.activeQuery = null;
            this.persistentSession = null;
            this.accountQuerySettlement.queryClosed(createdSession);
          }
        },
      });
      this.persistentSession = createdSession;
      persistentSession = createdSession;
      this.persistentIdentity = nextIdentity;
      this.persistentExecutablePath = queryOptions.pathToClaudeCodeExecutable;
      this.persistentInternalMcpTarget = internalMcpTarget;
    }
    if (usageCarry) persistentSession.setUsageCarry(usageCarry);
    onSession?.(persistentSession);
    this.accountQuerySettlement.bind(options.onAccountQueryClosed);
    options.onAccountQueryStarted?.();

    try {
      if (this.persistentInternalMcpTarget !== undefined) {
        const statusError = await ensureInternalMcpConnected(
          persistentSession.query(),
          this.persistentInternalMcpTarget,
          this.logger,
          this.internalMcpWaitOptions,
          signal,
        );
        if (this.isClosed || (options.trackChildExit && signal.aborted)) return;
        // CLI는 재개 실패 같은 시작 오류를 첫 입력 전에 내고 끝난다. 그 원인을 턴 오류로 올린다.
        if (statusError !== undefined && persistentSession.snapshot().queryLifecycle !== "open") {
          throw statusError;
        }
      }
      for await (const event of persistentSession.runTurn(options, signal)) {
        yield event;
      }
    } catch (err) {
      throw (await isolationWiring.waitForFailure())
        ?? this.normalizeExecutionError(err, this.persistentExecutablePath);
    }
  }

  async compact(
    sessionId: string,
    fallbackRunOptions?: ClaudeRunOptions,
  ): Promise<CompactedContextUsage | undefined> {
    const compact = () => compactClaudeSdkSession(sessionId, {
      ...this.compactContext,
      ...(fallbackRunOptions === undefined ? {} : { fallbackRunOptions }),
    });
    if (!this.lastRunOptions?.trackChildExit) return compact();
    const releaseTurn = await this.turnMutex.acquire();
    try {
      return await compact();
    } finally {
      releaseTurn();
    }
  }

  sendControlFrame(frame: RunnerControlFrame): boolean {
    return this.runtimeControls.sendControlFrame(frame);
  }

  persistentRuntimeActivity(): ClaudePersistentRuntimeActivity | null {
    return this.runtimeControls.persistentRuntimeActivity();
  }

  injectAtToolBoundary(input: EngineUserInput): boolean {
    return this.runtimeControls.injectAtToolBoundary(input);
  }

  async backgroundClaudeRuntimeTasks(
    toolUseId?: string,
  ): Promise<ClaudeBackgroundTaskControlResult> {
    return await this.runtimeControls.backgroundClaudeRuntimeTasks(toolUseId);
  }

  async stopClaudeRuntimeTask(taskId: string): Promise<ClaudeBackgroundTaskControlResult> {
    return await this.runtimeControls.stopClaudeRuntimeTask(taskId);
  }

  async interrupt(): Promise<boolean> {
    return await this.runtimeControls.interrupt();
  }

  async interruptActiveTurnForSteer(): Promise<boolean> {
    return await this.runtimeControls.interruptActiveTurnForSteer();
  }

  async close(
    reason: import("./claude_session_runtime.js").ClaudeRuntimeCloseReason = "shutdown",
  ): Promise<void> {
    this.isClosed = true;
    if (this.persistentSession) {
      const persistent = this.persistentSession;
      await this.closePersistentAndSettle(persistent, reason);
      this.toolPermissionController.abortPendingInputRequests();
      this.persistentSession = null;
    }
    this.activeQuery?.close();
    this.toolPermissionController.abortPendingInputRequests();
    await this.waitForChildExitAndSettleAccountQueries();
  }

  private async closePersistentAndSettle(
    persistent: ClaudeSdkPersistentSession,
    reason: import("./claude_session_runtime.js").ClaudeRuntimeCloseReason,
  ): Promise<void> {
    await persistent.close(reason);
    await persistent.settled();
    await this.waitForChildExitAndSettleAccountQueries();
    if (this.persistentSession === persistent) this.persistentSession = null;
    this.persistentIdentity = null;
  }

  private trackChildExit(closed: Promise<void>): void {
    let tracked!: Promise<void>;
    tracked = closed.finally(() => this.childExitPromises.delete(tracked));
    this.childExitPromises.add(tracked);
  }

  private async waitForChildExit(): Promise<void> {
    while (this.childExitPromises.size > 0) {
      await Promise.all([...this.childExitPromises]);
    }
  }

  private async waitForChildExitAndSettleAccountQueries(waitForChildExit = true): Promise<void> {
    if (waitForChildExit) await this.waitForChildExit();
    await this.accountQuerySettlement.settle();
  }

  private normalizeExecutionError(err: unknown, executablePath?: string): Error {
    const rawMessage = err instanceof Error ? err.message : String(err);
    if (!isMissingSpawnExecutableError(err)) {
      return err instanceof Error ? err : new Error(rawMessage);
    }
    const location = executablePath ? " at CLAUDE_CODE_EXECPATH" : "";
    return new Error(`Claude Code executable failed to start${location}: ${rawMessage}`);
  }

  private clearPerRunState(): void {
    this.toolPermissionController.clearPerRunState();
    this.eventMapper.clearPerRunState();
    this.runtimeState.clear();
  }
}
