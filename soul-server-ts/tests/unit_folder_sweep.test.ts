import { mkdtemp, mkdir, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { sweepUnitFolders } from "../src/worktree/unit_folder_sweep.js";

const roots: string[] = [];
const day = 24 * 60 * 60 * 1000;
const now = Date.parse("2026-11-30T00:00:00Z");
const logger = { info: vi.fn(), warn: vi.fn() };

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
  vi.clearAllMocks();
});

describe("unit folder sweep", () => {
  it("removes only old completed and cancelled cards, including across workspace roots", async () => {
    const root = await mkdtemp(join(tmpdir(), "unit-sweep-")); roots.push(root);
    const workspace = join(root, "workspace"), projects = join(root, "other", ".projects");
    const first = join(workspace, ".local", "tmp"), second = join(root, "other", ".local", "tmp");
    await mkdir(first, { recursive: true }); await mkdir(second, { recursive: true });
    for (const name of ["card100", "card101", "card102", "card103", "card104", "card105", "card107", "card-108", "agent-r"]) {
      await mkdir(join(first, name));
    }
    await mkdir(join(second, "card106"));
    await symlink(join(first, "card100"), join(first, "card109"), "dir");
    const rows = [
      [100, "done", 4], [101, "done", 1], [102, "running", 10], [103, "review", 10],
      [104, "awaiting_verification", 10], [106, "cancelled", 4], [107, "on_hold", 10], [109, "done", 4],
    ] as const;
    const fetchCards = vi.fn(async (_numbers: number[]) => rows.map(([number, status, days]) => ({
      number, status, status_changed_at: new Date(now - days * day).toISOString(),
    })));

    let enabled = false;
    const input = { workspaceDirs: [workspace, workspace], projectsRoot: projects, fetchCards, logger, now, isEnabled: () => enabled };
    await sweepUnitFolders(input);
    expect(fetchCards).not.toHaveBeenCalled();
    expect(await readdir(first)).toContain("card100");

    enabled = true;
    await sweepUnitFolders(input);

    expect(fetchCards).toHaveBeenCalledOnce();
    expect(fetchCards.mock.calls[0]![0].sort((a, b) => a - b)).toEqual([100, 101, 102, 103, 104, 105, 106, 107]);
    expect((await readdir(first)).sort()).toEqual(["card-108", "card101", "card102", "card103", "card104", "card105", "card107", "card109", "agent-r"].sort());
    expect(await readdir(second)).toEqual([]);
  });

  it("leaves all folders intact if the host lookup fails", async () => {
    const root = await mkdtemp(join(tmpdir(), "unit-sweep-")); roots.push(root);
    const tmp = join(root, ".local", "tmp"); await mkdir(join(tmp, "card100"), { recursive: true });
    const fetchCards = vi.fn(async () => { throw new Error("orch unavailable"); });
    await expect(sweepUnitFolders({ isEnabled: () => true, workspaceDirs: [root], projectsRoot: join(root, ".projects"), fetchCards, logger, now })).rejects.toThrow("orch unavailable");
    expect(await readdir(tmp)).toEqual(["card100"]);
  });
});
