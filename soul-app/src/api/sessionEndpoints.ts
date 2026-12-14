import type { ApiRequestContext } from './clientCore';
import type {
  ClaudeRuntimeTaskOutputResponse,
  ClaudeRuntimeTasksResponse,
  ClaudeRuntimeDeleteScheduleResponse,
  ClaudeRuntimeSchedulesResponse,
  ClaudeRuntimeStopTaskResponse,
  ResumeAfterLimitScheduleView,
} from '../../../packages/soul-ui/src/lib/claude-runtime-actions';
import type {
  InterveneResponse,
  MessageContextItem,
  SessionEvent,
} from './types';
import type { MessagesResponse, ToolTraceResponse } from './historyTypes';
import { useAuthStore } from '../store/authStore';
import { decodeAuthJwt } from '../auth/jwt-payload';
import { buildSoulAppCallerInfo } from '../auth/caller-info';
import { appendAttachmentPathNotes } from '../../../packages/wire-schema/src/attachment_path_notes';
import { parseReviewAcknowledgeResponse } from './reviewAcknowledge';
import type { SessionWorkspaceResponse } from '../../../packages/wire-schema/src/session_workspace';

export interface CreateSessionRequest {
  /** 그대로 보내는 첫 지시문(오늘 카드 작성 경로). 후속 세션은 `initialInstruction`을 쓴다. */
  prompt?: string;
  /** 후속 세션의 사용자 지시(빈 값 허용). 서버가 설치 언어의 앞머리나 대기 문장을 붙인다. */
  initialInstruction?: string;
  folderId?: string;
  agentId?: string;
  nodeId?: string;
  modelPreset?: string;
  /**
   * Requested reasoning effort. Omit to let the node apply the selected preset's
   * advertised default. The node validates it against that preset.
   */
  reasoningEffort?: string;
  attachmentPaths?: string[];
  cardId?: string;
  pageAnchor?: { pageId: string; blockId: string; expectedVersion: number };
  predecessorSessionId?: string;
  extraContextItems?: Array<{ key: string; label?: string; content: unknown }>;
}

export interface CreateSessionResponse {
  agentSessionId?: string;
  [key: string]: unknown;
}

export interface SessionStoryTurnSummary {
  event_id: number;
  turn_number: number;
  content: string;
  turn_start_event_id: number | null;
  final_response_event_id: number | null;
  created_at: string;
  [key: string]: unknown;
}

export interface SessionStoryResponse {
  highlight: string | null;
  narrative: string | null;
  unfolded_turn_summaries: SessionStoryTurnSummary[];
  narrative_through_event_id: number | null;
  fold_count: number;
  updated_at: string | null;
  [key: string]: unknown;
}

export interface ResumeAfterLimitResponse {
  eligible: boolean;
  reason: string | null;
  resets_at: string | null;
  schedule: ResumeAfterLimitScheduleView | null;
}

export interface ScheduleResumeAfterLimitResponse {
  schedule_id: string;
  run_at: string;
  status: string;
  reused: boolean;
}

export interface SessionDeliveryFailure {
  input_id: string;
  reason: string | null;
  failed_at: string | null;
}

export function createSessionEndpoints({
  base,
  authFetch,
  readJson,
  requireOk,
  buildQuery,
}: ApiRequestContext) {
  return {
    getSessionWorkspace: (sessionId: string, signal?: AbortSignal): Promise<SessionWorkspaceResponse> =>
      authFetch(`${base}/api/sessions/${encodeURIComponent(sessionId)}/workspace`, signal ? { signal } : undefined)
        .then(response => readJson(response, 'getSessionWorkspace')),
    getSessionStory: async (
      sessionId: string,
    ): Promise<SessionStoryResponse | null> => {
      const response = await authFetch(
        `${base}/api/sessions/${encodeURIComponent(sessionId)}/story`,
      );
      if (response.status === 404) return null;
      return readJson<SessionStoryResponse>(response, 'getSessionStory');
    },

    /** 카드 #1524: 전달 장부에서 사람 발신이 실패로 닫힌 목록 (최신순, 최대 100). */
    getDeliveryFailures: (
      sessionId: string,
      signal?: AbortSignal,
    ): Promise<SessionDeliveryFailure[]> =>
      authFetch(
        `${base}/api/sessions/${encodeURIComponent(sessionId)}/delivery-failures`,
        signal ? { signal } : undefined,
      ).then((r) => readJson(r, 'getDeliveryFailures')),

    /** 검색 도착 카드가 펼칠 때 원문 한 건을 읽는다. 없거나 잘못된 id는 ApiHttpError로 알린다. */
    getSessionEvent: (
      sessionId: string,
      eventId: number,
      signal?: AbortSignal,
    ): Promise<SessionEvent> =>
      authFetch(
        `${base}/api/sessions/${encodeURIComponent(sessionId)}/events/${encodeURIComponent(String(eventId))}`,
        signal ? { signal } : undefined,
      ).then(async (response) => {
        const record = await readJson<{ id: number; event: SessionEvent }>(
          response,
          'getSessionEvent',
        );
        return record.event;
      }),

    // 세션 과거 메시지 페이지네이션 조회.
    getMessages: (
      sessionId: string,
      params?: { before?: string; limit?: number; signal?: AbortSignal },
    ): Promise<MessagesResponse> => {
      const { signal, ...queryParams } = params ?? {};
      const qs = buildQuery(queryParams);
      return authFetch(
        `${base}/api/sessions/${sessionId}/messages${qs ? `?${qs}` : ''}`,
        signal ? { signal } : undefined,
      ).then((r) => readJson(r, 'getMessages'));
    },

    // 기본 timeline은 비가시 이벤트를 제외하고, debugKinds가 있으면 서버가 고른 debug 이벤트를 더한다.
    getTimeline: (
      sessionId: string,
      params?: {
        before?: string;
        after?: string;
        around?: number;
        limit?: number;
        signal?: AbortSignal;
        eventTypes?: string[];
        debugKinds?: string[];
      },
    ): Promise<MessagesResponse> => {
      const { signal, eventTypes, debugKinds, ...queryParams } = params ?? {};
      const query = {
        ...queryParams,
        ...(eventTypes === undefined ? {} : { event_types: eventTypes.join(",") }),
      };
      const search = new URLSearchParams(buildQuery(query));
      debugKinds?.forEach((kind) => search.append('debug_kinds', kind));
      const qs = search.toString();
      return authFetch(
        `${base}/api/sessions/${sessionId}/timeline${qs ? `?${qs}` : ''}`,
        signal ? { signal } : undefined,
      ).then(async (r) => {
        if (r.status === 202) return r.json() as Promise<MessagesResponse>;
        return readJson<MessagesResponse>(r, 'getTimeline');
      });
    },

    getTimelineTrace: (
      sessionId: string,
      timelineId: string,
      params?: { signal?: AbortSignal },
    ): Promise<ToolTraceResponse> =>
      authFetch(
        `${base}/api/sessions/${sessionId}/timeline/${encodeURIComponent(timelineId)}/trace`,
        params?.signal ? { signal: params.signal } : undefined,
      ).then((r) => readJson(r, 'getTimelineTrace')),

    // caller_info는 client 내부에서 자동 조립한다.
    createSession: (body: CreateSessionRequest): Promise<CreateSessionResponse> => {
      const profile = decodeAuthJwt(useAuthStore.getState().jwt);
      const caller_info = buildSoulAppCallerInfo(profile);
      const prompt = body.prompt === undefined
        ? undefined
        : appendAttachmentPathNotes(body.prompt, body.attachmentPaths);
      return authFetch(`${base}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...body,
          prompt,
          ...(body.initialInstruction === undefined
            ? {}
            : { initial_instruction: appendAttachmentPathNotes(body.initialInstruction, body.attachmentPaths) }),
          caller_info,
          ...(body.predecessorSessionId
            ? { predecessor_session_id: body.predecessorSessionId }
            : {}),
          ...(body.modelPreset ? { model_preset: body.modelPreset } : {}),
          ...(body.extraContextItems?.length
            ? { extra_context_items: body.extraContextItems }
            : {}),
          initialInstruction: undefined,
          predecessorSessionId: undefined,
          modelPreset: undefined,
          extraContextItems: undefined,
        }),
      }).then((r) => readJson(r, 'createSession'));
    },

    renameSession: (sessionId: string, displayName: string | null): Promise<Response> =>
      authFetch(
        `${base}/api/sessions/${encodeURIComponent(sessionId)}/display-name`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ displayName }),
        },
      ).then(async (response) => {
        if (!response.ok) await readJson(response, 'renameSession');
        return response;
      }),

    deleteSession: (sessionId: string): Promise<Response> =>
      authFetch(`${base}/api/sessions/${encodeURIComponent(sessionId)}`, {
        method: 'DELETE',
      }).then(async (response) => {
        if (!response.ok) await readJson(response, 'deleteSession');
        return response;
      }),

    intervene: (
      sessionId: string,
      text: string,
      attachmentPaths?: string[],
      contextItems?: MessageContextItem[],
      deliveryId?: string,
    ): Promise<InterveneResponse> => {
      const profile = decodeAuthJwt(useAuthStore.getState().jwt);
      const caller_info = buildSoulAppCallerInfo(profile);
      const messageText = appendAttachmentPathNotes(text, attachmentPaths);
      return authFetch(`${base}/api/sessions/${sessionId}/intervene`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: messageText,
          user: 'soul-app',
          caller_info,
          ...(contextItems?.length ? { context_items: contextItems } : {}),
          ...(attachmentPaths && attachmentPaths.length > 0
            ? { attachmentPaths }
            : {}),
          ...(deliveryId ? { delivery_id: deliveryId, ack_mode: 'durable' } : {}),
        }),
      }).then((response) => readJson<InterveneResponse>(response, 'intervene'));
    },

    respond: (
      sessionId: string,
      requestId: string,
      answers: Record<string, string>,
    ): Promise<Response> =>
      authFetch(`${base}/api/sessions/${encodeURIComponent(sessionId)}/respond`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ request_id: requestId, answers }),
      }),

    approveTool: (
      sessionId: string,
      approvalId: string,
      body?: { message?: string; alwaysApprove?: boolean },
    ): Promise<Response> =>
      authFetch(
        `${base}/api/sessions/${encodeURIComponent(sessionId)}/tool-approvals/${encodeURIComponent(approvalId)}/approve`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body ?? {}),
        },
      ),

    rejectTool: (
      sessionId: string,
      approvalId: string,
      body?: { message?: string; alwaysReject?: boolean },
    ): Promise<Response> =>
      authFetch(
        `${base}/api/sessions/${encodeURIComponent(sessionId)}/tool-approvals/${encodeURIComponent(approvalId)}/reject`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body ?? {}),
        },
      ),

    interruptSession: async (sessionId: string): Promise<void> => {
      const response = await authFetch(
        `${base}/api/sessions/${encodeURIComponent(sessionId)}/interrupt`,
        { method: 'POST' },
      );
      await requireOk(response, 'interruptSession');
    },

    acknowledgeSessionReview: (sessionId: string) =>
      authFetch(
        `${base}/api/sessions/${encodeURIComponent(sessionId)}/review/acknowledge`,
        { method: 'POST', credentials: 'same-origin' },
      ).then(parseReviewAcknowledgeResponse),

    listClaudeBackgroundTasks: (
      sessionId: string,
    ): Promise<ClaudeRuntimeTasksResponse> =>
      authFetch(
        `${base}/api/sessions/${encodeURIComponent(sessionId)}/background-tasks`,
      ).then((r) => readJson(r, 'listClaudeBackgroundTasks')),

    getClaudeBackgroundTaskOutput: (
      sessionId: string,
      taskId: string,
    ): Promise<ClaudeRuntimeTaskOutputResponse> =>
      authFetch(
        `${base}/api/sessions/${encodeURIComponent(sessionId)}/background-tasks/${encodeURIComponent(taskId)}/output`,
      ).then((r) => readJson(r, 'getClaudeBackgroundTaskOutput')),

    stopClaudeBackgroundTask: (
      sessionId: string,
      taskId: string,
    ): Promise<ClaudeRuntimeStopTaskResponse> =>
      authFetch(
        `${base}/api/sessions/${encodeURIComponent(sessionId)}/background-tasks/${encodeURIComponent(taskId)}/stop`,
        { method: 'POST' },
      ).then((r) => readJson(r, 'stopClaudeBackgroundTask')),

    listClaudeSchedules: (
      sessionId: string,
    ): Promise<ClaudeRuntimeSchedulesResponse> =>
      authFetch(
        `${base}/api/sessions/${encodeURIComponent(sessionId)}/schedules`,
      ).then((r) => readJson(r, 'listClaudeSchedules')),

    deleteClaudeSchedule: (
      sessionId: string,
      scheduleId: string,
    ): Promise<ClaudeRuntimeDeleteScheduleResponse> =>
      authFetch(
        `${base}/api/sessions/${encodeURIComponent(sessionId)}/schedules/${encodeURIComponent(scheduleId)}`,
        { method: 'DELETE' },
      ).then((r) => readJson(r, 'deleteClaudeSchedule')),

    getResumeAfterLimit: (sessionId: string): Promise<ResumeAfterLimitResponse> =>
      authFetch(
        `${base}/api/sessions/${encodeURIComponent(sessionId)}/resume-after-limit`,
      ).then((r) => readJson<ResumeAfterLimitResponse>(r, 'getResumeAfterLimit')),

    scheduleResumeAfterLimit: (
      sessionId: string,
    ): Promise<ScheduleResumeAfterLimitResponse> =>
      authFetch(
        `${base}/api/sessions/${encodeURIComponent(sessionId)}/resume-after-limit`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        },
      ).then((r) => readJson<ScheduleResumeAfterLimitResponse>(r, 'scheduleResumeAfterLimit')),
  };
}
