import { execFileSync } from "node:child_process";
import { expect, test, vi } from "vitest";
import Fastify from "fastify";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { profileHttp } from "../src/runtime/profile.js";

test("soul HTTP and MCP listeners flush separate template histograms", async () => {
  const dir = mkdtempSync(join(tmpdir(), "soul-profile-"));
  vi.stubEnv("SOUL_PROFILE_DIR", dir);
  try {
    for (const service of ["soul", "mcp"] as const) {
      const app = Fastify();
      profileHttp(app, service);
      app.post("/task/:id", async () => "ok");
      await app.inject({ method: "POST", url: "/task/private" });
      await app.close();
      const sample = JSON.parse(readFileSync(join(dir, service + "-" + process.pid + ".jsonl"), "utf8"));
      expect(sample.routes["POST /task/:id"].count).toBe(1);
    }
  } finally {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runner profiles itself without passing the profile directory to CLI or shell children", () => {
  const dir = mkdtempSync(join(tmpdir(), "runner-profile-"));
  const script = `
    import { execFileSync } from "node:child_process";
    process.argv[2] = "--config";
    process.argv[3] = process.env.SOUL_PROFILE_DIR + "/missing.json";
    try {
      await import("./src/runner/runner_entry.ts");
    } catch (error) {
      if (error.code !== "ENOENT" || error.path !== process.argv[3]) throw error;
    }
    const cli = execFileSync(process.execPath, [
      "-p", "String(process.env.SOUL_PROFILE_DIR === undefined)",
    ], { encoding: "utf8" }).trim();
    const shell = execFileSync("sh", [
      "-c", 'test -z \"\${SOUL_PROFILE_DIR+x}\" && printf true',
    ], { encoding: "utf8" });
    console.log(JSON.stringify({ pid: process.pid, cli, shell }));
  `;

  try {
    const result = JSON.parse(execFileSync(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", script],
      { env: { ...process.env, SOUL_PROFILE_DIR: dir }, encoding: "utf8", timeout: 60_000 },
    ));
    expect(result).toMatchObject({ cli: "true", shell: "true" });
    const sample = JSON.parse(readFileSync(join(dir, `runner-${result.pid}.jsonl`), "utf8"));
    expect(sample.service).toBe("runner");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);
