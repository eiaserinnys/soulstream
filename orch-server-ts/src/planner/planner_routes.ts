import { browserStars, personalPageFlags, plannerViewer, changeProjectStar } from "./person_stars.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";

import { sendDetailError } from "../http/route_validation.js";
import {
  pageBrowserUserId,
  type PageBrowserUser,
} from "../page/page_browser_routes.js";
import { notifyPageUpdates, type PageUpdatedObserver } from "../page/page_update_notifications.js";
import {
  PLANNER_READ_PAGE_LIMITS,
  type PlannerReadProvider,
} from "./planner_contract.js";
import { PlannerCursorError } from "./planner_repository_reads.js";
import {
  PlannerStarredFolderMembershipConflictError,
  type PlannerStarredFolderOrderWriter,
} from "./planner_starred_page_order.js";

export const plannerRouteAuthRequirements = {
  "GET /api/planner/today": true,
  "GET /api/planner/starred-folders": true,
  "PATCH /api/planner/starred-folders/order": true,
  "GET /api/planner/folders/{folder_id}": true,
  "GET /api/planner/folders/{folder_id}/subfolders": true,
  "GET /api/planner/folders/{folder_id}/sessions": true,
} as const;

export interface PlannerRouteOptions {
  resolveAccess?: import("../page/page_browser_routes.js").PageBrowserRouteOptions["resolveAccess"];
  starSql?: import("../runtime/live_db_sql.js").LivePostgresSql;
  provider: PlannerReadProvider;
  starredFolderOrder: PlannerStarredFolderOrderWriter;
  onPageUpdated: PageUpdatedObserver;
  resolveUser: (request: FastifyRequest) => Promise<PageBrowserUser | null>;
}

const id = z.string().trim().min(1);
const starredFoldersQuery = z.object({
  cursor: id.optional(),
  limit: pageLimit(PLANNER_READ_PAGE_LIMITS.starredFolders),
});
const starredFolderOrderBody = z.object({
  pageId: id,
  beforePageId: id.nullable(),
}).strict();
const folderQuery = z.object({ limit: pageLimit(PLANNER_READ_PAGE_LIMITS.folder),
  includeCompleted: z.enum(["true","false"]).default("true").transform(value=>value === "true") });
const folderSliceQuery = cursorPageQuery(PLANNER_READ_PAGE_LIMITS.folder);

export function registerPlannerRoutes(
  app: FastifyInstance,
  options: PlannerRouteOptions,
): void {
  app.get("/api/planner/today", async (request, reply) => {
    if (!pageBrowserUserId(await options.resolveUser(request))) return unauthorized(reply);
    try {
      return reply.send(await options.provider.getToday());
    } catch (error) {
      return failed(request, reply, error, "today");
    }
  });

  app.get("/api/planner/starred-folders", async (request, reply) => {
    const user = await options.resolveUser(request);
    const viewer = await plannerViewer(options.starSql, request, pageBrowserUserId(user), options.resolveAccess);
    if (!user && !viewer) return unauthorized(reply);
    const parsed = starredFoldersQuery.safeParse(request.query);
    if (!parsed.success) return invalid(reply, parsed.error.message);
    try {
      const read = () => options.provider.getStarredFolders(parsed.data);
      return reply.send(await (viewer ? browserStars.run(viewer,read) : read()));
    } catch (error) {
      return failed(request, reply, error, "starred-folders");
    }
  });

  app.patch<{ Body: { pageId: string; beforePageId: string | null } }>(
    "/api/planner/starred-folders/order",
    async (request, reply) => {
      const user = await options.resolveUser(request);
      const viewer = await plannerViewer(options.starSql, request, pageBrowserUserId(user), options.resolveAccess);
      if (viewer && !viewer.userId) return sendDetailError(reply,403,"PERSON_REQUIRED","A person is required");
      if (!user) return unauthorized(reply);
      const parsed = starredFolderOrderBody.safeParse(request.body);
      if (!parsed.success) return invalidStarredOrder(reply, parsed.error.message);
      if (parsed.data.pageId === parsed.data.beforePageId) {
        return invalidStarredOrder(reply, "source and target must differ");
      }
      try {
        const result = viewer && options.starSql
          ? await changeProjectStar(options.starSql,viewer,parsed.data.pageId,parsed.data)
          : await options.starredFolderOrder.moveStarredFolder({
          pageId: parsed.data.pageId,
          beforePageId: parsed.data.beforePageId,
        });
        notifyPageUpdates(
          [{ page: { id: parsed.data.pageId, version: result.pageVersion } }],
          options.onPageUpdated,
          request.log,
        );
        return reply.send({ ok: true });
      } catch (error) {
        if (error instanceof PlannerStarredFolderMembershipConflictError) {
          return sendDetailError(reply, 409, error.code, error.message);
        }
        request.log.error({ err: error, operation: "starred-folder-order" }, "planner mutation failed");
        return reply.code(500).send({
          code: "PLANNER_MUTATION_FAILED",
          detail: error instanceof Error ? error.message : String(error),
        });
      }
    },
  );

  app.get<{ Params: { folder_id: string } }>("/api/planner/folders/:folder_id", async (request, reply) => {
    const user = await options.resolveUser(request);
    if (!user) return unauthorized(reply);
    const query = folderQuery.safeParse(request.query);
    if (!query.success) return invalid(reply, query.error.message);
    try {
      const result = await options.provider.getFolder(request.params.folder_id, query.data);
      if (result && options.starSql) {
        const viewer = await plannerViewer(options.starSql, request, pageBrowserUserId(user), options.resolveAccess);
        if (viewer) result.page.metadata = {...result.page.metadata,
          starred:(await personalPageFlags(options.starSql,viewer)).includes(result.page.id)};
      }
      return result ? reply.send(result) : notFound(reply, "folder not found");
    } catch (error) { return failed(request, reply, error, "folder"); }
  });
  for (const kind of ["subfolders", "sessions"] as const) {
    app.get<{ Params: { folder_id: string } }>(`/api/planner/folders/:folder_id/${kind}`, async (request, reply) => {
      if (!await options.resolveUser(request)) return unauthorized(reply);
      const query = folderSliceQuery.safeParse(request.query);
      if (!query.success) return invalid(reply, query.error.message);
      try {
        const folderId = request.params.folder_id;
        const result = kind === "subfolders" ? await options.provider.getSubfolders(folderId, query.data)
          : await options.provider.getSessions(folderId, query.data);
        return reply.send(result);
      } catch (error) { return failed(request, reply, error, kind); }
    });
  }
}

function pageLimit(limits: { default: number; max: number }) {
  return z.coerce.number().int().min(1).max(limits.max).default(limits.default);
}

function cursorPageQuery(limits: { default: number; max: number }) {
  return z.object({
    cursor: id.optional(),
    limit: pageLimit(limits),
  });
}

function unauthorized(reply: FastifyReply): FastifyReply {
  return sendDetailError(reply, 401, "UNAUTHORIZED", "Not authenticated");
}

function invalid(reply: FastifyReply, detail: string): FastifyReply {
  return sendDetailError(reply, 422, "INVALID_PLANNER_REQUEST", detail);
}

function invalidStarredOrder(reply: FastifyReply, message: string): FastifyReply {
  return sendDetailError(reply, 400, "INVALID_PLANNER_STARRED_FOLDER_ORDER", message);
}

function notFound(reply: FastifyReply, detail: string): FastifyReply {
  return sendDetailError(reply, 404, "FOLDER_NOT_FOUND", detail);
}

function failed(
  request: FastifyRequest,
  reply: FastifyReply,
  error: unknown,
  operation: string,
): FastifyReply {
  if (error instanceof PlannerCursorError) return invalid(reply, error.message);
  request.log.error({ err: error, operation }, "planner read failed");
  return reply.code(500).send({
    code: "PLANNER_READ_FAILED",
    detail: error instanceof Error ? error.message : String(error),
  });
}
