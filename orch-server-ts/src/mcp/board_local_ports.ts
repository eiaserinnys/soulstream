import { summaryViewer } from "../session/session_resource_access.js";
import { mcpOAuthAuditActor } from "../audit/board_audit_actor.js";
import { MoveAccessLossError } from "../board/move_access_loss.js";
import {folderPolicy} from "../board/board_access.js";
import { executeFolderHostOperation } from "../folders/folder_control_plane_host_route.js";
import { describeFolderOperationError } from "../folders/folder_workspace_routes.js";
import type { McpCallContext, McpHostOptions } from "./types.js";
import type { BoardMcpMutationPort, BoardMcpStore } from "./board_catalog_types.js";

const wire = <T>(value: T): T => JSON.parse(JSON.stringify(value ?? null)) as T;

export function createBoardLocalPorts(options: McpHostOptions, context: McpCallContext) {
  async function folder<T>(operation: string, input: Record<string, unknown>): Promise<T> {
    const body = Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`), value]));
    try {
      return wire(await executeFolderHostOperation(options.folders, operation, wire(body), context.oauthPerson)) as T;
    } catch (error) {
      if (error instanceof MoveAccessLossError) throw error;
      const failure = describeFolderOperationError(error);
      throw Object.assign(new Error(`folder host ${operation} failed: ${failure.message}`), { statusCode: failure.status });
    }
  }

  async function folderRead<T>(operation: string, read: () => Promise<T>): Promise<T> {
    try {
      return await read();
    } catch (error) {
      const failure = describeFolderOperationError(error);
      throw Object.assign(new Error(`folder host ${operation} failed: ${failure.message}`), { statusCode: failure.status });
    }
  }

  const host = options.board.host;
  const oauthActor = context.oauthPerson && mcpOAuthAuditActor(context.oauthPerson);
  const auditActor = oauthActor ?? { actorKind: "agent" as const, actorSessionId: context.callerSessionId };

  const scope=async()=>{
    const access=await options.cards.resolveAccess();
    return access.restricted ? folderPolicy(access) : undefined;
  };
  const store: BoardMcpStore = {
    getAllFolders: () => folderRead("get_all", async () => {
      const policy=await scope();
      return (await (await options.folders.serviceProvider()).getAllFolders()).filter(f=>!policy||policy.allows(f.id,"view"));
    }),
    getFolderById: async folderId => {
      if((await scope())?.allows(folderId,"view")===false)return null;
      try {
        return await folderRead("get_folder", async () =>
          await (await options.folders.serviceProvider()).getFolderById(folderId));
      } catch (error) {
        if ((error as { statusCode?: number }).statusCode === 404) return null;
        throw error;
      }
    },
    getSessionAssignmentsByIds: sessionIds => folderRead("get_session_assignments", async () =>
      await (await options.folders.serviceProvider()).getSessionAssignmentsByIds(sessionIds)),
    getSession: async id => wire(await options.board.getSession(id)),
    listFolderItems: async params => {
      const access = await options.cards.resolveAccess();
      return host.reads.listFolderItems(params, access.restricted ? folderPolicy(access)?.visible : undefined, summaryViewer(access));
    },
    getBoardItemsByFolder: async folderId => host.reads.getBoardItemsByFolder(folderId, summaryViewer(await options.cards.resolveAccess())),
    getBoardItemById: async boardItemId => host.reads.getBoardItemById(boardItemId, summaryViewer(await options.cards.resolveAccess())),
    getPrimarySessionBoardItem: async sessionId => host.reads.getPrimarySessionBoardItem(sessionId, summaryViewer(await options.cards.resolveAccess())),
    getMarkdownDocument: documentId => host.reads.getMarkdownDocument(documentId),
    getMarkdownDocumentBoardItem: documentId => host.reads.getMarkdownDocumentBoardItem(documentId),
  };

  const mutations: BoardMcpMutationPort = {
    async moveSessionsToFolder(sessionIds, folderId, confirmAccessLoss) {
      let policy;
      if (options.board.resolveMoveAccess) {
        const owner = (context.oauthPerson && { ownerEmail: context.oauthPerson.email }) ?? context.ownedAgent ?? (context.callerSessionId
          ? await options.resolveSessionOwner?.(context.callerSessionId) : null);
        const access = owner && "team" in owner && owner.team ? owner.access
          : owner?.ownerEmail ? await options.board.resolveMoveAccess(owner.ownerEmail) : null;
        if (!access) throw new Error("Folder access denied");
        if (access.restricted) {
          policy = folderPolicy(access);
          if (!policy) throw new Error("Folder access denied");
        }
      } else {
        policy = await scope();
      }
      return host.sessions.moveSessionsToFolder(sessionIds, folderId, policy, auditActor, ...(confirmAccessLoss === undefined ? [] as const : [confirmAccessLoss] as const));
    },
    createMarkdownDocument: input => host.documents.create(context.oauthPerson ? { ...input, createdByUserId: context.oauthPerson.userId, auditActor } : input),
    updateMarkdownDocument: (documentId, fields) => host.documents.update(documentId, fields, auditActor),
    deleteMarkdownDocument: documentId => host.documents.delete(documentId, auditActor),
    getCustomView: id => host.customViews.getCustomView(id),
    listCustomViews: params => host.customViews.listCustomViews(params),
    createCustomViewRecord: input => host.customViews.createCustomViewRecord(input),
    patchCustomViewRecord: input => host.customViews.patchCustomViewRecord(input),
    upsertCustomViewBoardItem: input => host.upsertCustomViewBoardItem(input, oauthActor),
    removeBoardItem: (folderId, boardItemId) => host.removeBoardItem(folderId, boardItemId, auditActor),
  };

  return { store, mutations, folders: {
    renameFolder: (input: Record<string, unknown>) => folder("rename_folder", input),
    setFolderArchived: ({ archived, ...input }: Record<string, unknown>) => folder(archived ? "archive_folder" : "unarchive_folder", input),
  } };
}
