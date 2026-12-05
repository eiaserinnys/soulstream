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
  const cells = new Map<string, {
    agent_id: string;
    field: string;
    values: { node_id: string; value: unknown }[];
  }>();
  for (const plan of plans) {
    for (const agent of plan.agents) {
      for (const [field, value] of Object.entries(agent.fields)) {
        const key = JSON.stringify([agent.agent_id, field]);
        const cell = cells.get(key) ?? { agent_id: agent.agent_id, field, values: [] };
        cell.values.push({ node_id: plan.nodeId, value });
        cells.set(key, cell);
      }
    }
  }
  return {
    mode: "compare",
    nodes: plans.map((plan) => ({ node_id: plan.nodeId, fingerprint: plan.fingerprint })),
    conflicts: [...cells.values()].filter((cell) =>
      new Set(cell.values.map(({ value }) => stableJson(value))).size > 1),
  };
}
