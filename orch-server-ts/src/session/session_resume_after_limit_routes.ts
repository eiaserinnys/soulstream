import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import type { SessionParams } from "./session_action_command_payloads.js";
import {
  SCHEDULE_PROMPT,
  SOURCE_TOOL,
  resumeAfterLimitToolUseId,
  stableScheduleId,
} from "@soulstream/wire-schema/resume-after-limit";

import type { PersistenceHostRepositories } from "../control_plane/persistence_host_runtime.js";
import type { SoulstreamScheduleRepository } from "../schedule/schedule_repository.js";
import { latestValidResetAt } from "../schedule/resume_after_limit_continuity.js";
import { isUsageLimitTermination } from "./session_limit_termination.js";
import type {
  ScheduleCreateInput,
  SoulstreamSchedule,
  SoulstreamScheduleStatus,
} from "@soulstream/wire-schema/schedule";
import {
  SessionResourceAccessError,
  type SessionResourceAccessProvider,
} from "./session_resource_access.js";

const RESET_EVENT_TYPES = ["credential_alert", "error"];

const REUSABLE_SCHEDULE_STATUSES = new Set<SoulstreamScheduleStatus>([
  "active",
  "dispatching",
  "firing",
  "orphaned",
]);

export type SessionResumeAfterLimitRouteOptions = {
  accessProvider: SessionResourceAccessProvider;
  persistenceRepositoryProvider: () => Promise<Pick<PersistenceHostRepositories, "sessionReads" | "eventReads">>;
  scheduleRepositoryProvider: () => Promise<Pick<
    SoulstreamScheduleRepository,
    "listSchedulesBySourceToolUseId" | "listReusableSchedulesBySourceTool"
      | "hasContinuousLimitWindow" | "createScheduleIfAbsent" | "isCardOrchestrationManaged"
  >>;
  now?: () => Date;
};

type ResumeAfterLimitScheduleView = {
  schedule_id: string;
  run_at: string;
  status: SoulstreamScheduleStatus;
};

const ineligibleReasons = {
  card_policy: "카드 배정 정책이 새 사용량을 확인한 뒤 자동으로 재개합니다.",
  not_limit_stopped: "현재 세션이 사용량 제한으로 중단된 상태가 아닙니다.",
  terminal_record_missing: "현재 세션의 제한 중단 기록을 확인할 수 없습니다.",
  reset_time_missing: "제한 해제 시각을 확인할 수 없습니다.",
} as const;

type ResumeAfterLimitReason = keyof typeof ineligibleReasons;

type ResumeAfterLimitEligibility = {
  eligible: boolean;
  reason: string | null;
  reason_code?: ResumeAfterLimitReason;
  resets_at: string | null;
  schedule: ResumeAfterLimitScheduleView | null;
  terminalEventId: number | null;
  toolUseId: string | null;
  schedules: SoulstreamSchedule[];
};

export const sessionResumeAfterLimitRouteAuthRequirements = {
  "GET /api/sessions/:session_id/resume-after-limit": true,
  "POST /api/sessions/:session_id/resume-after-limit": true,
} as const;

export function registerSessionResumeAfterLimitRoutes(
  app: FastifyInstance,
  dependencies: SessionResumeAfterLimitRouteOptions,
): void {
  app.get<{ Params: SessionParams }>(
    "/api/sessions/:session_id/resume-after-limit",
    async (request, reply) => {
      if (!await ensureSessionAccess(dependencies, request, reply)) return;

      const eligibility = await resolveEligibility(
        dependencies,
        request.params.session_id,
      );
      if (!eligibility.ok) return sendRouteError(reply, eligibility.status, eligibility.code, eligibility.message);
      return reply.send(publicEligibility(eligibility.value));
    },
  );

  app.post<{ Params: SessionParams }>(
    "/api/sessions/:session_id/resume-after-limit",
    async (request, reply) => {
      if (!await ensureSessionAccess(dependencies, request, reply)) return;
      if (!isEmptyJsonObject(request.body)) {
        return sendRouteError(reply, 400, "INVALID_REQUEST", "Expected an empty JSON object.");
      }

      const sessionId = request.params.session_id;
      const eligibility = await resolveEligibility(dependencies, sessionId);
      if (!eligibility.ok) return sendRouteError(reply, eligibility.status, eligibility.code, eligibility.message);
      if (!eligibility.value.eligible || eligibility.value.resets_at === null
        || eligibility.value.terminalEventId === null || eligibility.value.toolUseId === null) {
        return sendRouteError(
          reply,
          409,
          "RATE_LIMIT_RESET_UNAVAILABLE",
          eligibility.value.reason ?? ineligibleReasons.reset_time_missing,
        );
      }

      if (eligibility.value.schedule !== null) {
        return reply.send({ ...eligibility.value.schedule, reused: true });
      }

      const scheduleRepository = await dependencies.scheduleRepositoryProvider();
      let generation = eligibility.value.schedules.length;
      while (true) {
        const now = dependencies.now?.() ?? new Date();
        const resetMs = Date.parse(eligibility.value.resets_at);
        const runAt = new Date(Math.max(resetMs, now.getTime()));
        const input: ScheduleCreateInput = {
          scheduleId: stableScheduleId(sessionId, eligibility.value.terminalEventId, generation),
          sessionId,
          kind: "wakeup",
          prompt: SCHEDULE_PROMPT,
          sourceTool: SOURCE_TOOL,
          toolUseId: eligibility.value.toolUseId,
          timezone: "UTC",
          recurring: false,
          runOnceAt: runAt,
          nextRunAt: runAt,
          createdAt: now,
        };
        const created = await scheduleRepository.createScheduleIfAbsent(input);
        if (created) return reply.send(scheduleResponse(created, false));

        const schedules = await scheduleRepository.listSchedulesBySourceToolUseId(
          sessionId,
          SOURCE_TOOL,
          eligibility.value.toolUseId,
        );
        const reusable = latestReusableSchedule(schedules);
        if (reusable) return reply.send(scheduleResponse(reusable, true));
        generation = schedules.length;
      }
    },
  );
}

async function resolveEligibility(
  dependencies: SessionResumeAfterLimitRouteOptions,
  sessionId: string,
): Promise<
  | { ok: true; value: ResumeAfterLimitEligibility }
  | { ok: false; status: number; code: string; message: string }
> {
  const repositories = await dependencies.persistenceRepositoryProvider();
  const session = await repositories.sessionReads.getSession(sessionId);
  if (!session) {
    return { ok: false, status: 404, code: "SESSION_NOT_FOUND", message: "Session not found." };
  }

  const policyRepository=await dependencies.scheduleRepositoryProvider();
  if(await policyRepository.isCardOrchestrationManaged(sessionId))return ineligible("card_policy");
  const terminalEventId = positiveEventId(session.termination_event_id);
  if (!isUsageLimitTermination(session) || terminalEventId === null) {
    return ineligible("not_limit_stopped");
  }

  const terminalEvents = await repositories.eventReads.readRecentEvents(sessionId, 2, ["session_ended"]);
  const latestTerminal = terminalEvents.at(-1);
  if (latestTerminal?.id !== terminalEventId || latestTerminal.payload.termination_reason !== "limit_hit") {
    return ineligible("terminal_record_missing");
  }

  const previousTerminalId = terminalEvents.length > 1
    ? terminalEvents[terminalEvents.length - 2]!.id
    : 0;
  const resetEvents = await repositories.eventReads.readEventsBetween(
    sessionId,
    previousTerminalId,
    terminalEventId,
    RESET_EVENT_TYPES,
  );
  const resetsAt = latestValidResetAt(resetEvents);
  if (resetsAt === null) {
    return ineligible("reset_time_missing");
  }

  const toolUseId = resumeAfterLimitToolUseId(terminalEventId);
  const scheduleRepository = await dependencies.scheduleRepositoryProvider();
  const schedules = await scheduleRepository.listSchedulesBySourceToolUseId(
    sessionId,
    SOURCE_TOOL,
    toolUseId,
  );
  const candidates = await scheduleRepository.listReusableSchedulesBySourceTool(sessionId, SOURCE_TOOL);
  let active: SoulstreamSchedule | null = null;
  for (const candidate of candidates) {
    if (await scheduleRepository.hasContinuousLimitWindow(candidate, terminalEventId)) {
      active = candidate;
      break;
    }
  }
  return {
    ok: true,
    value: {
      eligible: true,
      reason: null,
      resets_at: resetsAt,
      schedule: active ? scheduleView(active) : null,
      terminalEventId,
      toolUseId,
      schedules,
    },
  };
}

function latestReusableSchedule(schedules: SoulstreamSchedule[]): SoulstreamSchedule | null {
  return [...schedules].reverse().find((schedule) => REUSABLE_SCHEDULE_STATUSES.has(schedule.status)) ?? null;
}

function scheduleView(schedule: SoulstreamSchedule): ResumeAfterLimitScheduleView {
  return {
    schedule_id: schedule.scheduleId,
    run_at: schedule.nextRunAt ?? schedule.runOnceAt ?? schedule.createdAt,
    status: schedule.status,
  };
}

function publicEligibility(eligibility: ResumeAfterLimitEligibility) {
  return {
    eligible: eligibility.eligible,
    reason: eligibility.reason,
    ...(eligibility.reason_code ? { reason_code: eligibility.reason_code } : {}),
    resets_at: eligibility.resets_at,
    schedule: eligibility.schedule,
  };
}

function scheduleResponse(schedule: SoulstreamSchedule, reused: boolean) {
  return { ...scheduleView(schedule), reused };
}

function ineligible(reasonCode: ResumeAfterLimitReason): { ok: true; value: ResumeAfterLimitEligibility } {
  return {
    ok: true,
    value: {
      eligible: false,
      reason: ineligibleReasons[reasonCode],
      reason_code: reasonCode,
      resets_at: null,
      schedule: null,
      terminalEventId: null,
      toolUseId: null,
      schedules: [],
    },
  };
}

function positiveEventId(value: unknown): number | null {
  const id = typeof value === "number" ? value : Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function isEmptyJsonObject(value: unknown): boolean {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value as Record<string, unknown>).length === 0;
}

async function ensureSessionAccess(
  dependencies: SessionResumeAfterLimitRouteOptions,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<boolean> {
  try {
    await dependencies.accessProvider.requireSessionAccess({
      request,
      sessionId: (request.params as SessionParams).session_id,
    });
    return true;
  } catch (error) {
    if (!(error instanceof SessionResourceAccessError)) throw error;
    sendRouteError(reply, error.statusCode, error.code, error.message);
    return false;
  }
}

function sendRouteError(reply: FastifyReply, status: number, code: string, message: string): FastifyReply {
  return reply.code(status).send({ error: { code, message } });
}
