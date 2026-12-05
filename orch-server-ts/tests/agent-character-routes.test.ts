import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp, parseOrchServerConfig } from "../src/index.js";

const config = parseOrchServerConfig({ environment: "production", databaseUrl: "postgres://localhost/test", authBearerToken: "test-token" });
let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "characters-"));
  await mkdir(join(directory, "agent-a", "assets"), { recursive: true });
  await mkdir(join(directory, "agent-b"));
  await mkdir(join(directory, "empty"));
  await writeFile(join(directory, "agent-a", "still.png"), "still-a");
  await writeFile(join(directory, "agent-a", "index.html"), "motion");
  await writeFile(join(directory, "agent-a", "assets", "x.png"), "image-bytes");
  await writeFile(join(directory, "agent-b", "still.png"), "still-b");
});
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

function appFor(root: string | null) {
  return createApp({ config, agentCharacterRoutes: { directory: root }, productionAuth: {
    resolveTokenAccess: async (request) => request.headers.authorization === "Bearer test-token"
      ? { ok: true as const } : { ok: false as const, statusCode: 401, detail: "Authorization required" },
  } } as Parameters<typeof createApp>[0]);
}
const auth = { authorization: "Bearer test-token" };
describe("agent character routes", () => {
  it("lists available bundles and serves nested files with revalidation", async () => {
    const app = appFor(directory);
    const list = await app.inject({ url: "/api/agent-characters", headers: auth });
    expect(list.statusCode).toBe(200);
    expect(list.json().characters).toEqual([
      { agent_id: "agent-a", base_url: "/api/agent-characters/agent-a", motion: true },
      { agent_id: "agent-b", base_url: "/api/agent-characters/agent-b", motion: false },
    ]);
    expect(list.headers["cache-control"]).toContain("private");
    expect((await app.inject({ url: "/api/agent-characters", headers: { ...auth, "if-none-match": list.headers.etag! } })).statusCode).toBe(304);
    const file = await app.inject({ url: "/api/agent-characters/agent-a/assets/x.png", headers: auth });
    expect(file.statusCode).toBe(200);
    expect(file.headers["content-type"]).toBe("image/png");
    expect(file.body).toBe("image-bytes");
    expect((await app.inject({ url: "/api/agent-characters/agent-a/assets/x.png", headers: { ...auth, "if-none-match": file.headers.etag! } })).statusCode).toBe(304);
    await app.close();
  });
  it("rejects escapes and unauthenticated requests, and disables an empty root", async () => {
    const app = appFor(directory);
    await app.listen({ port: 0, host: "127.0.0.1" });
    const address = app.server.address();
    if (!address || typeof address === "string") throw new Error("Missing listener address");
    for (const url of ["/api/agent-characters/agent-a/%2e%2e/agent-b/still.png", "/api/agent-characters/%2e%2e/still.png", "/api/agent-characters/agent-a/%2e%2e/%2e%2e/still.png", "/api/agent-characters/agent-a%2Fagent-b/still.png"]) {
      const status = await new Promise<number | undefined>((resolve, reject) => {
        const req = request({ host: "127.0.0.1", port: address.port, path: url, headers: auth }, response => { response.resume(); response.on("end", () => resolve(response.statusCode)); });
        req.on("error", reject); req.end();
      });
      expect(status, url).toBe(404);
    }
    expect((await app.inject({ url: "/api/agent-characters" })).statusCode).toBe(401);
    expect((await app.inject({ url: "/api/agent-characters/agent-a/still.png" })).statusCode).toBe(401);
    await app.close();
    const disabled = appFor(null);
    expect((await disabled.inject({ url: "/api/agent-characters", headers: auth })).json()).toEqual({ characters: [] });
    expect((await disabled.inject({ url: "/api/agent-characters/agent-a/still.png", headers: auth })).statusCode).toBe(404);
    await disabled.close();
  });
});
