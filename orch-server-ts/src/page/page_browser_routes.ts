import { randomUUID } from "node:crypto";
import { blockDto, pageDto } from "../planner/planner_repository_reads.js";
import { browserStars, starEmail, starViewer, changeProjectStar, projectStars } from "../planner/person_stars.js";
import { pageIdentityError } from "../page/page_identity_error.js";
import { pageCall, readFolders, type PageAction } from "./page_access.js";
import type { BoardAccess } from "../board/board_access.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type {
  BrowserBacklinkPageDto,
  BrowserPageSearchDto,
  PageLinkKind,
} from "@soulstream/page-model";

import {
  PageMutationStateVectorConflictError,
  PageMutationValidationError,
  PageMutationVersionConflictError,
  type PageBatchOperation,
} from "./page_mutation_core.js";
import { batchOperationSchema } from "./page_host_operations.js";
import {
  PageBrowserBacklinkCursorError,
  PageListCursorError,
  type PageSessionDefaultsDto,
} from "./page_repository_reads.js";
import {
  canonicalizeSessionDefaults,
  canonicalizeSessionDefaultsOperation,
  type AgentIdResolver,
} from "./page_session_defaults_alias.js";
import type { PageYjsService } from "./page_service.js";
import { PageYjsPageNotFoundError } from "./page_yjs_persistence.js";
import { decodeBase64, registerPageBlockTransferRoute } from "./page_block_transfer_route.js";

export const pageBrowserRouteAuthRequirements = {
  "GET /api/pages": true,
  "GET /api/pages/search": true,
  "GET /api/pages/{pageId}": true,
  "GET /api/pages/{pageId}/session-defaults": true,
  "GET /api/pages/{pageId}/backlinks": true,
  "POST /api/pages/block-transfers": true,
  "POST /api/pages/{pageId}/operations": true,
  "PATCH /api/pages/{pageId}/starred": true,
  "PATCH /api/pages/{pageId}/folder": true,
} as const;

export interface PageBrowserUser {
  email?: string;
  sub?: string;
}

export function pageBrowserUserId(user: PageBrowserUser | null): string | null {
  const value = user?.email || user?.sub;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export interface PageBrowserRouteOptions {
  starSql?: import("../runtime/live_db_sql.js").LivePostgresSql;
  onPageUpdated?: import("./page_update_notifications.js").PageUpdatedObserver;
  service: Pick<
    PageYjsService,
    | "listPages"
    | "getBrowserPage"
    | "mutatePage"
    | "transferBlocks"
  >;
  reads: PageBrowserReads;
  resolveAccess?: (request: FastifyRequest) => BoardAccess | Promise<BoardAccess>;
  pageAccess?: PageYjsService["pageAccess"];
  resolveUser: (request: FastifyRequest) => Promise<PageBrowserUser | null>;
  resolveAgentId?: AgentIdResolver;
}

export interface PageBrowserReads {
  searchBrowserPages(input: { query: string; limit: number }): Promise<BrowserPageSearchDto>;
  getBrowserBacklinks(input: {
    pageId: string;
    kinds: readonly PageLinkKind[];
    cursor?: string;
    includeSelf?: boolean;
    limit: number;
  }): Promise<BrowserBacklinkPageDto>;
  resolvePageSessionDefaults(pageId: string): Promise<PageSessionDefaultsDto | null>;
}

const id = z.string().trim().min(1);
const listQuerySchema = z.object({
  starred: z.enum(["true", "false"]).transform((value) => value === "true").optional(),
  cursor: id.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
const searchQuerySchema = z.object({
  q: z.string().transform((value) => value.trim()).pipe(z.string().min(1).max(200)),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
const backlinksQuerySchema = z.object({
  kinds: z.string().optional(),
  cursor: id.optional(),
  include_self: z.enum(["true", "false"]).optional()
    .transform((value) => value === "true"),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
const mutationSchema = z.object({
  expected_version: z.number().int().positive(),
  expected_state_vector: id,
  idempotency_key: id,
  reason: z.string().nullable().optional(),
  operations: z.array(batchOperationSchema).min(1),
});
const starredSchema = z.object({
  starred: z.boolean(),
  expected_version: z.number().int().positive(),
  idempotency_key: id,
  reason: z.string().nullable().optional(),
});

export function registerPageBrowserRoutes(
  app: FastifyInstance,
  options: PageBrowserRouteOptions,
): void {
  app.register(async scoped => {
    scoped.addHook("preHandler", (request, reply, done) => {
      void authorize(request, reply, options, done).catch(done);
    });
    registerRoutes(scoped, options);
  });
}

export const pageRoutes: Record<string, PageAction> = {
  "GET /api/pages": "view",
  "GET /api/pages/search": "view",
  "GET /api/pages/:pageId": "view",
  "GET /api/pages/:pageId/session-defaults": "view",
  "GET /api/pages/:pageId/backlinks": "view",
  "POST /api/pages/:pageId/operations": "edit",
  "PATCH /api/pages/:pageId/starred": "edit",
  "POST /api/pages/block-transfers": "edit",
  "PATCH /api/pages/:pageId/folder": "manage",
};

async function authorize(request: FastifyRequest, reply: FastifyReply, options: PageBrowserRouteOptions, done: () => void) {
  const email = await resolveUserId(request, options);
  const changingStar = request.routeOptions.url?.endsWith("/starred");
  if (!email) {
    if (changingStar && options.starSql && await starViewer(options.starSql,null,[]))
      return errorReply(reply,403,"PERSON_REQUIRED","A person is required");
    return unauthorized(reply);
  }
  const access = await options.resolveAccess?.(request);
  const method = request.method === "HEAD" ? "GET" : request.method;
  const action = pageRoutes[method + " " + request.routeOptions.url];
  const denied = () => reply.code(403).send({ detail: "Admin access required" });
  if (typeof access?.restricted !== "boolean" || !action) return denied();
  return pageCall.run({ access, email }, async () => {
    const sql = options.starSql;
    const viewer = sql && await starViewer(sql,starEmail(request,email),readFolders());
    if (viewer && sql && changingStar) {
      const {pageId} = request.params as {pageId:string};
      const [page] = await sql`
        SELECT f.id AS project, f.name AS title, p.id, p.version, p.archived, p.created_at, p.updated_at
        FROM pages p LEFT JOIN folders f ON f.project_page_id=p.id WHERE p.id=${pageId}`;
      if (!page) return errorReply(reply,404,"PAGE_NOT_FOUND","page not found: "+pageId);
      if (page.project) {
        if (!viewer.userId) return errorReply(reply,403,"PERSON_REQUIRED","A person is required");
        if (!(await projectStars(sql,viewer)).some(row=>row.page_id===pageId))
          return errorReply(reply,404,"PAGE_NOT_FOUND","page not found: "+pageId);
        const parsed = starredSchema.safeParse(request.body ?? {});
        if (!parsed.success) return invalid(reply,parsed.error.message);
        const starred = parsed.data.starred;
        // Folder view grants the folder name. Only page readers get the document.
        const readable = !access.restricted || await (await options.pageAccess?.())?.can(pageId, "view");
        const [content] = readable ? await sql<{ title: string; metadata: Record<string, unknown> }[]>`
          SELECT title, metadata FROM pages WHERE id = ${pageId}` : [];
        const blocks = readable
          ? (await sql`SELECT * FROM blocks WHERE page_id = ${pageId} ORDER BY position_key, id`).map(blockDto)
          : [];
        const { pageVersion: version, changed } = await changeProjectStar(sql, viewer, pageId, { starred });
        if (changed) options.onPageUpdated?.({ pageId, version });
        // The response has its own ID without creating a page history entry.
        return reply.send({
          page: pageDto({ ...page, ...content, version, metadata: { ...content?.metadata, starred } }),
          blocks,
          operation: { id: randomUUID() },
          temp_id_mapping: {},
        });
      }
    }
    if (access.restricted !== false) {
      const permissions = await options.pageAccess?.();
      if (!permissions) return denied();
      const { pageId } = request.params as { pageId?: string };
      if (!pageId && !await permissions.any()) return denied();
      if (pageId && (pageId !== pageId.trim() || !await permissions.can(pageId, action) ||
          (request.routeOptions.url?.endsWith("/starred") && await permissions.folder(pageId) === null))) {
        return errorReply(reply, 404, "PAGE_NOT_FOUND", "page not found: " + pageId);
      }
    }
    if (viewer) browserStars.run(viewer,done); else done();
  });
}

function registerRoutes(app: FastifyInstance, options: PageBrowserRouteOptions) {
  registerPageBlockTransferRoute(app, options);
  app.patch<{ Params: { pageId: string } }>("/api/pages/:pageId/folder", async (request, reply) => {
    const body = z.object({ folder_id: z.string().trim().min(1) }).safeParse(request.body);
    if (!body.success) return invalid(reply, body.error.message);
    const permissions = await options.pageAccess?.();
    const id = request.params.pageId;
    const result = await permissions?.move(id, body.data.folder_id);
    if (result === "project") return errorReply(reply, 409, "PROJECT_PAGE", "A folder's project page cannot be moved");
    if (result === "destination") return errorReply(reply, 404, "FOLDER_NOT_FOUND", "Destination folder not found");
    if (!result) {
      return errorReply(reply, 404, "PAGE_NOT_FOUND", "page not found: " + id);
    }
    return { page_id: id, folder_id: body.data.folder_id };
  });
  app.get("/api/pages", async (request, reply) => {
    const parsed = listQuerySchema.safeParse(request.query);
    if (!parsed.success) return invalid(reply, parsed.error.message);
    try {
      return reply.send(await options.service.listPages({
        starred: parsed.data.starred,
        cursor: parsed.data.cursor,
        limit: parsed.data.limit,
      }));
    } catch (error) {
      return routeError(request, reply, error, "list");
    }
  });

  app.get("/api/pages/search", async (request, reply) => {
    const parsed = searchQuerySchema.safeParse(request.query);
    if (!parsed.success) return invalid(reply, parsed.error.message);
    try {
      return reply.send(await options.reads.searchBrowserPages({
        query: parsed.data.q,
        limit: parsed.data.limit,
      }));
    } catch (error) {
      return routeError(request, reply, error, "page-search");
    }
  });

  app.get<{ Params: { pageId: string } }>(
    "/api/pages/:pageId/session-defaults",
    async (request, reply) => {
      const pageId = id.safeParse(request.params.pageId);
      if (!pageId.success) return invalid(reply, pageId.error.message);
      try {
        const defaults = await options.reads.resolvePageSessionDefaults(pageId.data);
        return reply.send(canonicalizeSessionDefaults(defaults, options.resolveAgentId));
      } catch (error) {
        return routeError(request, reply, error, "session-defaults");
      }
    },
  );

  app.get<{ Params: { pageId: string } }>(
    "/api/pages/:pageId",
    async (request, reply) => {
      try {
        return reply.send(await options.service.getBrowserPage(request.params.pageId));
      } catch (error) {
        return routeError(request, reply, error, "read");
      }
    },
  );

  app.get<{ Params: { pageId: string } }>(
    "/api/pages/:pageId/backlinks",
    async (request, reply) => {
      const pageId = id.safeParse(request.params.pageId);
      const query = backlinksQuerySchema.safeParse(request.query);
      if (!pageId.success) return invalid(reply, pageId.error.message);
      if (!query.success) return invalid(reply, query.error.message);
      let kinds: PageLinkKind[];
      try {
        kinds = parseLinkKinds(query.data.kinds);
      } catch (error) {
        return invalid(reply, error instanceof Error ? error.message : "invalid link kinds");
      }
      try {
        return reply.send(await options.reads.getBrowserBacklinks({
          pageId: pageId.data,
          kinds,
          cursor: query.data.cursor,
          includeSelf: query.data.include_self,
          limit: query.data.limit,
        }));
      } catch (error) {
        return routeError(request, reply, error, "backlinks");
      }
    },
  );

  app.post<{ Params: { pageId: string } }>(
    "/api/pages/:pageId/operations",
    async (request, reply) => {
      const userId = pageCall.getStore()?.email;
      if (!userId) return unauthorized(reply);
      const parsed = mutationSchema.safeParse(request.body ?? {});
      if (!parsed.success) return invalid(reply, parsed.error.message);
      let expectedStateVector: Uint8Array;
      try {
        expectedStateVector = decodeBase64(parsed.data.expected_state_vector);
      } catch (error) {
        return invalid(reply, error instanceof Error ? error.message : "invalid state vector");
      }
      try {
        return reply.send(await options.service.mutatePage({
          pageId: request.params.pageId,
          expectedVersion: parsed.data.expected_version,
          expectedStateVector,
          command: {
            type: "batch_operations",
            operations: parsed.data.operations.map((operation) =>
              canonicalizeSessionDefaultsOperation(
                toBatchOperation(operation),
                options.resolveAgentId,
              ),
            ),
          },
          actor: userActor(userId),
          idempotencyKey: browserIdempotencyKey(
            userId,
            request.params.pageId,
            parsed.data.idempotency_key,
          ),
          reason: parsed.data.reason ?? null,
        }));
      } catch (error) {
        return routeError(request, reply, error, "batch");
      }
    },
  );

  app.patch<{ Params: { pageId: string } }>(
    "/api/pages/:pageId/starred",
    async (request, reply) => {
      const userId = pageCall.getStore()?.email;
      if (!userId) return unauthorized(reply);
      const parsed = starredSchema.safeParse(request.body ?? {});
      if (!parsed.success) return invalid(reply, parsed.error.message);
      try {
        return reply.send(await options.service.mutatePage({
          pageId: request.params.pageId,
          expectedVersion: parsed.data.expected_version,
          command: { type: "set_page_starred", starred: parsed.data.starred },
          actor: userActor(userId),
          idempotencyKey: browserIdempotencyKey(
            userId,
            request.params.pageId,
            parsed.data.idempotency_key,
          ),
          reason: parsed.data.reason ?? null,
        }));
      } catch (error) {
        return routeError(request, reply, error, "starred");
      }
    },
  );
}

async function resolveUserId(
  request: FastifyRequest,
  options: PageBrowserRouteOptions,
): Promise<string | null> {
  return pageBrowserUserId(await options.resolveUser(request));
}

function userActor(userId: string) {
  return { actorKind: "user" as const, actorUserId: userId };
}

function browserIdempotencyKey(userId: string, pageId: string, requestKey: string): string {
  return `browser_page:${userId}:${pageId}:${requestKey}`;
}

function toBatchOperation(input: z.infer<typeof batchOperationSchema>): PageBatchOperation {
  switch (input.op) {
    case "rename_page":
      return { op: input.op, title: input.title };
    case "set_page_archived":
      return { op: input.op, archived: input.archived };
    case "create_block":
      return {
        op: input.op,
        tempId: input.temp_id,
        ...placement(input),
        blockType: input.block_type,
        text: input.text,
        properties: input.properties,
        collapsed: input.collapsed,
      };
    case "update_block_text":
      return { op: input.op, blockId: input.block_id, text: input.text };
    case "update_block_type_and_properties":
      return {
        op: input.op,
        blockId: input.block_id,
        blockType: input.block_type,
        properties: input.properties,
      };
    case "move_block":
      return { op: input.op, blockId: input.block_id, ...placement(input) };
    case "delete_block_subtree":
      return { op: input.op, blockId: input.block_id };
    case "set_check_state":
      return { op: input.op, blockId: input.block_id, checked: input.checked };
  }
}

function placement(input: {
  parent_id: string | null;
  parent_temp_id?: string | null;
  after_block_id: string | null;
  after_temp_id?: string | null;
}) {
  return {
    parentId: input.parent_id,
    parentTempId: input.parent_temp_id,
    afterBlockId: input.after_block_id,
    afterTempId: input.after_temp_id,
  };
}

const LINK_KINDS: readonly PageLinkKind[] = ["mount", "inline_page", "block_ref"];

function parseLinkKinds(value: string | undefined): PageLinkKind[] {
  if (value === undefined) return [...LINK_KINDS];
  const raw = value.split(",").map((kind) => kind.trim());
  if (raw.length === 0 || raw.some((kind) => !kind)) {
    throw new Error("kinds must contain one or more link kinds");
  }
  const selected = new Set(raw);
  if ([...selected].some((kind) => !LINK_KINDS.includes(kind as PageLinkKind))) {
    throw new Error("kinds must contain only mount, inline_page, or block_ref");
  }
  return LINK_KINDS.filter((kind) => selected.has(kind));
}

function routeError(
  request: FastifyRequest,
  reply: FastifyReply,
  error: unknown,
  operation: string,
): FastifyReply {
  const identity = pageIdentityError(error);
  if (identity) return errorReply(reply, identity.status, identity.code, identity.message);
  if ((error as { code?: string })?.code === "HANDOVER_RETRY") return errorReply(reply, 503, "HANDOVER_RETRY", "Page documents are moving; retry");
  if (
    error instanceof PageMutationVersionConflictError ||
    error instanceof PageMutationStateVectorConflictError
  ) return errorReply(reply, 409, error.code, error.message);
  if (
    error instanceof PageMutationValidationError ||
    error instanceof PageListCursorError ||
    error instanceof PageBrowserBacklinkCursorError
  ) {
    return errorReply(reply, 422, error.code, error.message);
  }
  if (
    error instanceof PageYjsPageNotFoundError
  ) {
    return errorReply(reply, 404, "PAGE_NOT_FOUND", error.message);
  }
  request.log.error({ err: error, operation }, "Browser page operation failed");
  return errorReply(
    reply,
    500,
    "PAGE_BROWSER_OPERATION_FAILED",
    error instanceof Error ? error.message : "Browser page operation failed",
  );
}

function unauthorized(reply: FastifyReply): FastifyReply {
  return errorReply(reply, 401, "UNAUTHORIZED", "Dashboard user authentication required");
}

function invalid(reply: FastifyReply, message: string): FastifyReply {
  return errorReply(reply, 422, "INVALID_PAGE_BROWSER_REQUEST", message);
}

function errorReply(
  reply: FastifyReply,
  status: number,
  code: string,
  message: string,
): FastifyReply {
  return reply.status(status).send({ detail: { error: { code, message } } });
}
