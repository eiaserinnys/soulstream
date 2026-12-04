import { fireEvent, render } from '@testing-library/react-native';
import { CardTimeline } from '../CardTimeline';
import { cardFixture } from '../../../test-support/cards';

jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');
jest.mock('../PlannerMarkdownText', () => ({ PlannerMarkdownText: ({ markdown }: { markdown: string }) => require('react').createElement(require('react-native').Text, null, markdown) }));

it('중간 작업을 접고 담당에 닿는 실행 세션만 아래 트리에 둔다', () => {
  const at = (minute: string) => `2026-12-04T00:${minute}:00Z`;
  const session = (id: string, parent: string | null, status: string, minute: string) => ({ agentSessionId: id, agentName: id, displayName: id, agentId: id, callerSessionId: parent, status, createdAt: at(minute), updatedAt: at(minute) });
  const main = session('담당', null, 'running', '01');
  const done = session('완료', '담당', 'completed', '03');
  const child = session('하위', '담당', 'running', '04');
  const grandchild = session('손자', '하위', 'running', '05');
  const orphan = session('독립', 'else', 'running', '06');
  const detail = { card: cardFixture({ id: 'card', request: '지시', assigneeSessionId: '담당', createdAt: at('00') }), sessions: [main, done, child], descendantSessions: [grandchild, orphan], questions: [],
    comments: [{ id: 'c', cardId: 'card', authorKind: 'user', authorId: 'u', sessionId: null, kind: 'comment', body: '대화', createdAt: at('02') }],
    reports: [{ id: 'r', cardId: 'card', title: '보고', body: '완료', format: 'markdown', createdAt: at('12') }],
    nowHistory: [{ id: 'm', text: '이정표', at: at('07') }], progress: { cardId: 'card', sessionIds: [], bundles: [{ milestone: null, entries: ['08', '09', '10'].map((minute, i) => ({ sessionId: '담당', eventId: i, startedAt: at(minute), at: at(minute), text: `경과 ${i}`, truncated: false })) }] } } as any;
  const screen = render(<CardTimeline detail={detail} onChooseAnswer={() => {}} onOpenSession={() => {}} />);
  const toggle = screen.getByRole('button', { name: /중간 작업 \d+건/ });
  expect(toggle.props.accessibilityState.expanded).toBe(false);
  expect(screen.queryByText(/경과 \d+건/)).toBeNull();
  expect(screen.queryByTestId('card-timeline-kind-comment')).toBeNull();
  expect(screen.getAllByTestId(/card-active-session-/).map(item => item.props.testID)).toEqual(['card-active-session-담당', 'card-active-session-하위', 'card-active-session-손자']);
  fireEvent.press(toggle);
  expect(screen.getByLabelText('독립 세션 열기')).toBeTruthy();
  expect(screen.getByText(/이정표/)).toBeTruthy();
  expect(screen.getByText('경과 0')).toBeTruthy();
});

it.each([4, 5])('마지막 작업 %i건은 앞부분만 이전 작업으로 접는다', count => {
  const nowHistory = Array.from({ length: count }, (_, i) => ({
    id: `m${i}`, text: `마지막 작업 ${i + 1}`, at: `2026-12-04T00:0${i + 1}:00Z`,
  }));
  const detail = { card: cardFixture({ createdAt: '2026-12-04T00:00:00Z' }), nowHistory,
    sessions: [], reports: [], questions: [] } as any;
  const screen = render(<CardTimeline detail={detail} onChooseAnswer={() => {}} />);
  const visible = () => screen.getAllByText(/마지막 작업 \d/).map(node => String(node.props.children.at(-1)));
  if (count === 4) {
    expect(screen.queryByRole('button', { name: /이전 작업|중간 작업/ })).toBeNull();
    expect(visible()).toEqual(nowHistory.map(item => item.text));
  } else {
    const toggle = screen.getByRole('button', { name: '이전 작업 2건' });
    expect(toggle.props.accessibilityState.expanded).toBe(false);
    expect(visible()).toEqual(nowHistory.slice(2).map(item => item.text));
    fireEvent.press(toggle);
    expect(screen.getByRole('button', { name: '이전 작업 2건' }).props.accessibilityState.expanded).toBe(true);
    expect(visible()).toEqual(nowHistory.map(item => item.text));
  }
});

it('가장 최근 경과 뒤에 이정표가 네 건 있어도 토글을 열기 전에 경과 전문이 보인다', () => {
  const at = (minute: number) => `2026-12-04T00:0${minute}:00Z`;
  const detail = {
    card: cardFixture({ id: 'card', createdAt: at(0) }),
    sessions: [], reports: [], questions: [],
    nowHistory: [1, 2, 4, 5, 6, 7].map(minute => ({
      id: `m${minute}`, text: `이정표 ${minute}`, at: at(minute), ask: null, turn: 'agent' as const,
    })),
    progress: { cardId: 'card', sessionIds: ['s'], bundles: [{
      milestone: null, entries: [{
        sessionId: 's', eventId: 1, startedAt: at(3), at: at(3), text: '최근 경과 전문', truncated: false,
      }],
    }] },
  };
  const screen = render(<CardTimeline detail={detail} onChooseAnswer={() => {}} />);
  expect(screen.getByText('최근 경과 전문')).toBeTruthy();
  expect(screen.getByRole('button', { name: '이전 작업 2건' }).props.accessibilityState.expanded).toBe(false);
  expect(screen.queryByText(/이정표 2$/)).toBeNull();
  expect(screen.getByText(/이정표 7$/)).toBeTruthy();
});
