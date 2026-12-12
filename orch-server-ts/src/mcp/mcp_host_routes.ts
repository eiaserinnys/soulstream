import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { verifyServiceBearerAuthorization } from "../auth/service_bearer.js";
import type { McpHostOptions } from "./types.js";
import { executeMcpTool, findMcpTool } from "./tool_executor.js";

export const mcpHostRouteAuthRequirements = { "POST /api/mcp/host/:tool": true } as const;

const requestSchema = z.object({
  args: z.record(z.string(), z.unknown()),
  context: z.object({ principal: z.literal("internal"), caller_session_id: z.string().nullable(), node_id: z.string().min(1),
    callerInfo: z.record(z.string(), z.unknown()).optional(),
    execution: z.object({ registrationId: z.string().min(1), executionCommandId: z.string().min(1) }).strict().optional() }),
});

export function resolveMcpExecutionOptions(_app: FastifyInstance, options: McpHostOptions): McpHostOptions {
  return { ...options, app: _app };
}

export function registerMcpHostRoutes(app: FastifyInstance, options: McpHostOptions): void {
  const executionOptions = resolveMcpExecutionOptions(app, options);
  app.post<{ Params: { tool: string } }>("/api/mcp/host/:tool", async (request, reply) => {
    const authorization = verifyServiceBearerAuthorization(request.headers.authorization, {
      configuredToken: options.authBearerToken,
      environment: options.environment,
      nodeCredentials: options.nodeCredentials,
    });
    if (!authorization.ok) return reply.code(authorization.statusCode).send({ detail: { error: { code: "UNAUTHORIZED", message: `bearer token is ${authorization.reason}` } } });
    const parsed = requestSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(422).send({ detail: { error: { code: "INVALID_MCP_REQUEST", message: parsed.error.message } } });
    const definition = findMcpTool(request.params.tool);
    if (!definition) return reply.code(404).send({ detail: { error: { code: "MCP_TOOL_NOT_FOUND", message: `unknown tool: ${request.params.tool}` } } });
    const { args, context } = parsed.data;
    const controller = new AbortController();
    const onAborted = () => controller.abort();
    const onClosed = () => { if (!reply.raw.writableFinished) controller.abort(); };
    request.raw.once("aborted", onAborted);
    reply.raw.once("close", onClosed);
    try {
      const execute = async () => await executeMcpTool(executionOptions, definition.name, args, {
        principal: context.principal, callerSessionId: context.caller_session_id, nodeId: context.node_id,
        execution: context.execution,
        callerInfo: context.callerInfo,
        signal: controller.signal,
      });
      const service = options.externalLlm?.service;
      if (definition.name === "send_to_external_llm" && service) {
        try { return reply.send(await service.runWrite(execute)); }
        catch (error) {
          if ((error as { code?: string }).code !== "HANDOVER_RETRY") throw error;
          return reply.code(503).send({ detail: { error: { code: "HANDOVER_RETRY", message: "Subscription storage is moving; retry" } } });
        }
      }
      return reply.send(await execute());
    } finally {
      request.raw.removeListener("aborted", onAborted);
      reply.raw.removeListener("close", onClosed);
    }
  });
}
