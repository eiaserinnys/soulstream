import { useMemo, useState } from 'react';
import { View } from 'react-native';
import { Asset } from 'expo-asset';
import type { CardStatus } from '../../../packages/wire-schema/generated/typescript/index';
import type { CardCheckItem, CardDetail, CardPatch } from '../api/cardTypes';
import { CardDetailContent } from '../components/planner/CardDetailSheet';
import { SettingsSegmentedControl } from '../components/settings/SettingsSegmentedControl';
import { useCardStore } from '../store/cardStore';
import { useTokens } from '../theme';
import { createReviewApi, makeCard } from './fixtures';
import { card2163Detail, card2163Progress } from './card2163-fixture';
import { cardDeskEvidence } from './cardDeskEvidence';

type Scene = 'review' | 'question' | 'running' | 'todo';
export function ReviewCardDesk() {
  const t = useTokens();
  const selected = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('scene');
  const query = typeof window === 'undefined' ? new URLSearchParams() : new URLSearchParams(window.location.search);
  const sample = query.get('evidence');
  const historySample = query.get('history') === '2163';
  const timelineTail = query.get('timelineTail');
  const tailSession = query.get('tailSession') === '1';
  const phoneDetail = query.get('phoneDetail') === '1';
  const headerTitle = query.get('headerTitle');
  const loading = query.get('loading') === '1';
  const [scene, setScene] = useState<Scene>(selected === 'question' || selected === 'running' || selected === 'todo' ? selected : 'review');
  const api = useMemo(() => {
    const base = createReviewApi('normal');
    const status: CardStatus = scene === 'question' ? 'blocked' : scene;
    let card = { ...makeCard(status), id: `desk-${scene}`, title: headerTitle ?? '아이폰과 아이패드 카드 상세에서 검수 결과를 확인합니다',
      request: '카드 상세에서 보고와 첨부된 화면을 확인하고 다음 작업을 결정합니다.',
      items: [{ id: 1, title: '폰과 아이패드 화면에서 카드 결재 동작 확인', state: 'done' as const, result: '두 화면의 동작을 확인했습니다.',
        evidence: [{ type: 'image' as const, label: '카드 상세 화면', url: new URL(Asset.fromModule(require('./card-desk-evidence.png')).uri, window.location.origin).href }], caveat: null,
        rev: 1, confirmed: null, fixOpen: 0, reopened: null, from: null, createdAt: '', reportedAt: null, display: 'reported' as const },
      { id: 2, title: '링크 증거 확인', state: 'done', result: '링크를 확인했습니다.', evidence: [{ type: 'link', label: '검수 링크', url: 'https://example.com' }], caveat: null,
        rev: 1, confirmed: null, fixOpen: 0, reopened: null, from: null, createdAt: '', reportedAt: null, display: 'reported' }] as CardCheckItem[] };
    if (sample === '0' || sample === '2' || sample === '10' || sample === '17') card = { ...card, items: cardDeskEvidence(Number(sample), new URL(Asset.fromModule(require('./card-desk-evidence.png')).uri, window.location.origin).href, card.id) };
    const tailAt = '2026-12-03T10:00:00Z';
    const sessionId = 'desk-session';
    if (timelineTail) card = { ...card, createdAt: '2026-12-03T09:00:00Z', now: null, assigneeSessionId: tailSession ? sessionId : null };
    let open = scene === 'question';
    return { ...base, setCardStatus: async (_id: string, next: CardStatus) => { card = { ...card, status: next, version: card.version + 1 }; return { folderId: card.folderId, card }; },
      updateCard: async (_id: string, patch: CardPatch) => { card = { ...card, ...patch, version: card.version + 1 }; return { folderId: card.folderId, card }; },
      answerCardQuestion: async () => { open = false; return { folderId: card.folderId, card }; },
      getCardProgress: async (id: string) => {
        if (historySample) return card2163Progress(id);
        if (timelineTail !== 'progress') return base.getCardProgress(id);
        return { cardId: id, sessionIds: [sessionId], bundles: [{ milestone: null, entries: [{
          sessionId, eventId: 1, startedAt: tailAt, at: tailAt, text: '작업 이력을 점검했습니다.', truncated: false,
        }] }] };
      },
      getCard: async (): Promise<CardDetail> => historySample ? card2163Detail(card) : ({
        card, reports: [], comments: [],
        nowHistory: timelineTail === 'milestone' ? [{ id: 'tail-milestone', text: '다음 작업을 확인하는 중', ask: null, turn: 'agent', at: tailAt }] : undefined,
        sessions: scene === 'running' || tailSession ? [{ agentSessionId: sessionId, status: 'running', displayName: '담당 세션', createdAt: '', updatedAt: '' }] : [],
        questions: open ? [{ id: 'desk-question', cardId: card.id, sessionId: 's1', title: '검수 화면 표시 순서', text: '검수 화면의 표시 순서를 웹과 같은 구성으로 적용할까요?', options: ['같은 순서로 적용', '추가 검토'], optionDetails: [{ label: '같은 순서로 적용', recommended: true }, { label: '추가 검토' }], answer: null, askedAt: tailAt }] : [],
      }) };
  }, [scene, sample, historySample, timelineTail, tailSession, headerTitle]);
  return <View style={{ flex: 1, gap: t.uiSpacing.sm }}>
    <SettingsSegmentedControl<Scene> id="card-desk-scene" value={scene} onChange={next => { useCardStore.setState({ rows: {}, details: {} }); setScene(next); }}
      options={[{ value: 'review', label: '검수 대기' }, { value: 'question', label: '열린 질문' }, { value: 'running', label: '실행 중' }, { value: 'todo', label: '대기' }]} />
    <CardDetailContent key={scene} api={loading ? null : api} cardId={`desk-${scene}`} onClose={() => {}} inline={!phoneDetail} />
  </View>;
}
