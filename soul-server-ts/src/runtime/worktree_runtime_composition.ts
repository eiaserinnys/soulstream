import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { Logger } from "pino";

import type { Env } from "../config.js";
import { WorktreeHostClient } from "../control_plane/worktree_host_client.js";
import { PersistenceHostTransport, type HostClientConfig } from "../control_plane/persistence_host_transport.js";
import { WorktreeGit } from "../worktree/worktree_git.js";
import { WORKTREE_OPERATION_TIMEOUT_MS } from "../worktree/worktree_timeouts.js";
import { RepositoryLock } from "../worktree/worktree_repository_lock.js";
import { WorktreeService } from "../worktree/worktree_service.js";
import { WorktreeSweeper } from "../worktree/worktree_sweeper.js";
import { sweepUnitFolders, type CardSweepStatus } from "../worktree/unit_folder_sweep.js";
import { sweepIsolatedCache } from "../worktree/isolated_cache_sweep.js";

export function composeWorktreeSweeper(
  worktreeService: WorktreeService | undefined,
  logger: Pick<Logger, "info" | "warn">,
  projectsRoot: string | undefined,
  listWorkspaceDirs: () => string[],
  hostConfig: HostClientConfig,
  isUnitFolderSweepEnabled: () => boolean,
): WorktreeSweeper | undefined {
  if (!worktreeService || !projectsRoot) return undefined;
  const host = new PersistenceHostTransport(hostConfig);
  const sweeper = new WorktreeSweeper({
    sweep: async () => {
      try {
        await sweepUnitFolders({ workspaceDirs: listWorkspaceDirs(), projectsRoot, logger,
          isEnabled: isUnitFolderSweepEnabled,
          fetchCards: numbers => host.request<CardSweepStatus[]>("worktrees", "card_statuses_by_number", [numbers]) });
      } catch (err) {
        logger.warn({ err }, "Unit folder sweep failed");
      }
      try {
        await sweepIsolatedCache({ homeDirectory: homedir(), logger });
      } catch (err) {
        logger.warn({ err }, "Isolated cache sweep failed");
      }
      return await worktreeService.sweep({
        onFetchError: (repoId, err) => logger.warn({ repoId, err }, "Worktree sweep fetch failed; using current refs"),
      });
    },
    logger,
  });
  sweeper.start();
  return sweeper;
}

export function composeWorktreeService(
  env: Env,
  hostConfig: HostClientConfig,
  listActiveWorkspaceDirs: () => string[],
  onWorktreeCreated?: () => void,
): WorktreeService | undefined {
  if (!env.WORKTREE_MCP_ENABLED) return undefined;
  const projectsRoot = env.WORKTREE_PROJECTS_ROOT;
  if (!projectsRoot) {
    throw new Error("WORKTREE_PROJECTS_ROOT is required when worktree MCP is enabled");
  }
  return new WorktreeService({
    nodeId: env.SOULSTREAM_NODE_ID,
    projectsRoot,
    git: new WorktreeGit({
      projectsRoot,
      timeoutMs: WORKTREE_OPERATION_TIMEOUT_MS,
      createTimeoutMs: env.WORKTREE_CREATE_TIMEOUT_MS,
    }),
    createTimeoutMs: env.WORKTREE_CREATE_TIMEOUT_MS,
    lock: new RepositoryLock({
      lockRoot: join(tmpdir(), "soulstream-worktree-locks"),
      defaultTimeoutMs: 120_000,
    }),
    host: new WorktreeHostClient(hostConfig),
    listActiveWorkspaceDirs,
    ...(onWorktreeCreated ? { onCreated: onWorktreeCreated } : {}),
  });
}

export async function resolveWorktreeWorkspace(
  service: WorktreeService | undefined,
  worktreeId: string,
): Promise<string> {
  if (!service) {
    throw new Error(`WORKTREE_UNAVAILABLE: resolver missing for ${worktreeId}`);
  }
  return await service.resolveExecutionWorkspace(worktreeId);
}
