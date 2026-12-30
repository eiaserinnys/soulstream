import type { FastifyInstance, FastifyRequest } from "fastify";
import { sessionTools } from "@soulstream/mcp-contract";
import { z } from "zod";
import type { createSummaryInvocation } from "./summary_invocation.js";

const route = "/api/agents/:agentId/summary-invoke";
export const summaryInvocationRouteAuthRequirements = { [`POST ${route}`]: true } as const;
const requestSchema = z.object({ request: sessionTools.invoke_summary_agent.config.inputSchema.request }).strict();

export function registerSummaryInvocationRoutes(app: FastifyInstance, options: {
  resolvePerson(request: FastifyRequest): Promise<{ id: string } | null>;
  invokeSummary: ReturnType<typeof createSummaryInvocation>;
}) {
  app.post<{ Params: { agentId: string } }>(route, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const person = await options.resolvePerson(request);
    if (!person) return reply.code(401).send({ detail: "Authentication required" });
    const parsed = requestSchema.safeParse(request.body);
    const agentId = sessionTools.invoke_summary_agent.config.inputSchema.agent_id.safeParse(request.params.agentId);
    if (!parsed.success || !agentId.success) return reply.code(400).send({ detail: "Invalid summary request" });
    const result = await options.invokeSummary(agentId.data, parsed.data.request, { user: person.id }, "web");
    return result.status === 200 ? reply.send(result.result) : reply.code(result.status).send({ detail: result.error });
  });
}
