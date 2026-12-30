import type { CardControlPlaneService } from "./card_control_plane_service.js";
import type { CardRow } from "./control_plane/card_types.js";
import type { WorkFailure } from "../automation/work_failure.js";

export function isAssigneeError(session: Readonly<Record<string, unknown>>): boolean {
  const eventId = Number(session.termination_event_id);
  return session.status === "error" && session.termination_reason !== "limit_hit" && session.termination_reason !== "killed"
    && Number.isSafeInteger(eventId) && eventId > 0;
}

export function isRecoverableAssigneeInterruption(session: Readonly<Record<string, unknown>>): boolean {
  if (session.termination_reason === "killed") {
    if (session.status === "interrupted") {
      return ["shutdown", "startup_reconciliation", "node_disconnect", "node_disconnect_timeout"]
        .includes(String(session.termination_detail));
    }
    return session.status === "error" && session.termination_detail === "node_disconnect_timeout";
  }
  return isAssigneeError(session) && session.termination_reason === "error_aborted"
    && ["Cannot call write after a stream was destroyed", "runner process exited before execution completed"]
      .includes(String(session.termination_detail));
}

export async function blockAssigneeError(
  cards: CardControlPlaneService, card: CardRow, session: Readonly<Record<string, unknown>>,
  warn: (message: string) => void, reason?: string, workFailure?: WorkFailure | null,
): Promise<void> {
  const detail = typeof session.termination_detail === "string" && session.termination_detail
    ? `: ${session.termination_detail.slice(0, 200)}` : "";
  const auth = Boolean(card.assignee_session_id) && session.termination_reason === "auth_required";
  const blockedDetail = auth ? "제공업체 로그인이 만료되었습니다. 다시 로그인하면 자동으로 이어집니다." : reason ?? `담당 세션이 오류로 끝났습니다(${session.termination_reason ?? null})${detail}`;
  try {
    await cards.setCardStatus({ actorKind: "system", actorSessionId: null, cardId: card.id, status: "blocked",
      blockedKind: "no_report", blockedDetail, expectedVersion: card.version, ...(workFailure ? { workFailure } : {}) });
  } catch (error) {
    warn(`card ${card.id} assignee error block skipped: ${String(error)}`);
    return;
  }
  try {
    await cards.updateCardNow({ actorKind: "system", actorSessionId: null, cardId: card.id,
      now: auth ? "제공업체 로그인을 기다리고 있습니다" : "담당 세션이 오류로 끝나 멈췄습니다", turn: "outside", system: { code: auth ? "authWait" : "assigneeError" } });
  } catch (error) { warn(`card ${card.id} assignee error board reason failed: ${String(error)}`); }
}
