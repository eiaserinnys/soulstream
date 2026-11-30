jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');
jest.mock('@expo/vector-icons/MaterialCommunityIcons', () => 'MaterialCommunityIcons');
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(() => Promise.resolve()) }));
jest.mock('../../hooks/useOpenContentLink', () => ({ useOpenContentLink: () => jest.fn(() => Promise.resolve()) }));
jest.mock('../../hooks/useInputRequestTimer', () => ({ useInputRequestTimer: () => ({ remainingSec: 299, isExpired: false }) }));
jest.mock('../../components/planner/PlannerMarkdownText', () => ({ PlannerMarkdownText: () => null }));

import { Alert, Text, TouchableOpacity } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { appI18n, applyLanguage } from '../appI18n';
import type { Language } from '../../../../packages/i18n/src/app';
import {
  liveDeletedCardRow,
  liveDocuments,
  liveFixtureResponse,
  type LiveDocumentKey,
} from '../../../../packages/chat-ui/fixtures/live-documents';
import { AttachmentReadError } from '../../api/attachmentEndpoints';
import type { CardDto } from '../../api/cardTypes';
import type { SessionEvent } from '../../api/types';
import { chatUiFixtureEvent } from '../../component-review/chat-ui-fixtures';
import { persistentJevCandidatesFixture } from '../../component-review/persistentJevCandidatesFixture';
import { AppModalSurface } from '../../components/AppModalSurface';
import { AttachmentPreviewModal } from '../../components/AttachmentPreviewModal';
import { AttachmentPickerButton } from '../../components/chat/AttachmentPickerButton';
import { ChatInputRequest } from '../../components/chat/ChatInputRequest';
import { ChatToolApprovalRequest } from '../../components/chat/ChatToolApprovalRequest';
import { ClaudeRuntimeSchedulesStrip } from '../../components/chat/ClaudeRuntimeSchedulesStrip';
import { ClaudeRuntimeTasksStrip } from '../../components/chat/ClaudeRuntimeTasksStrip';
import type { ChatRenderItem } from '../../components/chat/groupChatEvents';
import {
  formatAssignedCardContextSnapshot,
  placeJevCandidateCaptions,
  placeTurnSummaries,
} from '../../components/chat/turnSummaryProjection';
import { ChatUiControllerProvider } from '../../components/chat-ui/ChatUiControllerProvider';
import { ChatUiMessage } from '../../components/chat-ui/ChatUiMessage';
import { ToolEvent } from '../../components/events/ToolEvent';
import { ImageViewerModal } from '../../components/ImageViewerModal';
import { MessageAttachments } from '../../components/MessageAttachments';
import { MessageAttachmentLoaderProvider } from '../../hooks/MessageAttachmentLoader';
import { useMessageAttachments } from '../../hooks/useMessageAttachments';
import type { AttachmentView } from '../../lib/attachment-view';
import { useAuthStore } from '../../store/authStore';
import { useCardStore } from '../../store/cardStore';
import { useChatStore } from '../../store/chatStore';
import { useLiveSignalStore } from '../../store/liveSignalStore';
import { useSettingsStore } from '../../store/settingsStore';

const HANGUL = /[가-힣]/;
const LANGUAGES = ['en', 'ja'] as const;
const SERVER = 'https://chat.example';

function copyOf(tree: unknown): string[] {
  const copy: string[] = [];
  const walk = (node: any) => {
    if (node === null || node === undefined || typeof node === 'boolean') return;
    if (typeof node === 'string' || typeof node === 'number') { copy.push(String(node)); return; }
    if (Array.isArray(node)) { node.forEach(walk); return; }
    const props = node.props ?? {};
    for (const key of ['accessibilityLabel', 'accessibilityHint', 'placeholder', 'aria-label', 'title']) {
      if (typeof props[key] === 'string') copy.push(props[key]);
    }
    walk(node.children);
  };
  walk(tree);
  return copy;
}
type Screen = ReturnType<typeof render>;
const korean = (screen: Screen) => copyOf(screen.toJSON()).filter(value => HANGUL.test(value));
const text = (screen: Screen) => copyOf(screen.toJSON()).join('\n');

/** Sample rows and documents are data; only the app's own copy may be Korean. */
const latin = <T,>(value: T): T => JSON.parse(JSON.stringify(value).replace(/[가-힣]+/g, 'item')) as T;

async function speak(language: Language) {
  await act(async () => { applyLanguage(language); });
}
const settle = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); };

beforeEach(async () => {
  await useAuthStore.persist.rehydrate();
  await useSettingsStore.persist.rehydrate();
  useAuthStore.setState({ jwt: 'token' });
  useSettingsStore.setState({ serverUrl: SERVER, nodeId: 'node-1' });
  useChatStore.setState({ eventsBySession: {}, claudeRuntimeBySession: {} });
  const attempts = new Map<string, number>();
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/respond')) throw new Error('offline');
    if (url.includes('/s-slow/')) return new Promise<Response>(() => {});
    const attempt = (attempts.get(url) ?? 0) + 1;
    attempts.set(url, attempt);
    const answer = liveFixtureResponse(url, attempt, { now: Date.now() });
    const status = answer?.status ?? 200;
    const body = latin(answer?.body ?? { ok: true });
    return { ok: status < 400, status, statusText: String(status), headers: new Headers({ 'Content-Type': 'application/json' }),
      json: async () => body, text: async () => JSON.stringify(body) } as Response;
  }) as typeof fetch;
});

afterEach(async () => {
  await speak('ko');
  useCardStore.setState({ rows: {}, details: {} });
  useLiveSignalStore.getState().reset();
  jest.restoreAllMocks();
});

function mountLive(keys: LiveDocumentKey[]) {
  return render(<ChatUiControllerProvider sessionId="session-live" appendGeneratedText={() => ({ ok: true })}>
    {keys.map(key => <ChatUiMessage key={key}
      event={chatUiFixtureEvent('normal', { document: latin(liveDocuments[key]), ui_id: `review_${key}` })} />)}
  </ChatUiControllerProvider>);
}

const approval = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: 'tool_approval_requested',
  data: { approval_id: id, tool_name: 'Read file', agent_name: 'Sample agent', ...extra } }) as unknown as SessionEvent;

const view = (key: string, name: string, extra: Partial<AttachmentView> = {}): AttachmentView => ({
  key, name, mimeType: 'text/plain', byteSize: 20, previewKind: 'text', readContext: { type: 'owner' },
  source: { kind: 'ready', attachmentId: key, previewUrl: null, originalUrl: `/api/attachments/${key}/content` }, ...extra,
});
const picture = (key: string) => view(key, `${key}.png`, { mimeType: 'image/png', previewKind: 'image',
  source: { kind: 'ready', attachmentId: key, previewUrl: `${SERVER}/${key}.png`, originalUrl: `${SERVER}/${key}.png` } });
const unavailable = (key: string, availability: 'missing' | 'unavailable' | 'unresolved') =>
  view(key, `${key}.txt`, { source: { kind: 'unavailable', availability } });

describe.each(LANGUAGES)('%s chat screens', language => {
  beforeEach(() => speak(language));

  test('live chat-ui rows, node tiles and the stale time', async () => {
    useCardStore.getState().putCard(latin(liveDeletedCardRow(Date.now())) as CardDto);
    const screen = mountLive(['cardList', 'cards', 'sessions', 'nodes', 'nodeStats']);
    await waitFor(() => expect(screen.getAllByTestId('chat-ui-live-ready')).toHaveLength(5));
    await waitFor(() => expect(screen.getByTestId('chat-ui-live-deleted-title')).toBeTruthy());
    await settle();
    expect(korean(screen)).toEqual([]);
    act(() => useLiveSignalStore.getState().disconnected());
    await settle();
    expect(korean(screen)).toEqual([]);
  });

  test.each([
    ['forbidden', 'locked', 'chat-ui-live-forbidden'],
    ['failed', 'flaky', 'chat-ui-live-failed'],
    ['empty', 'empty', 'chat-ui-live-notice'],
  ] as const)('live chat-ui %s state', async (_state, key, testID) => {
    const screen = mountLive([key]);
    await waitFor(() => expect(screen.getByTestId(testID)).toBeTruthy());
    expect(korean(screen)).toEqual([]);
  });

  test('tool approval: waiting, realtime, handled, approved, rejected and failed', async () => {
    useChatStore.setState({ eventsBySession: { 's-chat': [
      { id: 'resolved', type: 'tool_approval_resolved', data: { approval_id: 'handled' } } as unknown as SessionEvent,
    ] } });
    const waiting = render(<>
      <ChatToolApprovalRequest event={approval('waiting')} sessionId="s-chat" />
      <ChatToolApprovalRequest event={approval('voice', { realtime: true })} sessionId="s-chat" />
      <ChatToolApprovalRequest event={approval('handled')} sessionId="s-chat" />
    </>);
    expect(korean(waiting)).toEqual([]);
    waiting.unmount();
    for (const [button, key] of [[0, 'ui:chat.approved'], [1, 'ui:chat.denied']] as const) {
      const screen = render(<ChatToolApprovalRequest event={approval(`decide-${button}`)} sessionId="s-chat" />);
      await act(async () => { fireEvent.press(screen.UNSAFE_getAllByType(TouchableOpacity)[button]); });
      expect(text(screen)).toContain(appI18n.t(key));
      expect(korean(screen)).toEqual([]);
      screen.unmount();
    }
    useSettingsStore.setState({ serverUrl: '' });
    const failed = render(<ChatToolApprovalRequest event={approval('no-server')} sessionId="s-chat" />);
    await act(async () => { fireEvent.press(failed.UNSAFE_getAllByType(TouchableOpacity)[0]); });
    expect(failed.getByTestId('tool-approval-error')).toBeTruthy();
    expect(korean(failed)).toEqual([]);
  });

  test('input request: choosing, answered, timed out, sending and failed', async () => {
    const single = { question: 'Pick one?', multiSelect: false,
      options: [{ label: 'Yes', description: 'Go ahead', preview: 'npm test' }, { label: 'No' }] };
    const many = { question: 'Pick many?', header: 'Scope', multiSelect: true, options: [{ label: 'A' }, { label: 'B' }] };
    const request = (id: string, questions: unknown[] = [single, many]) => ({ id, type: 'input_request',
      data: { type: 'input_request', request_id: id, started_at: 1, timeout_sec: 300, questions } }) as unknown as SessionEvent;
    useChatStore.setState({ eventsBySession: { 's-chat': [
      { id: 'a', type: 'input_request_responded', data: { request_id: 'answered' } },
      { id: 'b', type: 'input_request_expired', data: { request_id: 'expired' } },
    ] as unknown as SessionEvent[] } });
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const screen = render(<>
      <ChatInputRequest event={request('waiting')} sessionId="s-chat" />
      <ChatInputRequest event={request('answered')} sessionId="s-chat" />
      <ChatInputRequest event={request('expired')} sessionId="s-chat" />
    </>);
    expect(korean(screen)).toEqual([]);
    screen.unmount();

    const sending = render(<ChatInputRequest event={request('slow', [single])} sessionId="s-slow" />);
    await act(async () => { fireEvent.press(sending.getByTestId('input-request-option-0-0')); });
    expect(korean(sending)).toEqual([]);
    sending.unmount();

    const failed = render(<ChatInputRequest event={request('failing', [single])} sessionId="s-chat" />);
    await act(async () => { fireEvent.press(failed.getByTestId('input-request-option-0-0')); });
    await waitFor(() => expect(failed.getByTestId('input-request-error')).toBeTruthy());
    expect(korean(failed)).toEqual([]);
  });

  test('message attachments: gallery, file rows, loading, retry and a failed read', async () => {
    function Read() {
      const read = useMessageAttachments({ event: { id: '1', type: 'user_message',
        data: { attachments: ['/tmp/a.txt'] } } as unknown as SessionEvent });
      return <MessageAttachments items={read.items} role="user" loading={read.phase === 'loading'} failure={read.failure}
        onRetry={read.retry} />;
    }
    const screen = render(<>
      <MessageAttachments role="assistant" items={[picture('one'), picture('two'), unavailable('gone', 'missing'),
        unavailable('off', 'unavailable')]} />
      <MessageAttachments items={[]} role="user" loading />
      <MessageAttachments items={[]} role="user" onRetry={jest.fn()}
        failure={{ status: 503, message: 'Server unavailable', retryable: true }} />
      <MessageAttachmentLoaderProvider loader={async () => { throw new Error('offline'); }}><Read /></MessageAttachmentLoaderProvider>
    </>);
    await settle();
    expect(korean(screen)).toEqual([]);
  });

  test('attachment preview: every read state, paging, saving and the plain image viewer', async () => {
    const failing = (kind: ConstructorParameters<typeof AttachmentReadError>[0]) =>
      view(kind, `${kind}.txt`, { loadText: async () => { throw new AttachmentReadError(kind); } });
    const cases: AttachmentView[] = [
      view('binary', 'archive.bin', { mimeType: 'application/octet-stream', previewKind: 'info' }),
      unavailable('missing', 'missing'),
      unavailable('off', 'unavailable'),
      unavailable('unresolved', 'unresolved'),
      view('empty', 'empty.txt', { byteSize: 0 }),
      failing('denied'),
      failing('not-found'),
      failing('unauthorized'),
      failing('conflict'),
      failing('retryable'),
      failing('preview-failed'),
      view('long', 'long.txt', { loadText: async () => ({ text: 'sample', truncated: true }) }),
      view('meta', 'meta.txt', { loadMetadata: async () => { throw Object.assign(new Error('x'), { status: 403 }); } }),
      view('meta-gone', 'meta-gone.txt', { loadMetadata: async () => { throw Object.assign(new Error('x'), { status: 401 }); } }),
      view('meta-down', 'meta-down.txt', { loadMetadata: async () => { throw Object.assign(new Error('x'), { status: 500 }); } }),
    ];
    for (const item of cases) {
      const screen = render(<AttachmentPreviewModal item={item} onClose={jest.fn()} />);
      await settle();
      expect({ [item.key]: korean(screen) }).toEqual({ [item.key]: [] });
      screen.unmount();
    }
    const [first, second] = [view('a', 'a.txt', { byteSize: 0 }), view('b', 'b.txt', { byteSize: 0 })];
    const paged = render(<AttachmentPreviewModal item={first!} items={[first!, second!]} onClose={jest.fn()}
      onSaveOriginal={async () => { throw new Error(''); }} />);
    await act(async () => { fireEvent.press(paged.getByTestId('chat-image-viewer-save-original')); });
    await settle();
    expect(korean(paged)).toEqual([]);
    paged.unmount();
    const plain = render(<ImageViewerModal sources={[{ uri: `${SERVER}/plain.png` }]} initialIndex={0} onClose={jest.fn()} />);
    expect(korean(plain)).toEqual([]);
  });

  test('tool events: waiting, done, failed, truncated, trace failure and progress', async () => {
    const descriptor = { attachment_id: 'full', name: 'full.txt', mime_type: 'text/plain', byte_size: 10,
      checksum_sha256: null, width: null, height: null, preview_kind: 'text', preview_mime_type: 'text/plain' };
    const api = { getTimelineTrace: jest.fn(async (_session: string, id: string) => {
      if (id === 'broken') throw new Error('offline');
      return { progress: [{ payload: { text: 'step one' } }] } as never;
    }) };
    const start = (id: string, data: Record<string, unknown>) =>
      ({ id, type: 'tool_start', data }) as unknown as SessionEvent;
    const result = (data: Record<string, unknown>) => ({ id: 'result', type: 'tool_result', data }) as unknown as SessionEvent;
    const screen = render(<>
      <ToolEvent sessionId="s" api={api} start={start('a', { tool_input: 'ls', timeline_id: 'ok',
        truncation: { original_bytes: 2048, attachment: descriptor } })} result={result({ result: '' })} />
      <ToolEvent sessionId="s" api={api} start={start('b', { tool_name: 'Read', timeline_id: 'broken', tool_input: '' })} />
      <ToolEvent sessionId="s" api={api} start={start('c', { tool_name: 'Bash', tool_input: 'x' })}
        result={result({ result: 'boom', is_error: true, truncation: { original_bytes: 4096, attachment: null } })} />
      <ToolEvent presentation="manuscript" sessionId="s" api={api} start={start('d', { tool_name: 'Edit', tool_input: 'y' })}
        result={result({ result: 'no', is_error: true })} />
    </>);
    for (const header of screen.getAllByTestId('tool-event-header-touch')) {
      await act(async () => { fireEvent.press(header); });
    }
    await settle();
    expect(screen.getByTestId('tool-event-retry-touch')).toBeTruthy();
    expect(korean(screen)).toEqual([]);
  });

  test('background task strip: counts, modes, rows, output and failures', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    useChatStore.setState({ claudeRuntimeBySession: { 's-run': {
      updatedAt: 1, schedules: {}, notifications: {}, remoteTriggers: {},
      planMode: { active: true, updatedAt: 1 },
      worktreeMode: { active: false, worktreeAction: 'keep', updatedAt: 1 },
      tasks: {
        bash: { taskId: 'bash', status: 'running', updatedAt: 3, taskType: 'bash', isBackgrounded: true },
        agent: { taskId: 'agent', status: 'failed', updatedAt: 2, taskType: 'agent', isBackgrounded: true },
        plain: { taskId: 'plain', status: 'completed', updatedAt: 1, subject: 'Sample subject' },
        untyped: { taskId: 'untyped', status: 'completed', updatedAt: 0 },
      },
    } } });
    const api = {
      listClaudeBackgroundTasks: jest.fn(() => new Promise(() => {})),
      getClaudeBackgroundTaskOutput: jest.fn(async () => ({ taskId: 'bash', output: '', message: '' })),
      stopClaudeBackgroundTask: jest.fn(async () => { throw {}; }),
    } as never;
    const screen = render(<ClaudeRuntimeTasksStrip sessionId="s-run" api={api} />);
    fireEvent.press(screen.getByTestId('runtime-tasks-header-touch'));
    expect(korean(screen)).toEqual([]);
    await act(async () => { fireEvent.press(screen.getByTestId('runtime-task-stop-touch-bash')); });
    await act(async () => { fireEvent.press(screen.getByTestId('runtime-task-output-touch-bash')); });
    await waitFor(() => expect(screen.getByTestId('runtime-output-modal')).toBeTruthy());
    expect(korean(screen)).toEqual([]);
    expect(alert).toHaveBeenCalled();
    expect(alert.mock.calls.flat().filter(value => typeof value === 'string' && HANGUL.test(value))).toEqual([]);
  });

  test('attachment picker button and the modal close area', () => {
    const screen = render(<>
      <AttachmentPickerButton onPress={jest.fn()} uploading={false} />
      <AppModalSurface visible variant="compact" modalId="modal_card_assignment" onRequestClose={jest.fn()}>
        <Text>Body</Text>
      </AppModalSurface>
    </>);
    expect(korean(screen)).toEqual([]);
  });
});

const snapshot = { capturedAt: '2026-10-02T01:00:00Z', cards: [
  { id: 'a', title: 'First card', status: 'running', latestCommentAt: '2026-10-02T00:30:00Z', latestReportAt: '2026-10-02T00:20:00Z' },
  { id: 'b', title: 'Second card', status: 'review', latestCommentAt: null, latestReportAt: null },
  { id: 'c', title: 'Old card', status: 'queued' },
] };

function summaryCopy(): string[] {
  const input = { id: '5', type: 'user_message', data: { text: 'go', input_id: 'in-1' } };
  const events = [input, { id: '41', type: 'debug', data: { kind: 'assigned_card_context_snapshot', content: 'prepared',
    capture: { source: 'prepared_model_input', identityMissing: false, registrationId: 'r', executionCommandId: 'e',
      inputId: 'in-1', snapshot } } }, persistentJevCandidatesFixture('42', 'in-1', { selectedCount: 0 })] as unknown as SessionEvent[];
  const base = [{ kind: 'event', event: input, key: 'input' }] as unknown as ChatRenderItem[];
  return placeTurnSummaries(placeJevCandidateCaptions(base, events), events).flatMap(item =>
    item.kind === 'turn-summary' ? [item.content] : item.kind === 'jev-candidates' ? [item.title, ...item.lines] : []);
}

test('turn summaries follow the language and the Korean text is unchanged', async () => {
  expect(summaryCopy()).toEqual([
    'Jev 후보 0',
    '2점 이상인 후보가 없습니다.',
    'First card · 실행 중 · 마지막 보고 40분 전 · 최근 커멘트 이후 보고 없음\nSecond card · 검수 대기 · 보고 없음\nOld card · 대기 · 마지막 보고 시각 확인 불가',
  ]);
  expect(formatAssignedCardContextSnapshot({ cards: [] })).toBe('담당 카드 없음');
  await speak('en');
  expect([...summaryCopy(), formatAssignedCardContextSnapshot({ cards: [] })].filter(value => HANGUL.test(value))).toEqual([]);
});

test('an open live card list redraws when the language changes', async () => {
  const screen = mountLive(['flaky']);
  await waitFor(() => expect(screen.getByText('카드 목록을 불러오지 못했습니다')).toBeTruthy());
  await speak('en');
  expect(screen.queryByText('카드 목록을 불러오지 못했습니다')).toBeNull();
  expect(screen.getByText("Couldn't load the cards")).toBeTruthy();
  expect(screen.getByText('Reload')).toBeTruthy();
  expect(korean(screen)).toEqual([]);
});

test('an open tool approval redraws when the language changes', async () => {
  const screen = render(<ChatToolApprovalRequest event={approval('redraw')} sessionId="s-chat" />);
  expect(screen.getByText('도구 승인')).toBeTruthy();
  expect(screen.getByText('승인')).toBeTruthy();
  await speak('en');
  expect(screen.queryByText('도구 승인')).toBeNull();
  expect(screen.getByText('Tool approval')).toBeTruthy();
  expect(screen.getByText('Approve')).toBeTruthy();
  expect(korean(screen)).toEqual([]);
});

test.each(['en', 'ja', 'zh-Hans'] as const)('%s schedule strip shows the next run on a 24-hour clock', async language => {
  await speak(language);
  const nextRunAt = new Date(2030, 10, 30, 15, 5, 9).toISOString();
  useChatStore.setState({ claudeRuntimeBySession: { 's-sch': {
    updatedAt: 1, tasks: {}, notifications: {}, remoteTriggers: {},
    schedules: {
      s: { scheduleId: 's', sessionId: 's-sch', kind: 'wakeup', status: 'failed', nextRunAt },
      t: { scheduleId: 't', sessionId: 's-sch', kind: 'cron', status: 'active' },
    },
  } } });
  const screen = render(<ClaudeRuntimeSchedulesStrip sessionId="s-sch" api={null} />);
  fireEvent.press(screen.UNSAFE_getAllByType(TouchableOpacity)[0]!);
  expect(text(screen)).toContain('15:05:09');
  expect(text(screen)).not.toMatch(/AM|PM|午前|午後|上午|下午|晚上/);
  expect(korean(screen)).toEqual([]);
});

test.each([
  ['en', ['2 d', '3 h', '12 min', 'now']],
  ['ja', ['2日前', '3時間前', '12分前', '数秒前']],
  ['zh-Hans', ['2天前', '3小时前', '12分钟前', '刚刚']],
] as const)('%s live card row times are short and the Korean wording is unchanged', async (language, short) => {
  const now = Date.now();
  const agedMinutes = [2 * 24 * 60, 3 * 60, 12, 0];
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const answer = liveFixtureResponse(String(input), 1, { now })!;
    const body = latin(answer.body) as { cards: Array<Record<string, unknown>> };
    const aged = { ...body, cards: body.cards.map((card, index) => ({ ...card,
      updatedAt: new Date(now - agedMinutes[index]! * 60_000).toISOString() })) };
    return { ok: true, status: 200, statusText: '200', headers: new Headers({ 'Content-Type': 'application/json' }),
      json: async () => aged, text: async () => JSON.stringify(aged) } as Response;
  }) as typeof fetch;
  const screen = mountLive(['cardList']);
  await waitFor(() => expect(screen.getByTestId('chat-ui-live-ready')).toBeTruthy());
  for (const time of ['2일 전', '3시간 전', '12분 전', '방금 전']) expect(screen.getByText(time)).toBeTruthy();
  await speak(language);
  for (const time of short) expect(screen.getByText(time)).toBeTruthy();
});
