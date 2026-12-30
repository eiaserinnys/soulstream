import { pageIdentityError } from "../page/page_identity_error.js";
import { MoveAccessLossError } from "../board/move_access_loss.js";
import {resolveRules} from "../cards/state/card_rules.js";
import { requestAuditChannel } from "../audit/request_audit_channel.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z, ZodError } from "zod";
import type { FolderActorParams } from "../cards/control_plane/card_types.js";
import { CardVersionConflict } from "../cards/control_plane/card_models.js";
import type { CardErrorParams } from "../cards/card_execution_refusal.js";
import type { FolderRouteOptions } from "./folder_routes.js";
import { filterFolders, type FolderRecord } from "./folder_route_access.js";
import { isBoardFolderAllowed, normalizeBoardAccess } from "../board/board_access.js";
import { executeFolderOperation, readFolderSnapshot, type FolderOperation } from "./folder_operations.js";
import { serializeCardRow, serializeFolder } from "./folder_contracts.js";
import { folderProjectPageVersion, folderStarred, loadProjectPageStates } from "./folder_starred.js";

type Scope = { folder_id: string };
const mutations: readonly ["POST" | "PUT", string, FolderOperation][] = [
  ["POST", "/api/folders", "create_folder"],
  ["PUT", "/api/folders/:folder_id", "rename_folder"],
  ["POST", "/api/folders/:folder_id/archive", "archive_folder"],
  ["POST", "/api/folders/:folder_id/unarchive", "unarchive_folder"],
  ["POST", "/api/folders/:folder_id/status", "set_folder_status"],

];

export const folderWorkspaceRouteAuthRequirements: Record<string, boolean> = Object.fromEntries([
  ["GET /api/folders/:folder_id/card-rules", true],
  ...mutations.map(([method, path]) => [`${method} ${path}`, true]),
  ...["", "/children", "/operations"].map((suffix) => [`GET /api/folders/:folder_id${suffix}`, true]),
]);

export function registerFolderWorkspaceRoutes(app: FastifyInstance, options: FolderRouteOptions) {
  app.get<{Params:Scope}>("/api/folders/:folder_id/card-rules",async(request,reply)=>{
    const id=request.params.folder_id;
    if(!await canManageCardRules(request,options,id))return reply.code(403).send({error:"Forbidden"});
    const folder=await (await options.cardServiceProvider!()).getFolderRow(id);
    if(!folder)return reply.code(404).send({error:"Folder not found"});
    return {version:folder.version,settings:folder.settings,presetIds:resolveRules({version:1,ruleSet:"independent-review@1"}).map(rule=>rule.id)};
  });
  for (const [method, url, operation] of mutations) {
    app.route<{ Params: Scope }>({ method, url, handler: async (request, reply) => {
      try {
        const body = request.body as Record<string, unknown> | undefined;
        const folderId = request.params.folder_id;
        if (!await allowed(request, options, folderId ?? (body?.parentFolderId as string | null) ?? null, operation==="archive_folder" || (folderId && body && Object.hasOwn(body,"parentFolderId")) ? "manage":"edit")) {
          return failure(reply, 403, "FOLDER_ACCESS_DENIED", "Folder access denied");
        }
        if (body && Object.hasOwn(body, "parentFolderId") &&
            !await allowed(request, options, body.parentFolderId as string | null)) {
          return failure(reply, 403, "FOLDER_ACCESS_DENIED", "Parent folder access denied");
        }
        if (!options.projectIdentityService || !options.cardServiceProvider) throw new Error("Folder services are not configured");
        const agentSessionId = requestAgentSessionId(request);
        if (!agentSessionId && !await options.resolveDashboardUserId?.(request) && hasCardRulesSettings(body)) {
          return failure(reply, 403, "FOLDER_ACCESS_DENIED", "Folder access denied");
        }
        const actor = await folderWorkspaceActor(request, options, agentSessionId);
        const targetFolderId = folderId ?? (body?.parentFolderId as string | null) ?? null;
        const result = await executeFolderOperation({
          identity: options.projectIdentityService,
          cards: await options.cardServiceProvider(),
        }, operation, body, {
          folderId,
        }, actor, () => canManageCardRules(request, options, targetFolderId));
        return reply.code(operation === "create_folder" ? 201 : 200).send(result);
      } catch (error) { return folderOperationError(reply, error); }
    } });
  }
  for (const kind of ["snapshot", "children", "operations"] as const) {
    const path = `/api/folders/:folder_id${kind === "snapshot" ? "" : `/${kind}`}`;
    app.get<{ Params: Scope; Querystring: { view?: string; cardId?: string; limit?: string; cursor?: string; includeArchived?: string; includeCompleted?: string } }>(path, async (request, reply) => {
      try {
        const folderId = request.params.folder_id;
        const folders = [...(await options.provider.listFolders())];
        if (!isBoardFolderAllowed(normalizeBoardAccess(await options.accessProvider.resolveAccess(request)), folders, folderId)) {
          return failure(reply, 403, "FOLDER_ACCESS_DENIED", "Folder access denied");
        }
        if (!options.cardServiceProvider) throw new Error("Folder service is not configured");
        const service = await options.cardServiceProvider();
        if (kind === "snapshot") {
          const body = await readFolderSnapshot(
            service, folderId, request.query.cardId, request.query.view, request.query.includeCompleted !== "false",
            { includeArchived: request.query.includeArchived, limit: request.query.limit, cursor: request.query.cursor,
              allowedFolderIds: await requesterFolderIds(request, options, folders) },
          );
          const record = folders.find((folder) => folder.id === folderId) ?? null;
          const pageStates = await loadProjectPageStates(
            options.provider.listProjectPageStates,
            record === null ? [] : [record],
            await options.personalStars?.(request,[folderId]),
          );
          return reply.send({
            ...body,
            folder: { ...body.folder,
              starred: record !== null && folderStarred(record, pageStates),
              projectPageVersion: record === null ? null : folderProjectPageVersion(record, pageStates) },
          });
        }
        const limit = z.coerce.number().int().min(1).max(200).parse(request.query.limit ?? 50);
        const offset = z.coerce.number().int().nonnegative().parse(request.query.cursor ?? 0);
        const includeArchived = z.enum(["true", "false"]).parse(request.query.includeArchived ?? "false") === "true";
        if (kind === "children") {
          const rows = await service.listFolders({ folderId, visibleIds:await requesterFolderIds(request,options,folders), limit: limit + 1, offset, includeArchived });
          return reply.send({ items: rows.slice(0, limit).map(serializeFolder), nextCursor: rows.length > limit ? String(offset + limit) : null });
        }
        const rows = await service.listOperations(folderId, limit + 1, offset);
        return reply.send({ items: rows.slice(0, limit).map(serializeCardRow), nextCursor: rows.length > limit ? String(offset + limit) : null });
      } catch (error) { return folderOperationError(reply, error); }
    });
  }
}

async function requesterFolderIds(request: FastifyRequest, options: FolderRouteOptions, folders: readonly FolderRecord[]) {
  const access = normalizeBoardAccess(await options.accessProvider.resolveAccess(request));
  return access.restricted ? filterFolders(access, folders).map((folder) => folder.id) : null;
}

async function allowed(request: FastifyRequest, options: FolderRouteOptions, folderId: string | null, action:"edit"|"manage"="edit") {
  return isBoardFolderAllowed(normalizeBoardAccess(await options.accessProvider.resolveAccess(request)), await options.provider.listFolders(), folderId,action);
}

function requestAgentSessionId(request: FastifyRequest): string | null {
  const raw = request.headers["x-soulstream-agent-session-id"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === "string" && value.length > 0 ? value : null;
}

function hasCardRulesSettings(body: Record<string, unknown> | undefined): boolean {
  const settings = body?.settings;
  return Boolean(settings && typeof settings === "object" && !Array.isArray(settings) &&
    Object.hasOwn(settings as Record<string, unknown>, "cardRules"));
}

async function canManageCardRules(request: FastifyRequest, options: FolderRouteOptions, folderId: string | null) {
  const access = normalizeBoardAccess(await options.accessProvider.resolveAccess(request));
  if (access.restricted) return false;
  if (!isBoardFolderAllowed(access, await options.provider.listFolders(), folderId, "manage")) return false;
  if (requestAgentSessionId(request)) return true;
  return Boolean(await options.resolveDashboardUserId?.(request));
}

async function folderWorkspaceActor(request: FastifyRequest, options: Pick<FolderRouteOptions, "resolveDashboardUserId">, agentSessionId: string | null): Promise<FolderActorParams> {
  if (!agentSessionId) return await dashboardFolderActor(request, options);
  const channel = requestAuditChannel(request);
  return {
    actorKind: "agent",
    actorSessionId: agentSessionId,
    actorUserId: null,
    ...(request.oauthClient && { oauthClient: request.oauthClient }),
    ...(channel === "web" ? {} : { auditChannel: channel }),
  };
}

export async function dashboardFolderActor(request: FastifyRequest, options: Pick<FolderRouteOptions, "resolveDashboardUserId">): Promise<FolderActorParams> {
  const userId = await options.resolveDashboardUserId?.(request) ?? null;
  if (!userId) throw Object.assign(new Error("Authentication required"), { statusCode: 401 });
  const channel = requestAuditChannel(request);
  return { actorKind: "user", actorSessionId: null, actorUserId: userId, ...(request.oauthClient && { oauthClient: request.oauthClient }), ...(channel === "web" ? {} : { auditChannel: channel }) };
}

export function folderOperationError(reply: FastifyReply, error: unknown) {
  const failure = describeFolderOperationError(error);
  return reply.code(failure.status).send({ detail: { error: { code: failure.code, message: failure.message, ...(failure.people ? { people: failure.people } : {}) } } });
}

export function describeFolderOperationError(error: unknown): { status: number; code: string; message: string; reason?: string; params?: CardErrorParams; currentCard?: unknown; people?: MoveAccessLossError["people"] } {
  const identity = pageIdentityError(error);
  if (identity) return identity;
  if (error instanceof MoveAccessLossError) return { status: error.statusCode, code: error.code, message: error.message, people: error.people };
  if (error instanceof ZodError) return { status: 422, code: "INVALID_FOLDER_REQUEST", message: error.message };
  if (error instanceof CardVersionConflict) {
    return { status: 409, code: error.targetKind === "folder" ? "FOLDER_VERSION_CONFLICT" : "CARD_VERSION_CONFLICT", message: error.message,
      ...(error.currentCard === undefined ? {} : { currentCard: error.currentCard }) };
  }
  const code = (error as { code?: string })?.code ?? "FOLDER_OPERATION_FAILED";
  return {
    status: (error as { statusCode?: number })?.statusCode ?? 500,
    code,
    message: error instanceof Error ? error.message : "Folder operation failed",
    ...cardRefusalDetail(code, error),
  };
}

const CARD_REASON_CODES = new Set(["INVALID_CARD_REQUEST", "CARD_EXECUTION_ERROR", "CARD_EXECUTION_SETTINGS_REQUIRED"]);

function cardRefusalDetail(code: string, error: unknown): { reason?: string; params?: CardErrorParams } {
  if (!CARD_REASON_CODES.has(code)) return {};
  const { reason, params } = error as { reason?: string; params?: CardErrorParams };
  return { ...(reason === undefined ? {} : { reason }), ...(params === undefined ? {} : { params }) };
}

function failure(reply: FastifyReply, status: number, code: string, message: string) {
  return reply.code(status).send({ detail: { error: { code, message } } });
}
