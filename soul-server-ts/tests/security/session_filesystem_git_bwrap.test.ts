import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { describe, expect, it } from "vitest";

import { prepareGitView } from "../../src/runner/session_filesystem_git.js";
import type { IsolationPreparationInput } from "../../src/security/session_isolation_contract.js";
import { createFakeHostPorts } from "../helpers/session_isolation_host_fakes.js";
import { makeTempDir } from "../helpers/temp_dir.js";

const bwrap = "/usr/bin/bwrap";

async function fixture() {
  const root = await makeTempDir("git-view-");
  const repo = join(root, "repo");
  const sandboxDirectory = join(root, "sandbox");
  const common = join(repo, ".git");
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  function git(...args: string[]) {
    return execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args],
      { cwd: root, env, encoding: "utf8" }).trim();
  }
  git("init", "-q", "-b", "main", repo);
  function commit(path: string, value: string) {
    writeFileSync(join(path, "data"), value);
    git("-C", path, "add", "data");
    git("-C", path, "commit", "-qm", value);
  }
  async function start() {
    const bindings = await prepareGitView({
      input: {
        decision: { reason: "effective-permission" },
        registeredRepositories: [{ repoId: "sample", canonicalPath: repo }],
        attachedWorktrees: [], ownedWorktrees: [],
      } as IsolationPreparationInput,
      ports: createFakeHostPorts({ root }),
      sandboxDirectory,
    });
    const child = spawn(bwrap, [
      "--die-with-parent", "--ro-bind", "/", "/", "--dev", "/dev",
      "--bind", sandboxDirectory, sandboxDirectory,
      ...bindings.flatMap(b => [b.writable ? "--bind" : "--ro-bind", b.source, b.destination]),
      "--chdir", repo, "--", "/bin/sh",
    ], { env: { ...env, HOST_VIEW: join(sandboxDirectory, "git-common-ro", "sample") } });
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    let errors = "";
    child.stderr.on("data", chunk => { errors += chunk; });
    async function run(command: string) {
      child.stdin.write(command + '\necho "exit=$?"\n');
      const output = [];
      for (;;) {
        const line = await lines.next();
        if (line.done) throw new Error(errors || "bwrap exited");
        if (line.value.startsWith("exit=")) {
          expect(line.value, command + errors).toBe("exit=0");
          return output.join("\n");
        }
        output.push(line.value);
      }
    }
    return { run, close: () => child.kill() };
  }
  return { root, repo, common, git, commit, start };
}

describe.skipIf(process.platform !== "linux")("live Git view", () => {
  if (process.env.GITHUB_ACTIONS) {
    it("requires bubblewrap", () => expect(existsSync(bwrap)).toBe(true));
  }

  it.skipIf(!existsSync(bwrap))("follows two fast-forwards and packed ref creation and replacement", async () => {
    const { root, repo, common, git, commit, start } = await fixture();
    commit(repo, "base");
    const origin = join(root, "origin");
    git("clone", "-q", repo, origin);
    git("-C", repo, "remote", "add", "origin", origin);
    const index = join(common, "index");
    const packed = join(common, "packed-refs");
    expect(existsSync(packed)).toBe(false);
    const { run, close } = await start();
    try {
      expect(await run("git status --porcelain")).toBe("");
      for (const value of ["first", "second"]) {
        commit(origin, value);
        git("-C", repo, "fetch", "-q", "origin");
        const head = git("-C", origin, "rev-parse", "HEAD");
        const before = statSync(index).ino;
        git("-C", repo, "merge", "--ff-only", "origin/main");
        expect(statSync(index).ino).not.toBe(before);
        expect(await run("git status --porcelain")).toBe("");
        expect(await run("git rev-parse HEAD")).toBe(head);
        const old = existsSync(packed) ? statSync(packed).ino : undefined;
        git("-C", repo, "pack-refs", "--all");
        expect(statSync(packed).ino).not.toBe(old);
        expect(await run("git rev-parse HEAD origin/main")).toBe([head, head].join("\n"));
        expect(await run("git status --porcelain")).toBe("");
        await run("test -L .git/index");
      }
    } finally {
      close();
    }
  });

  it.skipIf(!existsSync(bwrap))("protects host files and keeps local config private", async () => {
    const { repo, common, git, commit, start } = await fixture();
    commit(repo, "base");
    git("-C", repo, "pack-refs", "--all");
    writeFileSync(join(common, "hooks/probe"), "original");
    const snapshot = () => ["index", "packed-refs", "config", "hooks/probe"].map(
      name => readFileSync(join(common, name)),
    );
    const before = snapshot();
    const { run, close } = await start();
    try {
      await run('test -c "$HOST_VIEW/config" && test ! -s "$HOST_VIEW/config"');
      for (const path of [".git/index", ".git/packed-refs", ".git/hooks/probe",
        "$HOST_VIEW/index", "$HOST_VIEW/packed-refs", "$HOST_VIEW/config"]) {
        await run(`test -e "${path}" && ! touch "${path}" && ! rm "${path}"`);
      }
      await run("git config --local test.value private");
      expect(await run("git config --local test.value")).toBe("private");
      expect(snapshot()).toEqual(before);
    } finally {
      close();
    }
  });

  it.skipIf(!existsSync(bwrap))("accepts a repository without an index", async () => {
    const { start } = await fixture();
    const { run, close } = await start();
    try {
      expect(await run("git status --porcelain")).toBe("");
    } finally {
      close();
    }
  });
});
