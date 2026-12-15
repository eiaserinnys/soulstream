import type { McpHostOptions } from "../src/mcp/types.js";

const unused = new Proxy({}, { get() { throw new Error("Cluster dependency not used by this fixture"); } });
export const unusedClusterDependencies = {
  recurringJobs: unused as McpHostOptions["recurringJobs"],
  cluster: { readSession: async () => ({ node_id: "node", agent_id: "worker" }) } as unknown as McpHostOptions["cluster"],
  resolveSessionOwner: async () => ({ownerEmail:"owner@example.com",callerInfo:{}}),
};

export function workerSessionFixture(nodeId: string) {
  return {
    ...unusedClusterDependencies,
    cluster: {
      ...unusedClusterDependencies.cluster,
      readSession: async () => ({ node_id: nodeId, agent_id: "worker" }),
    },
  };
}
