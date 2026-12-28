import type { SessionCatalogProvider } from "../session/session_catalog_routes.js";
import {
  deleteSessionWithNode,
  type SessionDeleteTransport,
} from "../session/session_delete.js";
import type {
  InMemorySseReplayBroadcaster,
  SessionStreamEvent,
} from "../sse/replay_broadcaster.js";
import { broadcastCatalogSnapshot } from "./live_folder_mutation_broadcaster.js";
import { boardItemsDelta, type CatalogBoardItemsDelta } from "@soulstream/wire-schema/catalog";
import type { LiveFolderProvider } from "./live_folder_route_provider.js";

export function withSessionCatalogMutationBroadcasts(
  provider: SessionCatalogProvider,
  folderProvider: LiveFolderProvider,
  broadcaster: InMemorySseReplayBroadcaster<SessionStreamEvent>,
  sessionDeleteTransport: SessionDeleteTransport,
): SessionCatalogProvider {
  const broadcastSessions = async (sessionIds: readonly string[]) =>
    await broadcastTargetedSessionCatalogDelta(folderProvider, broadcaster, sessionIds);
  return {
    ...provider,
    async renameSession(sessionId, displayName, callerInfo) {
      await provider.requireRenameAllowed?.(sessionId);
      await provider.renameSession(sessionId, displayName, callerInfo);
      await broadcastSessions([sessionId]);
    },
    async moveSessionsToFolder(sessionIds, folderId, callerInfo, policy, actor, confirmAccessLoss) {
      const result = await provider.moveSessionsToFolder(sessionIds, folderId, callerInfo, policy, ...(confirmAccessLoss !== undefined ? [actor, confirmAccessLoss] : actor ? [actor] : []) as [typeof actor?, boolean?]);
      if (result?.didCommit !== false) await broadcastSessions(result?.sessionIds ?? sessionIds);
      return result;
    },
    async updateSessionCatalog(sessionId, update, callerInfo, policy, actor) {
      if (Object.hasOwn(update, "displayName")) await provider.requireRenameAllowed?.(sessionId);
      const result = await provider.updateSessionCatalog(sessionId, update, callerInfo, policy, ...(actor ? [actor] as const : []));
      if (result?.didCommit !== false) await broadcastSessions(result?.sessionIds ?? [sessionId]);
      return result;
    },
    async deleteSession(sessionId, callerInfo, actor) {
      const deletedBoardItemIds =
        await folderProvider.listBoardItemIdsForSessionDeletion(sessionId);
      const target = await provider.getSessionDeleteTarget(sessionId, actor);
      const outcome = await deleteSessionWithNode({
        sessionId,
        target,
        transport: sessionDeleteTransport,
        auditActor: actor,
        deleteDirectly: (id) => provider.deleteSession(id, callerInfo, ...(actor ? [actor] as const : [])),
      });
      if (outcome === "deleted") {
        await broadcastCatalogSnapshot(folderProvider, broadcaster, {
          sessionsDelta: { [sessionId]: null },
          boardItemsDelta: boardItemsDelta([], deletedBoardItemIds),
        });
      }
      return outcome;
    },
  };
}

/**
 * Builds the delta from the committed assignment owner instead of trusting a caller's target.
 * Both REST and Board/Yjs paths use this construction; each path owns exactly one invocation.
 */
export async function broadcastTargetedSessionCatalogDelta(
  folderProvider: Pick<LiveFolderProvider, "listFolders" | "listSessionAssignmentsByIds">,
  broadcaster: InMemorySseReplayBroadcaster<SessionStreamEvent>,
  sessionIds: readonly string[],
  boardItemsDelta: CatalogBoardItemsDelta = {},
): Promise<void> {
  const sessionsDelta = await folderProvider.listSessionAssignmentsByIds(sessionIds);
  await broadcastCatalogSnapshot(folderProvider, broadcaster, { sessionsDelta, boardItemsDelta });
}
