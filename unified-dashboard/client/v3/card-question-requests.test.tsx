/** @vitest-environment happy-dom */
import { act } from 'react';
import { type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDashboardStore } from '@seosoyoung/soul-ui';
import { useCardStore } from '@seosoyoung/soul-ui/cards/card-store';
import type { CardComment, CardDetail, CardQuestion } from '@seosoyoung/soul-ui/cards/card-types';
import { CardDetailPane } from './CardDetailPane';
import { cardDetailTargetScope, clearCardQuestionTarget } from './card-question-target';
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";

vi.mock('./useCardSessionPages', async original => ({ ...await original<typeof import('./useCardSessionPages')>(), useCardSessionPages: () => ({ sessions: [], loading: false }) }));
vi.mock('@seosoyoung/soul-ui/cards/CardSessionVirtualList', () => ({ CardSessionVirtualList: ({ data, itemContent }: any) => <div>{data.map((row: any, index: number) => <div key={index}>{itemContent(index, row)}</div>)}</div> }));
vi.mock('@seosoyoung/soul-ui', async original => ({
  ...await original<typeof import('@seosoyoung/soul-ui')>(),
  useAuth: () => ({ user: null }), useSessionListProvider: () => ({ sessions: [], loading: false }),
}));

const askedAt = '2026-11-12T05:10:00.000Z';
const question: CardQuestion = {
  id: 'q', title: '에이전트 접속 비밀값을 숨길까요?', text: '실행 명령에 비밀값 9개가 그대로 적힙니다.',
  kind: 'choice', options: ['파일로 옮기기', '그대로 두기'],
  optionDetails: [
    { label: '파일로 옮기기', description: '파일 위치만 남깁니다.', recommended: true },
    { label: '그대로 두기' },
  ],
  answer: null, askedAt, answeredAt: null, selectedOption: null,
};
const request: CardQuestion = {
  ...question, id: 'q-request', title: '아이폰 앱을 업데이트해 주십시오', kind: 'request',
  options: ['했어'], optionDetails: [], attachments: [],
};
const card = {
  id: 'inherit', folderId: 'f', number: 1132, title: '카드 제목', request: '요청', brief: '', status: 'blocked', blockedKind: 'question',
  blockedDetail: null, positionKey: 'a', queuePositionKey: null, assigneeKind: 'agent', assigneeAgentId: 'agent-q', assigneeUserId: null,
  assigneeSessionId: 'session', nodeId: 'node', modelPreset: 'sol', version: 1, attachments: [], archived: false, createdAt: askedAt, updatedAt: askedAt,
} as CardDetail['card'];
const detailOf = (questions: CardQuestion[], comments: CardComment[] = []): CardDetail => ({
  card, sessions: [], questions, comments, notes: [], nowHistory: [], reports: [],
});
describe('card question request bodies', () => {
  const cardRow = { ...card, id: 'card-1' };
  const savedComment: CardComment = { id: 'c-question', cardId: 'card-1', authorKind: 'user', authorId: 'sample', sessionId: null, kind: 'comment', questionId: 'q-1', body: '되묻습니다', createdAt: askedAt };
  let request: ReturnType<typeof vi.fn>;
  const respond = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  beforeEach(() => {
    useCardStore.getState().reset();
    request = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/cards/card-1/questions/q-1/answer')) return respond({});
      if (url.endsWith('/api/cards/card-1/comments')) return respond(savedComment);
      if (url.endsWith('/api/cards/card-1')) return respond({ card: cardRow });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', request);
  });
  afterEach(() => vi.unstubAllGlobals());
  const sent = (path: string) => request.mock.calls.find(([input]) => String(input).endsWith(path))!;
  const body = (path: string) => JSON.parse(String((sent(path)[1] as RequestInit).body));

  it('sends a choice answer with mode and option', async () => {
    await useCardStore.getState().mutate('card-1', '/questions/q-1/answer', { mode: 'choice', option: '파일로 옮기기' });
    expect(sent('/api/cards/card-1/questions/q-1/answer')[1]).toMatchObject({ method: 'POST' });
    expect(body('/api/cards/card-1/questions/q-1/answer')).toEqual({ mode: 'choice', option: '파일로 옮기기', idempotencyKey: expect.any(String) });
  });

  it('sends a free-text answer with mode text', async () => {
    await useCardStore.getState().mutate('card-1', '/questions/q-1/answer', { mode: 'text', answer: '파일로 옮기기만 빼고 진행' });
    expect(body('/api/cards/card-1/questions/q-1/answer')).toEqual({ mode: 'text', answer: '파일로 옮기기만 빼고 진행', idempotencyKey: expect.any(String) });
  });

  it('binds a question comment with questionId', async () => {
    const saved = await useCardStore.getState().addComment('card-1', '되묻습니다', 'key-1', undefined, 'q-1');
    expect(body('/api/cards/card-1/comments')).toEqual({ body: '되묻습니다', idempotencyKey: 'key-1', questionId: 'q-1' });
    expect(saved.questionId).toBe('q-1');
    expect(sent('/api/cards/card-1')).toBeUndefined();
  });
});

describe('card detail question actions', () => {
  let container: HTMLDivElement; let root: Root;
  let mutate: ReturnType<typeof vi.fn>; let addComment: ReturnType<typeof vi.fn>;
  const textarea = () => container.querySelector('textarea')!;
  const bar = () => container.querySelector<HTMLElement>('[data-testid="card-decide-bar"]')!;
  const exact = (name: string) => [...bar()?.querySelectorAll<HTMLButtonElement>('button') ?? []]
    .find(node => (node.getAttribute('aria-label') ?? node.textContent) === name)!;
  const choice = (label: string) => [...bar().querySelectorAll<HTMLButtonElement>('button')]
    .find(node => node.textContent?.startsWith(label))!;
  const timelineButtons = () => [...container.querySelectorAll<HTMLButtonElement>('.v3-card-timeline button')]
    .map(node => node.textContent ?? '').filter(text => /파일로 옮기기|그대로 두기|했어|되묻기|다르게 답하기/.test(text));
  const unfold = async () => act(() => container.querySelector<HTMLButtonElement>('[data-card-instruct]')!.click());
  const type = async (value: string) => {
    const input = textarea();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value);
    await act(() => input.dispatchEvent(new Event('input', { bubbles: true })));
  };
  const send = async () => act(async () => {
    textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    await Promise.resolve(); await Promise.resolve();
  });
  const render = async (questions: CardQuestion[], comments: CardComment[] = [], planAdvance?: (id: string) => (() => void) | null, row = card) => {
    const detail = { ...detailOf(questions, comments), card: row };
    useCardStore.setState({ byId: { inherit: row }, details: { inherit: detail }, loadCard: vi.fn().mockResolvedValue(detail), mutate, addComment });
    await act(() => root.render(<CardDetailPane cardId="inherit" folders={[]} planAdvance={planAdvance} onClose={() => {}} onOpenSession={() => {}} />));
  };
  beforeEach(() => {
    vi.stubGlobal('PointerEvent', MouseEvent);
    useDashboardStore.setState({ drafts: {} });
    enableReactAct();
    clearCardQuestionTarget(cardDetailTargetScope('inherit'));
    mutate = vi.fn().mockResolvedValue(undefined);
    addComment = vi.fn().mockResolvedValue(undefined);
    ({ container, root } = createDomView());
  });
  afterEach(async () => { await act(() => root.unmount()); container.remove(); clearCardQuestionTarget(cardDetailTargetScope('inherit')); useCardStore.getState().reset(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it.each([true, false])('checks for a newly opened question before advancing (%s)', async (opensPreview) => {
    const advance = vi.fn();
    await render([question], [], () => advance);
    const preview = { ...question, id: 'preview', options: ['보내기'], optionDetails: [] };
    const refreshed = detailOf([
      { ...question, answer: '초안', answeredAt: askedAt },
      ...(opensPreview ? [preview] : []),
    ]);
    mutate.mockImplementationOnce(async () => {
      vi.mocked(useCardStore.getState().loadCard).mockResolvedValue(refreshed);
    });
    await act(() => exact('다르게 답하기').click());
    await type('초안');
    await send();
    expect(advance).toHaveBeenCalledTimes(opensPreview ? 0 : 1);
  });

  it('hides ask-back and the waiting indicator when neither side has a session', async () => {
    const comment: CardComment = {
      id: 'unrouted-comment', cardId: card.id, authorKind: 'user', authorId: 'user', sessionId: null,
      kind: 'comment', questionId: question.id, body: '이전 질문', createdAt: askedAt,
    };
    await render([{ ...question, sessionId: null }], [comment], undefined, { ...card, assigneeSessionId: null });
    expect(container.querySelector('[data-card-ask-back]')).toBeNull();
    expect(container.querySelector('.v3-card-question-waiting-chip, [data-waiting]')).toBeNull();
  });

  it('offers the open choices on the decide bar and leaves the timeline read-only', async () => {
    await render([question]);
    const recommended = choice('파일로 옮기기'), other = choice('그대로 두기');
    expect(recommended.textContent).toContain('권함');
    expect(recommended.className).toContain('bg-gradient-to-b');
    expect(other.textContent).not.toContain('권함');
    expect(other.className).not.toContain('bg-gradient-to-b');
    expect(timelineButtons()).toEqual([]);
    const entry = container.querySelector('.v3-card-timeline .v3-card-question-body')!;
    expect(entry.textContent).toContain('파일로 옮기기');
    expect(entry.textContent).toContain('파일 위치만 남깁니다.');
    expect(entry.textContent).toContain('권함');
  });

  it('sends a one-press choice and puts the append target row above the composer', async () => {
    await render([question]);
    mutate.mockImplementationOnce(async () => {
      useCardStore.setState({ details: { inherit: detailOf([{ ...question, answer: '파일로 옮기기', selectedOption: '파일로 옮기기', answeredAt: askedAt }]) } });
    });
    await act(async () => { choice('파일로 옮기기').click(); await Promise.resolve(); });
    expect(mutate).toHaveBeenCalledWith('inherit', '/questions/q/answer', { mode: 'choice', option: '파일로 옮기기' },"POST",expect.any(Function));
    await unfold();
    expect(container.querySelector<HTMLElement>('[data-card-input-target]')?.textContent).toContain('덧붙이기');
    expect(textarea().getAttribute('placeholder')).toBe('덧붙일 말');
    await type('옮긴 뒤 알려 주세요');
    await send();
    expect(addComment).toHaveBeenCalledWith('inherit', '옮긴 뒤 알려 주세요', expect.any(String), undefined, 'q',expect.any(Function));
  });

  it('sends the open question composer as a text answer', async () => {
    await render([question]);
    expect(container.querySelector('.v3-card-question-title')?.textContent).toBe(question.title);
    expect(container.querySelector('textarea')).toBeNull();
    await act(() => exact('다르게 답하기').click());
    expect(exact('다르게 답하기')).toBeUndefined();
    expect(textarea().getAttribute('placeholder')).toBe('다르게 답하기');
    await type('파일로 옮기기만 빼고 진행');
    await send();
    expect(mutate).toHaveBeenCalledWith('inherit', '/questions/q/answer', { mode: 'text', answer: '파일로 옮기기만 빼고 진행' },"POST",expect.any(Function));
    expect(addComment).not.toHaveBeenCalled();
  });

  it('targets a thread reply above the composer and focuses it', async () => {
    await render([question]);
    await act(() => exact('되묻기').click());
    expect(container.querySelector<HTMLElement>('[data-card-input-target]')?.textContent).toContain('되묻기');
    expect(textarea().getAttribute('placeholder')).toBe('물어볼 것');
    expect(document.activeElement).toBe(textarea());
    await type('이건 무슨 뜻인가요?');
    await send();
    expect(addComment).toHaveBeenCalledWith('inherit', '이건 무슨 뜻인가요?', expect.any(String), undefined, 'q',expect.any(Function));
  });

  it('sends 했어 as a choice without an append target', async () => {
    await render([request]);
    expect(container.querySelector('.v3-card-question-choices')).toBeNull();
    expect(timelineButtons()).toEqual([]);
    await act(async () => { exact('했어').click(); await Promise.resolve(); });
    expect(mutate).toHaveBeenCalledWith('inherit', '/questions/q-request/answer', { mode: 'choice', option: '했어' },"POST",expect.any(Function));
    expect(container.textContent).not.toContain('덧붙이기');
  });

  it('keeps an ordinary comment whose questionId is null and folds question replies into the thread', async () => {
    // 서버는 SELECT * 행을 그대로 내보내 보통 커멘트도 questionId: null로 온다.
    // undefined만 걸러 내면 실제 응답에서 커멘트 탭이 통째로 비어 버린다.
    const ordinary: CardComment = {
      id: 'c-ordinary', cardId: 'inherit', authorKind: 'agent', authorId: 'agent-q', sessionId: null,
      kind: 'comment', questionId: null, body: '실행 명령에 실린 값을 세었습니다.', createdAt: askedAt,
    };
    const reply: CardComment = {
      ...ordinary, id: 'c-reply', authorKind: 'user', authorId: 'sample', questionId: 'q', body: '되묻는 말입니다.', createdAt: askedAt,
    };
    await render([question], [ordinary, reply]);
    const entries = [...container.querySelectorAll('[data-card-entry="커멘트"]')];
    expect(entries).toHaveLength(1);
    expect(entries[0]!.textContent).toContain('실행 명령에 실린 값을 세었습니다.');
    expect(container.querySelector('.v3-card-question-thread')?.textContent).toContain('되묻는 말입니다.');
  });
});
