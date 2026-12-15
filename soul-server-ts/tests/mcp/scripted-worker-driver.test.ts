import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { AgentProfile } from "@soulstream/agent-profile-contract";
import { runScriptedWorker } from "./scripted-worker-driver.js";

afterEach(() => vi.unstubAllEnvs());

it("runs allowed shell and file operations without model credentials", async () => {
  for (const name of Object.keys(process.env)) {
    if (/API_KEY|OAUTH|ACCESS_TOKEN/i.test(name)) vi.stubEnv(name, undefined);
  }
  const directory = await mkdtemp(join(tmpdir(), "upgrade-worker-"));
  try {
    const agent = { id: "allowed", name: "Allowed", backend: "claude", workspace_dir: directory,
      allowed_tools: ["Bash", "Write", "Read"] } as AgentProfile;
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

it("only keeps shell and files for a listed profile when the owner is a non-admin", async () => {
  const directory = await mkdtemp(join(tmpdir(), "upgrade-host-"));
  try {
    const agent = { id: "agent", name: "Agent", backend: "claude", workspace_dir: directory,
      allowed_tools: ["Bash", "Write", "Read"] } as AgentProfile;
    const file = join(directory, "result.txt");
    expect(await runScriptedWorker(agent, file, { nonAdminOwner: true, profileAllowListed: false })).toEqual([]);
    await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await runScriptedWorker(agent, file, { nonAdminOwner: true, profileAllowListed: true }))
      .toEqual(["upgrade-regression", "worker-file"]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
