import { ProfileUseDenied, type ProfileUseAccess } from "../session/profile_use_access.js";
import type { FastifyInstance, FastifyReply } from "fastify";

import { verifyServiceBearerAuthorization } from "../auth/service_bearer.js";
import type { NodeCredentialResolver } from "../node_credentials/types.js";
import type { SoulstreamScheduleRepository } from "./schedule_repository.js";

export const scheduleHostRouteAuthRequirements = {
  "POST /api/schedules/host/{operation}": true,
} as const;

export interface ScheduleHostRouteOptions {
  repositoryProvider: () => Promise<SoulstreamScheduleRepository>;
  profileUse?: ProfileUseAccess;
  authBearerToken: string;
  environment?: string;
  nodeCredentials: NodeCredentialResolver | null;
}

const operations = {
  create_schedule: "createSchedule",
  create_schedule_if_absent: "createScheduleIfAbsent",
  list_schedules: "listSchedules",
  cancel_schedule: "cancelSchedule",
  touch_node_heartbeat: "touchNodeHeartbeat",
  repair_expired_claims: "repairExpiredClaims",
  claim_due_schedules: "claimDueSchedules",
  mark_orphan_due_schedules: "markOrphanDueSchedules",
  restore_orphan_schedules_for_live_nodes: "restoreOrphanSchedulesForLiveNodes",
  consume_claimed_schedule: "consumeClaimedSchedule",
  confirm_schedule_still_firing: "confirmScheduleStillFiring",
  has_continuous_limit_window: "hasContinuousLimitWindow",
  decide_resume_dispatch: "decideResumeDispatch",
  defer_schedule_dispatch: "deferScheduleDispatch",
  finish_schedule_dispatch: "finishScheduleDispatch",
  fail_schedule_dispatch: "failScheduleDispatch",
} as const;

export function registerScheduleHostRoute(app: FastifyInstance, options: ScheduleHostRouteOptions): void {
  app.post<{ Params: { operation: string } }>(
    "/api/schedules/host/:operation",
    async (request, reply) => {
      const authorization = verifyServiceBearerAuthorization(
        request.headers.authorization,
        {
          configuredToken: options.authBearerToken,
          environment: options.environment,
          nodeCredentials: options.nodeCredentials,
        },
      );
      if (!authorization.ok) {
        return errorReply(reply, authorization.statusCode, "UNAUTHORIZED", `bearer token is ${authorization.reason}`);
      }
      const method = operations[request.params.operation as keyof typeof operations];
      if (!method) return errorReply(reply, 404, "SCHEDULE_OPERATION_NOT_FOUND", "unknown schedule operation");
      const rawBody = toInput(request.body);
      if (!rawBody) return errorReply(reply, 422, "INVALID_SCHEDULE_REQUEST", "body must be an object");
      const body = normalizeStaleScheduleInput(method, rawBody);
      if (!body) {
        return errorReply(
          reply,
          422,
          "INVALID_SCHEDULE_REQUEST",
          "staleAfterMs or staleBefore is required",
        );
      }
      try {
        const repository = await options.repositoryProvider();
        const result = await dispatch(repository, method, body, options.profileUse);
        return reply.send(result ?? null);
      } catch (error) {
        if (error instanceof ProfileUseDenied) return errorReply(reply, error.statusCode, error.code, error.message);
        request.log.error({ err: error, method }, "Schedule host operation failed");
        return errorReply(
          reply,
          500,
          "SCHEDULE_OPERATION_FAILED",
          error instanceof Error ? error.message : "Schedule host operation failed",
        );
      }
    },
  );
}

async function dispatch(
  repository: SoulstreamScheduleRepository,
  method: typeof operations[keyof typeof operations],
  input: Record<string, unknown>,
  profileUse?: ProfileUseAccess,
): Promise<unknown> {
  switch (method) {
    case "createSchedule": return await repository.createSchedule(input as never);
    case "createScheduleIfAbsent": return await repository.createScheduleIfAbsent(input as never);
    case "listSchedules": return await repository.listSchedules(requiredScheduleString(input, "sessionId"));
    case "cancelSchedule": return await repository.cancelSchedule(
      requiredScheduleString(input, "sessionId"), requiredScheduleString(input, "scheduleId"),
    );
    case "touchNodeHeartbeat": return await repository.touchNodeHeartbeat(
      requiredScheduleString(input, "nodeId"),
    );
    case "repairExpiredClaims": return await repository.repairExpiredClaims(input as never);
    case "claimDueSchedules": return await repository.claimDueSchedules(input as never);
    case "markOrphanDueSchedules": return await repository.markOrphanDueSchedules(input as never);
    case "restoreOrphanSchedulesForLiveNodes":
      return await repository.restoreOrphanSchedulesForLiveNodes(input as never);
    case "consumeClaimedSchedule": return await repository.consumeClaimedSchedule(
      requiredScheduleString(input, "scheduleId"), requiredScheduleString(input, "claimToken"),
    );
    case "confirmScheduleStillFiring": {
      const schedule = await repository.confirmScheduleStillFiring(
        requiredScheduleString(input, "scheduleId"), requiredScheduleString(input, "claimToken"),
      );
      if (schedule) await profileUse?.requireResume(schedule.sessionId);
      return schedule;
    }
    case "hasContinuousLimitWindow": return await repository.hasContinuousLimitWindow(
      requiredScheduleIdentity(input.schedule),
      requiredEventId(input, "expectedCurrentTerminalId"),
    );
    case "decideResumeDispatch": return await repository.decideResumeDispatch(
      requiredScheduleIdentity(input.schedule),
      requiredBoolean(input, "localTaskBusy"),
    );
    case "deferScheduleDispatch": return await repository.deferScheduleDispatch(input as never);
    case "finishScheduleDispatch": return await repository.finishScheduleDispatch(input as never);
    case "failScheduleDispatch": return await repository.failScheduleDispatch(
      requiredScheduleString(input, "scheduleId"),
      requiredScheduleString(input, "claimToken"),
      requiredScheduleString(input, "error"),
    );
  }
}

const dateKeys = new Set([
  "runOnceAt",
  "nextRunAt",
  "createdAt",
  "now",
  "claimedUntil",
  "firedAt",
  "staleBefore",
]);

function toInput(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, child]) => {
    const camel = key.replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase());
    return [camel, dateKeys.has(camel) && typeof child === "string" ? new Date(child) : child];
  }));
}

function normalizeStaleScheduleInput(
  method: typeof operations[keyof typeof operations],
  input: Record<string, unknown>,
): Record<string, unknown> | null {
  if (method !== "markOrphanDueSchedules" && method !== "restoreOrphanSchedulesForLiveNodes") {
    return input;
  }
  const currentDelay = input.staleAfterMs;
  if (typeof currentDelay === "number" && Number.isFinite(currentDelay) && currentDelay >= 0) {
    return withoutLegacyStaleBefore(input, currentDelay);
  }
  const staleBefore = input.staleBefore;
  if (!(staleBefore instanceof Date) || !Number.isFinite(staleBefore.getTime())) return null;
  // Rolling upgrades may still send the pre-#797 absolute staleness boundary.
  return withoutLegacyStaleBefore(input, Math.max(0, Date.now() - staleBefore.getTime()));
}

function withoutLegacyStaleBefore(
  input: Record<string, unknown>,
  staleAfterMs: number,
): Record<string, unknown> {
  const { staleBefore: _staleBefore, ...currentInput } = input;
  return { ...currentInput, staleAfterMs };
}

function requiredScheduleString(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  if (typeof value !== "string" || value.length === 0) throw new Error(`${key} is required`);
  return value;
}

function requiredBoolean(input: Record<string, unknown>, key: string): boolean {
  const value = input[key];
  if (typeof value !== "boolean") throw new Error(`${key} must be a boolean`);
  return value;
}

function requiredEventId(input: Record<string, unknown>, key: string): number {
  const value = input[key];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${key} must be a positive event ID`);
  }
  return value;
}

function requiredScheduleIdentity(value: unknown) {
  const schedule = toInput(value);
  if (!schedule) throw new Error("schedule is required");
  return {
    scheduleId: requiredScheduleString(schedule, "scheduleId"),
    sessionId: requiredScheduleString(schedule, "sessionId"),
    sourceTool: requiredScheduleString(schedule, "sourceTool"),
    toolUseId: requiredScheduleString(schedule, "toolUseId"),
  };
}

function errorReply(reply: FastifyReply, status: number, code: string, message: string) {
  return reply.code(status).send({ detail: { error: { code, message } } });
}
