import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { fakeCentral, nodeWithAgents } from "./helpers/fake_agent_profile_central.js";

async function comparePlans(maxTurns: { a: number; b?: number }) {
  const central = fakeCentral();
  const files: string[] = [];
  let last;
  for (const [nodeId, turns] of [["node-a", maxTurns.a], ["node-b", maxTurns.b]] as const) {
    last = await nodeWithAgents(central, nodeId, [{
      id: "agent-a", name: "Agent A", backend: "codex", default_preset: "preset-a",
      workspace_dir: `/virtual/${nodeId}`, max_turns: turns,
    }]);
    files.push(join(last.directory, "plan.json"));
    await last.run("--plan-out", files.at(-1)!);
  }
  return last!.run("--compare-plans", ...files);
}

describe("agent profile migration plan comparison", () => {
  it("reports a field two nodes would fill differently and exits non-zero", async () => {
    const result = await comparePlans({ a: 3, b: 4 });

    expect(result.code).not.toBe(0);
    expect(result.output.conflicts).toEqual([{
      agent_id: "agent-a",
      field: "max_turns",
      values: [{ node_id: "node-a", value: 3 }, { node_id: "node-b", value: 4 }],
    }]);
  });

  it("reports a field only one of two nodes would fill", async () => {
    const result = await comparePlans({ a: 3 });

    expect(result.code).not.toBe(0);
    expect(result.output.conflicts).toEqual([{
      agent_id: "agent-a",
      field: "max_turns",
      values: [{ node_id: "node-a", value: 3 }, { node_id: "node-b", value: null }],
    }]);
  });

  it("accepts equal values even though node bindings differ", async () => {
    const result = await comparePlans({ a: 3, b: 3 });

    expect(result.code).toBe(0);
    expect(result.output.conflicts).toEqual([]);
  });
});
