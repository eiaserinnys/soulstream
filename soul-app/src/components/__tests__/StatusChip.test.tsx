import { StyleSheet } from 'react-native';
import { render } from '@testing-library/react-native';
import { CardStatusChip } from '../planner/CardRow';
import { LIGHT_COLORS } from '../../theme/colors';
import { withAlphaColor } from '../StatusPulseDecoration';
import { STATUS_DOT_SIZE } from '../chat/StatusDot';

jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');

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
