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
