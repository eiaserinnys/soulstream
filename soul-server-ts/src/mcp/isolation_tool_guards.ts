import { isCallerChainRecipient, MESSAGE_RECIPIENT_DENIED } from "@soulstream/mcp-contract";
import type { IsolationToolGuard } from "../security/session_isolation_contract.js";
import type { McpRuntime } from "./runtime.js";

/**
 * restricted principal의 guarded/inherit 도구 실행 전 조건(§4 guard 계약).
 *
 * guard는 handler보다 먼저 실행되며, 실패하면 handler는 호출되지 않는다.
 * 관계 판정은 DB의 structural caller_session_id만 쓴다. display/header/인자
 * 주장은 근거가 아니다.
 */

export interface IsolationGuardContext {
  runtime: McpRuntime;
  principal: { tier: "restricted"; sessionId: string };
}

export type IsolationGuardDecision =
  | { ok: true; args: Record<string, unknown> }
  | { ok: false; message: string };

export async function runIsolationToolGuard(
  guard: IsolationToolGuard,
  args: Record<string, unknown>,
  context: IsolationGuardContext,
): Promise<IsolationGuardDecision> {
  switch (guard) {
    case "create-local-session":
      return {
        ok: true,
        args: { ...args, caller_session_id: context.principal.sessionId },
      };
    case "draft-card":
      return rejectFlags(args, ["run", "queue"], "draft-card");
    case "card-status":
      return rejectStatuses(args, ["queued", "running"], "card-status");
    case "worktree-create":
      return guardWorktreeCreate(args);
    case "owned-worktree":
      return await guardOwnedWorktree(args, context);
    case "message-recipient":
      return await guardMessageRecipient(args, context);
  }
}

function rejectFlags(
  args: Record<string, unknown>,
  flags: readonly string[],
  guard: string,
): IsolationGuardDecision {
  if (flags.some((flag) => args[flag] === true)) {
    return { ok: false, message: `MCP_POLICY_DENIED: ${guard}` };
  }
  return { ok: true, args };
}

function rejectStatuses(
  args: Record<string, unknown>,
  statuses: readonly string[],
  guard: string,
): IsolationGuardDecision {
  if (statuses.includes(args.status as string)) {
    return { ok: false, message: `MCP_POLICY_DENIED: ${guard}` };
  }
  return { ok: true, args };
}

function guardWorktreeCreate(args: Record<string, unknown>): IsolationGuardDecision {
  if (args.mode === "adopt" || args.adopt_path !== undefined) {
    return { ok: false, message: "MCP_POLICY_DENIED: worktree-create" };
  }
  if (args.setup === "shared_dependencies" || args.require_setup === true) {
    return { ok: false, message: "MCP_POLICY_DENIED: worktree-create" };
  }
  return {
    ok: true,
    args: { ...args, setup: "none", require_setup: false },
  };
}

async function guardOwnedWorktree(
  args: Record<string, unknown>,
  context: IsolationGuardContext,
): Promise<IsolationGuardDecision> {
  const worktreeId = args.worktree_id;
  if (typeof worktreeId !== "string" || worktreeId.length === 0) {
    return { ok: false, message: "MCP_POLICY_DENIED: owned-worktree" };
  }
  const service = context.runtime.worktreeService;
  if (!service) return { ok: false, message: "MCP_POLICY_DENIED: owned-worktree" };
  try {
    const removable = await service.canRemoveWorktree(context.principal.sessionId, worktreeId);
    if (!removable) return { ok: false, message: "MCP_POLICY_DENIED: owned-worktree" };
  } catch {
    return { ok: false, message: "MCP_POLICY_DENIED: owned-worktree" };
  }
  return { ok: true, args };
}

async function guardMessageRecipient(
  args: Record<string, unknown>,
  context: IsolationGuardContext,
): Promise<IsolationGuardDecision> {
  const recipient = args.target_session_id;
  if (typeof recipient !== "string" || recipient.length === 0) {
    return { ok: false, message: MESSAGE_RECIPIENT_DENIED };
  }
  // Ledger-enabled sends inherit their recipient check from orchestrator admission.
  if (context.runtime.taskManager?.getDeliveryConsumptionRecorder?.()
    || await isCallerChainRecipient(id => context.runtime.db.getSessionCallerChain(id), context.principal.sessionId, recipient)) {
    return { ok: true, args };
  }
  return { ok: false, message: MESSAGE_RECIPIENT_DENIED };
}
