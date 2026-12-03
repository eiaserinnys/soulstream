// 카드 #1197: 질문 장 「결정 한 장」의 앱 검수 표본. 운영과 같은 부품, 폭, 상태로
// PAS 판(PersistentReportPager + PersistentReportCardExpansion)과 카드 상세(CardDetailContent)를 그린다.
// 화면 계약 4절의 새 구성(질문 장 부품, 동그라미 없는 선택지 묶음, 대상 줄, 글타래와 기다림 행, 칩 글)을
// ?scene으로, 표면을 ?surface로 고른다.
//   ?section=cardQuestion&surface=pas|card&scene=ga|na|da|ra|ma|ba&expanded=1&fail=1&theme=light|dark
//   ga 새 선택 질문(그림, 권함) · na 되묻기 뒤 기다림 · da 선택 답 뒤 덧붙이기 대상
//   ra 부탁 장 · ma 옛 질문 · ba 고친 질문
import { useMemo } from 'react';
import { View } from 'react-native';
import { Asset } from 'expo-asset';
import type { ApiClient } from '../api/client';
import type { CardStatus } from '../../../packages/wire-schema/generated/typescript/index';
import type { CardCheckItem, CardComment, CardDetail, CardQuestion } from '../api/cardTypes';
import type { CardQuestionOption } from '../../../packages/wire-schema/src/card_questions';
import type { MessageContextItem, Session } from '../api/types';
import { cardFixture } from '../test-support/cards';
import { useDeviceType, useTokens } from '../theme';
import { ContentLinkProvider } from '../navigation/ContentLinkProvider';
import { CardDetailContent } from '../components/planner/CardDetailSheet';
import { setCardQuestionTarget } from '../components/planner/CardQuestionBlock';
import { useSessionStore } from '../store/sessionStore';
import { pendingReportReply } from '../lib/persistent-report';
import { CARD_QUESTION_ANSWERED_REASON } from '../components/chat/useChatSendFlow';
import { CARD_QUESTION_KEY_PREFIX } from '../../../packages/wire-schema/src/persistent_report';
import { dialogueImageUrl } from './dialogue-fixtures';

const params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : new URLSearchParams();
type SceneId = 'ga' | 'na' | 'da' | 'ra' | 'ma' | 'ba';
const SCENES: SceneId[] = ['ga', 'na', 'da', 'ra', 'ma', 'ba'];
const sceneId: SceneId = SCENES.includes(params.get('scene') as SceneId) ? params.get('scene') as SceneId : 'ga';
const failWrites = params.get('fail') === '1';
const failReads = params.get('fail') === 'read';
const slowReads = params.get('slow') === '1';
// 운영의 「캐릭터 표시」 설정. 캐릭터를 숨기면 말풍선 대신 위에 붙은 띠가 된다.

const at = (minute: number) => new Date(Date.UTC(2026, 10, 12, 5, minute)).toISOString();
const asset = (module: number) => new URL(Asset.fromModule(module).uri, window.location.origin).href;
const evidenceUrl = asset(require('../../assets/icon.png'));
const portraitUrl = dialogueImageUrl();
const AGENT_SESSION = 'review-question-agent';

const secretOptions: CardQuestionOption[] = [
  { label: '파일로 옮기기', recommended: true,
    description: '비밀값을 저만 여는 파일에 두고 명령에는 파일 위치만 적습니다. 코드 수정 한 건, 대기 카드로 올립니다.' },
  { label: '서버 설정으로 가리기',
    description: '다른 계정이 남의 실행 명령을 못 보게 합니다. 코드는 그대로지만 에이전트 기록에 남는 길은 못 막습니다.' },
  { label: '그대로 두기', description: '지금처럼 둡니다. 바깥 노출이 없어 급하지는 않습니다.' },
];

type Sample = { question: CardQuestion; comments: CardComment[]; cardTitle: string; cardNumber: number; entryTitle: string };

function buildSample(scene: SceneId): Sample {
  const cardId = `review-question-${scene}`;
  const base = { cardId, sessionId: AGENT_SESSION };
  const secretTitle = '에이전트 접속 비밀값을 숨길까요?';
  const secretText = '에이전트 세션을 띄울 때마다 도구 접속 비밀값 9개가 실행 명령에 그대로 적힙니다. 서버 안의 다른 프로그램이 뚫리면 읽힐 수 있고, 처음부터 그랬습니다. 바깥으로 샌 흔적은 없습니다.\n\n```bash\necho soulstream\n```\n\n[카드](/?card=review-card) · [첨부](/?attachment=review-file&context_type=card&context_id=review-card)';
  switch (scene) {
    case 'ga':
      return { cardTitle: '에이전트 세션 실행 명령의 접속 비밀값 정리', cardNumber: 1132, entryTitle: secretTitle,
        question: { ...base, id: 'q-secret', kind: 'choice', title: secretTitle, text: secretText,
          optionDetails: secretOptions, options: secretOptions.map(option => option.label),
          attachments: [{ type: 'image', label: '지금 실행 명령에 보이는 모습', url: evidenceUrl }],
          answer: null, askedAt: at(10) },
        // 질문 뒤에 일반 커멘트를 두어 열린 질문이 기록 맨 아래에 붙는 모습(계약 10번)을 화면에 드러낸다.
        comments: [{ id: 'c-after-question', cardId, authorKind: 'user', authorId: null, sessionId: null, kind: 'comment',
          body: '다른 카드들도 같은 방식으로 정리해 주세요.\n\n```bash\necho soulstream\n```\n\n[카드](/?card=review-card) · [첨부](/?attachment=review-file&context_type=card&context_id=review-card)', createdAt: at(16) }] };
    case 'na':
      return { cardTitle: '에이전트 세션 실행 명령의 접속 비밀값 정리', cardNumber: 1132, entryTitle: secretTitle,
        question: { ...base, id: 'q-secret', kind: 'choice', title: secretTitle, text: secretText,
          optionDetails: secretOptions, options: secretOptions.map(option => option.label),
          attachments: [{ type: 'image', label: '지금 실행 명령에 보이는 모습', url: evidenceUrl }],
          answer: null, askedAt: at(10) },
        comments: [{ id: 'c-ask-back', cardId, authorKind: 'user', authorId: null, sessionId: null, kind: 'comment', questionId: 'q-secret',
          body: '파일로 옮기면 지금 도는 에이전트는 어떻게 되나요?\n\n```bash\necho soulstream\n```\n\n[카드](/?card=review-card) · [첨부](/?attachment=review-file&context_type=card&context_id=review-card)', createdAt: at(12) }] };
    case 'da':
      return { cardTitle: '에이전트 세션 실행 명령의 접속 비밀값 정리', cardNumber: 1132, entryTitle: secretTitle,
        question: { ...base, id: 'q-secret', kind: 'choice', title: secretTitle, text: secretText,
          optionDetails: secretOptions, options: secretOptions.map(option => option.label),
          attachments: [{ type: 'image', label: '지금 실행 명령에 보이는 모습', url: evidenceUrl }],
          answer: '파일로 옮기기', selectedOption: '파일로 옮기기', askedAt: at(10), answeredAt: at(14) },
        comments: [{ id: 'c-ask-back', cardId, authorKind: 'user', authorId: null, sessionId: null, kind: 'comment', questionId: 'q-secret',
          body: '파일로 옮기면 지금 도는 에이전트는 어떻게 되나요?', createdAt: at(12) }] };
    case 'ra':
      return { cardTitle: '카드 질문 장 고치기: 선택지 설명, 다르게 답하기, 되묻기', cardNumber: 1197, entryTitle: '아이폰 앱을 업데이트해 주십시오',
        question: { ...base, id: 'q-request', kind: 'request', title: '아이폰 앱을 업데이트해 주십시오',
          text: '질문 장이 바뀐 판이 TestFlight에 올라왔습니다.\n\n1. 아이폰에서 TestFlight를 엽니다.\n2. 소울스트림 옆의 「업데이트」를 누릅니다.\n3. 앱을 다시 열어 PAS 판의 질문 장을 봅니다.',
          options: null, answer: null, askedAt: at(30) }, comments: [] };
    case 'ma':
      return { cardTitle: 'MCP 인증 헤더를 설정 파일로 옮기는 후속 카드', cardNumber: 1131, entryTitle: 'MCP 인증 헤더를 설정 파일로 옮길까요?',
        question: { ...base, id: 'q-legacy',
          text: 'claude CLI 인자에 MCP 인증 헤더가 통째로 실려 같은 서버의 다른 계정이 읽을 수 있습니다(외부 노출은 확인 안 됨). 설정을 0600 파일로 넘기게 고치는 후속 카드를 만들까요?',
          options: ['후속 카드 생성', 'hidepid로 막기', '그대로 둔다'], answer: null, askedAt: at(5) }, comments: [] };
    case 'ba':
      return { cardTitle: '에이전트 세션 실행 명령의 접속 비밀값 정리', cardNumber: 1132, entryTitle: secretTitle,
        question: { ...base, id: 'q-secret', kind: 'choice', title: secretTitle,
          text: '에이전트 세션을 띄울 때마다 도구 접속 비밀값 9개가 실행 명령에 그대로 적힙니다. 서버 안의 다른 프로그램이 뚫리면 읽힐 수 있고, 처음부터 그랬습니다. 바깥으로 샌 흔적은 없습니다. 지금 도는 에이전트에도 같은 값이 실려 있는지 다시 확인해 배경에 적었습니다.',
          optionDetails: secretOptions, options: secretOptions.map(option => option.label),
          answer: null, askedAt: at(10), revision: 2, revisedAt: at(18) }, comments: [] };
  }
}

const sample = buildSample(sceneId);
const request = sample.question.kind === 'request';
const card = cardFixture({ id: sample.question.cardId, number: sample.cardNumber, status: 'blocked', blockedKind: 'question',
  title: sample.cardTitle, request: request ? '새 판에서 질문 장을 직접 보시면 마무리합니다.' : '에이전트 세션을 띄우는 실행 명령에 접속 비밀값이 그대로 실리는지 확인하고 막을 길을 정한다.',
  assigneeKind: 'session', assigneeAgentId: 'seosoyoung', assigneeSessionId: AGENT_SESSION, nodeId: 'eiaserinnys',
  now: { text: request ? '새 판에서 질문 장을 직접 보시면 마무리합니다.' : '비밀값을 어디에 둘지 정해 주시면 바로 진행합니다.', turn: 'user', ask: null, updatedAt: at(10), sessionId: AGENT_SESSION } });
const reviewSession = { agentSessionId: AGENT_SESSION, displayName: '서소영', status: 'idle', createdAt: at(0), updatedAt: at(0),
  agentId: 'seosoyoung', agentName: '서소영', agentPortraitUrl: portraitUrl, nodeId: 'eiaserinnys' } as unknown as Session;
useSessionStore.setState(state => ({ ...state, sessions: { ...state.sessions, [reviewSession.agentSessionId]: reviewSession } }));

// da는 선택 답 뒤에 서는 「덧붙이기: 이름」 대상 줄을 그대로 보인다. 초점은 옮기지 않는다(계약 3절 2번).
if (sceneId === 'da') setCardQuestionTarget(card.id, { kind: 'append', questionId: sample.question.id, label: '파일로 옮기기' });

function fail(): never {
  throw new Error('공개 예시: 저장하지 못했습니다. 잠시 뒤 다시 시도해 주세요.');
}

function createSampleApi(onReportAnswered?: (key: string) => void): ApiClient {
  let detail: CardDetail = { card: { ...card }, reports: [], questions: [{ ...sample.question }], sessions: [reviewSession],
    comments: sample.comments.map(comment => ({ ...comment })), nowHistory: [] };
  const snapshot = (): CardDetail => ({ ...detail, card: { ...detail.card, items: [...(detail.card.items ?? [])] },
    questions: detail.questions.map(question => ({ ...question })), comments: [...(detail.comments ?? [])] });
  const save = (next: CardDetail) => { detail = next; return snapshot(); };
  // 검수 창에서 읽기 실패(?fail=read)와 느린 응답(?slow=1)을 잴 수 있게 한다.
  async function read<T>(value: T): Promise<T> {
    if (slowReads) await new Promise(resolve => setTimeout(resolve, 2500));
    if (failReads) throw new Error('공개 예시: 카드를 불러오지 못했습니다.');
    return value;
  }
  return {
    listCards: async () => read({ cards: [snapshot().card] }),
    getCard: async (id: string) => {
      const saved = await read(snapshot());
      if (id !== detail.card.id) throw new Error('공개 예시: 없는 카드입니다.');
      return saved;
    },
    setCardStatus: async (id: string, status: CardStatus, expectedVersion: number) => {
      if (id !== detail.card.id || expectedVersion !== detail.card.version) fail();
      detail = { ...detail, card: { ...detail.card, status, version: detail.card.version + 1 } };
      return { folderId: detail.card.folderId, card: detail.card };
    },
    confirmCardItem: async (_cardId: string, itemId: number, confirmed: boolean) => {
      const nextItems = (detail.card.items ?? []).map((item: CardCheckItem) => item.id !== itemId ? item : { ...item,
        confirmed: confirmed ? { at: at(31), rev: item.rev } : null,
        display: confirmed ? 'confirmed' as const : item.state === 'done' ? 'reported' as const : 'todo' as const });
      detail = { ...detail, card: { ...detail.card, items: nextItems } };
      return { folderId: detail.card.folderId, card: detail.card };
    },
    addCardComment: async (cardId: string, input: { body: string; itemId?: number; questionId?: string; idempotencyKey: string }) => {
      if (failWrites) fail();
      const comment: CardComment = { id: input.idempotencyKey, cardId, authorKind: 'user', authorId: null, sessionId: null, kind: 'comment',
        ...(input.itemId === undefined ? {} : { itemId: input.itemId }),
        ...(input.questionId === undefined ? {} : { questionId: input.questionId }),
        body: input.body, createdAt: new Date().toISOString() };
      save({ ...detail, comments: [...(detail.comments ?? []), comment] });
      return comment;
    },
    answerCardQuestion: async (_cardId: string, questionId: string, input: { mode: 'choice'; option: string } | { mode: 'text'; answer: string }) => {
      if (failWrites) fail();
      const answer = input.mode === 'choice' ? input.option : input.answer;
      save({ ...detail, questions: detail.questions.map(question => question.id === questionId
        ? { ...question, answer, answeredAt: new Date().toISOString(),
          ...(input.mode === 'choice' ? { selectedOption: input.option } : { selectedOption: null }) }
        : question) });
      // 서버의 판 재계산처럼 답한 cq_ 장을 판 목록에서 먼저 빼고 그다음 REST 응답을 돌려준다.
      onReportAnswered?.(`${CARD_QUESTION_KEY_PREFIX}${questionId}`);
      return { folderId: detail.card.folderId, card: detail.card };
    },
    // 표본은 운영의 판 답 보내기 경로를 그대로 타고, API 경계에서만 응답을 대신한다.
    // 운영 순서대로 판 재계산(서버 목록에서 답한 cq_ 장 빼기)이 먼저 반영되고 ACK가 그 뒤에 돌아온다.
    // 판 답 ACK가 카드 상세의 질문에도 답을 남기는 서버 효과를 함께 재현한다.
    intervene: async (_sessionId: string, _text: string, _paths?: string[], contextItems?: MessageContextItem[]) => {
      const reply = pendingReportReply(contextItems);
      if (reply) {
        onReportAnswered?.(reply.key);
        if (reply.key.startsWith(CARD_QUESTION_KEY_PREFIX)) {
          const questionId = reply.key.slice(CARD_QUESTION_KEY_PREFIX.length);
          save({ ...detail, questions: detail.questions.map(question => question.id === questionId
            ? { ...question, answer: reply.option, selectedOption: reply.option, answeredAt: new Date().toISOString() }
            : question) });
        }
      }
      return { delivered: true, outcome: 'delivered' as const, ...(reply ? { reason: CARD_QUESTION_ANSWERED_REASON } : {}) };
    },
  } as unknown as ApiClient;
}

function CardScene() {
  const t = useTokens();
  const phone = useDeviceType() === 'phone';
  const api = useMemo(() => createSampleApi(), []);
  return <ContentLinkProvider><View testID="card-question-card-sample" style={{ flex: 1, backgroundColor: t.colors.background }}>
    <CardDetailContent visible inline={!phone} api={api} cardId={card.id} onClose={() => {}} />
  </View></ContentLinkProvider>;
}

export function ReviewCardQuestion() {
  return <CardScene />;
}
