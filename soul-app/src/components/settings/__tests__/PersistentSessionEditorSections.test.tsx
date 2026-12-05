import { act, configure, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { Alert, Text, type AlertButton } from 'react-native';

configure({ asyncUtilTimeout: 5000 });

const mockDimensions = { width: 390, height: 844, scale: 1, fontScale: 1 };
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ __esModule: true, default: () => mockDimensions }));
jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');
jest.mock('../../../api/client', () => ({ createApiClient: jest.fn() }));

import { createApiClient } from '../../../api/client';
import { SettingsScreen } from '../../../screens/SettingsScreen';
import { useChatStore } from '../../../store/chatStore';
import { useSessionStore } from '../../../store/sessionStore';
import { useSettingsStore } from '../../../store/settingsStore';
import { applyLanguage } from '../../../i18n/appI18n';
import { normalizePersistentHistory, persistentHistoryForTurnPairing, persistentSessionQuotaRows } from '../PersistentSessionMonitoring';

const session = (overrides: Record<string, unknown> = {}) => ({
  session_id: 'pas-1', display_name: '관제 세션', node_id: 'node-a', folder_id: 'folder-a', agent_id: 'agent-a', agent_name: '에이전트 A', persistent: true,
  settings: {
    default_model: { model_preset: 'model-a', reasoning_effort: null },
    fallback_models: [],
    show_character: true,
    animate_character: false,
    show_generation_separator: true,
    show_jev_candidates: false,
    turn_usage_mode: 'collapsed',
    show_turn_usage: true,
  },
  runtime: {
    current_model: { model_preset: 'model-a', reasoning_effort: null, model: 'model-a-live' },
    pending: { target_model_preset: 'model-b', target_reasoning_effort: 'high' },
  },
  ...overrides,
});

const api = {
  getConfig: jest.fn(),
  getAuthStatus: jest.fn(),
  listPersistentSessions: jest.fn(),
  listNodeAgents: jest.fn(),
  getPersistentSession: jest.fn(),
  updatePersistentSession: jest.fn(),
  listModelPresets: jest.fn(),
  getTimeline: jest.fn(),
  getPersistentSessionInstructions: jest.fn(),
  getSessionStory: jest.fn(),
  createPersistentSessionInstruction: jest.fn(),
  updatePersistentSessionInstruction: jest.fn(),
};

beforeEach(() => {
  jest.mocked(createApiClient).mockReturnValue(api as never);
  Object.values(api).forEach((fn) => fn.mockReset());
  api.getConfig.mockResolvedValue({ mode: 'single' });
  api.getAuthStatus.mockResolvedValue({ authenticated: true, user: { isAdmin: false } });
  api.listPersistentSessions.mockResolvedValue({ sessions: [session()], total: 1, create_defaults: {
    node_id: 'node-a', preferred_agent_id: 'agent-a', settings: session().settings, initial_instruction: '서버가 정한 첫 인사 문장', unavailable_reason: null,
  } });
  api.listNodeAgents.mockResolvedValue({ agents: [{ id: 'agent-a', name: '에이전트 A' }] });
  api.getPersistentSession.mockResolvedValue({ session: session() });
  api.updatePersistentSession.mockImplementation(async (_id: string, input: { settings?: Record<string, unknown> }) => ({
    session: session({ settings: { ...session().settings, ...input.settings } }), model_change: 'none',
  }));
  api.listModelPresets.mockResolvedValue({ model_presets: [
    { id: 'model-a', label: '모델 A', backend: 'claude', available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false,
      weekly_headroom: { status: 'ok', headroom: 12.5, remaining_percent: 72.5, window_remaining_percent: 60, resets_at: '2026-10-06T14:00:00Z', observed_at: '2026-10-06T01:00:00Z', quota_label: '7일' } },
    { id: 'model-b', label: '모델 B', backend: 'codex', available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false, default_effort: 'high',
      weekly_headroom: { status: 'unavailable', headroom: null, remaining_percent: null, window_remaining_percent: null, resets_at: null, observed_at: '2026-10-06T01:00:00Z', quota_label: null } },
  ] });
  api.getTimeline.mockResolvedValue({ messages: [], next_cursor: null });
  api.getPersistentSessionInstructions.mockResolvedValue({ instructions: [] });
  api.getSessionStory.mockResolvedValue({
    highlight: '설정 탭에서 읽는 스토리입니다.',
    narrative: null,
    unfolded_turn_summaries: [],
    narrative_through_event_id: null,
    fold_count: 0,
    updated_at: null,
  });
  useSettingsStore.setState({ serverUrl: 'https://soul.test' });
  useSessionStore.setState({ catalog: { folders: [{ id: 'folder-a', name: '폴더 A' }], sessions: {} } as never });
  useChatStore.setState({ persistentDisplaySettingsBySession: {}, persistentDisplaySettingsRequestId: 0 });
});
afterEach(() => jest.restoreAllMocks());

const renderEditor = (onClose = jest.fn(), destination: { kind: 'editor'; sessionId?: string } = { kind: 'editor', sessionId: 'pas-1' }) =>
  render(<SettingsScreen showAdmin={false} category="persistent" initialPersistentDestination={destination} onClose={onClose} />);
const open = async () => {
  const screen = renderEditor();
  await screen.findByTestId('settings-section-persistent-session-monitoring');
  return screen;
};
const AREAS = ['instructions', 'account', 'display', 'record', 'story'];
const AREA_TITLES = ['지속 지시', '계정과 모델', '표시와 모션', '기록', '세션 스토리'];
const pressAlertButton = (spy: jest.SpyInstance, text: string) => {
  const buttons = spy.mock.calls.at(-1)?.[2] as AlertButton[];
  act(() => { buttons.find((button) => button.text === text)?.onPress?.(); });
};
const quotaPresets: Parameters<typeof persistentSessionQuotaRows>[1] = [
  { id: 'model-a', label: 'Model A', backend: 'claude', available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false,
    weekly_headroom: { status: 'ok', headroom: 12.5, remaining_percent: 72.5, window_remaining_percent: 60, resets_at: '2026-10-06T14:00:00Z', observed_at: '2026-10-06T01:00:00Z', quota_label: '7일' } },
  { id: 'gemini-4-argon', label: 'Argon', backend: 'antigravity', available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false,
    weekly_headroom: { status: 'ok', headroom: 1.4, remaining_percent: 99.7, window_remaining_percent: 98.3, resets_at: null, observed_at: null, quota_label: '7일' } },
  { id: 'codex-6.1-quebec', label: 'Quebec 6.1', backend: 'codex', available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false,
    weekly_headroom: { status: 'ok', headroom: 18.7, remaining_percent: 81.3, window_remaining_percent: 81.3, resets_at: null, observed_at: null, quota_label: '7일' } },
];
const quotaRowsFor = (fallbackModels: { model_preset: string; reasoning_effort: string | null }[]) =>
  persistentSessionQuotaRows(session({ settings: { ...session().settings, fallback_models: fallbackModels } }) as never, quotaPresets);


test('shows the account and model fields, including current, pending, and default', async () => {
  const screen = await open();

  expect(await screen.findByLabelText('세션 이름')).toBeTruthy();
  expect(screen.getAllByText('계정과 모델')).toHaveLength(1);
  expect(screen.getByText('현재 실행 모델')).toBeTruthy();
  expect(screen.getByText('대기 중인 변경')).toBeTruthy();
  expect(screen.getByText('다음 실행부터 모델 B')).toBeTruthy();
  expect(screen.getByText('기본 모델')).toBeTruthy();
});

test('shows the five areas of the web PAS settings in order, each with its title', async () => {
  const screen = await open();
  expect(screen.queryByTestId('persistent-sessions-list')).toBeNull();
  const order = screen.UNSAFE_root.findAll((node) => typeof node.props.testID === 'string'
    && node.props.testID.startsWith('persistent-editor-area-') && typeof node.type === 'string')
    .map((node) => node.props.testID.replace('persistent-editor-area-', ''));
  expect(order).toEqual(AREAS);
  const headers = screen.getAllByRole('header').map((node) => node.props.children).filter((text) => AREA_TITLES.includes(text));
  expect(headers).toEqual(AREA_TITLES);
});

test('a new session shows the add form, without record and story areas', async () => {
  const screen = renderEditor(jest.fn(), { kind: 'editor' });
  expect(await screen.findByText('새 영구 에이전트 세션')).toBeTruthy();
  for (const area of ['instructions', 'record', 'story']) expect(screen.queryByTestId(`persistent-editor-area-${area}`)).toBeNull();
  expect(api.getTimeline).not.toHaveBeenCalled();
  expect(api.getSessionStory).not.toHaveBeenCalled();
});

test('saving a changed display item with the footer save sends only that display field and updates the open chat', async () => {
  await act(async () => {
    const requestId = useChatStore.getState().beginPersistentDisplaySettingsLoad('pas-1');
    useChatStore.getState().finishPersistentDisplaySettingsLoad('pas-1', requestId, {
      show_generation_separator: true,
      show_jev_candidates: false,
      show_character: true,
      animate_character: false,
      turn_usage_mode: 'collapsed',
    });
  });
  const screen = await open();
  fireEvent(await screen.findByTestId('persistent-show-character'), 'valueChange', false);
  expect(api.updatePersistentSession).not.toHaveBeenCalled();

  fireEvent.press(screen.getByTestId('settings-scope-save'));

  await waitFor(() => expect(api.updatePersistentSession).toHaveBeenCalledTimes(1));
  expect(api.updatePersistentSession).toHaveBeenCalledWith('pas-1', {
    display_name: '관제 세션',
    settings: { default_model: { model_preset: 'model-a', reasoning_effort: null }, show_character: false },
  });
  await waitFor(() => expect(useChatStore.getState().persistentDisplaySettingsBySession['pas-1']?.settings?.show_character).toBe(false));
});

test('shows persistent instructions first and the session story in the same editor', async () => {
  api.getPersistentSessionInstructions.mockResolvedValueOnce({ instructions: [{
    id: 'instruction-1', text: '요청한 범위부터 확인합니다.', source_turns: ['T195', 'T210'],
    created_at: '2026-10-01T00:00:00Z', updated_at: '2026-10-06T00:00:00Z', origin: 'user',
  }] });
  const screen = renderEditor();

  expect(await screen.findByText('요청한 범위부터 확인합니다.')).toBeTruthy();
  expect(screen.getByText(/T195, T210/)).toBeTruthy();
  expect(api.getPersistentSessionInstructions).toHaveBeenCalledWith('pas-1');
  expect(screen.getAllByText('지속 지시')).toHaveLength(1);
  expect(await screen.findByText('설정 탭에서 읽는 스토리입니다.')).toBeTruthy();
  expect(api.getSessionStory).toHaveBeenCalledWith('pas-1');
  const order = screen.UNSAFE_getAllByType(Text)
    .map((text) => text.props.children)
    .filter((value) => value === '최근 기록' || value === '지속 지시');
  expect(order.indexOf('지속 지시')).toBeLessThan(order.indexOf('최근 기록'));
});

test('closing with an edited value asks first; keep editing stays, discard closes', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const onClose = jest.fn();
  const screen = renderEditor(onClose);
  fireEvent.changeText(await screen.findByLabelText('세션 이름'), '고친 이름');
  fireEvent.press(screen.getByTestId('settings-modal-close'));
  expect(alert).toHaveBeenCalledWith('저장하지 않은 변경', expect.any(String), expect.any(Array));
  pressAlertButton(alert, '계속 편집');
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.getByLabelText('세션 이름').props.value).toBe('고친 이름');

  fireEvent.press(screen.getByTestId('settings-modal-close'));
  pressAlertButton(alert, '버리기');
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('an open instruction edit counts as unsaved: closing asks, and discarding cancels the edit', async () => {
  api.getPersistentSessionInstructions.mockResolvedValueOnce({ instructions: [{
    id: 'instruction-1', text: '요청한 범위부터 확인합니다.', source_turns: [],
    created_at: '2026-10-01T00:00:00Z', updated_at: '2026-10-06T00:00:00Z', origin: 'user',
  }] });
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const onClose = jest.fn();
  const screen = renderEditor(onClose);
  await screen.findByLabelText('세션 이름');
  fireEvent.press(await screen.findByTestId('persistent-instruction-open-instruction-1'));
  expect(screen.getByTestId('persistent-instruction-edit-instruction-1')).toBeTruthy();
  expect(screen.getByTestId('settings-scope-save').props.accessibilityState.disabled).toBe(true);

  fireEvent.press(screen.getByTestId('settings-modal-close'));
  expect(alert).toHaveBeenCalledWith('저장하지 않은 변경', expect.any(String), expect.any(Array));
  pressAlertButton(alert, '계속 편집');
  expect(screen.getByTestId('persistent-instruction-edit-instruction-1')).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();

  fireEvent.press(screen.getByText('변경 버리기'));
  pressAlertButton(alert, '버리기');
  await waitFor(() => expect(screen.queryByTestId('persistent-instruction-edit-instruction-1')).toBeNull());
  expect(onClose).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.getByTestId('settings-scope-save').props.accessibilityState?.disabled).toBeFalsy());
  fireEvent.press(screen.getByTestId('settings-modal-close'));
  expect(onClose).toHaveBeenCalledTimes(1);
});
test('text typed into the new instruction field counts as unsaved: closing asks, discard empties it, and the footer save adds it', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const onClose = jest.fn();
  api.createPersistentSessionInstruction.mockImplementation(async (_id: string, text: string) => ({ instruction: {
    id: 'instruction-new', text, source_turns: [], created_at: '2026-10-06T00:00:00Z', updated_at: '2026-10-06T00:00:00Z', origin: 'user',
  } }));
  const screen = renderEditor(onClose);
  await screen.findByLabelText('세션 이름');
  const field = await screen.findByPlaceholderText('지속 지시 추가');
  await waitFor(() => expect(field.props.editable).not.toBe(false));
  fireEvent.changeText(field, '새로 쓴 지시');

  fireEvent.press(screen.getByTestId('settings-modal-close'));
  expect(alert).toHaveBeenCalledWith('저장하지 않은 변경', expect.any(String), expect.any(Array));
  pressAlertButton(alert, '계속 편집');
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.getByPlaceholderText('지속 지시 추가').props.value).toBe('새로 쓴 지시');

  fireEvent.press(screen.getByText('변경 버리기'));
  pressAlertButton(alert, '버리기');
  await waitFor(() => expect(screen.getByPlaceholderText('지속 지시 추가').props.value).toBe(''));
  expect(screen.queryByText('변경 버리기')).toBeNull();

  fireEvent.changeText(screen.getByPlaceholderText('지속 지시 추가'), '저장으로 남길 지시');
  fireEvent.press(screen.getByTestId('settings-scope-save'));
  await waitFor(() => expect(api.updatePersistentSession).toHaveBeenCalledTimes(1));
  expect(api.createPersistentSessionInstruction).toHaveBeenCalledWith('pas-1', '저장으로 남길 지시');
});

test('a failed add on footer save keeps the typed instruction and stays in the editor', async () => {
  api.createPersistentSessionInstruction.mockRejectedValue(new Error('offline'));
  const screen = renderEditor();
  await screen.findByLabelText('세션 이름');
  const field = await screen.findByPlaceholderText('지속 지시 추가');
  await waitFor(() => expect(field.props.editable).not.toBe(false));
  fireEvent.changeText(field, '남아야 할 지시');
  fireEvent.press(screen.getByTestId('settings-scope-save'));
  await waitFor(() => expect(api.createPersistentSessionInstruction).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.getByTestId('settings-scope-save').props.accessibilityState?.busy).toBeFalsy());
  expect(api.updatePersistentSession).not.toHaveBeenCalled();
  expect(screen.getByTestId('persistent-session-editor')).toBeTruthy();
  expect(screen.getByPlaceholderText('지속 지시 추가').props.value).toBe('남아야 할 지시');
});

test('while the model list loads, the default model does not claim the saved value is missing', async () => {
  let resolvePresets!: (value: unknown) => void;
  api.listModelPresets.mockReturnValueOnce(new Promise((resolve) => { resolvePresets = resolve; }));
  const screen = renderEditor();
  await screen.findByLabelText('세션 이름');
  expect(screen.queryByText('저장된 값이 현재 목록에 없습니다.', { exact: false })).toBeNull();
  expect(screen.getByLabelText('기본 모델 불러오는 중')).toBeTruthy();
  await act(async () => { resolvePresets({ model_presets: [
    { id: 'model-a', label: '모델 A', backend: 'claude', available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false, weekly_headroom: null },
  ] }); });
  expect(screen.queryByLabelText('기본 모델 불러오는 중')).toBeNull();
  expect(screen.queryByText('저장된 값이 현재 목록에 없습니다.', { exact: false })).toBeNull();
});

test('a saved model that really is missing from the loaded list still says so', async () => {
  api.listModelPresets.mockResolvedValue({ model_presets: [
    { id: 'model-b', label: '모델 B', backend: 'codex', available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false, weekly_headroom: null },
  ] });
  const screen = renderEditor();
  expect(await screen.findByText('저장된 값이 현재 목록에 없습니다.', { exact: false })).toBeTruthy();
});

test('shows pending feedback on the settings footer save action', async () => {
  api.updatePersistentSession.mockImplementation(() => new Promise(() => {}));
  const screen = await open();
  fireEvent.changeText(await screen.findByLabelText('세션 이름'), '저장 대기');
  fireEvent.press(screen.getByTestId('settings-scope-save'));

  expect(await screen.findByText('처리 중…')).toBeTruthy();
});

test('loads real monitoring data and distinguishes an empty timeline from a failed read', async () => {
  const screen = await open();
  expect(api.getTimeline).toHaveBeenCalledWith('pas-1', { eventTypes: ['generation_started'], limit: 1 });
  expect(api.getTimeline).toHaveBeenCalledWith('pas-1', {
    eventTypes: ['generation_started', 'complete', 'context_usage', 'error', 'user_message', 'intervention_sent'],
    limit: 100,
  });
  expect(api.getTimeline).toHaveBeenCalledWith('pas-1', {
    eventTypes: ['debug'], debugKinds: ['persistent_decision'], limit: 1,
  });
  expect(screen.getAllByText('기록')).toHaveLength(1);
  expect(await screen.findByText('기록 없음')).toBeTruthy();
  expect(screen.queryByText('세대 기록 없음')).toBeNull();
  expect(screen.getAllByText('기록 없음', { exact: true })).toHaveLength(1);
  expect(screen.getByTestId('persistent-session-monitoring-empty')).toBeTruthy();

  screen.unmount();
  api.getTimeline.mockRejectedValue(new Error('offline'));
  const failed = await open();
  expect(await failed.findByText('조회 실패')).toBeTruthy();
  expect(failed.getAllByText('다시 시도')).toHaveLength(1);
});

test('retries a failed timeline read in the open monitoring section', async () => {
  let calls = 0;
  api.getTimeline.mockImplementation(async (_id: string, query?: { eventTypes?: string[] }) => {
    calls += 1;
    if (calls <= 2) throw new Error('offline');
    if (query?.eventTypes?.length === 1) return { messages: [], next_cursor: null };
    return { messages: [], next_cursor: null };
  });
  const screen = await open();
  fireEvent.press(await screen.findByTestId('persistent-session-monitoring-retry'));

  expect(await screen.findByTestId('persistent-session-monitoring-empty')).toBeTruthy();
  expect(calls).toBe(6);
});

test('shows current monitoring values and pairs usage with the terminal event', async () => {
  api.getTimeline.mockImplementation(async (_id: string, query?: { eventTypes?: string[] }) => {
    if (query?.eventTypes?.length === 1) {
      return { messages: [{ id: 3, parent_event_id: null, event_type: 'generation_started', payload: { generation: 4 }, created_at: '2026-10-05T10:00:00Z' }], next_cursor: null };
    }
    return { messages: [
      { id: 9, parent_event_id: null, event_type: 'complete', payload: { turn_cost_usd: 0.13, usage: { input_tokens: 1200, output_tokens: 45 } }, created_at: '2026-10-05T10:01:00Z' },
      { id: 8, parent_event_id: null, event_type: 'context_usage', payload: { percent: 25, estimated: false }, created_at: '2026-10-05T10:00:59Z' },
      { id: 7, parent_event_id: null, event_type: 'generation_started', payload: { generation: 4 }, created_at: '2026-10-05T10:00:00Z' },
    ], next_cursor: null };
  });
  const screen = await open();

  const monitoring = within(screen.getByTestId('settings-section-persistent-session-monitoring'));
  expect(await monitoring.findByText('현재 세대')).toBeTruthy();
  expect(monitoring.getByText('4')).toBeTruthy();
  expect(monitoring.getAllByText('세대 4')).toHaveLength(1);
  expect(monitoring.queryByText('현재 정보')).toBeNull();
  expect(monitoring.getByText('최근 기록', { exact: true })).toBeTruthy();
  expect(monitoring.queryByText(/최근 기록\s*\//)).toBeNull();
  expect(monitoring.queryByText('턴 완료', { exact: true })).toBeNull();
  expect(monitoring.queryByText('현재 실행 모델')).toBeNull();
  expect(monitoring.queryByText('대기 중인 변경')).toBeNull();
  expect(screen.getAllByText('현재 정보')).toHaveLength(1);
  expect(screen.getByText('모델 A · model-a-live')).toBeTruthy();
  expect(screen.getByText('다음 실행부터 모델 B')).toBeTruthy();
  expect(monitoring.getByText(/컨텍스트 25\.0% · 정가 \$0\.13/)).toBeTruthy();
});

test('requests only persistent decisions and shows the newest one returned', async () => {
  api.getTimeline.mockImplementation(async (_id: string, query?: { eventTypes?: string[]; debugKinds?: string[] }) => {
    if (query?.debugKinds) return { messages: [
      { id: 22, parent_event_id: null, event_type: 'debug', payload: { kind: 'persistent_decision', action: 'new_action', reason: '가장 최근 판단입니다.' }, created_at: '2026-10-06T10:00:00Z' },
      { id: 21, parent_event_id: null, event_type: 'debug', payload: { kind: 'persistent_decision', action: 'old_action', reason: '이전 판단입니다.' }, created_at: '2026-10-05T10:00:00Z' },
      { id: 23, parent_event_id: null, event_type: 'debug', payload: { kind: 'other_debug', action: 'ignored', reason: '표시하지 않습니다.' }, created_at: '2026-10-06T11:00:00Z' },
    ], next_cursor: null };
    if (query?.eventTypes?.length === 1) return { messages: [], next_cursor: null };
    return { messages: [], next_cursor: null };
  });
  const screen = await open();

  const monitoring = within(screen.getByTestId('settings-section-persistent-session-monitoring'));
  expect(await monitoring.findByText('마지막 판단')).toBeTruthy();
  expect(monitoring.getByText(/new_action · 가장 최근 판단입니다\./)).toBeTruthy();
  expect(monitoring.queryByText(/old_action|ignored|wrong_event|이전 판단입니다/)).toBeNull();
  expect(api.getTimeline).toHaveBeenCalledWith('pas-1', {
    eventTypes: ['debug'], debugKinds: ['persistent_decision'], limit: 1,
  });
});

test('does not render a last-decision row when the timeline has no persistent decision', async () => {
  api.getTimeline.mockImplementation(async (_id: string, query?: { eventTypes?: string[]; debugKinds?: string[] }) => ({
    messages: query?.debugKinds ? [
      { id: 30, parent_event_id: null, event_type: 'debug', payload: { kind: 'other_debug', action: 'ignored' }, created_at: '2026-10-06T12:00:00Z' },
    ] : [], next_cursor: null,
  }));
  const screen = await open();

  const monitoring = within(screen.getByTestId('settings-section-persistent-session-monitoring'));
  await monitoring.findByTestId('persistent-session-monitoring-empty');
  expect(monitoring.queryByText('마지막 판단')).toBeNull();
});

test('keeps normal monitoring rows when only the decision request fails', async () => {
  let decisionRequests = 0;
  api.getTimeline.mockImplementation(async (_id: string, query?: { eventTypes?: string[]; debugKinds?: string[] }) => {
    if (query?.debugKinds) {
      decisionRequests += 1;
      if (decisionRequests === 1) throw new Error('debug query unsupported');
      return { messages: [], next_cursor: null };
    }
    if (query?.eventTypes?.length === 1) return { messages: [
      { id: 31, parent_event_id: null, event_type: 'generation_started', payload: { generation: 8 }, created_at: '2026-10-06T12:00:00Z' },
    ], next_cursor: null };
    return { messages: [], next_cursor: null };
  });
  const screen = await open();

  const monitoring = within(screen.getByTestId('settings-section-persistent-session-monitoring'));
  expect(await monitoring.findByText('현재 세대')).toBeTruthy();
  expect(monitoring.getByText('8')).toBeTruthy();
  expect(monitoring.queryByText('마지막 판단')).toBeNull();
  expect(await monitoring.findByText('조회 실패')).toBeTruthy();
  expect(monitoring.queryByTestId('persistent-session-monitoring-empty')).toBeNull();
  const textOrder = monitoring.UNSAFE_getAllByType(Text).map((text) => text.props.children);
  expect(textOrder.indexOf('조회 실패')).toBe(textOrder.indexOf('현재 세대') + 2);
  expect(textOrder[textOrder.indexOf('조회 실패') + 1]).toBe('다시 시도');
  fireEvent.press(monitoring.getByTestId('persistent-session-monitoring-retry'));
  await waitFor(() => expect(decisionRequests).toBe(2));
  expect(monitoring.getByText('현재 세대')).toBeTruthy();
  expect(monitoring.getByText('8')).toBeTruthy();
});

test('does not pair context usage from a failed turn with a later completion', async () => {
  api.getTimeline.mockImplementation(async (_id: string, query?: { eventTypes?: string[] }) => {
    if (query?.eventTypes?.length === 1) {
      return { messages: [{ id: 5, parent_event_id: null, event_type: 'generation_started', payload: { generation: 5 }, created_at: '2026-10-05T10:02:00Z' }], next_cursor: null };
    }
    return { messages: [
      { id: 4, parent_event_id: null, event_type: 'complete', payload: {}, created_at: '2026-10-05T10:01:03Z' },
      { id: 3, parent_event_id: null, event_type: 'user_message', payload: {}, created_at: '2026-10-05T10:01:02Z' },
      { id: 2, parent_event_id: null, event_type: 'error', payload: {}, created_at: '2026-10-05T10:01:01Z' },
      { id: 1, parent_event_id: null, event_type: 'context_usage', payload: { percent: 51, estimated: false }, created_at: '2026-10-05T10:01:00Z' },
    ], next_cursor: null };
  });
  const screen = await open();

  const monitoring = screen.getByTestId('settings-section-persistent-session-monitoring');
  expect(await within(monitoring).findByText('기록 없음')).toBeTruthy();
  expect(within(monitoring).queryByText(/51\.0%/)).toBeNull();
});

test('normalizes overlapping timeline pages by unique id and descending timestamp/id', () => {
  const firstPage = [
    { id: 5, parent_event_id: null, event_type: 'complete', payload: {}, created_at: '2026-10-05T10:02:00Z' },
    { id: 3, parent_event_id: null, event_type: 'user_message', payload: {}, created_at: '2026-10-05T10:04:00Z' },
    { id: 4, parent_event_id: null, event_type: 'error', payload: {}, created_at: '2026-10-05T10:03:00Z' },
  ];
  const overlappingNextPage = [
    { id: 3, parent_event_id: null, event_type: 'user_message', payload: {}, created_at: '2026-10-05T10:01:00Z' },
    { id: 2, parent_event_id: null, event_type: 'context_usage', payload: {}, created_at: '2026-10-05T10:05:00Z' },
    { id: 1, parent_event_id: null, event_type: 'generation_started', payload: {}, created_at: '2026-10-05T10:00:00Z' },
  ];
  const combined = [...firstPage, ...overlappingNextPage];
  const normalized = normalizePersistentHistory(combined);
  const pairingEvents = persistentHistoryForTurnPairing(combined);

  expect(normalized.map((event) => event.id)).toEqual([2, 3, 4, 5, 1]);
  expect(pairingEvents.map((event) => event.id)).toEqual([1, 2, 3, 4, 5]);
});

test('shows actual quota snapshots for current/default and fallback model providers', async () => {
  api.getPersistentSession.mockResolvedValueOnce({ session: session({
    settings: { ...session().settings, fallback_models: [
      { model_preset: 'gemini-4-argon', reasoning_effort: 'high' },
      { model_preset: 'codex-6.1-quebec', reasoning_effort: 'high' },
    ] },
  }) });
  api.listModelPresets.mockResolvedValueOnce({ model_presets: quotaPresets });
  const screen = await open();

  expect(await screen.findByText('Claude · 현재·기본')).toBeTruthy();
  expect(screen.getByText('7일 여유 12.5%')).toBeTruthy();
  expect(screen.queryByText(/72\.5%/)).toBeNull();
  expect(screen.getByText(/초기화 .* · 관측/)).toBeTruthy();
  expect(screen.getByText('Antigravity · 대체 1')).toBeTruthy();
  expect(screen.getByText('Codex · 대체 2')).toBeTruthy();
  expect(screen.queryByText(/0%/)).toBeNull();
});

test('shows ordered fallback ranks and keeps current/default grouped', () => {
  const rows = quotaRowsFor([
    { model_preset: 'gemini-4-argon', reasoning_effort: 'high' },
    { model_preset: 'codex-6.1-quebec', reasoning_effort: 'high' },
  ]);

  expect(rows.map((row) => row.label)).toEqual([
    'Claude · 현재·기본',
    'Antigravity · 대체 1',
    'Codex · 대체 2',
  ]);
});

test('labels a single fallback without a rank number', () => {
  const rows = quotaRowsFor([{ model_preset: 'codex-6.1-quebec', reasoning_effort: 'high' }]);

  expect(rows.map((row) => row.label)).toEqual(['Claude · 현재·기본', 'Codex · 대체']);
});

test('영어 주간 여유 행은 서버의 한국어 기본 한도 이름 대신 번역 대체값을 쓰고 한국어는 그대로다', () => {
  const preset = (id: string, backend: string, quotaLabel: string) => ({ id, label: id, backend, available: true, reason: null,
    reason_label: null, resets_at: null, usage_warning: false,
    weekly_headroom: { status: 'ok' as const, headroom: 12.5, remaining_percent: 72.5, window_remaining_percent: 60,
      resets_at: null, observed_at: null, quota_label: quotaLabel } });
  const rows = () => persistentSessionQuotaRows(
    session({ settings: { ...session().settings, fallback_models: [{ model_preset: 'codex-6.1-quebec', reasoning_effort: null }] } }) as never,
    [preset('model-a', 'claude', 'Mike'), preset('codex-6.1-quebec', 'codex', '7일')],
  ).map((row) => row.headroomLabel);

  act(() => applyLanguage('en'));
  expect(rows()).toEqual(['Mike has 12.5% left', '7 days has 12.5% left']);
  act(() => applyLanguage('ko'));
  expect(rows()).toEqual(['Mike 여유 12.5%', '7일 여유 12.5%']);
});

test('shows negative weekly headroom exactly as received', async () => {
  api.listModelPresets.mockResolvedValueOnce({ model_presets: [
    { id: 'model-a', label: '모델 A', backend: 'claude', available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false,
      weekly_headroom: { status: 'ok', headroom: -56.6, remaining_percent: 21, window_remaining_percent: 77.6, resets_at: null, observed_at: '2026-10-06T01:00:00Z', quota_label: '7일' } },
    { id: 'model-b', label: '모델 B', backend: 'codex', available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false,
      weekly_headroom: { status: 'unavailable', headroom: null, remaining_percent: null, window_remaining_percent: null, resets_at: null, observed_at: null, quota_label: null } },
  ] });
  const screen = await open();

  expect(await screen.findByText('7일 여유 -56.6%')).toBeTruthy();
  expect(screen.queryByText(/21%/)).toBeNull();
});

test('distinguishes model preset quota loading from a failed read', async () => {
  api.listModelPresets.mockImplementation(() => new Promise(() => {}));
  const loading = await open();
  expect(await loading.findByLabelText('계정 여유 불러오는 중')).toBeTruthy();

  loading.unmount();
  api.listModelPresets.mockRejectedValueOnce(new Error('offline'));
  const failed = await open();
  expect(await within(failed.getByTestId('persistent-editor-area-account')).findByText('조회 실패')).toBeTruthy();
});
