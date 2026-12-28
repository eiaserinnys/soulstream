import {folderPolicy} from "../board/board_access.js";
import { isRecord } from "@soulstream/wire-schema/json-record";
import { isServiceCaller, type ServiceCaller } from "../auth/service_caller.js";
import type { FastifyRequest } from "fastify";

import type {
  BoardItemRouteProvider,
} from "../board/board_item_routes.js";
import { type JsonObject } from "../http/route_validation.js";
import {
  firstAllowedSessionFolderId,
  type SessionResourceAccessProvider,
} from "./session_resource_access.js";
import type { ProfileUseAccess, ProfileUseActor } from "./profile_use_access.js";
import { nonEmptyStringOrNull } from "../http/input_helpers.js";

export type SessionCallerInfoResolver = (
  request: FastifyRequest | ServiceCaller,
  bodyCallerInfo: JsonObject | null | undefined,
  systemNodeId: string,
) => Promise<JsonObject> | JsonObject;

export type PreparedSessionCreate = {
  readonly payload: JsonObject;
  readonly requireProfileUse?: (agentId: string) => Promise<void>;
};

export type PrepareSessionCreateInput = {
  readonly request: FastifyRequest | ServiceCaller;
  readonly body: JsonObject;
  readonly trustedHomeId?: string;
  readonly verifiedProfileActor?: ProfileUseActor;
};

export type SessionCreateLifecycle = {
  readonly prepare: (
    input: PrepareSessionCreateInput,
  ) => Promise<PreparedSessionCreate>;
};

export type CreateSessionCreateLifecycleOptions = {
  readonly resolveCallerInfo: SessionCallerInfoResolver;
  readonly boardItems: BoardItemRouteProvider;
  readonly access: SessionResourceAccessProvider;
  readonly profileUse?: ProfileUseAccess;
};

export class SessionCreateLifecycleError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode: number) {
    super(message);
    this.name = "SessionCreateLifecycleError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function createSessionCreateLifecycle(
  options: CreateSessionCreateLifecycleOptions,
): SessionCreateLifecycle {
  return {
    async prepare(input) {
      try {
        return await prepareSessionCreate(options, input);
      } catch (error) {
        throw normalizeLifecycleError(error);
      }
    },
  };
}

async function prepareSessionCreate(
  options: CreateSessionCreateLifecycleOptions,
  input: PrepareSessionCreateInput,
): Promise<PreparedSessionCreate> {
  const body = input.body;
  const payload: JsonObject = Object.fromEntries(
    Object.entries(body).filter(([, value]) => value !== null && value !== undefined),
  );
  const sourceSessionId = optionalString(body, "sourceSessionId");
  const bodyCallerInfo = optionalObject(body, "caller_info");
  const nodeId = optionalString(body, "nodeId") ?? "";
  if ("container" in body) throw new SessionCreateLifecycleError("INVALID_REQUEST", "folderId is required for folder placement", 422);
  optionalString(body, "folderId");

  delete payload.sourceSessionId;
  if (sourceSessionId && !nonEmptyStringOrNull(payload.folderId)) {
    const sourceItem = await options.boardItems.getPrimarySessionBoardItem(sourceSessionId);
    const inherited = nonEmptyStringOrNull(sourceItem?.folderId);
    if (inherited !== null) payload.folderId = inherited;
  }

  const accessEmail = isServiceCaller(input.request) ? callerInfoEmail(bodyCallerInfo) : null;
  const access = await options.access.resolveAccess({
    request: input.request,
    accessEmail,
  });
  if (access.restricted && !(isServiceCaller(input.request) && input.trustedHomeId && input.trustedHomeId === payload.folderId)) {
    let folderId = nonEmptyStringOrNull(payload.folderId);
    if (folderId === null && !folderPolicy(access)) {
      folderId = firstAllowedSessionFolderId(access, await options.boardItems.listFolders());
      if (folderId !== null) payload.folderId = folderId;
    }
    await options.access.requireFolderAccess({
      request: input.request,
      accessEmail,
      action:"use",
      folderId,
    });
  }

  payload.caller_info = await options.resolveCallerInfo(
    input.request,
    bodyCallerInfo,
    nodeId,
  );
  const { verifiedProfileActor } = input;
  const profileUse = options.profileUse;
  const requireProfileUse = verifiedProfileActor && profileUse
    ? (agentId: string) => profileUse.require(verifiedProfileActor, agentId, "mcp")
    : access.requireProfileUse;
  return { payload, ...(requireProfileUse ? { requireProfileUse } : {}) };
}

function optionalObject(
  object: JsonObject,
  key: string,
): JsonObject | null | undefined {
  const value = object[key];
  if (value === undefined || value === null) return value;
  if (isRecord(value)) return value;
  throw new SessionCreateLifecycleError(
    "INVALID_REQUEST",
    `${key} must be a JSON object or null`,
    422,
  );
}

function optionalString(object: JsonObject, key: string): string | undefined {
  const value = object[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return value;
  throw new SessionCreateLifecycleError(
    "INVALID_REQUEST",
    `${key} must be a string or null`,
    422,
  );
}

function callerInfoEmail(callerInfo: JsonObject | null | undefined): string | null {
  return nonEmptyStringOrNull(callerInfo?.email);
}

function normalizeLifecycleError(error: unknown): SessionCreateLifecycleError {
  if (error instanceof SessionCreateLifecycleError) return error;
  if (typeof error === "object" && error !== null) {
    const statusCode = "statusCode" in error ? error.statusCode : undefined;
    if (typeof statusCode === "number") {
      const code = "code" in error && typeof error.code === "string"
        ? error.code
        : "SESSION_CREATE_PREPARATION_FAILED";
      const message = error instanceof Error ? error.message : code;
      return new SessionCreateLifecycleError(code, message, statusCode);
    }
  }
  return new SessionCreateLifecycleError(
    "SESSION_CREATE_PREPARATION_FAILED",
    error instanceof Error ? error.message : String(error),
    500,
  );
}
