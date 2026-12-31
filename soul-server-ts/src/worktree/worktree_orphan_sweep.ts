import { stat } from "node:fs/promises";
import { basename, join } from "node:path";

import { collectBaseDependencyLinks, dependencyLinksIntoWorktree, type CollectedBaseDependencyLink } from "./worktree_dependency_links.js";
import { WorktreeGit, samePath, type WorktreeListEntry } from "./worktree_git.js";
import { hasActiveProcessInWorktree } from "./worktree_process_scan.js";
import { listRepositoryIdsAsync } from "./worktree_repository_scan.js";
import { RepositoryLock } from "./worktree_repository_lock.js";
import { SWEEP_RECENT_MS } from "./worktree_sweep_policy.js";
import { cleanupTrashItem } from "./worktree_trash.js";
import type { WorktreeHost } from "./worktree_types.js";

export interface OrphanSweepOptions {
  nodeId: string;
  projectsRoot: string;
  git: WorktreeGit;
  host: WorktreeHost;
  lock: RepositoryLock;
  assertWorkspaceUnused: (path: string) => void;
  listActiveProcessDirs: () => Promise<string[]>;
}

export interface OrphanSweepInput {
  now?: number;
  onFetchError?: (repoId: string, error: unknown) => void;
}

export interface OrphanSweepResult {
  orphanCandidates: number;
  orphanRemoved: number;
  removedOrphanPaths: string[];
  errors: Array<{ path: string; message: string }>;
}

interface OrphanCandidate {
  repoId: string;
  entry: WorktreeListEntry;
  deployPrNumber: number | null;
  cardNumbers: number[];
  isDeploy: boolean;
}

export function extractCardNumbers(text: string): number[] {
  const numbers = new Set<number>();
  for (const match of text.matchAll(/(?:^|[^a-z0-9])card[-_]?(\d+)(?=$|[^0-9])/gi)) {
    numbers.add(Number(match[1]));
  }
  return [...numbers];
}

export function extractDeployPrNumber(text: string): number | null {
  for (const match of text.matchAll(/deploy[-_/]pr[-_/]?(\d+)/gi)) {
    return Number(match[1]);
  }
  return null;
}

export function isDeployOrphanWorktree(entry: { path: string; branch?: string }): boolean {
  return /(?:^|--|-)deploy(?:[-_]|$)/.test(basename(entry.path))
    || (entry.branch !== undefined && /^deploy(?:[-_/]|$)/.test(entry.branch));
}

export async function sweepOrphanWorktrees(
  options: OrphanSweepOptions,
  input: OrphanSweepInput = {},
): Promise<OrphanSweepResult> {
  const result: OrphanSweepResult = { orphanCandidates: 0, orphanRemoved: 0, removedOrphanPaths: [], errors: [] };
  if (!options.host.activeNodePaths) return result;
  let activePaths: Array<{ id: string; canonicalPath: string }>;
  try {
    activePaths = await options.host.activeNodePaths({ nodeId: options.nodeId });
  } catch {
    return result;
  }
  const candidates = await collectOrphanCandidates(options, activePaths, result);
  result.orphanCandidates = candidates.length;
  const statuses = await lookupCardStatuses(options.host, [...new Set(candidates.flatMap(candidate => candidate.cardNumbers))]);
  const statusByNumber = new Map(statuses.map(item => [item.number, item.status]));
  const eligible = candidates.filter(candidate => {
    const hasOpenCard = candidate.cardNumbers.some(number => {
      const status = statusByNumber.get(number);
      return status !== undefined && status !== "done" && status !== "cancelled";
    });
    if (hasOpenCard) return false;
    if (candidate.isDeploy) return true;
    const found = candidate.cardNumbers
      .map(number => statusByNumber.get(number))
      .filter((status): status is string => status !== undefined);
    return found.length > 0 && found.every(status => status === "done" || status === "cancelled");
  });
  const byRepo = new Map<string, OrphanCandidate[]>();
  for (const candidate of eligible) {
    const list = byRepo.get(candidate.repoId);
    if (list) list.push(candidate);
    else byRepo.set(candidate.repoId, [candidate]);
  }
  for (const [repoId, repoCandidates] of byRepo) {
    try {
      await sweepRepositoryCandidates(options, repoId, repoCandidates, input, result);
    } catch (error) {
      result.errors.push({ path: repoId, message: errorMessage(error) });
    }
  }
  return result;
}

async function collectOrphanCandidates(
  options: OrphanSweepOptions,
  activePaths: Array<{ id: string; canonicalPath: string }>,
  result: OrphanSweepResult,
): Promise<OrphanCandidate[]> {
  const candidates: OrphanCandidate[] = [];
  for (const repoId of await listRepositoryIdsAsync(options.projectsRoot)) {
    let entries: WorktreeListEntry[];
    try {
      entries = await options.git.list(repoId);
    } catch (error) {
      result.errors.push({ path: repoId, message: errorMessage(error) });
      continue;
    }
    for (const entry of entries) {
      if (entry.kind === "base" || entry.kind === "external" || entry.kind === "missing") continue;
      if (entry.lockedReason !== undefined) continue;
      const active = activePaths.some(activePath =>
        samePath(activePath.canonicalPath, entry.path)
        || (entry.identity !== undefined && activePath.id === entry.identity));
      if (active) continue;
      const text = `${basename(entry.path)} ${entry.branch ?? ""}`;
      const isDeploy = isDeployOrphanWorktree(entry);
      const cardNumbers = extractCardNumbers(text);
      if (!isDeploy && cardNumbers.length === 0) continue;
      candidates.push({ repoId, entry, deployPrNumber: extractDeployPrNumber(text), cardNumbers, isDeploy });
    }
  }
  return candidates;
}

async function lookupCardStatuses(
  host: WorktreeHost,
  numbers: number[],
): Promise<Array<{ number: number; status: string; status_changed_at: string }>> {
  if (numbers.length === 0 || !host.cardStatusesByNumber) return [];
  try {
    return await host.cardStatusesByNumber(numbers);
  } catch {
    return [];
  }
}

async function sweepRepositoryCandidates(
  options: OrphanSweepOptions,
  repoId: string,
  candidates: OrphanCandidate[],
  input: OrphanSweepInput,
  result: OrphanSweepResult,
): Promise<void> {
  const commonDirectory = await options.git.commonDirectory(repoId);
  let baseDependencyLinks: CollectedBaseDependencyLink[] | undefined;
  const fetched = { value: false };
  for (const candidate of candidates) {
    try {
      if (baseDependencyLinks === undefined) {
        baseDependencyLinks = await collectBaseDependencyLinks(join(options.projectsRoot, repoId));
      }
      const removed = await options.lock.withLock(commonDirectory, async () =>
        await sweepOrphanCandidate(options, candidate, baseDependencyLinks!, input, fetched));
      if (removed) {
        result.orphanRemoved++;
        result.removedOrphanPaths.push(candidate.entry.path);
      }
    } catch (error) {
      result.errors.push({ path: candidate.entry.path, message: errorMessage(error) });
    }
  }
}

async function sweepOrphanCandidate(
  options: OrphanSweepOptions,
  candidate: OrphanCandidate,
  baseDependencyLinks: readonly CollectedBaseDependencyLink[],
  input: OrphanSweepInput,
  fetched: { value: boolean },
): Promise<boolean> {
  const { entry, repoId } = candidate;
  const path = entry.path;
  let adminActivity: number;
  let directoryActivity: number;
  try {
    [adminActivity, directoryActivity] = await Promise.all([
      options.git.lastWorktreeActivityMs(repoId, path),
      stat(path).then(value => value.mtimeMs),
    ]);
  } catch {
    return false;
  }
  const idleMs = (input.now ?? Date.now()) - Math.max(adminActivity, directoryActivity);
  if (idleMs < SWEEP_RECENT_MS) return false;
  try {
    options.assertWorkspaceUnused(path);
  } catch {
    return false;
  }
  if (hasActiveProcessInWorktree(path, await options.listActiveProcessDirs())) return false;
  if (dependencyLinksIntoWorktree(baseDependencyLinks, path).length > 0) return false;
  const dirty = await options.git.inspectDirty(path, [], undefined, { includeIgnored: false });
  if (dirty.tracked.length || dirty.untracked.length) return false;
  if (!fetched.value) {
    fetched.value = true;
    try {
      await options.git.fetchOrigin(repoId);
    } catch (error) {
      input.onFetchError?.(repoId, error);
    }
  }
  const state = await options.git.sweepCommitState(repoId, entry.head);
  let prMerged = false;
  if (!state.merged) {
    const branchMerged = entry.branch
      ? (await options.git.mergedPullRequestHeads(repoId, entry.branch)).includes(entry.head)
      : false;
    const prNumberMerged = !branchMerged && candidate.deployPrNumber !== null
      ? await options.git.isMergedPullRequestNumber(repoId, candidate.deployPrNumber, entry.head)
      : false;
    prMerged = branchMerged || prNumberMerged;
  }
  const patchMerged = !state.merged && !prMerged
    && await options.git.isPatchAppliedToDefaultRef(repoId, entry.head);
  if (!(state.pushed || state.merged || prMerged || patchMerged)) return false;
  const destination = await options.git.moveOrphanToTrash(path);
  await options.git.pruneOrphanWorktree(repoId, path);
  void cleanupTrashItem(options.projectsRoot, basename(destination)).catch(() => {});
  return true;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
