import { ORCHESTRATION_DECISION_PURPOSE } from "@soulstream/wire-schema/card-orchestration";
import { isRecord } from "@soulstream/wire-schema/json-record";
import { isBoardFolderAllowed, normalizeBoardAccess } from "../board/board_access.js";
import type { FolderRecord } from "../folders/folder_route_access.js";
import type { DashboardUserRepository } from "../runtime/live_dashboard_access_provider.js";
export type CardOrchestrationAccessOptions = {
  resolveSessionOwner: import("../session/session_owner.js").SessionOwnerResolver;
  getSession(sessionId: string): Promise<Record<string, unknown> | null>;
  listFolders(): Promise<readonly (FolderRecord & { archived?: boolean })[]>;
  findUserByEmail: DashboardUserRepository["findUserByEmail"];
};
/** Only persisted server metadata participates; request actor/email fields never do. */
export function createCardOrchestrationAccess(
  options: CardOrchestrationAccessOptions,
) {
  return {
    resolveCaller: async (
      sessionId: string,
    ): Promise<{ ownerEmail: string | null; purpose: string | null } | null> => {
      const session = await options.getSession(sessionId);
      if (!session) return null;
      const metadata = session.metadata;
      const entries = Array.isArray(metadata) ? metadata.filter(isRecord) : [];
      const purpose = entries.some(
        (entry) => entry.type === ORCHESTRATION_DECISION_PURPOSE,
      )
        ? ORCHESTRATION_DECISION_PURPOSE
        : null;
      const owner = await options.resolveSessionOwner(sessionId);
      return { ownerEmail: owner?.ownerEmail ?? null, purpose };
    },
    validateFolder: async (
      id: string,
      ownerEmail: string,
    ): Promise<boolean> => {
      const [folders, user] = await Promise.all([
        options.listFolders(),
        options.findUserByEmail(ownerEmail),
      ]);
      const folder = folders.find((folder) => folder.id === id);
      if (!folder || folder.archived === true || !user) return false;
      const access = normalizeBoardAccess(
        user.isAdmin || user.allowedFolderIds.length === 0
          ? { restricted: false }
          : { restricted: true, allowedFolderIds: user.allowedFolderIds },
      );
      return isBoardFolderAllowed(access, folders, id);
    },
  };
}
