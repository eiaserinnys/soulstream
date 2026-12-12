import { isInputResponseAlreadyHandled } from './action-failure';
import { toastActionFailure } from './action-failure-toast';
import { useDashboardStore } from '../stores/dashboard-store';
import type { InputRequestNodeDef } from '../shared/types';

/** 사용자가 누른 동작의 제출 결과. 성공·이미 처리됨·실패를 구분한다. */
export type ActionSubmitResult =
  | { sent: true }
  /** 이미 처리된 요청이라 보낼 필요가 없다. 사용자에게 실패를 알리지 않는다. */
  | { sent: false; reason: "already_resolved" }
  /** 전송 자체가 실패했다. 사용자에게 이유를 알린다. */
  | { sent: false; reason: "failed"; status?: number; body?: string };

/** 도구 승인 제출 결과. 기존 이름을 유지한다. */
export type ToolApprovalResult = ActionSubmitResult;

/** 입력 요청 응답 제출 결과. */
export type InputResponseResult = ActionSubmitResult;

export async function submitInputResponse(
  sessionId: string,
  requestId: string,
  nodeId: string,
  question: string,
  answer: string
): Promise<InputResponseResult> {
  const node = useDashboardStore.getState().processingCtx?.nodeMap?.get(nodeId);
  if (node?.type === "input_request" && (node as InputRequestNodeDef).responded) {
    return { sent: false, reason: "already_resolved" };
  }
  const reopen = foldInputRequest(sessionId, requestId, nodeId);
  const result = await sendInputResponse(sessionId, requestId, nodeId, question, answer);
  if (!result.sent && result.reason === "failed") {
    reopen();
    toastActionFailure((t) => t("shared.chat.inputSendFailed"));
  }
  return result;
}

function foldInputRequest(sessionId: string, requestId: string, nodeId: string): () => void {
  const state = useDashboardStore.getState();
  const found = state.processingCtx?.nodeMap?.get(nodeId);
  const node = found?.type === "input_request" ? found as InputRequestNodeDef : undefined;
  const summary = state.activeSessionSummary?.agentSessionId === sessionId ? state.activeSessionSummary : undefined;
  const attention = summary?.pendingAttentions?.find((item) => item.requestId === requestId);
  const apply = (responded: boolean) => {
    if (node) node.responded = responded;
    useDashboardStore.setState((current) => {
      const active = current.activeSessionSummary;
      const treeVersion = current.treeVersion + 1;
      if (!attention || active?.agentSessionId !== sessionId) return { treeVersion };
      const others = (active.pendingAttentions ?? []).filter((item) => item.requestId !== requestId);
      return {
        treeVersion,
        activeSessionSummary: { ...active, pendingAttentions: responded ? others : [...others, attention] },
      };
    });
  };
  apply(true);
  return () => apply(false);
}

async function sendInputResponse(
  sessionId: string,
  requestId: string,
  nodeId: string,
  question: string,
  answer: string
): Promise<InputResponseResult> {
  try {
    const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/respond`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ request_id: requestId, answers: { [question]: answer } }),
    });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      console.error('AskUserQuestion response submission failed', {
        sessionId,
        nodeId,
        status: response.status,
      });
      if (isInputResponseAlreadyHandled({ status: response.status, body })) {
        return { sent: false, reason: "already_resolved" };
      }
      return { sent: false, reason: "failed", status: response.status, body };
    }
    return { sent: true };
  } catch (error) {
    console.error('AskUserQuestion response submission failed', {
      sessionId,
      nodeId,
      error,
    });
    return { sent: false, reason: "failed" };
  }
}

export async function submitToolApproval(
  sessionId: string,
  approvalId: string,
  nodeId: string,
  decision: "approved" | "rejected",
  message?: string,
): Promise<ToolApprovalResult> {
  try {
    const node = useDashboardStore.getState().processingCtx?.nodeMap?.get(nodeId);
    if (node?.type === "tool_approval" && (node as any).resolved) {
      return { sent: false, reason: "already_resolved" };
    }
    const action = decision === "approved" ? "approve" : "reject";
    const response = await fetch(
      `/api/sessions/${encodeURIComponent(sessionId)}/tool-approvals/${encodeURIComponent(approvalId)}/${action}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(message ? { message } : {}),
      },
    );
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      console.error("Tool approval submission failed", {
        sessionId,
        nodeId,
        status: response.status,
      });
      return { sent: false, reason: "failed", status: response.status, body };
    }
    return { sent: true };
  } catch (error) {
    console.error("Tool approval submission failed", {
      sessionId,
      nodeId,
      error,
    });
    return { sent: false, reason: "failed" };
  }
}
