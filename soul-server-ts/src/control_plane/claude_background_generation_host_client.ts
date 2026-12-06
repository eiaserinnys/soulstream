import type {
  ClaudeBackgroundTaskGenerationRow,
  ObserveClaudeBackgroundTaskGenerationParams,
  ResolveClaudeBackgroundTaskGenerationResult,
  TerminalizeClaudeBackgroundTaskGenerationParams,
  TerminalizeClaudeBackgroundTaskGenerationResult,
} from "@soulstream/mcp-contract";
import {
  ORCH_HOST_REQUEST_TIMEOUT_MS,
  requestHostOperationWithRetry,
  type PersistenceHostTransport,
} from "./persistence_host_transport.js";

export const CLAUDE_BACKGROUND_GENERATION_RETRY_DELAYS_MS = [
  500, 1_000, 2_000, 4_000, 8_000, 12_000, 15_000, 15_000, 15_000, 15_000,
] as const;

type GenerationOperation =
  | "observe_background_generation" | "terminalize_background_generation" | "get_background_generation"
  | "active_background_generations_for_node" | "active_background_generations_for_execution"
  | "resolve_background_generation";

type GenerationRow = ClaudeBackgroundTaskGenerationRow;

export class ClaudeBackgroundGenerationHostClient {
  constructor(
    private readonly transport: PersistenceHostTransport,
    private readonly retryDelaysMs: readonly number[] =
      CLAUDE_BACKGROUND_GENERATION_RETRY_DELAYS_MS,
  ) {}

  /** A failed observation is swallowed by the caller, but the turn still waits for it. */
  observe(params: ObserveClaudeBackgroundTaskGenerationParams) {
    return this.retried<GenerationRow>("observe_background_generation", [params], 2_000);
  }

  terminalize(params: TerminalizeClaudeBackgroundTaskGenerationParams) {
    return this.retried<TerminalizeClaudeBackgroundTaskGenerationResult>(
      "terminalize_background_generation", [params], ORCH_HOST_REQUEST_TIMEOUT_MS,
    );
  }

  get(sourceNode: string, sessionId: string, sdkSessionId: string, taskId: string, initiatingToolUseId: string) {
    return this.once<GenerationRow | null>(
      "get_background_generation", [sourceNode, sessionId, sdkSessionId, taskId, initiatingToolUseId],
    );
  }

  activeForNode(params: { sourceNode: string; updatedBefore: Date; limit: number }) {
    return this.once<GenerationRow[]>("active_background_generations_for_node", [params]);
  }

  activeForExecution(sourceNode: string, sessionId: string,
    runnerRegistrationId: string, executionCommandId: string, limit = 1_000) {
    return this.once<GenerationRow[]>(
      "active_background_generations_for_execution",
      [sourceNode, sessionId, runnerRegistrationId, executionCommandId, limit],
    );
  }

  /** The resolve read has no side effects, so a lost response is safe to retry. */
  resolve(sourceNode: string, sessionId: string, sdkSessionId: string, taskId: string) {
    return this.retried<ResolveClaudeBackgroundTaskGenerationResult>(
      "resolve_background_generation", [sourceNode, sessionId, sdkSessionId, taskId], ORCH_HOST_REQUEST_TIMEOUT_MS,
    );
  }

  private once<T>(operation: GenerationOperation, args: unknown[]): Promise<T> {
    return this.transport.request<T>("claude-runtime", operation, args);
  }

  private retried<T>(operation: GenerationOperation, args: unknown[], timeoutMs: number): Promise<T> {
    return requestHostOperationWithRetry<T>(this.transport, "claude-runtime", operation, args, {
      timeoutMs,
      attempts: this.retryDelaysMs.length + 1,
      retryDelaysMs: this.retryDelaysMs,
    });
  }
}
