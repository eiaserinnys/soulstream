import { access } from "node:fs/promises";
import { join } from "node:path";

import { collectBaseDependencyLinks, dependencyLinksIntoWorktree, type CollectedBaseDependencyLink } from "./worktree_dependency_links.js";
import { WorktreeGit } from "./worktree_git.js";
import { extractCardNumbers, sweepOrphanWorktrees } from "./worktree_orphan_sweep.js";
import { hasActiveProcessInWorktree, scanLinuxProcessWorkingDirs } from "./worktree_process_scan.js";
import { removeWorktreeLocked } from "./worktree_removal.js";
import { RepositoryLock } from "./worktree_repository_lock.js";
import { decideWorktreeSweep, SWEEP_RECENT_MS, type SweepOutcome } from "./worktree_sweep_policy.js";
import { sweepTrash } from "./worktree_trash.js";
import type { WorktreeHost, WorktreeSweepCandidate } from "./worktree_types.js";

interface SweepOptions {
  nodeId: string;
  projectsRoot: string;
  git: WorktreeGit;
  host: WorktreeHost;
  lock: RepositoryLock;
  createTimeoutMs: number;
  assertWorkspaceUnused: (path: string) => void;
  listActiveProcessDirs?: () => Promise<string[]>;
}

export async function sweepWorktrees(options: SweepOptions, input: {
  now?: number;
  onFetchError?: (repoId: string, error: unknown) => void;
}) {
  await sweepTrash(options.projectsRoot);
  const candidates = await options.host.sweepCandidates({ nodeId: options.nodeId });
  const result = {
    candidates: candidates.length,
    removed: 0, recent: 0, in_use: 0, base_links: 0, changes: 0,
    unpushed: 0, not_finished: 0, failed: 0,
    orphanCandidates: 0, orphanRemoved: 0,
    removedWorktreeIds: [] as string[],
    removedOrphanPaths: [] as string[],
    errors: [] as Array<{ worktreeId: string; message: string }>,
  };
  const fetched = new Set<string>();
  const linkInventories = new Map<string, Promise<CollectedBaseDependencyLink[]>>();
  for (const candidate of candidates) {
    try {
      const outcome = await options.git.withOperationDeadline(async () => {
        const commonDirectory = await options.git.commonDirectory(candidate.repoId);
        if (!linkInventories.has(candidate.repoId)) {
          const lockStart = Date.now();
          const preliminary = await options.lock.withLock(commonDirectory, async () =>
            await inspectSweepCandidate(options, candidate, input.now, Date.now() - lockStart));
          if (typeof preliminary === "string") return preliminary;
          // Release the lock for the expensive traversal; candidate gates run again after reacquiring it.
          linkInventories.set(candidate.repoId, collectBaseDependencyLinks(join(options.projectsRoot, candidate.repoId)));
        }
        const baseDependencyLinks = await linkInventories.get(candidate.repoId)!;
        const lockStart = Date.now();
        return await options.lock.withLock(commonDirectory, async () =>
          await sweepCandidate(options, candidate, fetched, baseDependencyLinks, input, Date.now() - lockStart));
      }, options.createTimeoutMs);
      result[outcome]++;
      if (outcome === "removed") result.removedWorktreeIds.push(candidate.id);
    } catch (error) {
      if (errorCode(error) === "WORKTREE_IN_USE") result.in_use++;
      else {
        result.failed++;
        result.errors.push({ worktreeId: candidate.id, message: error instanceof Error ? error.message : String(error) });
      }
    }
  }
  const orphan = await sweepOrphanWorktrees({
    nodeId: options.nodeId,
    projectsRoot: options.projectsRoot,
    git: options.git,
    host: options.host,
    lock: options.lock,
    assertWorkspaceUnused: options.assertWorkspaceUnused,
    listActiveProcessDirs: options.listActiveProcessDirs ?? scanLinuxProcessWorkingDirs,
  }, input);
  result.orphanCandidates = orphan.orphanCandidates;
  result.orphanRemoved = orphan.orphanRemoved;
  result.removedOrphanPaths.push(...orphan.removedOrphanPaths);
  for (const error of orphan.errors) {
    result.failed++;
    result.errors.push({ worktreeId: error.path, message: error.message });
  }
  return result;
}

async function inspectSweepCandidate(
  options: SweepOptions,
  record: WorktreeSweepCandidate,
  now?: number,
  lockWaitMs = 0,
): Promise<"recent" | "removed" | "in_use" | { idleMs: number }> {
  const gitActivity = await options.git.lastWorktreeActivityMs(record.repoId, record.canonicalPath);
  const idleMs = (now ?? Date.now()) - Math.max(new Date(record.lastSessionActivityAt).getTime(), gitActivity);
  if (idleMs < SWEEP_RECENT_MS) return "recent";
  const actor = { sweeperNodeId: options.nodeId };
  if (!await pathExists(record.canonicalPath)) {
    await removeWorktreeLocked({ ...options, lockWaitMs }, record, actor);
    return "removed";
  }
  options.assertWorkspaceUnused(record.canonicalPath);
  const processDirs = await (options.listActiveProcessDirs ?? scanLinuxProcessWorkingDirs)();
  if (hasActiveProcessInWorktree(record.canonicalPath, processDirs)) return "in_use";
  return { idleMs };
}

async function sweepCandidate(
  options: SweepOptions,
  record: WorktreeSweepCandidate,
  fetched: Set<string>,
  baseDependencyLinks: readonly CollectedBaseDependencyLink[],
  input: { now?: number; onFetchError?: (repoId: string, error: unknown) => void },
  lockWaitMs: number,
): Promise<SweepOutcome> {
  const inspected = await inspectSweepCandidate(options, record, input.now, lockWaitMs);
  if (typeof inspected === "string") return inspected;
  const { idleMs } = inspected;
  const links = dependencyLinksIntoWorktree(baseDependencyLinks, record.canonicalPath);
  if (links.length) return "base_links";
  const dirty = await options.git.inspectDirty(record.canonicalPath, record.managedPaths.map(path => path.path), undefined, { includeIgnored: false });
  if (dirty.tracked.length || dirty.untracked.length) return "changes";
  if (!fetched.has(record.repoId)) {
    fetched.add(record.repoId);
    try {
      await options.git.fetchOrigin(record.repoId);
    } catch (error) {
      input.onFetchError?.(record.repoId, error);
    }
  }
  const registration = await options.git.registeredWorktree({
    repoId: record.repoId, path: record.canonicalPath,
  });
  const branch = registration?.branch ?? record.branch;
  const head = await options.git.removalHead({
    repoId: record.repoId, path: record.canonicalPath,
    worktreeId: record.worktreeIdentity, branch,
  });
  const state = await options.git.sweepCommitState(record.repoId, head);
  const prMerged = !state.merged && (
    (await options.git.mergedPullRequestHeads(record.repoId, branch)).includes(head)
    || await options.git.isPatchAppliedToDefaultRef(record.repoId, head)
  );
  const reflected = state.pushed || state.merged || prMerged;
  let hasOpenLinkedCard = record.hasOpenLinkedCard === true;
  let linkedCardsClosed = record.linkedCardsClosed;
  if (!linkedCardsClosed && !hasOpenLinkedCard) {
    const numbers = [...new Set([...extractCardNumbers(record.branch), ...extractCardNumbers(branch)])];
    const statuses = numbers.length > 0 && options.host.cardStatusesByNumber
      ? await options.host.cardStatusesByNumber(numbers).catch(() => [])
      : [];
    hasOpenLinkedCard = statuses.some(item => item.status !== "done" && item.status !== "cancelled");
    linkedCardsClosed = !hasOpenLinkedCard
      && statuses.length > 0
      && statuses.every(item => item.status === "done" || item.status === "cancelled")
      && reflected;
  }
  const outcome = decideWorktreeSweep({ idleMs, missing: false, inUse: false, baseLinks: false,
    changes: false, pushed: reflected,
    merged: (state.merged && head !== record.createdFromSha) || prMerged,
    linkedCardsClosed, hasOpenLinkedCard });
  if (outcome === "removed") await removeWorktreeLocked({ ...options, baseDependencyLinks, lockWaitMs }, record, { sweeperNodeId: options.nodeId });
  return outcome;
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function errorCode(error: unknown): string | undefined {
  return error !== null && typeof error === "object" && "code" in error ? String(error.code) : undefined;
}
