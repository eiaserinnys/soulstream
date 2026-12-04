import type { CardComment, CardDetail, CardDto, CardQuestion } from '../../api/cardTypes';
import { cardFixture } from '../../test-support/cards';
import { buildThread } from '../pas-report-thread-model';

const card = (patch: Partial<CardDto> & { id: string }): CardDto => cardFixture({
  number: 1, status: 'review', createdAt: '2026-11-25T01:00:00.000Z', updatedAt: '2026-11-25T02:00:00.000Z',
  assigneeKind: 'session', assigneeSessionId: 's-main', ...patch,
});
const comment = (patch: Partial<CardComment> & { id: string; createdAt: string }): CardComment => ({
  cardId: 'c1', authorKind: 'user', authorId: 'u', sessionId: null, kind: 'comment', body: '글', ...patch,
});







describe('buildThread', () => {
  const question: CardQuestion = { id: 'q1', cardId: 'c1', sessionId: 's-main', text: '어느 쪽?', options: ['가', '나'], answer: null, askedAt: '2026-11-25T03:00:00.000Z' };
  const detail = (patch: Partial<CardDetail> = {}): CardDetail => ({
    card: card({ id: 'c1' }), reports: [], questions: [], sessions: [], comments: [], notes: [], nowHistory: [], ...patch,
  });
  it('노트를 제외하고 내용 없는 상황판은 질문을 표시한다', () => {
    const thread = buildThread(detail({
      nowHistory: [{ id: 'now-1', text: '', turn: 'agent', ask: '확인이 필요해요', at: '2026-11-25T01:30:00.000Z' } as never],
      notes: [comment({ id: 'note', kind: 'note', body: '비공개 노트', createdAt: '2026-11-25T02:00:00.000Z' })],
    }));
    expect(thread).toContainEqual(expect.objectContaining({ id: 'now-1', kind: 'milestone', text: '확인이 필요해요' }));
    expect(thread).not.toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'notes' })]));
  });
  it('경과 묶음을 해당 상황판 바로 뒤에 둔다', () => {
    const at = '2026-11-25T01:30:00.000Z';
    const milestone = { id: 'm1', text: '진행', turn: 'agent', ask: null, at };
    const thread = buildThread(detail({ nowHistory: [milestone as never], progress: { cardId: 'c1', sessionIds: [], bundles: [{ milestone, entries: [{ sessionId: 's', eventId: 1, startedAt: at, at, text: '경과', truncated: false }] }] } } as never));
    const index = thread.findIndex(item => item.id === 'm1');
    expect(index).toBeGreaterThanOrEqual(0);
    expect(thread[index + 1]).toMatchObject({ kind: 'progress', entries: [{ text: '경과' }] });
  });
  it('상세 이력에서 빠진 옛 이정표도 글 사이의 원래 시각에 둔다', () => {
    const at = '2026-11-25T01:30:00.000Z';
    const milestone = { id: 'old', text: '진행', turn: 'agent', ask: null, at };
    const thread = buildThread(detail({ comments: [comment({ id: 'before', createdAt: '2026-11-25T01:20:00.000Z' }), comment({ id: 'after', createdAt: '2026-11-25T01:40:00.000Z' })],
      progress: { cardId: 'c1', sessionIds: [], bundles: [{ milestone, entries: [{ sessionId: 's', eventId: 1, startedAt: at, at, text: '경과', truncated: false }] }] } }));
    expect(thread.filter(item => item.kind !== 'request').map(item => item.kind === 'comments' ? item.comments[0].id : item.id)).toEqual(['before', 'old', 'progress:old', 'after']);
  });
  const session = (id: string, agentId: string, createdAt: string, agentName?: string) =>
    ({ agentSessionId: id, agentId, agentName, displayName: null, status: 'running', createdAt, updatedAt: createdAt }) as unknown as CardDetail['sessions'][number];
  it('원 요청, 이정표, 커멘트를 시간순으로 한 줄기에 둔다', () => {
    const thread = buildThread(detail({
      nowHistory: [{ id: 'now', text: '조사 중', turn: 'agent', ask: null, at: '2026-11-25T01:30:00.000Z' }],
      statusHistory: [{ status: 'review', at: '2026-11-25T01:45:00.000Z', actorKind: 'agent', sessionId: 's-main' }],
      sessions: [session('s-main', 'roselin', '2026-11-25T01:10:00.000Z'), session('s-sub', 'selaphiel', '2026-11-25T01:20:00.000Z', '세라피엘')],
      comments: [comment({ id: 'm1', createdAt: '2026-11-25T01:50:00.000Z' })],
    }));
    expect(thread.map(item => item.kind === 'milestone' ? `milestone:${item.text}` : item.kind)).toEqual([
      'request', 'milestone:위임: 세라피엘', 'milestone:조사 중', 'milestone:상태: 검수 대기', 'comments',
    ]);
  });
  it('statusHistory가 없는 응답은 그 이정표만 뺀다', () => {
    const thread = buildThread(detail({ nowHistory: [{ id: 'now', text: '조사 중', turn: 'agent', ask: null, at: '2026-11-25T01:30:00.000Z' }] }));
    expect(thread.filter(item => item.kind === 'milestone')).toHaveLength(1);
  });
  it('노트가 커멘트 사이에 있어도 스레드에 보이지 않는다', () => {
    const thread = buildThread(detail({ comments: [
      comment({ id: 'n1', createdAt: '2026-11-25T02:00:00.000Z', kind: 'note', authorKind: 'agent' }),
      comment({ id: 'n2', createdAt: '2026-11-25T02:01:00.000Z', kind: 'note', authorKind: 'agent' }),
      comment({ id: 'm1', createdAt: '2026-11-25T02:02:00.000Z' }),
      comment({ id: 'n3', createdAt: '2026-11-25T02:03:00.000Z', kind: 'note', authorKind: 'agent' }),
    ] }));
    expect(thread.map(item => item.kind)).toEqual(['request', 'comments']);
  });
  it('질문 글타래의 커멘트는 질문 블록에 두고 따로 세우지 않는다', () => {
    const thread = buildThread(detail({ questions: [question], comments: [comment({ id: 't1', createdAt: '2026-11-25T03:05:00.000Z', questionId: 'q1' })] }));
    expect(thread.map(item => item.kind)).toEqual(['request', 'question']);
  });
  it('같은 상황판 문구는 한 번만 둔다', () => {
    const same = { id: 'now', text: '같음', turn: 'agent' as const, ask: null, at: '2026-11-25T01:30:00.000Z' };
    expect(buildThread(detail({ nowHistory: [same, same] })).filter(item => item.kind === 'milestone')).toHaveLength(1);
  });
});
