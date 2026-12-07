import { Alert } from 'react-native';
import { act, configure, fireEvent, render, waitFor } from '@testing-library/react-native';

// 이 파일의 효과는 목록 재조회를 비동기로 부르므로, 기본 1초 대기 대신 이 파일에서만
// 넉넉한 asyncUtilTimeout을 쓴다. 전역 jest 설정은 바꾸지 않는다(카드 #1651).
configure({ asyncUtilTimeout: 5000 });

let mockDimensions = { width: 390, height: 844, scale: 1, fontScale: 1 };
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ __esModule: true, default: () => mockDimensions }));
jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');
jest.mock('../../../api/client', () => ({ createApiClient: jest.fn() }));

import { createApiClient } from '../../../api/client';
import { ApiHttpError } from '../../../api/clientCore';
import { SettingsScreen } from '../../../screens/SettingsScreen';
import { useAuthStore } from '../../../store/authStore';
import { useSessionStore } from '../../../store/sessionStore';
import { useSettingsStore } from '../../../store/settingsStore';
import { useChatStore } from '../../../store/chatStore';

const resource = (over: Record<string, unknown> = {}) => ({
  session_id: 'pas-1', display_name: '관제 세션', node_id: 'node-a', folder_id: 'folder-a', agent_id: 'agent-a', agent_name: '에이전트 A', persistent: true,
  settings: { default_model: { model_preset: 'model-a', reasoning_effort: null }, turn_usage_mode: 'collapsed' },
  runtime: { current_model: { model_preset: 'model-a', reasoning_effort: null, model: 'model-a-real' }, pending: null },
  ...over,
});
const second = resource({ session_id: 'pas-2', display_name: '두 번째 세션' });
const createDefaults = {
  node_id: 'node-a', preferred_agent_id: 'agent-a', settings: { default_model: { model_preset: 'model-a', reasoning_effort: null }, turn_usage_mode: 'collapsed' },
  initial_instruction: '서버가 정한 첫 인사 문장', unavailable_reason: null,
};
const api = {
  getConfig: jest.fn(), getAuthStatus: jest.fn(),
  listPersistentSessions: jest.fn(), getPersistentSession: jest.fn(), updatePersistentSession: jest.fn(), createPersistentSession: jest.fn(),
  listNodeAgents: jest.fn(), listModelPresets: jest.fn(), listNodes: jest.fn(),
  getPersistentSessionInstructions: jest.fn(), getTimeline: jest.fn(), getSessionStory: jest.fn(),
};
const failure = (status: number, code: string, message: string, extra: object = {}) => new ApiHttpError('failed', status, JSON.stringify({ error: { code, message }, ...extra }));

beforeEach(() => {
  mockDimensions = { width: 390, height: 844, scale: 1, fontScale: 1 };
  (createApiClient as jest.Mock).mockReturnValue(api);
  Object.values(api).forEach((fn) => fn.mockReset());
  api.getConfig.mockResolvedValue({ mode: 'single' });
  api.getAuthStatus.mockResolvedValue({ authenticated: true, user: { isAdmin: false } });
  api.listPersistentSessions.mockResolvedValue({ sessions: [resource(), second], total: 2, create_defaults: createDefaults });
  api.getPersistentSession.mockImplementation(async (id: string) => ({ session: id === 'pas-2' ? second : resource() }));
  api.updatePersistentSession.mockResolvedValue({ session: resource(), model_change: 'none' });
  api.createPersistentSession.mockResolvedValue({ session: resource({ session_id: 'pas-new' }), creation: 'started', warnings: [] });
  api.listNodeAgents.mockResolvedValue({ agents: [{ id: 'agent-a', name: '에이전트 A' }, { id: 'agent-b', name: '에이전트 B' }] });
  api.listNodes.mockResolvedValue({ nodes: [{ nodeId: 'node-a' }] });
  api.listModelPresets.mockResolvedValue({ model_presets: [
    { id: 'model-a', label: '모델 A', backend: 'claude', available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false },
    { id: 'model-b', label: '모델 B', backend: 'codex', available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false, default_effort: 'high' },
    { id: 'model-down', label: '모델 C', backend: 'codex', available: false, reason: 'limit_rejected', reason_label: '5시간 한도 거부 중', resets_at: new Date(2030, 0, 2, 12, 4).toISOString(), usage_warning: false },
  ] });
  api.getPersistentSessionInstructions.mockResolvedValue({ instructions: [] });
  api.getTimeline.mockResolvedValue({ messages: [], next_cursor: null });
  api.getSessionStory.mockResolvedValue({ highlight: null, narrative: null, unfolded_turn_summaries: [], narrative_through_event_id: null, fold_count: 0, updated_at: null });
  useAuthStore.setState({ jwt: null });
  useChatStore.getState().clearPersistentDisplaySettings();
  useSettingsStore.setState({ serverUrl: 'https://soul.test' });
  useSessionStore.setState({ catalog: { folders: [{ id: 'folder-a', name: '폴더 A' }], sessions: {} } as never });
});
afterEach(() => jest.restoreAllMocks());

async function openList() {
  const screen = render(<SettingsScreen showAdmin={false} />);
  await act(async () => {});
  fireEvent.press(screen.getByTestId('settings-category-persistent'));
  await screen.findByTestId('persistent-session-pas-1');
  return screen;
}
async function openEditor(screen: Awaited<ReturnType<typeof openList>>, id = 'pas-1') {
  fireEvent.press(screen.getByTestId(`persistent-session-${id}`));
  return screen.findByTestId('persistent-session-editor');
}

test('lists every registered session, edits name and model, saves from the footer and returns to the list', async () => {
  const screen = await openList();
  expect(screen.getByTestId('persistent-session-pas-2')).toBeTruthy();
  expect(screen.queryByTestId('settings-active-footer')).toBeNull();

  await openEditor(screen);
  await waitFor(() => expect(screen.getByLabelText('세션 이름').props.value).toBe('관제 세션'));
  expect(screen.getByText('에이전트 A')).toBeTruthy();
  expect(screen.getByText('현재 실행 모델')).toBeTruthy();
  expect(screen.getByText('대기 중인 변경 없음')).toBeTruthy();
  expect(screen.getByTestId('settings-active-footer')).toBeTruthy();

  fireEvent.changeText(screen.getByLabelText('세션 이름'), '새 이름');
  fireEvent.press(await screen.findByText('모델 B'));
  fireEvent.press(screen.getByTestId('settings-scope-save'));
  await waitFor(() => expect(api.updatePersistentSession).toHaveBeenCalledWith('pas-1', {
    display_name: '새 이름', settings: { default_model: { model_preset: 'model-b', reasoning_effort: 'high' } },
  }));
  await waitFor(() => expect(screen.queryByTestId('persistent-session-editor')).toBeNull());
  expect(screen.queryByTestId('settings-active-footer')).toBeNull();
  await waitFor(() => expect(api.listPersistentSessions).toHaveBeenCalledTimes(2));
});

test('keeps the recorded reasoning effort when the model choice is unchanged', async () => {
  api.getPersistentSession.mockResolvedValue({ session: resource({ settings: { default_model: { model_preset: 'model-b', reasoning_effort: 'low' }, turn_usage_mode: 'collapsed' } }) });
  const screen = await openList();
  await openEditor(screen);
  await waitFor(() => expect(screen.getByLabelText('세션 이름').props.value).toBe('관제 세션'));
  fireEvent.changeText(screen.getByLabelText('세션 이름'), '이름만 변경');
  fireEvent.press(screen.getByTestId('settings-scope-save'));
  await waitFor(() => expect(api.updatePersistentSession).toHaveBeenCalledWith('pas-1', {
    display_name: '이름만 변경', settings: { default_model: { model_preset: 'model-b', reasoning_effort: 'low' } },
  }));
});

test('shows the pending change, and asks to save again when default and current models differ with nothing pending', async () => {
  const differing = resource({ settings: { default_model: { model_preset: 'model-b', reasoning_effort: null }, turn_usage_mode: 'collapsed' } });
  api.getPersistentSession.mockResolvedValue({ session: differing });
  let screen = await openList();
  await openEditor(screen);
  expect(await screen.findByText('기본 모델 변경 요청이 없습니다. 다시 저장해 주세요.')).toBeTruthy();
  screen.unmount();

  api.getPersistentSession.mockResolvedValue({ session: { ...differing, runtime: { ...differing.runtime, pending: { target_model_preset: 'model-b', target_reasoning_effort: null } } } });
  screen = await openList();
  await openEditor(screen);
  expect(await screen.findByText('다음 실행부터 모델 B')).toBeTruthy();
  expect(screen.queryByText('기본 모델 변경 요청이 없습니다. 다시 저장해 주세요.')).toBeNull();
  screen.unmount();

  // A model saved on another node queues nothing here: the next chat to the idle session moves it there.
  api.getPersistentSession.mockResolvedValue({ session: resource({ settings: { default_model: { model_preset: 'model-b', reasoning_effort: null, node_id: 'node-b' }, turn_usage_mode: 'collapsed' } }) });
  screen = await openList();
  await openEditor(screen);
  expect(await screen.findByText('쉬고 있을 때 받는 다음 채팅부터 node-b 노드로 옮겨 이 모델을 씁니다.')).toBeTruthy();
  expect(screen.queryByText('기본 모델 변경 요청이 없습니다. 다시 저장해 주세요.')).toBeNull();
});

test('an unavailable model is not selected and the reason is shown; the name can still be saved', async () => {
  const screen = await openList();
  await openEditor(screen);
  await waitFor(() => expect(screen.getByLabelText('세션 이름').props.value).toBe('관제 세션'));
  fireEvent.press(await screen.findByText('모델 C'));
  expect(await screen.findByText('모델 C은(는) 지금 선택할 수 없습니다: 5시간 한도 거부 중')).toBeTruthy();
  expect(await screen.findByText('5시간 한도 거부 중 · 1/2 12:04 해제')).toBeTruthy();
  fireEvent.changeText(screen.getByLabelText('세션 이름'), '이름');
  fireEvent.press(screen.getByTestId('settings-scope-save'));
  await waitFor(() => expect(api.updatePersistentSession).toHaveBeenCalledWith('pas-1', expect.objectContaining({
    settings: { default_model: { model_preset: 'model-a', reasoning_effort: null } },
  })));
});

test('keeps a saved rejected model while saving an unrelated PAS setting', async () => {
  api.getPersistentSession.mockResolvedValue({ session: resource({
    settings: { default_model: { model_preset: 'model-down', reasoning_effort: null }, turn_usage_mode: 'collapsed' },
  }) });
  const screen = await openList();
  await openEditor(screen);
  await waitFor(() => expect(screen.getByLabelText('세션 이름').props.value).toBe('관제 세션'));
  expect(await screen.findByText('5시간 한도 거부 중 · 1/2 12:04 해제')).toBeTruthy();
  fireEvent.changeText(screen.getByLabelText('세션 이름'), '이름 변경');
  fireEvent.press(screen.getByTestId('settings-scope-save'));
  await waitFor(() => expect(api.updatePersistentSession).toHaveBeenCalledWith('pas-1', {
    display_name: '이름 변경', settings: { default_model: { model_preset: 'model-down', reasoning_effort: null } },
  }));
});

test('saves only the changed chat display setting alongside other edits', async () => {
  const screen = await openList();
  await openEditor(screen);
  await waitFor(() => expect(screen.getByTestId('persistent-show-generation-separator')).toBeTruthy());
  fireEvent.changeText(screen.getByLabelText('세션 이름'), '이름과 구분선 수정');
  fireEvent(screen.getByTestId('persistent-show-generation-separator'), 'valueChange', true);
  fireEvent.press(screen.getByTestId('settings-scope-save'));
  await waitFor(() => expect(api.updatePersistentSession).toHaveBeenCalledWith('pas-1', {
    display_name: '이름과 구분선 수정',
    settings: { default_model: { model_preset: 'model-a', reasoning_effort: null }, show_generation_separator: true },
  }));
});

test('defaults the new display settings on and saves hidden usage with the canonical mode', async () => {
  const screen = await openList();
  await openEditor(screen);
  await waitFor(() => expect(screen.getByTestId('persistent-animate-character')).toBeTruthy());
  expect(screen.getByTestId('persistent-show-character').props.value).toBe(true);
  expect(screen.getByTestId('persistent-animate-character').props.value).toBe(true);
  expect(screen.getByTestId('settings-segment-persistent-turn-usage-collapsed').props.accessibilityState.selected).toBe(true);

  fireEvent(screen.getByTestId('persistent-show-character'), 'valueChange', false);
  fireEvent(screen.getByTestId('persistent-animate-character'), 'valueChange', false);
  fireEvent.press(screen.getByTestId('settings-segment-persistent-turn-usage-hidden'));
  fireEvent.press(screen.getByTestId('settings-scope-save'));
  await waitFor(() => expect(api.updatePersistentSession).toHaveBeenCalledWith('pas-1', {
    display_name: '관제 세션',
    settings: {
      default_model: { model_preset: 'model-a', reasoning_effort: null },
      show_character: false,
      animate_character: false,
      turn_usage_mode: 'hidden',
    },
  }));
});

test('saves both chat display toggles and applies the response to the matching open chat', async () => {
  api.updatePersistentSession.mockImplementation(async (_id: string, input: any) => ({
    session: resource({ settings: { ...resource().settings, ...input.settings } }), model_change: 'none',
  }));
  const screen = await openList();
  await openEditor(screen);
  await waitFor(() => expect(screen.getByTestId('persistent-show-generation-separator')).toBeTruthy());
  expect(screen.getByText('표시를 꺼도 기록은 남습니다.')).toBeTruthy();
  expect(screen.getByText('내 입력 아래에 후보를 보여 줍니다.')).toBeTruthy();
  useChatStore.getState().beginPersistentDisplaySettingsLoad('pas-1');
  fireEvent(screen.getByTestId('persistent-show-generation-separator'), 'valueChange', true);
  fireEvent(screen.getByTestId('persistent-show-jev-candidates'), 'valueChange', true);
  fireEvent.press(screen.getByTestId('settings-scope-save'));
  await waitFor(() => expect(api.updatePersistentSession).toHaveBeenCalledWith('pas-1', expect.objectContaining({
    settings: expect.objectContaining({ show_generation_separator: true, show_jev_candidates: true }),
  })));
  await waitFor(() => expect(useChatStore.getState().persistentDisplaySettingsBySession['pas-1']?.settings).toEqual({
    show_generation_separator: true,
    show_jev_candidates: true,
    show_work_details: false,
    show_character: true,
    animate_character: true,
    turn_usage_mode: 'collapsed',
  }));
});

test('작업 세부 표시 토글은 도움말을 보여 주고 저장 시 show_work_details를 보낸다', async () => {
  const screen = await openList();
  await openEditor(screen);
  await waitFor(() => expect(screen.getByTestId('persistent-show-work-details')).toBeTruthy());
  expect(screen.getByText('요약과 도구 기록을 보여 줍니다.')).toBeTruthy();
  expect(screen.getByTestId('persistent-show-work-details').props.value).toBe(false);

  fireEvent(screen.getByTestId('persistent-show-work-details'), 'valueChange', true);
  fireEvent.press(screen.getByTestId('settings-scope-save'));
  await waitFor(() => expect(api.updatePersistentSession).toHaveBeenCalledWith('pas-1', expect.objectContaining({
    settings: expect.objectContaining({ show_work_details: true }),
  })));
});

test('노드 연결 알림은 저장된 키가 없으면 켜져 있고 끄면 그 키만 patch에 보낸다', async () => {
  const screen = await openList();
  await openEditor(screen);
  await waitFor(() => expect(screen.getByTestId('persistent-notify-node-connected')).toBeTruthy());
  expect(screen.getByText('노드가 연결되면 이 세션에 알립니다.')).toBeTruthy();
  expect(screen.getByTestId('persistent-notify-node-connected').props.value).toBe(true);

  fireEvent(screen.getByTestId('persistent-notify-node-connected'), 'valueChange', false);
  fireEvent.press(screen.getByTestId('settings-scope-save'));
  await waitFor(() => expect(api.updatePersistentSession).toHaveBeenCalledWith('pas-1', {
    display_name: '관제 세션',
    settings: { default_model: { model_preset: 'model-a', reasoning_effort: null }, notify_node_connected: false },
  }));
});

test('locks both display toggles while the first save is pending', async () => {
  let finishSave!: (value: { session: ReturnType<typeof resource>; model_change: string }) => void;
  api.updatePersistentSession.mockReturnValue(new Promise(resolve => { finishSave = resolve; }));
  const screen = await openList();
  await openEditor(screen);
  await waitFor(() => expect(screen.getByTestId('persistent-show-generation-separator')).toBeTruthy());
  useChatStore.getState().beginPersistentDisplaySettingsLoad('pas-1');
  fireEvent(screen.getByTestId('persistent-show-generation-separator'), 'valueChange', true);
  fireEvent(screen.getByTestId('persistent-show-jev-candidates'), 'valueChange', true);
  fireEvent.press(screen.getByTestId('settings-scope-save'));

  await waitFor(() => expect(api.updatePersistentSession).toHaveBeenCalledTimes(1));
  expect(screen.getByTestId('persistent-show-generation-separator').props.disabled).toBe(true);
  expect(screen.getByTestId('persistent-show-jev-candidates').props.disabled).toBe(true);
  expect(screen.getByTestId('settings-segment-persistent-turn-usage-collapsed').props.accessibilityState.disabled).toBe(true);
  expect(api.updatePersistentSession).toHaveBeenCalledWith('pas-1', expect.objectContaining({
    settings: expect.objectContaining({ show_generation_separator: true, show_jev_candidates: true }),
  }));

  await act(async () => {
    finishSave({ session: resource({ settings: { ...resource().settings, show_generation_separator: true, show_jev_candidates: true } }), model_change: 'none' });
  });
  await waitFor(() => expect(screen.queryByTestId('persistent-session-editor')).toBeNull());
  expect(useChatStore.getState().persistentDisplaySettingsBySession['pas-1']?.settings).toEqual({
    show_generation_separator: true,
    show_jev_candidates: true,
    show_work_details: false,
    show_character: true,
    animate_character: true,
    turn_usage_mode: 'collapsed',
  });
});

test('keeps the input and shows a partial-save notice when a save fails after the server started', async () => {
  api.updatePersistentSession.mockRejectedValue(failure(503, 'NODE_COMMAND_TIMEOUT', '노드가 응답하지 않았습니다.'));
  const screen = await openList();
  await openEditor(screen);
  await waitFor(() => expect(screen.getByLabelText('세션 이름').props.value).toBe('관제 세션'));
  fireEvent.changeText(screen.getByLabelText('세션 이름'), '유지될 입력');
  fireEvent.press(screen.getByTestId('settings-scope-save'));
  expect(await screen.findByText('노드가 제때 응답하지 않았습니다. 일부 변경이 저장됐을 수 있습니다. 다시 읽거나 저장해 주세요.')).toBeTruthy();
  expect(screen.getByLabelText('세션 이름').props.value).toBe('유지될 입력');
  expect(screen.getByTestId('persistent-session-editor')).toBeTruthy();
});

const effortPresets = [
  { id: 'model-a', label: '모델 A', backend: 'claude', available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false, supported_efforts: ['low', 'high'], default_effort: 'high' },
  { id: 'model-b', label: '모델 B', backend: 'codex', available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false, supported_efforts: ['medium', 'max'], default_effort: 'medium' },
];

test('saves the effort chosen below the default model and starts another model on its default', async () => {
  api.listModelPresets.mockResolvedValue({ model_presets: effortPresets });
  api.getPersistentSession.mockResolvedValue({ session: resource({ settings: { default_model: { model_preset: 'model-a', reasoning_effort: 'low' }, turn_usage_mode: 'collapsed' } }) });
  const screen = await openList();
  await openEditor(screen);
  expect(await screen.findByText('추론 강도')).toBeTruthy();
  fireEvent.press(await screen.findByText('High'));
  fireEvent.press(screen.getByTestId('settings-scope-save'));
  await waitFor(() => expect(api.updatePersistentSession).toHaveBeenCalledWith('pas-1', expect.objectContaining({
    settings: { default_model: { model_preset: 'model-a', reasoning_effort: 'high' } },
  })));

  api.updatePersistentSession.mockClear();
  await waitFor(() => expect(screen.queryByTestId('persistent-session-editor')).toBeNull());
  await openEditor(screen);
  fireEvent.press(await screen.findByText('모델 B'));
  expect(await screen.findByText('Max')).toBeTruthy();
  fireEvent.press(screen.getByTestId('settings-scope-save'));
  await waitFor(() => expect(api.updatePersistentSession).toHaveBeenCalledWith('pas-1', expect.objectContaining({
    settings: { default_model: { model_preset: 'model-b', reasoning_effort: 'medium' } },
  })));
});

test('chooses the node the default model runs on and saves that node with a model from it', async () => {
  api.listNodes.mockResolvedValue({ nodes: [{ nodeId: 'node-a' }, { nodeId: 'node-b' }, { nodeId: 'node-c' }] });
  // node-c lacks the session's profile, so the default model could not run there.
  api.listNodeAgents.mockImplementation(async (nodeId: string) => ({
    agents: nodeId === 'node-c' ? [{ id: 'agent-b', name: '에이전트 B' }] : [{ id: 'agent-a', name: '에이전트 A' }],
  }));
  api.listModelPresets.mockImplementation(async (nodeId: string) => ({
    model_presets: nodeId === 'node-b' ? effortPresets.filter((preset) => preset.id === 'model-b') : effortPresets,
  }));
  api.getPersistentSession.mockResolvedValue({ session: resource({ settings: { default_model: { model_preset: 'model-a', reasoning_effort: 'low' }, turn_usage_mode: 'collapsed' } }) });
  const screen = await openList();
  await openEditor(screen);
  expect(await screen.findByText('실행 노드')).toBeTruthy();

  // node-b has no 모델 A, so the model has to be chosen again from node-b's list.
  fireEvent.press(await screen.findByText('node-b'));
  expect(api.listNodeAgents).toHaveBeenCalledWith('node-c');
  expect(screen.queryByText('node-c')).toBeNull();
  await waitFor(() => expect(api.listModelPresets).toHaveBeenCalledWith('node-b'));
  expect(await screen.findByText('기본 모델을 선택해야 저장할 수 있습니다.')).toBeTruthy();
  expect(screen.queryByText('모델 A')).toBeNull();
  fireEvent.press(await screen.findByText('모델 B'));
  expect(await screen.findByText('Max')).toBeTruthy();
  fireEvent.press(screen.getByTestId('settings-scope-save'));
  await waitFor(() => expect(api.updatePersistentSession).toHaveBeenCalledWith('pas-1', expect.objectContaining({
    settings: { default_model: { model_preset: 'model-b', reasoning_effort: 'medium', node_id: 'node-b' } },
  })));
});

test('adds a session on the effort chosen below the default model', async () => {
  api.listModelPresets.mockResolvedValue({ model_presets: effortPresets });
  const screen = await openList();
  fireEvent.press(screen.getByTestId('persistent-session-create'));
  await screen.findByTestId('persistent-session-editor');
  expect(await screen.findByText('세션 추가')).toBeTruthy();
  fireEvent.changeText(screen.getByLabelText('세션 이름'), '새 영구 세션');
  fireEvent.press(await screen.findByText('폴더 A'));
  fireEvent.press(await screen.findByText('Low'));
  fireEvent.press(screen.getByTestId('settings-scope-save'));
  await waitFor(() => expect(api.createPersistentSession).toHaveBeenCalledWith(expect.objectContaining({
    settings: { default_model: { model_preset: 'model-a', reasoning_effort: 'low' } },
  })));
});

test('adds a session with the server defaults and no first message constant of its own', async () => {
  const screen = await openList();
  fireEvent.press(screen.getByTestId('persistent-session-create'));
  await screen.findByTestId('persistent-session-editor');
  expect(await screen.findByText(/서버가 정한 첫 인사 문장/)).toBeTruthy();
  // 에이전트·모델 목록을 읽는 동안 저장 단추는 busy(「처리 중…」)다. 준비가 끝난
  // 뒤의 라벨을 기다려야 12회차처럼 저장 단추 텍스트가 비는 순간을 밟지 않는다.
  expect(await screen.findByText('node-a')).toBeTruthy();
  expect(api.listNodeAgents).toHaveBeenCalledWith('node-a');
  expect(api.listModelPresets).toHaveBeenCalledWith('node-a');
  expect(await screen.findByText('세션 추가')).toBeTruthy();
  expect(await screen.findByText('5시간 한도 거부 중 · 1/2 12:04 해제')).toBeTruthy();

  fireEvent.press(screen.getByTestId('settings-scope-save'));
  expect(api.createPersistentSession).not.toHaveBeenCalled();
  fireEvent.changeText(screen.getByLabelText('세션 이름'), '새 영구 세션');
  fireEvent.press(await screen.findByText('폴더 A'));
  fireEvent.press(screen.getByTestId('settings-scope-save'));
  await waitFor(() => expect(api.createPersistentSession).toHaveBeenCalledWith({
    display_name: '새 영구 세션', agent_id: 'agent-a', folder_id: 'folder-a', initial_instruction: '',
    settings: { default_model: { model_preset: 'model-a', reasoning_effort: null } },
  }));
  await waitFor(() => expect(screen.queryByTestId('persistent-session-editor')).toBeNull());
});

test('a registration failure keeps the created id and retries only the registration', async () => {
  api.createPersistentSession.mockRejectedValue(failure(503, 'PERSISTENT_REGISTRATION_FAILED', '이름과 설정을 기록하지 못했습니다.', {
    created_session: { session_id: 'created-1', display_name: '입력한 이름' },
  }));
  const screen = await openList();
  fireEvent.press(screen.getByTestId('persistent-session-create'));
  await screen.findByTestId('persistent-session-editor');
  expect(await screen.findByText(/서버가 정한 첫 인사 문장/)).toBeTruthy();
  // 목록 읽기가 끝나 저장 단추가 「세션 추가」로 돌아온 뒤에 고치고 저장한다.
  expect(await screen.findByText('세션 추가')).toBeTruthy();
  fireEvent.changeText(screen.getByLabelText('세션 이름'), '입력한 이름');
  fireEvent.press(await screen.findByText('폴더 A'));
  fireEvent.press(screen.getByTestId('settings-scope-save'));
  expect(await screen.findByText('세션은 만들어졌으나 등록하지 못했습니다. (입력한 이름)')).toBeTruthy();
  expect(screen.getByLabelText('세션 이름').props.value).toBe('입력한 이름');

  fireEvent.press(screen.getByTestId('persistent-registration-retry'));
  await waitFor(() => expect(api.updatePersistentSession).toHaveBeenCalledWith('created-1', {
    display_name: '입력한 이름', enabled: true, settings: { default_model: { model_preset: 'model-a', reasoning_effort: null } },
  }));
  expect(api.createPersistentSession).toHaveBeenCalledTimes(1);
});

test('releasing asks first, then sends enabled=false and the item leaves the list', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const screen = await openList();
  await openEditor(screen);
  await waitFor(() => expect(screen.getByLabelText('세션 이름').props.value).toBe('관제 세션'));
  expect(screen.getByText('해제해도 세션과 대화 기록은 남습니다.')).toBeTruthy();

  fireEvent.press(screen.getByTestId('persistent-session-release'));
  const [title, message, buttons] = alert.mock.calls[0];
  expect(title).toBe('영구 세션 해제');
  expect(message).toContain('세션과 대화 기록은 남습니다');
  expect(buttons?.map((button) => [button.text, button.style])).toEqual([['취소', 'cancel'], ['해제', 'destructive']]);
  expect(api.updatePersistentSession).not.toHaveBeenCalled();

  api.listPersistentSessions.mockResolvedValue({ sessions: [second], total: 1, create_defaults: createDefaults });
  await act(async () => { buttons?.[1].onPress?.(); });
  expect(api.updatePersistentSession).toHaveBeenCalledWith('pas-1', { enabled: false });
  await waitFor(() => expect(screen.queryByTestId('persistent-session-pas-1')).toBeNull());
  expect(screen.getByTestId('persistent-session-pas-2')).toBeTruthy();
});

test('a failed list read shows the error and a retry, never an empty list', async () => {
  api.listPersistentSessions.mockRejectedValueOnce(failure(503, 'NODE_UNAVAILABLE', '목록을 불러오지 못했습니다.'));
  const screen = render(<SettingsScreen showAdmin={false} />);
  await act(async () => {});
  fireEvent.press(screen.getByTestId('settings-category-persistent'));
  expect(await screen.findByText('세션이 있는 노드에 연결할 수 없습니다.')).toBeTruthy();
  expect(screen.queryByText('등록된 영구 에이전트 세션이 없습니다.')).toBeNull();
  fireEvent.press(screen.getByTestId('persistent-sessions-retry'));
  expect(await screen.findByTestId('persistent-session-pas-1')).toBeTruthy();
});

test('an empty server list says so and offers the add button', async () => {
  api.listPersistentSessions.mockResolvedValue({ sessions: [], total: 0, create_defaults: createDefaults });
  const screen = render(<SettingsScreen showAdmin={false} />);
  await act(async () => {});
  fireEvent.press(screen.getByTestId('settings-category-persistent'));
  expect(await screen.findByText('등록된 영구 에이전트 세션이 없습니다.')).toBeTruthy();
  expect(screen.getByTestId('persistent-session-create')).toBeTruthy();
});

test('back goes editor, then the PAS list, then the settings list; unsaved input asks first', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const screen = await openList();
  await openEditor(screen);
  await waitFor(() => expect(screen.getByLabelText('세션 이름').props.value).toBe('관제 세션'));
  fireEvent.changeText(screen.getByLabelText('세션 이름'), '고친 이름');
  fireEvent.press(screen.getByLabelText('영구 에이전트 세션 이전 화면으로 돌아가기'));
  expect(alert).toHaveBeenCalledWith('저장하지 않은 변경', expect.any(String), expect.any(Array));
  expect(screen.getByTestId('persistent-session-editor')).toBeTruthy();

  const discard = (alert.mock.calls[0][2] ?? []).find((button) => button.text === '버리기');
  await act(async () => { discard?.onPress?.(); });
  expect(screen.queryByTestId('persistent-session-editor')).toBeNull();
  expect(screen.queryByLabelText('영구 에이전트 세션 이전 화면으로 돌아가기')).toBeNull();
  expect(screen.getByTestId('settings-phone-index', { includeHiddenElements: true }).props.importantForAccessibility).toBe('no-hide-descendants');

  fireEvent.press(screen.getByLabelText('모든 설정으로 돌아가기'));
  expect(screen.getByTestId('settings-phone-index', { includeHiddenElements: true }).props.importantForAccessibility).toBe('auto');
});

test('after a lost create answer the session is not created again; only re-reading the list is offered', async () => {
  api.createPersistentSession.mockRejectedValue(new TypeError('Network request failed'));
  const screen = await openList();
  fireEvent.press(screen.getByTestId('persistent-session-create'));
  await screen.findByTestId('persistent-session-editor');
  expect(await screen.findByText(/서버가 정한 첫 인사 문장/)).toBeTruthy();
  // 목록 읽기가 끝나 저장 단추가 「세션 추가」로 돌아온 뒤에 고치고 저장한다.
  expect(await screen.findByText('세션 추가')).toBeTruthy();
  fireEvent.changeText(screen.getByLabelText('세션 이름'), '응답이 사라질 세션');
  fireEvent.press(await screen.findByText('폴더 A'));
  fireEvent.press(screen.getByTestId('settings-scope-save'));
  expect(await screen.findByText(/세션이 일반 세션으로 만들어졌을 수 있으니/)).toBeTruthy();
  expect(api.createPersistentSession).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/오류 원문은 표시하지 않습니다/)).toBeNull();

  fireEvent.press(screen.getByTestId('settings-scope-save'));
  fireEvent.changeText(screen.getByLabelText('세션 이름'), '이름을 바꿔도');
  fireEvent.press(screen.getByTestId('settings-scope-save'));
  await act(async () => {});
  expect(api.createPersistentSession).toHaveBeenCalledTimes(1);

  fireEvent.press(screen.getByTestId('persistent-session-reread'));
  await waitFor(() => expect(screen.queryByTestId('persistent-session-editor')).toBeNull());
  expect(api.listPersistentSessions.mock.calls.length).toBeGreaterThanOrEqual(3);
});

test('a session without profile and node shows what is missing and cannot be saved or released', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const bare = resource({ agent_id: null, agent_name: null, node_id: null });
  api.listPersistentSessions.mockResolvedValue({ sessions: [bare], total: 1, create_defaults: createDefaults });
  api.getPersistentSession.mockResolvedValue({ session: bare });
  const screen = await openList();
  expect(screen.getByText(/프로필 정보 없음 · model-a-real/)).toBeTruthy();
  await openEditor(screen);
  await waitFor(() => expect(screen.getByLabelText('세션 이름').props.value).toBe('관제 세션'));
  expect(screen.getByText('프로필 정보 없음')).toBeTruthy();
  expect(await screen.findByText('이 세션의 노드를 알 수 없어 편집할 수 없습니다.')).toBeTruthy();
  expect(screen.queryByText(/지금 값 그대로 저장됩니다/)).toBeNull();
  expect(api.listModelPresets).not.toHaveBeenCalled();

  fireEvent.changeText(screen.getByLabelText('세션 이름'), '이름만 바꿔도');
  fireEvent.press(screen.getByTestId('settings-scope-save'));
  fireEvent.press(screen.getByTestId('persistent-session-release'));
  await act(async () => {});
  expect(api.updatePersistentSession).not.toHaveBeenCalled();
  expect(alert).not.toHaveBeenCalled();
});

test('a failed read of one session keeps the edit footer label, not the add label', async () => {
  api.getPersistentSession.mockRejectedValue(failure(503, 'NODE_UNAVAILABLE', '불러오지 못했습니다.'));
  const screen = await openList();
  fireEvent.press(screen.getByTestId('persistent-session-pas-1'));
  expect(await screen.findByTestId('persistent-session-reload')).toBeTruthy();
  expect(screen.getByText('저장')).toBeTruthy();
  expect(screen.queryByText('세션 추가')).toBeNull();
});
