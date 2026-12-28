import { render } from '@testing-library/react-native';
import { cardFixture } from '../../../test-support/cards';
import { PersistentCardNotice } from '../PersistentCardNotice';

it.each([['no_report', 'authWait', '로그인 대기'], ['no_report', 'assigneeError', '막힘']] as const)(
  'names the current status for %s / %s',
  (blockedKind, code, label) => {
    const card = cardFixture({
      id: 'unread', status: 'blocked', blockedKind,
      statusChangedAt: '2026-10-01T00:00:00Z',
      now: { text: '', turn: 'outside', ask: null, sessionId: 'session', updatedAt: '2026-10-01T00:00:00Z', system: { code } },
    });
    const view = render(<PersistentCardNotice cards={[card]} unreadIds={new Set([card.id])} onOpenCard={jest.fn()} />);
    expect(view.getByText(`「${label}」 상태가 되었습니다.`)).toBeTruthy();
  },
);
