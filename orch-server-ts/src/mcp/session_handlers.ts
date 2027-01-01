import { askTeam } from "../librarian/team.js";
import { offerKnowledge } from "../librarian/offer.js";
import { suggestKnowledge } from "../librarian/suggestions.js";
import { visibleSessionResults } from "./owner_access.js";
import { createHash } from "node:crypto";
import { STATUS_CODES } from "node:http";
import { errorResult, jsonResult, readOrchErrorEnvelopeText } from "@soulstream/mcp-contract";
import { SERVICE_CALLER } from "../auth/service_caller.js";
import { executeCogitoSearch, type CogitoRouteOptions } from "../cogito/cogito_routes.js";
import type { PersistenceHostRepositories } from "../control_plane/persistence_host_runtime.js";
import type { SessionCatalogProvider } from "../session/session_catalog_routes.js";
import { isBoardFolderAllowed, normalizeBoardAccess, type BoardAccess } from "../board/board_access.js";
import { sessionReadAdapter } from "./session_read_adapter.js";
import { librarian } from "../librarian/tool.js";
import { askPerson, draftAnswer } from "./ask_person.js";
import { askAssistant } from "./ask_assistant.js";
import { sessionQueryHandlers } from "./session_query_handlers.js";
import type { McpToolHandler } from "./types.js";
import type { ThawService } from "../archive/thaw_service.js";

export interface SessionMcpDependencies {
  repositoryProvider: () => Promise<PersistenceHostRepositories>;
  cogito: CogitoRouteOptions;
  catalogProvider: Pick<SessionCatalogProvider, "deleteSession">;
  resolveAccess: () => BoardAccess | Promise<BoardAccess>;
  broadcastRename: (sessionId: string) => Promise<void>;
  archiveThaw?: ThawService;
}

const sessionNameHandlers = {
  get_session_name: async (options, args) => {
    try {
      if (!options.sessions) throw new Error("session MCP dependencies are required");
      const session = await sessionReadAdapter(await options.sessions.repositoryProvider()).getSession(args.session_id as string);
      if (!session) return errorResult(`세션을 찾을 수 없습니다: ${args.session_id}`);
      return jsonResult({ session_id: args.session_id, display_name: session.display_name });
    } catch (error) { return sdkError(error); }
  },
  set_session_name: async (options, args) => {
    try {
      if (!options.sessions) throw new Error("session MCP dependencies are required");
      const sessionId = args.session_id as string;
      const trimmed = ((args.name as string | undefined) ?? "").trim();
      const displayName = trimmed.length > 0 ? trimmed : null;
      const repositories = await options.sessions.repositoryProvider();
      const session = await sessionReadAdapter(repositories).getSession(sessionId);
      if (!session) return errorResult(`세션을 찾을 수 없습니다: ${sessionId}`);
      const intentHash = createHash("sha256").update(JSON.stringify({ displayName })).digest("hex");
      try {
        await repositories.sessionMutations.renameSession({ sessionId, displayName,
          idempotencyKey: `rename_session:${sessionId}:${intentHash}` });
      } catch (error) {
        throw new Error(`session-data host rename_session failed: ${error instanceof Error ? error.message : "Persistence host operation failed"}`);
      }
      await options.sessions.broadcastRename(sessionId);
      return jsonResult({ session_id: sessionId, display_name: displayName });
    } catch (error) { return sdkError(error); }
  },
} satisfies Record<string, McpToolHandler>;

const sessionSearchHandlers = {
  search_sessions: async (options, args, context) => {
    if (!options.sessions) throw new Error("session MCP dependencies are required");
    const callerSessionId = context.principal === "external" ? undefined : context.callerSessionId ?? undefined;
    const limit = (args.top_k as number | undefined) ?? 10;
    const query = { q: args.query, top_k: String(callerSessionId ? limit + 1 : limit), include_session_results: "true",
      session_search_mode: "expanded", search_session_id: "true",
      ...(args.folder_id === undefined ? {} : { session_folder_id: args.folder_id }) };
    let response;
    try { response = await executeCogitoSearch(options.sessions.cogito, query, SERVICE_CALLER, context.signal); }
    catch (error) {
      // Fastify's default uncaught-error envelope is what the legacy worker GET receives.
      const statusCode = (error as { statusCode?: number }).statusCode ?? 500;
      response = { statusCode, body: { statusCode, error: STATUS_CODES[statusCode], message: error instanceof Error ? error.message : String(error) } };
    }
    if (response.statusCode !== 200) {
      const statusText = STATUS_CODES[response.statusCode] ?? "";
      const detail = readOrchErrorEnvelopeText({ status: response.statusCode, statusText }, JSON.stringify(response.body));
      return errorResult(`orch GET /cogito/search failed: ${response.statusCode} ${statusText} ${detail.message}`);
    }
    const data = response.body as { session_results: Record<string, unknown>[];
      search_status?: { search?: { status?: string; reason?: string } } };
    const search = data.search_status?.search;
    const isPartial = search?.status === "partial";
    const visible = await visibleSessionResults(options, data.session_results);
    const results = callerSessionId ? visible.filter(r => r.session_id !== callerSessionId).slice(0, limit) : visible;
    return jsonResult({ query: args.query, status: isPartial ? "partial" : "complete", partial_reason: isPartial ? search.reason ?? null : null,
      results: results.map(result => ({ session_id: result.session_id, title: result.title, agent_name: result.agent_name,
        node_id: result.node_id, status: result.status, created_at: result.created_at, updated_at: result.updated_at,
        folder_name: result.folder_name, relevance: result.relevance ?? null,
        excerpt: (result.best_match as { excerpt?: string } | null)?.excerpt ?? null, session_url: result.session_url,
        card_id: result.card_id ?? null, card_number: result.card_number ?? null,
        card_title: result.card_title ?? null, card_status: result.card_status ?? null })) });
  },
  delete_session: async (options, args, context) => {
    if (context.principal === "external") return errorResult("delete_session is not available to external callers");
    if (!options.sessions) throw new Error("session MCP dependencies are required");
    const sessionId = args.session_id as string;
    const session = await sessionReadAdapter(await options.sessions.repositoryProvider()).getSession(sessionId);
    const access = normalizeBoardAccess(await options.sessions.resolveAccess());
    if (access.restricted) {
      const folders = await (await options.folders.serviceProvider()).getAllFolders();
      if (!session || !isBoardFolderAllowed(access, folders, session.folder_id)) return errorResult("Folder access denied");
    }
    // 화면 삭제와 같은 판정을 쓴다: 소유 노드가 있으면 노드 명령으로 멈춘 뒤 지우고,
    // 노드가 없거나 옛 판이면 활성 세션만 거절한 뒤 orch가 직접 지운다.
    const outcome = await options.sessions.catalogProvider.deleteSession(sessionId, undefined,
      context.callerSessionId ? { actorKind: "agent", actorSessionId: context.callerSessionId } : undefined);
    return jsonResult({ ok: true, session_id: sessionId, outcome });
  },
} satisfies Record<string, McpToolHandler>;

function sdkError(error: unknown) {
  return { content: [{ type: "text" as const, text: error instanceof Error ? error.message : String(error) }], isError: true };
}
const invokeSummaryAgent: McpToolHandler = async (options, args, context) => {
  if (!options.invokeSummary || !context.callerSessionId || context.systemCaller || context.principal !== "internal") {
    return errorResult("Summary agent unavailable");
  }
  const result = await options.invokeSummary(String(args.agent_id), String(args.request), { sessionId: context.callerSessionId }, "mcp");
  return result.status === 200 ? jsonResult(result.result) : errorResult(result.error);
};

export const sessionHandlers = { invoke_summary_agent: invokeSummaryAgent, ask_team:askTeam, offer_knowledge:offerKnowledge, draft_answer:draftAnswer, suggest_knowledge:suggestKnowledge, librarian, ask_assistant: askAssistant, ask_person: askPerson, ...sessionQueryHandlers, ...sessionNameHandlers, ...sessionSearchHandlers };
