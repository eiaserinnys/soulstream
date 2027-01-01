import { spawnSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { SqlClient } from "../src/control_plane/control_plane_types.js";
import { WorktreeRepository } from "../src/control_plane/repositories/worktree_repository.js";
import { createFullSchemaPostgresHarness, type FullSchemaPostgresHarness } from "./board_yjs_postgres_harness.js";

const hasPostgres = Boolean(process.env.TEST_DATABASE_URL?.trim()) ||
  spawnSync("docker", ["--version"], { stdio: "ignore" }).status === 0;
const describePostgres = hasPostgres ? describe : describe.skip;

describePostgres("WorktreeRepository.list in PostgreSQL", () => {
  let harness: FullSchemaPostgresHarness;
  let repository: WorktreeRepository;

  beforeAll(async () => {
    harness = await createFullSchemaPostgresHarness();
    repository = new WorktreeRepository(harness.sql as unknown as SqlClient);
  }, 60_000);

  afterAll(async () => {
    await harness?.cleanup();
  });

  it("derives caller ownership from the creating session lineage and the active session in the list row", async () => {
    await harness.sql`
      INSERT INTO folders (id, name) VALUES
        ('actor-folder', 'actor folder'),
        ('other-folder', 'other folder')
    `;
    const worktree = (
      id: string,
      ownerFolderId: string | null,
      createdBySessionId: string,
      createdAt: string,
    ) => ({
      id,
      node_id: "node-a",
      repo_id: "demo",
      canonical_path: `/projects/demo--${id}`,
      branch: id,
      created_from_sha: "a".repeat(40),
      owner_folder_id: ownerFolderId,
      created_by_session_id: createdBySessionId,
      created_at: createdAt,
    });
    const worktrees = [
      worktree("wt-folder-foreign", "other-folder", "actor", "2026-01-05T00:00:00Z"),
      worktree("wt-created", null, "actor", "2026-01-03T00:00:00Z"),
      worktree("wt-unrelated", null, "other", "2026-01-02T00:00:00Z"),
      worktree("wt-folder-own", "actor-folder", "other", "2026-01-02T00:00:00Z"),
      worktree("wt-lineage", null, "caller", "2026-01-04T00:00:00Z"),
    ];
    for (const row of worktrees) {
      await harness.sql`
        INSERT INTO worktrees (
          id, node_id, repo_id, canonical_path, branch, created_from_sha,
          owner_folder_id, created_by_session_id, worktree_identity, created_at
        ) VALUES (
          ${row.id}, ${row.node_id}, ${row.repo_id}, ${row.canonical_path},
          ${row.branch}, ${row.created_from_sha}, ${row.owner_folder_id},
          ${row.created_by_session_id}, ${row.id}, ${row.created_at}
        )
      `;
    }
    await harness.sql`
      INSERT INTO sessions (session_id, folder_id, caller_session_id) VALUES
        ('actor', 'actor-folder', 'caller'),
        ('caller', 'other-folder', NULL),
        ('other', 'other-folder', NULL)
    `;
    await harness.sql`
      INSERT INTO sessions (session_id, worktree_id, status, created_at) VALUES
        ('session-done', 'wt-created', 'completed', '2025-12-31T00:00:00Z'),
        ('session-running', 'wt-created', 'running', '2026-01-03T00:00:00Z')
    `;

    const rows = await repository.list({ actorSessionId: "actor", nodeId: "node-a" });

    expect(rows.map((row) => [row.id, row.mutableByCaller, row.activeSessionId])).toEqual([
      ["wt-folder-own", false, null],
      ["wt-unrelated", false, null],
      ["wt-created", true, "session-running"],
      ["wt-lineage", true, null],
      ["wt-folder-foreign", true, null],
    ]);
    expect(rows[0]).toMatchObject({
      nodeId: "node-a",
      ownerFolderId: "actor-folder",
      createdAt: "2026-01-02T00:00:00.000Z",
    });
  }, 30_000);

  it("excludes removed worktrees only when requested", async () => {
    await harness.sql`
      INSERT INTO worktrees (
        id, node_id, repo_id, canonical_path, branch, created_from_sha,
        created_by_session_id, worktree_identity, state
      ) VALUES
        ('wt-filter-ready', 'node-filter', 'demo', '/projects/filter-ready', 'filter-ready', ${"a".repeat(40)}, 'actor', 'wt-filter-ready', 'ready'),
        ('wt-filter-removed', 'node-filter', 'demo', '/projects/filter-removed', 'filter-removed', ${"a".repeat(40)}, 'actor', 'wt-filter-removed', 'removed')
    `;
    const input = { actorSessionId: "actor", nodeId: "node-filter" };
    expect((await repository.list(input)).map(row => row.id).sort())
      .toEqual(["wt-filter-ready", "wt-filter-removed"]);
    expect((await repository.list({ ...input, excludeRemoved: true })).map(row => row.id))
      .toEqual(["wt-filter-ready"]);
  }, 30_000);

  it("keeps the old branch name on beginRemove when another live row uses the new name", async () => {
    const sha = "b".repeat(40);
    await harness.sql`
      INSERT INTO worktrees (
        id, node_id, repo_id, canonical_path, branch, created_from_sha,
        created_by_session_id, worktree_identity, state
      ) VALUES
        ('wt-rename-conflict', 'node-rename', 'demo', '/projects/rename-conflict', 'feature/old', ${sha}, 'actor', 'wt-rename-conflict', 'ready'),
        ('wt-rename-holder', 'node-rename', 'demo', '/projects/rename-holder', 'feature/taken', ${sha}, 'actor', 'wt-rename-holder', 'ready'),
        ('wt-rename-removed-holder', 'node-rename', 'demo', '/projects/rename-removed-holder', 'feature/reusable', ${sha}, 'actor', 'wt-rename-removed-holder', 'removed'),
        ('wt-rename-reuse', 'node-rename', 'demo', '/projects/rename-reuse', 'feature/reuse-old', ${sha}, 'actor', 'wt-rename-reuse', 'ready'),
        ('wt-rename-free', 'node-rename', 'demo', '/projects/rename-free', 'feature/free-old', ${sha}, 'actor', 'wt-rename-free', 'ready')
    `;

    await expect(repository.beginRemove({
      actorSessionId: "actor", worktreeId: "wt-rename-conflict", expectedSha: sha, branch: "feature/taken",
    })).resolves.toMatchObject({ state: "removing", branch: "feature/old" });
    await expect(repository.beginRemove({
      actorSessionId: "actor", worktreeId: "wt-rename-reuse", expectedSha: sha, branch: "feature/reusable",
    })).resolves.toMatchObject({ state: "removing", branch: "feature/reusable" });
    await expect(repository.beginRemove({
      actorSessionId: "actor", worktreeId: "wt-rename-free", expectedSha: sha, branch: "feature/unclaimed",
    })).resolves.toMatchObject({ state: "removing", branch: "feature/unclaimed" });
  }, 30_000);
});
