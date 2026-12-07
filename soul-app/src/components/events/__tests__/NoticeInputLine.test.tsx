import { fireEvent, render } from '@testing-library/react-native';
import type { SessionEvent } from '../../../api/types';
import { EventRenderer } from '../EventRenderer';
import { NoticeInputLinesProvider } from '../NoticeInputLine';

const SYSTEM_TEXT = '[하위 세션 확인]\n하위 세션의 응답이 없습니다.\n\n세션: 표본 세션';

function input(type: 'user_message' | 'intervention_sent', callerInfo: object, text = SYSTEM_TEXT): SessionEvent {
  return { id: '7', type, data: { text, caller_info: callerInfo } } as SessionEvent;
}

function renderInput(event: SessionEvent, pas: boolean) {
  const row = <EventRenderer event={event} sessionId="session-1" presentation="manuscript" />;
  return render(pas ? <NoticeInputLinesProvider>{row}</NoticeInputLinesProvider> : row);
}

test.each(['user_message', 'intervention_sent'] as const)(
  'PAS의 system %s 입력은 이름표와 요약 한 줄이고 누르면 본문이 보인다', type => {
    const screen = renderInput(input(type, { source: 'system' }), true);

    expect(screen.getByText('하위 세션 확인')).toBeTruthy();
    expect(screen.getByText('하위 세션의 응답이 없습니다.')).toBeTruthy();
    expect(screen.queryByTestId('user-message-bubble')).toBeNull();
    const line = screen.getByTestId('notice-input-line');
    expect(line.props.accessibilityState).toEqual({ expanded: false });

    fireEvent.press(line);

    expect(screen.getByTestId('notice-input-line').props.accessibilityState).toEqual({ expanded: true });
    expect(screen.getByTestId('user-message-text').props.children).toBe(SYSTEM_TEXT);
  },
);

test('직접 쓴 글은 PAS에서도 말풍선이다', () => {
  const screen = renderInput(input('user_message', { source: 'soul-app', user_id: 'user@example.com' }, '직접 쓴 글'), true);

  expect(screen.queryByTestId('notice-input-line')).toBeNull();
  expect(screen.getByTestId('user-message-bubble')).toBeTruthy();
});

test('PAS 표시가 없으면 system 입력도 말풍선이다', () => {
  const screen = renderInput(input('intervention_sent', { source: 'system' }), false);

  expect(screen.queryByTestId('notice-input-line')).toBeNull();
  expect(screen.getByTestId('user-message-bubble')).toBeTruthy();
});
