export type AutomationPlane = "guard" | "automation";

export type AutomationCapabilities = {
  presetParameters: boolean;
  revisions: boolean;
  replay: boolean;
  killSwitch: boolean;
  folderBindings: boolean;
  cardReset: boolean;
  shadowMode: boolean;
  requireApproval: boolean;
  folderMaxHop: boolean;
  guardPlane: boolean;
  processView: boolean;
  simulation: boolean;
  publishGate: boolean;
  recurringFacade: boolean;
};

export type AutomationEventType = { type: string; lineage: string };
export type AutomationActionType = { type: string; terminal: boolean };

export type AutomationCatalog = {
  schemaVersion: number;
  events: AutomationEventType[];
  facts: string[];
  actions: AutomationActionType[];
  roles: string[];
  presets: string[];
  planes?: AutomationPlane[];
  processStages?: string[];
  capabilities: AutomationCapabilities;
};

export type PredicateValue = string | boolean | number | null;

export type AutomationPredicate =
  | { fact: string; op: "eq" | "neq" | "gte" | "lte"; value: PredicateValue }
  | { fact: string; op: "exists"; value?: boolean }
  | { fact: string; op: "in" | "not_in"; value: PredicateValue[] }
  | { and: AutomationPredicate[] }
  | { or: AutomationPredicate[] }
  | { not: AutomationPredicate };

export type EventTrigger = {
  id: string;
  type: "event";
  event: string;
  cooldownSeconds?: number;
  onSuppressed?: "drop" | "coalesce";
};
export type ThresholdTrigger = {
  id: string;
  type: "threshold";
  event: string;
  threshold: number;
  windowDays: number;
  distinctBy: string;
};
export type IntervalTrigger = {
  id: string;
  type: "interval";
  everyDays?: number;
  everySeconds?: number;
  first?: "immediate" | "after_interval";
  anchor?: "last_regular_claim" | "last_fired";
  misfire?: "coalesce";
};
export type NodeResourceCondition = "threshold_exceeded" | "recovered" | "low_load";
export type NodeResourceMetric = "cpu" | "memory" | "disk" | "any";
export type NodeResourceTrigger = {
  id: string;
  type: "node_resource";
  condition: NodeResourceCondition;
  metric?: NodeResourceMetric;
  usagePercentThreshold?: number;
  loadPerCoreThreshold?: number | null;
  minAvailableGib?: number | null;
  recoveryMarginPercent?: number;
  cpuMaxUsagePercent?: number;
  memoryMaxUsagePercent?: number;
  diskMaxUsagePercent?: number;
  sustainedSeconds: number;
  cooldownSeconds?: number;
};
export type AutomationTrigger = EventTrigger | ThresholdTrigger | IntervalTrigger | NodeResourceTrigger;

export type AutomationActionOption = { id: string; label: string; description?: string; effect?: "cancel_card" | "accept_as_is" | "replay_run" };

export type AutomationAction = {
  type: string; terminal?: boolean; linkType?: "escalation" | "advise"; returnOn?: ("done" | "cancelled")[];
  assigneeBinding?: string; folder?: "source"; guidance?: string;
  targetBinding?: "card.assignee_session" | "folder.advisor" | "librarian.team" | "pas.node_alerts"; messageTemplate?: string; cardLimit?: number;
  deliveryIntent?: "durable_next_turn"; keepWorktree?: boolean; keepReviewCount?: boolean; handoffTemplate?: string;
  to?: "folder.owner"; deliverTo?: "card.assignee_session"; questionTitleTemplate?: string; questionTextTemplate?: string; options?: AutomationActionOption[];
};

export type RuleDefinition = {
  plane: AutomationPlane;
  mode?: "live" | "shadow";
  requireApproval?: boolean;
  processStage?: string;
  trigger: AutomationTrigger;
  additionalTriggers?: AutomationTrigger[];
  when: AutomationPredicate;
  onUnknown?: "deny" | "allow";
  then: AutomationAction[];
  cooldownSeconds: number;
  maxPerDay: number;
};

export type RuleHealthState = "healthy" | "tripped" | "setup_required" | "needs_review";
export type RevisionStatus = "draft" | "proposed" | "approved" | "rejected" | "superseded";
export type RunState =
  | "queued"
  | "running"
  | "accepted"
  | "completed"
  | "failed"
  | "unknown"
  | "suppressed"
  | "permission_revoked"
  | "superseded";

export type SerializedRevision = {
  revisionId: string;
  ruleId: string;
  revisionNo: number;
  baseRevisionId: string | null;
  schemaVersion: number;
  status: RevisionStatus;
  definition: RuleDefinition;
  executionBinding: unknown;
  authoredByKind: "user" | "agent" | "system";
  authoredByUserId: string | null;
  authoredBySessionId: string | null;
  approvedByUserId: string | null;
  approvedAt: string | null;
  reason: string | null;
  createdAt: string;
};

export type LastFailedRun = { runId: string; finishedAt: string | null; error: string | null };

export type AutomationRule = {
  id: string;
  name: string;
  description: string;
  plane: AutomationPlane;
  scopeKind: "system" | "folder";
  scopeTargetId: string | null;
  folderId: string | null;
  inheritToChildren: boolean;
  ownerKind: string;
  ownerId: string | null;
  activeRevisionId: string | null;
  presetId: string | null;
  presetVersion: number | null;
  presetMode: string | null;
  enabled: boolean;
  healthState: RuleHealthState;
  consecutiveFailures: number;
  lastError: string | null;
  trippedAt: string | null;
  archived: boolean;
  archivedAt: string | null;
  version: number;
  createdByUserId: string | null;
  createdAt: string;
  updatedAt: string;
  revision: SerializedRevision | null;
  lastFailedRun: LastFailedRun | null;
  requireApproval?: boolean;
  processStage?: string | null;
  pendingProposalCount?: number;
  latestProposal?: SerializedRevision | null;
};

export type AutomationRun = {
  runId: string;
  ruleId: string;
  revisionId: string;
  triggerId: string;
  eventId: string;
  dedupeKey: string;
  folderId: string | null;
  cardId: string | null;
  unitKey: string | null;
  subjectKind: string;
  subjectId: string;
  subjectKey: string;
  generation: string;
  state: RunState;
  suppressReason: string | null;
  error: string | null;
  attempts: number;
  executeAfter: string | null;
  completedStepIndex: number;
  inputSnapshot: unknown;
  resultRef: string | null;
  replayOfRunId: string | null;
  supersededByRunId: string | null;
  executionPrincipal: unknown;
  rootEventId: string;
  hop: number;
  ruleLineage: unknown;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  updatedAt: string;
};

export type KillSwitchFolderEntry = {
  stopped: boolean;
  updatedBy?: string;
  updatedAt?: string;
  reason?: string;
};

export type KillSwitchView = {
  version: number;
  global: boolean;
  folders: string[];
  folderEntries: Record<string, KillSwitchFolderEntry>;
  folderId?: string;
  folderEntry?: KillSwitchFolderEntry | null;
  stopped?: boolean;
  globalEntry?: KillSwitchFolderEntry | null;
  updatedBy?: string;
  updatedAt?: string;
  reason?: string;
  guardProtectedCount?: number;
  automationPausedCount?: number;
  guardUnaffected?: boolean;
};

export type KillSwitchPatch = {
  expectedVersion: number;
  stopped: boolean;
  folderId?: string;
  reason?: string;
};

export type FolderBindings = {
  folderId: string;
  bindings: { triage?: string };
  version: number;
};

export type FolderBindingsPatch = {
  expectedVersion: number;
  bindings: { triage?: string | null };
};

export type ValidationIssue = { path: string; message: string };

export type PresetParameters = {
  threshold?: number;
  windowDays?: number;
  cooldownSeconds?: number;
  maxPerDay?: number;
};

export type CreateRuleInput = {
  name: string;
  description?: string;
  scopeKind?: "system" | "folder";
  folderId?: string;
  inheritToChildren?: boolean;
  preset?: string | { id: string; parameters?: PresetParameters };
  definition?: RuleDefinition;
  enabled?: boolean;
};

export type UpdateRuleInput = {
  expectedVersion: number;
  name?: string;
  description?: string;
  definition?: RuleDefinition;
  preset?: string | { id: string; parameters?: PresetParameters };
  reason?: string;
};

export type RuleStateInput = {
  expectedVersion: number;
  enabled?: boolean;
  resetHealth?: true;
};

export type RunListOptions = {
  folderId?: string;
  ruleId?: string;
  cardId?: string;
  state?: RunState;
  cursor?: string;
  limit?: number;
};

export type CardAutomationState = {
  cardId: string;
  states: unknown[];
  suppressedRuns: { count: number; latest: unknown };
};

export type CardResetResult = {
  cardId: string;
  resetCount: number;
  eventUuid: string;
  states: unknown[];
};

export type ShadowComparison = {
  runId: string; ruleId: string; ruleName?: string; matched: boolean | null; mismatchFields: string[];
  sideEffectsExecuted: boolean | null; automationDecision: unknown; legacyDecision: unknown; createdAt: string; finishedAt: string | null;
};
export type ShadowComparisonSummary = { total: number; matched: number; mismatched: number; uncompared: number };
export type ShadowComparisonsResponse = { summary: ShadowComparisonSummary; comparisons: ShadowComparison[]; nextCursor: string | null };
export type ShadowComparisonOptions = { ruleId?: string; matched?: boolean; cursor?: string; limit?: number };
export type ProposalInput = { expectedVersion?: number; baseRevisionId?: string; definition: RuleDefinition; reason?: string };
export type RevisionDiffChange = { field: string; before: unknown; after: unknown };
export type RevisionDiff = {
  revision: SerializedRevision; baseRevision: SerializedRevision | null;
  currentActiveRevision: SerializedRevision | null; baseConflict: boolean; changes: RevisionDiffChange[];
};
export type ApproveRevisionInput = { expectedBaseRevisionId?: string; acknowledgeBaseConflict?: boolean; reason?: string };
export type RejectRevisionInput = { reason?: string };
export type SimulationDecision = "allow" | "deny" | "match" | "no_match" | "suppressed" | "tripped" | "disabled";
export type SimulationTrace = { fact: string; op: string; expected: unknown; actual: unknown; result: "pass" | "fail" | "unknown" };
export type SimulationSafety = {
  plane: string; killSwitchActive: boolean; guardProtected: boolean; hop: number; maxHop: number;
  withinHopLimit: boolean; suppressReason?: string | null;
};
export type SimulationResult = {
  ruleId: string; ruleName: string; plane: string; enabled: boolean; decision: SimulationDecision;
  matched: boolean; guardProtected: boolean; factsEvaluated: number; predicateTrace: SimulationTrace[];
  safety: SimulationSafety; plannedAction: unknown; guidance?: string | null;
};
export type SimulateRequest = {
  ruleId?: string; definition?: RuleDefinition; folderId?: string; includeFolderRules?: boolean;
  eventType: string; facts?: Record<string, unknown>; hop?: number; killSwitchActive?: boolean; scenarioId?: string;
};
export type SimulateResponse = { evaluatedAt: string; eventType: string; killSwitchActive: boolean; results: SimulationResult[] };

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export const THREE_FAILURES_PRESET = "three-failures@1";

export function threeFailuresDefinition(): RuleDefinition {
  return {
    plane: "automation",
    trigger: { id: "failures", type: "threshold", event: "card.work_failed", distinctBy: "terminationKey", threshold: 3, windowDays: 30 },
    when: { fact: "card.linkedAs", op: "in", value: [null, "ci_fix"] },
    then: [{ type: "create_linked_card", terminal: false, linkType: "escalation", returnOn: ["done", "cancelled"], assigneeBinding: "triage", folder: "source" }],
    cooldownSeconds: 3600,
    maxPerDay: 10,
  };
}

export class AutomationApiError extends Error {
  readonly status: number;
  readonly detail: string;
  readonly errors: ValidationIssue[];
  readonly code: string | null;
  readonly baseRevisionId: string | null;
  readonly currentActiveRevisionId: string | null;

  constructor(
    status: number, detail: string, errors: ValidationIssue[] = [],
    meta: { code?: string | null; baseRevisionId?: string | null; currentActiveRevisionId?: string | null } = {},
  ) {
    super(detail);
    this.name = "AutomationApiError";
    this.status = status;
    this.detail = detail;
    this.errors = errors;
    this.code = meta.code ?? null;
    this.baseRevisionId = meta.baseRevisionId ?? null;
    this.currentActiveRevisionId = meta.currentActiveRevisionId ?? null;
  }
}

const base = "/api/settings/automation";

function withQuery(path: string, query: Record<string, string | number | boolean | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;
    params.set(key, String(value));
  }
  const search = params.toString();
  return search ? `${path}?${search}` : path;
}

function isIssue(value: unknown): value is ValidationIssue {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return typeof record.path === "string" && typeof record.message === "string";
}

function detailFrom(body: unknown, status: number): string {
  if (body && typeof body === "object") {
    const record = body as Record<string, unknown>;
    if (typeof record.detail === "string") return record.detail;
    if (record.detail && typeof record.detail === "object") {
      const nested = record.detail as Record<string, unknown>;
      const error = nested.error;
      if (error && typeof error === "object" && typeof (error as Record<string, unknown>).message === "string") {
        return (error as { message: string }).message;
      }
      if (typeof nested.message === "string") return nested.message;
    }
    if (typeof record.error === "string") return record.error;
    if (record.error && typeof record.error === "object" && typeof (record.error as Record<string, unknown>).message === "string") {
      return (record.error as { message: string }).message;
    }
    if (typeof record.message === "string") return record.message;
  }
  return `HTTP ${status}`;
}

async function toError(response: Response): Promise<AutomationApiError> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  const record = body && typeof body === "object" ? body as Record<string, unknown> : null;
  const errors = record && Array.isArray(record.errors) ? (record.errors as unknown[]).filter(isIssue) : [];
  const meta = {
    code: typeof record?.error === "string" ? record.error : null,
    baseRevisionId: typeof record?.baseRevisionId === "string" ? record.baseRevisionId : null,
    currentActiveRevisionId: typeof record?.currentActiveRevisionId === "string" ? record.currentActiveRevisionId : null,
  };
  return new AutomationApiError(response.status, detailFrom(body, response.status), errors, meta);
}

export function createAutomationApi(request: FetchLike = fetch) {
  async function send<T>(method: string, path: string, body?: unknown): Promise<T> {
    const init: RequestInit = { method, credentials: "same-origin" };
    if (body !== undefined) {
      init.headers = { "Content-Type": "application/json" };
      init.body = JSON.stringify(body);
    }
    let response: Response;
    try {
      response = await request(path, init);
    } catch (cause) {
      throw new AutomationApiError(0, cause instanceof Error ? cause.message : String(cause));
    }
    if (!response.ok) throw await toError(response);
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }

  return {
    getCatalog: () => send<AutomationCatalog>("GET", `${base}/catalog`),
    listRules: (options: { folderId?: string; includeArchived?: boolean } = {}) =>
      send<{ rules: AutomationRule[] }>("GET", withQuery(`${base}/rules`, { folderId: options.folderId, includeArchived: options.includeArchived })),
    createRule: (input: CreateRuleInput) => send<{ rule: AutomationRule }>("POST", `${base}/rules`, input),
    validateRule: (definition: RuleDefinition) => send<{ valid: boolean; errors: ValidationIssue[] }>("POST", `${base}/rules/validate`, { definition }),
    getRule: (ruleId: string) => send<{ rule: AutomationRule }>("GET", `${base}/rules/${encodeURIComponent(ruleId)}`),
    updateRule: (ruleId: string, input: UpdateRuleInput) => send<{ rule: AutomationRule }>("PUT", `${base}/rules/${encodeURIComponent(ruleId)}`, input),
    deleteRule: (ruleId: string, expectedVersion: number) =>
      send<{ rule: AutomationRule }>("DELETE", `${base}/rules/${encodeURIComponent(ruleId)}`, { expectedVersion }),
    setRuleState: (ruleId: string, input: RuleStateInput) =>
      send<{ rule: AutomationRule }>("POST", `${base}/rules/${encodeURIComponent(ruleId)}/state`, input),
    listRevisions: (ruleId: string) =>
      send<{ activeRevisionId: string | null; revisions: SerializedRevision[] }>("GET", `${base}/rules/${encodeURIComponent(ruleId)}/revisions`),
    activateRevision: (ruleId: string, revisionId: string, expectedVersion: number) =>
      send<{ rule: AutomationRule }>("POST", `${base}/rules/${encodeURIComponent(ruleId)}/revisions/${encodeURIComponent(revisionId)}/activate`, { expectedVersion }),
    createProposal: (ruleId: string, input: ProposalInput) =>
      send<{ rule: AutomationRule; proposal: SerializedRevision }>("POST", `${base}/rules/${encodeURIComponent(ruleId)}/proposals`, input),
    getRevisionDiff: (ruleId: string, revisionId: string) =>
      send<RevisionDiff>("GET", `${base}/rules/${encodeURIComponent(ruleId)}/revisions/${encodeURIComponent(revisionId)}/diff`),
    approveRevision: (ruleId: string, revisionId: string, input: ApproveRevisionInput = {}) =>
      send<{ rule: AutomationRule; revision: SerializedRevision }>("POST", `${base}/rules/${encodeURIComponent(ruleId)}/revisions/${encodeURIComponent(revisionId)}/approve`, input),
    rejectRevision: (ruleId: string, revisionId: string, input: RejectRevisionInput = {}) =>
      send<{ rule: AutomationRule; revision: SerializedRevision }>("POST", `${base}/rules/${encodeURIComponent(ruleId)}/revisions/${encodeURIComponent(revisionId)}/reject`, input),
    getShadowComparisons: (options: ShadowComparisonOptions = {}) =>
      send<ShadowComparisonsResponse>("GET", withQuery(`${base}/shadow/comparisons`, {
        ruleId: options.ruleId,
        matched: options.matched,
        cursor: options.cursor,
        limit: options.limit,
      })),
    simulate: (input: SimulateRequest) => send<SimulateResponse>("POST", `${base}/simulate`, input),
    listRuns: (options: RunListOptions = {}) =>
      send<{ runs: AutomationRun[]; nextCursor: string | null }>("GET", withQuery(`${base}/runs`, {
        folderId: options.folderId,
        ruleId: options.ruleId,
        cardId: options.cardId,
        state: options.state,
        cursor: options.cursor,
        limit: options.limit,
      })),
    getRun: (runId: string) => send<{ run: AutomationRun }>("GET", `${base}/runs/${encodeURIComponent(runId)}`),
    replayRun: (runId: string) => send<{ runId: string; replayOfRunId: string }>("POST", `${base}/runs/${encodeURIComponent(runId)}/replay`),
    getKillSwitch: (folderId?: string) => send<KillSwitchView>("GET", withQuery(`${base}/kill-switch`, { folderId })),
    putKillSwitch: (input: KillSwitchPatch) => send<KillSwitchView>("PUT", `${base}/kill-switch`, input),
    getBindings: (folderId: string) => send<FolderBindings>("GET", `${base}/folders/${encodeURIComponent(folderId)}/bindings`),
    putBindings: (folderId: string, input: FolderBindingsPatch) =>
      send<FolderBindings>("PUT", `${base}/folders/${encodeURIComponent(folderId)}/bindings`, input),
    getCardState: (cardId: string) => send<CardAutomationState>("GET", `${base}/cards/${encodeURIComponent(cardId)}/state`),
    resetCard: (cardId: string) => send<CardResetResult>("POST", `${base}/cards/${encodeURIComponent(cardId)}/reset`),
  };
}

export function automationErrorDetail(error: unknown): string {
  if (error instanceof AutomationApiError) return error.detail;
  return error instanceof Error ? error.message : String(error);
}

export type AutomationApi = ReturnType<typeof createAutomationApi>;
