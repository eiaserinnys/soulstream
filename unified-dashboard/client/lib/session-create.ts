import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import {
  useDashboardStore,
  type CreateSessionRequest,
  type CreateSessionResponse,
  type SessionSummary,
} from "@seosoyoung/soul-ui";

import {
  applySessionCreated,
  shouldApplySessionCreatedToCache,
  type SessionPage,
} from "../../../packages/soul-ui/src/hooks/session-stream-helpers";

import { HttpResponseError } from "./http-response-error";

export const OPTIMISTIC_SESSION_ID_PREFIX = "optimistic:";

export interface SessionAgentMetadata {
  id?: string | null;
  name?: string | null;
  portraitUrl?: string | null;
  backend?: string | null;
}

export type AddOptimisticSession = (
  queryClient: QueryClient,
  agentSessionId: string,
  prompt: string,
  folderId?: string | null,
  nodeId?: string,
  agentId?: string | null,
  agentName?: string | null,
  agentPortraitUrl?: string | null,
  backend?: string | null,
  boardPosition?: { x: number; y: number } | null,
) => void;

export interface CreateDashboardSessionInput {
  queryClient: QueryClient;
  addOptimisticSession: AddOptimisticSession;
  prompt?: string;
  initialInstruction?: string;
  attachmentPaths?: string[];
  folderId?: string | null;
  nodeId?: string;
  agentId?: string | null;
  agent?: SessionAgentMetadata | null;
  modelPreset?: string | null;
  reasoningEffort?: string | null;
  oauthProfileName?: string | null;
  sourceSessionId?: string | null;
  cardId?: string | null;
  boardPosition?: { x: number; y: number } | null;
  agentSessionId?: string;
  pageAnchor?: { pageId: string; blockId: string; expectedVersion: number };
  predecessorSessionId?: string | null;
  contextItems?: Array<{ key: string; label?: string; content: unknown }>;
}

export async function createDashboardSession(
  input: CreateDashboardSessionInput,
): Promise<CreateSessionResponse> {
  if (input.prompt === undefined && input.initialInstruction === undefined) {
    throw new Error("prompt or initialInstruction is required");
  }
  const payload: CreateSessionRequest & { predecessor_session_id?: string } = {
    ...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
    ...(input.initialInstruction !== undefined
      ? { initial_instruction: input.initialInstruction }
      : {}),
    ...(input.agentSessionId ? { agentSessionId: input.agentSessionId } : {}),
    ...(input.pageAnchor ? { pageAnchor: input.pageAnchor } : {}),
    ...(input.predecessorSessionId ? { predecessor_session_id: input.predecessorSessionId } : {}),
    ...(input.contextItems?.length ? { extra_context_items: input.contextItems } : {}),
    ...(input.nodeId ? { nodeId: input.nodeId } : {}),
    ...(input.attachmentPaths?.length ? { attachmentPaths: input.attachmentPaths } : {}),
    ...(input.folderId !== undefined ? { folderId: input.folderId } : {}),
    ...(input.sourceSessionId ? { sourceSessionId: input.sourceSessionId } : {}),
    ...(input.cardId !== undefined
      ? { cardId: input.cardId }
      : {}),
    ...(input.agentId ? { profile: input.agentId } : {}),
    ...(input.modelPreset ? { model_preset: input.modelPreset } : {}),
    ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
    ...(input.oauthProfileName ? { oauth_profile_name: input.oauthProfileName } : {}),
  };

  const removePendingRow = addPendingSessionRow(input);
  let result: CreateSessionResponse;
  try {
    result = await requestSession(payload);
  } finally {
    removePendingRow();
  }

  const optimisticPrompt = result.prompt ?? input.prompt;
  if (optimisticPrompt === undefined) {
    throw new Error("Server response is missing the assembled prompt");
  }

  input.addOptimisticSession(
    input.queryClient,
    result.agentSessionId,
    optimisticPrompt,
    input.folderId ?? null,
    result.nodeId ?? input.nodeId,
    input.agentId || null,
    input.agent?.name ?? null,
    input.agent?.portraitUrl ?? null,
    input.agent?.backend ?? null,
    input.boardPosition ?? null,
  );

  return result;
}

async function requestSession(payload: CreateSessionRequest): Promise<CreateSessionResponse> {
  const response = await fetch("/api/sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    throw new HttpResponseError(await readSessionCreateError(response), response.status);
  }

  try {
    return await response.json() as CreateSessionResponse;
  } catch {
    throw new Error("Server returned an invalid response");
  }
}

function addPendingSessionRow(input: CreateDashboardSessionInput): () => void {
  const row: SessionSummary = {
    agentSessionId: `${OPTIMISTIC_SESSION_ID_PREFIX}${crypto.randomUUID()}`,
    status: "running",
    eventCount: 0,
    createdAt: new Date().toISOString(),
    sessionType: "claude",
    prompt: input.prompt ?? input.initialInstruction,
    lastEventId: 0,
    lastReadEventId: 0,
    ...(input.nodeId ? { nodeId: input.nodeId } : {}),
    ...(input.agentId ? { agentId: input.agentId } : {}),
    ...(input.agent?.name ? { agentName: input.agent.name } : {}),
    ...(input.agent?.portraitUrl ? { agentPortraitUrl: input.agent.portraitUrl } : {}),
  };
  const catalog = useDashboardStore.getState().catalog;
  input.queryClient.setQueriesData<InfiniteData<SessionPage>>({
    queryKey: ["sessions"],
    exact: false,
    predicate: (query) => shouldApplySessionCreatedToCache(
      query.queryKey, row.sessionType, input.folderId ?? null, catalog, row.agentSessionId,
    ),
  }, (current) => current && applySessionCreated(current, row));
  return () => {
    input.queryClient.setQueriesData<InfiniteData<SessionPage>>(
      { queryKey: ["sessions"], exact: false },
      (current) => current && removeRow(current, row.agentSessionId),
    );
  };
}

function removeRow(data: InfiniteData<SessionPage>, sessionId: string): InfiniteData<SessionPage> {
  const holds = (page: SessionPage) => page.sessions.some((session) => session.agentSessionId === sessionId);
  if (!data.pages.some(holds)) return data;
  return {
    ...data,
    pages: data.pages.map((page) => holds(page) ? {
      ...page,
      sessions: page.sessions.filter((session) => session.agentSessionId !== sessionId),
      total: page.total - 1,
    } : page),
  };
}

async function readSessionCreateError(response: Response): Promise<string> {
  let errorMessage = `HTTP ${response.status}`;
  try {
    const body = await response.json();
    if (typeof body?.detail === "string") return body.detail;
    if (typeof body?.error?.message === "string") return body.error.message;
    if (typeof body?.error === "string") return body.error;
  } catch {
    errorMessage = `Server error (${response.status})`;
  }
  return errorMessage;
}
