import { render, waitFor } from '@testing-library/react-native';
import { ChatBody } from '../ChatBody';
import { useChatStore } from '../../../store/chatStore';
import { useSessionStore } from '../../../store/sessionStore';
import { useSettingsStore } from '../../../store/settingsStore';

jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');
jest.mock('react-native-enriched-markdown', () => ({ EnrichedMarkdownText: 'Text', EnrichedMarkdownTextInput: 'TextInput' }));
jest.mock('@react-native-community/slider', () => 'View');
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn() }));
jest.mock('../../../hooks/useSSEStream', () => ({ ...jest.requireActual('../../../hooks/useSSEStream'), useSSEStream: jest.fn() }));
jest.mock('../../../api/client', () => ({ createApiClient: () => ({ getSessionsByIds: async () => [], sessionEventsUrl: () => '', getQueue: async () => ({ messages: [] }) }) }));
jest.mock('../SessionStoryPanel', () => ({ SessionStoryPanel: () => null }));
jest.mock('../RealtimeVoiceControls', () => ({ RealtimeVoiceControls: () => null }));

const row = (id: string, status: string, title: string) => ({ id, type: 'report_timeline' as const,
  data: { line_key: id, card_id: `card-${id}`, card_number: 1, title, detail: '', status } });
test('PAS만 카드 상태 줄을 숨기고 질문과 보고 줄은 남긴다', async () => {
  useSettingsStore.setState({ serverUrl: 'https://public.test', serverType: 'soul-server', nodeId: 'node' });
  useSessionStore.setState({ sessions: { one: { agentSessionId: 'one', nodeId: 'node', displayName: '대화', status: 'completed', createdAt: '', updatedAt: '' } } });
  useChatStore.setState({ eventsBySession: { one: [row('status', 'running', '상태 줄'), row('question', 'question', '질문 줄'), { ...row('report', 'report', '보고 줄'), data: { ...row('report', 'report', '보고 줄').data, card_id: null } }] } });
  const screen = render(<ChatBody sessionId="one" active={false} hideCardStatusTimelineRows showSessionAuxiliary={false} />);
  await waitFor(() => expect(screen.getByText('질문 줄')).toBeTruthy());
  expect(screen.getByText('보고 줄')).toBeTruthy();
  expect(screen.queryByText('상태 줄')).toBeNull();
  screen.rerender(<ChatBody sessionId="one" active={false} showSessionAuxiliary={false} />);
  await waitFor(() => expect(screen.getByText('상태 줄')).toBeTruthy());
});
