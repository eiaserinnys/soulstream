import { allowsAccount, type AccountScope } from "@soulstream/wire-schema/account-scope";
import { isSoulstreamInternalMcpServer } from "../engine/soulstream_internal_mcp.js";
import { randomUUID } from "node:crypto";
import type { Logger } from "pino";
import type {
  EffortLevel,
} from "@anthropic-ai/claude-agent-sdk";

import type { ResolvedMcpServer } from "../mcp_config_service.js";
import type { ModelCatalogConfig } from "@soulstream/model-catalog";
import { runnerProcessPaths } from "../runner/runner_process_paths.js";
import type { RunnerIsolationChildConfig } from "../runner/runner_isolation_config.js";
import { sseEventsFromRunnerFrames } from "../runner/engine_event_stream.js";
import {
  DEFAULT_RUNNER_REQUEST_TIMEOUT_MS,
  InProcessRunnerFrameChannel,
} from "../runner/in_process_frame_channel.js";
import {
  engineEventFrame,
  inputResponseControlFrame,
  runnerRequestFrame,
  type RunnerControlFrame,
  type RunnerEventFrame,
} from "../runner/frame_protocol.js";
import { engineEventMetadata } from "./engine_event_metadata.js";
import type {
  BackendId,
  EngineInterventionFailureReason,
  EngineInterventionMechanism,
  EngineInterventionResult,
  EngineUserInput,
  EngineExecuteParams,
  EnginePort,
  InputResponseDeliveryResult,
  ClaudePermissionMode,
  ClaudeBackgroundTaskControlResult,
  CompactedContextUsage,
  TurnOrigin,
  SSEEventPayload,
  SupportsClaudeBackgroundTasks,
  SupportsCompact,
  SupportsInputResponse,
  SupportsToolBoundaryInjection,
} from "./protocol.js";
import { mapClaudeClientEvent } from "./claude_event_mapper.js";
import type { ClaudeClientEvent } from "./claude_client_event.js";
import { appendContinuationReceipt, isContinuationWrite, type ContinuationWrite } from "./continuation_receipt.js";
import {
  makeStopFailureError,
  type RateLimitStopInfo,
} from "./claude_sdk_rate_limit_stop_failure.js";
import {
  buildClaudeEnvironment,
  normalizeClaudeModel,
} from "./claude_options.js";
import {
  DEFAULT_CLAUDE_TRANSIENT_429_MAX_RETRIES,
  TRANSIENT_429_CONTINUATION_PROMPT,
  isQuotaExhaustionMessage,
  isTransientClaude429ErrorMessage,
  parseTransient429RetryDelayMs,
} from "./claude_transient_rate_limit_retry.js";
import { CLAUDE_GATEWAY_USAGE_LIMIT_ERROR_CODE, CLAUDE_RELOGIN_ERROR_CODE, CLAUDE_UNAVAILABLE_ERROR_CODE, claudeAccountErrorMessage } from "./usage_limit_stop.js";
import {
  accountScopeForRateLimit, accountSelectionModel, assertClaudeAccountPoolOverrides,
  buildClaudeAccountPoolEnvironment,
  type ClaudeAccountTurnPort,
  type ClaudeAccountTurnStatePort,
} from "./claude_account_pool.js";
import {
  CLAUDE_RESUME_TRANSCRIPT_MISSING_ERROR_CODE,
  claudeResumeTranscriptExists,
} from "./claude_resume_transcript.js";
import { ClaudeSdkClient } from "./claude_sdk_client.js";
import type { ClaudeSessionClientRegistry } from "./claude_session_client_registry.js";
import type { ClaudePersistentRuntimeActivity } from "./claude_session_runtime.js";
import { toClaudeSdkEffort } from "./effort_boundary.js";
import { AGENT_COMMON_FILES_DIR_ENV, withScratchWorkspaceEnv } from "./scratch_workspace_env.js";
import { centralTokenFingerprint } from "../claude_accounts/central_pool.js";
import type {
  ClaudeAccountSelectionExhausted,
  ClaudeAccountSelectionResponse,
  ClaudeAccountSelectionResult,
  ClaudeAccountSelectionWithCredential,
  ClaudeAccountSource,
  ClaudeExcludedCredential,
} from "../claude_accounts/types.js";

const UNKNOWN_RESET_BLOCK_MS = 60 * 60_000;
const ACCOUNT_SWITCH_CONTINUATION_PROMPT =
  "계정 한도로 직전 응답이 끊겼습니다. 이미 끝낸 도구 작업은 반복하지 말고 남은 작업을 이어서 하세요.";

class ClaudePoolError extends Error {
  readonly error_code: string;
  readonly resets_at: string | null;
  readonly reason: NonNullable<ClaudeAccountSelectionExhausted["reason"]>;
  readonly terminal: Extract<ClaudeClientEvent, { type: "error" }>;

  constructor(pool: ClaudeAccountSelectionExhausted, rateLimitType?: string, readonly inputNotSent = false) {
    const errorCode = pool.reason === "needs_relogin" ? CLAUDE_RELOGIN_ERROR_CODE
      : pool.reason === "account_unavailable" || pool.reason === "no_permitted_account" ? CLAUDE_UNAVAILABLE_ERROR_CODE : undefined;
    const terminal = errorCode
      ? { type: "error" as const, fatal: true, errorCode, message: claudeAccountErrorMessage(errorCode, pool.replyLanguage, pool.reason)! }
      : makeStopFailureError({
          ...(rateLimitType ? { rateLimitType } : {}),
          ...(pool.earliest_available_at ? { resetsAt: pool.earliest_available_at } : {}),
        });
    super(terminal.message);
    this.terminal = terminal;
    this.reason = pool.reason ?? "rate_limited";
    this.error_code = terminal.errorCode!;
    this.resets_at = pool.earliest_available_at;
  }
}

function isAccountPoolExhausted(
  selection: ClaudeAccountSelectionResponse,
): selection is ClaudeAccountSelectionExhausted {
  return "pool_exhausted" in selection;
}

function accountCredentialFingerprint(
  account: ClaudeAccountSelectionResult,
): ClaudeExcludedCredential | null {
  const token = (account as ClaudeAccountSelectionWithCredential).credential?.access_token;
  const tokenFingerprint = centralTokenFingerprint(token);
  return tokenFingerprint
    ? { account_id: account.account_id, token_fingerprint: tokenFingerprint }
    : null;
}

function emitPayload(channel: InProcessRunnerFrameChannel, payload: SSEEventPayload) {
  return channel.emit(engineEventFrame(
    { ...payload } as Record<string, unknown>,
    engineEventMetadata(payload),
  ));
}

function notDelivered(
  mechanism: EngineInterventionMechanism,
  reason: EngineInterventionFailureReason,
  message?: string,
): EngineInterventionResult {
  return { status: "not_delivered", mechanism, reason, ...(message ? { message } : {}) };
}

export {
  CLAUDE_MAX_RETRIES_ENV,
  CLAUDE_OAUTH_TOKEN_ENV,
  CLAUDE_PROMPT_SUGGESTION_ENV,
  buildClaudeEnvironment,
  normalizeClaudeModel,
} from "./claude_options.js";
export { ClaudeSdkClient } from "./claude_sdk_client.js";
export type { ClaudeClientEvent } from "./claude_client_event.js";

export interface ClaudeRunOptions {
  agentSessionId?: string;
  prompt: string;
  inputUuid?: string;
  turnOrigin?: TurnOrigin;
  workspaceDir: string;
  imageAttachmentPaths?: string[];
  resumeSessionId?: string;
  model?: string;
  /** Maps to Claude SDK `Options.effort` (wire `output_config.effort`). */
  effort?: EffortLevel;
  systemPrompt?: string;
  /**
   * 시스템 프롬프트 블록. 있으면 `systemPrompt` 대신 이 배열을 SDK에 넘긴다.
   * `SYSTEM_PROMPT_DYNAMIC_BOUNDARY` 앞 블록만 세션 사이 캐시된다.
   */
  systemPromptBlocks?: string[];
  /** Python `agent profile.allowed_tools` → Claude SDK `ClaudeAgentOptions.allowedTools`. */
  explicitTools?: string[];
  summaryRun?: boolean;
  sandboxAllowedTools?: string[];
  allowedTools?: string[];
  /** Python `agent profile.disallowed_tools` → Claude SDK `disallowedTools`. */
  disallowedTools?: string[];
  /** Python `agent profile.max_turns` → Claude SDK `maxTurns`. */
  maxTurns?: number;
  /** Python `Task.use_mcp` → SDK mcpServers 로딩 게이트. undefined면 true. */
  useMcp?: boolean;
  /** `mcp_profile`에서 resolve한 서버. undefined면 workspace MCP config 폴백. */
  resolvedMcpServers?: ResolvedMcpServer[];
  /** Node-local privileged MCP listener URL. Required for Soulstream HTTP MCP entries. */
  internalMcpUrl?: string;
  /** Claude Agent SDK permissionMode. undefined면 legacy bypassPermissions. */
  claudePermissionMode?: ClaudePermissionMode;
  /** agent profile `claude_auto_memory_enabled` → Claude SDK `settings.autoMemoryEnabled`. undefined면 settings를 싣지 않는다. */
  autoMemoryEnabled?: boolean;
  env?: Record<string, string>;
  runnerRequest?: (
    frame: Extract<RunnerEventFrame, { kind: "request" }>,
  ) => Promise<RunnerControlFrame>;
  /** Install the SDK spawn hook on every platform and retain actual child close. */
  trackChildExit?: boolean;
  /** Marks that this account is now attached to a persistent SDK Query. */
  onAccountQueryStarted?: () => void;
  /** Release a pool account only after this Query and its CLI have settled. */
  onAccountQueryClosed?: (
    reason?: import("./claude_session_runtime.js").ClaudeRuntimeCloseReason,
  ) => Promise<void>;
  onAccountRateLimit?: (
    request: ClaudeAccountRateLimitSwitchRequest,
    signal: AbortSignal,
  ) => Promise<ClaudeAccountRateLimitSwitchDecision>;
  /**
   * 중앙 계정의 턴 도중 인증 실패를 다음 후보로 넘긴다. 없으면 지금처럼
   * 인증 실패로 그 턴을 끝낸다(노드 로컬 계정은 늘 그렇다).
   */
  onAccountAuthenticationFailure?: (
    request: ClaudeAccountAuthenticationFailureSwitchRequest,
    signal: AbortSignal,
  ) => Promise<ClaudeAccountAuthenticationFailureDecision>;
  /** 계정 풀에서 고른 계정. 지속 Query 재사용 판정에 쓴다. */
  account?: { id: string; source: ClaudeAccountSource };
  /** restricted 러너 격리 설정. 있으면 CLI를 netns 헬퍼로만 띄운다. */
  isolation?: RunnerIsolationChildConfig;
  /** 격리 러너가 CLI 시작 전에 실패했을 때 그 턴을 실패시킨다. */
  onIsolationFailure?: (error: Error) => void;
  onIsolationReady?: (ready: Promise<void>) => void;
  /** claude CLI의 --mcp-config 파일을 둘 0700 폴더. 격리 상자에서는 sandbox가 우선. */
  mcpConfigDirectory?: string;
}

export interface ClaudeAccountRateLimitSwitchRequest {
  info: RateLimitStopInfo;
  sessionId?: string;
  inputUuid: string;
  inputDelivery: "not_sent" | "ambiguous" | "delivered";
}

export type ClaudeAccountRateLimitSwitchDecision =
  | { kind: "switch"; options: Partial<ClaudeRunOptions> }
  | { kind: "exhausted"; resetsAt?: string | null }
  | { kind: "cancelled" };

export interface ClaudeAccountAuthenticationFailureSwitchRequest {
  /** 후보가 없을 때 그대로 내보낼 실패 이벤트(계정 전환 시에는 버린다). */
  events: ClaudeClientEvent[];
  sessionId?: string;
  inputUuid: string;
  inputDelivery: "not_sent" | "ambiguous" | "delivered";
}

export type ClaudeAccountAuthenticationFailureDecision =
  | { kind: "switch"; options: Partial<ClaudeRunOptions> }
  | { kind: "continue" }
  | { kind: "cancelled" };

/** 한 번의 시도가 남긴 계정 전환 요청(한도 또는 인증 실패). */
export type ClaudeAccountTurnSwitchRequest =
  | { kind: "rate_limit"; request: ClaudeAccountRateLimitSwitchRequest }
  | { kind: "authentication_failed"; request: ClaudeAccountAuthenticationFailureSwitchRequest };

export interface ClaudeClient {
  runPersistent(
    options: ClaudeRunOptions,
    signal: AbortSignal,
  ): AsyncIterable<ClaudeClientEvent>;
  compact?(
    sessionId: string,
    fallbackRunOptions?: ClaudeRunOptions,
  ): Promise<CompactedContextUsage | undefined>;
  sendControlFrame?(
    frame: RunnerControlFrame,
  ): Promise<boolean> | boolean;
  backgroundClaudeRuntimeTasks?(
    toolUseId?: string,
  ): Promise<ClaudeBackgroundTaskControlResult> | ClaudeBackgroundTaskControlResult;
  stopClaudeRuntimeTask?(
    taskId: string,
  ): Promise<ClaudeBackgroundTaskControlResult> | ClaudeBackgroundTaskControlResult;
  interruptActiveTurnForSteer?(): Promise<boolean>;
  injectAtToolBoundary?(input: EngineUserInput): Promise<boolean> | boolean;
  interrupt?(): Promise<boolean>;
  persistentRuntimeActivity?(): ClaudePersistentRuntimeActivity | null;
  close?(reason?: import("./claude_session_runtime.js").ClaudeRuntimeCloseReason): Promise<void>;
}

export interface ClaudeAdapterConfig {
  workspaceDir: string;
  agentId?: string;
  client?: ClaudeClient;
  processEnv?: NodeJS.ProcessEnv | Record<string, string | undefined>;
  trackChildExit?: boolean;
  claudeAccountPoolEnabled?: boolean;
  claudeAccountTurnPort?: ClaudeAccountTurnPort;
  claudeAccountTurnState?: ClaudeAccountTurnStatePort;
  resolvedMcpServers?: ResolvedMcpServer[];
  internalMcpUrl?: string;
  persistentSessionRegistry?: Pick<
    ClaudeSessionClientRegistry,
    "acquire" | "close" | "release" | "reserve"
  > & { acquireAfterClose?: (sessionId: string) => Promise<ClaudeClient> };
  /** 일시적 429 재시도 상한. 미지정 시 {@link DEFAULT_CLAUDE_TRANSIENT_429_MAX_RETRIES}. */
  transient429MaxRetries?: number;
  /** 지정하면 메시지 파싱 대신 이 대기 시간(ms)을 쓴다. */
  transient429RetryDelayMs?: number;
  isolation?: RunnerIsolationChildConfig;
  /** 세션 전용 폴더. 있으면 --mcp-config 파일을 이 아래에 둔다. */
  sessionDirectory?: string;
  /** 러너 상태 루트. sessionDirectory가 없을 때 세션 폴더를 역산한다. */
  stateDirectory?: string;
  /** 최신 카탈로그 스냅샷. terminal 결과 하나당 한 번 읽는다. */
  getModelCatalog?: () => ModelCatalogConfig;
}

export class ClaudeEngineAdapter
  implements
    EnginePort,
    SupportsInputResponse,
    SupportsCompact,
    SupportsClaudeBackgroundTasks,
    SupportsToolBoundaryInjection
{
  public readonly backendId: BackendId = "claude";
  public readonly workspaceDir: string;
  public readonly detachedClaudeRuntime: true | undefined;

  private readonly client: ClaudeClient;
  private activeAccountId?: string;
  private readonly logger: Logger;
  private readonly agentId?: string;
  private readonly processEnv?: NodeJS.ProcessEnv | Record<string, string | undefined>;
  private readonly trackChildExit: boolean;
  private readonly claudeAccountPoolEnabled: boolean;
  private readonly claudeAccountTurnPort?: ClaudeAccountTurnPort;
  private readonly claudeAccountTurnState?: ClaudeAccountTurnStatePort;
  private readonly resolvedMcpServers?: ResolvedMcpServer[];
  private readonly internalMcpUrl?: string;
  private readonly persistentSessionRegistry?: Pick<
    ClaudeSessionClientRegistry,
    "acquire" | "close" | "release" | "reserve"
  > & { acquireAfterClose?: (sessionId: string) => Promise<ClaudeClient> };
  private readonly transient429MaxRetries: number;
  private readonly transient429RetryDelayMs?: number;
  private readonly isolation?: RunnerIsolationChildConfig;
  private readonly sessionDirectory?: string;
  private readonly stateDirectory?: string;
  private activeClient: ClaudeClient | null = null;
  private activeExecution: Promise<void> | null = null;
  private persistentSessionId: string | null = null;
  private activeFrameChannel: InProcessRunnerFrameChannel | null = null;
  private currentTurn: AbortController | null = null;
  private currentTurnCompletion: Promise<void> | null = null;
  private currentTurnUsesAccountPool = false;
  private closed = false;
  private readonly inputRequests = new Map<string, "pending" | "responded" | "expired">();

  constructor(config: ClaudeAdapterConfig, logger: Logger) {
    this.workspaceDir = config.workspaceDir;
    this.detachedClaudeRuntime = config.persistentSessionRegistry ? true : undefined;
    this.agentId = config.agentId;
    this.client = config.client ?? new ClaudeSdkClient(
      config.getModelCatalog ? { getModelCatalog: config.getModelCatalog } : {},
      logger,
    );
    this.processEnv = config.processEnv;
    this.trackChildExit = config.trackChildExit ?? false;
    this.claudeAccountPoolEnabled = config.claudeAccountPoolEnabled ?? false;
    this.claudeAccountTurnPort = config.claudeAccountTurnPort;
    this.claudeAccountTurnState = config.claudeAccountTurnState;
    this.resolvedMcpServers = config.resolvedMcpServers;
    this.internalMcpUrl = config.internalMcpUrl;
    this.persistentSessionRegistry = config.persistentSessionRegistry;
    this.transient429MaxRetries =
      config.transient429MaxRetries ?? DEFAULT_CLAUDE_TRANSIENT_429_MAX_RETRIES;
    this.transient429RetryDelayMs = config.transient429RetryDelayMs;
    this.isolation = config.isolation;
    this.sessionDirectory = config.sessionDirectory;
    this.stateDirectory = config.stateDirectory;
    this.logger = logger;
  }

  prepareSessionRuntime(agentSessionId: string): void {
    this.persistentSessionRegistry?.reserve(agentSessionId);
  }

  async *execute(params: EngineExecuteParams): AsyncIterable<SSEEventPayload> {
    yield* sseEventsFromRunnerFrames(this.executeFrames(params));
  }

  executeFrames(params: EngineExecuteParams): AsyncIterable<RunnerEventFrame> {
    const channel = new InProcessRunnerFrameChannel();
    channel.start(async () => {
      const execution = this.executeToFrameChannel(params, channel);
      this.activeExecution = execution;
      try {
        await execution;
      } finally {
        if (this.activeExecution === execution) this.activeExecution = null;
      }
    });
    return channel;
  }

  async executeToFrameChannel(
    params: EngineExecuteParams,
    channel: InProcessRunnerFrameChannel,
  ): Promise<void> {
    if (this.closed) {
      throw new Error("ClaudeEngineAdapter.execute called after close()");
    }
    if (this.currentTurn) {
      throw new Error(
        "ClaudeEngineAdapter.execute: concurrent turn not supported — call interrupt()+drain previous turn first",
      );
    }

    if (params.backendSessionRolloverFrom !== undefined) {
      await this.resetPersistentClientForBackendRollover(params.agentSessionId);
    }

    const controller = new AbortController();
    this.currentTurn = controller;
    let resolveCurrentTurnCompletion!: () => void;
    const currentTurnCompletion = new Promise<void>((resolve) => {
      resolveCurrentTurnCompletion = resolve;
    });
    this.currentTurnCompletion = currentTurnCompletion;
    this.currentTurnUsesAccountPool = this.claudeAccountPoolEnabled
      && params.claudeAccountPoolTarget === true;
    this.activeFrameChannel = channel;
    let lastText: string | undefined;
    let accountTurnId: string | undefined;
    let accountSelectionAttempted = false;
    let accountQueryStarted = false;
    let accountQueryClosed = false;
    let terminalQuerySettled = false;
    let authenticationFailed = false;
    let maxAccountAttempts = 0;
    let attemptedAccountIds = new Set<string>();
    const continuationWrites: ContinuationWrite[] = [];
    const writesById = new Map<string, ContinuationWrite>();
    const attemptedCredentials: ClaudeExcludedCredential[] = [];
    // 인증 실패는 계정 id가 아니라 (계정, 토큰 지문)으로 가른다. 같은 계정에
    // 더 새 토큰이 와 있으면 그 토큰으로는 다시 시도할 수 있다.
    const authFailedAccountIds = new Set<string>();
    let selectedAccount: ClaudeAccountSelectionResult | null = null;
    let accountClient: ClaudeClient | null = null;

    try {
      let options = this.buildRunOptions(params, channel, controller.signal);
      const poolTurn = this.currentTurnUsesAccountPool;
      if (poolTurn) {
        const { sessionId, accountPort } = this.requireAccountPool(params, options, "turn");
        const releaseAccount = (accountId: string) => accountPort.release({
          session_id: sessionId,
          account_id: accountId,
          turn_id: accountTurnId,
        });
        const selectionModel = accountSelectionModel(options.model, params.claudeUsageModelId);
        if (controller.signal.aborted || this.closed) return;
        // Registry cleanup releases every assignment for the session. Finish it
        // before select assigns this turn, including when the old account was revoked.
        if (params.claudeAccountScope && this.activeAccountId &&
            !allowsAccount(params.claudeAccountScope, this.activeAccountId)) {
          await this.resetPersistentClientForBackendRollover(sessionId);
        }
        accountClient = await this.resolveClient(sessionId, true);
        if (controller.signal.aborted || this.closed) return;
        accountTurnId = await this.resolveAccountTurnId(params);
        if (controller.signal.aborted || this.closed) return;
        const persistedTurn = this.claudeAccountTurnState?.read();
        const sameTurnState = persistedTurn?.turn_id === accountTurnId ? persistedTurn : null;
        if (sameTurnState?.continuation_uuid && sameTurnState.continuation_sent) {
          throw new Error(
            "Claude account pool turn already sent its durable continuation; refusing to replay it",
          );
        }
        attemptedAccountIds = new Set(sameTurnState?.attempted_ids ?? []);
        accountSelectionAttempted = true;
        const initialSelection = await accountPort.select({
          session_id: sessionId,
          turn_id: accountTurnId,
          ...selectionModel,
          exclude_ids: [...attemptedAccountIds],
        });
        if (isAccountPoolExhausted(initialSelection)) {
          if (controller.signal.aborted || this.closed) return;
          throw new ClaudePoolError(initialSelection, undefined, sameTurnState === null);
        }
        selectedAccount = initialSelection;
        if (controller.signal.aborted || this.closed) return;
        maxAccountAttempts = attemptedAccountIds.size + selectedAccount.available_count;
        const baseOptions = { ...options };
        const writeAttemptState = async (
          account: ClaudeAccountSelectionResult,
          continuation: { uuid: string | null; sent: boolean },
        ): Promise<void> => {
          await this.claudeAccountTurnState?.write({
            turn_id: accountTurnId!,
            account_id: account.account_id,
            attempted_ids: [...attemptedAccountIds],
            continuation_uuid: continuation.uuid,
            continuation_sent: continuation.sent,
          });
        };
        await writeAttemptState(selectedAccount, {
          uuid: sameTurnState?.continuation_uuid ?? null,
          sent: sameTurnState?.continuation_sent ?? false,
        });
        if (controller.signal.aborted || this.closed) return;
        const pendingContinuationUuid = sameTurnState?.continuation_sent
          ? undefined
          : sameTurnState?.continuation_uuid;
        if (pendingContinuationUuid) {
          await writeAttemptState(selectedAccount, { uuid: pendingContinuationUuid, sent: true });
        }

        const bindAccountAttempt = (
          account: ClaudeAccountSelectionResult,
          overrides: Partial<ClaudeRunOptions> = {},
        ): ClaudeRunOptions => {
          this.activeAccountId = account.account_id;
          accountQueryStarted = false;
          accountQueryClosed = false;
          let queryBindingReleased = false;
          const attemptOptions: ClaudeRunOptions = {
            ...baseOptions,
            ...overrides,
            env: buildClaudeAccountPoolEnvironment(baseOptions.env, account),
            account: { id: account.account_id, source: account.source ?? "local" },
          };
          attemptOptions.onAccountQueryStarted = () => {
            accountQueryStarted = true;
            accountQueryClosed = false;
          };
          attemptOptions.onAccountQueryClosed = async (reason) => {
            if (queryBindingReleased) return;
            queryBindingReleased = true;
            accountQueryClosed = true;
            if (reason === "account_switch") return;
            terminalQuerySettled = true;
            await releaseAccount(account.account_id);
            if (accountTurnId) await this.clearAccountTurnIfCurrent(accountTurnId);
          };
          attemptOptions.onAccountRateLimit = async (request, signal) => {
            if (signal.aborted || this.closed) return { kind: "cancelled" };
            const failedAccount = selectedAccount;
            if (!failedAccount) throw new Error("Claude account rate limit has no selected account");
            await accountPort.reject({
              account_id: failedAccount.account_id,
              scope: accountScopeForRateLimit(request.info, failedAccount.scope_key),
              resets_at: request.info.resetsAt
                ?? new Date(Date.now() + UNKNOWN_RESET_BLOCK_MS).toISOString(),
              observed_at: new Date().toISOString(),
              session_id: sessionId,
            });
            attemptedAccountIds.add(failedAccount.account_id);
            await writeAttemptState(failedAccount, { uuid: null, sent: false });

            if (signal.aborted || this.closed) return { kind: "cancelled" };
            if (!request.sessionId && request.inputDelivery !== "not_sent") {
              return {
                kind: "exhausted",
                resetsAt: request.info.resetsAt ?? null,
              };
            }

            const next = await claimNextAccountAttempt({
              signal,
              resumeSessionId: request.sessionId,
            });
            if (next.kind === "switch") return next;
            if (next.kind === "cancelled") return { kind: "cancelled" };
            if (next.pool.reason) throw new ClaudePoolError(next.pool, request.info.rateLimitType);
            return { kind: "exhausted", resetsAt: next.pool.earliest_available_at };
          };
          if (account.source === "central") {
            // 중앙 계정만 턴 도중 인증 실패를 다음 후보로 넘긴다. 로컬 계정은
            // 지금처럼 relogin 표시와 함께 그 턴을 인증 실패로 끝낸다.
            attemptOptions.onAccountAuthenticationFailure = async (request, signal) => {
              if (signal.aborted || this.closed) return { kind: "cancelled" };
              const failedAccount = selectedAccount;
              if (!failedAccount) return { kind: "continue" };
              attemptedAccountIds.add(failedAccount.account_id);
              authFailedAccountIds.add(failedAccount.account_id);
              const excluded = accountCredentialFingerprint(failedAccount);
              if (excluded) attemptedCredentials.push(excluded);
              await this.reportAccountAuthFailure(accountPort, failedAccount, sessionId, excluded);
              await writeAttemptState(failedAccount, { uuid: null, sent: false });

              if (signal.aborted || this.closed) return { kind: "cancelled" };
              if (!request.sessionId && request.inputDelivery !== "not_sent") {
                return { kind: "continue" };
              }
              const next = await claimNextAccountAttempt({
                signal,
                resumeSessionId: request.sessionId,
              });
              if (next.kind === "switch") return next;
              if (next.kind === "cancelled") return { kind: "cancelled" };
              return { kind: "continue" };
            };
          }
          return attemptOptions;
        };
        const claimNextAccountAttempt = async (params: {
          signal: AbortSignal;
          resumeSessionId: string | undefined;
        }): Promise<
          | { kind: "cancelled" }
          | { kind: "exhausted"; pool: ClaudeAccountSelectionExhausted }
          | { kind: "switch"; options: ClaudeRunOptions }
        > => {
          const { signal } = params;
          const nextAccount = await accountPort.select({
            session_id: sessionId,
            turn_id: accountTurnId!,
            ...selectionModel,
            exclude_ids: [...attemptedAccountIds].filter(
              (accountId) => !authFailedAccountIds.has(accountId),
            ),
            ...(attemptedCredentials.length > 0
              ? { exclude_credentials: [...attemptedCredentials] }
              : {}),
          });
          if (signal.aborted || this.closed) {
            if (!isAccountPoolExhausted(nextAccount)) {
              await releaseAccount(nextAccount.account_id);
            }
            return { kind: "cancelled" };
          }
          if (isAccountPoolExhausted(nextAccount)) {
            return { kind: "exhausted", pool: nextAccount };
          }
          if (attemptedAccountIds.size >= maxAccountAttempts) {
            await releaseAccount(nextAccount.account_id);
            return {
              kind: "exhausted",
              pool: { pool_exhausted: true, available_count: 0, earliest_available_at: null },
            };
          }

          selectedAccount = nextAccount;
          if (params.resumeSessionId) {
            const stored = this.claudeAccountTurnState?.read();
            const continuationUuid = stored && stored.turn_id === accountTurnId
              && stored.continuation_uuid
              && !stored.continuation_sent
              ? stored.continuation_uuid
              : randomUUID();
            await writeAttemptState(nextAccount, { uuid: continuationUuid, sent: false });
            await writeAttemptState(nextAccount, { uuid: continuationUuid, sent: true });
            return {
              kind: "switch",
              options: bindAccountAttempt(nextAccount, {
                prompt: appendContinuationReceipt(ACCOUNT_SWITCH_CONTINUATION_PROMPT, continuationWrites),
                inputUuid: continuationUuid,
                resumeSessionId: params.resumeSessionId,
              }),
            };
          }
          await writeAttemptState(nextAccount, { uuid: null, sent: false });
          const { resumeSessionId: _resumeSessionId, ...withoutResume } = baseOptions;
          return {
            kind: "switch",
            options: bindAccountAttempt(nextAccount, {
              ...withoutResume,
              prompt: appendContinuationReceipt(withoutResume.prompt, continuationWrites),
            }),
          };
        };

        options = bindAccountAttempt(selectedAccount, pendingContinuationUuid
          ? { prompt: ACCOUNT_SWITCH_CONTINUATION_PROMPT, inputUuid: pendingContinuationUuid }
          : {});
      }

      // resume할 로컬 기록이 없으면 CLI는 종료 코드 1로 끝나 매 턴 같은 실패를 반복한다.
      // spawn 전에 확인해 비치명 안내만 내고, 태스크 실행기가 세션 스토리를 첫 입력에
      // 넣은 새 백엔드 세션으로 같은 턴을 잇는다.
      if (
        options.resumeSessionId !== undefined
        && !await claudeResumeTranscriptExists({
          env: options.env ?? {},
          workspaceDir: options.workspaceDir,
          sessionId: options.resumeSessionId,
        })
      ) {
        this.logger.warn(
          { sessionId: params.agentSessionId, backendSessionId: options.resumeSessionId },
          "Claude resume transcript missing; requesting backend rollover",
        );
        const payload = {
          type: "error",
          message: "이전 Claude 대화 기록 파일이 없어 새 대화로 이어 갑니다. 세션 스토리를 첫 입력에 넣습니다.",
          fatal: false,
          error_code: CLAUDE_RESUME_TRANSCRIPT_MISSING_ERROR_CODE,
          timestamp: nowSeconds(),
        } as SSEEventPayload;
        await emitPayload(channel, payload);
        return;
      }

      let observedSessionId = options.resumeSessionId;
      let transient429Attempt = 0;

      const emitClientEvent = async (clientEvent: ClaudeClientEvent): Promise<void> => {
        if (clientEvent.type === "text") {
          lastText = clientEvent.text;
        }

        const payloads = mapClaudeClientEvent(clientEvent, {
          fallbackResult: lastText,
        });
        for (const payload of payloads) {
          if (["result", "complete", "error"].includes(payload.type) && this.activeAccountId) {
            Object.assign(payload, { usage_account_id: this.activeAccountId });
          }
          await emitPayload(channel, payload);
        }
        if (clientEvent.type === "input_request") {
          await channel.emit(runnerRequestFrame(clientEvent.requestId, {
            kind: "can_use_tool",
            ...(params.agentSessionId ? { agentSessionId: params.agentSessionId } : {}),
            ...(clientEvent.toolUseId ? { toolUseId: clientEvent.toolUseId } : {}),
            toolName: "AskUserQuestion",
            input: { questions: clientEvent.questions },
          }));
        }
      };

      for (;;) {
        // 일시적 429 직전에 방출되는 합성 실패 이벤트는 재시도하면 소비자에게
        // 보이지 않아야 하므로 보류한다. 후보가 생긴 뒤에는 terminal 판정까지
        // 이벤트를 순서대로 모아 두어, 중간에 끼어든 훅·런타임 이벤트가 합성
        // 실패를 먼저 방출하지 않게 한다.
        let pendingTransient429Events: ClaudeClientEvent[] = [];
        authenticationFailed = false;
        let transient429RetryMessage: string | null = null;
        const flushPendingTransient429Events = async (
          includeSynthetic: boolean,
        ): Promise<void> => {
          if (pendingTransient429Events.length === 0) return;
          const buffered = pendingTransient429Events;
          pendingTransient429Events = [];
          for (const event of buffered) {
            if (!includeSynthetic && isTransient429SyntheticFailureEvent(event)) continue;
            await emitClientEvent(event);
          }
        };
        const client = accountClient
          ?? await this.resolveClient(params.agentSessionId, transient429Attempt > 0);
        accountClient = client;
        this.activeClient = client;
        for await (const clientEvent of client.runPersistent(options, controller.signal)) {
          this.trackInputRequest(clientEvent);
          if (clientEvent.type === "tool_start" && !clientEvent.parentToolUseId
            && isContinuationWrite(clientEvent.toolName)) {
            const write: ContinuationWrite = {
              toolName: clientEvent.toolName,
              input: clientEvent.toolInput ?? {},
            };
            continuationWrites.push(write);
            if (clientEvent.toolUseId) writesById.set(clientEvent.toolUseId, write);
          } else if (clientEvent.type === "tool_result" && clientEvent.toolUseId) {
            const write = writesById.get(clientEvent.toolUseId);
            if (write) write.result = { value: clientEvent.result };
          }

          if ((clientEvent.type === "assistant_error" && clientEvent.errorType === "authentication_failed")
            || (clientEvent.type === "progress" && clientEvent.apiRetryStatus === 401)) {
            authenticationFailed = true;
          }
          if (clientEvent.type === "complete" || (clientEvent.type === "result" && clientEvent.success)) authenticationFailed = false;
          if (
            clientEvent.type === "assistant_error"
            && clientEvent.errorType === "authentication_failed"
            && selectedAccount
            && params.agentSessionId
            && this.claudeAccountTurnPort
          ) {
            // 이 세션의 풀 계정 자격이 거부됐다. 중앙 계정은 (계정, 토큰 지문)을
            // 잠시 후보에서 빼고, 로컬 계정은 재로그인 필요로 올린다.
            await this.reportAccountAuthFailure(
              this.claudeAccountTurnPort,
              selectedAccount,
              params.agentSessionId,
              accountCredentialFingerprint(selectedAccount),
            );
          }

          if (clientEvent.type === "session") {
            observedSessionId = clientEvent.sessionId;
          }

          if (clientEvent.type === "error" && clientEvent.fatal !== false) {
            if (
              isTransientClaude429ErrorMessage(clientEvent.message, clientEvent.errorCode)
              && transient429Attempt < this.transient429MaxRetries
            ) {
              transient429RetryMessage = clientEvent.message;
              // 재시도로 대체되는 시도의 합성 실패는 폐기하고, 중간에 낀
              // 훅·런타임 이벤트는 순서대로 소비자에게 전달한다.
              await flushPendingTransient429Events(false);
              break;
            }
            await flushPendingTransient429Events(true);
            await emitClientEvent(
              (clientEvent.errorCode === undefined || clientEvent.errorCode === "claude_sdk_result_error")
                && isQuotaExhaustionMessage(clientEvent.message)
                ? { ...clientEvent, errorCode: CLAUDE_GATEWAY_USAGE_LIMIT_ERROR_CODE }
                : authenticationFailed
                  ? { ...clientEvent, errorCode: "claude_auth_required" }
                  : clientEvent,
            );
            throw new ClaudeClientFatalEventError(clientEvent.message);
          }

          if (pendingTransient429Events.length > 0) {
            pendingTransient429Events.push(clientEvent);
            // 성공 result는 합성 실패가 실제 오류가 아니었음을 확정한다.
            if (clientEvent.type === "result" && clientEvent.success === true) {
              await flushPendingTransient429Events(false);
            }
            continue;
          }

          if (isTransient429SyntheticFailureEvent(clientEvent)) {
            pendingTransient429Events.push(clientEvent);
            continue;
          }

          await emitClientEvent(clientEvent);
        }

        // terminal 오류 없이 스트림이 끝났다면 숨길 이유가 없으므로 그대로 전달한다.
        await flushPendingTransient429Events(true);
        if (authenticationFailed && transient429RetryMessage === null && !controller.signal.aborted) {
          const message = "Claude authentication failed";
          await emitClientEvent({ type: "error", fatal: true, message, errorCode: "claude_auth_required" });
          return;
        }
        if (transient429RetryMessage === null) return;

        transient429Attempt += 1;
        const delayMs = this.transient429RetryDelayMs
          ?? parseTransient429RetryDelayMs(transient429RetryMessage);
        await emitClientEvent({
          type: "progress",
          text: `일시적 429(용량 제한) 응답으로 ${Math.max(1, Math.round(delayMs / 1000))}초 후 재시도합니다 (${transient429Attempt}/${this.transient429MaxRetries})`,
        });

        // 같은 keep-alive 연결은 같은 과부하 셀에 계속 부딪히므로 프로세스를 닫고
        // 새 연결로 다시 연다.
        if (this.persistentSessionRegistry && params.agentSessionId) {
          await this.persistentSessionRegistry.close(
            params.agentSessionId,
            "explicit_cancel",
          );
          this.persistentSessionId = null;
          this.activeClient = null;
          accountClient = null;
          this.inputRequests.clear();
        }

        if (!await this.waitForTransient429RetryDelay(delayMs, controller.signal)) return;

        options = observedSessionId
          ? {
              ...options,
              resumeSessionId: observedSessionId,
              prompt: TRANSIENT_429_CONTINUATION_PROMPT,
              inputUuid: randomUUID(),
            }
          : { ...options, inputUuid: randomUUID() };
      }
    } catch (err) {
      if (controller.signal.aborted) {
        this.logger.info("Claude turn aborted by interrupt()");
        return;
      }
      if (err instanceof ClaudePoolError) {
        for (const payload of mapClaudeClientEvent(err.terminal)) {
          await emitPayload(channel, {
            ...payload,
            account_reason: err.reason,
            ...(err.inputNotSent ? { account_input_not_sent: true } : {}),
          } as SSEEventPayload);
        }
      } else if (!(err instanceof ClaudeClientFatalEventError)) {
        this.logger.warn({ err }, "Claude client stream error");
        const payload = {
          type: "error",
          message: err instanceof Error ? err.message : String(err),
          fatal: true,
          ...(authenticationFailed ? { error_code: "claude_auth_required" } : {}),
          timestamp: nowSeconds(),
        } as SSEEventPayload;
        await channel.emit(engineEventFrame(payload as Record<string, unknown>));
      }
      throw err;
    } finally {
      try {
        if (accountSelectionAttempted && params.agentSessionId && this.claudeAccountTurnPort) {
          const queryStillActive = accountQueryStarted && !accountQueryClosed;
          if (selectedAccount && !terminalQuerySettled) {
            await this.claudeAccountTurnPort.release({
              session_id: params.agentSessionId,
              account_id: selectedAccount.account_id,
              ...(accountTurnId ? { turn_id: accountTurnId } : {}),
              ...(queryStillActive ? { keep_query_active: true } : {}),
            });
            if (!queryStillActive && accountTurnId) {
              await this.clearAccountTurnIfCurrent(accountTurnId);
            }
          } else if (!selectedAccount && !accountClient?.persistentRuntimeActivity?.()) {
            await this.claudeAccountTurnPort.release({
              session_id: params.agentSessionId,
            });
          }
        }
      } finally {
        this.currentTurn = null;
        this.currentTurnUsesAccountPool = false;
        this.activeFrameChannel = null;
        if (this.currentTurnCompletion === currentTurnCompletion) {
          this.currentTurnCompletion = null;
        }
        resolveCurrentTurnCompletion();
      }
    }
  }

  async sendControlFrame(frame: RunnerControlFrame): Promise<boolean> {
    if (frame.kind === "response") {
      return this.activeFrameChannel?.sendControl(frame) ?? false;
    }
    const client = this.activeClient ?? this.client;
    return await client.sendControlFrame?.(frame) ?? false;
  }

  async interrupt(): Promise<boolean> {
    if (!this.currentTurn) {
      return false;
    }
    this.currentTurn.abort();
    const client = this.activeClient ?? this.client;
    if (client.interrupt) {
      const interrupted = await client.interrupt();
      if (this.persistentSessionRegistry && this.persistentSessionId) {
        await this.persistentSessionRegistry.close(
          this.persistentSessionId,
          "explicit_cancel",
        );
        this.activeClient = null;
      }
      return interrupted;
    }
    return true;
  }

  async intervene(input: EngineUserInput): Promise<EngineInterventionResult> {
    void input;
    if (!this.currentTurn) {
      return notDelivered("interrupt_then_next_turn", "no_active_turn");
    }
    const client = this.activeClient ?? this.client;
    const interrupt = client.persistentRuntimeActivity?.() === null
      ? undefined
      : client.interruptActiveTurnForSteer;
    if (!interrupt) {
      return notDelivered(
        "unsupported",
        "not_supported",
        "Claude client does not support intervention interrupts",
      );
    }
    const currentTurnCompletion = this.currentTurnCompletion;
    const interrupted = await interrupt.call(client);
    if (interrupted) {
      await currentTurnCompletion;
    }
    return notDelivered(
      "interrupt_then_next_turn",
      interrupted ? "next_turn_required" : "no_active_turn",
    );
  }

  async injectAtToolBoundary(input: EngineUserInput): Promise<EngineInterventionResult> {
    if (!this.currentTurn) {
      return notDelivered("active_turn", "no_active_turn");
    }
    const client = this.activeClient ?? this.client;
    if (!client.injectAtToolBoundary) {
      return notDelivered(
        "unsupported",
        "not_supported",
        "Claude client does not support tool-boundary injection",
      );
    }
    const delivered = await client.injectAtToolBoundary(input);
    return delivered
      ? { status: "delivered", mechanism: "active_turn" }
      : notDelivered("active_turn", "no_active_turn");
  }

  async compact(
    sessionId: string,
    fallbackParams?: EngineExecuteParams & { compactAccountScope?: AccountScope },
  ): Promise<CompactedContextUsage | undefined> {
    if (!sessionId) {
      throw new Error("ClaudeEngineAdapter.compact requires sessionId");
    }
    const scope = fallbackParams?.compactAccountScope;
    if (scope && fallbackParams.claudeAccountPoolTarget &&
        (!this.activeAccountId || !allowsAccount(scope, this.activeAccountId))) {
      await this.resetPersistentClientForBackendRollover(fallbackParams.agentSessionId);
    }
    if (!this.activeClient && fallbackParams) {
      try {
        return await this.compactWithFallbackRun(sessionId, fallbackParams);
      } finally {
        // A scoped fallback has a one-shot lease and no previous SDK run context.
        if (scope && fallbackParams.claudeAccountPoolTarget && this.activeClient) {
          await this.resetPersistentClientForBackendRollover(fallbackParams.agentSessionId);
        }
      }
    }
    const client = this.activeClient ?? this.client;
    if (!client.compact) {
      throw new Error("Claude client does not support compact");
    }
    return await client.compact(sessionId);
  }

  /**
   * A runner that was restarted for a fresh turn has no previous run options yet.
   * The turn boundary hands over the next turn's params so compact can build one
   * (including an account-pool lease that must be released afterwards).
   */
  private async compactWithFallbackRun(
    sessionId: string,
    params: EngineExecuteParams,
  ): Promise<CompactedContextUsage | undefined> {
    const client = await this.resolveClient(params.agentSessionId, true);
    const fallback = await this.buildCompactFallbackRunOptions(params);
    try {
      if (!client.compact) {
        throw new Error("Claude client does not support compact");
      }
      const usage = await client.compact(sessionId, fallback.options);
      this.activeAccountId = fallback.options.account?.id;
      return usage;
    } finally {
      await fallback.release?.();
    }
  }

  private async buildCompactFallbackRunOptions(params: EngineExecuteParams): Promise<{
    options: ClaudeRunOptions;
    release?: () => Promise<void>;
  }> {
    const options = this.buildRunOptions(params);
    if (!(this.claudeAccountPoolEnabled && params.claudeAccountPoolTarget === true)) {
      return { options };
    }
    const { sessionId, accountPort } = this.requireAccountPool(params, options, "compact");
    const turnId = params.inputUuid ?? randomUUID();
    const account = await accountPort.select({
      session_id: sessionId,
      turn_id: turnId,
      ...accountSelectionModel(options.model, params.claudeUsageModelId),
      exclude_ids: [],
    });
    if (isAccountPoolExhausted(account)) {
      throw new ClaudePoolError(account);
    }
    let released = false;
    const release = async (): Promise<void> => {
      if (released) return;
      released = true;
      await accountPort.release({
        session_id: sessionId,
        account_id: account.account_id,
        turn_id: turnId,
      });
    };
    return {
      options: {
        ...options,
        env: buildClaudeAccountPoolEnvironment(options.env, account),
        account: { id: account.account_id, source: account.source ?? "local" },
      },
      release,
    };
  }

  private requireAccountPool(
    params: EngineExecuteParams,
    options: ClaudeRunOptions,
    use: "turn" | "compact",
  ): { sessionId: string; accountPort: ClaudeAccountTurnPort } {
    const sessionId = params.agentSessionId;
    const accountPort = this.claudeAccountTurnPort;
    if (!sessionId || !accountPort) {
      throw new Error(`Claude account pool ${use} is missing session, model, or account service`);
    }
    assertClaudeAccountPoolOverrides(params.extraEnv);
    if (options.env && Object.hasOwn(options.env, "ANTHROPIC_BASE_URL")) {
      throw new Error("Claude account pool does not allow ANTHROPIC_BASE_URL");
    }
    return { sessionId, accountPort };
  }

  private async reportAccountAuthFailure(
    accountPort: ClaudeAccountTurnPort,
    account: ClaudeAccountSelectionResult,
    sessionId: string,
    credential: ClaudeExcludedCredential | null,
  ): Promise<void> {
    try {
      await accountPort.reportAuthFailure({
        account_id: account.account_id,
        session_id: sessionId,
        observed_at: new Date().toISOString(),
        ...(credential ? { token_fingerprint: credential.token_fingerprint } : {}),
      });
    } catch (err) {
      this.logger.warn({ err }, "Failed to report Claude account authentication failure");
    }
  }

  async backgroundClaudeRuntimeTasks(
    toolUseId?: string,
  ): Promise<ClaudeBackgroundTaskControlResult> {
    const client = this.activeClient ?? this.client;
    if (!client.backgroundClaudeRuntimeTasks) {
      return {
        status: "not_supported",
        message: "Claude client does not support background task control",
      };
    }
    return await client.backgroundClaudeRuntimeTasks(toolUseId);
  }

  async detachedClaudeRuntimeActivity(): Promise<ClaudePersistentRuntimeActivity | null> {
    const client = this.activeClient ?? this.client;
    return client.persistentRuntimeActivity?.() ?? null;
  }

  async stopClaudeRuntimeTask(taskId: string): Promise<ClaudeBackgroundTaskControlResult> {
    const client = this.activeClient ?? this.client;
    if (!client.stopClaudeRuntimeTask) {
      return {
        status: "not_supported",
        message: "Claude client does not support background task control",
      };
    }
    return await client.stopClaudeRuntimeTask(taskId);
  }

  async deliverInputResponse(
    requestId: string,
    answers: Record<string, unknown>,
  ): Promise<InputResponseDeliveryResult> {
    const current = this.inputRequests.get(requestId);
    if (current === undefined) {
      return { status: "request_not_pending" };
    }
    if (current === "expired") {
      return { status: "expired" };
    }
    if (current === "responded") {
      return { status: "already_responded" };
    }
    const client = this.activeClient ?? this.client;
    if (!client.sendControlFrame) {
      return {
        status: "not_supported",
        message: "Claude client does not support input responses",
      };
    }

    const delivered = await this.sendControlFrame(inputResponseControlFrame(requestId, answers));
    if (!delivered) {
      return { status: "request_not_pending" };
    }
    this.inputRequests.set(requestId, "responded");
    return { status: "delivered" };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.currentTurn) {
      this.currentTurn.abort();
      this.currentTurn = null;
    }
    this.inputRequests.clear();
    if (!this.persistentSessionRegistry) {
      await this.client.close?.();
    } else if (this.persistentSessionId) {
      if (this.claudeAccountPoolEnabled) {
        await this.persistentSessionRegistry.close(this.persistentSessionId, "shutdown");
      } else {
        this.persistentSessionRegistry.release(this.persistentSessionId);
      }
    }
    this.activeClient = null;
    await this.activeExecution?.catch((error) => {
      this.logger.warn({ err: error }, "Claude execution ended during adapter close");
    });
    this.claudeAccountTurnState?.close?.();
  }

  private buildRunOptions(
    params: EngineExecuteParams,
    channel?: InProcessRunnerFrameChannel,
    signal?: AbortSignal,
  ): ClaudeRunOptions {
    const model = normalizeClaudeModel(params.model);
    const claudeEffort = toClaudeSdkEffort(params.reasoningEffort);
    if (params.reasoningEffort && !claudeEffort) {
      this.logger.warn(
        { model, reasoningEffort: params.reasoningEffort },
        "ClaudeEngineAdapter: effort not expressible for Claude; using backend default",
      );
    }
    const env = withScratchWorkspaceEnv(
      buildClaudeEnvironment({
        processEnv: this.processEnv,
        extraEnv: params.extraEnv,
      }),
      {
        workspaceDir: this.workspaceDir,
        agentId: this.agentId,
        agentCommonFilesDir: this.processEnv?.[AGENT_COMMON_FILES_DIR_ENV],
      },
    );
    const mcpConfigDirectory = this.sessionDirectory
      ?? (this.stateDirectory !== undefined && params.agentSessionId
        ? runnerProcessPaths(this.stateDirectory, params.agentSessionId).sessionDirectory
        : undefined);
    return {
      prompt: params.prompt,
      ...(params.inputUuid ? { inputUuid: params.inputUuid } : {}),
      ...(params.turnOrigin ? { turnOrigin: params.turnOrigin } : {}),
      ...(params.agentSessionId ? { agentSessionId: params.agentSessionId } : {}),
      workspaceDir: this.workspaceDir,
      ...(params.imageAttachmentPaths !== undefined
        ? { imageAttachmentPaths: params.imageAttachmentPaths }
        : {}),
      ...(params.resumeSessionId ? { resumeSessionId: params.resumeSessionId } : {}),
      ...(model ? { model } : {}),
      ...(claudeEffort ? { effort: claudeEffort } : {}),
      ...(params.systemPrompt ? { systemPrompt: params.systemPrompt } : {}),
      ...(params.claudeSystemPromptBlocks?.length
        ? { systemPromptBlocks: params.claudeSystemPromptBlocks }
        : {}),
      ...(params.explicitTools ? {
        explicitTools: params.explicitTools,
        allowedTools: params.explicitTools.map(name => "mcp__soulstream__" + name),
        sandboxAllowedTools: params.allowedTools,
      } : params.allowedTools !== undefined ? { allowedTools: params.allowedTools } : {}),
      ...(params.disallowedTools !== undefined ? { disallowedTools: params.disallowedTools } : {}),
      ...(params.maxTurns !== undefined ? { maxTurns: params.maxTurns } : {}),
      ...(params.useMcp !== undefined ? { useMcp: params.useMcp } : {}),
      ...(this.resolvedMcpServers !== undefined
        ? { resolvedMcpServers: this.resolvedMcpServers }
        : {}),
      ...(this.internalMcpUrl ? { internalMcpUrl: this.internalMcpUrl } : {}),
      ...(params.claudePermissionMode !== undefined
        ? { claudePermissionMode: params.claudePermissionMode }
        : {}),
      ...(params.claudeAutoMemoryEnabled !== undefined
        ? { autoMemoryEnabled: params.claudeAutoMemoryEnabled }
        : {}),
      ...(params.summaryRun ? { summaryRun: true } : {}),
      ...(params.explicitTools || params.summaryRun ? {
        resolvedMcpServers: (this.resolvedMcpServers ?? []).filter(server => isSoulstreamInternalMcpServer(server) ||
          (!params.summaryRun && this.isolation?.spec.systemFilesOnly === true && server.type !== "stdio" && server.allow_in_sandbox === true)),
      } : {}),
      env,
      ...(params.scheduleToolUseEnabled && params.agentSessionId && channel && signal
        ? {
            runnerRequest: (frame: Extract<RunnerEventFrame, { kind: "request" }>) =>
              channel.request(frame, {
                signal,
                timeoutMs: frame.timeoutMs ?? DEFAULT_RUNNER_REQUEST_TIMEOUT_MS,
              }),
          }
        : {}),
      ...(this.trackChildExit ? { trackChildExit: true } : {}),
      ...(this.isolation ? { isolation: this.isolation } : {}),
      ...(mcpConfigDirectory !== undefined ? { mcpConfigDirectory } : {}),
    };
  }

  private async resolveClient(
    agentSessionId: string | undefined,
    afterPreviousClose = false,
  ): Promise<ClaudeClient> {
    if (!this.persistentSessionRegistry) return this.client;
    if (!agentSessionId) {
      throw new Error("Persistent Claude runtime requires agentSessionId");
    }
    if (!afterPreviousClose && this.persistentSessionId === agentSessionId && this.activeClient) {
      return this.activeClient;
    }
    if (
      this.persistentSessionId
      && this.persistentSessionId !== agentSessionId
    ) {
      throw new Error(
        `ClaudeEngineAdapter cannot switch persistent session: ${this.persistentSessionId} -> ${agentSessionId}`,
      );
    }
    const client = afterPreviousClose && this.persistentSessionRegistry.acquireAfterClose
      ? await this.persistentSessionRegistry.acquireAfterClose(agentSessionId)
      : this.persistentSessionRegistry.acquire(agentSessionId);
    this.persistentSessionId = agentSessionId;
    this.activeClient = client;
    return client;
  }

  private async resolveAccountTurnId(params: EngineExecuteParams): Promise<string> {
    const durableInputId = params.inputUuid
      ?? params.runnerInterventionId
      ?? params.runnerInterventionIds?.[0];
    if (durableInputId) return durableInputId;
    return this.claudeAccountTurnState?.read()?.turn_id ?? randomUUID();
  }

  private async clearAccountTurnIfCurrent(turnId: string): Promise<void> {
    const current = this.claudeAccountTurnState?.read();
    if (!current || current.turn_id === turnId) {
      await this.claudeAccountTurnState?.clear(turnId);
    }
  }

  private async resetPersistentClientForBackendRollover(
    agentSessionId: string | undefined,
  ): Promise<void> {
    if (!this.persistentSessionRegistry) return;
    if (!agentSessionId) {
      throw new Error("Persistent Claude backend rollover requires agentSessionId");
    }
    if (this.persistentSessionId && this.persistentSessionId !== agentSessionId) {
      throw new Error(
        `Claude backend rollover session mismatch: ${this.persistentSessionId} -> ${agentSessionId}`,
      );
    }
    await this.persistentSessionRegistry.close(agentSessionId, "backend_rollover");
    this.persistentSessionId = null;
    this.activeClient = null;
    this.activeAccountId = undefined;
    this.inputRequests.clear();
  }

  private waitForTransient429RetryDelay(
    delayMs: number,
    signal: AbortSignal,
  ): Promise<boolean> {
    if (signal.aborted || this.closed) return Promise.resolve(false);
    if (delayMs <= 0) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (ready: boolean): void => {
        if (timer !== undefined) clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        resolve(ready);
      };
      const onAbort = (): void => finish(false);
      timer = setTimeout(() => finish(!this.closed), delayMs);
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  private trackInputRequest(event: ClaudeClientEvent): void {
    if (event.type === "input_request") {
      if (!this.inputRequests.has(event.requestId)) {
        this.inputRequests.set(event.requestId, "pending");
      }
      return;
    }
    if (event.type === "input_request_responded") {
      this.inputRequests.set(event.requestId, "responded");
      return;
    }
    if (event.type === "input_request_expired") {
      if (this.inputRequests.get(event.requestId) !== "responded") {
        this.inputRequests.set(event.requestId, "expired");
      }
    }
  }
}

class ClaudeClientFatalEventError extends Error {}

/**
 * CLI가 일시적 429로 턴을 끝낼 때 방출하는 합성 실패 이벤트인지 판별한다.
 * 재시도가 성공하면 이 이벤트들은 소비자에게 보이지 않아야 한다.
 */
function isTransient429SyntheticFailureEvent(event: ClaudeClientEvent): boolean {
  if (event.type === "assistant_error") {
    return event.errorType === "rate_limit" && event.model === "<synthetic>";
  }
  if (event.type === "text") {
    return event.text.trimStart().startsWith("API Error:")
      && isTransientClaude429ErrorMessage(event.text);
  }
  if (event.type === "result") {
    return event.success === false
      && isTransientClaude429ErrorMessage(event.error ?? event.output);
  }
  return false;
}

function nowSeconds(): number {
  return Date.now() / 1000;
}

export const claudeEngineEventMetadata = engineEventMetadata;
