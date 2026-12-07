import { card2163Detail, card2163Progress } from './card2163-fixture';
import type { ApiClient } from '../api/client';
import type { CardDto } from '../api/cardTypes';
import type { Session } from '../api/types';
import type { UsageSummaryNode, UsageSummaryProvider, UsageSummarySnapshot } from '../../../packages/soul-ui/src/lib/usage-summary';
import { nativeSettingsReviewApi } from './native-settings-fixtures';
import { createPersistentReviewApi, persistentReviewCards } from './persistent-review-fixtures';
import { dialogueImageUrl } from './dialogue-fixtures';
import { dialogueMessages, reviewSessionEventsUrl } from './chat-fixtures';
import { longNoticeInputEventsUrl, longNoticeInputHistory, noticeInputEventsUrl, noticeInputHistory } from './notice-input-fixtures';

const reviewUsageResetAt = Math.floor(Date.now() / 1000) + 4 * 24 * 60 * 60 + 2 * 60 * 60;
const reviewUsageProvider = (weeklyRemainingPercent: number, quotas: UsageSummaryProvider['quotas'] = [], weeklyResetAt: number | null = reviewUsageResetAt): UsageSummaryProvider => ({
  status: 'auto', weeklyRemainingPercent, weeklyResetAt,
  shortRemainingPercent: null, shortResetAt: null, quotas,
});
const reviewUsageNode = (nodeId: string, providers: UsageSummaryNode['providers']): UsageSummaryNode => ({
  nodeId, fetchedAt: '2026-10-13T08:00:00.000Z', stale: false, staleSince: null, providers,
});
export const persistentWeeklyUsageReviewSummary: UsageSummarySnapshot = {
  generatedAt: '2026-10-13T08:00:00.000Z',
  collectedAt: null,
  nodes: [
    reviewUsageNode('node-a', {
      claude: reviewUsageProvider(73, [{ id: 'claude:weekly_scoped:model-a', label: 'Model A', window: '7d', model: 'Model A', remainingPercent: 41, resetAt: reviewUsageResetAt }]),
      codex: reviewUsageProvider(18),
      antigravity: reviewUsageProvider(96),
      opencode_go: null,
    }),
    reviewUsageNode('node-b', { claude: reviewUsageProvider(66), codex: reviewUsageProvider(42), antigravity: null, opencode_go: null }),
    reviewUsageNode('node-c', { claude: null, codex: null, antigravity: null, opencode_go: null }),
    reviewUsageNode('node-three', { claude: reviewUsageProvider(73, [{ id: 'claude:weekly_scoped:model-a', label: 'Model A', window: '7d', model: 'Model A', remainingPercent: 41, resetAt: reviewUsageResetAt }]), codex: reviewUsageProvider(18), antigravity: null, opencode_go: null }),
    reviewUsageNode('node-worst', {
      claude: reviewUsageProvider(4, [{ id: 'claude:weekly_scoped:model-long', label: 'Model A with a very long scoped weekly quota label', window: '7d', model: 'Model A', remainingPercent: 15, resetAt: reviewUsageResetAt - 4 * 24 * 60 * 60 + 60 * 60 }]),
      codex: reviewUsageProvider(50, [], null),
      antigravity: reviewUsageProvider(28, [], reviewUsageResetAt - 0.5 * 24 * 60 * 60),
      opencode_go: null,
    }),
    reviewUsageNode('node-one', { claude: reviewUsageProvider(73), codex: null, antigravity: null, opencode_go: null }),
  ],
};

const usageReviewTaskGroups = [
  ['running', 201],
  ['review', 202],
  ['queued', 203],
  ['blocked', 204],
] as const;

function createUsageReviewCards(cards: CardDto[]): CardDto[] {
  return usageReviewTaskGroups.flatMap(([status, firstNumber]) => {
    const template = cards.find(card => card.status === status);
    if (!template) return [];
    return Array.from({ length: 6 }, (_, index) => {
      const number = firstNumber + index * 4;
      const position = String(index).padStart(4, '0');
      return { ...template, id: `public-pas-usage-${status}-${index + 1}`, number,
        title: `모의 작업 ${index + 1}`, positionKey: position, queuePositionKey: position };
    });
  });
}

export function createPersistentFullscreenReviewApi(search: string): ApiClient {
  const query = new URLSearchParams(search);
  const usageSample = query.get('sample') === 'usage';
  const screenSample = query.get('sample') === 'screen';
  const usageState = query.get('usageState');
  const base = createPersistentReviewApi(query.get('state'));
  const cardOverlaySample = query.get('sample') === 'card-overlay';
  const deskSample = query.get('sample') === 'desk';
  const changedAt = new Date(Date.now() - 60000).toISOString();
  const latestChangedAt = new Date(Date.now() - 1000).toISOString();
  const screenCards = async () => {
    if (query.get('notice') === 'empty') return [];
    const { cards } = await base.listCards();
    return cards.map((card, index) => ({ ...card, assigneeSessionId: 'public-pas-assignee',
      statusChangedAt: index === 0 ? latestChangedAt : index === 1 ? changedAt : '2025-01-01T00:00:00Z',
      ...(index === 0 ? { title: '첫 진입 화면에서도 카드 변경을 확인하고 작업을 이어갈 수 있는지 살펴봅니다',
        now: { text: '화면을 확인하고 있습니다', turn: 'user' as const, ask: '이 화면으로 진행해도 될까요?', updatedAt: changedAt, sessionId: 'public-pas-assignee' } } : {}) }));
  };
  const deskCards: CardDto[] = [
    { ...persistentReviewCards.realisticCard, id: 'desk-review', number: 2122, status: 'review', title: '소울앱 카드 작업대에서 긴 제목과 현재 상황을 함께 확인합니다', statusChangedAt: changedAt,
      now: { text: '화면을 검토하고 있습니다', turn: 'user', ask: '이 화면으로 진행해도 될까요?', updatedAt: changedAt, sessionId: 'review-pas-1' },
      nodeId: '검수 노드', modelPreset: '검수 모델', assigneeAgent: { agentId: 'public-agent', nodeId: '검수 노드', agentName: '라온빈', portraitUrl: dialogueImageUrl(), modelLabel: '검수 모델' },
      ...(query.get('panel') === '2234' ? { now: { text: '긴 현재 상황을 읽는 동안 행이 잘리는지 확인합니다', turn: 'agent' as const, ask: null, updatedAt: changedAt, sessionId: 'sample-session' },
        assigneeAgent: { agentId: 'public-agent', nodeId: '아주 긴 예시 노드 이름', agentName: '예시 에이전트', portraitUrl: dialogueImageUrl(), modelLabel: '아주 긴 예시 모델 이름' } } : {}) },
    { ...persistentReviewCards.summaryCard, id: 'desk-running', number: 2118, status: 'running', statusChangedAt: changedAt },
    ...(['running', 'blocked', 'awaiting_verification'] as const).flatMap((status, group) => Array.from({ length: 4 }, (_, index) => ({
      ...persistentReviewCards.summaryCard, id: `desk-${status}-${index}`, number: 2100 + group * 4 + index, status,
      title: `작업 진행과 화면 연결을 확인하는 카드 ${index + 1}`, statusChangedAt: changedAt,
    }))),
    { ...persistentReviewCards.summaryCard, id: 'desk-todo', number: 2119, status: 'todo', statusChangedAt: new Date(Date.now() - 7200000).toISOString() },
    { ...persistentReviewCards.summaryCard, id: 'desk-hold', number: 2120, status: 'on_hold', statusChangedAt: new Date().toISOString(), snoozedUntil: new Date(Date.now() + 3600000).toISOString() },
    { ...persistentReviewCards.summaryCard, id: 'desk-done', number: 2121, status: 'done', statusChangedAt: new Date().toISOString(), completedAt: new Date().toISOString() },
  ];
  const cardOverlayCard = { ...persistentReviewCards.realisticCard,
    assigneeKind: 'session' as const, assigneeSessionId: 'review-pas-2', assigneeAgentId: null };
  const noticeSample = query.get('history')?.startsWith('notice') === true;
  const history = noticeSample ? (query.get('history') === 'notice-long' ? longNoticeInputHistory : noticeInputHistory) : query.get('history') === 'long' ? Array.from({ length: 40 }, (_, index) => ({
    ...dialogueMessages[index % dialogueMessages.length], id: 40 - index, parent_event_id: null,
    payload: { text: `공개 대화 ${40 - index}: 카드 상세를 다녀온 뒤에도 읽던 위치를 확인합니다.` },
  })) : dialogueMessages;
  return {
    ...base, ...nativeSettingsReviewApi,
    listCards: deskSample ? async () => ({ cards: deskCards.filter(card => card.status !== 'done') }) : usageSample ? async () => {
      const { cards } = await base.listCards();
      return { cards: createUsageReviewCards(cards) };
    } : cardOverlaySample ? async () => ({ cards: [cardOverlayCard] }) : screenSample ? async () => ({ cards: await screenCards() }) : base.listCards,
    listCompletedCards: deskSample ? async () => ({ cards: deskCards.filter(card => card.status === 'done'), nextCursor: null }) : base.listCompletedCards,
    getCardProgress: async id => deskSample && query.get('history') === '2163' ? card2163Progress(id) : base.getCardProgress(id),
    getCard: async id => {
      if (deskSample && query.get('history') === '2163') return card2163Detail(deskCards.find(card => card.id === id) ?? deskCards[0]);
      if (deskSample) { const detail = await base.getCard(id); return { ...detail, card: deskCards.find(card => card.id === id) ?? detail.card }; }
      if (screenSample) {
        const detail = await base.getCard(id);
        const card = (await screenCards()).find(item => item.id === id);
        return card ? { ...detail, card: { ...detail.card, ...card, items: detail.card.items } } : detail;
      }
      if (cardOverlaySample && id === cardOverlayCard.id) {
        const detail = await base.getCard(id);
        const assignedSession: Session = { agentSessionId: 'review-pas-2', displayName: '라온빈', status: 'idle',
          nodeId: 'public-node', agentId: 'public-agent', agentName: '라온빈', agentPortraitUrl: dialogueImageUrl(),
          sessionType: 'interactive', createdAt: '2026-10-06T01:00:00Z', updatedAt: '2026-10-06T01:00:00Z' };
        return { ...detail, card: cardOverlayCard, sessions: [assignedSession] };
      }
      const detail = await base.getCard(query.get('case') === 'long' ? persistentReviewCards.blankParagraphCard.id : id);
      return query.get('case') === 'long' ? { ...detail, card: { ...detail.card, id } } : detail;
    },
    listPersistentSessions: async () => {
      if (query.get('state') === 'entry-loading') return new Promise<never>(() => {});
      const result = await nativeSettingsReviewApi.listPersistentSessions();
      const count = query.get('count');
      const listed = count === null ? result.sessions.slice(0, 1) : result.sessions.slice(0, Number(count));
      const sessions = usageSample ? listed.map((session, index) => index === 0
        ? { ...session, node_id: 'node-a', agent_name: '새마음 (PAS)' }
        : session) : listed;
      return { ...result, sessions, total: sessions.length };
    },
    getPersistentSession: async (id: string) => {
      const result = await nativeSettingsReviewApi.getPersistentSession(id);
      return usageSample && id === 'review-pas-1'
        ? { ...result, session: { ...result.session, node_id: 'node-a', agent_name: '새마음 (PAS)' } }
        : result;
    },
    getUsageSummary: async () => {
      if (usageState === 'loading') return new Promise<never>(() => {});
      if (usageState === 'error') throw new Error('공개 예시: 주간 사용량을 불러오지 못했습니다.');
      if (usageState === 'pending') return { ...persistentWeeklyUsageReviewSummary, nodes: [] };
      return persistentWeeklyUsageReviewSummary;
    },
    getSessionsByIds: async (ids: readonly string[]) => Promise.all(ids.map(async id => {
      if (!id.startsWith('review-pas-')) return (await nativeSettingsReviewApi.getSessionsByIds([id]))[0];
      const { session } = await nativeSettingsReviewApi.getPersistentSession(id);
      return { agentSessionId: id, displayName: session.display_name, status: 'idle', nodeId: session.node_id,
        agentId: session.agent_id, agentName: session.agent_name, agentPortraitUrl: dialogueImageUrl(),
        modelPreset: session.runtime.current_model.model_preset, sessionType: 'interactive',
        createdAt: '2026-10-06T01:00:00Z', updatedAt: '2026-10-06T01:00:00Z' } as Session;
    })),
    getTimeline: async (id, params) => params?.eventTypes?.includes('user_message')
      ? { messages: params?.before ? [] : history, next_cursor: null }
      : nativeSettingsReviewApi.getTimeline(id, params),
    ...(query.has('runtime') ? {
      listClaudeBackgroundTasks: async (sessionId: string) => {
        const response = await nativeSettingsReviewApi.listClaudeBackgroundTasks(sessionId);
        return { ...response, tasks: query.get('runtime') === 'none' ? [] : response.tasks };
      },
      listClaudeSchedules: async (sessionId: string) => ({ sessionId, nextRunAt: null, schedules: [] }),
    } : {}),
    sessionEventsUrl: !noticeSample ? reviewSessionEventsUrl
      : query.get('history') === 'notice-long' ? longNoticeInputEventsUrl : noticeInputEventsUrl,
  } as ApiClient;
}
