import { requireTurn } from "../session/turn_access.js";
import type { McpToolName } from "@soulstream/mcp-contract";
import { folderPolicy } from "../board/board_access.js";
import type { McpCallContext, McpHostOptions } from "./types.js";

function deny(): never {
  throw new Error("Folder access denied");
}

/** Resolve the principal again for every tool and reference lookup, including long-lived MCP connections. */
export async function ownerScope(options: McpHostOptions, context: McpCallContext) {
  if (!options.resolveOwnerAccess) return options;
  const email =
    context.principal === "external"
      ? context.ownedAgent?.ownerEmail
      : context.callerSessionId && (await options.resolveSessionOwner?.(context.callerSessionId))?.ownerEmail;
  const access = context.systemCaller
    ? { restricted: false, allowedFolderIds: [] }
    : email ? await options.resolveOwnerAccess(email) : deny();
  if (access.restricted && !folderPolicy(access)) deny();
  const resolveAccess = () => access;
  const cogito = options.sessions?.cogito;
  return {
    ...options,
    cards: { ...options.cards, resolveAccess },
    ...(options.sessions && { sessions: {
      ...options.sessions, resolveAccess,
      ...(cogito && { cogito: { ...cogito, accessProvider: {
        ...cogito.accessProvider,
        resolveAccess: () => access.restricted
          ? { restricted: true, allowedFolderIds: folderPolicy(access)!.visible }
          : { restricted: false },
      } } }),
    } }),
  };
}

type Action = "view" | "use" | "edit" | "manage";
export async function authorizeTool(
  options: McpHostOptions,
  name: McpToolName,
  args: Record<string, unknown>,
  context: McpCallContext,
) {
  if (!options.resolveOwnerAccess) return;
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
    check(row.folder_id, action);
    return row;
  };
  const turn = async (id: string) => {
    if (!options.sessions) deny();
    await requireTurn(
      access,
      (await options.sessions.repositoryProvider()).sessionReads,
      id,
      context.callerSessionId ?? undefined,
    );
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
      return turn(String(args.target_session_id));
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
    if (session && policy?.allows(session.folder_id ?? null, "view")) allowed.add(id);
  }
  return results.filter((row) => typeof row.session_id === "string" && allowed.has(row.session_id));
}
