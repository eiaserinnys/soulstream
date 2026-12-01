import { isRecord } from "@soulstream/wire-schema/json-record";
import type { FastifyInstance } from "fastify";
import { z } from "zod";

export interface AgentToolPolicyRepository {
  get(agentId: string): Promise<string | null>;
  put(agentId: string, atomNodeId: string | null): Promise<void>;
}

const path = "/api/agent-profiles/:agent_id/tool-policy";
const atomNodeIdSchema = z.guid().nullable();
type Params = { agent_id: string };

export const agentToolPolicyRouteAuthRequirements = {
  [`GET ${path}`]: true,
  [`PUT ${path}`]: true,
} as const;

export function registerAgentToolPolicyRoutes(
  app: FastifyInstance,
  repository: AgentToolPolicyRepository,
): void {
  app.get<{ Params: Params }>(path, async ({ params }, reply) => {
    const atomNodeId = await repository.get(params.agent_id);
    return reply.header("Cache-Control", "no-store").send({ atom_node_id: atomNodeId });
  });
  app.put<{ Params: Params }>(path, async ({ params, body }, reply) => {
    const selection = atomNodeIdSchema.safeParse(isRecord(body) ? body.atom_node_id : undefined);
    if (!selection.success || !params.agent_id.trim()) {
      return reply.code(422).send({ detail: "Expected an agent ID and atom_node_id as a UUID or null" });
    }
    await repository.put(params.agent_id, selection.data);
    return reply.send({ atom_node_id: selection.data });
  });
}
