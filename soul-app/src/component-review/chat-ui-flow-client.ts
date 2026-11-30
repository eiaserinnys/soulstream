import type { ApiClient } from '../api/client';
import { ApiHttpError } from '../api/clientCore';
import type { CardDto } from '../api/cardTypes';
import { liveDeletedCardId, liveDeletedCardRow, liveFixtureResponse } from '../../../packages/chat-ui/fixtures/live-documents';
import { useCardStore } from '../store/cardStore';
import { createPersistentFullscreenReviewApi } from './persistent-fullscreen-fixtures';
import { chatUiReviewHistory, chatUiReviewSession, chatUiReviewSessionId, chatUiReviewSseUrl } from './chat-ui-flow-fixtures';

/** API answers for sample=live: the shared live fixture, `state=loading` holds every read, `state=offline` fails node polls after the first. */
function liveReviewApi(params: URLSearchParams): Partial<ApiClient> {
  const attempts = new Map<string, number>();
  const answer = async (url: string) => {
    if (params.get('state') === 'loading') return new Promise<never>(() => {});
    const attempt = (attempts.get(url) ?? 0) + 1;
    attempts.set(url, attempt);
    const result = liveFixtureResponse(url, attempt, { now: Date.now(), nodesOffline: params.get('state') === 'offline' })!;
    if (result.status >= 400) throw new ApiHttpError(`[live review] HTTP ${result.status}`, result.status, JSON.stringify(result.body));
    return result.body as any;
  };
  return {
    listCards: async (folderId, options) => answer(`/api/cards?${new URLSearchParams(Object.entries({ folderId, ...options })
      .filter(([, value]) => value !== undefined).map(([key, value]): [string, string] => [key, String(value)]))}`),
    getCard: async id => {
      if (id === liveDeletedCardId) useCardStore.getState().putCard(liveDeletedCardRow(Date.now()) as CardDto);
      return answer(`/api/cards/${encodeURIComponent(id)}`);
    },
    getSessionsByIds: async ids => (await answer(`/api/sessions?${ids.map(id => `session_id=${encodeURIComponent(id)}`).join('&')}`)).sessions,
    listNodes: async () => answer('/api/nodes'),
  };
}

function languageReviewApi(): Partial<ApiClient> {
  return {
    getDeliveryFailures: async () => [{ input_id: 'lang-failed', reason: 'unconfirmed', failed_at: '2026-11-30T02:56:00Z' }],
    getSessionStory: async () => ({ highlight: 'Release notes were summarized.',
      narrative: 'The agent read the changes and prepared a short summary.', unfolded_turn_summaries: [],
      narrative_through_event_id: 502, fold_count: 1, updated_at: null }),
  } as Partial<ApiClient>;
}

export function createChatUiFlowReviewApi(search: string): ApiClient {
  const base = createPersistentFullscreenReviewApi(search);
  const params = new URLSearchParams(search);
  return {
    ...base,
    getSessionsByIds: async ids => ids.map(id => chatUiReviewSession(id)),
    getTimeline: async (_id, query) => {
      const history = chatUiReviewHistory(search).filter(event => !query?.before || event.id < Number(query.before));
      const visible = params.get('sample') === 'sse' ? history.filter(event => event.id !== 15) : history;
      const messages = visible.slice(0, query?.limit ?? 100);
      return { messages, next_cursor: visible.length > messages.length ? String(messages.at(-1)!.id) : null };
    },
    sessionEventsUrl: (id, lastId) => chatUiReviewSseUrl(id, search, lastId),
    getPersistentSession: async id => ({ session: {
      session_id: id, node_id: 'public-node', agent_id: 'public-agent', agent_name: 'Assistant',
      display_name: '채팅 UI', folder_id: null, persistent: params.get('presentation') === 'manuscript',
      settings: { default_model: { model_preset: null, reasoning_effort: null }, turn_usage_mode: 'collapsed' },
      runtime: { current_model: { model_preset: null, reasoning_effort: null, model: null }, pending: null },
    } }),
    listPersistentSessions: async () => ({ sessions: [{ session_id: chatUiReviewSessionId, node_id: 'public-node',
      display_name: '채팅 UI', agent_id: 'public-agent', agent_name: 'Assistant' }], total: 1 }),
    ...(params.get('sample') === 'live' ? liveReviewApi(params) : {}),
    ...(params.get('sample') === 'languages' ? languageReviewApi() : {}),
  } as ApiClient;
}
