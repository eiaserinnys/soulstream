import type { AgentToolPolicyRepository } from "../node/agent_tool_policy_routes.js";
import type { LiveDbSqlResolver } from "./live_db_sql.js";

export function createLiveAgentToolPolicyRepository(
  resolver: Pick<LiveDbSqlResolver, "resolveSql">,
): AgentToolPolicyRepository {
  return {
    async get(agentId) {
      const sql = await resolver.resolveSql();
      const [row] = await sql<{ atom_node_id: string }[]>`
        SELECT atom_node_id FROM agent_tool_policies WHERE agent_id = ${agentId}
      `;
      return row?.atom_node_id ?? null;
    },
    async put(agentId, atomNodeId) {
      const sql = await resolver.resolveSql();
      if (atomNodeId === null) {
        await sql`DELETE FROM agent_tool_policies WHERE agent_id = ${agentId}`;
        return;
      }
      await sql`
        INSERT INTO agent_tool_policies (agent_id, atom_node_id)
        VALUES (${agentId}, ${atomNodeId})
        ON CONFLICT (agent_id) DO UPDATE SET atom_node_id = EXCLUDED.atom_node_id
      `;
    },
  };
}
