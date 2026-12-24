import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildClaudeAccountPoolEnvironment } from "../../src/engine/claude_account_pool.js";
import { launchIsolatedChild, restrictedChildEnv } from "../../src/engine/isolated_session_launch.js";
import type { RunnerIsolationChildConfig } from "../../src/runner/runner_isolation_config.js";

const mocks = vi.hoisted(() => ({ launchIsolatedSession: vi.fn() }));

vi.mock("../../src/runner/session_netns_helper.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/runner/session_netns_helper.js")>();
  return {
    ...actual,
    launchIsolatedSession: mocks.launchIsolatedSession,
    createIsolationProcessPorts: vi.fn(() => ({})),
  };
});

const isolation: RunnerIsolationChildConfig = {
  spec: {
    version: 1,
    enabled: true,
    sessionId: "session-a",
    backend: "claude",
    workspaceDir: "/workspace",
    scratchWorkspaceDir: "/workspace",
    sandboxDirectory: "/sandbox",
    sessionWorktreeRoot: "/sandbox/worktrees",
    authKind: "claude-oauth-token",
    policyDigest: "digest",
    bindings: [],
    masks: [],
    heavyWorkLockBindings: [],
    hostProcLocksBinding: { source: "/host/lock", destination: "/run/lock", writable: true },
    approvedLocalMcp: [],
    approvedTestDatabase: null,
  },
  resolvConfPath: "/sandbox/resolv.conf",
  wsl: false,
  tools: {
    bwrap: "/usr/bin/bwrap",
    pasta: "/usr/bin/pasta",
    unshare: "/usr/bin/unshare",
    setpriv: "/usr/bin/setpriv",
    nft: "/usr/sbin/nft",
    netnsHelper: "/opt/netns-helper.py",
  },
  envKeys: ["CLAUDE_CONFIG_DIR"],
  contextNotice: "격리 세션",
  attachedWorktreeIds: [],
};

const accountEnv = buildClaudeAccountPoolEnvironment({
  CLAUDE_CODE_MESSAGING_TOKEN: "messaging-token",
  GITHUB_TOKEN: "github-token",
  ANTHROPIC_DEFAULT_HAIKU_MODEL: "haiku-model",
  ANTHROPIC_DEFAULT_SONNET_MODEL: "sonnet-model",
  ANTHROPIC_DEFAULT_OPUS_MODEL: "opus-model",
  ENABLE_TOOL_SEARCH: "true",
}, {
  account_id: "account-a",
  config_dir: "/accounts/a",
  available_count: 1,
  credential: { kind: "access-token", access_token: "selected-token" },
});

beforeEach(() => {
  vi.stubEnv("AUTH_BEARER_TOKEN", "restricted-credential");
  vi.stubEnv("CLAUDE_CONFIG_DIR", "/sandbox/claude-config");
  mocks.launchIsolatedSession.mockReset();
  mocks.launchIsolatedSession.mockReturnValue({
    child: { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() },
    ready: Promise.resolve(),
    dispose: vi.fn(async () => undefined),
  });
});

afterEach(() => vi.unstubAllEnvs());

describe("restricted child environment", () => {
  it("exposes only a session credential to a non-Admin child", () => {
    vi.stubEnv("SOULSTREAM_SESSION_CREDENTIAL", "ssr1.session.signature");
    vi.stubEnv("AUTH_BEARER_TOKEN", "host-token");
    vi.stubEnv("ATOM_API_KEY", "host-atom-key");
    const options = { ...isolation, spec: { ...isolation.spec, systemFilesOnly: true } };
    const env = restrictedChildEnv(options, process.env, ["AUTH_BEARER_TOKEN"]);
    expect(env.SOULSTREAM_SESSION_CREDENTIAL).toBe("ssr1.session.signature");
    expect(env).not.toHaveProperty("AUTH_BEARER_TOKEN");
    expect(env).not.toHaveProperty("ATOM_API_KEY");
  });

  it("keeps the selected account token only when explicitly allowed", () => {
    const env = restrictedChildEnv(isolation, accountEnv, ["CLAUDE_CODE_OAUTH_TOKEN"]);

    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe("selected-token");
    expect(env.CLAUDE_CONFIG_DIR).toBe("/sandbox/claude-config");
    expect(env).not.toHaveProperty("CLAUDE_CODE_MESSAGING_TOKEN");
    expect(env).not.toHaveProperty("GITHUB_TOKEN");
    expect(restrictedChildEnv(isolation, accountEnv)).not.toHaveProperty("CLAUDE_CODE_OAUTH_TOKEN");
  });

  it("keeps the model preset settings", () => {
    expect(restrictedChildEnv(isolation, accountEnv)).toMatchObject({
      ANTHROPIC_DEFAULT_HAIKU_MODEL: "haiku-model",
      ANTHROPIC_DEFAULT_SONNET_MODEL: "sonnet-model",
      ANTHROPIC_DEFAULT_OPUS_MODEL: "opus-model",
      ENABLE_TOOL_SEARCH: "true",
    });
  });

  it("passes an explicit child environment's account token to the launcher", () => {
    launchIsolatedChild({
      isolation, command: "claude", args: [], env: accountEnv, stdio: "pipe",
      logger: { warn: vi.fn() },
    });

    expect(mocks.launchIsolatedSession.mock.calls[0]![0].env.CLAUDE_CODE_OAUTH_TOKEN)
      .toBe("selected-token");
  });

  it("does not pass the host token when the child environment falls back to process.env", () => {
    vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "host-token");
    launchIsolatedChild({
      isolation, command: "claude", args: [], stdio: "pipe", logger: { warn: vi.fn() },
    });

    expect(mocks.launchIsolatedSession.mock.calls[0]![0].env)
      .not.toHaveProperty("CLAUDE_CODE_OAUTH_TOKEN");
  });

  it("skips vanished file masks while keeping existing files, directories and other stat errors", async () => {
    const root = await mkdtemp(join(tmpdir(), "restricted-mask-"));
    try {
      const existingFile = join(root, "existing.env");
      const missingFile = join(root, "missing.env");
      const directoryMask = join(root, "config-dir");
      const loopPath = join(root, "loop");
      await writeFile(existingFile, "SECRET=1\n", "utf8");
      await mkdir(directoryMask, { recursive: true });
      await symlink(join(root, "loop-b"), loopPath);
      await symlink(loopPath, join(root, "loop-b"));
      const masks = [
        { path: existingFile, kind: "file" as const },
        { path: missingFile, kind: "file" as const },
        { path: directoryMask, kind: "directory" as const },
        { path: loopPath, kind: "file" as const },
      ];
      const isolationWithMasks = { ...isolation, spec: { ...isolation.spec, masks } };

      launchIsolatedChild({
        isolation: isolationWithMasks,
        command: "claude",
        args: [],
        env: accountEnv,
        stdio: "pipe",
        logger: { warn: vi.fn() },
      });

      const plan = mocks.launchIsolatedSession.mock.calls[0]![0].plan as {
        masks: Array<{ path: string; kind: string }>;
      };
      expect(plan.masks.map((mask) => mask.path)).toEqual([
        existingFile,
        directoryMask,
        loopPath,
      ]);
      expect(isolationWithMasks.spec.masks).toEqual(masks);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
