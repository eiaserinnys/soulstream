import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";

import { verifyServiceBearerAuthorization } from "../auth/service_bearer.js";
import type { NodeCredentialResolver } from "../node_credentials/types.js";
import {
  CODEX_REASONING_EFFORTS,
  CodexEphemeralExecutionError,
  type CodexEphemeralExecutor,
} from "./codex_ephemeral_executor.js";
import {
  ANTIGRAVITY_REASONING_EFFORTS,
  AntigravityEphemeralExecutionError,
  type AntigravityEphemeralExecutor,
} from "./antigravity_ephemeral_executor.js";
import {
  CLAUDE_REASONING_EFFORTS,
  ClaudeEphemeralExecutionError,
  type ClaudeEphemeralExecutor,
  type ClaudeReasoningEffort,
} from "./claude_ephemeral_executor.js";
import { EPHEMERAL_LLM_BACKENDS, type EphemeralLlmBackend } from "./ephemeral_model.js";

export const EPHEMERAL_LLM_EXTERNAL_CONCURRENCY_LIMIT = 1;
export const EPHEMERAL_LLM_MAX_TIMEOUT_MS = 120_000;

export type EphemeralLlmRouteOptions = {
  readonly authBearerToken: string;
  readonly environment?: string;
  readonly nodeCredentials: NodeCredentialResolver | null;
  readonly generator: Pick<CodexEphemeralExecutor, "generate">;
  readonly antigravityGenerator?: Pick<AntigravityEphemeralExecutor, "generate">;
  readonly antigravityEnabled?: () => boolean;
  readonly claudeGenerator?: Pick<ClaudeEphemeralExecutor, "generate">;
  readonly resolveModel?: (backend: EphemeralLlmBackend, model: string) => string;
};

export const ephemeralLlmRouteAuthRequirements = {
  "POST /api/llm/ephemeral": true,
} as const;

const requestSchema = z.object({
  backend: z.enum(EPHEMERAL_LLM_BACKENDS).default("codex"),
  prompt: z.string().trim().min(1),
  model: z.string().trim().min(1),
  reasoning_effort: z.enum(CODEX_REASONING_EFFORTS).default("medium"),
  output_schema: z.record(z.string(), z.unknown()).optional(),
  timeout_ms: z.number().int().positive().max(EPHEMERAL_LLM_MAX_TIMEOUT_MS)
    .default(EPHEMERAL_LLM_MAX_TIMEOUT_MS),
  max_attempts: z.number().int().min(1).max(3).default(1),
  purpose: z.string().trim().min(1).max(100).optional(),
}).strict().superRefine((value, context) => {
  if (value.backend === "antigravity" &&
    !ANTIGRAVITY_REASONING_EFFORTS.some(effort => effort === value.reasoning_effort)) {
    context.addIssue({ code: "custom", path: ["reasoning_effort"], message: "Antigravity supports low, medium, or high effort" });
  }
  if (value.backend === "claude" &&
    !CLAUDE_REASONING_EFFORTS.some(effort => effort === value.reasoning_effort)) {
    context.addIssue({ code: "custom", path: ["reasoning_effort"], message: "Claude supports low, medium, high, xhigh, or max effort" });
  }
});

export function registerEphemeralLlmRoutes(
  app: FastifyInstance,
  options: EphemeralLlmRouteOptions,
): void {
  app.post("/api/llm/ephemeral", async (request, reply) => {
    const authorization = verifyServiceBearerAuthorization(
      request.headers.authorization,
      {
        configuredToken: options.authBearerToken,
        environment: options.environment,
        nodeCredentials: options.nodeCredentials,
      },
    );
    if (!authorization.ok) {
      return errorReply(
        reply,
        authorization.statusCode,
        "UNAUTHORIZED",
        `bearer token is ${authorization.reason}`,
      );
    }
    const parsed = requestSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return errorReply(
        reply,
        422,
        "INVALID_EPHEMERAL_LLM_REQUEST",
        parsed.error.message,
      );
    }
    let resolvedModel = parsed.data.model;
    try {
      if (options.resolveModel) {
        resolvedModel = options.resolveModel(parsed.data.backend, parsed.data.model);
      }
      const params = {
        prompt: parsed.data.prompt,
        model: resolvedModel,
        reasoningEffort: parsed.data.reasoning_effort,
        timeoutMs: parsed.data.timeout_ms,
        maxAttempts: parsed.data.max_attempts,
        concurrencyLimit: EPHEMERAL_LLM_EXTERNAL_CONCURRENCY_LIMIT,
        ...(parsed.data.output_schema === undefined
          ? {}
          : { outputSchema: parsed.data.output_schema }),
      };
      let result;
      if (parsed.data.backend === "claude") {
        if (!options.claudeGenerator) {
          return errorReply(reply, 503, "CLAUDE_UNAVAILABLE", "Claude generator is unavailable");
        }
        result = await options.claudeGenerator.generate({
          prompt: parsed.data.prompt,
          model: resolvedModel,
          reasoningEffort: parsed.data.reasoning_effort as ClaudeReasoningEffort,
          ...(parsed.data.output_schema === undefined ? {} : { outputSchema: parsed.data.output_schema }),
          timeoutMs: parsed.data.timeout_ms,
          maxAttempts: parsed.data.max_attempts,
          concurrencyLimit: EPHEMERAL_LLM_EXTERNAL_CONCURRENCY_LIMIT,
        });
      } else if (parsed.data.backend === "antigravity") {
        if (!options.antigravityGenerator || options.antigravityEnabled?.() === false) {
          return errorReply(reply, 503, "ANTIGRAVITY_UNAVAILABLE", "Antigravity generator is unavailable");
        }
        // The backend-specific effort was validated above, before entering either executor.
        result = await options.antigravityGenerator.generate({ ...params,
          reasoningEffort: parsed.data.reasoning_effort as typeof ANTIGRAVITY_REASONING_EFFORTS[number] });
      } else {
        result = await options.generator.generate(params);
      }
      return reply.send({
        content: result.content,
        model: result.model,
        latency_ms: result.latencyMs,
        attempts: result.attempts,
        ...(result.usage === undefined ? {} : { usage: result.usage }),
      });
    } catch (error) {
      if (error instanceof CodexEphemeralExecutionError || error instanceof AntigravityEphemeralExecutionError ||
        error instanceof ClaudeEphemeralExecutionError) {
        request.log.warn(
          {
            code: error.code,
            purpose: parsed.data.purpose,
            model: parsed.data.model,
            resolvedModel,
            attempts: error.metrics.attempts,
            latencyMs: error.metrics.latencyMs,
          },
          "Ephemeral LLM request failed",
        );
        return errorReply(
          reply,
          statusForCode(error.code),
          error.code,
          error.message,
        );
      }
      request.log.error({ err: error }, "Ephemeral LLM route failed");
      return errorReply(
        reply,
        500,
        "EPHEMERAL_LLM_INTERNAL_ERROR",
        "Ephemeral LLM request failed",
      );
    }
  });
}

function statusForCode(
  code: CodexEphemeralExecutionError["code"] | AntigravityEphemeralExecutionError["code"] | ClaudeEphemeralExecutionError["code"],
): number {
  if (code === "CODEX_UNAVAILABLE" || code === "ANTIGRAVITY_UNAVAILABLE" || code === "CLAUDE_UNAVAILABLE") return 503;
  if (code === "CODEX_TIMEOUT" || code === "ANTIGRAVITY_TIMEOUT" || code === "CLAUDE_TIMEOUT") return 504;
  if (code === "ANTIGRAVITY_RATE_LIMITED" || code === "CLAUDE_USAGE_LIMIT") return 429;
  return 502;
}

function errorReply(
  reply: FastifyReply,
  status: number,
  code: string,
  message: string,
) {
  return reply.code(status).send({ detail: { error: { code, message } } });
}
