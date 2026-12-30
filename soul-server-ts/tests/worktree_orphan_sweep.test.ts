import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { WorktreeGit } from "../src/worktree/worktree_git.js";
import { runBoundedProcess, type BoundedProcessInput } from "../src/worktree/worktree_process.js";
import { RepositoryLock } from "../src/worktree/worktree_repository_lock.js";
import { WorktreeService } from "../src/worktree/worktree_service.js";
import type {
  WorktreeHost,
  WorktreeRecord,
  WorktreeSweepCandidate,
} from "../src/worktree/worktree_types.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

type GhHandler = (args: string[]) => { stdout: string; stderr: string; exitCode: number } | undefined;

class OrphanHost implements WorktreeHost {
  readonly activePaths: Array<{ id: string; canonicalPath: string }> = [];
  readonly cardStatuses = new Map<number, string>();
  activeNodePaths?: (input: { nodeId: string }) => Promise<Array<{ id: string; canonicalPath: string }>>;
  cardStatusesLookup?: (numbers: number[]) => Promise<Array<{ number: number; status: string; status_changed_at: string }>>;

  constructor() {
    this.activeNodePaths = async () => this.activePaths;
  }

  async sweepCandidates(): Promise<WorktreeSweepCandidate[]> { return []; }

  async cardStatusesByNumber(numbers: number[]) {
    if (this.cardStatusesLookup) return await this.cardStatusesLookup(numbers);
    return numbers.filter(number => this.cardStatuses.has(number))
      .map(number => ({ number, status: this.cardStatuses.get(number)!, status_changed_at: new Date().toISOString() }));
  }

  async list(): Promise<WorktreeRecord[]> { throw new Error("not used"); }
  async register(): Promise<WorktreeRecord> { throw new Error("not used"); }
  async updateSetup(): Promise<WorktreeRecord> { throw new Error("not used"); }
  async beginRemove(): Promise<WorktreeRecord> { throw new Error("not used"); }
  async restoreReady(): Promise<WorktreeRecord> { throw new Error("not used"); }
  async finishRemove(): Promise<WorktreeRecord> { throw new Error("not used"); }
  async beginBranchDelete(): Promise<WorktreeRecord> { throw new Error("not used"); }
  async finishBranchDelete(): Promise<WorktreeRecord> { throw new Error("not used"); }
  async resolveExecution(): Promise<WorktreeRecord> { throw new Error("not used"); }
}

function fixture(options: {
  gh?: GhHandler;
  processDirs?: () => Promise<string[]>;
} = {}) {
  const projectsRoot = mkdtempSync(join(tmpdir(), "worktree-orphan-"));
  roots.push(projectsRoot);
  const repo = join(projectsRoot, "demo");
  mkdirSync(repo);
  git(repo, "init", "-b", "main");
  git(repo, "config", "user.email", "test@example.com");
  git(repo, "config", "user.name", "Test");
  writeFileSync(join(projectsRoot, "empty-ignore"), "");
  git(repo, "config", "core.excludesFile", join(projectsRoot, "empty-ignore"));
  writeFileSync(join(repo, "README.md"), "base\n");
  git(repo, "add", ".");
  git(repo, "commit", "-m", "base");
  const origin = join(projectsRoot, "remote.git");
  git(projectsRoot, "init", "--bare", "-b", "main", origin);
  git(repo, "remote", "add", "origin", origin);
  git(repo, "push", "origin", "main");
  git(repo, "remote", "set-head", "origin", "main");
  const host = new OrphanHost();
  const worktreeGit = new WorktreeGit({
    projectsRoot,
    timeoutMs: 10_000,
    ...(options.gh
      ? {
          processRunner: async (input: BoundedProcessInput) => {
            if (input.command === "gh") {
              const response = options.gh!(input.args);
              if (response) return response;
            }
            return await runBoundedProcess(input);
          },
        }
      : {}),
  });
  const service = new WorktreeService({
    nodeId: "node-a",
    projectsRoot,
    git: worktreeGit,
    createTimeoutMs: 10_000,
    lock: new RepositoryLock({ lockRoot: join(projectsRoot, ".locks"), defaultTimeoutMs: 2_000 }),
    host,
    listActiveWorkspaceDirs: () => [],
    listActiveProcessDirs: options.processDirs ?? (async () => []),
  });
  return { projectsRoot, repo, origin, host, service };
}

const failingGh: GhHandler = () => ({ stdout: "", stderr: "gh unavailable", exitCode: 1 });

function commitAndPush(path: string, branch: string, file: string, content: string): string {
  writeFileSync(join(path, file), content);
  git(path, "add", ".");
  git(path, "commit", "-m", content);
  git(path, "push", "origin", branch);
  return git(path, "rev-parse", "HEAD");
}

describe("orphan worktree sweep", () => {
  it("removes merged deploy orphans and closed card orphans while preserving branch refs", async () => {
    const { projectsRoot, repo, service, host } = fixture({ gh: failingGh });
    const now = Date.now() + 10 * 24 * 60 * 60_000;

    const deployPath = join(projectsRoot, "demo--deploy-pr306-aaa");
    git(repo, "worktree", "add", "-b", "deploy-pr-306", deployPath, "HEAD");
    commitAndPush(deployPath, "deploy-pr-306", "deploy.txt", "deploy");
    git(repo, "merge", "--ff-only", "deploy-pr-306");
    git(repo, "push", "origin", "main");

    const donePath = join(projectsRoot, "demo--card3509-done-aaa");
    git(repo, "worktree", "add", "-b", "card3509-orphan-done", donePath, "HEAD");
    const doneHead = commitAndPush(donePath, "card3509-orphan-done", "done.txt", "done");

    const cancelledPath = join(projectsRoot, "demo--card3510-cancelled-bbb");
    git(repo, "worktree", "add", "-b", "card3510-orphan-cancelled", cancelledPath, "HEAD");
    const cancelledHead = commitAndPush(cancelledPath, "card3510-orphan-cancelled", "cancelled.txt", "cancelled");
    const expectedPaths = [deployPath, donePath, cancelledPath].map(path => realpathSync(path));

    host.cardStatuses.set(3509, "done");
    host.cardStatuses.set(3510, "cancelled");

    const result = await service.sweep({ now });

    expect(result).toMatchObject({ orphanCandidates: 3, orphanRemoved: 3 });
    for (const path of [deployPath, donePath, cancelledPath]) {
      expect(existsSync(path)).toBe(false);
    }
    for (const path of expectedPaths) expect(result.removedOrphanPaths).toContain(path);
    expect(git(repo, "rev-parse", "refs/heads/deploy-pr-306")).toBeTruthy();
    expect(git(repo, "rev-parse", "refs/heads/card3509-orphan-done")).toBe(doneHead);
    expect(git(repo, "rev-parse", "refs/heads/card3510-orphan-cancelled")).toBe(cancelledHead);
  });

  it("removes a squash-merged deploy PR orphan when gh reports the PR for its head", async () => {
    let expectedHead = "";
    const ghCalls: string[][] = [];
    const { projectsRoot, repo, service } = fixture({
      gh: args => {
        ghCalls.push(args);
        if (args[0] === "pr" && args[1] === "view" && args[2] === "306") {
          return { stdout: JSON.stringify({ state: "MERGED", headRefOid: expectedHead }), stderr: "", exitCode: 0 };
        }
        return { stdout: "[]", stderr: "", exitCode: 0 };
      },
    });
    const path = join(projectsRoot, "demo--deploy-pr306-gh");
    git(repo, "worktree", "add", "-b", "deploy/pr-306", path, "HEAD");
    expectedHead = commitAndPush(path, "deploy/pr-306", "feature.txt", "feature");
    git(repo, "merge", "--squash", "deploy/pr-306");
    writeFileSync(join(repo, "feature.txt"), "squashed differently\n");
    git(repo, "add", "feature.txt");
    git(repo, "commit", "-m", "squash feature");
    git(repo, "push", "origin", "main");
    git(repo, "push", "origin", "--delete", "deploy/pr-306");

    const result = await service.sweep({ now: Date.now() + 10 * 24 * 60 * 60_000 });

    expect(result).toMatchObject({ orphanRemoved: 1 });
    expect(existsSync(path)).toBe(false);
    expect(git(repo, "rev-parse", "refs/heads/deploy/pr-306")).toBe(expectedHead);
    expect(ghCalls).toContainEqual(["pr", "view", "306", "--json", "state,headRefOid"]);
  });

  it("protects occupied, dirty, unpushed, open-card, active-node, and manual unmanaged worktrees", async () => {
    const occupiedDirs: string[] = [];
    const { projectsRoot, repo, service, host } = fixture({
      gh: failingGh,
      processDirs: async () => occupiedDirs,
    });
    const now = Date.now() + 10 * 24 * 60 * 60_000;
    const protectedPaths: string[] = [];
    const addProtected = (path: string) => protectedPaths.push(path);

    const occupiedPath = join(projectsRoot, "demo--deploy-pr401-occupied");
    git(repo, "worktree", "add", "-b", "deploy-pr401", occupiedPath, "HEAD");
    commitAndPush(occupiedPath, "deploy-pr401", "occupied.txt", "occupied");
    occupiedDirs.push(join(occupiedPath, "nested"));
    addProtected(occupiedPath);

    const trackedPath = join(projectsRoot, "demo--deploy-pr402-tracked");
    git(repo, "worktree", "add", "-b", "deploy-pr402", trackedPath, "HEAD");
    commitAndPush(trackedPath, "deploy-pr402", "tracked.txt", "tracked");
    writeFileSync(join(trackedPath, "README.md"), "dirty\n");
    addProtected(trackedPath);

    const untrackedPath = join(projectsRoot, "demo--deploy-pr403-untracked");
    git(repo, "worktree", "add", "-b", "deploy-pr403", untrackedPath, "HEAD");
    commitAndPush(untrackedPath, "deploy-pr403", "untracked.txt", "untracked");
    writeFileSync(join(untrackedPath, "extra.txt"), "user data\n");
    addProtected(untrackedPath);

    const unpushedPath = join(projectsRoot, "demo--deploy-pr404-unpushed");
    git(repo, "worktree", "add", "-b", "deploy-pr404", unpushedPath, "HEAD");
    writeFileSync(join(unpushedPath, "local.txt"), "local\n");
    git(unpushedPath, "add", ".");
    git(unpushedPath, "commit", "-m", "local");
    addProtected(unpushedPath);

    for (const [index, status] of ["running", "review", "awaiting_verification", "on_hold"].entries()) {
      const number = 3621 + index;
      const branch = `card${number}-${status}`;
      const path = join(projectsRoot, `demo--${branch}-aaa`);
      git(repo, "worktree", "add", "-b", branch, path, "HEAD");
      commitAndPush(path, branch, `${status}.txt`, status);
      host.cardStatuses.set(number, status);
      addProtected(path);
    }

    const overlapPath = join(projectsRoot, "demo--deploy-pr405-card3625-aaa");
    git(repo, "worktree", "add", "-b", "deploy-pr405-card3625", overlapPath, "HEAD");
    commitAndPush(overlapPath, "deploy-pr405-card3625", "overlap.txt", "overlap");
    host.cardStatuses.set(3625, "running");
    addProtected(overlapPath);

    const activePath = join(projectsRoot, "demo--deploy-pr406-active");
    git(repo, "worktree", "add", "-b", "deploy-pr406", activePath, "HEAD");
    commitAndPush(activePath, "deploy-pr406", "active.txt", "active");
    host.activePaths.push({ id: "wt-active", canonicalPath: realpathSync(activePath) });
    addProtected(activePath);

    const manualPath = join(projectsRoot, "demo--feature-manual-aaa");
    git(repo, "worktree", "add", "-b", "feature/manual", manualPath, "HEAD");
    commitAndPush(manualPath, "feature/manual", "manual.txt", "manual");
    git(repo, "merge", "--ff-only", "feature/manual");
    git(repo, "push", "origin", "main");
    addProtected(manualPath);

    const result = await service.sweep({ now });

    expect(result).toMatchObject({ orphanRemoved: 0 });
    for (const path of protectedPaths) expect(existsSync(path)).toBe(true);
  });

  it("keeps a recent deploy orphan even when it is remote reflected", async () => {
    const { projectsRoot, repo, service } = fixture({ gh: failingGh });
    const path = join(projectsRoot, "demo--deploy-pr407-recent");
    git(repo, "worktree", "add", "-b", "deploy-pr407", path, "HEAD");
    commitAndPush(path, "deploy-pr407", "recent.txt", "recent");

    const result = await service.sweep({ now: Date.now() + 60_000 });

    expect(result).toMatchObject({ orphanRemoved: 0 });
    expect(existsSync(path)).toBe(true);
  });

  it("skips the orphan sweep when active node paths are unavailable and preserves on card lookup failure", async () => {
    for (const mode of ["throws", "missing"] as const) {
      const { projectsRoot, repo, service, host } = fixture({ gh: failingGh });
      const path = join(projectsRoot, "demo--deploy-pr408-stopped");
      git(repo, "worktree", "add", "-b", "deploy-pr408", path, "HEAD");
      commitAndPush(path, "deploy-pr408", "stopped.txt", "stopped");
      if (mode === "throws") {
        host.activeNodePaths = async () => { throw new Error("host unavailable"); };
      } else {
        delete host.activeNodePaths;
      }

      const result = await service.sweep({ now: Date.now() + 10 * 24 * 60 * 60_000 });

      expect(result).toMatchObject({ orphanCandidates: 0, orphanRemoved: 0 });
      expect(existsSync(path)).toBe(true);
    }

    const { projectsRoot, repo, service, host } = fixture({ gh: failingGh });
    const cardPath = join(projectsRoot, "demo--card3630-done-aaa");
    git(repo, "worktree", "add", "-b", "card3630-orphan", cardPath, "HEAD");
    commitAndPush(cardPath, "card3630-orphan", "card.txt", "card");
    host.cardStatuses.set(3630, "done");
    host.cardStatusesLookup = async () => { throw new Error("card lookup failed"); };

    const result = await service.sweep({ now: Date.now() + 10 * 24 * 60 * 60_000 });

    expect(result).toMatchObject({ orphanRemoved: 0 });
    expect(existsSync(cardPath)).toBe(true);
  });
});
