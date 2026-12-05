import { fireEvent, render } from '@testing-library/react-native';
import { CardSessionLine } from '../CardSessionLine';
import { LIGHT_COLORS } from '../../../theme/colors';

jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');

it('줄 폭에 따라 칩을 표시하고 세션을 연다', () => {
  const open = jest.fn();
  const session = { agentSessionId: 'child', agentName: '라온빈', displayName: null, agentId: 'agent-q', nodeId: 'node-1', modelLabel: 'Codex Quebec', status: 'running', createdAt: '', updatedAt: '', lastActivity: { kind: 'text', text: '작업 중', at: '' } } as const;
  const screen = render(<CardSessionLine session={session} surfaceColor={LIGHT_COLORS.background} onOpenSession={open} />);
  const row = screen.getByLabelText('라온빈 세션 열기');
  fireEvent(row, 'layout', { nativeEvent: { layout: { width: 400 } } });
  expect(screen.queryByText('라온빈')).toBeNull();
  expect(screen.queryByText('node-1')).toBeNull();
  expect(screen.queryByText('Codex Quebec')).toBeNull();
  expect(screen.getByText('실행 중')).toBeTruthy();
  expect(screen.getByText('작업 중')).toBeTruthy();
  fireEvent(row, 'layout', { nativeEvent: { layout: { width: 700 } } });
  expect(screen.getByText('라온빈')).toBeTruthy();
  expect(screen.getByText('node-1')).toBeTruthy();
  expect(screen.getByText('Codex Quebec')).toBeTruthy();
  fireEvent.press(row);
  expect(open).toHaveBeenCalledWith('child');
});
