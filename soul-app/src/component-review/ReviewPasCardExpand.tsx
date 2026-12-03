import { Asset } from 'expo-asset';
import type { ApiClient } from '../api/client';
import type { CardStatus } from '../../../packages/wire-schema/generated/typescript/index';
import type { CardAttachmentAssetEvidence, CardCheckItem, CardComment, CardDetail } from '../api/cardTypes';
import { cardFixture } from '../test-support/cards';

const at = '2026-10-05T08:00:00Z';
const card = cardFixture({ id: 'preview-pas-card', number: 531, status: 'review',
  title: 'PAS 판에서 결과와 증거를 확인하고 담당에게 커멘트까지 남기는 화면',
  now: { text: '웹과 앱의 제자리 펼침 시안을 준비했습니다.', turn: 'user', ask: '화면과 증거를 확인해 주세요.', updatedAt: at, sessionId: 'preview-agent' },
});
const secondCard = cardFixture({ id: 'preview-pas-card-2', number: 532, status: 'review', title: '두 번째 검수 카드 장',
  now: { text: '연속 완료와 되돌리기를 확인할 두 번째 카드입니다.', turn: 'user', ask: '두 번째 카드도 확인해 주세요.', updatedAt: at, sessionId: 'preview-agent' },
});
const image = (module: number) => new URL(Asset.fromModule(module).uri, window.location.origin).href;
function previewEvidence(module: number, label: string): CardAttachmentAssetEvidence {
  const url = image(module);
  return { type: 'image', url, label, attachment_id: label,
    descriptor: { attachment_id: label, name: label + '.png', mime_type: 'image/png', byte_size: 1593049,
      checksum_sha256: null, width: 64, height: 64, preview_kind: 'image', preview_mime_type: 'image/png' },
    read_context: { type: 'card', id: card.id }, previewUrl: url, originalUrl: url };
}
function createPreviewItems(): CardCheckItem[] {
  return [
    { id: 1, title: '판 안에서 결과와 증거를 읽습니다', state: 'done', result: '제목을 누르면 같은 자리에서 펼쳐집니다.',
      evidence: [previewEvidence(require('../../assets/icon.png'), '펼친 화면')], caveat: null, rev: 1, confirmed: null, fixOpen: 0, reopened: null, from: null, createdAt: at, reportedAt: at, display: 'reported' },
    { id: 2, title: '담당에게 바로 커멘트를 남깁니다', state: 'done', result: 'PAS 대화를 떠나지 않고 글을 보냅니다.',
      evidence: [previewEvidence(require('../../assets/icon-symbol.png'), '입력 화면')], caveat: null, rev: 1, confirmed: null, fixOpen: 0, reopened: null, from: null, createdAt: at, reportedAt: at, display: 'reported' },
    { id: 3, title: '실기기 화면 확인', state: 'todo', result: null, evidence: [], caveat: 'iPhone 실기기에서는 아직 확인하지 못했습니다.', rev: 1, confirmed: null, fixOpen: 0, reopened: null, from: null, createdAt: at, reportedAt: null, display: 'todo' },
  ];
}
const question = { id: 'preview-question', cardId: card.id, sessionId: 'preview-agent', text: '추가 커멘트를 장 안에서 바로 쓸까요?\n\n```bash\necho soulstream\n```\n\n[카드](/?card=review-card) · [첨부](/?attachment=review-file&context_type=card&context_id=review-card)',
  options: ['장 안에서', '카드에서'], answer: null, askedAt: at };
export function createReviewCardApi(onStatusChange: (id: string, status: CardStatus) => void = () => {}): ApiClient {
  const items = createPreviewItems();
  let details: Record<string, CardDetail> = {
    [card.id]: { card: { ...card, items }, reports: [], questions: [question], sessions: [], nowHistory: [], comments: [
      { id: 'preview-user', cardId: card.id, authorKind: 'user', authorId: null, sessionId: null, kind: 'comment', body: 'PAS 안에서 결과를 읽고 의견도 남기고 싶어요.', createdAt: at },
      { id: 'preview-agent', cardId: card.id, authorKind: 'agent', authorId: null, sessionId: null, kind: 'comment', body: '결과와 증거를 장 안에 모았습니다.\n\n```bash\necho soulstream\n```\n\n[카드](/?card=review-card) · [첨부](/?attachment=review-file&context_type=card&context_id=review-card)', createdAt: '2026-10-05T08:01:00Z' },
    ] },
    [secondCard.id]: { card: { ...secondCard }, reports: [], questions: [], sessions: [], nowHistory: [], comments: [] },
  };
  const snapshot = (detail: CardDetail): CardDetail => ({ ...detail, card: { ...detail.card, items: [...(detail.card.items ?? [])] },
    questions: [...detail.questions], comments: [...(detail.comments ?? [])] });
  const api: Pick<ApiClient, 'listCards' | 'getCard' | 'setCardStatus' | 'confirmCardItem' | 'addCardComment' | 'answerCardQuestion' | 'intervene'> = {
    listCards: async () => ({ cards: Object.values(details).map(detail => detail.card) }),
    getCard: async id => {
      const detail = details[id];
      if (!detail) throw new Error('공개 예시: 없는 카드입니다.');
      return snapshot(detail);
    },
    setCardStatus: async (id, status, expectedVersion) => {
      const detail = details[id];
      if (!detail || expectedVersion !== detail.card.version) throw new Error('공개 예시: 카드가 바뀌었습니다.');
      const next = { ...detail, card: { ...detail.card, status, version: detail.card.version + 1 } };
      details = { ...details, [id]: next };
      onStatusChange(id, status);
      return { folderId: next.card.folderId, card: next.card };
    },
    confirmCardItem: async (_cardId, itemId, confirmed) => {
      const detail = details[card.id];
      const nextItems = (detail.card.items ?? []).map(item => item.id !== itemId ? item : { ...item,
        confirmed: confirmed ? { at, rev: item.rev } : null,
        display: confirmed ? 'confirmed' as const : item.state === 'done' ? 'reported' as const : 'todo' as const });
      const next = { ...detail, card: { ...detail.card, items: nextItems } };
      details = { ...details, [card.id]: next };
      return { folderId: next.card.folderId, card: next.card };
    },
    addCardComment: async (cardId, input) => {
      const detail = details[cardId] ?? details[card.id];
      const comment: CardComment = { id: input.idempotencyKey, cardId: detail.card.id, authorKind: 'user', authorId: null, sessionId: null,
        kind: 'comment', ...(input.itemId === undefined ? {} : { itemId: input.itemId }),
        ...(input.questionId === undefined ? {} : { questionId: input.questionId }), body: input.body, createdAt: new Date().toISOString() };
      const next = { ...detail, comments: [...(detail.comments ?? []), comment] };
      details = { ...details, [detail.card.id]: next };
      return comment;
    },
    answerCardQuestion: async (_cardId, questionId, input) => {
      const answer = input.mode === 'choice' ? input.option : input.answer;
      const detail = details[card.id];
      const next = { ...detail, questions: detail.questions.map(item => item.id === questionId
        ? { ...item, answer, answeredAt: new Date().toISOString(),
          ...(input.mode === 'choice' ? { selectedOption: input.option } : { selectedOption: null }) } : item) };
      details = { ...details, [card.id]: next };
      return { folderId: next.card.folderId, card: next.card };
    },
    intervene: async () => ({ delivered: true, outcome: 'delivered' as const }),
  };
  return api as unknown as ApiClient;
}
