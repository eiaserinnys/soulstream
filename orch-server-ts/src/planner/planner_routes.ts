import { summaryViewer } from "../session/session_resource_access.js";
import { plannerAdmins } from "../admin/admin_access.js";
import { plannerViewer, changeProjectStar } from "./person_stars.js";
import { normalizeBoardAccess, isBoardFolderAllowed } from "../board/board_access.js";
import { filterFolders } from "../folders/folder_route_access.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";

import { sendDetailError } from "../http/route_validation.js";
import { pageBrowserUserId, type PageBrowserUser } from "../page/page_browser_routes.js";
import { notifyPageUpdates, type PageUpdatedObserver } from "../page/page_update_notifications.js";
import { PLANNER_READ_PAGE_LIMITS, type PlannerReadProvider } from "./planner_contract.js";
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
  pageAccess?: import("../page/page_browser_routes.js").PageBrowserRouteOptions["pageAccess"];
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
const starredFolderOrderBody = z
  .object({
    pageId: id,
    beforePageId: id.nullable(),
  })
  .strict();
const folderQuery = z.object({
  limit: pageLimit(PLANNER_READ_PAGE_LIMITS.folder),
  includeCompleted: z
    .enum(["true", "false"])
    .default("true")
    .transform((value) => value === "true"),
});
const folderSliceQuery = cursorPageQuery(PLANNER_READ_PAGE_LIMITS.folder);

export function registerPlannerRoutes(app: FastifyInstance, options: PlannerRouteOptions): void {
  async function resolveUser(request: FastifyRequest) {
    const admin = plannerAdmins.get(request);
    return admin?.kind === "agent" ? { email: admin.email } : options.resolveUser(request);
  }
  async function reader(request: FastifyRequest, user: PageBrowserUser | null) {
    const sql = options.starSql;
    const viewer = await plannerViewer(sql, request, pageBrowserUserId(user));
    // In no-login development the catalog sees a service bypass even after the
    // browser passed requireAdmin. Only that gate can grant legacy Admin reads.
    const legacyAdmin = !viewer && plannerAdmins.get(request)?.kind === "browser";
    const access = normalizeBoardAccess(
      legacyAdmin ? { restricted: false } : (await options.resolveAccess?.(request)) ?? { restricted: !!sql },
    );
    const folders =
      access.restricted && sql
        ? (await sql`SELECT id,parent_folder_id FROM folders`).map((row) => ({
            id: String(row.id),
            parentFolderId: row.parent_folder_id as string | null,
          }))
        : [];
    const visible = access.restricted ? filterFolders(access, folders).map((f) => f.id) : null;
    const sessions = visible && isBoardFolderAllowed(access, folders, null) ? [...visible, ""] : visible;
    if (viewer) viewer.visible = visible;
    const pages = access.restricted ? await options.pageAccess?.() : undefined;
    return {
      visible,
      sessions,
      summaryViewer: summaryViewer(access),
      viewer,
      can: async (id: string, action: "view" | "edit") =>
        pages ? pages.can(id, action, access) : !access.restricted,
    };
  }
  app.get("/api/planner/today", async (request, reply) => {
    const user = await resolveUser(request);
    if (!pageBrowserUserId(user)) return unauthorized(reply);
    try {
      return reply.send(await options.provider.getToday(await reader(request, user)));
    } catch (error) {
      return failed(request, reply, error, "today");
    }
  });

  app.get("/api/planner/starred-folders", async (request, reply) => {
    const user = await resolveUser(request);
    const access = await reader(request, user);
    if (!user && !access.viewer) return unauthorized(reply);
    const parsed = starredFoldersQuery.safeParse(request.query);
    if (!parsed.success) return invalid(reply, parsed.error.message);
    try {
      return reply.send(await options.provider.getStarredFolders(parsed.data, access));
    } catch (error) {
      return failed(request, reply, error, "starred-folders");
    }
  });

  app.patch<{ Body: { pageId: string; beforePageId: string | null } }>(
    "/api/planner/starred-folders/order",
    async (request, reply) => {
      const user = await resolveUser(request);
      const { viewer, visible } = await reader(request, user);
      if (!viewer && visible) return sendDetailError(reply, 403, "ADMIN_REQUIRED", "Admin access required");
      if (viewer && !viewer.userId)
        return sendDetailError(reply, 403, "PERSON_REQUIRED", "A person is required");
      if (!user) return unauthorized(reply);
      const parsed = starredFolderOrderBody.safeParse(request.body);
      if (!parsed.success) return invalidStarredOrder(reply, parsed.error.message);
      if (parsed.data.pageId === parsed.data.beforePageId) {
        return invalidStarredOrder(reply, "source and target must differ");
      }
      try {
        const result =
          viewer && options.starSql
            ? await changeProjectStar(options.starSql, viewer, parsed.data.pageId, parsed.data)
            : await options.starredFolderOrder.moveStarredFolder({
                pageId: parsed.data.pageId,
                beforePageId: parsed.data.beforePageId,
              });
        if (result.changed)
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
    const user = await resolveUser(request);
    if (!user) return unauthorized(reply);
    const query = folderQuery.safeParse(request.query);
    if (!query.success) return invalid(reply, query.error.message);
    try {
      const result = await options.provider.getFolder(
        request.params.folder_id,
        query.data,
        await reader(request, user),
      );
      return result ? reply.send(result) : notFound(reply, "folder not found");
    } catch (error) {
      return failed(request, reply, error, "folder");
    }
  });
  for (const kind of ["subfolders", "sessions"] as const) {
    app.get<{ Params: { folder_id: string } }>(
      `/api/planner/folders/:folder_id/${kind}`,
      async (request, reply) => {
        const user = await resolveUser(request);
        if (!user) return unauthorized(reply);
        const query = folderSliceQuery.safeParse(request.query);
        if (!query.success) return invalid(reply, query.error.message);
        try {
          const folderId = request.params.folder_id;
          const access = await reader(request, user);
          if (access.visible && !access.visible.includes(folderId)) return notFound(reply, "folder not found");
          if (!access.visible && access.viewer && options.starSql) {
            const [folder] = await options.starSql`SELECT 1 FROM folders WHERE id=${folderId}`;
            if (!folder) return notFound(reply, "folder not found");
          }
          const result =
            kind === "subfolders"
              ? await options.provider.getSubfolders(folderId, query.data, access)
              : await options.provider.getSessions(folderId, query.data, access);
          return reply.send(result);
        } catch (error) {
          return failed(request, reply, error, kind);
        }
      },
    );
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

function failed(request: FastifyRequest, reply: FastifyReply, error: unknown, operation: string): FastifyReply {
  if (error instanceof PlannerCursorError) return invalid(reply, error.message);
  request.log.error({ err: error, operation }, "planner read failed");
  return reply.code(500).send({
    code: "PLANNER_READ_FAILED",
    detail: error instanceof Error ? error.message : String(error),
  });
}
