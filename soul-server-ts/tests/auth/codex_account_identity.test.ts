import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { ProviderUsageService } from "../../src/auth/provider_usage.js";
import { readWorkerTurnAccess, WORKER_NOTIFICATION_ACCESS_POLICY } from "../../src/runtime/worker_turn_access.js";
import { expect, it } from "vitest";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readCodexIdentity } from "../../src/auth/codex_account_identity.js";

it("checks all API key sources when auth.json is missing", async () => {
  const home = await mkdtemp(join(tmpdir(), "codex-empty-"));
  try {
    expect(await readCodexIdentity(home, { OPENAI_API_KEY: "fake" })).toBe("api-key");
    expect(await readCodexIdentity(home, { CODEX_API_KEY: "fake" })).toBe("api-key");
    expect(await readCodexIdentity(home, {}, "fake")).toBe("api-key");
    expect(await readCodexIdentity(home, {})).toBe("signed_out");
  } finally {
    await rm(home, { recursive: true });
  }
});

it("labels accounts without exposing credentials or tracking renewal", async () => {
  const home = await mkdtemp(join(tmpdir(), "codex-label-"));
  const read = (env = {}) => readCodexIdentity(home, env);
  const save = (data: unknown) => writeFile(join(home, "auth.json"), JSON.stringify(data));
  const login = (sub: string, account_id: string, exp: number) =>
    save({
      tokens: {
        account_id,
        id_token: "a." + Buffer.from(JSON.stringify({ sub, exp })).toString("base64url") + ".b",
      },
    });
  try {
    await writeFile(join(home, "auth.json"), "{");
    expect(await read()).toBe("unknown");
    expect(await read({ OPENAI_API_KEY: "fake" })).toBe("unknown");
    expect(await readCodexIdentity(join(home, "auth.json"), { CODEX_API_KEY: "fake" })).toBe("unknown");
    await save({});
    expect(await read()).toBe("signed_out");
    expect(await read({ CODEX_API_KEY: "fake" })).toBe("api-key");
    await save({ OPENAI_API_KEY: "fake" });
    expect(await read()).toBe("api-key");
    await login("one", "a", 1);
    const first = await read();
    expect(first).toBe("oauth:" + createHash("sha256").update("codex-oauth:one:a").digest("hex"));
    expect(first).toMatch(/^oauth:[a-f0-9]{64}$/);
    expect(await read({ OPENAI_API_KEY: "fake" })).toBe("unknown");
    await login("one", "a", 2);
    expect(await read()).toBe(first);
    await login("two", "a", 2);
    expect(await read()).not.toBe(first);
    await login("one", "b", 2);
    expect(await read()).not.toBe(first);
  } finally {
    await rm(home, { recursive: true });
  }
});

it("keeps the identity outside usage data and reads again for each private turn header", async () => {
  let identity = "oauth:" + "b".repeat(64);
  const read = async () => identity;
  const usage = new ProviderUsageService({ enabledBackends: [], readCodexIdentity: read });
  for (const provider of ["codex", undefined, "claude", "antigravity"] as const) {
    const response = await usage.fetchUsage("test", "provider_usage_get", provider);
    expect(response.success).toBe(true);
    expect(response.codexIdentity).toBe(!provider || provider === "codex" ? identity : undefined);
    expect(JSON.stringify(response.data)).not.toContain(identity);
  }
  const requests: unknown[] = [];
  const server = createServer((req, res) => {
    requests.push([req.url, req.headers["x-codex-identity"]]);
    res.end(JSON.stringify({ nonAdminOwner: true, profileAllowListed: true }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw Error("No test port");
    const check = () =>
      readWorkerTurnAccess(
        { baseUrl: "http://127.0.0.1:" + address.port, headers: {} },
        "s",
        undefined,
        WORKER_NOTIFICATION_ACCESS_POLICY,
        { readCodexIdentity: read, logger: { warn: () => {}, info: () => {} } },
      );
    const first = identity;
    await check();
    identity = "signed_out";
    await check();
    const path = "/api/agent-profiles/runtime?turn_session=s";
    expect(requests).toEqual([
      [path, first],
      [path, "signed_out"],
    ]);
  } finally {
    server.close();
  }
});
