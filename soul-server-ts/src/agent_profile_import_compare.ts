import { readFile, writeFile } from "node:fs/promises";

import { z } from "zod";

import { stableJson, type AgentProfileImportPlan } from "./agent_profile_import.js";

const NodePlanSchema = z.object({
  schemaVersion: z.literal(1),
  nodeId: z.string().min(1),
  fingerprint: z.string().min(1),
  agents: z.array(z.object({ agent_id: z.string().min(1), fields: z.record(z.string(), z.unknown()) })),
});

export async function writeNodePlan(path: string, plan: AgentProfileImportPlan): Promise<void> {
  const nodePlan: z.infer<typeof NodePlanSchema> = {
    schemaVersion: 1,
    nodeId: plan.nodeId,
    fingerprint: plan.fingerprint,
    agents: plan.entries.map((entry) => ({
      agent_id: entry.agentId,
      fields: { ...entry.fields, ...(entry.portrait ? { portrait_sha256: entry.portrait.sha256 } : {}) },
    })),
  };
  await writeFile(path, JSON.stringify(nodePlan, null, 2));
}

export async function compareNodePlans(paths: readonly string[]) {
  const plans = await Promise.all(paths.map(async (path) =>
    NodePlanSchema.parse(JSON.parse(await readFile(path, "utf8")))));
  const agents = new Map<string, { nodeId: string; fields: Record<string, unknown> }[]>();
  for (const plan of plans) {
    for (const agent of plan.agents) {
      const nodes = agents.get(agent.agent_id) ?? [];
      nodes.push({ nodeId: plan.nodeId, fields: agent.fields });
      agents.set(agent.agent_id, nodes);
    }
  }
  const cells = [...agents].flatMap(([agentId, nodes]) =>
    [...new Set(nodes.flatMap((node) => Object.keys(node.fields)))].map((field) => ({
      agent_id: agentId,
      field,
      values: nodes
        .filter((node) => field !== "portrait_sha256" || field in node.fields)
        .map((node) => ({ node_id: node.nodeId, value: node.fields[field] ?? null })),
    })));
  return {
    mode: "compare",
    nodes: plans.map((plan) => ({ node_id: plan.nodeId, fingerprint: plan.fingerprint })),
    conflicts: cells.filter((cell) =>
      new Set(cell.values.map(({ value }) => stableJson(value))).size > 1),
  };
}
