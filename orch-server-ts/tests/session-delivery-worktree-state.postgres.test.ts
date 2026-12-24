import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { SqlClient } from "../src/control_plane/control_plane_types.js";
import { SessionDeliveryRepository } from
  "../src/control_plane/repositories/session_delivery_repository.js";
import {
  createFullSchemaPostgresHarness,
  type FullSchemaPostgresHarness,
} from "./board_yjs_postgres_harness.js";

describe("session worktree state lookup over PostgreSQL", () => {
  let harness: FullSchemaPostgresHarness;
  let repository: SessionDeliveryRepository;

  beforeAll(async () => {
    harness = await createFullSchemaPostgresHarness();
    repository = new SessionDeliveryRepository(harness.sql as unknown as SqlClient);
  }, 60_000);

  beforeEach(async () => {
    await harness.sql`DELETE FROM sessions`;
    await harness.sql`DELETE FROM worktrees`;
  });

  afterAll(async () => {
    await harness?.cleanup();
  });

  it("distinguishes a removed worktree from a ready one for a session", async () => {
    await harness.sql`
      INSERT INTO worktrees (
        id, node_id, repo_id, canonical_path, branch, created_from_sha,
        created_by_session_id, worktree_identity, state
      ) VALUES
        ('wt-removed', 'node-a', 'demo', '/projects/removed', 'removed', ${"a".repeat(40)}, 'actor', 'wt-removed', 'removed'),
        ('wt-ready', 'node-a', 'demo', '/projects/ready', 'ready', ${"a".repeat(40)}, 'actor', 'wt-ready', 'ready')
    `;
    await harness.sql`
      INSERT INTO sessions (session_id, worktree_id, status) VALUES
        ('sess-removed', 'wt-removed', 'completed'),
        ('sess-ready', 'wt-ready', 'completed')
    `;

    await expect(repository.getSessionWorktreeState("sess-removed")).resolves.toEqual({
      sessionStatus: "completed", worktreeId: "wt-removed", worktreeState: "removed",
    });
    await expect(repository.getSessionWorktreeState("sess-ready")).resolves.toEqual({
      sessionStatus: "completed", worktreeId: "wt-ready", worktreeState: "ready",
    });
    await expect(repository.getSessionWorktreeState("missing")).resolves.toBeNull();
  });
});
