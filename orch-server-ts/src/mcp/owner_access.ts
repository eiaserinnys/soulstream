import { requireTurn } from "../session/turn_access.js";
import { SessionResourceAccessError, summaryViewer } from "../session/session_resource_access.js";
import { summaryReadTools, type McpToolName } from "@soulstream/mcp-contract";
import { folderPolicy } from "../board/board_access.js";
import type { McpCallContext, McpHostOptions } from "./types.js";
import { auditMcp } from "../audit/mcp_audit.js";

function deny(): never {
  throw new SessionResourceAccessError("FOLDER_ACCESS_DENIED", "Folder access denied", 403);
}

/** Resolve the principal again for every tool and reference lookup, including long-lived MCP connections. */
export async function ownerScope(options: McpHostOptions, context: McpCallContext) {
  if (!options.resolveOwnerAccess) return options;
  const session = !context.systemCaller && context.principal !== "external" && context.callerSessionId
    ? await options.resolveSessionOwner?.(context.callerSessionId)
    : null;
  const email =
    context.principal === "external"
      ? context.oauthPerson?.email ?? context.ownedAgent?.ownerEmail
      : session?.ownerEmail;
  const access = context.systemCaller
    ? { restricted: false, allowedFolderIds: [] }
    : session?.access ?? (email ? await options.resolveOwnerAccess(email) : deny());
  if (access.restricted && !folderPolicy(access)) deny();
  const resolveAccess = () => access;
  const cogito = options.sessions?.cogito;
  return {
    ...options,
    ...(session && { resolveSessionOwner: async (id: string, deliveryIds?: readonly string[]) =>
      id === context.callerSessionId && !deliveryIds?.length
        ? session
        : await options.resolveSessionOwner?.(id, deliveryIds) ?? null }),
    cards: {
      ...options.cards, resolveAccess,
      auditRefusal: (operation: import("../cards/card_operations.js").CardOperation, itemId: string | undefined, reason: string) =>
        auditMcp(options, context, "recordRefusal", { action: `mcp.${operation}`, itemKind: "card", itemId, reason }),
    },
    ...(options.sessions && { sessions: {
      ...options.sessions, resolveAccess,
      ...(cogito && { cogito: { ...cogito, accessProvider: {
        ...cogito.accessProvider,
        resolveAccess: () => access.restricted
          ? { restricted: true, summaryViewer: summaryViewer(access), allowedFolderIds: folderPolicy(access)!.visible }
          : { restricted: false },
      } } }),
    } }),
  };
}

type Action = "view" | "use" | "edit" | "manage";
export const localWorkerTools = [
  "create_agent_session", "send_message_to_session", "set_session_persistent",
  "request_session_generation_rollover", "list_persistent_instructions",
  "add_persistent_instruction", "update_persistent_instruction", "register_attachment",
  "list_worktrees", "create_worktree", "remove_worktree", "delete_worktree_branch",
] as const;
type LocalWorkerTool = (typeof localWorkerTools)[number];
export async function authorizeTool(
  options: McpHostOptions,
  name: McpToolName | LocalWorkerTool,
  args: Record<string, unknown>,
  context: McpCallContext,
) {
  try {
    return await checkTool(options, name, args, context);
  } catch (error) {
    if (error instanceof SessionResourceAccessError && error.statusCode === 403) {
      auditMcp(options, context, "recordRefusal", { action: `mcp.${name}`, reason: error.code });
      Object.assign(error, { auditRecorded: true });
    }
    throw error;
  }
}

async function checkTool(
  options: McpHostOptions,
  name: McpToolName | LocalWorkerTool,
  args: Record<string, unknown>,
  context: McpCallContext,
) {
  if (!options.resolveOwnerAccess) return;
  if (context.callerSessionId && !context.systemCaller &&
      (await options.resolveSessionOwner?.(context.callerSessionId))?.summaryRun &&
      !summaryReadTools.has(name)) deny();
  const access = await options.cards.resolveAccess();
  if (!access.restricted) return;
  const policy = folderPolicy(access)!;
  const check = (folder: unknown, action: Action) => {
    if ((typeof folder !== "string" && folder !== null) || !policy.allows(folder, action)) deny();
  };
  const session = async (id: unknown, action: Action) => {
    if (typeof id !== "string") deny();
    const row = await options.cluster.readSession(id);
    if (!row) deny();
    if (row.summary_run === true) {
      if (action !== "view" || !row.agent_owner_user_id || row.agent_owner_user_id !== policy.userId) deny();
      return row;
    }
    check(row.folder_id, action);
    return row;
  };
  const turn = async (id: string, allowEditor = false) => {
    if (!options.sessions) deny();
    await requireTurn(
      access,
      (await options.sessions.repositoryProvider()).sessionReads,
      id,
      context.callerSessionId ?? undefined,
      allowEditor,
    );
  };
  const worktrees = async (action: "view" | "use") => {
    const callerId = context.callerSessionId ?? deny();
    if (args.worktree_id !== undefined && typeof args.worktree_id !== "string") deny();
    const repo = (await options.workerRepositories?.())?.worktrees ?? deny();
    const records = await repo.list({
      actorSessionId: callerId,
      nodeId: context.nodeId,
      worktreeId: args.worktree_id,
      repoId: typeof args.repo_id === "string" ? args.repo_id : undefined,
    });
    const allowed = records.filter(record =>
      typeof record.ownerFolderId === "string"
        ? policy.allows(record.ownerFolderId, action)
        : record.createdBySessionId === callerId,
    );
    if (args.worktree_id !== undefined && allowed.length === 0) deny();
    return allowed.map(record => String(record.id));
  };
  if (args.caller_session_id && args.caller_session_id !== context.callerSessionId) deny();
  if (args.folder_id !== undefined) check(args.folder_id, "view");
  if (name === "expand_session_turn" && !args.session_id) await session(context.callerSessionId, "view");
  if (args.session_id) await session(args.session_id, "view");
  if (args.target_session_id) await session(args.target_session_id, "view");
  if (Array.isArray(args.session_ids))
    for (const id of args.session_ids) await session(id, name === "move_sessions_to_folder" ? "manage" : "view");
  const documents = Array.isArray(args.document_ids)
    ? args.document_ids
    : args.document_id
      ? [args.document_id]
      : [];
  for (const id of documents) {
    const doc = await options.board.host.reads.getMarkdownDocument(String(id));
    if (!doc && name === "create_markdown_document") continue;
    check(
      doc?.folderId,
      name === "get_markdown_document" ? "view" : name === "update_markdown_document" ? "edit" : "manage",
    );
  }
  if (args.custom_view_id) {
    const view = await options.board.host.customViews.getCustomView(String(args.custom_view_id));
    check(view?.boardItem.folderId, name === "get_custom_view" ? "view" : "edit");
  }
  switch (name) {
    case "list_persistent_instructions":
      await session(args.session_id, "use");
      break;
    case "set_session_persistent":
      // A PAS uses its stored owner instead of the ordinary profile's grants.
      deny();
    case "request_session_generation_rollover":
    case "add_persistent_instruction":
    case "update_persistent_instruction": {
      const target = await session(args.session_id, "use");
      const reads = (await options.workerRepositories?.())?.sessionReads;
      if (!reads || typeof args.session_id !== "string") deny();
      const row = await reads.getSession(args.session_id, true);
      if (!row) deny();
      if ((row.access_user_id ?? row.created_by_user_id) !== policy.userId) check(target.folder_id, "edit");
      break;
    }
    case "create_agent_session": {
      const caller = await session(context.callerSessionId, "use");
      check(args.folder_id === undefined ? caller.folder_id : args.folder_id, "use");
      if (args.predecessor_session_id !== undefined) await session(args.predecessor_session_id, "view");
      if (args.worktree_id !== undefined) await worktrees("use");
      if (args.card_id !== undefined) {
        const service = await options.cards.cardServiceProvider?.();
        const card = typeof args.card_id === "string" && await service?.getCardAccessMeta(args.card_id);
        check(card ? card.folder_id : undefined, "use");
      }
      break;
    }
    case "register_attachment": {
      const target = (args.target_scope as { id?: unknown } | undefined)?.id;
      if (target === undefined) break;
      const service = await options.cards.cardServiceProvider?.();
      const card = typeof target === "string" && await service?.getCardAccessMeta(target);
      check(card ? card.folder_id : undefined, "use");
      break;
    }
    case "list_worktrees":
      return worktrees("view");
    case "create_worktree":
      await session(context.callerSessionId, "use");
      return worktrees("use");
    case "remove_worktree":
    case "delete_worktree_branch": {
      if (typeof args.worktree_id !== "string") deny();
      await worktrees("use");
      break;
    }
    case "ask_team":
    case "offer_knowledge":
    case "draft_answer":
      if (!context.callerSessionId || context.principal !== "internal") deny();
      await session(context.callerSessionId, "use");
      break;
    case "suggest_knowledge":
    case "librarian":
      // The handler checks the configured session and eligibility on every call.
      if (!context.callerSessionId || context.principal !== "internal") deny();
      break;
    case "ask_person":
      // The ask run intentionally lacks use access to the recipient's home.
      if (!context.callerSessionId || !await options.isAskRun?.(context.callerSessionId)) deny();
      break;
    case "invoke_summary_agent":
    case "ask_assistant":
    case "search_skills":
    case "load_skill":
    case "match_skill_catalogs":
    case "list_node_agents":
    case "list_node_model_presets":
    case "reply_to_external_request":
    case "list_external_llm_recipients":
    case "send_to_external_llm":
    case "close_request":
    case "get_delivery":
    case "list_deliveries":
    case "send_message_to_coordinator": {
      await session(context.callerSessionId, "use");
      if (name === "list_deliveries" && !args.open_requests &&
          (args.source_session_id ?? args.target_session_id) !== context.callerSessionId) deny();
      break;
    }
    case "send_message_to_session":
      return turn(String(args.target_session_id), true);
    case "set_session_name":
      await session(args.session_id, "edit");
      break;
    case "delete_session":
      await session(args.session_id, "manage");
      break;
    case "create_remote_agent_session": {
      const inherited = context.callerSessionId
        ? await options.cluster.readSession(context.callerSessionId)
        : null;
      check(args.folder_id === undefined ? (inherited?.folder_id ?? null) : args.folder_id, "use");
      if (args.card_id !== undefined) {
        const service = await options.cards.cardServiceProvider?.();
        const card = typeof args.card_id === "string" && await service?.getCardAccessMeta(args.card_id);
        check(card ? card.folder_id : undefined, "use");
      }
      break;
    }
    case "move_folder":
      check(args.parent_folder_id ?? null, "manage");
      check(args.folder_id, "manage");
      break;
    case "create_folder":
      check(args.parent_folder_id ?? null, "manage");
      break;
    case "delete_folder":
    case "archive_folder":
    case "unarchive_folder":
    case "move_sessions_to_folder":
    case "move_markdown_documents":
      check(args.folder_id ?? null, "manage");
      break;
    case "rename_folder":
    case "set_folder_status":
    case "set_folder_system_prompt":
    case "create_markdown_document":
    case "create_custom_view":
      check(args.folder_id, "edit");
      break;
    case "dispatch_work":
    case "run_card":
    case "list_card_notes": {
      if (args.card_id) {
        const service = await options.cards.cardServiceProvider!();
        const card = await service.getCardAccessMeta(String(args.card_id));
        check(card?.folder_id, name === "list_card_notes" ? "view" : "edit");
        if (card?.assignee_session_id && name !== "list_card_notes") await turn(card.assignee_session_id);
      } else if (name === "dispatch_work")
        check(
          args.folder_id ??
            (context.callerSessionId && (await options.cluster.readSession(context.callerSessionId))?.folder_id),
          "edit",
        );
      break;
    }
  }
}

export async function visibleSessionResults<T extends { session_id?: unknown }>(
  options: McpHostOptions,
  results: T[],
) {
  if (!options.resolveOwnerAccess) return results;
  const access = await options.cards.resolveAccess();
  if (!access.restricted) return results;
  const policy = folderPolicy(access);
  const allowed = new Set<string>();
  for (const id of new Set(results.map((row) => row.session_id))) {
    if (typeof id !== "string") continue;
    const session = await options.cluster.readSession(id);
    if (session && (session.summary_run === true
      ? !!session.agent_owner_user_id && session.agent_owner_user_id === policy?.userId
      : policy?.allows(session.folder_id ?? null, "view"))) allowed.add(id);
  }
  return results.filter((row) => typeof row.session_id === "string" && allowed.has(row.session_id));
}
