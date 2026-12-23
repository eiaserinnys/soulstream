import { describe, expect, it } from "vitest";

import type {
  SessionCommand,
  SessionIsolationSpec,
} from "../../src/security/session_isolation_contract.js";
import {
  BWRAP_BASE_FLAGS,
  buildBwrapCommand,
  buildBwrapFlags,
  wrapSessionCommand,
} from "../../src/engine/session_isolation.js";

function isolationSpec(overrides: Partial<SessionIsolationSpec> = {}): SessionIsolationSpec {
  return {
    version: 1,
    enabled: true,
    sessionId: "s1",
    backend: "claude",
    workspaceDir: "/home/user/workspace",
    scratchWorkspaceDir: "/home/user/workspace/.local",
    sandboxDirectory: "/run/soulstream/isolated/s1",
    sessionWorktreeRoot: "/home/user/workspace/.projects/.isolated",
    authKind: "claude-oauth-token",
    policyDigest: "digest-1",
    bindings: [
      { source: "/home/user/workspace", destination: "/home/user/workspace", writable: true },
      { source: "/home/user/.ssh", destination: "/home/user/.ssh", writable: false },
    ],
    masks: [
      { path: "/home/user/workspace/.local", kind: "directory" },
      { path: "/home/user/workspace/.env", kind: "file" },
      { path: "/home/user/.ssh/id_ed25519", kind: "file" },
    ],
    heavyWorkLockBindings: [
      "/tmp/soulstream-heavy-verify.lock",
      "/tmp/soulstream-heavy-verify.lock.slot-1",
      "/tmp/soulstream-heavy-verify.lock.slot-2",
      "/tmp/soulstream-heavy-verify.lock.slot-3",
    ].map((lockPath) => ({ source: lockPath, destination: lockPath, writable: true })),
    hostProcLocksBinding: { source: "/proc/locks", destination: "/proc/locks", writable: false },
    approvedLocalMcp: [],
    approvedTestDatabase: null,
    ...overrides,
  };
}

const original: SessionCommand = {
  command: "/usr/local/bin/claude",
  args: ["--print", "hello world", "--flag=a b"],
};

function indexOfPair(args: readonly string[], first: string, second: string): number {
  for (let index = 0; index < args.length - 1; index += 1) {
    if (args[index] === first && args[index + 1] === second) return index;
  }
  return -1;
}

function indexOfTriple(
  args: readonly string[],
  first: string,
  second: string,
  third: string,
): number {
  for (let index = 0; index < args.length - 2; index += 1) {
    if (args[index] === first && args[index + 1] === second && args[index + 2] === third) {
      return index;
    }
  }
  return -1;
}

describe("wrapSessionCommand", () => {
  it("returns the original command and args untouched when isolation is off", () => {
    const result = wrapSessionCommand(original, isolationSpec({ enabled: false }));
    expect(result.command).toBe("/usr/local/bin/claude");
    expect(result.args).toEqual(["--print", "hello world", "--flag=a b"]);
    expect(result.args).toHaveLength(original.args.length);
  });

  it("does not join the argv into a shell string when isolation is off", () => {
    const result = wrapSessionCommand(original, isolationSpec({ enabled: false }));
    expect(result.command).not.toContain(" ");
    expect(result.args).not.toContain("/usr/local/bin/claude --print");
  });

  it("wraps the original argv behind bwrap and a `--` separator", () => {
    const result = wrapSessionCommand(original, isolationSpec());
    expect(result.command).toBe("bwrap");
    expect(result.args.slice(0, BWRAP_BASE_FLAGS.length)).toEqual([...BWRAP_BASE_FLAGS]);
    expect(result.args.slice(-5)).toEqual([
      "--",
      "/usr/local/bin/claude",
      "--print",
      "hello world",
      "--flag=a b",
    ]);
  });

  it("keeps every original argument as its own argv element", () => {
    const result = wrapSessionCommand(
      { command: "codex", args: ["app-server", "--flag", "a b", ""] },
      isolationSpec(),
    );
    const separator = result.args.indexOf("--");
    expect(separator).toBeGreaterThan(-1);
    expect(result.args.slice(separator + 1)).toEqual(["codex", "app-server", "--flag", "a b", ""]);
  });

  it("never adds namespace flags that would detach the CLI from the prepared netns", () => {
    const result = wrapSessionCommand(original, isolationSpec());
    for (const flag of ["--unshare-net", "--unshare-user", "--unshare-all", "--disable-userns", "--as-pid-1"]) {
      expect(result.args).not.toContain(flag);
    }
  });

  it("binds the heavy work lock files read/write and /proc/locks read-only", () => {
    const args = buildBwrapFlags(isolationSpec());
    const lockPaths = [
      "/tmp/soulstream-heavy-verify.lock",
      "/tmp/soulstream-heavy-verify.lock.slot-1",
      "/tmp/soulstream-heavy-verify.lock.slot-2",
      "/tmp/soulstream-heavy-verify.lock.slot-3",
    ];
    expect(lockPaths).toHaveLength(4);
    for (const lockPath of lockPaths) {
      expect(indexOfPair(args, "--bind", lockPath)).toBeGreaterThan(-1);
      expect(args.filter((argument) => argument === lockPath)).toHaveLength(2);
    }
    expect(indexOfPair(args, "--ro-bind", "/proc/locks")).toBeGreaterThan(-1);
    const procIndex = args.indexOf("/proc/locks");
    expect(args[procIndex + 1]).toBe("/proc/locks");
  });

  it("orders ancestor binds before descendant masks and file masks before chdir", () => {
    const args = buildBwrapFlags(isolationSpec());
    const workspaceBind = indexOfPair(args, "--bind", "/home/user/workspace");
    const directoryMask = indexOfPair(args, "--tmpfs", "/home/user/workspace/.local");
    const fileMask = args.indexOf("/home/user/workspace/.env");
    const chdir = indexOfPair(args, "--chdir", "/home/user/workspace");
    expect(workspaceBind).toBeGreaterThan(-1);
    expect(directoryMask).toBeGreaterThan(workspaceBind);
    expect(fileMask).toBeGreaterThan(directoryMask);
    expect(fileMask).toBeLessThan(chdir);
  });

  it("mounts all file masks after sorted mounts and before directory remounts", () => {
    const root = "/home/user/service-root";
    const workspace = `${root}/workspace`;
    const nestedFile = `${root}/services/soulstream/.env.local`;
    const workspaceFile = `${workspace}/.env`;
    const args = buildBwrapFlags(isolationSpec({
      bindings: [
        { source: workspace, destination: workspace, writable: false },
        { source: `${workspace}/.local/tmp`, destination: `${workspace}/.local/tmp`, writable: true },
      ],
      masks: [
        { path: root, kind: "directory" },
        { path: nestedFile, kind: "file" },
        { path: workspaceFile, kind: "file" },
      ],
      heavyWorkLockBindings: [],
    }));
    const directoryMask = indexOfPair(args, "--tmpfs", root);
    const workspaceBind = indexOfPair(args, "--ro-bind", workspace);
    const childBind = indexOfPair(args, "--bind", `${workspace}/.local/tmp`);
    const remount = indexOfPair(args, "--remount-ro", root);
    expect(directoryMask).toBeGreaterThan(-1);
    expect(workspaceBind).toBeGreaterThan(directoryMask);
    expect(childBind).toBeGreaterThan(workspaceBind);
    for (const path of [nestedFile, workspaceFile]) {
      const fileMask = args.indexOf(path);
      expect(args.slice(fileMask - 2, fileMask + 1)).toEqual(["--ro-bind", "/dev/null", path]);
      expect(fileMask).toBeGreaterThan(childBind);
      expect(fileMask).toBeLessThan(remount);
    }
  });

  it("mounts the own incoming folder bind after the incoming root tmpfs", () => {
    const root = "/home/user/service-root";
    const incomingRoot = `${root}/services/soulstream/.local/incoming`;
    const own = `${incomingRoot}/s1`;
    const args = buildBwrapFlags(isolationSpec({
      bindings: [{ source: own, destination: own, writable: false }],
      masks: [
        { path: root, kind: "directory" },
        { path: incomingRoot, kind: "directory" },
      ],
      heavyWorkLockBindings: [],
    }));
    const ancestorMask = indexOfPair(args, "--tmpfs", root);
    const rootMask = indexOfPair(args, "--tmpfs", incomingRoot);
    const ownBind = indexOfPair(args, "--ro-bind", own);
    expect(ancestorMask).toBeGreaterThan(-1);
    expect(rootMask).toBeGreaterThan(ancestorMask);
    expect(ownBind).toBeGreaterThan(rootMask);
  });

  it("mounts an approved child bind after the directory mask that hides its parent", () => {
    const stateDir = "/run/soulstream/isolated";
    const sandbox = `${stateDir}/s1/sandbox`;
    const args = buildBwrapFlags(isolationSpec({
      bindings: [{ source: sandbox, destination: sandbox, writable: true }],
      masks: [{ path: stateDir, kind: "directory" }],
      heavyWorkLockBindings: [],
    }));
    const mask = indexOfPair(args, "--tmpfs", stateDir);
    const childBind = indexOfPair(args, "--bind", sandbox);
    const remount = indexOfPair(args, "--remount-ro", stateDir);
    expect(mask).toBeGreaterThan(-1);
    // 빈 RO tmpfs가 먼저 오면 bwrap이 그 아래 mountpoint를 만들지 못한다.
    expect(childBind).toBeGreaterThan(mask);
    expect(remount).toBeGreaterThan(childBind);
  });

  it("binds the WSL resolver inside the masked mount before remounting it read-only", () => {
    const source = "/run/soulstream/isolated/s1/resolv.conf";
    const destination = "/mnt/wsl/resolv.conf";
    const args = buildBwrapFlags(isolationSpec({
      bindings: [{ source, destination, writable: false }],
      masks: [{ path: "/mnt", kind: "directory" }],
      heavyWorkLockBindings: [],
    }));
    const mask = indexOfPair(args, "--tmpfs", "/mnt");
    const bind = indexOfPair(args, "--ro-bind", source);
    const remount = indexOfPair(args, "--remount-ro", "/mnt");
    expect(mask).toBeGreaterThan(-1);
    expect(bind).toBeGreaterThan(mask);
    expect(args[bind + 2]).toBe(destination);
    expect(remount).toBeGreaterThan(bind);
  });

  it("keeps masks under a read-only bind instead of letting the bind hide them", () => {
    const workspace = "/home/user/workspace";
    const args = buildBwrapFlags(isolationSpec({
      bindings: [{ source: workspace, destination: workspace, writable: false }],
      masks: [
        { path: `${workspace}/.env`, kind: "file" },
        { path: `${workspace}/.local`, kind: "directory" },
      ],
      heavyWorkLockBindings: [],
    }));
    const workspaceBind = indexOfPair(args, "--ro-bind", workspace);
    const dirMask = indexOfPair(args, "--tmpfs", `${workspace}/.local`);
    const remount = indexOfPair(args, "--remount-ro", `${workspace}/.local`);
    const fileMask = args.indexOf(`${workspace}/.env`);
    expect(workspaceBind).toBeGreaterThan(-1);
    expect(dirMask).toBeGreaterThan(workspaceBind);
    expect(remount).toBeGreaterThan(dirMask);
    expect(fileMask).toBeLessThan(remount);
    expect(args.slice(fileMask - 2, fileMask + 1)).toEqual([
      "--ro-bind",
      "/dev/null",
      `${workspace}/.env`,
    ]);
  });

  it("masks a directory with a tmpfs and remounts it read-only after the binds", () => {
    const args = buildBwrapFlags(isolationSpec());
    expect(indexOfPair(args, "--tmpfs", "/home/user/workspace/.local")).toBeGreaterThan(-1);
    const remount = indexOfPair(args, "--remount-ro", "/home/user/workspace/.local");
    expect(remount).toBeGreaterThan(indexOfPair(args, "--bind", "/home/user/workspace"));
    const fileIndex = args.indexOf("/home/user/workspace/.env");
    expect(remount).toBeGreaterThan(fileIndex);
    expect(args.slice(fileIndex - 2, fileIndex + 1)).toEqual([
      "--ro-bind",
      "/dev/null",
      "/home/user/workspace/.env",
    ]);
  });

  it("leaves a writable directory mask as a writable tmpfs and keeps other masks read-only", () => {
    const writableRoot = "/home/user/.config/.wrangler";
    const readOnlyRoot = "/home/user/.config/rclone";
    const args = buildBwrapFlags(isolationSpec({
      masks: [
        { path: writableRoot, kind: "directory", writable: true },
        { path: readOnlyRoot, kind: "directory" },
      ],
    }));

    expect(indexOfPair(args, "--tmpfs", writableRoot)).toBeGreaterThan(-1);
    expect(indexOfPair(args, "--remount-ro", writableRoot)).toBe(-1);
    // 쓰기 허용 목록에 없는 mask는 지금처럼 읽기 전용으로 잠근다.
    expect(indexOfPair(args, "--remount-ro", readOnlyRoot)).toBeGreaterThan(-1);
  });

  it("changes into the workspace directory before the separator", () => {
    const args = wrapSessionCommand(original, isolationSpec()).args;
    const chdir = args.indexOf("--chdir");
    const separator = args.indexOf("--");
    expect(args[chdir + 1]).toBe("/home/user/workspace");
    expect(chdir).toBeLessThan(separator);
  });

  it("appends caller-provided mounts after the base and skips duplicates", () => {
    const args = buildBwrapFlags(isolationSpec(), [
      { source: "/run/resolv.conf", destination: "/etc/resolv.conf", writable: false },
      { source: "/elsewhere", destination: "/home/user/workspace", writable: true },
    ]);
    expect(indexOfPair(args, "--ro-bind", "/run/resolv.conf")).toBeGreaterThan(-1);
    expect(args).not.toContain("/elsewhere");
  });

  it("builds the same argv from an explicit bwrap path", () => {
    const inline = wrapSessionCommand(original, isolationSpec());
    const explicit = buildBwrapCommand("/opt/bwrap", isolationSpec(), original);
    expect(explicit.command).toBe("/opt/bwrap");
    expect(explicit.args).toEqual(inline.args);
  });

  it("binds an absolute executable outside SYSTEM_PATHS once when systemFilesOnly is on", () => {
    const plan = isolationSpec({ systemFilesOnly: true });
    const command: SessionCommand = { command: "/opt/test-tools/claude", args: ["--print"] };
    const result = buildBwrapCommand("/usr/bin/bwrap", plan, command);
    expect(indexOfTriple(
      result.args,
      "--ro-bind",
      "/opt/test-tools/claude",
      "/opt/test-tools/claude",
    )).toBeGreaterThan(-1);
    expect(result.args.slice(result.args.indexOf("--") + 1)).toEqual([
      "/opt/test-tools/claude",
      "--print",
    ]);
  });

  it("does not add a duplicate ro-bind for an executable under SYSTEM_PATHS when systemFilesOnly is on", () => {
    const plan = isolationSpec({ systemFilesOnly: true });
    const command: SessionCommand = { command: "/usr/bin/claude", args: ["--print"] };
    const result = buildBwrapCommand("/usr/bin/bwrap", plan, command);
    expect(indexOfTriple(result.args, "--ro-bind", "/usr/bin/claude", "/usr/bin/claude")).toBe(-1);
    expect(indexOfTriple(result.args, "--bind", "/usr/bin/claude", "/usr/bin/claude")).toBe(-1);
    expect(result.args.filter((argument) => argument === "/usr/bin/claude")).toHaveLength(1);
    expect(indexOfTriple(result.args, "--ro-bind-try", "/usr", "/usr")).toBeGreaterThan(-1);
    expect(result.args.slice(result.args.indexOf("--") + 1)).toEqual([
      "/usr/bin/claude",
      "--print",
    ]);
  });
});
