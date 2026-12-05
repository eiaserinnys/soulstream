import { readdirSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { mergeProfiles } from "../src/agent_profile_merge.js";
import { RuntimeAgentProfileSchema } from "../src/agent_profile_schema.js";
import { readAgentsConfig } from "../src/agent_registry.js";
import { PNG, centralRow, fakeCentral, nodeWithAgents } from "./helpers/fake_agent_profile_central.js";

const CONTEXT = "11111111-1111-4111-8111-111111111111";
const CENTRAL_PORTRAIT = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x01]);
const silent = { info: () => undefined, warn: () => undefined };

const agentA = (workspace: string, extra: Record<string, unknown> = {}) => ({
  id: "agent-a", name: "Yaml A", backend: "codex", workspace_dir: workspace,
  default_preset: "preset-a", max_turns: 9, env: { SAMPLE_KEY: "sample" }, ...extra,
});
const agentB = (workspace: string) => ({
  id: "agent-b", name: "Agent B", backend: "claude", workspace_dir: workspace,
  default_preset: "preset-a", aliases: ["agent-b-alias"],
  atom_contexts: [{ node_id: CONTEXT }], allowed_tools: [],
});
const seededCentral = () => fakeCentral(
  [centralRow("agent-a", {
    name: "Central A", max_turns: 5, version: 3,
    node_bindings: [{ node_id: "node-b", workspace_dir: "/virtual/node-b/a" }],
  })],
  { "agent-a": CENTRAL_PORTRAIT },
);

function effective(configPath: string | null, central: ReturnType<typeof fakeCentral>, nodeId: string) {
  const yaml = configPath ? readAgentsConfig(configPath).agents : [];
  const overlays = central.runtime(nodeId).map((profile) => RuntimeAgentProfileSchema.parse(profile));
  return Object.fromEntries(mergeProfiles(yaml, overlays, silent, new Map()).profiles
    .map(({ portrait_path: _portrait, ...profile }) => [profile.id, profile]));
}

describe("agent profile migration fill", () => {
  it("fills only empty central fields, keeps what central holds and is idempotent", async () => {
    const central = seededCentral();
    const nodeA = await nodeWithAgents(central, "node-a", []);
    const portraitPath = join(nodeA.directory, "portrait.png");
    await writeFile(portraitPath, PNG);
    const configured = await nodeWithAgents(central, "node-a", [
      agentA("/virtual/node-a/a", { portrait_path: portraitPath }),
      agentB("/virtual/node-a/b"),
    ]);
    const nodeB = await nodeWithAgents(central, "node-b", [agentA("/virtual/node-b/ignored"), agentB("/virtual/node-b/b")]);
    const before = effective(configured.agentsConfigPath, central, "node-a");

    const dryRun = await configured.run();
    expect(central.writes).toEqual([]);
    expect(dryRun.output.summary).toEqual({ create: 1, update: 1, unchanged: 0, mismatched: 0 });
    await configured.run(
      "--apply", "--approved-fingerprint", dryRun.output.fingerprint, "--backup-dir", join(nodeA.directory, "backup"),
    );

    expect(central.rows.get("agent-a")).toMatchObject({
      name: "Central A", max_turns: 5, default_preset: null, atom_contexts: [],
      backend: "codex", env: { SAMPLE_KEY: "sample" },
    });
    expect(central.rows.get("agent-a")!.node_bindings).toEqual([
      { node_id: "node-b", workspace_dir: "/virtual/node-b/a" },
      { node_id: "node-a", workspace_dir: "/virtual/node-a/a" },
    ]);
    expect(central.portraits.get("agent-a")).toEqual(CENTRAL_PORTRAIT);
    expect(central.writes.every((write) => write.method === "PUT" && !write.path.endsWith("/portrait"))).toBe(true);
    const migrated = effective(null, central, "node-a");
    expect(migrated["agent-a"]).toEqual(before["agent-a"]);
    expect(migrated["agent-b"]).toEqual(before["agent-b"]);
    expect((await configured.run()).output.summary).toEqual({ create: 0, update: 0, unchanged: 2, mismatched: 0 });

    const beforeB = effective(nodeB.agentsConfigPath, central, "node-b");
    const dryRunB = await nodeB.run();
    await nodeB.run(
      "--apply", "--approved-fingerprint", dryRunB.output.fingerprint, "--backup-dir", join(nodeB.directory, "backup"),
    );
    expect(central.rows.get("agent-b")!.node_bindings).toEqual([
      { node_id: "node-a", workspace_dir: "/virtual/node-a/b" },
      { node_id: "node-b", workspace_dir: "/virtual/node-b/b" },
    ]);
    expect(effective(null, central, "node-b")).toEqual(beforeB);
    expect((await nodeB.run()).output.summary).toMatchObject({ create: 0, update: 0 });
  });

  it("writes the backup before the first write and writes nothing when the backup fails", async () => {
    const central = seededCentral();
    const node = await nodeWithAgents(central, "node-a", [agentA("/virtual/node-a/a")]);
    const { output } = await node.run();
    const blocked = join(node.directory, "blocked");
    await writeFile(blocked, "not a directory");

    await expect(node.run(
      "--apply", "--approved-fingerprint", output.fingerprint, "--backup-dir", blocked,
    )).rejects.toThrow();
    expect(central.writes).toEqual([]);

    const backupDir = join(node.directory, "backup");
    let backedUp: string[] = [];
    central.hooks.beforeWrite = () => {
      backedUp = readdirSync(backupDir, { recursive: true }).map(String)
        .map((entry) => entry.split(/[\\/]/).slice(1).join("/")).filter(Boolean).sort();
    };
    await node.run("--apply", "--approved-fingerprint", output.fingerprint, "--backup-dir", backupDir);

    expect(central.writes).toHaveLength(1);
    expect(backedUp).toEqual([
      "list.json", "portraits", "portraits/agent-a.png", "profiles", "profiles/agent-a.json",
    ]);
  });
});
