import { ReportTimelineRow } from "../chat/ReportTimelineRow";
import { useCardStore } from "../../store/cardStore";
import { cardFixture } from "../../test-support/cards";
import { StyleSheet } from 'react-native';
import { render } from '@testing-library/react-native';
import { CardStatusChip } from '../planner/CardRow';
import { LIGHT_COLORS } from '../../theme/colors';
import { withAlphaColor } from '../StatusPulseDecoration';
import { STATUS_DOT_SIZE } from '../chat/StatusDot';

test('CardStatusChip detail은 범용 칩으로 옮긴 뒤에도 같은 바탕, 곡률, 여백, 점, 굵기다', () => {
  const screen = render(<CardStatusChip detail testID="chip" card={{ id: 'card-1', status: 'running', blockedKind: null }} />);
  const chip = screen.getByTestId('chip');
  expect(StyleSheet.flatten(chip.props.style)).toEqual(expect.objectContaining({
    backgroundColor: withAlphaColor(LIGHT_COLORS.statusRunning, 0.12),
    borderRadius: 999,
    paddingHorizontal: 4,
    paddingVertical: 2,
    fontWeight: '700',
    color: LIGHT_COLORS.successText,
  }));
  expect(screen.UNSAFE_getByType('Ionicons' as never).props).toEqual(expect.objectContaining({ name: 'ellipse', size: STATUS_DOT_SIZE, color: LIGHT_COLORS.successText }));
  expect(chip.props.children.flat().filter((part: unknown) => typeof part === 'string').join('')).toContain('실행');
});

test('sign-in wait overrides a supplied blocked label', () => {
  const card = { id: 'waiting', status: 'blocked', blockedKind: 'no_report' } as const;
  const now = { text: '', turn: 'outside', ask: null, sessionId: 'worker', updatedAt: '', system: { code: 'authWait' } } as const;
  const screen = render(<><CardStatusChip card={{ ...card, now }} label="막힘" /><CardStatusChip card={card} label="막힘" /></>);
  expect(screen.getByText(/로그인 대기/)).toBeTruthy();
  expect(screen.getByText(/막힘/)).toBeTruthy();
});

test('report timeline keeps the live sign-in wait when replacing a recorded status', () => {
  const card = cardFixture({
    id: 'waiting', status: 'blocked', blockedKind: 'no_report',
    now: { text: 'Waiting', turn: 'outside', ask: null, sessionId: 'worker', updatedAt: '', system: { code: 'authWait' } },
  });
  useCardStore.setState({ rows: { waiting: card } });
  const screen = render(<ReportTimelineRow line={{
    line_key: 'waiting', card_id: 'waiting', card_number: 1, title: 'Task', detail: '', status: 'running',
  }} />);
  expect(screen.getByText(/로그인 대기/)).toBeTruthy();
});
