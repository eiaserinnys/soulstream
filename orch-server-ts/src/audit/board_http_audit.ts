import type { FastifyInstance, FastifyRequest } from "fastify";
import type { AuthRouteOptions } from "../auth/auth_routes.js";
import { isRecord } from "@soulstream/wire-schema/json-record";
import { requestAuditChannel } from "./request_audit_channel.js";

const boardRoutes = {
  cards: ["card", "id"],
  folders: ["folder", "folder_id"],
  sessions: ["session", "session_id"],
  "persistent-sessions": ["session", "session_id"],
  "markdown-documents": ["markdown_document", "document_id"],
  "board-items": ["board_item", "board_item_id"],
  "custom-views": ["custom_view", "custom_view_id"],
} as const;
const listFilters = new Set([
  "cursor", "limit", "q", "search", "status", "statuses", "folderId", "folder_id",
  "sessionId", "session_id", "session_ids", "updated_after", "includeArchived",
  "includeClosed", "includeCompleted", "view", "cardId", "paged", "query", "top_k",
]);

function itemId(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  const id = value.id ?? value.session_id ?? value.sessionId ?? value.item_id ?? value.itemId;
  return typeof id === "string" ? id : undefined;
}

export function registerBoardHttpAudit(
  app: FastifyInstance,
  audit: NonNullable<AuthRouteOptions["audit"]>,
  resolveUser?: (request: FastifyRequest) => string | null | Promise<string | null>,
  resolveSessionId?: (request: FastifyRequest) => Promise<string | undefined>,
): void {
  app.addHook("preSerialization", async (request, reply, payload) => {
    const route = request.routeOptions.url;
    const [, prefix, collection] = route?.split("/") ?? [];
    const cardSearch = route === "/api/cards/search";
    const search = cardSearch || route === "/cogito/search" || route === "/api/team-search";
    if (!search && (prefix !== "api" || !collection || !Object.hasOwn(boardRoutes, collection))) return payload;
    const [kind, param] = search ? [cardSearch ? "card" : "board", ""] : boardRoutes[collection as keyof typeof boardRoutes];
    const params = isRecord(request.params) ? request.params : {};
    const target = typeof params[param] === "string" ? params[param] : undefined;
    const data = isRecord(payload) ? payload : {};
    const detail = isRecord(data.detail) ? data.detail : data;
    const error = isRecord(detail.error) ? detail.error : detail;
    const refused = reply.statusCode === 403 || (cardSearch && reply.statusCode === 401);
    if (refused && request.authRefusalAudited) return payload;
    if (!refused && (request.method !== "GET" || reply.statusCode >= 300)) return payload;
    const row = isRecord(data[kind]) ? data[kind] : data;
    const list = search ? [data.results, data.session_results, data.navigation_results].flatMap(result => Array.isArray(result) ? result : [])
      : Array.isArray(payload) ? payload : [
      data.cards, data.folders, data.sessions, data.documents, data.boardItems, data.results, data.items,
    ].find(Array.isArray);
    const type = refused ? "recordRefusal" : !target && list ? "recordSearch" : "recordRead";
    const record = audit[type];
    if (!record) return payload;
    const entry = {
      action: `${kind}.${refused && !cardSearch ? "authorize" : search ? "search" : type === "recordSearch" ? "list" : "read"}`,
      channel: requestAuditChannel(request),
      itemKind: kind,
      itemId: target ?? itemId(row),
      itemTitle: typeof row.title === "string" ? row.title : undefined,
      itemCategory: typeof row.folderId === "string" ? row.folderId
        : typeof row.folder_id === "string" ? row.folder_id : undefined,
      itemIds: type === "recordSearch" && list ? [...new Set(list.map(itemId).filter((id): id is string => id !== undefined))] : undefined,
      reason: refused ? typeof error.code === "string" ? error.code : `${kind}_access`
        : type === "recordSearch" && isRecord(request.query)
          ? JSON.stringify(Object.fromEntries(Object.entries(request.query).filter(([key]) => listFilters.has(key))))
          : undefined,
      requestId: request.id,
    };
    void Promise.resolve().then(async () => {
      const agentSessionId = await resolveSessionId?.(request);
      record({ ...entry, ...(agentSessionId && {agentSessionId}) },
        agentSessionId ? undefined : await resolveUser?.(request) ?? undefined);
    }).catch(err => request.log.error({ err }, "Board audit actor lookup failed"));
    return payload;
  });
}
