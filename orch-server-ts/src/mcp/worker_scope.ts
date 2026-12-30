import { folderPolicy } from "../board/board_access.js";
import { SessionResourceAccessError } from "../session/session_resource_access.js";
import { authorizeTool, localWorkerTools } from "./owner_access.js";
import type { McpHostOptions } from "./types.js";
import type { SessionOwner } from "../session/session_owner.js";

function deny(): never {
  throw new SessionResourceAccessError("WORKER_ACCESS_DENIED", "Worker access denied", 403);
}

export async function workerScope(
  options: McpHostOptions,
  owner: SessionOwner | string,
  id: string,
  args: Record<string, unknown>,
  nodeId = "",
) {
  if (args.caller_session_id !== undefined && args.caller_session_id !== id)
    deny();
  const access = typeof owner === "string" ? await options.resolveOwnerAccess?.(owner)
    : owner.access ?? await options.resolveOwnerAccess?.(owner.ownerEmail);
  if (!access) deny();
  if (!access.restricted) return { admin: true };
  const policy = folderPolicy(access) ?? deny();
  const check = async (target: unknown, action: "view" | "use") => {
    if (typeof target !== "string") deny();
    const row = await options.cluster.readSession(target);
    if (row?.folder_id === undefined) deny();
    if (policy.allows(row.folder_id, action)) return;
    if (args.tool === undefined && await options.isAskRun?.(id)) return;
    deny();
  };
  const summaryRun = typeof owner !== "string" && owner.summaryRun === true;
  if (summaryRun && args.tool !== undefined) deny();
  if (!summaryRun) await check(id, "use");
  const cards = async () =>
    (await options.cards.cardServiceProvider?.()) ?? deny();
  if (args.tool === undefined) {
    const repositories = (await options.workerRepositories?.()) ?? deny();
    if (args.startup) {
      const bundle =
        await repositories.sessionReadComposites.getSessionStartBundle(
          id,
          15,
          policy.visible,
        );
      return {
        admin: false,
        bundle,
        visible: policy.visible,
        assigned: bundle.assignedCardContext,
      };
    }
    const [assigned, running] = await Promise.all([
      (await cards()).getAssignedCardContext(id, policy.visible),
      repositories.sessionReads.listRunningSessionsSummary({
        limit: 15,
        excludeSessionId: id,
        allowedFolderIds: policy.visible,
      }),
    ]);
    return { admin: false, visible: policy.visible, assigned, running };
  }
  const name = localWorkerTools.find(tool => tool === args.tool) ?? deny();
  const worktreeIds = await authorizeTool({
    ...options,
    audit: undefined,
    cards: { ...options.cards, resolveAccess: () => access },
  }, name, args, { principal: "internal", callerSessionId: id, nodeId });
  return { admin: false, ...(worktreeIds && { worktreeIds }) };
}
