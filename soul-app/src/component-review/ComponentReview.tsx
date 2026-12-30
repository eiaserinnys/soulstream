import { useSearchStore } from '../store/searchStore';
import { useMemo, useState } from 'react';
import { isLanguage } from '../../../packages/i18n/src/app';
import { AppLanguageProvider } from '../i18n/AppLanguageProvider';
import { LoginScreen } from '../screens/LoginScreen';
import { ScrollView, Text, View, useWindowDimensions } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import {
  SafeAreaFrameContext,
  SafeAreaInsetsContext,
  SafeAreaProvider,
  type EdgeInsets,
  type Rect,
} from 'react-native-safe-area-context';
import { useDeviceType, useTokens } from '../theme';
import { useSessionStore } from '../store/sessionStore';
import { useAuthStore } from '../store/authStore';
import { useSettingsStore } from '../store/settingsStore';
import { useChatStore } from '../store/chatStore';
import { SettingsSegmentedControl } from '../components/settings/SettingsSegmentedControl';
import { ReviewRows } from './ReviewRows';
import { ReviewChat } from './ReviewChat';
import { ReviewChatUiComposer } from './ReviewChatUiComposer';
import { ReviewChatRuntime } from './ReviewChatRuntime';
import { ReviewProject } from './ReviewProject';
import { ReviewNativeSettings } from './ReviewNativeSettings';
import { ReviewSettings } from './ReviewSettings';
import { ReviewSurfaces } from './ReviewSurfaces';
import { ReviewBoard } from './ReviewBoard';
import { ReviewBoardActions } from './ReviewBoardActions';
import { ReviewPostIt } from './ReviewPostIt';
import { ReviewPostItStatus } from './ReviewPostItStatus';
import { ReviewCardColors } from './ReviewCardColors';
import { ReviewBoardWorkspace } from './ReviewBoardWorkspace';
import { ReviewCardHome } from './ReviewCardHome';
import { ReviewCardDesk } from './ReviewCardDesk';
import {ReviewFolderWorkspace} from './ReviewFolderWorkspace';
import { ReviewFolderTabs } from './ReviewFolderTabs';
import { ReviewEntryShell } from './ReviewEntryShell';
import { ReviewLongFolders } from './ReviewLongFolders';
import { ReviewAutoRefresh } from './ReviewAutoRefresh';
import { ReviewFrameLoading } from './ReviewFrameLoading';
import { ReviewGlobalError } from './ReviewGlobalError';
import { ReviewCardImages } from './ReviewCardImages';
import {
  entryShellCatalogSessions,
  entryShellFolders,
  entryShellSessions,
  folders,
  folderTabReviewFolders,
} from './fixtures';
import { getDialoguePreviewSample } from './dialogue-inventory';
import { ReviewDialoguePreview } from './ReviewDialoguePreview';
import { ReviewDialogues } from './ReviewDialogues';
import { dialogueFolders, dialogueSessions, dialogueImageUrl, reviewSessionPortraits } from './dialogue-fixtures';
import { useUIStore } from '../store/uiStore';
import { FolderWorkspaceReadOverlay } from '../components/planner/FolderWorkspaceReadOverlay';
import { ReviewCardChecks } from './ReviewCardChecks';
import { ReviewCardSearch } from './ReviewCardSearch';
import { ReviewPersistent } from './ReviewPersistent';
import { ReviewPersistentTaskListN7 } from './ReviewPersistentTaskListN7';
import { ReviewTurnEndCaptions } from './ReviewTurnEndCaptions';
import { ReviewAgentMessageGroup } from './ReviewAgentMessageGroup';
import { ReviewManuscriptActivity } from './ReviewManuscriptActivity';
import { ReviewPersistentCardOverlay } from './ReviewPersistentCardOverlay';
import { ReviewContentLinkDocument } from './ReviewContentLinkDocument';
import { ReviewChatUiPrimitives } from './ReviewChatUiPrimitives';
import { ReviewChatUi } from './ReviewChatUi';
import { ReviewCardQuestion } from './ReviewCardQuestion';
import { ReviewMachineClose } from './ReviewMachineClose';
import { ReviewAttachments } from './ReviewAttachments';
import { ReviewIphoneDuo } from './ReviewIphoneDuo';
import { ReviewClaudeAccountPool } from './ReviewClaudeAccountPool';
import { ReviewClaudePoolPas } from './ReviewClaudePoolPas';
import { ReviewSessionFiles } from './ReviewSessionFiles';
import { ReviewCardDependencies } from './ReviewCardDependencies';
import { ReviewTabletPanes } from './ReviewTabletPanes';
import { ReviewPlannerMenu } from './ReviewPlannerMenu';
import { ReviewDocLinks } from './ReviewDocLinks';

const sections = [
  { value: 'login', label: 'Login' },
  { value: 'sessionFiles', label: '세션 파일' },
  { value: 'docLinks', label: '문서 링크' },
  { value: 'rows', label: '행' }, { value: 'chat', label: '대화' },
  { value: 'chatUiComposer', label: '채팅 입력창' },
  { value: 'project', label: '프로젝트' }, { value: 'settings', label: '선택·설정' },
  { value: 'nativeSettings', label: '앱 설정' },
  { value: 'claudePool', label: 'Claude 계정 풀' },
  { value: 'claudePoolPas', label: 'PAS Claude 풀' },
  { value: 'pasSettings', label: 'PAS 설정' },
  { value: 'persistent', label: '영구 세션' },
  { value: 'cardQuestion', label: '카드 질문 장' },
  { value: 'machineClose', label: '기계 확인으로 끝남' },
  { value: 'surfaces', label: '표면' },
  { value: 'board', label: '보드' },
  { value: 'boardActions', label: '보드 액션' },
  { value: 'postit', label: '포스트잇' },
  { value: 'postitStatus', label: '포스트잇 상태' },
  { value: 'cardColors', label: '카드 색상' },
  { value: 'boardConnected', label: '보드 연결' },
  { value: 'cardHome', label: '카드 홈' },
  { value: 'cardDesk', label: '카드 상세 결재' },
  { value: 'cardChecks', label: '카드 확인 항목' },
  { value: 'cardSearch', label: '카드 검색' },
  { value: 'cardDependencies', label: '선행 카드' },
  { value: 'chatUi', label: '채팅 입력 부품' },
  { value: 'chatUiRenderer', label: '채팅 UI 응답' },
  { value: 'chatRuntime', label: '작업 띠·음성' },
  {value:'folderWorkspace',label:'폴더 카드'},
  { value: 'folderTabs', label: '폴더 탭' },
  { value: 'entryShell', label: '앱 홈 조합' },
  { value: 'contentLinks', label: '내부 링크 이동' },
  { value: 'contentLinkDocument', label: '문서 화면' },
  { value: 'attachments', label: '첨부' },
  { value: 'longFolders', label: '긴 폴더 목록' },
  { value: 'autoRefresh', label: '자동 갱신' },
  { value: 'frameLoading', label: '프레임 로딩' },
  { value: 'cardImages', label: '카드 이미지' },
  { value: 'dialogues', label: '다이얼로그' },
  { value: 'iphoneDuo', label: '아이폰 듀오' },
  { value: 'tabletPanes', label: '태블릿 두 칸' },
  { value: 'plannerMenu', label: '플래너 메뉴' },
] as const;
type Section = typeof sections[number]['value'];

export function initializeReview() {
  const contentLinks = typeof window !== 'undefined' && new URLSearchParams(window.location?.search).get('section') === 'contentLinks';
  const entryShell = typeof window !== 'undefined' && (new URLSearchParams(window.location?.search).get('section') === 'entryShell' || contentLinks);
  const contentLinkDocument = typeof window !== 'undefined' && new URLSearchParams(window.location?.search).get('section') === 'contentLinkDocument';
  const folderTabs = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('section') === 'folderTabs';
  const cardImages = typeof window !== 'undefined' && new URLSearchParams(window.location?.search).get('section') === 'cardImages';
  const cardChecks = typeof window !== 'undefined' && new URLSearchParams(window.location?.search).get('section') === 'cardChecks';
  const settingsSection = typeof window !== 'undefined' ? new URLSearchParams(window.location?.search).get('section') : null;
  const iphoneDuo = settingsSection === 'iphoneDuo';
  const cardQuestion = settingsSection === 'cardQuestion';
  const machineClose = settingsSection === 'machineClose';
  const chatUiComposer = settingsSection === 'chatUiComposer';
  const chatUiFlow = settingsSection === 'chatUiRenderer';
  const nativeSettings = settingsSection === 'nativeSettings' || settingsSection === 'pasSettings';
  const persistent = settingsSection === 'persistent';
  const reviewParams = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
  const attachments = settingsSection === 'attachments';
  const pasImageSample = settingsSection === 'chat' && reviewParams?.get('sample') === 'pas-images';
  const firstNativeConnection = nativeSettings && new URLSearchParams(window.location.search).get('entry') === 'first';
  const dialogues = typeof window !== 'undefined' && new URLSearchParams(window.location?.search).get('section') === 'dialogues';
  const folderContextSection = typeof window !== 'undefined' && ['folderWorkspace', 'project'].includes(new URLSearchParams(window.location?.search).get('section') ?? '');
  const chat = typeof window !== 'undefined' && new URLSearchParams(window.location?.search).get('section') === 'chat';
  const plannerSample = settingsSection === 'tabletPanes' || settingsSection === 'plannerMenu';
  useSettingsStore.setState({ serverUrl: firstNativeConnection ? '' : cardImages || cardQuestion || machineClose || chat || contentLinks || contentLinkDocument || attachments || chatUiComposer || chatUiFlow || settingsSection === 'sessionFiles' || settingsSection === 'docLinks' ? window.location.origin : entryShell || folderTabs || dialogues || nativeSettings || cardChecks || persistent || iphoneDuo || plannerSample ? 'https://public-fixture.invalid' : '', nodeId: 'public-node', appearance: typeof window !== 'undefined' && new URLSearchParams(window.location?.search).get('theme') === 'dark' ? 'dark' : 'light' });
  if (pasImageSample) useAuthStore.setState({ jwt: null, authRejected: false });
  if (attachments) useAuthStore.setState({ jwt: null, authRejected: false });
  if (chat) {
    const state = useChatStore.getState();
    const requestId = state.beginPersistentDisplaySettingsLoad('review-pas-1');
    state.finishPersistentDisplaySettingsLoad('review-pas-1', requestId, {
      show_generation_separator: true,
      show_jev_candidates: true,
      turn_usage_mode: 'collapsed',
    });
  }
  if (nativeSettings || persistent || contentLinks || contentLinkDocument || chatUiComposer || chatUiFlow || iphoneDuo) {
    useAuthStore.setState({ jwt: firstNativeConnection ? null : 'header.eyJlbWFpbCI6InB1YmxpYy1yZXZpZXdAZXhhbXBsZS5pbnZhbGlkIiwic3ViIjoicHVibGljLXJldmlld0BleGFtcGxlLmludmFsaWQiLCJuYW1lIjoiUHVibGljIFJldmlldyIsInBpY3R1cmUiOiIiLCJleHAiOjIwMDAwMDAwMDB9.signature', authRejected: false });
    if (new URLSearchParams(window.location.search).get('state') === 'photo-error') useSettingsStore.setState({ wallpaper: { mode: 'photo', customImage: window.location.origin + '/assets/ios-components/unavailable-photo.jpg' } });
    if (new URLSearchParams(window.location.search).get('state') === 'photo-fallback') useSettingsStore.setState({ wallpaper: { mode: 'photo' } });
  }
  if (persistent) {
    const params = new URLSearchParams(window.location.search);
    const email = 'public-review@example.invalid';
    useSettingsStore.getState().setPersistentSessionOpenOnStart('https://public-fixture.invalid', email, params.get('startup') === '1');
    useSettingsStore.getState().setPersistentSessionLastSessionId('https://public-fixture.invalid', email, params.get('last'));
    if (params.get('sample') === 'usage') {
      useSettingsStore.getState().setPersistentSessionShowWeeklyUsage('https://public-fixture.invalid', email, true);
      useSettingsStore.getState().setPersistentSessionWeeklyUsageNodeSelection('https://public-fixture.invalid', email, {
        configuredNodeId: 'node-a',
        selectedNodeId: params.get('usageState') === 'none' ? 'node-c' : null,
      });
    }
  }
  const longSelection = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('chips') === 'long';
  if (longSelection) useSettingsStore.setState({ cardAssignments: {
    [entryShell ? 'https://public-fixture.invalid' : '']: { folderId: folders[0].id, nodeId: 'public-node', agentId: 'public-agent', modelPreset: 'public-exhausted-model' },
  } });
  const fixtureSessions = Object.fromEntries(reviewSessionPortraits(dialogueSessions).map(session => [session.agentSessionId, session]));
  if (persistent) {
    for (const index of [1, 2, 3]) fixtureSessions[`review-pas-${index}`] = {
      ...fixtureSessions[dialogueSessions[0].agentSessionId], agentSessionId: `review-pas-${index}`,
      agentPortraitUrl: dialogueImageUrl(),
    };
  }
  if (entryShell) {
    const recent = new URLSearchParams(window.location.search).get('recentSearchSample');
    if (recent) useSearchStore.setState({
      recentQueries: [recent, 'sample'],
      recentSessionIds: ['public-search-archived', 'public-search-long-excerpt'],
    });
    // 캡처가 제목을 입력창에 타이핑하지 않고 표본 데이터로 넣을 수 있게 한다.
    // 캡처가 피드에서 열어 덮개를 보는 표본 세션(공개 예시 세션 10)의 폴더 이름을 바꾼다.
    const folderTitleOverride = new URLSearchParams(window.location.search).get('folderTitle');
    if (folderTitleOverride) entryShellFolders[9].name = folderTitleOverride;
    const sessionTitleOverride = new URLSearchParams(window.location.search).get('sessionTitle');
    if (sessionTitleOverride) entryShellSessions[9].displayName = sessionTitleOverride;
    useSessionStore.setState({
      sessions: {},
      catalog: { folders: [], sessions: {} },
      feedMembership: {},
      feedPage: { hasMore: false, nextCursor: null, status: 'idle' },
      catalogReady: false,
      catalogLoadState: 'loading',
    });
  } else {
    useSessionStore.setState({ catalog: { folders: folderTabs ? (new URLSearchParams(window.location.search).get('state') === 'empty' ? [] : folderTabReviewFolders) : dialogues || folderContextSection || plannerSample ? dialogueFolders : longSelection ? folders.map((folder, index) => index === 0 ? { ...folder, name: '아주 긴 프로젝트 폴더 이름으로 한 줄 말줄임을 확인합니다' } : folder) : folders, sessions: dialogues || persistent || plannerSample ? fixtureSessions : {} }, ...(dialogues || persistent || plannerSample ? { sessions: fixtureSessions } : {}), catalogLoadState: 'ready' });
  }
  if (iphoneDuo) {
    const iphoneDuoSessions = Object.fromEntries(
      [
        ...reviewSessionPortraits(dialogueSessions),
        ...entryShellSessions.map((session) => ({ ...session, agentPortraitUrl: dialogueImageUrl() })),
      ].map((session) => [session.agentSessionId, session]),
    );
    useSessionStore.setState({
      sessions: iphoneDuoSessions,
      catalog: { folders: entryShellFolders, sessions: entryShellCatalogSessions },
      feedMembership: Object.fromEntries(entryShellSessions.map((session) => [session.agentSessionId, 'candidate' as const])),
      feedSessionIds: entryShellSessions.map((session) => session.agentSessionId),
      feedPage: { hasMore: false, nextCursor: null, status: 'idle' },
      catalogReady: true,
      catalogLoadState: 'ready',
    });
  }
}

function Gallery() {
  const overlayVisible = useUIStore(state => state.folderOverlayVisible);
  const t = useTokens();
  const { width, height } = useWindowDimensions();
  const device = useDeviceType();
  const [section, setSection] = useState<Section>(() => {
    const selected = typeof window !== 'undefined' ? new URLSearchParams(window.location?.search).get('section') : null;
    return sections.some((entry) => entry.value === selected) ? selected as Section : 'rows';
  });
  const style = useMemo(() => ({
    padding: t.cardLayout.padding, gap: t.uiSpacing.xl,
    backgroundColor: t.colors.background,
  }), [t]);
  if (typeof window !== 'undefined' && new URLSearchParams(window.location?.search).get('section') === 'globalError') return <ReviewGlobalError />;
  if (section === 'login') return <View style={{ flex: 1, backgroundColor: t.colors.background }}><LoginScreen previewProviders={[{ id: 'example', name: 'Example' }]} /></View>;
  if (section === 'sessionFiles') return <ReviewSessionFiles />;
  if (section === 'docLinks') return <ReviewDocLinks />;
  if (section === 'cardQuestion') return <ReviewCardQuestion />;
  if (section === 'machineClose') return <ReviewMachineClose />;
  if (section === 'chatUiComposer') return <ReviewChatUiComposer />;
  if (section === 'nativeSettings' || section === 'pasSettings') return <ReviewNativeSettings/>;
  if (section === 'claudePool') return <ReviewClaudeAccountPool />;
  if (section === 'claudePoolPas') return <ReviewClaudePoolPas />;
  if (section === 'persistent') {
    const sample = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('sample') : null;
    const persistentContent = sample === 'n7-task-list'
      ? <ReviewPersistentTaskListN7 />
      : sample === 'card-overlay'
        ? <ReviewPersistentCardOverlay />
      : sample === 'turn-end'
        ? <ReviewTurnEndCaptions />
        : sample === 'agent-messages'
          ? <ReviewAgentMessageGroup />
          : <ReviewPersistent />;
    return <View style={{ flex: 1, backgroundColor: t.colors.background }}>
      {persistentContent}
    </View>;
  }
  if (section === 'cardDependencies') return <ReviewCardDependencies />;
  if (section === 'tabletPanes') return <ReviewTabletPanes />;
  if (section === 'plannerMenu') return <ReviewPlannerMenu />;
  if (section === 'cardSearch') return <ReviewCardSearch />;
  if (section === 'cardChecks') return <View testID="card-checks-review-entry" style={{ flex: 1, backgroundColor: t.colors.background }}><ReviewCardChecks /></View>;
  if (section === 'attachments') return <View testID="attachment-review-entry" style={{ flex: 1, backgroundColor: t.colors.background }}><ReviewAttachments /></View>;
  if (section === 'chatRuntime') return <ReviewChatRuntime />;
  if (section === 'chatUiRenderer') return <View style={{ flex: 1, backgroundColor: t.colors.background }}><ReviewChatUi /></View>;
  if (section === 'chatUi') return <View style={{ flex: 1, backgroundColor: t.colors.background }}><ReviewChatUiPrimitives /></View>;
  if (section === 'cardDesk') return <View style={{ flex: 1, padding: t.uiSpacing.sm, backgroundColor: t.colors.background }}><ReviewCardDesk /></View>;
  if (section === 'cardHome') return <View style={{ flex: 1, padding: t.uiSpacing.sm, backgroundColor: t.colors.background }}><ReviewCardHome /></View>;
  if (section === 'cardColors') return <ReviewCardColors />;
  if (section === 'boardConnected') return <View style={{flex:1,padding:t.uiSpacing.sm,backgroundColor:t.colors.background}}><ReviewBoardWorkspace/></View>;
  if (section === 'board') return <View style={{flex:1,padding:t.uiSpacing.sm,backgroundColor:t.colors.background}}><ReviewBoard/></View>;
  if(section==='folderWorkspace')return <View style={{flex:1,backgroundColor:t.colors.background}}><ReviewFolderWorkspace/></View>;
  if(section==='iphoneDuo')return <ReviewIphoneDuo/>;
  if (section === 'folderTabs') return <View style={{ flex: 1, backgroundColor: t.colors.background }}><ReviewFolderTabs /></View>;
  if (section === 'entryShell' || section === 'contentLinks') return <View style={{ flex: 1, backgroundColor: t.colors.background }}><ReviewEntryShell /></View>;
  if (section === 'contentLinkDocument') return <ReviewContentLinkDocument />;
  if (section === 'longFolders') return <View style={{ flex: 1, backgroundColor: t.colors.background }}><ReviewLongFolders /></View>;
  if (section === 'autoRefresh') return <View style={{ flex: 1, backgroundColor: t.colors.background }}><ReviewAutoRefresh /></View>;
  if (section === 'frameLoading') return <View style={{ flex: 1, backgroundColor: t.colors.background }}><ReviewFrameLoading /></View>;
  return <View style={{ flex: 1 }}><ScrollView testID="component-review" style={{ flex: 1, backgroundColor: t.colors.background }}
    contentContainerStyle={style} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
    <View style={{ gap: t.spacing.sm }}>
      <Text accessibilityRole="header" style={{ ...t.foundation.typography.navigation, color: t.colors.textPrimary }}>
        앱 컴포넌트 검수
      </Text>
      <Text style={{ ...t.foundation.typography.body, color: t.colors.textSecondary }}>
        공개 예시입니다. 변경은 새로고침하면 초기화됩니다.
      </Text>
      <Text style={{ ...t.foundation.typography.meta, color: t.colors.textMuted }} testID="review-viewport">
        현재 화면 {Math.round(width)} × {Math.round(height)} · {device}
      </Text>
      <Text style={{ ...t.foundation.typography.body, color: t.colors.textSecondary }}>
        웹 유리 표면은 앱의 대체 표현입니다. iOS 유리 효과와 키보드는 실제 앱에서 확인합니다.
      </Text>
    </View>
    <SettingsSegmentedControl<Section> id="review-section" value={section} onChange={(next) => {
      if (next === 'cardChecks') {
        const url = new URL(window.location.href);
        url.searchParams.set('section', next);
        url.searchParams.set('safeArea', 'fixture');
        window.location.assign(url.toString());
        return;
      }
      if (next === 'dialogues' || section === 'dialogues' || next === 'nativeSettings' || next === 'pasSettings'
        || next === 'chatUiComposer') {
        const url = new URL(window.location.href);
        url.searchParams.set('section', next);
        if (next === 'nativeSettings' || next === 'pasSettings' || next === 'chatUiComposer') url.searchParams.set('safeArea', 'fixture');
        window.history.replaceState(null, '', url);
        initializeReview();
      }
  if (next === 'entryShell' || next === 'folderTabs') useSettingsStore.setState({ serverUrl: 'https://public-fixture.invalid' });
      if (next === 'contentLinks' || next === 'contentLinkDocument' || next === 'attachments') useSettingsStore.setState({ serverUrl: window.location.origin });
      if (next === 'attachments') useAuthStore.setState({ jwt: null, authRejected: false });
      if (next === 'cardImages' || next === 'cardQuestion' || next === 'machineClose' || next === 'docLinks') useSettingsStore.setState({ serverUrl: window.location.origin });
      setSection(next);
    }} options={sections} wrap={section === 'dialogues'} />
    {section === 'dialogues' ? <ReviewDialogues /> : null}
    {section === 'rows' ? <ReviewRows /> : section === 'chat' ? <ReviewChat />
      : section === 'cardImages' ? <ReviewCardImages serverUrl={window.location.origin} bundledImages />
      : section === 'project' ? <ReviewProject /> : section === 'settings' ? <ReviewSettings />
        : section === 'boardActions' ? <ReviewBoardActions />
          : section === 'postit' ? <ReviewPostIt /> : section === 'postitStatus' ? <ReviewPostItStatus />
            : section === 'dialogues' ? null : <ReviewSurfaces />}
  </ScrollView>{section === 'dialogues' && overlayVisible ? <FolderWorkspaceReadOverlay /> : null}</View>;
}

export function ComponentReview() {
  const sample = typeof window !== 'undefined' ? getDialoguePreviewSample(window.location.search) : null;
  const { width, height } = useWindowDimensions();
  const safeAreaFixture = getNativeSettingsSafeAreaFixture(
    typeof window !== 'undefined' ? window.location.search : '',
    width,
    height,
  );
  const content = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('sample') === 'pas-activity' ? <ReviewManuscriptActivity /> : sample ? <ReviewDialoguePreview sample={sample} /> : <Gallery />;
  const requestedLanguage = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('lang');
  return <GestureHandlerRootView style={{ flex: 1 }}><SafeAreaProvider>
    <AppLanguageProvider previewLanguage={isLanguage(requestedLanguage) ? requestedLanguage : 'ko'}>
    {safeAreaFixture ? <SafeAreaFrameContext.Provider value={safeAreaFixture.frame}>
      <SafeAreaInsetsContext.Provider value={safeAreaFixture.insets}>{content}</SafeAreaInsetsContext.Provider>
    </SafeAreaFrameContext.Provider> : content}
    </AppLanguageProvider>
  </SafeAreaProvider></GestureHandlerRootView>;
}

function getNativeSettingsSafeAreaFixture(search: string, width: number, height: number): { frame: Rect; insets: EdgeInsets } | null {
  const params = new URLSearchParams(search);
  const iphoneDuo = params.get('section') === 'iphoneDuo';
  const pasImageSample = params.get('section') === 'chat' && params.get('sample') === 'pas-images';
  const chatUiComposerSample = params.get('section') === 'chatUiComposer';
  const contentLinkSample = params.get('section') === 'contentLinks' || params.get('section') === 'contentLinkDocument';
  if (params.get('safeArea') !== 'fixture' && !pasImageSample && !contentLinkSample && !chatUiComposerSample) return null;
  if (iphoneDuo) {
    const insets: EdgeInsets = Math.min(width, height) < 600
      ? { top: 24, right: 84, bottom: 24, left: 0 }
      : width < height
        ? { top: 82, right: 0, bottom: 24, left: 0 }
        : { top: 24, right: 84, bottom: 24, left: 0 };
    return { frame: { x: 0, y: 0, width, height }, insets };
  }
  const cardChecks = params.get('section') === 'cardChecks' || params.get('section') === 'persistent'
    || params.get('section') === 'entryShell' || params.get('section') === 'contentLinks'
    || params.get('section') === 'contentLinkDocument' || params.get('section') === 'chatUi' || params.get('section') === 'chatUiRenderer';
  const fullHeightSample = params.get('section') === 'cardSearch' || params.get('section') === 'sessionFiles' || params.get('section') === 'docLinks' || params.get('section') === 'cardQuestion' || params.get('section') === 'machineClose' || cardChecks || chatUiComposerSample || params.get('section') === 'cardImages'
    || params.get('section') === 'attachments' || params.get('section') === 'claudePool'
    || params.get('section') === 'claudePoolPas';
  if (!pasImageSample && !fullHeightSample && params.get('section') !== 'nativeSettings' && params.get('section') !== 'pasSettings') return null;

  return {
    frame: { x: 0, y: 0, width, height },
    insets: pasImageSample
      ? width >= 768
        ? { top: 24, right: 0, bottom: 20, left: 0 }
        : { top: 47, right: 0, bottom: 34, left: 0 }
      : fullHeightSample
      ? width >= 768
        ? { top: 24, right: 0, bottom: 20, left: 0 }
        : { top: 47, right: 0, bottom: 34, left: 0 }
      : width >= 768
        ? { top: 24, right: 20, bottom: 24, left: 20 }
        : { top: 59, right: 24, bottom: 34, left: 24 },
  };
}
