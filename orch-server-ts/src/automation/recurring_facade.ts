import type { RecurringJobService } from "../recurring-jobs/service.js";
import type { RecurringJob, RecurringJobActor, RecurringJobRun } from "../recurring-jobs/types.js";

import { killSwitchActive } from "./actions/support.js";
import { readSettings } from "./settings.js";
import type { AutomationSettings, Sql } from "./types.js";

export type AutomationRecurringFacadeItem = {
  readonly jobId: string;
  readonly title: string;
  readonly folderId: string;
  readonly scheduleKind: "cron" | "once" | "event";
  readonly scheduleSummary: string;
  readonly enabled: boolean;
  readonly healthState: "healthy" | "error";
  readonly lastRunAt: string | null;
  readonly lastError: string | null;
  readonly ownerEmail: string;
  readonly version: number;
  readonly pausedByKillSwitch: boolean;
  readonly source: "recurring_jobs";
};

export type RecurringJobRecord = RecurringJob & {
  readonly latestRun?: RecurringJobRun | null;
};

const RUN_ERROR_STATE: RecurringJobRun["state"] = "error";

export function isRecurringDispatchPaused(
  settings: AutomationSettings | undefined,
  folderId: string | null,
): boolean {
  return killSwitchActive(settings, folderId);
}

export async function readAutomationSettings(sql: Sql): Promise<AutomationSettings | undefined> {
  const current = await readSettings(sql);
  return current?.value;
}

export function projectRecurringJobToFacadeItem(
  job: RecurringJobRecord,
  pausedByKillSwitch: boolean,
): AutomationRecurringFacadeItem {
  const latest = job.latestRun ?? null;
  return {
    jobId: job.jobId,
    title: job.name,
    folderId: job.folderId,
    scheduleKind: job.scheduleKind === "recurring" ? "cron" : job.scheduleKind,
    scheduleSummary: scheduleSummaryOf(job),
    enabled: job.enabled,
    healthState: latest?.state === RUN_ERROR_STATE ? "error" : "healthy",
    lastRunAt: latest === null ? null : latest.startedAt ?? latest.createdAt,
    lastError: latest?.state === RUN_ERROR_STATE ? latest.reasonMessage ?? latest.reasonCode : null,
    ownerEmail: job.ownerEmail,
    version: job.version,
    pausedByKillSwitch,
    source: "recurring_jobs",
  };
}

export type RecurringJobsAutomationFacadeService = Pick<
  RecurringJobService,
  "listAllOwners" | "latestRun" | "update"
>;

export type RecurringJobsAutomationFacadeOptions = {
  readonly service: RecurringJobsAutomationFacadeService;
  readonly isKillSwitchActive?: (folderId: string | null) => Promise<boolean> | boolean;
};

export type RecurringJobsAutomationFacadeFilter = {
  readonly folderId?: string;
  readonly ownerEmail?: string;
};

export type RecurringJobsAutomationFacadeToggle = {
  readonly jobId: string;
  readonly ownerEmail: string;
  readonly enabled: boolean;
  readonly expectedVersion: number;
};

export function createRecurringJobsAutomationFacade(options: RecurringJobsAutomationFacadeOptions) {
  const paused = async (folderId: string | null): Promise<boolean> =>
    options.isKillSwitchActive ? await options.isKillSwitchActive(folderId) : false;
  const recordFor = async (job: RecurringJob): Promise<RecurringJobRecord> => ({
    ...job,
    latestRun: await options.service.latestRun(job.jobId),
  });
  return {
    async listItems(
      filter: RecurringJobsAutomationFacadeFilter = {},
    ): Promise<AutomationRecurringFacadeItem[]> {
      const jobs = (await options.service.listAllOwners())
        .filter((job) => filter.folderId === undefined || job.folderId === filter.folderId)
        .filter((job) => filter.ownerEmail === undefined || job.ownerEmail === filter.ownerEmail);
      const items: AutomationRecurringFacadeItem[] = [];
      for (const job of jobs) {
        items.push(projectRecurringJobToFacadeItem(await recordFor(job), await paused(job.folderId)));
      }
      return items;
    },
    async setJobEnabled(input: RecurringJobsAutomationFacadeToggle): Promise<AutomationRecurringFacadeItem> {
      const updated = await options.service.update(
        facadeActor(input.ownerEmail),
        input.jobId,
        { expectedVersion: input.expectedVersion, enabled: input.enabled },
      );
      return projectRecurringJobToFacadeItem(
        await recordFor(updated),
        await paused(updated.folderId),
      );
    },
  };
}

function scheduleSummaryOf(job: RecurringJob): string {
  if (job.scheduleKind === "once") return job.runAt ?? "";
  if (job.scheduleKind === "event") {
    const nodeId = job.eventTrigger?.nodeId ?? job.nodeId;
    return `node_connected (${nodeId})`;
  }
  return `${job.scheduleExpressions.join(", ")} (${job.timezone})`;
}

function facadeActor(ownerEmail: string): RecurringJobActor {
  return {
    ownerEmail,
    actorId: ownerEmail,
    callerInfo: { source: "browser", email: ownerEmail, user_id: ownerEmail },
    source: "browser",
  };
}
