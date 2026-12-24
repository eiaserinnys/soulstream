import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const tsxCli = join(packageRoot, "node_modules", "tsx", "dist", "cli.mjs");
const execFileAsync = promisify(execFile);

describe("extract_worker_runtime_seed script", () => {
  const directories: string[] = [];

  afterEach(async () => {
    await Promise.all(directories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true })
    ));
  });

  it("prints the worker seed payload JSON when executed", async () => {
    const directory = await mkdtemp(join(tmpdir(), "extract-worker-seed-"));
    directories.push(directory);
    const envFile = join(directory, ".env.soul-server-ts");
    await writeFile(envFile, [
      "SOULSTREAM_NODE_ID=node-a",
      "SOULSTREAM_UPSTREAM_URL=wss://orch.example.test/ws/node",
      "AUTH_BEARER_TOKEN=bootstrap-token",
      "HOST=127.0.0.1",
      "PORT=4205",
      "ENVIRONMENT=production",
      "MCP_INTERNAL_PORT=4206",
      "EVENT_OUTBOX_DIR=/tmp/soulstream-worker-outbox",
      "AGENT_PROFILE_CACHE_PATH=/tmp/soulstream-worker-cache/agent-profiles.json",
      "MCP_ENABLED=true",
    ].join("\n") + "\n", "utf8");

    const { stdout } = await execFileAsync(process.execPath, [
      tsxCli,
      "scripts/extract_worker_runtime_seed.ts",
      "--env-file",
      envFile,
    ], { cwd: packageRoot });

    const payload = JSON.parse(stdout) as {
      nodeId?: string;
      workerDefaults?: { mcpEnabled?: boolean };
    };
    expect(payload.nodeId).toBe("node-a");
    expect(payload.workerDefaults?.mcpEnabled).toBe(true);
  });
});
