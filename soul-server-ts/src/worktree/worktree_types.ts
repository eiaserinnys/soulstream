export type WorktreeState = "ready" | "removing" | "removed";
export type WorktreeSetupMode = "none" | "shared_dependencies";
export type WorktreeSetupStatus = "not_requested" | "ready" | "failed";

export interface ManagedWorktreePath {
  path: string;
  target: string;
}

export interface WorktreeRecord {
  id: string;
  nodeId: string;
  repoId: string;
  canonicalPath: string;
  branch: string;
  createdFromSha: string;
  ownerFolderId: string | null;
  createdBySessionId: string;
  state: WorktreeState;
  setupMode: WorktreeSetupMode;
  setupRequired: boolean;
  setupStatus: WorktreeSetupStatus;
  managedPaths: ManagedWorktreePath[];
  worktreeIdentity: string;
  branchDeleteExpectedSha: string | null;
  branchDeleteMarkerRef: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  createdAt?: string;
  updatedAt?: string;
  removedAt?: string | null;
  branchDeletedAt?: string | null;
  mutableByCaller?: boolean;
  removableByCaller?: boolean;
  activeSessionId?: string | null;
}

export interface WorktreeMutationActor {
  actorSessionId: string;
}

/** Per-call switches for worktree reads. */
export interface WorktreeListOptions {
  /**
   * Apply the session-start restart-window schedule. Only the isolation
   * inventory read passes this (card #1350); every other list caller keeps
   * the plain 5s×3 retry.
   */
  restartWindow?: boolean;
}

export type WorktreeRemovalActor = WorktreeMutationActor | { sweeperNodeId: string };

export interface WorktreeSweepCandidate extends WorktreeRecord {
  lastSessionActivityAt: string | Date;
  linkedCardsClosed: boolean;
  hasOpenLinkedCard?: boolean;
}

export interface WorktreeHost {
  sweepCandidates(input: { nodeId: string }): Promise<WorktreeSweepCandidate[]>;
  cardStatusesByNumber?(numbers: number[]): Promise<Array<{ number: number; status: string; status_changed_at: string }>>;
  activeNodePaths?(input: { nodeId: string }): Promise<Array<{ id: string; canonicalPath: string }>>;
  list(input: {
    actorSessionId: string;
    nodeId: string;
    repoId?: string;
    worktreeId?: string;
    excludeRemoved?: boolean;
  }, options?: WorktreeListOptions): Promise<WorktreeRecord[]>;
  register(input: {
    actorSessionId: string;
    id: string;
    nodeId: string;
    repoId: string;
    canonicalPath: string;
    branch: string;
    createdFromSha: string;
    setupMode: WorktreeSetupMode;
    setupRequired: boolean;
    setupStatus: WorktreeSetupStatus;
    managedPaths: ManagedWorktreePath[];
    worktreeIdentity: string;
  }): Promise<WorktreeRecord>;
  updateSetup(input: WorktreeMutationActor & {
    worktreeId: string;
    setupStatus: WorktreeSetupStatus;
    managedPaths: ManagedWorktreePath[];
  }): Promise<WorktreeRecord>;
  beginRemove(input: WorktreeRemovalActor & {
    worktreeId: string;
    expectedSha: string | null;
    branch?: string;
  }): Promise<WorktreeRecord>;
  restoreReady(input: WorktreeRemovalActor & {
    worktreeId: string;
    errorCode: string;
    errorMessage: string;
  }): Promise<WorktreeRecord>;
  finishRemove(input: WorktreeRemovalActor & { worktreeId: string }): Promise<WorktreeRecord>;
  beginBranchDelete(input: WorktreeMutationActor & {
    worktreeId: string;
    expectedSha: string;
    markerRef: string;
  }): Promise<WorktreeRecord>;
  finishBranchDelete(input: WorktreeMutationActor & { worktreeId: string }): Promise<WorktreeRecord>;
  resolveExecution(input: {
    worktreeId: string;
    nodeId: string;
  }): Promise<WorktreeRecord>;
}
