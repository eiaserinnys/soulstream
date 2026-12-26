import { z } from "zod";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { requestAuditChannel } from "../audit/request_audit_channel.js";

import {
  isBoardFolderAllowed,
  normalizeBoardAccess, folderPolicy,
  visibleBoardFolderIds,
  type BoardAccess,
} from "./board_access.js";
import { requiredBoardInteger } from "./board_asset_routes.js";
import type { MarkdownDocumentService } from "./markdown_document_service.js";
import {
  createLocalMarkdownDocument,
  deleteLocalMarkdownDocument,
  documentFolderId,
  updateLocalMarkdownDocument,
} from "./markdown_document_local_mutations.js";
import {
  folderAccessDenied,
  hasOwn,
  parseObjectBody,
  requiredString,
  validationError,
  type Validation,
} from "../http/route_validation.js";

export type MarkdownDocumentFolderRecord = {
  id: string;
  parentFolderId?: string | null;
  [key: string]: unknown;
};

export type MarkdownDocumentRecord = {
  id?: string;
  folderId?: string | null;
  folder_id?: string | null;
  [key: string]: unknown;
};

export type CustomViewRecord = {
  id?: string;
  folderId?: string | null;
  [key: string]: unknown;
};

export type MarkdownDocumentAccess = BoardAccess;

export type MarkdownDocumentRouteProvider = {
  listMarkdownDocuments: (input: { folderId?: string; search?: string; cursor?: string; limit: number; allowedFolderIds?: readonly string[] }) => Promise<{ documents: readonly MarkdownDocumentRecord[]; nextCursor: string | null }>;
  listFolders: () =>
    | Promise<readonly MarkdownDocumentFolderRecord[]>
    | readonly MarkdownDocumentFolderRecord[];
  getMarkdownDocument: (
    documentId: string,
  ) => Promise<MarkdownDocumentRecord | undefined | null> | MarkdownDocumentRecord | undefined | null;
  getCustomView: (
    customViewId: string,
  ) => Promise<CustomViewRecord | undefined | null> | CustomViewRecord | undefined | null;
};

export type MarkdownDocumentAccessProvider = {
  resolveAccess: (
    request: FastifyRequest,
  ) => Promise<MarkdownDocumentAccess> | MarkdownDocumentAccess;
};

export type MarkdownDocumentRouteOptions = {
  resolveUser?: (request: FastifyRequest) => string | null | Promise<string | null>;
  provider: MarkdownDocumentRouteProvider;
  accessProvider: MarkdownDocumentAccessProvider;
  serviceProvider: () => MarkdownDocumentService;
};

async function documentActor(
  options: MarkdownDocumentRouteOptions,
  request: FastifyRequest,
  access: BoardAccess,
): Promise<Parameters<MarkdownDocumentService["update"]>[2]> {
  const actorUserId = folderPolicy(access)?.userId ?? await options.resolveUser?.(request);
  if (!actorUserId) return;
  return { actorKind: "user", actorSessionId: null, actorUserId, auditChannel: requestAuditChannel(request) };
}

export class MarkdownDocumentRouteError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode: number) {
    super(message);
    this.name = "MarkdownDocumentRouteError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

type MarkdownDocumentParams = {
  document_id: string;
};

type CustomViewParams = {
  custom_view_id: string;
};

export const markdownDocumentRouteAuthRequirements = {
  "GET /api/markdown-documents": true,
  "POST /api/markdown-documents": true,
  "GET /api/markdown-documents/:document_id": true,
  "GET /api/custom-views/:custom_view_id": true,
  "PUT /api/markdown-documents/:document_id": true,
  "PATCH /api/markdown-documents/:document_id": true,
  "DELETE /api/markdown-documents/:document_id": true,
} as const;

export function registerMarkdownDocumentRoutes(
  app: FastifyInstance,
  options: MarkdownDocumentRouteOptions,
): void {
  app.get<{ Querystring: { folderId?: string; search?: string; cursor?: string; limit?: string } }>("/api/markdown-documents", async (request, reply) => {
    const folders = await options.provider.listFolders();
    const access = normalizeBoardAccess(await options.accessProvider.resolveAccess(request));
    const query = request.query;
    if (query.folderId && !isBoardFolderAllowed(access, folders, query.folderId)) return folderAccessDenied(reply);
    const rawLimit = query.limit === undefined ? 100 : Number(query.limit);
    if (!Number.isInteger(rawLimit) || rawLimit < 1) return reply.code(422).send({ detail: "Invalid limit" });
    try {
      return await options.provider.listMarkdownDocuments({
        ...(query.folderId ? { folderId: query.folderId } : {}),
        ...(query.search ? { search: query.search } : {}),
        ...(query.cursor ? { cursor: query.cursor } : {}),
        limit: Math.min(rawLimit, 200),
        ...(access.restricted ? { allowedFolderIds: [...visibleBoardFolderIds(access, folders)] } : {}),
      });
    } catch (error) { return sendMarkdownDocumentRouteError(reply, error, 422); }
  });
  app.post("/api/markdown-documents", async (request, reply) => {
    const body = parseCreateBody(request.body);
    if (!body.ok) return validationError(reply, body);

    const folders = await options.provider.listFolders();
    const access = normalizeBoardAccess(await options.accessProvider.resolveAccess(request));
    if (!isBoardFolderAllowed(access, folders, body.value.folderId,"edit")) {
      return folderAccessDenied(reply);
    }

    const actor = await documentActor(options, request, access);
    const payload: Parameters<MarkdownDocumentService["create"]>[0] = {
      createdByUserId: folderPolicy(access)?.userId,
      ...(actor ? { auditActor: actor } : {}),
      folderId: body.value.folderId,
      title: body.value.title,
      body: body.value.body,
    };
    if (body.value.documentId !== undefined) payload.documentId = body.value.documentId;
    if (body.value.x !== undefined && body.value.y !== undefined) {
      payload.x = body.value.x;
      payload.y = body.value.y;
    }

    return await createLocalMarkdownDocument(reply, options.serviceProvider(), payload);
  });

  app.get<{ Params: MarkdownDocumentParams }>(
    "/api/markdown-documents/:document_id",
    async (request, reply) => {
      const documentId = markdownDocumentParams(request).document_id;
      const document = await options.provider.getMarkdownDocument(documentId);
      if (document === undefined || document === null) {
        return documentNotFound(reply);
      }
      const folders = await options.provider.listFolders();
      const access = normalizeBoardAccess(await options.accessProvider.resolveAccess(request));
      if (!isBoardFolderAllowed(access, folders, documentFolderId(document))) {
        return folderAccessDenied(reply);
      }
      return reply.send(document);
    },
  );

  app.get<{ Params: CustomViewParams }>(
    "/api/custom-views/:custom_view_id",
    async (request, reply) => {
      const customViewId = customViewParams(request).custom_view_id;
      const customView = await options.provider.getCustomView(customViewId);
      if (customView === undefined || customView === null) {
        return customViewNotFound(reply);
      }
      const folders = await options.provider.listFolders();
      const access = normalizeBoardAccess(await options.accessProvider.resolveAccess(request));
      if (!isBoardFolderAllowed(access, folders, stringOrNull(customView.folderId))) {
        return folderAccessDenied(reply);
      }
      return reply.send(customView);
    },
  );

  app.route<{ Params: MarkdownDocumentParams }>({ method: ["PUT", "PATCH"], url:
    "/api/markdown-documents/:document_id",
    handler: async (request, reply) => {
      const body = parseUpdateBody(request.body);
      if (!body.ok) return validationError(reply, body);

      const documentId = markdownDocumentParams(request).document_id;
      const existing = await options.provider.getMarkdownDocument(documentId);
      if (existing === undefined || existing === null) {
        return documentNotFound(reply);
      }
      const folders = await options.provider.listFolders();
      const access = normalizeBoardAccess(await options.accessProvider.resolveAccess(request));
      if (!isBoardFolderAllowed(access, folders, documentFolderId(existing),"edit")) {
        return folderAccessDenied(reply);
      }

      return await updateLocalMarkdownDocument(
        reply,
        options.serviceProvider(),
        documentId,
        body.value,
        await documentActor(options, request, access),
      );
    },
  });

  app.delete<{ Params: MarkdownDocumentParams }>(
    "/api/markdown-documents/:document_id",
    async (request, reply) => {
      const documentId = markdownDocumentParams(request).document_id;
      const existing = await options.provider.getMarkdownDocument(documentId);
      if (existing === undefined || existing === null) {
        return documentNotFound(reply);
      }
      const folders = await options.provider.listFolders();
      const access = normalizeBoardAccess(await options.accessProvider.resolveAccess(request));
      if (!isBoardFolderAllowed(access, folders, documentFolderId(existing),"manage")) {
        return folderAccessDenied(reply);
      }

      return await deleteLocalMarkdownDocument(
        reply,
        options.serviceProvider(),
        documentId,
        await documentActor(options, request, access),
      );
    },
  );
}

function parseCreateBody(body: unknown): Validation<{ folderId: string; title: string; body: string; x?: number; y?: number; documentId?: string }> {
  const parsed = z.object({ folderId: z.string().min(1), title: z.string(), body: z.string().default(""),
    documentId: z.string().max(200).refine(value => value.trim().length > 0).optional(),
    x: z.number().finite().optional(), y: z.number().finite().optional(),
  }).strict().refine(value => (value.x === undefined) === (value.y === undefined), "x and y must be supplied together").safeParse(body);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, message: parsed.error.message, statusCode: 422 };
}

function parseUpdateBody(
  body: unknown,
): Validation<{ expectedVersion: number; title?: string; body?: string; append?: string }> {
  const object = parseObjectBody(body);
  if (!object.ok) return object;
  if (!hasOwn(object.value, "expectedVersion")) {
    return { ok: false, message: "expectedVersion must be a number" };
  }
  const expectedVersion = requiredBoardInteger(object.value, "expectedVersion");
  if (!expectedVersion.ok) return expectedVersion;

  const payload: { expectedVersion: number; title?: string; body?: string; append?: string } = {
    expectedVersion: expectedVersion.value,
  };
  if (hasOwn(object.value, "title") && object.value.title !== null) {
    const title = requiredString(object.value, "title");
    if (!title.ok) return title;
    payload.title = title.value;
  }
  if (hasOwn(object.value, "body") && object.value.body !== null) {
    const markdownBody = requiredString(object.value, "body");
    if (!markdownBody.ok) return markdownBody;
    payload.body = markdownBody.value;
  }
  if (hasOwn(object.value, "append")) {
    const append = requiredString(object.value, "append");
    if (!append.ok) return append;
    payload.append = append.value;
  }
  if (payload.body !== undefined && payload.append !== undefined) {
    return { ok: false, message: "body and append are mutually exclusive" };
  }
  if (payload.title === undefined && payload.body === undefined && payload.append === undefined) {
    return { ok: false, message: "No fields to update" };
  }
  return { ok: true, value: payload };
}

function documentNotFound(reply: FastifyReply): FastifyReply {
  return reply.code(404).send({ detail: "Document not found" });
}

function customViewNotFound(reply: FastifyReply): FastifyReply {
  return reply.code(404).send({ detail: "Custom view not found" });
}

function sendMarkdownDocumentRouteError(
  reply: FastifyReply,
  error: unknown,
  fallbackStatusCode: number,
): FastifyReply {
  if (error instanceof MarkdownDocumentRouteError) {
    return reply.code(error.statusCode).send({ detail: error.message });
  }
  const message =
    error instanceof Error ? error.message : "Markdown document route failed";
  return reply.code(fallbackStatusCode).send({ detail: message });
}

function markdownDocumentParams(request: FastifyRequest): MarkdownDocumentParams {
  return request.params as MarkdownDocumentParams;
}

function customViewParams(request: FastifyRequest): CustomViewParams {
  return request.params as CustomViewParams;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}
