import { randomUUID } from "node:crypto";
import { access, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import nodeProcess from "node:process";
import { join, resolve } from "node:path";
import type { Logger } from "pino";
import type { ResolvedMcpServer } from "../../mcp_config_service.js";
import type { ModelCatalogConfig } from "@soulstream/model-catalog";
import { runnerProcessPaths } from "../../runner/runner_process_paths.js";
import { engineEventFrame, type RunnerEventFrame } from "../../runner/frame_protocol.js";
import type { InProcessRunnerFrameChannel } from "../../runner/in_process_frame_channel.js";
import { sseEventsFromRunnerFrames } from "../../runner/engine_event_stream.js";
import type {
  ClaudePermissionMode,
  EngineExecuteParams,
  EngineInterventionResult,
  EnginePort,
  EngineUserInput,
  SSEEventPayload,
} from "../protocol.js";
import { AGENT_COMMON_FILES_DIR_ENV, withScratchWorkspaceEnv } from "../scratch_workspace_env.js";
import { antigravityMcpGatewayUpstreams, writeAntigravityMcpGatewayConfig } from "./agent_definition.js";
import { antigravityTurnCostUsd } from "../list_price.js";
import { ANTIGRAVITY_QUOTA_ERROR_CODE } from "../usage_limit_stop.js";
import {
  addAntigravityUsage,
  AntigravityEventMapper,
  type AntigravityFirstCall,
  type AntigravityUsage,
  type AntigravityGenerationUsage,
} from "./events.js";
import { antigravityEnvironment } from "../antigravity_env.js";
import { resolveAntigravityMcpGatewayLaunch } from "./mcp_schema_proxy_launch.js";
import { antigravityGatewayServerName, antigravityInternalServerName } from "./mcp_gateway.js";
import { isSoulstreamInternalMcpServer } from "../soulstream_internal_mcp.js";
import { antigravityArguments, antigravityUserMessage } from "./params.js";
import { launchAntigravityProcess } from "./process.js";
import {
  ANTIGRAVITY_QUOTA_STALL_MS,
  ANTIGRAVITY_QUOTA_STALL_POLL_MS,
  AntigravityQuotaStallWatch,
} from "./quota_stall_watch.js";
import { antigravityWorkspacePaths, prepareAntigravityWorkspaceLink, writeAntigravityDefaultWorkspace } from "./default_workspace.js";

const ANTIGRAVITY_INVALID_ARGUMENT_400 = /INVALID_ARGUMENT \(code 400\)/;
// agy checks --effort against a model list it fetches at start. When that fetch
// goes wrong it rejects a pair it accepts seconds earlier and later.
const ANTIGRAVITY_EFFORT_REJECTED = /invalid model selection \(.*\): --effort is not supported for model/;
type AntigravityRetry = { kind: "resume"; sessionId: string } | { kind: "relaunch" };
const ANTIGRAVITY_CONTINUATION_PROMPT =
  "일시적 API 400 오류로 직전 응답이 중단되었습니다. 이미 끝낸 도구 작업은 반복하지 말고 직전 요청에 이어서 계속 진행하세요.";

export interface AntigravityAdapterOptions {
  workspaceDir: string;
  agentId: string;
  /** Child runner already knows its session directory. In-process callers pass the state root. */
  sessionDirectory?: string;
  stateDirectory?: string;
  executablePath?: string;
  processEnv: NodeJS.ProcessEnv;
  httpGatewayEnabled?: boolean;
  resolvedMcpServers?: ResolvedMcpServer[];
  internalMcpUrl?: string;
  /** Effective tool policy carried by the engine factory; turn parameters take precedence. */
  allowedTools?: string[];
  disallowedTools?: string[];
  claudePermissionMode?: ClaudePermissionMode;
  /** Profile workspace whose `.claude/agents/*.md` become agy subagent definitions. */
  profileWorkspaceDir?: string;
  /** Latest catalogue snapshot; read once per terminal event. */
  getModelCatalog?: () => ModelCatalogConfig;
  /** Test-only overrides for the 429 quota-stall watch. */
  quotaStallMs?: number;
  quotaStallPollIntervalMs?: number;
}

export class AntigravityEngineAdapter implements EnginePort {
  readonly backendId = "antigravity" as const;
  readonly workspaceDir: string;
  private closed = false;
  private executing = false;
  private active?: { process: ReturnType<typeof launchAntigravityProcess>; cleanedUp: Promise<unknown> };
  private usageCarry?: AntigravityUsage;
  private firstCallCarry?: AntigravityFirstCall;
  private generationUsageCarry?: AntigravityGenerationUsage;
  private lastContextCarry?: number;
  private nativeSessionCarry?: string;
  private resumeStructureCarry?: boolean;

  private mergeGenerationUsage(mapper: AntigravityEventMapper, resumeStructure: boolean): AntigravityGenerationUsage | undefined {
    const previous = this.generationUsageCarry;
    const current = mapper.generationUsage;
    if (!previous && current.model_call_count === 0) return undefined;
    const connected = previous && this.nativeSessionCarry !== undefined
      && this.nativeSessionCarry === mapper.nativeSessionId
      && this.resumeStructureCarry === true && resumeStructure
      && this.lastContextCarry !== undefined && mapper.firstContextTokens !== undefined
      && mapper.firstContextTokens >= this.lastContextCarry;
    return {
      model_call_count: (previous?.model_call_count ?? 0) + current.model_call_count,
      context_growth_tokens: (previous?.context_growth_tokens ?? 0) + current.context_growth_tokens
        + (connected ? mapper.firstContextTokens! - this.lastContextCarry! : 0),
      context_growth_samples: (previous?.context_growth_samples ?? 0) + current.context_growth_samples
        + (connected ? 1 : 0),
    };
  }

  private clearGenerationCarry(): void {
    this.generationUsageCarry = undefined;
    this.lastContextCarry = undefined;
    this.nativeSessionCarry = undefined;
    this.resumeStructureCarry = undefined;
  }

  constructor(private readonly options: AntigravityAdapterOptions, private readonly logger: Logger) {
    this.workspaceDir = options.workspaceDir;
  }

  execute(params: EngineExecuteParams): AsyncIterable<SSEEventPayload> {
    return sseEventsFromRunnerFrames(this.executeFrames(params));
  }

  async executeToFrameChannel(params: EngineExecuteParams, channel: InProcessRunnerFrameChannel): Promise<void> {
    for await (const frame of this.executeFrames(params)) await channel.emit(frame);
  }

  async *executeFrames(params: EngineExecuteParams): AsyncIterable<RunnerEventFrame> {
    if (this.closed) throw new Error("Antigravity engine is closed");
    if (this.executing) throw new Error("Antigravity engine already has an active turn");
    this.executing = true;
    let current = params;
    let allowResume = true;
    let allowRelaunch = true;
    let attempt = this.executeAttempt(current, allowResume, allowRelaunch);
    try {
      while (true) {
        const next = await attempt.next();
        if (!next.done) {
          yield next.value;
          continue;
        }
        const retry = next.value;
        if (retry === undefined) return;
        if (retry.kind === "relaunch") {
          allowRelaunch = false;
          yield engineEventFrame({
            type: "progress",
            text: "Antigravity가 시작 전에 모델 선택을 거부해 같은 입력으로 한 번 다시 시작합니다",
          });
        } else {
          allowResume = false;
          current = {
            ...params,
            resumeSessionId: retry.sessionId,
            systemPrompt: undefined,
            prompt: ANTIGRAVITY_CONTINUATION_PROMPT,
          };
          yield engineEventFrame({
            type: "progress",
            text: "일시적 Gemini 400(INVALID_ARGUMENT) 오류로 같은 대화를 한 번 이어 갑니다",
          });
        }
        attempt = this.executeAttempt(current, allowResume, allowRelaunch);
      }
    } finally {
      await attempt.return(undefined);
      this.executing = false;
    }
  }

  private async *executeAttempt(
    params: EngineExecuteParams,
    allowResume: boolean,
    allowRelaunch: boolean,
  ): AsyncGenerator<RunnerEventFrame, AntigravityRetry | undefined> {
    const resumeStructure = Boolean(params.resumeSessionId) && params.systemPrompt === undefined;
    const internalServerName = this.options.resolvedMcpServers?.find(
      server => isSoulstreamInternalMcpServer({ name: server.name, type: server.type }),
    )?.name;
    const mapper = new AntigravityEventMapper(
      randomUUID(),
      Boolean(params.resumeSessionId),
      antigravityGatewayServerName(this.options.agentId),
      this.options.getModelCatalog,
      params.resumeSessionId,
      internalServerName === undefined ? undefined
        : { alias: antigravityInternalServerName(this.options.agentId), name: internalServerName },
    );
    let process: ReturnType<typeof launchAntigravityProcess> | undefined;
    let activeGatewayPath: string | undefined;
    let watch: AntigravityQuotaStallWatch | undefined;
    try {
      if (!this.options.executablePath) throw new Error("Antigravity CLI not found; configure AGY_CLI_PATH or install agy on this node");
      if (!params.agentSessionId) throw new Error("Antigravity agentSessionId is required");
      const sessionDirectory = this.options.sessionDirectory ?? runnerProcessPaths(this.options.stateDirectory!, params.agentSessionId).sessionDirectory;
      const logPath = join(sessionDirectory, "antigravity.log");
      antigravityArguments(params, logPath, undefined, sessionDirectory);
      await mkdir(sessionDirectory, { recursive: true, mode: 0o700 });
      const gatewayConfigPath = join(sessionDirectory, "antigravity-mcp-gateway.json");
      const upstreams = antigravityMcpGatewayUpstreams({
        resolvedMcpServers: this.options.resolvedMcpServers, useMcp: params.useMcp, logger: this.logger,
        disallowedTools: params.disallowedTools ?? this.options.disallowedTools,
      });
      const token = this.options.processEnv.AUTH_BEARER_TOKEN;
      const gateway = upstreams.length && token && this.options.internalMcpUrl && this.options.httpGatewayEnabled
        ? { token, turn: randomUUID() }
        : undefined;
      const stdioGateway = upstreams.length && !gateway
        ? { ...resolveAntigravityMcpGatewayLaunch(import.meta.url, nodeProcess.execPath), configPath: gatewayConfigPath }
        : undefined;
      const launchEnv = withScratchWorkspaceEnv(
        {
          ...Object.fromEntries(Object.entries(this.options.processEnv).filter(
            (entry): entry is [string, string] => entry[1] !== undefined,
          )),
          ...params.extraEnv,
        },
        {
          workspaceDir: this.workspaceDir,
          agentId: this.options.agentId,
          agentCommonFilesDir: this.options.processEnv[AGENT_COMMON_FILES_DIR_ENV],
        },
      );
      if (params.useMcp !== false) await writeAntigravityMcpGatewayConfig(gatewayConfigPath, upstreams);
      const effectiveAllowedTools = params.allowedTools ?? this.options.allowedTools;
      const effectivePermissionMode = params.claudePermissionMode ?? this.options.claudePermissionMode;
      const restrictedAllowedTools = effectivePermissionMode === "dontAsk" && Array.isArray(effectiveAllowedTools)
        ? effectiveAllowedTools
        : undefined;
      if (gateway) {
        activeGatewayPath = join(sessionDirectory, "antigravity-mcp-active.json");
        await writeFile(activeGatewayPath, JSON.stringify({
          version: 1, servers: upstreams, turn: gateway.turn, pid: nodeProcess.pid,
          sessionId: params.agentSessionId, workspaceDir: this.workspaceDir, allowed: restrictedAllowedTools,
          env: antigravityEnvironment(launchEnv),
          denied: params.disallowedTools ?? this.options.disallowedTools ?? [],
        }), { mode: 0o600 });
      }
      const markerPath = join(sessionDirectory, "antigravity-default-conversation");
      let markedConversation: string | undefined;
      try { markedConversation = await readFile(markerPath, "utf8"); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      if (params.resumeSessionId && params.resumeSessionId !== markedConversation
        && params.resumeSessionId !== params.antigravityDefaultConversationId) {
        throw new Error("Antigravity conversation is not recorded as a default conversation; start a new generation");
      }
      if (!params.resumeSessionId) await rm(markerPath, { force: true });
      const paths = antigravityWorkspacePaths(await realpath(sessionDirectory), await realpath(this.workspaceDir), homedir());
      let instructionsPresent = true;
      try { await access(join(paths.physical, "instructions", "chunk-000000.txt")); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        instructionsPresent = false;
      }
      const fresh = !params.resumeSessionId || !instructionsPresent;
      if (fresh && params.systemPrompt === undefined) {
        throw new Error(params.resumeSessionId
          ? "Antigravity workspace instructions are missing; rebuild the session context before starting"
          : "이 세션은 첫 턴에서 대화를 만들지 못했습니다. 새 세션을 시작해 주십시오.");
      }
      await prepareAntigravityWorkspaceLink(paths);
      const workspaceDirectory = paths.addDir;
      if (paths.fallback) this.logger.warn({ cwd: this.workspaceDir, workspaceDirectory }, "Antigravity workspace order fallback: ordered path is not suitable for the profile workspace");
      await writeAntigravityDefaultWorkspace({
        directory: paths.physical, fresh,
        agentId: this.options.agentId, agentSessionId: params.agentSessionId,
        systemPrompt: params.systemPrompt ?? "", gateway, stdioGateway,
        resolvedMcpServers: this.options.resolvedMcpServers, internalMcpUrl: this.options.internalMcpUrl,
        useMcp: params.useMcp,
        allowedTools: restrictedAllowedTools, disallowedTools: params.disallowedTools ?? this.options.disallowedTools,
        parentConversationFile: resolve(markerPath),
        protectedPaths: [resolve(sessionDirectory), paths.physical, paths.ordered],
        profileWorkspaceDir: this.options.profileWorkspaceDir ?? this.options.workspaceDir, logger: this.logger,
      });
      if (params.resumeSessionId) await writeFile(markerPath, params.resumeSessionId, { mode: 0o600 });
      await rm(logPath, { force: true });
      process = launchAntigravityProcess({ executablePath: this.options.executablePath,
        args: antigravityArguments(params, logPath, undefined, workspaceDirectory),
        cwd: this.workspaceDir,
        env: launchEnv,
        input: antigravityUserMessage(params.prompt), logger: this.logger,
      });
      const cleanedUp = process.done;
      this.active = { process, cleanedUp };
      const launched = process;
      watch = new AntigravityQuotaStallWatch({
        logPath,
        stallMs: this.options.quotaStallMs ?? ANTIGRAVITY_QUOTA_STALL_MS,
        pollIntervalMs: this.options.quotaStallPollIntervalMs ?? ANTIGRAVITY_QUOTA_STALL_POLL_MS,
        logger: this.logger,
        onStall: (message, elapsedMs) => {
          if (!launched.abort()) return;
          mapper.forceFailure(message);
          this.logger.warn({ agentSessionId: params.agentSessionId, elapsedMs },
            "Antigravity quota stall after 429 error; aborting turn");
        },
      });
      watch.start();
      for await (const raw of process.events) {
        watch.recordStdoutEvent();
        for (const event of mapper.accept(raw)) {
          watch.recordEvent(event);
          if (event.type === "session") await writeFile(markerPath, event.session_id, { mode: 0o600 });
          yield engineEventFrame(event);
        }
      }
      const exit = await process.done;
      await cleanedUp;
      await watch.stop();
      const terminalEvents = mapper.terminal(exit, process.interruptSignalled);
      const generationUsage = this.mergeGenerationUsage(mapper, resumeStructure);
      const lastTerminal = terminalEvents.at(-1);
      const resumable = allowResume && !process.interruptSignalled
        && lastTerminal?.type === "error" && lastTerminal.fatal === true
        && ANTIGRAVITY_INVALID_ARGUMENT_400.test(lastTerminal.message)
        && lastTerminal.error_code !== ANTIGRAVITY_QUOTA_ERROR_CODE
        && mapper.nativeSessionId !== undefined
        && mapper.generationUsage.model_call_count >= 2;
      // Nothing was sent to the model, so the same input can start again.
      const relaunchable = allowRelaunch && !process.interruptSignalled
        && lastTerminal?.type === "error" && lastTerminal.fatal === true
        && ANTIGRAVITY_EFFORT_REJECTED.test(lastTerminal.message)
        && mapper.nativeSessionId === undefined
        && mapper.generationUsage.model_call_count === 0;
      if (terminalEvents.length > 0 && !resumable && !relaunchable) {
        const usage = addAntigravityUsage(this.usageCarry, mapper.usage);
        const firstCall = this.firstCallCarry ?? mapper.firstCall ?? undefined;
        this.usageCarry = undefined;
        this.firstCallCarry = undefined;
        this.clearGenerationCarry();
        const catalog = this.options.getModelCatalog?.();
        const turnCostUsd = usage && catalog
          ? antigravityTurnCostUsd(catalog, usage, mapper.model)
          : undefined;
        for (let i = 0; i < terminalEvents.length; i += 1) {
          const event = terminalEvents[i]!;
          const isLast = i === terminalEvents.length - 1;
          yield engineEventFrame({
            ...event,
            ...(isLast && usage
              ? {
                  usage,
                  ...(firstCall ? { first_call: firstCall } : {}),
                  ...(turnCostUsd !== undefined ? { turn_cost_usd: turnCostUsd } : {}),
                }
              : {}),
            ...(isLast && generationUsage ? { generation_usage: generationUsage } : {}),
          } as SSEEventPayload);
        }
      } else {
        this.usageCarry = addAntigravityUsage(this.usageCarry, mapper.usage);
        this.firstCallCarry ??= mapper.firstCall ?? undefined;
        this.generationUsageCarry = generationUsage;
        if (mapper.lastContextTokens > 0) {
          this.lastContextCarry = mapper.lastContextTokens;
          this.nativeSessionCarry = mapper.nativeSessionId;
          this.resumeStructureCarry = resumeStructure;
        }
      }
      if (relaunchable) {
        this.logger.warn({ agentSessionId: params.agentSessionId, message: lastTerminal.message },
          "Antigravity rejected the model selection before starting; relaunching once");
        return { kind: "relaunch" };
      }
      return resumable ? { kind: "resume", sessionId: mapper.nativeSessionId! } : undefined;
    } catch (error) {
      await watch?.stop();
      if (process) { process.interrupt(); await process.done; }
      const usage = addAntigravityUsage(this.usageCarry, mapper.usage);
      const firstCall = this.firstCallCarry ?? mapper.firstCall ?? undefined;
      const generationUsage = this.mergeGenerationUsage(mapper, resumeStructure);
      this.usageCarry = undefined;
      this.firstCallCarry = undefined;
      this.clearGenerationCarry();
      const catalog = this.options.getModelCatalog?.();
      const turnCostUsd = usage && catalog
        ? antigravityTurnCostUsd(catalog, usage, mapper.model)
        : undefined;
      yield engineEventFrame({ type: "error", fatal: true,
        message: error instanceof Error ? error.message : String(error), timestamp: Date.now() / 1000,
        ...(mapper.model ? { model: mapper.model } : {}), ...(usage ? { usage } : {}),
        ...(firstCall ? { first_call: firstCall } : {}),
        ...(generationUsage ? { generation_usage: generationUsage } : {}),
        ...(turnCostUsd !== undefined ? { turn_cost_usd: turnCostUsd } : {}),
      });
      return undefined;
    } finally {
      if (activeGatewayPath) await rm(activeGatewayPath, { force: true });
      await watch?.stop();
      // If a frame consumer stops early, keep ownership until the CLI closes.
      if (process) { process.interrupt(); await process.done; }
      this.active = undefined;
    }
  }

  async intervene(_input: EngineUserInput): Promise<EngineInterventionResult> {
    if (!await this.interrupt()) return { status: "not_delivered", mechanism: "interrupt_then_next_turn", reason: "no_active_turn" };
    return { status: "not_delivered", mechanism: "interrupt_then_next_turn", reason: "next_turn_required" };
  }

  async interrupt(): Promise<boolean> { return this.active?.process.interrupt() ?? false; }

  async close(): Promise<void> {
    this.closed = true;
    if (this.active) {
      this.active.process.interrupt();
      await this.active.cleanedUp;
    }
  }
}
