jest.mock('expo-crypto', () => { let n = 0; return { randomUUID: jest.fn(() => `lang-op-${++n}`) }; });
jest.mock('expo-image-picker', () => ({ requestMediaLibraryPermissionsAsync: jest.fn(), launchImageLibraryAsync: jest.fn() }));
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));
jest.mock('../../components/planner/PlannerMarkdownText', () => ({
  PlannerMarkdownText: ({ markdown }: { markdown: string }) => require('react').createElement(require('react-native').Text, null, markdown),
}));
jest.mock('../../components/events/CopyableAssistantMarkdown', () => ({ CopyableAssistantMarkdown: () => null }));
jest.mock('../../components/menus/AppContextMenu', () => ({ showAppContextMenu: jest.fn() }));
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true, default: () => require('../../test-support/pas-report-window-harness').windowDims,
}));

import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { appI18n, applyLanguage } from '../appI18n';
import type { Language } from '../../../../packages/i18n/src/app';
import { ApiHttpError } from '../../api/clientCore';
import type { CardCheckItem, CardDetail, CardDto, CardQuestion } from '../../api/cardTypes';
import { showAppContextMenu } from '../../components/menus/AppContextMenu';
import { CardCreateSheet } from '../../components/planner/CardCreateSheet';
import { CardDetailContent } from '../../components/planner/CardDetailSheet';
import { CardStatusMenu } from '../../components/planner/CardStatusMenu';
import { CompletedCardFilters } from '../../components/planner/CompletedCardFilters';
import { PostItCard } from '../../components/planner/PostItCard';
import { CardQuestionActions, CardQuestionAnswered, CardQuestionBody } from '../../components/planner/CardQuestionBlock';
import { cardQuestionViewFromDetail } from '../../components/planner/card-question-viewmodel';
import { CardCheckItems } from '../../components/planner/CardCheckItems';
import { CardNowPanel } from '../../components/planner/CardNowPanel';
import { CardTimeline } from '../../components/planner/CardTimeline';
import type { CompletedBrowser } from '../../hooks/useCompletedCards';
import { useAuthStore } from '../../store/authStore';
import { useDraftStore } from '../../store/draftStore';
import { useSessionStore } from '../../store/sessionStore';
import { useSettingsStore } from '../../store/settingsStore';
import { cardFixture } from '../../test-support/cards';
import { at, checkItem, comment, detailFixture, fakeServer, openQuestion, reviewCard } from '../../test-support/pas-report';
import { mount, questionEntry, resetCards, reviewEntry, settle, windowDims } from '../../test-support/pas-report-window-harness';

// 이 단위 밖 부품이 그리는 한글. 첨부 단추(chat/AttachmentPickerButton), 대화 말풍선의 사용자 머리글자(events/UserMessage),
// 압축 대화상자의 바깥 닫기 영역(AppModalSurface), 실행 대상 자동 선택 글(sheets/newSessionSelection)은 이 단위의 대상 파일이 아니다.
const OUT_OF_SCOPE = ['첨부 추가', '나', '다이얼로그 닫기', '자동', '자동 선택'];
const HANGUL = /[가-힣]/;

function copyOf(tree: unknown): string[] {
  const copy: string[] = [];
  const walk = (node: any) => {
    if (node === null || node === undefined || typeof node === 'boolean') return;
    if (typeof node === 'string' || typeof node === 'number') { copy.push(String(node)); return; }
    if (Array.isArray(node)) { node.forEach(walk); return; }
    const props = node.props ?? {};
    for (const key of ['accessibilityLabel', 'accessibilityHint', 'placeholder', 'aria-label']) {
      if (typeof props[key] === 'string') copy.push(props[key]);
    }
    for (const action of props.accessibilityActions ?? []) if (action.label) copy.push(action.label);
    walk(node.children);
  };
  walk(tree);
  return copy;
}
type Screen = ReturnType<typeof render>;
const korean = (screen: Screen) => copyOf(screen.toJSON()).filter(value => HANGUL.test(value) && !OUT_OF_SCOPE.includes(value));
const text = (screen: Screen) => copyOf(screen.toJSON()).join('\n');

async function speak(language: Language) {
  await act(async () => { applyLanguage(language); });
}

beforeEach(async () => {
  windowDims.width = 390;
  await useAuthStore.persist.rehydrate();
  await useSettingsStore.persist.rehydrate();
  await useDraftStore.persist.rehydrate();
  useAuthStore.setState({ jwt: null });
  useSettingsStore.setState({ serverUrl: 'https://card.example', nodeId: 'node-1', cardAssignments: {} });
  useDraftStore.setState({ drafts: {} });
  useSessionStore.setState({ sessions: {}, catalog: { sessions: {}, folders: [{ id: 'folder-1', name: 'Sample folder' }] as any } });
  resetCards();
});
afterEach(async () => {
  await speak('ko');
  jest.restoreAllMocks();
});

const item = (id: number, display: CardCheckItem['display'], patch: Partial<CardCheckItem> = {}): CardCheckItem =>
  checkItem({ id, title: `Item ${id}`, result: 'Result text', display, ...patch });
const items = [
  item(1, 'reported', { from: { kind: 'spoken' } as any, caveat: 'Caveat text' }),
  item(2, 'changed', { reopened: 'Reopened reason', from: { kind: 'comment' } as any }),
  item(3, 'fix', { fixOpen: 2 }),
  item(4, 'todo', { result: null, reportedAt: null }),
  item(5, 'confirmed'), item(6, 'confirmed'), item(7, 'confirmed'),
  item(8, 'doing'), item(9, 'dropped'),
];
const question: CardQuestion = openQuestion({
  id: 'q-open', cardId: 'c1', title: 'Pick a direction', text: 'Which way should we go?', options: ['Left', 'Right'],
  optionDetails: [{ label: 'Left', description: 'Faster.', recommended: true }, { label: 'Right', description: 'Safer.' }],
});
const answered: CardQuestion = openQuestion({ id: 'q-done', cardId: 'c1', title: 'Done question', text: 'Ready?', options: ['Yes'],
  optionDetails: [{ label: 'Yes' }], answer: 'Yes', answeredAt: at(12) });
const request: CardQuestion = openQuestion({ id: 'q-request', cardId: 'c1', kind: 'request', title: 'Please update', text: 'Update the app.',
  options: null, optionDetails: undefined, withdrawnAt: at(13), withdrawalReason: 'Not needed.' });
const sampleCard: CardDto = cardFixture({
  id: 'c1', number: 12, title: 'Sample card', request: 'Original request body', status: 'review', nodeId: null, modelPreset: null,
  brief: 'Handoff text', items,
  dependsOn: [{ id: 'dep-1', number: 3, title: 'Dependency card', status: 'running', archived: false, met: false },
    { id: 'dep-2', number: 4, title: 'Archived card', status: 'todo', archived: true, met: false }],
  now: { text: 'Working on the screen', turn: 'user', ask: 'Please check the result', updatedAt: at(20), sessionId: 's1' },
});
const detail: CardDetail = detailFixture(sampleCard, {
  questions: [question, answered, request],
  reports: [{ id: 'r1', cardId: 'c1', title: 'Report title', body: 'Report body line', format: 'markdown', createdAt: at(15) }],
  comments: [
    comment({ id: 'cm1', cardId: 'c1', body: 'User comment', createdAt: at(21) }),
    comment({ id: 'cm2', cardId: 'c1', authorKind: 'agent', body: 'Agent comment', createdAt: at(22), itemId: 1 }),
    comment({ id: 'cm3', cardId: 'c1', kind: 'spoken', body: 'Spoken note', createdAt: at(23) }),
    comment({ id: 'cm4', cardId: 'c1', questionId: 'q-open', body: 'Can you say more?', createdAt: at(24) }),
  ],
  notes: Array.from({ length: 7 }, (_, index) => comment({ id: `n${index}`, cardId: 'c1', kind: 'note', sessionId: 's1', authorId: 'roselin',
    body: `Note ${index}`, createdAt: at(30 + index) })),
  nowHistory: [
    { id: 'now-1', text: 'Reading the code', turn: 'agent', ask: null, at: at(2) },
    { id: 'now-2', text: 'Working on the screen', turn: 'user', ask: 'Please check the result', at: at(20) },
  ],
});
const detailApi = () => ({
  getCard: jest.fn().mockResolvedValue(detail),
  getCardProgress: jest.fn().mockResolvedValue({ cardId: 'c1', sessionIds: [], bundles: [] }),
  listCards: jest.fn().mockResolvedValue({ cards: [sampleCard] }),
}) as any;

async function openDetail() {
  const screen = render(<CardDetailContent api={detailApi()} cardId="c1" onClose={jest.fn()} />);
  await waitFor(() => expect(screen.getByTestId('card-timeline')).toBeTruthy());
  await settle();
  return screen;
}

describe.each(['en', 'ja'] as const)('%s card screens', language => {
  beforeEach(() => speak(language));

  test('card detail sheet with every tab', async () => {
    const screen = await openDetail();
    expect(korean(screen)).toEqual([]);
    for (const tab of ['items', 'notes', 'sessions', 'comments']) {
      fireEvent.press(screen.getByTestId(`settings-segment-card-detail-${tab}`));
      await settle();
      expect(korean(screen)).toEqual([]);
    }
    if (language === 'en') {
      expect(text(screen)).toContain('Prerequisite cards');
      expect(text(screen)).toContain('Work history');
    }
  });

  test('card create sheet', async () => {
    const api = {
      listNodes: jest.fn().mockResolvedValue({ nodes: [{ nodeId: 'node-1' }] }),
      listNodeAgents: jest.fn().mockResolvedValue({ agents: [{ id: 'roselin', name: 'roselin', default_preset: 'sol' }] }),
      listModelPresets: jest.fn().mockResolvedValue({ model_presets: [{ id: 'sol', label: 'Sol', available: true }] }),
      createCard: jest.fn().mockRejectedValue(new Error('storage is full')),
    } as any;
    const screen = render(<CardCreateSheet api={api} folderId="folder-1" onClose={jest.fn()} />);
    await settle();
    expect(korean(screen)).toEqual([]);
    fireEvent.changeText(screen.getByTestId('card-create-title-section').findByProps({ editable: true }), 'Sample title');
    await act(async () => { fireEvent.press(screen.getByLabelText(appI18n.t('cards:saveCard'))); });
    await settle();
    expect(korean(screen)).toEqual([]);
    if (language === 'en') expect(text(screen)).toContain('New card');
  });

  test('card status menu with colours', async () => {
    const screen = render(<CardStatusMenu api={{ getCard: jest.fn().mockResolvedValue(detail) } as any} card={sampleCard} onClose={jest.fn()} />);
    await settle();
    expect(korean(screen)).toEqual([]);
    fireEvent.press(screen.getByText(appI18n.t('cards:cardColor', { color: appI18n.t('cards:color.yellow') })));
    expect(korean(screen)).toEqual([]);
    if (language === 'en') expect(text(screen)).toContain('Light pink');
  });

  test('completed card filters', () => {
    const browser = { period: 'custom', setPeriod: jest.fn(), start: '', setStart: jest.fn(), end: '', setEnd: jest.fn(), search: '',
      setSearch: jest.fn(), error: 'read failed', invalidRange: false, loading: false, retry: jest.fn() } as unknown as CompletedBrowser;
    const screen = render(<CompletedCardFilters browser={browser} />);
    expect(korean(screen)).toEqual([]);
    if (language === 'en') expect(text(screen)).toContain('Last 30 days');
  });

  test('post-it card and its context menu', () => {
    const card = cardFixture({ id: 'p1', number: 4, title: 'Sticky card', request: '', status: 'queued', items: items.slice(0, 5),
      dependsOn: [{ id: 'dep-1', number: 3, title: 'Dependency', status: 'running', archived: false, met: false }],
      latestActivity: { kind: 'report', format: 'markdown', body: 'Latest report', createdAt: at(1) },
      now: { text: '', turn: 'user', ask: 'Please answer', updatedAt: at(2), sessionId: 's1' } });
    const screen = render(<PostItCard api={{} as any} card={card} onOpen={jest.fn()} />);
    expect(korean(screen)).toEqual([]);
    screen.unmount();

    const empty = render(<PostItCard api={{} as any} card={cardFixture({ id: 'p2', title: 'Empty card', request: '', assigneeKind: null })} onOpen={jest.fn()} />);
    expect(korean(empty)).toEqual([]);
    const ref = React.createRef<{ openContextMenu(): void }>();
    render(<PostItCard ref={ref} api={{} as any} card={cardFixture({ id: 'p3', title: 'Menu card' })} onOpen={jest.fn()} />);
    act(() => ref.current!.openContextMenu());
    const actions = jest.mocked(showAppContextMenu).mock.calls.at(-1)![0];
    expect(actions.map(action => action.label).filter(label => HANGUL.test(label))).toEqual([]);
  });

  test('card question, answer and actions', () => {
    const open = cardQuestionViewFromDetail(question, detail.comments ?? [], '');
    const closed = cardQuestionViewFromDetail(answered, [], '');
    const done = cardQuestionViewFromDetail(request, [], '');
    const screen = render(<>
      <CardQuestionBody view={open} cardId="c1" portraitUri={null} onChoose={jest.fn()} />
      <CardQuestionActions view={open} onAnswerFreely={jest.fn()} onAskBack={jest.fn()} />
      <CardQuestionActions view={{ ...done, open: true, kind: 'request' }} onAnswerFreely={jest.fn()} onAskBack={jest.fn()} />
      <CardQuestionAnswered view={closed} onAppend={jest.fn()} />
    </>);
    expect(korean(screen)).toEqual([]);
    if (language === 'en') expect(text(screen)).toContain('Recommended');
  });

  test('card check item rows with the confirmed group', async () => {
    const screen = render(<CardCheckItems cardId="c1" items={items} pendingConfirmations={{ 4: { confirmed: false, requestId: 'x' } }}
      initiallyConfirmedIds={[5, 6, 7]} newlyConfirmedIds={[]} onConfirm={jest.fn().mockResolvedValue(true)} onSetTarget={jest.fn()}
      onRecentConfirmation={jest.fn()} paneWidth={390} />);
    await settle();
    expect(korean(screen)).toEqual([]);
    if (language === 'en') expect(text(screen)).toContain('Request a fix');
  });

  test('card now panel, past update and completion prompt', () => {
    const screen = render(<CardNowPanel now={sampleCard.now!} history={detail.nowHistory ?? []} />);
    expect(korean(screen)).toEqual([]);
    fireEvent.press(screen.getByTestId('card-now-previous-arrow'));
    expect(korean(screen)).toEqual([]);
    screen.unmount();
    const done = render(<CardNowPanel now={sampleCard.now!} history={[]} allConfirmed onComplete={jest.fn()} />);
    expect(korean(done)).toEqual([]);
    if (language === 'en') expect(text(done)).toContain('All items confirmed');
  });

  test('card timeline', async () => {
    const screen = render(<CardTimeline detail={detail} onChooseAnswer={jest.fn()}
      questionHandlers={{ portraitUri: null, onChoose: jest.fn(), onAskBack: jest.fn(), onDone: jest.fn() }} />);
    await settle();
    expect(korean(screen)).toEqual([]);
    screen.unmount();
    const plain = render(<CardTimeline detail={detail} onChooseAnswer={jest.fn()} />);
    expect(korean(plain)).toEqual([]);
  });

  test('PAS report window: rail, decide box and thread', async () => {
    windowDims.width = 820;
    const tomorrow = new Date(Date.now() + 24 * 3600_000);
    tomorrow.setHours(9, 0, 0, 0);
    const review = reviewCard('a', 1, { title: 'Review card', request: 'Original request body', items: items.slice(0, 2) });
    const asked = cardFixture({ id: 'q', number: 2, status: 'blocked', blockedKind: 'question', title: 'Question card', request: 'Original request body', assigneeKind: 'session', assigneeSessionId: 's-main' });
    const snoozed = reviewCard('s', 3, { title: 'Snoozed card', snoozedUntil: tomorrow.toISOString() });
    const cards = [review, asked, snoozed, cardFixture({ id: 'r', number: 4, status: 'running', title: 'Running card' }),
      cardFixture({ id: 'h', number: 5, status: 'on_hold', title: 'Held card' })];
    const { screen } = mount({ cards, width: 820, startCardId: 'a', details: {
      a: { comments: [comment({ id: 'c1', cardId: 'a', body: 'User note' }), comment({ id: 'c2', cardId: 'a', authorKind: 'agent', body: 'Agent note' }),
        comment({ id: 'c3', cardId: 'a', kind: 'spoken', body: 'Spoken note' })],
        statusHistory: [{ status: 'review', at: at(11), actorKind: 'agent', sessionId: 's-main' }],
        sessions: [{ agentSessionId: 's-other', agentName: 'selaphiel', createdAt: at(5), updatedAt: at(5) } as any],
        reports: [{ id: 'rp', cardId: 'a', title: 'Report', body: 'Report body', format: 'markdown', createdAt: at(9) }] },
      q: { questions: [openQuestion({ ...question, id: 'qq', cardId: 'q' })] },
    }, entries: [reviewEntry('a', 1, { title: 'Review card' }), questionEntry('q', 2, 'qq', { title: 'Question card' }),
      reviewEntry('s', 3, { title: 'Snoozed card' })] });
    await waitFor(() => expect(screen.getByTestId('pas-report-request')).toBeTruthy());
    await settle();
    expect(korean(screen)).toEqual([]);
    fireEvent.press(screen.getByTestId('pas-report-snooze-trigger'));
    expect(korean(screen)).toEqual([]);
    fireEvent.press(screen.getByTestId('pas-report-open-composer'));
    await settle();
    expect(korean(screen)).toEqual([]);
    fireEvent.press(screen.getByTestId('pas-report-row-q'));
    await waitFor(() => expect(screen.getByTestId('pas-report-ask-back')).toBeTruthy());
    expect(korean(screen)).toEqual([]);
    if (language === 'en') {
      expect(text(screen)).toContain('Needs a decision');
      expect(text(screen)).toContain('Tomorrow at 09:00');
    }
  });
});

test.each([
  ['ko', ['막힘, 질문', '검증 대기', '검수 대기']],
  ['en', ['Question', 'To verify', 'Review']],
  ['ja', ['質問', '検証待ち', 'レビュー']],
  ['zh-Hans', ['受阻, 问题', '待验证', '待审核']],
] as const)('post-it status chip uses the short board words in %s', async (language, words) => {
  await speak(language);
  const cards = [
    cardFixture({ id: 'q', status: 'blocked', blockedKind: 'question' }),
    cardFixture({ id: 'v', status: 'awaiting_verification' }),
    cardFixture({ id: 'r', status: 'review' }),
  ];
  const screen = render(<>{cards.map(card => <PostItCard key={card.id} api={null} card={card} onOpen={jest.fn()} />)}</>);
  cards.forEach((card, index) => expect(within(screen.getByTestId(`postit-status-${card.id}`)).getByText(words[index])).toBeTruthy());
});

test('an open card detail sheet redraws when the language changes', async () => {
  const screen = await openDetail();
  expect(screen.getAllByText('선행 카드').length).toBeGreaterThan(0);
  await speak('en');
  expect(screen.queryByText('선행 카드')).toBeNull();
  expect(screen.getByText('Prerequisite cards')).toBeTruthy();
  expect(korean(screen)).toEqual([]);
});

test('an open PAS report window redraws when the language changes', async () => {
  windowDims.width = 820;
  const { screen } = mount({ cards: [reviewCard('a', 1, { title: 'Review card', request: 'Original request body' })], width: 820, startCardId: 'a',
    entries: [reviewEntry('a', 1, { title: 'Review card' })] });
  await waitFor(() => expect(screen.getByTestId('pas-report-request')).toBeTruthy());
  expect(screen.getByText('결재 대기')).toBeTruthy();
  expect(screen.getByText('원 요청')).toBeTruthy();
  await speak('en');
  expect(screen.queryByText('결재 대기')).toBeNull();
  expect(screen.getByText('Needs a decision')).toBeTruthy();
  expect(screen.getByText('Complete')).toBeTruthy();
  expect(korean(screen)).toEqual([]);
});

test('a known server error code shows the dictionary text and an unknown one the server text', async () => {
  await speak('en');
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const card = cardFixture({ id: 'q', number: 2, status: 'blocked', blockedKind: 'question', title: 'Question card', assigneeKind: 'session', assigneeSessionId: 's-main' });
  const server = fakeServer([card], { q: { questions: [openQuestion({ ...question, id: 'qq', cardId: 'q' })] } });
  const refusal = (code: string, message: string) =>
    new ApiHttpError(`[answer] HTTP 409 — ${code}`, 409, JSON.stringify({ detail: { error: { code, message } } }));
  server.api.answerCardQuestion = jest.fn()
    .mockRejectedValueOnce(refusal('CARD_QUESTION_CLOSED', '이미 닫힌 질문입니다'))
    .mockRejectedValueOnce(refusal('SOME_NEW_CODE', 'The server explains itself.'));
  const { screen } = mount({ cards: [card], server, startCardId: 'q', entries: [questionEntry('q', 2, 'qq', { title: 'Question card' })] });
  await waitFor(() => expect(screen.getByTestId('pas-report-ask-back')).toBeTruthy());
  await act(async () => { fireEvent.press(within(screen.getByTestId('pas-report-stamps-primary')).getByText('Left', { exact: false })); });
  await waitFor(() => expect(screen.getByTestId('pas-report-action-error').props.children).toBe('This question is already closed.'));
  await act(async () => { fireEvent.press(within(screen.getByTestId('pas-report-stamps-primary')).getByText('Left', { exact: false })); });
  await waitFor(() => expect(screen.getByTestId('pas-report-action-error').props.children).toBe('The server explains itself.'));
});
