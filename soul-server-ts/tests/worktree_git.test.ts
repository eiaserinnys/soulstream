import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

import { afterEach, describe, expect, it, vi } from "vitest";

import { samePath, WorktreeGit } from "../src/worktree/worktree_git.js";
import { GitProcessError, runBoundedProcess } from "../src/worktree/worktree_process.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function makeRepository(): { projectsRoot: string; repo: string } {
  const projectsRoot = mkdtempSync(join(tmpdir(), "worktree-git-"));
  roots.push(projectsRoot);
  const repo = join(projectsRoot, "demo");
  mkdirSync(repo);
  git(repo, "init", "-b", "main");
  git(repo, "config", "user.email", "test@example.com");
  git(repo, "config", "user.name", "Test");
  writeFileSync(join(projectsRoot, "empty-ignore"), "");
  git(repo, "config", "core.excludesFile", join(projectsRoot, "empty-ignore"));
  writeFileSync(join(repo, ".gitignore"), "dist/\nnode_modules/\n");
  writeFileSync(join(repo, "README.md"), "base\n");
  git(repo, "add", ".");
  git(repo, "commit", "-m", "base");
  return { projectsRoot, repo };
}

describe("WorktreeGit", () => {
  it("lists merged pull request head SHAs from gh", async () => {
    const { projectsRoot } = makeRepository();
    const calls: Array<{ command: string; args: string[]; cwd: string; timeoutMs: number; env?: NodeJS.ProcessEnv }> = [];
    const worktrees = new WorktreeGit({
      projectsRoot,
      timeoutMs: 5_000,
      processRunner: async (input) => {
        calls.push(input);
        return { stdout: JSON.stringify([
          { headRefOid: "abc123" },
          { headRefOid: 123 },
          { headRefOid: "def456" },
        ]), stderr: "", exitCode: 0 };
      },
    });

    await expect(worktrees.mergedPullRequestHeads("demo", "feature/example"))
      .resolves.toEqual(["abc123", "def456"]);
    expect(calls).toEqual([expect.objectContaining({
      command: "gh",
      args: ["pr", "list", "--head", "feature/example", "--state", "merged", "--json", "headRefOid", "--limit", "30"],
      cwd: join(projectsRoot, "demo"),
      timeoutMs: 5_000,
    })]);
    expect(calls[0]?.env).toMatchObject({ GH_PROMPT_DISABLED: "1" });
  });

  it("returns no merged pull request heads when gh fails", async () => {
    const { projectsRoot } = makeRepository();
    const worktrees = new WorktreeGit({
      projectsRoot,
      timeoutMs: 5_000,
      processRunner: async () => {
        throw new GitProcessError("PROCESS_FAILED", "gh is not authenticated", true);
      },
    });

    await expect(worktrees.mergedPullRequestHeads("demo", "feature/example"))
      .resolves.toEqual([]);
  });

  it("rethrows a timed out merged pull request lookup", async () => {
    const { projectsRoot } = makeRepository();
    const timeout = new GitProcessError("PROCESS_TIMEOUT", "gh timed out", true);
    const worktrees = new WorktreeGit({
      projectsRoot,
      timeoutMs: 5_000,
      processRunner: async () => { throw timeout; },
    });

    await expect(worktrees.mergedPullRequestHeads("demo", "feature/example"))
      .rejects.toBe(timeout);
  });

  it("compares canonical worktree paths case-insensitively on Windows", () => {
    expect(samePath("C:\\Soulstream\\Projects\\Demo", "c:\\soulstream\\projects\\demo", "win32"))
      .toBe(true);
  });

  it("treats a symlinked macOS path and its real path as the same worktree on darwin", () => {
    const root = mkdtempSync(join(tmpdir(), "worktree-same-path-"));
    roots.push(root);
    const real = join(root, "real");
    mkdirSync(real);
    const link = join(root, "link");
    symlinkSync(real, link, "dir");

    expect(samePath(join(link, "absent-worktree"), join(real, "absent-worktree"), "darwin"))
      .toBe(true);
    expect(samePath(join(link, "absent-worktree"), join(real, "absent-worktree"), "linux"))
      .toBe(false);
  });

  it("accepts an aliased path that canonicalizes inside the projects root on darwin", async () => {
    const { projectsRoot } = makeRepository();
    const alias = `${projectsRoot}-alias`;
    symlinkSync(projectsRoot, alias, "dir");
    roots.push(alias);
    const worktrees = new WorktreeGit({ projectsRoot, timeoutMs: 5_000 });
    const originalPlatform = process.platform;
    Object.defineProperty(process, "platform", { value: "darwin", configurable: true });
    try {
      await expect(worktrees.pruneMissingWorktree({
        repoId: "demo",
        path: join(alias, "absent-worktree"),
        worktreeId: "worktree-alias",
      })).resolves.toBeUndefined();
    } finally {
      Object.defineProperty(process, "platform", {
        value: originalPlatform,
        configurable: true,
      });
    }
  });

  it("creates a marked linked worktree without changing the base checkout", async () => {
    const { projectsRoot, repo } = makeRepository();
    const baseBranch = git(repo, "branch", "--show-current");
    const worktrees = new WorktreeGit({ projectsRoot, timeoutMs: 5_000 });

    const created = await worktrees.create({
      actorSessionId: "owner",
      repoId: "demo",
      branch: "feature/한글-worktree",
      mode: "new",
      worktreeId: "worktree-1",
    });

    expect(created.kind).toBe("managed");
    expect(created.identity).toBe("worktree-1");
    expect(git(repo, "branch", "--show-current")).toBe(baseBranch);
    expect((await worktrees.list("demo")).map((item) => item.kind))
      .toEqual(expect.arrayContaining(["base", "managed"]));
  });

  it("creates a new worktree from origin/main when origin/HEAD is deleted", async () => {
    const { projectsRoot, repo } = makeRepository();
    const remote = join(projectsRoot, "default-branch-remote.git");
    mkdirSync(remote);
    git(remote, "init", "--bare");
    git(repo, "remote", "add", "origin", remote);
    git(repo, "push", "-u", "origin", "main");
    const clone = join(projectsRoot, "clone");
    execFileSync("git", ["clone", remote, clone], { encoding: "utf8" });
    git(clone, "remote", "set-head", "origin", "-d");
    git(clone, "config", "remote.origin.followRemoteHEAD", "never");
    expect(() => git(clone, "symbolic-ref", "--quiet", "refs/remotes/origin/HEAD")).toThrow();
    const mainSha = git(clone, "rev-parse", "refs/remotes/origin/main");
    const worktrees = new WorktreeGit({ projectsRoot, timeoutMs: 5_000 });

    const created = await worktrees.create({
      actorSessionId: "owner",
      repoId: "clone",
      branch: "feature/no-origin-head",
      mode: "new",
      worktreeId: "worktree-no-origin-head",
    });

    expect(created.head).toBe(mainSha);
    expect(git(created.path, "rev-parse", "HEAD")).toBe(mainSha);
  });

  it("fails with START_POINT_REQUIRED when the remote has no default remote ref", async () => {
    const { projectsRoot, repo } = makeRepository();
    const remote = join(projectsRoot, "trunk-remote.git");
    mkdirSync(remote);
    git(remote, "init", "--bare", "-b", "trunk");
    git(repo, "remote", "add", "origin", remote);
    git(repo, "push", "origin", "HEAD:refs/heads/trunk");
    const clone = join(projectsRoot, "trunk-clone");
    execFileSync("git", ["clone", remote, clone], { encoding: "utf8" });
    git(clone, "remote", "set-head", "origin", "-d");
    git(clone, "config", "remote.origin.followRemoteHEAD", "never");
    const worktrees = new WorktreeGit({ projectsRoot, timeoutMs: 5_000 });

    await expect(worktrees.create({
      actorSessionId: "owner",
      repoId: "trunk-clone",
      branch: "feature/no-start-point",
      mode: "new",
      worktreeId: "worktree-no-start-point",
    })).rejects.toMatchObject({
      name: "WorktreeGitError",
      code: "START_POINT_REQUIRED",
    });
  });

  it("keeps ignored output separate and clean when only ignored files exist", async () => {
    const { projectsRoot } = makeRepository();
    const worktrees = new WorktreeGit({ projectsRoot, timeoutMs: 5_000 });
    const created = await worktrees.create({
      actorSessionId: "owner",
      repoId: "demo",
      branch: "feature/dirty",
      mode: "new",
      worktreeId: "worktree-2",
    });
    mkdirSync(join(created.path, "dist"));
    writeFileSync(join(created.path, "dist", "bundle.js"), "generated");
    mkdirSync(join(created.path, "node_modules"));
    writeFileSync(join(created.path, "node_modules", "local.txt"), "local");

    const dirty = await worktrees.inspectDirty(created.path, []);
    expect(dirty.ignored).toEqual(expect.arrayContaining([
      "dist/",
      "node_modules/",
    ]));
    expect(dirty).toMatchObject({ clean: true, tracked: [], untracked: [] });
  });

  it("treats an untracked file as dirty even when ignored files are also present", async () => {
    const { projectsRoot } = makeRepository();
    const worktrees = new WorktreeGit({ projectsRoot, timeoutMs: 5_000 });
    const created = await worktrees.create({
      actorSessionId: "owner",
      repoId: "demo",
      branch: "feature/untracked-dirty",
      mode: "new",
      worktreeId: "worktree-untracked-dirty",
    });
    mkdirSync(join(created.path, "node_modules"));
    writeFileSync(join(created.path, "node_modules", "local.txt"), "local");
    writeFileSync(join(created.path, "notes.txt"), "draft");

    const dirty = await worktrees.inspectDirty(created.path, []);

    expect(dirty.untracked).toEqual(["notes.txt"]);
    expect(dirty.clean).toBe(false);
  });

  it("treats only the root untracked .local directory as ignored", async () => {
    const { projectsRoot } = makeRepository();
    const worktrees = new WorktreeGit({ projectsRoot, timeoutMs: 5_000 });
    const created = await worktrees.create({
      actorSessionId: "owner", repoId: "demo", branch: "feature/local-only",
      mode: "new", worktreeId: "worktree-local-only",
    });
    mkdirSync(join(created.path, ".local"));
    writeFileSync(join(created.path, ".local", "capture.txt"), "capture");

    expect(await worktrees.inspectDirty(created.path, [])).toMatchObject({
      clean: true, tracked: [], untracked: [], ignored: [".local/"],
    });
    expect(await worktrees.inspectDirty(created.path, [], undefined, { includeIgnored: false }))
      .toMatchObject({ clean: true, untracked: [], ignored: [] });
    expect(await worktrees.inspectDirty(created.path, [], undefined, { deletionOnly: true }))
      .toMatchObject({ clean: true, untracked: [], ignored: [".local/capture.txt"] });

    git(created.path, "add", ".local/capture.txt");
    git(created.path, "commit", "-m", "track local file");
    writeFileSync(join(created.path, ".local", "capture.txt"), "changed");
    expect(await worktrees.inspectDirty(created.path, []))
      .toMatchObject({ clean: false, tracked: [".local/capture.txt"] });
  });

  it("preserves other untracked files alongside root .local", async () => {
    const { projectsRoot } = makeRepository();
    const worktrees = new WorktreeGit({ projectsRoot, timeoutMs: 5_000 });
    const created = await worktrees.create({
      actorSessionId: "owner", repoId: "demo", branch: "feature/local-mixed",
      mode: "new", worktreeId: "worktree-local-mixed",
    });
    mkdirSync(join(created.path, ".local"));
    writeFileSync(join(created.path, ".local", "capture.txt"), "capture");
    writeFileSync(join(created.path, "notes.txt"), "draft");

    expect(await worktrees.inspectDirty(created.path, []))
      .toMatchObject({ clean: false, untracked: ["notes.txt"], ignored: [".local/"] });
  });

  it("keeps a nested .local directory and a root .local file untracked", async () => {
    const { projectsRoot, repo } = makeRepository();
    mkdirSync(join(repo, "sub"));
    writeFileSync(join(repo, "sub", "tracked.txt"), "base");
    git(repo, "add", "sub/tracked.txt");
    git(repo, "commit", "-m", "add sub directory");
    const worktrees = new WorktreeGit({ projectsRoot, timeoutMs: 5_000 });
    const created = await worktrees.create({
      actorSessionId: "owner", repoId: "demo", branch: "feature/local-nested",
      mode: "new", worktreeId: "worktree-local-nested",
    });
    mkdirSync(join(created.path, "sub", ".local"));
    writeFileSync(join(created.path, "sub", ".local", "file.txt"), "draft");
    writeFileSync(join(created.path, ".local"), "file");

    expect(await worktrees.inspectDirty(created.path, []))
      .toMatchObject({ clean: false, untracked: [".local", "sub/.local/"], ignored: [] });
  });

  it("reports both paths of a tracked rename without corrupting either name", async () => {
    const { projectsRoot } = makeRepository();
    const worktrees = new WorktreeGit({ projectsRoot, timeoutMs: 5_000 });
    const created = await worktrees.create({
      actorSessionId: "owner",
      repoId: "demo",
      branch: "feature/rename-dirty",
      mode: "new",
      worktreeId: "worktree-rename-dirty",
    });
    git(created.path, "mv", "README.md", "RENAMED.md");

    const dirty = await worktrees.inspectDirty(created.path, []);

    expect(dirty.tracked.sort()).toEqual(["README.md", "RENAMED.md"]);
    expect(dirty.clean).toBe(false);
  });

  it("refuses to mutate a path whose durable identity changed", async () => {
    const { projectsRoot } = makeRepository();
    const worktrees = new WorktreeGit({ projectsRoot, timeoutMs: 5_000 });
    const created = await worktrees.create({
      actorSessionId: "owner",
      repoId: "demo",
      branch: "feature/identity",
      mode: "new",
      worktreeId: "worktree-3",
    });

    await expect(worktrees.assertIdentity(created.path, "different-id"))
      .rejects.toMatchObject({ code: "WORKTREE_IDENTITY_CHANGED" });
  });

  it("keeps new and existing branch semantics explicit without resetting refs", async () => {
    const { projectsRoot, repo } = makeRepository();
    const worktrees = new WorktreeGit({ projectsRoot, timeoutMs: 5_000 });
    git(repo, "branch", "feature/existing", "HEAD");
    const existingHead = git(repo, "rev-parse", "refs/heads/feature/existing");

    const existing = await worktrees.create({
      actorSessionId: "owner",
      repoId: "demo",
      branch: "feature/existing",
      mode: "existing",
      worktreeId: "worktree-existing",
    });
    expect(existing.head).toBe(existingHead);
    expect(git(repo, "rev-parse", "refs/heads/feature/existing")).toBe(existingHead);

    await expect(worktrees.create({
      actorSessionId: "owner",
      repoId: "demo",
      branch: "feature/existing",
      mode: "new",
      worktreeId: "worktree-duplicate",
    })).rejects.toMatchObject({ code: "BRANCH_ALREADY_EXISTS" });
    await expect(worktrees.create({
      actorSessionId: "owner",
      repoId: "demo",
      branch: "feature/invalid branch",
      mode: "new",
      worktreeId: "worktree-invalid",
    })).rejects.toMatchObject({ code: "INVALID_BRANCH" });
  });

  it("discovers safe linked primary repositories and excludes invalid link targets", () => {
    const external = mkdtempSync(join(tmpdir(), "worktree-linked-"));
    roots.push(external);
    const projectsRoot = join(external, "projects");
    const repo = join(projectsRoot, "demo");
    mkdirSync(repo, { recursive: true });
    mkdirSync(join(repo, ".git"));
    mkdirSync(join(external, ".git"));
    const linkedRepo = join(external, "actual-repo");
    mkdirSync(join(linkedRepo, ".git"), { recursive: true });
    const fileGit = join(external, "file-git");
    const linkedGit = join(external, "linked-git");
    mkdirSync(fileGit);
    mkdirSync(linkedGit);
    writeFileSync(join(fileGit, ".git"), "gitdir: elsewhere");
    mkdirSync(join(linkedGit, ".git"));
    writeFileSync(join(linkedGit, ".git", "commondir"), "..");
    symlinkSync(linkedRepo, join(projectsRoot, "linked-repo"), "dir");
    symlinkSync(join(external, "missing"), join(projectsRoot, "broken"), "dir");
    symlinkSync(fileGit, join(projectsRoot, "file-git"), "dir");
    symlinkSync(linkedGit, join(projectsRoot, "linked-git"), "dir");
    symlinkSync(external, join(projectsRoot, "parent"), "dir");
    symlinkSync(projectsRoot, join(projectsRoot, "self"), "dir");
    expect(new WorktreeGit({ projectsRoot, timeoutMs: 5_000 }).listRepositoryIds())
      .toEqual(["demo", "linked-repo"]);
  });

  it("discovers only primary repositories and classifies out-of-root worktrees as external", async () => {
    const { projectsRoot, repo } = makeRepository();
    const externalRoot = mkdtempSync(join(tmpdir(), "worktree-external-"));
    roots.push(externalRoot);
    const external = join(externalRoot, "demo-external");
    git(repo, "worktree", "add", "-b", "feature/external", external, "HEAD");
    const worktrees = new WorktreeGit({ projectsRoot, timeoutMs: 5_000 });
    await worktrees.create({
      actorSessionId: "owner",
      repoId: "demo",
      branch: "feature/managed",
      mode: "new",
      worktreeId: "worktree-managed",
    });

    expect(worktrees.listRepositoryIds()).toEqual(["demo"]);
    expect((await worktrees.list("demo")).find((entry) => entry.path === external))
      .toMatchObject({ kind: "external" });
  });

  it("explains a missing repository and names the repositories this node has", async () => {
    const { projectsRoot } = makeRepository();
    const worktrees = new WorktreeGit({ projectsRoot, timeoutMs: 5_000 });

    const error = await worktrees.list("no-such-repo").catch((caught: unknown) => caught);

    expect(error).toMatchObject({ code: "REPOSITORY_NOT_FOUND" });
    const message = (error as Error).message;
    expect(message).toContain('Repository "no-such-repo" was not found on this node');
    expect(message).toContain("Available repo_id values: demo");
  });

  it("never deletes a same-name branch recreated after the deletion marker committed", async () => {
    const { projectsRoot, repo } = makeRepository();
    const remote = join(projectsRoot, "remote.git");
    mkdirSync(remote);
    git(remote, "init", "--bare");
    git(repo, "remote", "add", "origin", remote);
    git(repo, "push", "-u", "origin", "main");
    const worktrees = new WorktreeGit({ projectsRoot, timeoutMs: 5_000 });
    const created = await worktrees.create({
      actorSessionId: "owner",
      repoId: "demo",
      branch: "feature/delete-once",
      mode: "new",
      worktreeId: "worktree-delete-once",
      startPoint: "refs/remotes/origin/main",
    });
    writeFileSync(join(created.path, "feature.txt"), "feature\n");
    git(created.path, "add", "feature.txt");
    git(created.path, "commit", "-m", "feature commit");
    git(repo, "push", "origin", "feature/delete-once");
    await worktrees.remove({
      repoId: "demo",
      path: created.path,
      worktreeId: "worktree-delete-once",
      managedPaths: [],
    });
    const expectedSha = git(repo, "rev-parse", "refs/heads/feature/delete-once");
    const markerRef = "refs/soulstream/worktree-deletions/worktree-delete-once";

    await expect(worktrees.deleteBranch({
      repoId: "demo",
      branch: "feature/delete-once",
      expectedSha,
      markerRef,
    })).resolves.toBe("deleted");
    git(repo, "branch", "feature/delete-once", "HEAD");
    await expect(worktrees.deleteBranch({
      repoId: "demo",
      branch: "feature/delete-once",
      expectedSha,
      markerRef,
    })).resolves.toBe("already_deleted");
    expect(git(repo, "rev-parse", "refs/heads/feature/delete-once")).not.toBe(expectedSha);
  });

  it.each(["remote branch", "default ancestor"] as const)(
    "does not query gh when the commit is already preserved by %s",
    async (preservedBy) => {
      const { projectsRoot, repo } = makeRepository();
      const remote = join(projectsRoot, "remote.git");
      mkdirSync(remote);
      git(remote, "init", "--bare");
      git(repo, "remote", "add", "origin", remote);
      git(repo, "push", "-u", "origin", "main");
      git(repo, "branch", "feature/preserved");
      if (preservedBy === "remote branch") git(repo, "push", "origin", "feature/preserved");
      git(repo, "remote", "set-head", "origin", "main");
      const gh = vi.fn();
      const worktrees = new WorktreeGit({ projectsRoot, timeoutMs: 5_000,
        processRunner: async (input) => input.command === "gh" ? gh() : runBoundedProcess(input),
      });

      await expect(worktrees.deleteBranch({
        repoId: "demo", branch: "feature/preserved", expectedSha: git(repo, "rev-parse", "main"),
        markerRef: "refs/soulstream/worktree-deletions/preserved",
      })).resolves.toBe("deleted");
      expect(gh).not.toHaveBeenCalled();
    },
  );

  it.each(["merged", "advanced", "gh failure", "no PR"] as const)(
    "checks merged PR head before deleting an unpreserved branch: %s",
    async (scenario) => {
      const { projectsRoot, repo } = makeRepository();
      const remote = join(projectsRoot, "remote.git");
      mkdirSync(remote);
      git(remote, "init", "--bare");
      git(repo, "remote", "add", "origin", remote);
      git(repo, "push", "-u", "origin", "main");
      git(repo, "checkout", "-b", "feature/squashed");
      writeFileSync(join(repo, "feature.txt"), "feature\n");
      git(repo, "add", "feature.txt");
      git(repo, "commit", "-m", "feature");
      const prHead = git(repo, "rev-parse", "HEAD");
      git(repo, "push", "origin", "feature/squashed");
      if (scenario === "advanced") {
        writeFileSync(join(repo, "feature.txt"), "additional local work\n");
        git(repo, "commit", "-am", "local work");
      }
      const expectedSha = git(repo, "rev-parse", "HEAD");
      git(repo, "checkout", "main");
      git(repo, "merge", "--squash", prHead);
      git(repo, "commit", "-m", "squash feature");
      git(repo, "push", "origin", "main", ":feature/squashed");
      git(repo, "remote", "set-head", "origin", "main");
      const gh = vi.fn(async () => {
        if (scenario === "gh failure") throw new Error("gh failed");
        return { stdout: JSON.stringify(scenario === "no PR" ? [] : [{ headRefOid: prHead }]), stderr: "", exitCode: 0 };
      });
      const worktrees = new WorktreeGit({ projectsRoot, timeoutMs: 5_000,
        processRunner: async (input) => input.command === "gh" ? gh() : runBoundedProcess(input),
      });
      const deletion = worktrees.deleteBranch({
        repoId: "demo", branch: "feature/squashed", expectedSha,
        markerRef: "refs/soulstream/worktree-deletions/squashed",
      });
      if (scenario === "merged") {
        await expect(deletion).resolves.toBe("deleted");
        expect(git(repo, "branch", "--list", "feature/squashed")).toBe("");
      } else {
        await expect(deletion).rejects.toMatchObject({ code: "UNPRESERVED_COMMITS" });
        expect(git(repo, "rev-parse", "refs/heads/feature/squashed")).toBe(expectedSha);
      }
      expect(gh).toHaveBeenCalledOnce();
    },
  );

  it("deletes a branch whose commit an update-branch merge head contains", async () => {
    const { projectsRoot, repo } = makeRepository();
    const remote = join(projectsRoot, "remote.git");
    mkdirSync(remote);
    git(remote, "init", "--bare");
    git(repo, "remote", "add", "origin", remote);
    git(repo, "push", "-u", "origin", "main");
    git(repo, "checkout", "-b", "feature/updated");
    writeFileSync(join(repo, "feature.txt"), "feature\n");
    git(repo, "add", "feature.txt");
    git(repo, "commit", "-m", "feature");
    const expectedSha = git(repo, "rev-parse", "HEAD");
    git(repo, "push", "origin", "feature/updated");
    git(repo, "checkout", "main");
    writeFileSync(join(repo, "base.txt"), "base moved\n");
    git(repo, "add", "base.txt");
    git(repo, "commit", "-m", "base moved");
    git(repo, "push", "origin", "main");

    // Simulate GitHub update-branch and a later squash merge in a second clone:
    // the PR head becomes a merge of the branch commit and main, then the remote
    // branch disappears while the local branch stays on the original commit.
    const updater = join(projectsRoot, "updater");
    execFileSync("git", ["clone", remote, updater], { encoding: "utf8" });
    git(updater, "config", "user.email", "test@example.com");
    git(updater, "config", "user.name", "Test");
    git(updater, "checkout", "-B", "feature/updated", "origin/feature/updated");
    git(updater, "merge", "--no-ff", "origin/main", "-m", "Update branch");
    const prHead = git(updater, "rev-parse", "HEAD");
    git(updater, "push", "origin", "HEAD:refs/pull/1/head");
    git(repo, "push", "origin", ":feature/updated");
    git(repo, "remote", "set-head", "origin", "main");
    git(remote, "config", "uploadpack.allowAnySHA1InWant", "true");
    expect(() => git(repo, "rev-parse", "--verify", `${prHead}^{commit}`)).toThrow();

    const gh = vi.fn(async () => ({
      stdout: JSON.stringify([{ headRefOid: prHead }]), stderr: "", exitCode: 0,
    }));
    const worktrees = new WorktreeGit({ projectsRoot, timeoutMs: 5_000,
      processRunner: async (input) => input.command === "gh" ? gh() : runBoundedProcess(input),
    });

    await expect(worktrees.deleteBranch({
      repoId: "demo", branch: "feature/updated", expectedSha,
      markerRef: "refs/soulstream/worktree-deletions/updated",
    })).resolves.toBe("deleted");

    expect(git(repo, "branch", "--list", "feature/updated")).toBe("");
    expect(git(repo, "rev-parse", "--verify", `${prHead}^{commit}`)).toBe(prHead);
  });

  it("refuses a same-name branch replaced before the first deletion attempt", async () => {
    const { projectsRoot, repo } = makeRepository();
    const remote = join(projectsRoot, "replacement-remote.git");
    mkdirSync(remote);
    git(remote, "init", "--bare");
    git(repo, "remote", "add", "origin", remote);
    git(repo, "push", "-u", "origin", "main");
    const worktrees = new WorktreeGit({ projectsRoot, timeoutMs: 5_000 });
    const created = await worktrees.create({
      actorSessionId: "owner",
      repoId: "demo",
      branch: "feature/reused-before-delete",
      mode: "new",
      worktreeId: "worktree-reused-before-delete",
      startPoint: "refs/remotes/origin/main",
    });
    writeFileSync(join(created.path, "feature.txt"), "feature\n");
    git(created.path, "add", "feature.txt");
    git(created.path, "commit", "-m", "feature commit");
    git(repo, "push", "origin", "feature/reused-before-delete");
    const expectedSha = git(created.path, "rev-parse", "HEAD");
    await worktrees.remove({
      repoId: "demo",
      path: created.path,
      worktreeId: "worktree-reused-before-delete",
      managedPaths: [],
    });
    git(repo, "branch", "-D", "feature/reused-before-delete");
    git(repo, "branch", "feature/reused-before-delete", "main");

    await expect(worktrees.deleteBranch({
      repoId: "demo",
      branch: "feature/reused-before-delete",
      expectedSha,
      markerRef: "refs/soulstream/worktree-deletions/worktree-reused-before-delete",
    })).rejects.toMatchObject({ code: "REF_REUSED" });
    expect(git(repo, "rev-parse", "refs/heads/feature/reused-before-delete"))
      .toBe(git(repo, "rev-parse", "main"));
  });

  it("restores managed dependency links when Git removal fails", async () => {
    const { projectsRoot, repo } = makeRepository();
    const worktrees = new WorktreeGit({ projectsRoot, timeoutMs: 5_000,
      processRunner: async (input) => {
        if (input.args[0] === "worktree" && input.args[1] === "remove") {
          throw new GitProcessError("PROCESS_FAILED", "simulated Git removal failure", true);
        }
        return await runBoundedProcess(input);
      },
    });
    const created = await worktrees.create({
      actorSessionId: "owner",
      repoId: "demo",
      branch: "feature/remove-failure",
      mode: "new",
      worktreeId: "worktree-remove-failure",
    });
    const target = join(repo, "node_modules");
    mkdirSync(target);
    const link = join(created.path, "node_modules");
    symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");

    await expect(worktrees.remove({
      repoId: "demo",
      path: created.path,
      worktreeId: "worktree-remove-failure",
      managedPaths: [{ path: "node_modules", target }],
    })).rejects.toMatchObject({ code: "PROCESS_FAILED" });
    expect(realpathSync(link)).toBe(realpathSync(target));
  });

  it("refuses to finish a partial removal when registration reappears", async () => {
    const { projectsRoot, repo } = makeRepository();
    const worktrees = new WorktreeGit({ projectsRoot, timeoutMs: 5_000 });
    const created = await worktrees.create({
      actorSessionId: "owner",
      repoId: "demo",
      branch: "feature/partial-reappeared",
      mode: "new",
      worktreeId: "worktree-partial-reappeared",
    });
    const expectedSha = created.head;
    await worktrees.remove({
      repoId: "demo",
      path: created.path,
      worktreeId: "worktree-partial-reappeared",
      managedPaths: [],
    });
    git(repo, "worktree", "add", created.path, "feature/partial-reappeared");

    await expect(worktrees.finishPartialRemoval({
      repoId: "demo",
      path: created.path,
      branch: "feature/partial-reappeared",
      expectedSha,
    })).rejects.toMatchObject({ code: "WORKTREE_REGISTRATION_CHANGED" });
    expect(existsSync(created.path)).toBe(true);
  });

  it("validates branch names before feeding update-ref stdin", async () => {
    const { projectsRoot } = makeRepository();
    const worktrees = new WorktreeGit({ projectsRoot, timeoutMs: 5_000 });

    await expect(worktrees.deleteBranch({
      repoId: "demo",
      branch: "feature/ok\ndelete refs/heads/main",
      expectedSha: "a".repeat(40),
      markerRef: "refs/soulstream/worktree-deletions/test",
    })).rejects.toMatchObject({ code: "INVALID_BRANCH" });
  });

  it("shares one deadline across sequential Git child processes", async () => {
    const { projectsRoot } = makeRepository();
    const calls: Array<{ name: string; signal: AbortSignal | undefined }> = [];
    const worktrees = new WorktreeGit({
      projectsRoot,
      timeoutMs: 300,
      processRunner: async (input) => {
        const name = input.args[0]!;
        calls.push({ name, signal: input.signal });
        if (name === "check-ref-format") return { stdout: "", stderr: "", exitCode: 0 };
        if (name === "remote") {
          return { stdout: "git@example.invalid:demo.git\n", stderr: "", exitCode: 0 };
        }
        if (name === "fetch") {
          // 실제 대기 시간에 기대지 않고, 첫 아이 전에 걸린 기한 signal 하나가 이후 아이를
          // 끊는지 본다. 아이마다 새 한도를 받으면 signal이 다르고 이 대기는 끝나지 않는다.
          const signal = input.signal!;
          if (!signal.aborted) {
            await new Promise<void>((resolve) => {
              signal.addEventListener("abort", () => resolve(), { once: true });
            });
          }
          throw new GitProcessError("PROCESS_TIMEOUT", "git timed out", true);
        }
        throw new Error(`unexpected git command: ${name}`);
      },
    });

    await expect(worktrees.withOperationDeadline(async () => await worktrees.create({
      actorSessionId: "owner",
      repoId: "demo",
      branch: "feature/shared-deadline",
      mode: "new",
      worktreeId: "worktree-shared-deadline",
    }))).rejects.toMatchObject({ code: "PROCESS_TIMEOUT" });
    expect(calls.map((call) => call.name)).toEqual([
      "check-ref-format",
      "remote",
      "fetch",
    ]);
    // 순차 git 아이 모두 같은 기한 signal을 받았고, 그 하나가 끊겼다.
    expect(calls.every((call) => call.signal === calls[0]!.signal)).toBe(true);
    expect(calls[0]!.signal?.aborted).toBe(true);
  });

  it("uses the extended child timeout only for worktree add", async () => {
    const { projectsRoot } = makeRepository();
    const calls: Array<{ args: string[]; timeoutMs: number }> = [];
    const worktrees = new WorktreeGit({
      projectsRoot,
      timeoutMs: 120_000,
      createTimeoutMs: 1_800_000,
      processRunner: async (input) => {
        calls.push({ args: input.args, timeoutMs: input.timeoutMs });
        return await runBoundedProcess(input);
      },
    });

    await worktrees.withOperationDeadline(async () => await worktrees.create({
      actorSessionId: "owner",
      repoId: "demo",
      branch: "feature/long-create",
      mode: "new",
      worktreeId: "worktree-long-create",
    }), 1_800_000);

    expect(calls.find(({ args }) => args[0] === "worktree" && args[1] === "add")?.timeoutMs)
      .toBe(1_800_000);
    expect(calls.filter(({ args }) => !(args[0] === "worktree" && args[1] === "add")))
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ timeoutMs: 120_000 }),
      ]));
  });

  it("preserves a timed-out initializing worktree and safely recreates it on the same actor retry", async () => {
    const { projectsRoot, repo } = makeRepository();
    let firstAdd = true;
    const processRunner: typeof runBoundedProcess = async (input) => {
      if (firstAdd && input.args[0] === "worktree" && input.args[1] === "add") {
        firstAdd = false;
        await runBoundedProcess(input);
        const path = input.args.at(-2)!;
        git(repo, "worktree", "lock", "--reason", "initializing", path);
        throw new GitProcessError("PROCESS_TIMEOUT", "simulated timeout", true);
      }
      return await runBoundedProcess(input);
    };
    const worktrees = new WorktreeGit({
      projectsRoot,
      timeoutMs: 5_000,
      createTimeoutMs: 5_000,
      processRunner,
    });
    const request = {
      actorSessionId: "owner",
      repoId: "demo",
      branch: "feature/timeout-retry",
      mode: "new" as const,
    };

    await expect(worktrees.create({ ...request, worktreeId: "attempt-1" }))
      .rejects.toMatchObject({ code: "PROCESS_TIMEOUT", terminationConfirmed: true });
    const partial = (await worktrees.list("demo")).find(
      (entry) => entry.branch === request.branch,
    );
    expect(partial).toMatchObject({ kind: "unmanaged", lockedReason: "initializing" });

    await expect(worktrees.create({ ...request, worktreeId: "attempt-2" }))
      .resolves.toMatchObject({ kind: "managed", identity: "attempt-2" });
    expect(git(repo, "branch", "--list", request.branch)).toContain(request.branch);
  });

  it("re-locks an initializing worktree when unlock applies before its process times out", async () => {
    const { projectsRoot, repo } = makeRepository();
    let firstAdd = true;
    let firstUnlock = true;
    let firstRelock = true;
    const processRunner: typeof runBoundedProcess = async (input) => {
      if (firstAdd && input.args[0] === "worktree" && input.args[1] === "add") {
        firstAdd = false;
        await runBoundedProcess(input);
        const path = input.args.at(-2)!;
        git(repo, "worktree", "lock", "--reason", "initializing", path);
        throw new GitProcessError("PROCESS_TIMEOUT", "simulated add timeout", true);
      }
      if (firstUnlock && input.args[0] === "worktree" && input.args[1] === "unlock") {
        firstUnlock = false;
        await runBoundedProcess(input);
        throw new GitProcessError("PROCESS_TIMEOUT", "simulated unlock timeout", true);
      }
      if (firstRelock && input.args[0] === "worktree" && input.args[1] === "lock") {
        firstRelock = false;
        throw new GitProcessError("PROCESS_TIMEOUT", "simulated relock timeout before effect", true);
      }
      return await runBoundedProcess(input);
    };
    const worktrees = new WorktreeGit({
      projectsRoot,
      timeoutMs: 5_000,
      createTimeoutMs: 5_000,
      processRunner,
    });
    const request = {
      actorSessionId: "owner",
      repoId: "demo",
      branch: "feature/unlock-timeout",
      mode: "new" as const,
    };

    await expect(worktrees.create({ ...request, worktreeId: "unlock-timeout-1" }))
      .rejects.toMatchObject({ code: "PROCESS_TIMEOUT" });
    await expect(worktrees.create({ ...request, worktreeId: "unlock-timeout-2" }))
      .rejects.toMatchObject({ code: "PROCESS_TIMEOUT" });

    const preserved = (await worktrees.list("demo")).find(
      (entry) => entry.branch === request.branch,
    );
    expect(preserved).toMatchObject({ lockedReason: "initializing" });
    await expect(worktrees.adopt({
      repoId: "demo",
      path: preserved!.path,
      branch: request.branch,
      expectedHead: preserved!.head,
      worktreeId: "must-not-adopt",
    })).rejects.toMatchObject({ code: "WORKTREE_LOCKED" });

    await expect(worktrees.create({ ...request, worktreeId: "unlock-timeout-3" }))
      .resolves.toMatchObject({ kind: "managed", identity: "unlock-timeout-3" });
  });

  it("accepts a confirmed initializing lock when re-lock applies before its process times out", async () => {
    const { projectsRoot, repo } = makeRepository();
    let firstAdd = true;
    let statusCalls = 0;
    let firstRelock = true;
    const processRunner: typeof runBoundedProcess = async (input) => {
      if (firstAdd && input.args[0] === "worktree" && input.args[1] === "add") {
        firstAdd = false;
        await runBoundedProcess(input);
        const path = input.args.at(-2)!;
        git(repo, "worktree", "lock", "--reason", "initializing", path);
        throw new GitProcessError("PROCESS_TIMEOUT", "simulated add timeout", true);
      }
      if (input.args[0] === "status") {
        statusCalls += 1;
        if (statusCalls === 2) {
          throw new GitProcessError("PROCESS_TIMEOUT", "simulated dirty recheck timeout", true);
        }
      }
      if (firstRelock && input.args[0] === "worktree" && input.args[1] === "lock") {
        firstRelock = false;
        await runBoundedProcess(input);
        throw new GitProcessError("PROCESS_TIMEOUT", "simulated relock timeout after effect", true);
      }
      return await runBoundedProcess(input);
    };
    const worktrees = new WorktreeGit({
      projectsRoot,
      timeoutMs: 5_000,
      createTimeoutMs: 5_000,
      processRunner,
    });
    const request = {
      actorSessionId: "owner",
      repoId: "demo",
      branch: "feature/relock-timeout",
      mode: "new" as const,
    };

    await expect(worktrees.create({ ...request, worktreeId: "relock-timeout-1" }))
      .rejects.toMatchObject({ code: "PROCESS_TIMEOUT" });
    await expect(worktrees.create({ ...request, worktreeId: "relock-timeout-2" }))
      .rejects.toMatchObject({ code: "PROCESS_TIMEOUT" });
    expect((await worktrees.list("demo")).find((entry) => entry.branch === request.branch))
      .toMatchObject({ lockedReason: "initializing" });

    await expect(worktrees.create({ ...request, worktreeId: "relock-timeout-3" }))
      .resolves.toMatchObject({ kind: "managed", identity: "relock-timeout-3" });
  });

  it("never adopts or cleans a locked partial without an exact owned marker", async () => {
    const { projectsRoot, repo } = makeRepository();
    const path = join(projectsRoot, "demo--foreign-initializing");
    git(repo, "worktree", "add", "-b", "feature/foreign-initializing", path, "HEAD");
    git(repo, "worktree", "lock", "--reason", "initializing", path);
    const worktrees = new WorktreeGit({ projectsRoot, timeoutMs: 5_000 });
    const head = git(path, "rev-parse", "HEAD");

    await expect(worktrees.adopt({
      repoId: "demo",
      path,
      branch: "feature/foreign-initializing",
      expectedHead: head,
      worktreeId: "must-not-adopt",
    })).rejects.toMatchObject({ code: "WORKTREE_LOCKED" });
    expect((await worktrees.list("demo")).find((entry) => entry.path === realpathSync(path)))
      .toMatchObject({ kind: "unmanaged", lockedReason: "initializing" });
  });

  it("preserves dirty timeout residue on retry instead of forcing cleanup", async () => {
    const { projectsRoot, repo } = makeRepository();
    let firstAdd = true;
    const processRunner: typeof runBoundedProcess = async (input) => {
      if (firstAdd && input.args[0] === "worktree" && input.args[1] === "add") {
        firstAdd = false;
        await runBoundedProcess(input);
        const path = input.args.at(-2)!;
        writeFileSync(join(path, "user-file.txt"), "preserve\n");
        git(repo, "worktree", "lock", "--reason", "initializing", path);
        throw new GitProcessError("PROCESS_TIMEOUT", "simulated timeout", true);
      }
      return await runBoundedProcess(input);
    };
    const worktrees = new WorktreeGit({
      projectsRoot,
      timeoutMs: 5_000,
      createTimeoutMs: 5_000,
      processRunner,
    });
    const request = {
      actorSessionId: "owner",
      repoId: "demo",
      branch: "feature/dirty-timeout",
      mode: "new" as const,
    };

    await expect(worktrees.create({ ...request, worktreeId: "dirty-attempt-1" }))
      .rejects.toMatchObject({ code: "PROCESS_TIMEOUT" });
    await expect(worktrees.create({
      ...request,
      actorSessionId: "different-actor",
      worktreeId: "dirty-intruder",
    })).rejects.toMatchObject({ code: "WORKTREE_PARTIAL_PRESERVED" });
    await expect(worktrees.create({ ...request, worktreeId: "dirty-attempt-2" }))
      .rejects.toMatchObject({ code: "WORKTREE_PARTIAL_PRESERVED" });
    const partial = (await worktrees.list("demo")).find(
      (entry) => entry.branch === request.branch,
    );
    expect(partial).toMatchObject({ lockedReason: "initializing" });
    expect(existsSync(join(partial!.path, "user-file.txt"))).toBe(true);
  });

  it("preserves a branch reused after partial removal instead of deleting the new ref", async () => {
    const { projectsRoot, repo } = makeRepository();
    const alternate = git(repo, "commit-tree", "HEAD^{tree}", "-m", "alternate");
    let firstAdd = true;
    let replaceBeforeDelete = true;
    const processRunner: typeof runBoundedProcess = async (input) => {
      if (firstAdd && input.args[0] === "worktree" && input.args[1] === "add") {
        firstAdd = false;
        await runBoundedProcess(input);
        const path = input.args.at(-2)!;
        git(repo, "worktree", "lock", "--reason", "initializing", path);
        throw new GitProcessError("PROCESS_TIMEOUT", "simulated timeout", true);
      }
      if (replaceBeforeDelete && input.args[0] === "update-ref" && input.stdin) {
        replaceBeforeDelete = false;
        git(repo, "update-ref", "refs/heads/feature/ref-race", alternate);
      }
      return await runBoundedProcess(input);
    };
    const worktrees = new WorktreeGit({
      projectsRoot,
      timeoutMs: 5_000,
      createTimeoutMs: 5_000,
      processRunner,
    });
    const request = {
      actorSessionId: "owner",
      repoId: "demo",
      branch: "feature/ref-race",
      mode: "new" as const,
    };

    await expect(worktrees.create({ ...request, worktreeId: "ref-race-1" }))
      .rejects.toMatchObject({ code: "PROCESS_TIMEOUT" });
    const partialPath = (await worktrees.list("demo")).find(
      (entry) => entry.branch === request.branch,
    )!.path;
    await expect(worktrees.create({ ...request, worktreeId: "ref-race-2" }))
      .rejects.toMatchObject({ code: "WORKTREE_PARTIAL_BRANCH_PRESERVED" });

    expect(existsSync(partialPath)).toBe(false);
    expect(git(repo, "rev-parse", `refs/heads/${request.branch}`)).toBe(alternate);
  });
});
