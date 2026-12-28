import { MoveAccessLossError } from "../board/move_access_loss.js";
import type { FolderPolicy } from "../board/folder_policy.js";
import { requestBoardAuditActor, type BoardAuditActor } from "../audit/board_audit_actor.js";
import { moveFolderPolicy } from "../board/board_access.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import {
  SessionResourceAccessError,
  type SessionResourceAccessProvider,
} from "./session_resource_access.js";
import {
  SessionDeleteError,
  type SessionDeleteOutcome,
  type SessionDeleteTarget,
} from "./session_delete.js";
import {
  hasOwn,
  optionalStringOrNull,
  parseObjectBody,
  requiredInteger,
  type Validation,
} from "../http/route_validation.js";
import type { SessionParams } from "./session_action_command_payloads.js";

export type SessionCatalogCallerInfo = Record<string, unknown> | null | undefined;

export type SessionCatalogUpdateInput = {
  confirmAccessLoss?: boolean;
  folderId?: string | null;
  displayName?: string | null;
};

export type RawSessionCardEvent = {
  id?: unknown;
  event_type?: unknown;
  type?: unknown;
  payload?: unknown;
  created_at?: unknown;
  createdAt?: unknown;
};

export type SessionEventCard = {
  id: unknown;
  type: unknown;
  payload: unknown;
  createdAt: unknown;
};

export type MoveSessionsResult = {
  sessionIds?: readonly string[];
  count?: number;
  /** Internal commit decision; route responses serialize only their existing fields. */
  didCommit?: boolean;
};

export type SessionCatalogProvider = {
  renameSession: (
    sessionId: string,
    displayName: string | null,
    callerInfo?: SessionCatalogCallerInfo,
  ) => Promise<void>;
  moveSessionsToFolder: (
    sessionIds: string[],
    folderId: string | null,
    callerInfo?: SessionCatalogCallerInfo,
    policy?: FolderPolicy,
    actor?: BoardAuditActor,
    confirmAccessLoss?: boolean,
  ) => Promise<void | MoveSessionsResult>;
  updateSessionCatalog: (
    sessionId: string,
    update: SessionCatalogUpdateInput,
    callerInfo?: SessionCatalogCallerInfo,
    policy?: FolderPolicy,
    actor?: BoardAuditActor,
  ) => Promise<void | MoveSessionsResult>;
  requireRenameAllowed?: (sessionId: string) => Promise<void>;
  getSessionDeleteTarget: (
    sessionId: string, actor?: BoardAuditActor,
  ) => Promise<SessionDeleteTarget | null>;
  deleteSession: (
    sessionId: string,
    callerInfo?: SessionCatalogCallerInfo,
    actor?: BoardAuditActor,
  ) => Promise<SessionDeleteOutcome>;
  getSessionCards: (
    sessionId: string,
  ) => Promise<Array<RawSessionCardEvent | SessionEventCard>>;
  updateReadPosition: (
    sessionId: string,
    lastReadEventId: number,
    callerInfo?: SessionCatalogCallerInfo,
  ) => Promise<void>;
};

export type SessionCatalogRouteOptions = {
  resolveUser?: Parameters<typeof requestBoardAuditActor>[1];
  provider: SessionCatalogProvider;
  accessProvider?: SessionResourceAccessProvider;
};

export class SessionCatalogRouteError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode: number) {
    super(message);
    this.name = "SessionCatalogRouteError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export const sessionCatalogRouteAuthRequirements = {
  "PATCH /api/sessions/:session_id/display-name": true,
  "PUT /api/sessions/folder": true,
  "PATCH /api/sessions/folder": true,
  "PUT /api/sessions/:session_id": true,
  "DELETE /api/sessions/:session_id": true,
  "GET /api/sessions/:session_id/cards": true,
  "PUT /api/sessions/:session_id/read-position": true,
} as const;

export function registerSessionCatalogRoutes(
  app: FastifyInstance,
  options: SessionCatalogRouteOptions,
): void {
  app.put("/api/sessions/folder", async (request, reply) =>
    batchMoveFolder(request, reply, options),
  );
  app.patch("/api/sessions/folder", async (request, reply) =>
    batchMoveFolder(request, reply, options),
  );

  app.patch<{ Params: SessionParams }>(
    "/api/sessions/:session_id/display-name",
    async (request, reply) => {
      const body = parseObjectBody(request.body, { allowEmpty: true });
      if (!body.ok) return catalogBadRequest(reply, body.message);

      const displayName = optionalStringOrNull(body.value, "displayName");
      if (!displayName.ok) return catalogBadRequest(reply, displayName.message);
      const callerInfo = optionalCallerInfo(body.value);
      if (!callerInfo.ok) return catalogBadRequest(reply, callerInfo.message);

      try {
        await requireSessionAccess(
          options,
          request,
          sessionParams(request).session_id,
          callerInfo.value,
        );
        await options.provider.renameSession(
          sessionParams(request).session_id,
          displayName.value ?? null,
          callerInfo.value,
        );
      } catch (error) {
        return sendProviderError(reply, error);
      }

      return reply.send({ success: true });
    },
  );

  app.put<{ Params: SessionParams }>(
    "/api/sessions/:session_id",
    async (request, reply) => {
      const body = parseObjectBody(request.body, { allowEmpty: true });
      if (!body.ok) return catalogBadRequest(reply, body.message);

      const update = sessionCatalogUpdate(body.value);
      if (!update.ok) return catalogBadRequest(reply, update.message);
      const callerInfo = optionalCallerInfo(body.value);
      if (!callerInfo.ok) return catalogBadRequest(reply, callerInfo.message);

      try {
        await requireSessionAccess(
          options,
          request,
          sessionParams(request).session_id,
          callerInfo.value,
        );
        if (hasOwn(update.value, "folderId")) {
          await requireFolderAccess(
            options,
            request,
            update.value.folderId ?? null,
            callerInfo.value,
          );
        }
        const actor = hasOwn(update.value, "folderId") ? await requestBoardAuditActor(request, options.resolveUser) : undefined;
        await options.provider.updateSessionCatalog(
          sessionParams(request).session_id,
          update.value,
          callerInfo.value,
          hasOwn(update.value, "folderId") ? await movePolicy(options, request, callerInfo.value) : undefined,
          ...(actor ? [actor] as const : []),
        );
      } catch (error) {
        return sendProviderError(reply, error);
      }

      return reply.send({ ok: true });
    },
  );

  app.delete<{ Params: SessionParams }>(
    "/api/sessions/:session_id",
    async (request, reply) => {
      const body = parseObjectBody(request.body, { allowEmpty: true });
      if (!body.ok) return catalogBadRequest(reply, body.message);
      const callerInfo = optionalCallerInfo(body.value);
      if (!callerInfo.ok) return catalogBadRequest(reply, callerInfo.message);

      let outcome: SessionDeleteOutcome;
      try {
        await requireSessionAccess(
          options,
          request,
          sessionParams(request).session_id,
          callerInfo.value,
        );
        const actor = await requestBoardAuditActor(request, options.resolveUser);
        outcome = await options.provider.deleteSession(
          sessionParams(request).session_id,
          callerInfo.value,
          ...(actor ? [actor] as const : []),
        );
      } catch (error) {
        return sendProviderError(reply, error);
      }

      // 접수(202)는 노드가 시한 안에 지우지 못했다는 뜻이다. 노드가 마저 지우고
      // 화면에 알리므로 화면은 성공(2xx)으로 다룬다.
      if (outcome === "accepted") {
        return reply.code(202).send({ ok: true, accepted: true });
      }
      return reply.code(200).send({ ok: true });
    },
  );

  app.get<{ Params: SessionParams }>(
    "/api/sessions/:session_id/cards",
    async (request, reply) => {
      try {
        await requireSessionAccess(
          options,
          request,
          sessionParams(request).session_id,
          undefined,
        );
        const events = await options.provider.getSessionCards(
          sessionParams(request).session_id,
        );
        return reply.send(normalizeSessionEventCards(events));
      } catch (error) {
        return sendProviderError(reply, error);
      }
    },
  );

  app.put<{ Params: SessionParams }>(
    "/api/sessions/:session_id/read-position",
    async (request, reply) => {
      const body = parseObjectBody(request.body, { allowEmpty: true });
      if (!body.ok) return catalogBadRequest(reply, body.message);

      const lastReadEventId = requiredInteger(body.value, "last_read_event_id");
      if (!lastReadEventId.ok) return catalogBadRequest(reply, lastReadEventId.message);
      const callerInfo = optionalCallerInfo(body.value);
      if (!callerInfo.ok) return catalogBadRequest(reply, callerInfo.message);

      try {
        await requireSessionAccess(
          options,
          request,
          sessionParams(request).session_id,
          callerInfo.value,
        );
        await options.provider.updateReadPosition(
          sessionParams(request).session_id,
          lastReadEventId.value,
          callerInfo.value,
        );
      } catch (error) {
        return sendProviderError(reply, error);
      }

      return reply.send({ ok: true });
    },
  );
}

export function normalizeSessionEventCards(
  events: Array<RawSessionCardEvent | SessionEventCard>,
): SessionEventCard[] {
  return events.map((event) => {
    const raw = event as Record<string, unknown>;
    return {
      id: raw.id,
      type: hasOwn(raw, "type") ? raw.type : raw.event_type,
      payload: parsePayload(raw.payload),
      createdAt: hasOwn(raw, "createdAt") ? raw.createdAt : raw.created_at,
    };
  });
}

async function movePolicy(options: SessionCatalogRouteOptions, request: FastifyRequest, callerInfo: SessionCatalogCallerInfo) {
  if (!options.accessProvider) return undefined;
  return moveFolderPolicy(await options.accessProvider.resolveAccess({
    request, accessEmail: accessEmailFromCallerInfo(callerInfo),
  }));
}

async function batchMoveFolder(
  request: FastifyRequest,
  reply: FastifyReply,
  options: SessionCatalogRouteOptions,
): Promise<FastifyReply> {
  const body = parseObjectBody(request.body, { allowEmpty: true });
  if (!body.ok) return catalogBadRequest(reply, body.message);

  const sessionIds = requiredStringArray(body.value, "sessionIds");
  if (!sessionIds.ok) return catalogBadRequest(reply, sessionIds.message);
  const folderId = optionalStringOrNull(body.value, "folderId");
  const confirmAccessLoss = body.value.confirmAccessLoss;
  if (confirmAccessLoss !== undefined && typeof confirmAccessLoss !== "boolean") return catalogBadRequest(reply, "confirmAccessLoss must be a boolean");
  if (!folderId.ok) return catalogBadRequest(reply, folderId.message);
  const callerInfo = optionalCallerInfo(body.value);
  if (!callerInfo.ok) return catalogBadRequest(reply, callerInfo.message);

  try {
    await requireFolderAccess(
      options,
      request,
      folderId.value ?? null,
      callerInfo.value,
    );
    for (const sessionId of sessionIds.value) {
      await requireSessionAccess(options, request, sessionId, callerInfo.value);
    }
    const actor = await requestBoardAuditActor(request, options.resolveUser);
    const result = await options.provider.moveSessionsToFolder(
      sessionIds.value,
      folderId.value ?? null,
      callerInfo.value,
      await movePolicy(options, request, callerInfo.value),
      ...(confirmAccessLoss !== undefined ? [actor, confirmAccessLoss] : actor ? [actor] : []) as [BoardAuditActor?, boolean?],
    );
    return reply.send({
      success: true,
      count: result?.count ?? sessionIds.value.length,
      sessionIds: result?.sessionIds ?? sessionIds.value,
    });
  } catch (error) {
    return sendProviderError(reply, error);
  }
}

async function requireSessionAccess(
  options: SessionCatalogRouteOptions,
  request: FastifyRequest,
  sessionId: string,
  callerInfo: SessionCatalogCallerInfo,
): Promise<void> {
  await options.accessProvider?.requireSessionAccess({
    request,
    sessionId,
    accessEmail: accessEmailFromCallerInfo(callerInfo),
  });
}

async function requireFolderAccess(
  options: SessionCatalogRouteOptions,
  request: FastifyRequest,
  folderId: string | null,
  callerInfo: SessionCatalogCallerInfo,
): Promise<void> {
  await options.accessProvider?.requireFolderAccess({
    request,
    folderId,
    action:"edit",
    accessEmail: accessEmailFromCallerInfo(callerInfo),
  });
}

function sessionCatalogUpdate(
  body: Record<string, unknown>,
): Validation<SessionCatalogUpdateInput> {
  const update: SessionCatalogUpdateInput = {};
  if (body.confirmAccessLoss !== undefined) {
    if (typeof body.confirmAccessLoss !== "boolean") return { ok: false, message: "confirmAccessLoss must be a boolean" };
    update.confirmAccessLoss = body.confirmAccessLoss;
  }
  if (hasOwn(body, "folderId")) {
    const folderId = optionalStringOrNull(body, "folderId");
    if (!folderId.ok) return folderId;
    update.folderId = folderId.value;
  }
  if (hasOwn(body, "displayName")) {
    const displayName = optionalStringOrNull(body, "displayName");
    if (!displayName.ok) return displayName;
    update.displayName = displayName.value;
  }
  return { ok: true, value: update };
}

function optionalCallerInfo(
  body: Record<string, unknown>,
): Validation<SessionCatalogCallerInfo> {
  const key = hasOwn(body, "caller_info")
    ? "caller_info"
    : hasOwn(body, "callerInfo")
      ? "callerInfo"
      : null;
  if (key === null) return { ok: true, value: undefined };
  const value = body[key];
  if (value === null) return { ok: true, value };
  if (typeof value === "object" && !Array.isArray(value)) {
    return { ok: true, value: value as Record<string, unknown> };
  }
  return { ok: false, message: "caller_info must be an object or null" };
}

function requiredStringArray(
  body: Record<string, unknown>,
  key: string,
): Validation<string[]> {
  const value = body[key];
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    return { ok: false, message: `${key} must be an array of strings` };
  }
  return { ok: true, value };
}

function parsePayload(payload: unknown): unknown {
  if (typeof payload !== "string") return payload;
  try {
    return JSON.parse(payload) as unknown;
  } catch {
    return payload;
  }
}

function accessEmailFromCallerInfo(
  callerInfo: SessionCatalogCallerInfo,
): string | null | undefined {
  if (callerInfo === undefined) return undefined;
  if (callerInfo === null) return null;
  for (const key of ["email", "callerEmail", "access_email", "accessEmail"]) {
    const value = callerInfo[key];
    if (typeof value === "string") return value;
  }
  return null;
}

function catalogBadRequest(reply: FastifyReply, message: string): FastifyReply {
  return reply.code(400).send({
    error: {
      code: "INVALID_SESSION_CATALOG_REQUEST",
      message,
    },
  });
}

function sendProviderError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof MoveAccessLossError) return reply.code(409).send({ error: { code: error.code, message: error.message, people: error.people } });
  if (error instanceof SessionResourceAccessError) {
    return reply.code(error.statusCode).send({
      error: {
        code: error.code,
        message: error.message,
      },
    });
  }
  if (error instanceof SessionDeleteError) {
    return reply.code(error.statusCode).send({
      error: {
        code: error.code,
        message: error.message,
      },
    });
  }
  if (error instanceof SessionCatalogRouteError) {
    return reply.code(error.statusCode).send({
      error: {
        code: error.code,
        message: error.message,
      },
    });
  }
  const message = error instanceof Error ? error.message : "Session catalog route failed";
  return reply.code(422).send({
    error: {
      code: "SESSION_CATALOG_ROUTE_ERROR",
      message,
    },
  });
}

function sessionParams(request: FastifyRequest): SessionParams {
  return request.params as SessionParams;
}
