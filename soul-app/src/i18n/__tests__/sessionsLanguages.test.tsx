jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');
jest.mock('@expo/vector-icons/MaterialCommunityIcons', () => 'MaterialCommunityIcons');
jest.mock('expo-crypto', () => { let n = 0; return { randomUUID: jest.fn(() => `sessions-lang-${++n}`) }; });
jest.mock('expo-image-picker', () => ({ requestMediaLibraryPermissionsAsync: jest.fn(), launchImageLibraryAsync: jest.fn() }));
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));
jest.mock('react-native-enriched-markdown', () => ({
  EnrichedMarkdownText: (props: any) => require('react').createElement(require('react-native').Text, props, props.markdown),
}));
jest.mock('../../components/planner/PlannerMarkdownText', () => ({
  PlannerMarkdownText: ({ markdown }: { markdown: string }) => require('react').createElement(require('react-native').Text, null, markdown),
}));
jest.mock('../../hooks/useOpenContentLink', () => ({ useOpenContentLink: () => jest.fn(() => Promise.resolve()) }));
jest.mock('../../hooks/useChatAttachments', () => ({
  useChatAttachments: () => ({ attachments: [], uploading: false, attachmentsReady: true, pickAttachment: jest.fn(),
    uploadAttachment: jest.fn(), removeAttachment: jest.fn(), clearAttachments: jest.fn(), restoreAttachments: jest.fn() }),
}));
jest.mock('../../hooks/usePlannerActions', () => ({ usePlannerActions: () => ({ createFolderSession: jest.fn() }) }));
jest.mock('../../hooks/useSessionSearch', () => ({ useSessionSearch: () => mockSearch }));
jest.mock('../../theme', () => ({ ...jest.requireActual('../../theme'), useDeviceType: () => mockDevice }));
jest.mock('../../navigation/PersistentSessionContext', () => ({
  ...jest.requireActual('../../navigation/PersistentSessionContext'),
  useOptionalPersistentSessionHost: () => ({ requestEntry: jest.fn() }),
  usePersistentSessionScene: (selector: (state: unknown) => unknown) =>
    selector({ session: { agent_name: 'Sample agent' }, sessions: [{}, {}], setSettingsOpen: jest.fn() }),
}));

import React from 'react';
import { ActionSheetIOS, Text } from 'react-native';
import { act, fireEvent, render, renderHook, waitFor, within } from '@testing-library/react-native';
import { applyLanguage, translate as appTranslate } from '../appI18n';
import type { Language } from '../../../../packages/i18n/src/app';
import type { PersistentReportEntry } from '../../../../packages/wire-schema/src/persistent_report';
import type { AppUsageSummarySnapshot } from '../../api/usageEndpoints';
import type { ModelPresetAvailability } from '../../../../packages/soul-ui/src/lib/model-preset-availability';
import { parsePlannerFolder } from '../../api/plannerTypes';
import { AutomaticRefreshIndicator } from '../../components/AutomaticRefreshIndicator';
import { ChatUiControllerProvider, useChatUiNotice } from '../../components/chat-ui/ChatUiControllerProvider';
import { FrameLoading } from '../../components/FrameLoading';
import { PersistentReportCardExpansion } from '../../components/persistent/PersistentReportCardExpansion';
import { PersistentReportPager } from '../../components/persistent/PersistentReportPager';
import { PersistentReportSheet } from '../../components/persistent/PersistentReportSheet';
import { reportStyles } from '../../components/persistent/persistentReportStyles';
import { PersistentSessionTaskList } from '../../components/persistent/PersistentSessionTaskList';
import { PersistentSessionWeeklyUsage } from '../../components/persistent/PersistentSessionWeeklyUsage';
import { cardQuestionChipLabel, renderCardQuestionSurface } from '../../components/persistent/cardQuestionSurface';
import { usePasContextMenu } from '../../components/persistent/usePasContextMenu';
import { SessionSuccessionSheet } from '../../components/planner/SessionSuccessionSheet';
import { TodayCardComposer } from '../../components/planner/TodayCardComposer';
import { SearchContentScopeToggles } from '../../components/search/SearchContentScopeToggles';
import { SearchFilterChips } from '../../components/search/SearchFilterChips';
import { SearchFilterModal } from '../../components/search/SearchFilterModal';
import { SearchResultMessageRow } from '../../components/search/SearchResultMessageRow';
import { SearchScopeSegment } from '../../components/search/SearchScopeSegment';
import { SessionCardView } from '../../components/SessionCardView';
import { formatModelPresetUnavailableReason } from '../../components/sheets/newSessionSelection';
import { useSessionReviewAcknowledge } from '../../components/useSessionReviewAcknowledge';
import { installProductionGlobalErrorHandler, type ErrorUtilsLike } from '../../lib/global-error-handler';
import { usageSummaryGaugesForApp } from '../../lib/usage-summary-pool';
import { SearchScreen } from '../../screens/SearchScreen';
import { useAppNoticeStore } from '../../store/appNoticeStore';
import { useAuthStore } from '../../store/authStore';
import { useCardStore } from '../../store/cardStore';
import { useDraftStore } from '../../store/draftStore';
import { DEFAULT_SEARCH_FILTERS, useSearchStore } from '../../store/searchStore';
import { useSessionStore } from '../../store/sessionStore';
import { useSettingsStore } from '../../store/settingsStore';
import { measurePersistentReports } from '../../test-utils/persistent-report-layout';
import { cardFixture } from '../../test-support/cards';
import { useTokens } from '../../theme';

let mockDevice = 'phone';
const mockSearch = {
  sessionResults: [], sessionMatches: [], searchStatus: null, messageResults: [], navigationResults: [],
  loading: false, expansionPending: false, expansionFailed: false, error: null, hasMore: false, loadMore: jest.fn(),
};
const HANGUL = /[가-힣]/;
const LANGUAGES = ['en', 'ja'] as const;
const SERVER = 'https://sessions.example';
const AT = '2026-11-30T08:00:00Z';
const originalFetch = global.fetch;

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
    if (typeof props.accessibilityValue?.text === 'string') copy.push(props.accessibilityValue.text);
    for (const action of props.accessibilityActions ?? []) if (action.label) copy.push(action.label);
    walk(node.children);
  };
  walk(tree);
  return copy;
}
type Screen = ReturnType<typeof render>;
const korean = (screen: Screen) => copyOf(screen.toJSON()).filter(value => HANGUL.test(value));
const text = (screen: Screen) => copyOf(screen.toJSON()).join('\n');
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });
async function speak(language: Language) {
  await act(async () => { applyLanguage(language); });
}

const report = (overrides: Partial<PersistentReportEntry> = {}): PersistentReportEntry => ({
  key: 'see_1', kind: 'see', title: 'Sample report', card_numbers: [], context: 'Sample context', action: '',
  options: [], state: 'open', answer: '', updated_at: AT, ...overrides,
});

function Sheet(props: Partial<React.ComponentProps<typeof PersistentReportSheet>> & { entry: PersistentReportEntry }) {
  const t = useTokens();
  return <PersistentReportSheet index={0} count={1} current compact={false} showNav={false} width={318}
    styles={reportStyles(t, 0, false)} titleRef={jest.fn()} onStep={jest.fn()} onExpand={jest.fn()}
    onOption={jest.fn()} onDismiss={jest.fn()} onCard={jest.fn()} onLink={jest.fn()} {...props} />;
}

function Notice() {
  return <Text testID="report-notice">{useChatUiNotice()}</Text>;
}

const session = (overrides: Record<string, unknown> = {}) => ({ agentSessionId: 's-1', displayName: 'Sample session',
  status: 'running', agentName: 'Sample agent', nodeId: 'node-1', createdAt: AT, updatedAt: AT, ...overrides }) as never;

function Cards({ cards }: { cards: Array<Record<string, unknown>> }) {
  return <>{cards.map((card, index) => <SessionCardView key={index} session={session(card)} onPress={jest.fn()}
    folderName="Sample folder" serverUrl={SERVER} jwt={null} narrow={card.narrow === true}
    review={{ acknowledge: jest.fn(async () => undefined), inFlight: false }} />)}</>;
}

const preset = (overrides: Partial<ModelPresetAvailability>): ModelPresetAvailability => ({ id: 'sol', label: 'Sol',
  backend: 'codex', available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false, ...overrides });
const resetsAt = new Date(2030, 10, 28, 12, 20).toISOString();
const presets = [
  preset({ reason: 'quota_exhausted', reason_window: 'seven_day', quota_label: '7일', reason_label: '7일 사용량 제한',
    resets_at: resetsAt, supported_efforts: ['low', 'high'] }),
  preset({ id: 'luna', label: 'Luna', available: false, reason: 'limit_rejected', reason_window: 'five_hour',
    reason_label: '5시간 한도 거부 중', resets_at: resetsAt }),
  preset({ id: 'terra', label: 'Terra', usage_warning: true }),
];
const successionApi: any = {
  getPage: jest.fn(async (pageId: string) => ({ page: { id: pageId, title: 'Sample folder', version: 1, archived: false,
    metadata: {}, createdAt: '', updatedAt: '' }, blocks: [], stateVector: 'sv' })),
  getPageSessionDefaults: jest.fn(async () => ({ agentId: 'sample-agent', nodeId: 'node-1', modelPreset: null,
    sourcePageId: 'page-1', sourceBlockId: 'b' })),
  listNodes: jest.fn(async () => ({ nodes: [{ nodeId: 'node-1' }] })),
  listNodeAgents: jest.fn(async () => ({ agents: [{ id: 'sample-agent', name: 'Sample agent', default_preset: 'sol' }] })),
  listModelPresets: jest.fn(async () => ({ model_presets: presets })),
  listAtomRootNodes: jest.fn(async () => ({ nodes: [] })),
  listAtomNodeChildren: jest.fn(async () => ({ children: [] })),
  listCards: jest.fn(async () => ({ cards: [] })),
};
const successionFolder = {
  page: { id: 'page-1', title: 'Sample folder', version: 1, archived: false, metadata: {}, createdAt: '', updatedAt: '' },
  blocks: [], folderId: 'folder-1', folderSummary: null, status: 'open', assignee: '', contextCount: 0, progress: null,
  projectPageId: 'page-1', parentFolderId: null, sessions: [], sessionIds: [],
} as unknown as ReturnType<typeof parsePlannerFolder>;

function usageNode(pool: Record<string, unknown>) {
  return { nodeId: 'node-1', fetchedAt: null, stale: false, staleSince: null, providers: {
    claude: { status: 'auto', source: null, sourceKind: 'unknown', observedAt: null, weeklyRemainingPercent: 71,
      weeklyResetAt: 1_900_000_000, shortRemainingPercent: null, shortResetAt: null, quotas: [], mode: 'pool',
      pool: { available_count: 0, total_count: 2, best_weekly_remaining_percent: 0, best_weekly_resets_at: null, ...pool } },
    codex: null, antigravity: null, opencode_go: null,
  } } as unknown as AppUsageSummarySnapshot['nodes'][number];
}

function fatalNotice() {
  let handler: ReturnType<ErrorUtilsLike['getGlobalHandler']> = jest.fn();
  const errorUtils: ErrorUtilsLike = { getGlobalHandler: () => handler, setGlobalHandler: next => { handler = next; } };
  useAppNoticeStore.setState({ notice: null });
  installProductionGlobalErrorHandler({ errorUtils, isDev: false, log: jest.fn() });
  handler(new Error('render exploded'), true);
  return useAppNoticeStore.getState().notice;
}

beforeEach(async () => {
  mockDevice = 'phone';
  await useAuthStore.persist.rehydrate();
  await useSettingsStore.persist.rehydrate();
  await useDraftStore.persist.rehydrate();
  useAuthStore.setState({ jwt: null });
  useSettingsStore.setState({ serverUrl: SERVER, nodeId: 'node-1', cardAssignments: {}, persistentSessionDevicePrefs: {} });
  useDraftStore.setState({ drafts: {} });
  useCardStore.setState({ rows: {}, seq: 0, rowSeq: {}, details: {}, pendingItemConfirmations: {} });
  useSessionStore.setState({ sessions: {}, catalog: { sessions: {}, folders: [{ id: 'folder-1', name: 'Sample folder', sortOrder: 0 } as never] } });
  useAppNoticeStore.setState({ notice: null });
  useSearchStore.getState().reset();
  global.fetch = jest.fn(async () => ({ ok: true, status: 200, statusText: 'OK', headers: new Headers({ 'Content-Type': 'application/json' }),
    json: async () => ({ cards: [] }), text: async () => '{}' }) as unknown as Response) as typeof fetch;
});
afterEach(async () => {
  global.fetch = originalFetch;
  await speak('ko');
  jest.restoreAllMocks();
});

describe.each(LANGUAGES)('%s session screens', language => {
  beforeEach(() => speak(language));

  test('persistent report sheets: toggles, answered, cancel, compact and undo row', () => {
    const screen = render(<>
      <Sheet entry={report({ card_numbers: [531], action: 'Read [the page](https://example.com)' })}
        onToggleCard={jest.fn()} onOpenReportWindow={jest.fn()} />
      <Sheet entry={report({ key: 'card_1', card_numbers: [531] })} count={2} expandedContent={<Text>Card body</Text>} onToggleCard={jest.fn()} />
      <Sheet entry={report({ key: 'ask_1', kind: 'ask', state: 'answered', answer: 'Yes' })} canCancel onCancel={jest.fn()} />
      <Sheet entry={report({ key: 'ask_2', kind: 'ask', state: 'answered', answer: 'Yes' })} cancelSent />
      <Sheet entry={report({ key: 'ask_3', kind: 'ask', options: ['Now', 'Later'] })} count={2} showNav />
      <Sheet entry={report({ key: 'see_2' })} compact count={2} />
      <Sheet entry={report({ key: 'see_3' })} undo={{ label: '#531', busy: false, expiresAt: Date.now() + 5000, onUndo: jest.fn() }} />
    </>);
    expect(korean(screen)).toEqual([]);
  });

  test('persistent report pager: paging, completion, hold and failed actions', async () => {
    mockDevice = 'tabletLandscape';
    const entries = [report({ key: 'card_531', card_id: 'card-531', card_status: 'review', card_numbers: [531] }),
      report({ key: 'see_9' })];
    const completion = { recent: null, busy: false, complete: jest.fn().mockResolvedValue(false), undo: jest.fn() };
    const send = { busy: false, close: jest.fn(() => true), canCancel: () => false, cancelSent: () => false,
      cancel: jest.fn(), sendOption: jest.fn() };
    const screen = render(<ChatUiControllerProvider sessionId="pas" appendGeneratedText={() => ({ ok: true as const })}>
      <Notice />
      <PersistentReportPager entries={entries} index={0} api={null} completion={completion as never} send={send as never}
        onSelect={jest.fn()} onDismiss={jest.fn().mockResolvedValue(false)} onFocusComposer={jest.fn()} />
    </ChatUiControllerProvider>);
    measurePersistentReports(screen);
    expect(screen.getByTestId('report-nav', { includeHiddenElements: true })).toBeTruthy();
    expect(korean(screen)).toEqual([]);
    const buttons = within(within(screen.getByTestId('report-sheet-card_531')).getByTestId('report-actions')).getAllByRole('button');
    for (const button of buttons) {
      await act(async () => { fireEvent.press(button); });
      expect(korean(screen)).toEqual([]);
    }
    await act(async () => { fireEvent.press(within(within(screen.getByTestId('report-sheet-see_9', { includeHiddenElements: true }))
      .getByTestId('report-actions', { includeHiddenElements: true })).getAllByRole('button', { includeHiddenElements: true })[0]!); });
    expect(screen.getByTestId('report-notice').props.children).not.toBe('');
    expect(korean(screen)).toEqual([]);
  });

  test('persistent session screen: task list loading, error, empty and grouped cards', async () => {
    const loading = render(<PersistentSessionTaskList api={{ listCards: jest.fn(() => new Promise(() => {})) } as never} onOpenCard={jest.fn()} />);
    expect(korean(loading)).toEqual([]);
    loading.unmount();
    const failed = render(<PersistentSessionTaskList api={{ listCards: jest.fn().mockRejectedValue(new Error('offline')) } as never} onOpenCard={jest.fn()} />);
    await waitFor(() => expect(failed.getByTestId('persistent-task-list-error-state')).toBeTruthy());
    expect(korean(failed)).toEqual([]);
    failed.unmount();
    const empty = render(<PersistentSessionTaskList api={{ listCards: jest.fn().mockResolvedValue({ cards: [] }) } as never} onOpenCard={jest.fn()} />);
    await waitFor(() => expect(empty.getByTestId('persistent-task-list-empty')).toBeTruthy());
    expect(korean(empty)).toEqual([]);
    empty.unmount();
    useCardStore.setState({ rows: {}, seq: 0, rowSeq: {} });
    const cards = (['running', 'blocked', 'review', 'queued', 'todo'] as const).map((status, index) =>
      cardFixture({ id: `card-${status}`, status, number: index + 1, title: `Sample ${status}`, request: 'Sample request' }));
    const grouped = render(<PersistentSessionTaskList api={{ listCards: jest.fn().mockResolvedValue({ cards }) } as never} onOpenCard={jest.fn()} />);
    await waitFor(() => expect(grouped.getByTestId('persistent-task-group-running')).toBeTruthy());
    await settle();
    expect(korean(grouped)).toEqual([]);
  });

  test('persistent session screen: weekly usage in every state', () => {
    const node = { nodeId: 'node-1', fetchedAt: '2026-11-30T07:00:00.000Z' } as never;
    const gauges = [{ id: 'codex' as const, label: 'Codex', remainingPercent: 18, resetAt: 1_900_000_000 }];
    const base = { node, gauges, loading: false, loadState: 'ready' as const, evaluatedAtMs: 1_800_000_000_000,
      onRetry: jest.fn(), onNextNode: jest.fn() };
    const screen = render(<>
      <PersistentSessionWeeklyUsage {...base} />
      <PersistentSessionWeeklyUsage {...base} gauges={usageSummaryGaugesForApp(usageNode({ earliest_available_at: resetsAt }))} />
      <PersistentSessionWeeklyUsage {...base} loadState="connectionError" />
      <PersistentSessionWeeklyUsage {...base} gauges={[]} loading />
      <PersistentSessionWeeklyUsage {...base} gauges={[]} loadState="connectionError" />
      <PersistentSessionWeeklyUsage {...base} gauges={[]} />
      <PersistentSessionWeeklyUsage {...base} gauges={[]} node={null} />
    </>);
    expect(korean(screen)).toEqual([]);
  });

  test('persistent session screen: card question, card details and menu', async () => {
    const entry = report({ key: 'question_1', kind: 'ask', question_id: 'q-1', question_kind: 'request', card_id: 'card-1',
      title: 'Sample question', action: 'Please check' });
    expect(cardQuestionChipLabel(entry, 'question') ?? '').not.toMatch(HANGUL);
    expect(cardQuestionChipLabel({ ...entry, question_kind: 'choice' }, 'question') ?? '').not.toMatch(HANGUL);
    function Surface() {
      const t = useTokens();
      const surface = renderCardQuestionSurface(entry, { expanded: false, expand: jest.fn(),
        detailView: { id: 'q-1', title: 'Sample question', background: 'Sample background', kind: 'request', options: [],
          attachments: [], thread: [], open: true, selectedOption: null, answer: null, revisedAt: '2026-11-30T05:05:00Z',
          awaitingAgent: false } }, { t, api: null, portraitUri: null,
        questionActions: { run: jest.fn(), pending: false }, reportSend: { busy: false, sendOption: jest.fn() },
        answerHold: { begin: jest.fn(), confirm: jest.fn(), release: jest.fn() } as never });
      return <>{surface?.meta}{surface?.body}{surface?.actions}</>;
    }
    const surface = render(<Surface />);
    expect(korean(surface)).toEqual([]);
    surface.unmount();
    const missingApi = render(<PersistentReportCardExpansion api={null} entry={report({ card_id: 'card-1' })} />);
    expect(korean(missingApi)).toEqual([]);
    missingApi.unmount();
    const missingLink = render(<PersistentReportCardExpansion api={{} as never} entry={report()} />);
    expect(korean(missingLink)).toEqual([]);
    missingLink.unmount();
    const failing = render(<PersistentReportCardExpansion api={{ getCard: jest.fn().mockRejectedValue(new Error('offline')) } as never}
      entry={report({ card_id: 'card-missing' })} />);
    await waitFor(() => expect(failing.getByTestId('persistent-report-card-retry')).toBeTruthy());
    expect(korean(failing)).toEqual([]);
    failing.unmount();
    const menu = renderHook(() => usePasContextMenu());
    expect(menu.result.current.items().map(item => item.label).filter(label => HANGUL.test(label))).toEqual([]);
  });

  test('search filter, chips, scope controls and message rows', () => {
    const filters = { ...DEFAULT_SEARCH_FILTERS, folderId: 'folder-1', nodeId: 'node-1', statuses: ['running' as const],
      backends: ['codex'], period: '7d' as const, eventCategories: ['messages' as const] };
    const folders = [{ id: 'folder-1', name: 'Sample folder' } as never];
    const screen = render(<>
      <SearchScopeSegment value="all" onChange={jest.fn()} />
      <SearchContentScopeToggles includeTurnSummaries includeHighlight includeStory={false} onChange={jest.fn()} />
      <SearchFilterChips filters={filters} folders={folders} onChange={jest.fn()} />
      {['user_message', 'intervention_sent', 'assistant_text', 'result', 'complete', 'thinking_delta', 'tool_start', 'tool_result']
        .map(eventType => <SearchResultMessageRow key={eventType} sessionTitle="Sample session" eventType={eventType}
          matchSource="message" preview="Sample preview" query="Sample" onPress={jest.fn()} />)}
      {(['turn_summary', 'highlight', 'story'] as const).map(matchSource => <SearchResultMessageRow key={matchSource}
        sessionTitle="Sample session" eventType="session" matchSource={matchSource} preview="Sample preview" query="" onPress={jest.fn()} />)}
      <SearchFilterModal visible tablet={false} filters={filters} folders={folders} nodeIds={['node-1']} backends={['codex', 'claude']}
        onChange={jest.fn()} onClose={jest.fn()} />
    </>);
    expect(korean(screen)).toEqual([]);
    expect(screen.getByText(`${appTranslate('app-sessions:search.period')} · ${appTranslate('accounts:quota.weekly')} ×`)).toBeTruthy();
  });

  test('search screen with no results', async () => {
    useSearchStore.getState().setQuery('Sample');
    const screen = render(<SearchScreen onOpenSession={jest.fn()} autoFocus={false} />);
    await settle();
    expect(korean(screen)).toEqual([]);
  });

  test('new session sheet: automatic effort, model reason and pickers', async () => {
    const sheet = jest.spyOn(ActionSheetIOS, 'showActionSheetWithOptions').mockImplementation(() => undefined);
    const screen = render(<SessionSuccessionSheet api={successionApi} folder={successionFolder as never} visible
      predecessorSessionId={null} onClose={jest.fn()} onCreated={jest.fn()} />);
    await waitFor(() => expect(screen.getByTestId('succession-execution-disclosure')).toBeTruthy());
    await settle();
    if (!screen.queryByTestId('succession-execution-details')) fireEvent.press(screen.getByTestId('succession-execution-disclosure'));
    await waitFor(() => expect(screen.getByTestId('succession-selection-effort')).toBeTruthy());
    expect(korean(screen)).toEqual([]);
    for (const row of ['succession-selection-node', 'succession-selection-agent', 'succession-selection-model', 'succession-selection-effort']) {
      fireEvent.press(screen.getByTestId(row));
    }
    const sheets = sheet.mock.calls.flatMap(([options]) => [options.title ?? '', ...options.options]);
    expect(sheet.mock.calls).toHaveLength(4);
    expect(sheets.filter(value => HANGUL.test(value))).toEqual([]);
  });

  test('composer run chip with the automatic model', () => {
    const screen = render(<TodayCardComposer api={null} />);
    expect(screen.getByTestId('card-execution-chip')).toBeTruthy();
    expect(korean(screen)).toEqual([]);
  });

  test('session cards: status chips, needs review and pending attention', () => {
    const screen = render(<Cards cards={[
      { status: 'running' }, { status: 'idle', narrow: true }, { status: 'completed' }, { status: 'error' },
      { status: 'completed', reviewRequired: true, reviewState: 'needs_review' },
      { status: 'running', pendingAttentions: [{ id: 'a', kind: 'approval', title: 'Approve', requiresDetail: true },
        { id: 'b', kind: 'approval', title: 'Approve again', requiresDetail: false }] },
    ]} />);
    expect(screen.getByTestId('session-card-review-ack')).toBeTruthy();
    expect(korean(screen)).toEqual([]);
  });

  test('review acknowledgement notices', async () => {
    const answers = [
      { ok: true, body: { status: 'ok', agentSessionId: 's-1', reviewState: 'acknowledged', changed: true } },
      { ok: true, body: { status: 'ok', agentSessionId: 's-1', reviewState: 'acknowledged', changed: false } },
      { ok: true, body: { unexpected: true } },
      { ok: false, body: {} },
    ];
    for (const answer of [...answers, null]) {
      global.fetch = jest.fn(async () => {
        if (!answer) throw new TypeError('offline');
        return { ok: answer.ok, status: answer.ok ? 200 : 500, json: async () => answer.body } as Response;
      }) as typeof fetch;
      const hook = renderHook(() => useSessionReviewAcknowledge('s-1'));
      await act(async () => hook.result.current.acknowledge());
      const notice = useAppNoticeStore.getState().notice!;
      expect([notice.title, notice.message].filter(value => HANGUL.test(value ?? ''))).toEqual([]);
      hook.unmount();
    }
  });

  test('frame loading and the automatic refresh glyph', () => {
    const screen = render(<><FrameLoading /><AutomaticRefreshIndicator /></>);
    expect(korean(screen)).toEqual([]);
  });
});

test('the fatal error notice follows the language and the Korean notice is unchanged', async () => {
  expect(fatalNotice()).toMatchObject({ title: '앱 오류를 복구했습니다.', message: '설정의 앱 진단 기록에서 오류 내용을 확인할 수 있습니다.' });
  for (const language of ['en', 'ja', 'zh-Hans'] as const) {
    await speak(language);
    const notice = fatalNotice()!;
    expect([notice.title, notice.message].filter(value => HANGUL.test(value ?? ''))).toEqual([]);
  }
});

test.each(['en', 'ja', 'zh-Hans'] as const)('%s reset times of the usage pool and the model have no Korean', async language => {
  const node = usageNode({ earliest_available_at: resetsAt });
  const time = '12:20';
  expect(usageSummaryGaugesForApp(node)[0]!.resetLabel).toBe(`${time} 해제`);
  expect(usageSummaryGaugesForApp(usageNode({ earliest_available_at: null }))[0]!.resetLabel).toBe('해제');
  await speak(language);
  const labels = [usageSummaryGaugesForApp(node)[0]!.resetLabel!,
    usageSummaryGaugesForApp(usageNode({ earliest_available_at: null }))[0]!.resetLabel!,
    formatModelPresetUnavailableReason(presets[1]!)!];
  expect(labels.filter(label => HANGUL.test(label))).toEqual([]);
  expect(labels[0]).toContain(time);
  expect(labels[2]).toContain(time);
});

test('an open session card redraws when the language changes', async () => {
  const screen = render(<Cards cards={[{ status: 'running' }, { status: 'completed', reviewRequired: true, reviewState: 'needs_review' }]} />);
  expect(screen.getByText('실행 중')).toBeTruthy();
  expect(screen.getByText('검수 필요')).toBeTruthy();
  await speak('en');
  expect(screen.queryByText('실행 중')).toBeNull();
  expect(screen.queryByText('검수 필요')).toBeNull();
  expect(korean(screen)).toEqual([]);
  expect(text(screen)).toContain('Running');
});

test('an open persistent report redraws when the language changes', async () => {
  const screen = render(<Sheet entry={report({ kind: 'ask', state: 'answered', answer: 'Yes' })} canCancel onCancel={jest.fn()} />);
  expect(screen.getByText('취소 요청')).toBeTruthy();
  await speak('en');
  expect(screen.queryByText('취소 요청')).toBeNull();
  expect(korean(screen)).toEqual([]);
});
