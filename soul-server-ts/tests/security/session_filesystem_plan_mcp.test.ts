import { createSandboxSessionMcpToken } from "@soulstream/mcp-contract";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { restrictedChildEnv } from "../../src/engine/isolated_session_launch.js";
import { buildBwrapFlags } from "../../src/engine/session_isolation.js";
import { buildRestrictedRunnerChildEnv, isolationChildConfigFromPlan } from "../../src/runner/runner_process_isolation.js";
import { HEAVY_WORK_LOCK_PATHS } from "../../src/runner/session_filesystem_locks.js";
import { prepareIsolationPlan } from "../../src/runner/session_filesystem_plan.js";
import { sanitizeRestrictedMcpServers } from "../../src/security/restricted_mcp_config.js";
import type { IsolationPreparationInput } from "../../src/security/session_isolation_contract.js";
import { createFakeHostPorts, touch } from "../helpers/session_isolation_host_fakes.js";
import { makeTempDir } from "../helpers/temp_dir.js";

function insideIsolationBox(): boolean {
  if (process.platform !== "linux" || !existsSync("/proc/self/mountinfo")) return false;
  return readFileSync("/proc/self/mountinfo", "utf8").split("\n")
    .some(line => line.split(" ")[4] === "/proc/locks");
}

function bwrapExecutionFlags(flags: readonly string[]): string[] {
  if (!insideIsolationBox()) return [...flags];
  const index = flags.findIndex((flag, position) => flag === "--proc" && flags[position + 1] === "/proc");
  if (index < 0) throw new Error("bwrap flags are missing --proc /proc");
  return [...flags.slice(0, index), "--ro-bind", "/proc", "/proc", ...flags.slice(index + 2)];
}

describe("isolated session internal MCP environment", () => {
  it("carries the plan's internal MCP address through both env boundaries without the service token", async () => {
    const root = await makeTempDir("mcp-env-");
    const workspace = join(root, "workspace");
    const home = join(root, "home");
    const sessionDirectory = join(root, "runner-state", "session");
    const codex = join(home, "credentials");
    for (const dir of [workspace, home, sessionDirectory, codex]) {
      mkdirSync(dir, { recursive: true });
    }
    touch(root, join(codex, "auth.json"), "auth");
    touch(root, join(codex, "auth.lock"), "");
    const lockFilePaths = Object.fromEntries(HEAVY_WORK_LOCK_PATHS.map((path, index) => [
      path, touch(root, `locks/${index}`, ""),
    ]));
    const ports = createFakeHostPorts({
      root,
      nodeId: "node-a",
      lockFilePaths,
      systemFacts: {
        "/etc/resolv.conf": existsSync("/etc/resolv.conf")
          ? { kind: "symlink", realPath: realpathSync("/etc/resolv.conf") }
          : { kind: "file" },
        "/proc/locks": { kind: "file" },
      },
    });
    const input: IsolationPreparationInput = {
      decision: { sessionId: "s1", tier: "restricted", policyVersion: 1, reason: "untrusted-preset", presetId: "codex" },
      backend: "codex",
      workspaceDir: workspace,
      sessionDirectory,
      hostWorkspaceRoot: workspace,
      incomingRoot: join(root, "incoming"),
      homeDirectory: home,
      uid: 1000,
      policy: {
        version: 1,
        tools: {},
        localMcp: { requiredServerId: "soulstream", optional: [] },
        filesystem: {
          sessionWorktreeRelativeRoot: ".projects/.isolated",
          credentialRelativeDirectory: ".local/share/soulstream/credentials/codex",
          isolatedCacheRelativeRoot: ".local/share/soulstream/isolated-cache",
          writableWorkspaceRelativeDirectories: [".local/tmp", ".local/artifacts"],
          additionalSensitiveRoots: [], writableSensitiveRoots: [], readOnlyReexposedPaths: [],
        },
        testDatabases: [],
        network: { mode: "pasta-nft", dnsForward4: "192.0.2.53", deniedIpv4: [], deniedIpv6: [] },
      },
      policyDigest: "digest",
      resolvedServers: [],
      actualInternalMcpUrl: "http://127.0.0.1:3115/mcp/internal",
      ownedWorktrees: [], attachedWorktrees: [], registeredRepositories: [],
      authPreparation: { kind: "codex-grant", canonicalCodexDirectory: codex },
      scratchWorkspaceDir: join(workspace, ".local"),
    };
    const plan = await prepareIsolationPlan(input, ports);
    const serviceToken = "host-service-token";
    const runnerEnv = buildRestrictedRunnerChildEnv({
      baseEnv: { AUTH_BEARER_TOKEN: serviceToken }, plan, wsl: false,
    });
    const tools = { bwrap: "/bwrap", pasta: "/pasta", unshare: "/unshare", setpriv: "/setpriv", nft: "/nft", netnsHelper: "/helper" };
    const config = isolationChildConfigFromPlan({ plan, tools, wsl: false, attachedWorktreeIds: [] });
    for (const [key, value] of Object.entries(runnerEnv)) vi.stubEnv(key, value);
    try {
      const env = restrictedChildEnv(config, runnerEnv);
      expect(env.MCP_INTERNAL_PORT).toBe("3115");
      expect(env.MCP_PATH).toBe("/mcp");
      expect(env.AUTH_BEARER_TOKEN).toBe("ssr1.s1.fake-signature");
      expect(Object.values(env)).not.toContain(serviceToken);
    } finally {
      vi.unstubAllEnvs();
    }

    const freshWorkspace = join(root, "fresh-workspace");
    mkdirSync(freshWorkspace);
    const siblingWorkspace = join(freshWorkspace, "other-session");
    mkdirSync(siblingWorkspace);
    const siblingFile = touch(root, join(siblingWorkspace, "private.txt"), "fixture");
    const homeFile = touch(root, join(home, "private.txt"), "fixture");
    const serviceEnv = touch(root, join(freshWorkspace, ".env"), "DATABASE_URL=fixture");
    expect(existsSync(join(freshWorkspace, ".local"))).toBe(false);
    const sessionId = "a0000000-0000-4000-8000-000000000001";
    const credential = createSandboxSessionMcpToken(sessionId, serviceToken);
    const restricted = await prepareIsolationPlan({
      ...input,
      decision: { ...input.decision, sessionId, reason: "effective-permission" },
      resolvedServers: [{ name: "atom", type: "streamable_http", url: "https://atom.example.test/mcp" }],
      workspaceDir: freshWorkspace,
      hostWorkspaceRoot: freshWorkspace,
      scratchWorkspaceDir: freshWorkspace,
      agentWorkspaceDirs: [freshWorkspace, siblingWorkspace],
    }, {
      ...ports,
      issueRestrictedCredential: async () => credential,
      sanitizeMcpServers: async (servers, policy) => sanitizeRestrictedMcpServers({
        resolvedServers: servers, authenticatedSessionId: sessionId, restrictedToken: credential,
        localMcpPolicy: policy.localMcp, actualInternalMcpUrl: input.actualInternalMcpUrl, nodeId: "node-a",
      }).sanitizedServers,
    });
    expect(restricted.spec.masks).toEqual(expect.arrayContaining([
      { path: home, kind: "directory" },
      { path: join(freshWorkspace, ".local"), kind: "directory" },
      { path: siblingWorkspace, kind: "directory" },
      { path: serviceEnv, kind: "file" },
    ]));
    expect(restricted.spec.bindings).toEqual(expect.arrayContaining([
      {
        source: join(freshWorkspace, ".local/tmp", sessionId),
        destination: join(freshWorkspace, ".local/tmp", sessionId),
        writable: true,
      },
      {
        source: join(freshWorkspace, ".local/artifacts", sessionId),
        destination: join(freshWorkspace, ".local/artifacts", sessionId),
        writable: true,
      },
    ]));
    expect(restricted.env).toHaveProperty("SOULSTREAM_SESSION_CREDENTIAL", credential);
    expect(restricted.sanitizedServers).toMatchObject([{
      name: "soulstream", headers: { Authorization: `Bearer ${credential}` },
    }]);
    expect(restricted.env).not.toHaveProperty("AUTH_BEARER_TOKEN");
    const flags = buildBwrapFlags(restricted.spec);
    expect(flags.join(" ")).not.toContain("--ro-bind / /");
    expect(flags.some((flag, position) => flag === "--proc" && flags[position + 1] === "/proc")).toBe(true);
    if (process.platform === "linux") {
      if (process.env.GITHUB_ACTIONS) {
        expect(existsSync("/usr/bin/bwrap"), "GitHub Actions must install bubblewrap").toBe(true);
      }
      if (existsSync("/usr/bin/bwrap")) {
        const result = spawnSync("/usr/bin/bwrap", [
          ...bwrapExecutionFlags(flags), "--", "/bin/sh", "-c",
          'test ! -e "$1" && test ! -e "$2" && test ! -s "$3"',
          "check-private-fixtures", siblingFile, homeFile, serviceEnv,
        ], { encoding: "utf8" });
        expect(result.status, result.stderr).toBe(0);
      }
    }
  });
});
