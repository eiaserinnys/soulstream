import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Env } from "../../src/config.js";
import { composeSessionIsolation } from "../../src/runtime/session_isolation_composition.js";
import { sanitizeRestrictedMcpServers } from "../../src/security/restricted_mcp_config.js";
import { SessionIsolationCentralSource } from "../../src/security/session_isolation_central_source.js";
import { ISOLATION_POLICY_UNAVAILABLE } from "../../src/security/session_execution_policy.js";

function roots(name: string) {
  return {
    additionalSensitiveRoots: [`/tmp/${name}/secret`],
    writableSensitiveRoots: [],
    readOnlyReexposedPaths: [`/tmp/${name}/secret/logs`],
  };
}

const empty = {
  additionalSensitiveRoots: [], writableSensitiveRoots: [], readOnlyReexposedPaths: [],
  node: { additionalSensitiveRoots: [], writableSensitiveRoots: [], readOnlyReexposedPaths: [] },
  localMcp: [], excludedMcpServerNames: [],
};

const document = {
  ...roots("common"),
  node: roots("a"),
  localMcp: [{ serverId: "server-a", nodeId: "node-a", port: 4901 }],
  excludedMcpServerNames: ["server-excluded"],
};

let directory: string;
const sources: SessionIsolationCentralSource[] = [];

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "isolation-central-"));
});

afterEach(async () => {
  for (const source of sources.splice(0)) source.close();
  await rm(directory, { recursive: true, force: true });
});

async function nodeA(fetchRuntime: () => Promise<unknown>) {
  const source = new SessionIsolationCentralSource({
    cachePath: join(directory, "session-isolation.json"),
    runtimeUrl: "http://127.0.0.1:4900/api/session-isolation/runtime",
    logger: { warn: vi.fn() },
    fetchRuntime,
  });
  sources.push(source);
  await source.initialize();
  const composition = composeSessionIsolation({
    env: {
      SESSION_ISOLATION_MODE: "enforce",
      SESSION_ISOLATION_PASTA_PATH: "/usr/bin/pasta",
      SOULSTREAM_NODE_ID: "node-a",
      SOUL_RUNNER_STATE_DIR: join(directory, "runner"),
      LOG_LEVEL: "silent",
    } as unknown as Env,
    mcpConfigService: { resolveMcpProfile: () => null } as never,
    centralDocument: () => source.document(),
  })!;
  return { source, composition, policy: () => composition.runtime.policySource.get() };
}

const restrictedTurn = {
  task: {
    executionSecurity: {
      sessionId: "session-a", tier: "restricted", policyVersion: 1,
      reason: "untrusted-preset", presetId: null,
    },
  },
  agent: { workspace_dir: "/tmp/a/workspace" },
  backend: "opencode",
} as never;

describe("central session isolation source", () => {
  it("masks common and own paths, approves own MCP ports and drops excluded servers", async () => {
    const node = await nodeA(async () => ({ value: document, version: 1 }));
    const { policy } = node.policy();

    expect(policy.filesystem.additionalSensitiveRoots).toEqual(
      expect.arrayContaining(["/tmp/common/secret", "/tmp/a/secret"]),
    );
    expect(policy.filesystem.readOnlyReexposedPaths).toEqual(
      ["/tmp/common/secret/logs", "/tmp/a/secret/logs"],
    );
    const { sanitizedServers, approvedLocalMcp } = sanitizeRestrictedMcpServers({
      resolvedServers: [
        { type: "streamable_http", name: "server-a", url: "http://127.0.0.1:4901/mcp", headers: {} },
        { type: "streamable_http", name: "server-b", url: "http://127.0.0.1:4902/mcp", headers: {} },
        { type: "streamable_http", name: "server-excluded", url: "https://mcp.example.test/mcp", headers: {} },
      ],
      authenticatedSessionId: "session-a",
      restrictedToken: "token",
      localMcpPolicy: policy.localMcp,
      actualInternalMcpUrl: "http://127.0.0.1:4900/mcp",
      nodeId: "node-a",
    });
    expect(sanitizedServers.map((server) => server.name)).toEqual(["soulstream", "server-a"]);
    expect(approvedLocalMcp).toEqual([{ serverId: "server-a", hostPort: 4901 }]);
  });

  it("changes the policy digest without a restart when the document changes", async () => {
    let version = 1;
    let value = document;
    const node = await nodeA(async () => ({ value, version }));
    const before = node.policy().digest;

    await node.source.refresh();
    expect(node.policy().digest).toBe(before);

    version = 2;
    value = { ...document, excludedMcpServerNames: ["server-excluded", "server-c"] };
    await node.source.refresh();
    expect(node.policy().digest).not.toBe(before);
  });

  it.each([
    ["the document was never received", async () => { throw new Error("offline"); }],
    ["the central server has no document", async () => ({ value: null, version: 0 })],
  ])("refuses restricted execution when %s", async (_label, fetchRuntime) => {
    const node = await nodeA(fetchRuntime);

    expect(node.policy).toThrow(expect.objectContaining({ code: ISOLATION_POLICY_UNAVAILABLE }));
    await expect(node.composition.host.prepare(restrictedTurn))
      .rejects.toMatchObject({ code: ISOLATION_POLICY_UNAVAILABLE });
  });

  it("runs with a stored document that has empty lists", async () => {
    const node = await nodeA(async () => ({ value: empty, version: 1 }));

    expect(node.policy().policy.localMcp.optional).toEqual([]);
  });

  it("keeps the last good document after a failure and starts from the disk cache", async () => {
    let online = true;
    const fetchRuntime = async () => {
      if (!online) throw new Error("offline");
      return { value: document, version: 1 };
    };
    const node = await nodeA(fetchRuntime);
    const digest = node.policy().digest;

    online = false;
    await node.source.refresh();
    expect(node.policy().digest).toBe(digest);

    const restarted = await nodeA(fetchRuntime);
    expect(restarted.policy().digest).toBe(digest);
  });
});
