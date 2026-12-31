import type { ServiceCaller } from "../auth/service_caller.js";
import type { FastifyReply, FastifyRequest } from "fastify";

import {
  isBoardFolderAllowed, folderPolicy,
  normalizeBoardAccess,
  visibleBoardFolderIds,
  type BoardAccess,
  type BoardAccessFolderRecord,
} from "../board/board_access.js";

export type SessionAccessResolveContext = {
  readonly accessEmail?: string | null;
};

type SessionBoardAccess = BoardAccess & { requireProfileUse?: (agentId: string) => Promise<void> };

export type SessionAccessPolicyProvider = {
  readonly resolveAccess: (
    request: FastifyRequest | ServiceCaller,
    context?: SessionAccessResolveContext,
  ) => SessionBoardAccess | Promise<SessionBoardAccess>;
};

export type SessionAccessRecord = {
  readonly creator?:string;
  readonly summaryRun?: boolean;
  readonly summaryOwnerId?: string | null;
  readonly sessionId: string;
  readonly folderId: string | null;
  readonly sessionType?: string | null;
};

export function summaryViewer(access: BoardAccess): string | undefined {
  return access.restricted ? folderPolicy(access)?.userId ?? "" : undefined;
}

export function canReadSummarySession(access: BoardAccess, session: SessionAccessRecord): boolean {
  return !session.summaryRun || !access.restricted ||
    (session.summaryOwnerId != null && folderPolicy(access)?.userId === session.summaryOwnerId);
}

export type SessionResourceAccessRepository = {
  readonly pageUpdateTarget?: (id: string) => Promise<{ kind: "page" | "document" | "project"; folder: string | null } | null>;
  readonly boardTargetFolders?: (targets: {key:string; kind:string; id:string}[]) => Promise<Map<string,string | null>>;
  readonly hiddenSummarySessionIds?: (sessionIds: string[], viewerId: string | null) => Promise<Set<string>>;
  readonly getSessionAccessRecord: (
    sessionId: string,
  ) => Promise<SessionAccessRecord | null>;
  readonly listFoldersForAccess: () => Promise<readonly BoardAccessFolderRecord[]>;
  readonly listFoldersForSearchAccess?: (
    statementTimeoutMs: number,
  ) => Promise<readonly BoardAccessFolderRecord[]>;
};

export type SessionResourceAccessInput = {
  readonly request: FastifyRequest | ServiceCaller;
  readonly accessEmail?: string | null;
  readonly verifiedAccess?: BoardAccess;
};

export type SessionResourceSessionAccessInput = SessionResourceAccessInput & {
  readonly sessionId: string;
  readonly action?: "view" | "edit";
};

export type SessionResourceFolderAccessInput = SessionResourceAccessInput & {
  readonly action?:"use"|"edit";
  readonly folderId: string | null;
};

export type SessionResourceAccessProvider = {
  readonly resolveAccess: (
    input: SessionResourceAccessInput,
  ) => Promise<Required<BoardAccess> & Pick<SessionBoardAccess, 'requireProfileUse'>>;
  readonly requireSessionAccess: (
    input: SessionResourceSessionAccessInput,
  ) => Promise<void>;
  readonly requireFolderAccess: (
    input: SessionResourceFolderAccessInput,
  ) => Promise<void>;
};

/**
 * The session folder check the session HTTP route handlers need. Route options
 * accept this narrow surface so production can wrap the provider with a
 * service-bearer bypass without changing the provider used elsewhere.
 */
export type SessionRequestAccessGuard = {
  readonly requireSessionAccess: (
    input: SessionResourceSessionAccessInput,
  ) => Promise<void>;
};

export type CreateSessionResourceAccessProviderOptions = {
  readonly accessProvider: SessionAccessPolicyProvider;
  readonly repository: SessionResourceAccessRepository;
};

export class SessionResourceAccessError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode: number) {
    super(message);
    this.name = "SessionResourceAccessError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function createSessionResourceAccessProvider(
  options: CreateSessionResourceAccessProviderOptions,
): SessionResourceAccessProvider {
  return {
    async resolveAccess(input) {
      return normalizeBoardAccess(
        input.verifiedAccess ?? await options.accessProvider.resolveAccess(input.request, {
          accessEmail: input.accessEmail,
        }),
      );
    },
    async requireSessionAccess(input) {
      const access = normalizeBoardAccess(
        input.verifiedAccess ?? await options.accessProvider.resolveAccess(input.request, {
          accessEmail: input.accessEmail,
        }),
      );
      const session = await options.repository.getSessionAccessRecord(input.sessionId);
      if (session?.summaryRun) {
        const request = input.request as FastifyRequest;
        const readPosition = request.method === "PUT" && request.routeOptions?.url === "/api/sessions/:session_id/read-position";
        const write = !readPosition && !["GET", "HEAD"].includes(request.method);
        if (write || !canReadSummarySession(access, session)) {
          throw new SessionResourceAccessError("SESSION_ACCESS_DENIED", "Session access denied", 403);
        }
        return;
      }
      if (!access.restricted) return;
      if (session === null) {
        throw new SessionResourceAccessError(
          "SESSION_NOT_FOUND",
          "Session not found",
          404,
        );
      }
      const folders = await options.repository.listFoldersForAccess();
      const policy=folderPolicy(access);
      const req=input.request as FastifyRequest;
      const route=req.routeOptions?.url ?? "";
      const write=req.method && !["GET","HEAD"].includes(req.method);
      const move=route.endsWith("/folder") || (req.body && typeof req.body==="object" && Object.hasOwn(req.body,"folderId"));
      const own=policy && policy.userId===session.creator;
      if (policy && write && !own && /\/(messages?|respond|intervene|tool-approvals|realtime)(\/|$)/.test(route))
        throw new SessionResourceAccessError("SESSION_ACCESS_DENIED","Only the session owner may submit a turn",403);
      requireAllowedFolder(access,folders,session.folderId,input.action ?? (!write || route.endsWith("/read-position") ? "view"
        : req.method==="DELETE" || move ? "manage" : own ? "use":"edit"));
    },
    async requireFolderAccess(input) {
      const access = normalizeBoardAccess(
        input.verifiedAccess ?? await options.accessProvider.resolveAccess(input.request, {
          accessEmail: input.accessEmail,
        }),
      );
      if (!access.restricted) return;
      const folders = await options.repository.listFoldersForAccess();
      requireAllowedFolder(access, folders, input.folderId,input.action);
    },
  };
}

/**
 * Runs the session folder ACL at an HTTP handler entry. Returns true when the
 * denial response was sent and the caller must return `reply`; false lets the
 * handler continue. The result is a boolean, not the reply, because Fastify's
 * Reply is a thenable and `await` on it would resolve to undefined.
 *
 * Route handlers use this; the shared intervention body does not, because MCP
 * calls it as the service caller.
 */
export async function requireRequestSessionAccess(
  accessProvider: SessionRequestAccessGuard | undefined,
  request: FastifyRequest,
  reply: FastifyReply,
  sessionId: string,
): Promise<boolean> {
  if (accessProvider === undefined) return false;
  try {
    await accessProvider.requireSessionAccess({ request, sessionId });
  } catch (error) {
    if (!(error instanceof SessionResourceAccessError)) throw error;
    reply.code(error.statusCode).send({
      error: {
        code: error.code,
        message: error.message,
      },
    });
    return true;
  }
  return false;
}

export function firstAllowedSessionFolderId(
  access: Required<BoardAccess>,
  folders: readonly BoardAccessFolderRecord[],
): string | null {
  if (!access.restricted) return null;
  const visible = visibleBoardFolderIds(access, folders);
  for (const folderId of access.allowedFolderIds) {
    if (visible.has(folderId)) return folderId;
  }
  for (const folder of folders) {
    if (visible.has(folder.id)) return folder.id;
  }
  return null;
}

function requireAllowedFolder(
  access: Required<BoardAccess>,
  folders: readonly BoardAccessFolderRecord[],
  folderId: string | null,
  action:"view"|"use"|"edit"|"manage"="view",
): void {
  if (!isBoardFolderAllowed(access, folders, folderId,action)) {
    throw new SessionResourceAccessError(
      "SESSION_ACCESS_DENIED",
      "Folder access denied",
      403,
    );
  }
}
