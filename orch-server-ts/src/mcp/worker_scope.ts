import { folderPolicy } from "../board/board_access.js";
import type { McpHostOptions } from "./types.js";

function deny(): never {
  throw new Error("Worker access denied");
}

export async function workerScope(
  options: McpHostOptions,
  email: string,
  id: string,
  args: Record<string, unknown>,
) {
  if (args.caller_session_id !== undefined && args.caller_session_id !== id)
    deny();
  const access = await options.resolveOwnerAccess?.(email);
  if (!access) deny();
  if (!access.restricted) return { admin: true };
  const policy = folderPolicy(access) ?? deny();
  const check = async (target: unknown, action: "view" | "use") => {
    if (typeof target !== "string") deny();
    const row = await options.cluster.readSession(target);
    if (row?.folder_id === undefined || !policy.allows(row.folder_id, action))
      deny();
  };
  await check(id, "use");
  const cards = async () =>
    (await options.cards.cardServiceProvider?.()) ?? deny();
  if (!args.tool) {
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
  if (
    typeof args.tool !== "string" ||
    args.tool.includes("worktree") ||
    args.worktree_id !== undefined
  )
    deny();
  if (
    args.folder_id !== undefined &&
    (typeof args.folder_id !== "string" ||
      !policy.allows(args.folder_id, "use"))
  )
    deny();
  if (args.session_id !== undefined) await check(args.session_id, "use");
  if (args.target_session_id !== undefined)
    await check(args.target_session_id, "use");
  if (args.predecessor_session_id !== undefined)
    await check(args.predecessor_session_id, "view");
  for (const target of [
    args.card_id,
    (args.target_scope as { id?: unknown } | undefined)?.id,
  ]) {
    if (target === undefined) continue;
    if (typeof target !== "string") deny();
    const meta = await (await cards()).getCardAccessMeta(target);
    if (!meta || !policy.allows(meta.folder_id, "use")) deny();
  }
  return { admin: false };
}
