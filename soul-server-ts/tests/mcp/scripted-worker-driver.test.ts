import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { AgentProfile } from "@soulstream/agent-profile-contract";
import { runScriptedWorker } from "./scripted-worker-driver.js";

afterEach(() => vi.unstubAllEnvs());

it("runs shell and file operations with the existing seosoyoung profile without model credentials", async () => {
  for (const name of Object.keys(process.env)) {
    if (/API_KEY|OAUTH|ACCESS_TOKEN/i.test(name)) vi.stubEnv(name, undefined);
  }
  const seed = JSON.parse(await readFile(new URL("../../../install/seed/default-agents.json", import.meta.url), "utf8"));
  const existing = seed.agents.find((entry: { agent_id: string }) => entry.agent_id === "seosoyoung");
  expect(existing).toBeDefined();
  const directory = await mkdtemp(join(tmpdir(), "upgrade-worker-"));
  try {
    const agent = { ...existing.profile, id: existing.agent_id, name: existing.name.en, backend: "claude", workspace_dir: directory } as AgentProfile;
    expect(await runScriptedWorker(agent, join(directory, "result.txt"))).toEqual(["upgrade-regression", "worker-file"]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it("applies profile tool restrictions to the scripted operations", async () => {
  const directory = await mkdtemp(join(tmpdir(), "upgrade-worker-denied-"));
  try {
    const agent = { id: "restricted", name: "Restricted", backend: "claude", workspace_dir: directory,
      disallowed_tools: ["Bash", "Write", "Read"] } as AgentProfile;
    expect(await runScriptedWorker(agent, join(directory, "result.txt"))).toEqual([]);
    await expect(readFile(join(directory, "result.txt"))).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await rm(directory, { recursive: true, force: true }); }
});
