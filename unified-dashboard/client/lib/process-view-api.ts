export type ProcessPlane = "guard" | "automation";
export type ProcessRuleHealthState = "healthy" | "tripped" | "setup_required" | "needs_review";
export type ProcessStageHealth = "empty" | "healthy" | "unhealthy";

export type ProcessKillSwitchSummary = {
  global: boolean;
  folderStopped: boolean;
  active: boolean;
  guardProtectedCount: number;
  automationPausedCount: number;
};

export type ProcessSummary = {
  totalRules: number;
  guardRules: number;
  automationRules: number;
  healthyRules: number;
  unhealthyRules: number;
  trippedRules: number;
  pendingProposals: number;
  affectedCardCount: number;
};

export type ProcessStageRule = {
  ruleId: string;
  name: string;
  plane: ProcessPlane;
  enabled: boolean;
  healthState: ProcessRuleHealthState;
  consecutiveFailures: number;
  lastError: string | null;
  lastErrorAt: string | null;
  lastFailedRunId: string | null;
  trippedAt: string | null;
  processStage: string | null;
  protectedUnderKillSwitch: boolean;
  pausedUnderKillSwitch: boolean;
  pendingProposalCount: number;
  affectedCards: string[];
};

export type ProcessStageView = {
  id: string;
  label: string;
  lane: ProcessPlane;
  description: string;
  gateNote: string | null;
  order: number;
  health: ProcessStageHealth;
  rules: ProcessStageRule[];
};

export type ProcessView = {
  folderId: string | null;
  generatedAt: string;
  killSwitch: ProcessKillSwitchSummary;
  summary: ProcessSummary;
  stages: ProcessStageView[];
  unassignedRules: ProcessStageRule[];
};

export type RecurringScheduleKind = "cron" | "once" | "event";
export type RecurringFacadeHealthState = "healthy" | "error";

export type RecurringFacadeItem = {
  jobId: string;
  title: string;
  folderId: string | null;
  scheduleKind: RecurringScheduleKind;
  scheduleSummary: string;
  enabled: boolean;
  healthState: RecurringFacadeHealthState;
  lastRunAt: string | null;
  lastError: string | null;
  ownerEmail: string;
  version: number;
  pausedByKillSwitch: boolean;
  source: "recurring_jobs";
};

export type RecurringFacade = { items: RecurringFacadeItem[] };

export type ProcessCardSummary = { number: number | null; title: string };

export type FolderOption = { id: string; name: string };

export type FolderList = {
  folders: FolderOption[];
  homeFolderId: string | null;
  folderLevels: Record<string, string> | null;
  folderRootLevel: string | null;
};

export type RuleVersionSnapshot = { id?: string; ruleId?: string; version: number; [key: string]: unknown };

export type RecurringFacadeToggle = {
  expectedVersion: number;
  enabled: boolean;
  ownerEmail: string;
  reason?: string;
};

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const BASE = "/api/settings/automation";
const GLOBAL_VIEW_QUERY = "folderId";
const FOLDER_LIST_PATH = "/api/folders?sessions=false";
const RECURRING_JOBS_PATH = "/api/recurring-jobs";

export class ProcessViewApiError extends Error {
  status: number;
  detail: string;

  constructor(status: number, detail: string) {
    super(detail);
    this.name = "ProcessViewApiError";
    this.status = status;
    this.detail = detail;
  }
}

function withFolderQuery(path: string, folderId?: string): string {
  if (!folderId) return path;
  return `${path}?${GLOBAL_VIEW_QUERY}=${encodeURIComponent(folderId)}`;
}

function detailFrom(body: unknown, status: number): string {
  if (body && typeof body === "object") {
    const record = body as Record<string, unknown>;
    if (typeof record.detail === "string" && record.detail) return record.detail;
    if (typeof record.message === "string" && record.message) return record.message;
  }
  return `HTTP ${status}`;
}

async function toError(response: Response): Promise<ProcessViewApiError> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  return new ProcessViewApiError(response.status, detailFrom(body, response.status));
}

export function createProcessViewApi(request: FetchLike = fetch) {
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
      throw new ProcessViewApiError(0, cause instanceof Error ? cause.message : String(cause));
    }
    if (!response.ok) throw await toError(response);
    return (await response.json()) as T;
  }

  return {
    getProcessView: (folderId?: string) =>
      send<ProcessView>("GET", withFolderQuery(`${BASE}/process-view`, folderId)),
    resetRuleHealth: async (ruleId: string): Promise<{ rule: RuleVersionSnapshot }> => {
      const encoded = encodeURIComponent(ruleId);
      const { rule } = await send<{ rule: RuleVersionSnapshot }>("GET", `${BASE}/rules/${encoded}`);
      return send<{ rule: RuleVersionSnapshot }>("POST", `${BASE}/rules/${encoded}/state`, {
        expectedVersion: rule.version,
        resetHealth: true,
      });
    },
    replayRun: (runId: string) =>
      send<{ runId: string; replayOfRunId: string }>("POST", `${BASE}/runs/${encodeURIComponent(runId)}/replay`, {}),
    getRecurringFacade: (folderId?: string) =>
      send<RecurringFacade>("GET", withFolderQuery(`${BASE}/recurring-facade`, folderId)),
    getRecurringJobRepeats: async (): Promise<Record<string, boolean>> => {
      const body = await send<{ jobs?: unknown } | null>("GET", RECURRING_JOBS_PATH);
      const jobs = body && typeof body === "object" && Array.isArray(body.jobs) ? body.jobs : [];
      const repeats: Record<string, boolean> = {};
      for (const job of jobs) {
        if (!job || typeof job !== "object") continue;
        const record = job as Record<string, unknown>;
        const trigger = record.event_trigger;
        if (typeof record.job_id !== "string" || !trigger || typeof trigger !== "object") continue;
        const repeat = (trigger as Record<string, unknown>).repeat;
        if (typeof repeat === "boolean") repeats[record.job_id] = repeat;
      }
      return repeats;
    },
    getCardSummary: async (cardId: string): Promise<ProcessCardSummary> => {
      const body = await send<{ card?: unknown } | null>("GET", `/api/cards/${encodeURIComponent(cardId)}`);
      const card = body && typeof body === "object" ? body.card : undefined;
      if (!card || typeof card !== "object") throw new ProcessViewApiError(0, "Missing card body");
      const record = card as Record<string, unknown>;
      const number = typeof record.number === "number" && Number.isFinite(record.number) ? record.number : null;
      const title = typeof record.title === "string" ? record.title.trim() : "";
      if (!title) throw new ProcessViewApiError(0, "Missing card title");
      return { number, title };
    },
    setRecurringEnabled: (jobId: string, input: RecurringFacadeToggle) =>
      send<{ item: RecurringFacadeItem }>("PUT", `${BASE}/recurring-facade/${encodeURIComponent(jobId)}/enabled`, input),
    listFolders: () => send<FolderList>("GET", FOLDER_LIST_PATH),
  };
}

export type ProcessViewApi = ReturnType<typeof createProcessViewApi>;
