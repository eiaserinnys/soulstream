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
