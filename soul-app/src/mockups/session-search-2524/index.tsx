import { useEffect, useRef, useState } from 'react';
import { I18nextProvider } from 'react-i18next';
import { Platform, ScrollView, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { SafeAreaFrameContext, SafeAreaInsetsContext, SafeAreaView } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';
import type { CatalogFolder, Session } from '../../api/types';
import { AppGlassCard } from '../../components/AppGlassCard';
import { SessionCard } from '../../components/SessionCard';
import { SearchFilterChips } from '../../components/search/SearchFilterChips';
import { PERIOD_KEYS, SearchFilterModal } from '../../components/search/SearchFilterModal';
import { SearchScopeSegment } from '../../components/search/SearchScopeSegment';
import { SessionSearchField } from '../../components/search/SessionSearchField';
import { appI18n, applyLanguage } from '../../i18n/appI18n';
import { DEFAULT_SEARCH_FILTERS, type SearchFilters } from '../../store/searchStore';
import { useSessionStore } from '../../store/sessionStore';
import { useSettingsStore } from '../../store/settingsStore';
import { useTokens } from '../../theme';
import { MockupShell } from '../MockupShell';
import { SplitPanelSurface } from '../../components/split/SplitPanelSurface';
import { Splitter } from '../../components/split/Splitter';
import { TabletPaneHeader } from '../../components/split/TabletPaneHeader';
import { calculateTwoPaneWidths, clampTwoPaneMiddleDrag } from '../../components/split/paneWidths';
import { AppConversation, DemoButton, LoadingPreview, Marked, MatchRow, SingleRecord } from './AppSearchParts';
import {
  demoArrival, demoQuery, draftText, getDemoState, matchesQuery, recents, samples, states,
  type Arrival, type DemoState, type Phase, type Scope, type Variant,
} from './fixtures';
import './app-search.css';

const devices = {
  phone: { width: 390, height: 844, top: 47, bottom: 34, label: '아이폰' },
  portrait: { width: 834, height: 1210, top: 24, bottom: 20, label: '아이패드 세로' },
  landscape: { width: 1210, height: 834, top: 24, bottom: 20, label: '아이패드 가로' },
};
type Device = keyof typeof devices;
const folders: CatalogFolder[] = ['프로젝트', '작업실'].map((name, sortOrder) => ({
  id: name, name, sortOrder, parentFolderId: null, projectPageId: null, settings: {}, archived: false, status: 'open', version: 1,
}));
const eventSources = {
  나: (f: SearchFilters) => f.eventCategories.includes('messages'),
  응답: (f: SearchFilters) => f.eventCategories.includes('responses'),
  사고: (f: SearchFilters) => f.eventCategories.includes('thinking'),
  '관련 요약': (f: SearchFilters) => f.includeTurnSummaries,
  줄거리: (f: SearchFilters) => f.includeStory,
};

applyLanguage('ko');
appI18n.addResource('ko', 'app-sessions', 'search.sessionsScope', '이름과 폴더');
appI18n.addResource('ko', 'app-sessions', 'search.messagesScope', '대화 내용');
appI18n.addResource('ko', 'app-sessions', 'sessionCard.reviewButton', '검토 필요');
useSessionStore.setState({ catalog: { folders, sessions: {} }, catalogLoadState: 'ready' });

const epoch = Date.now();
const sessionRows: Session[] = samples.map((item, index) => {
  const lastActivity = new Date(epoch - [12, 60, 180, 1440, 4320, 5760, 7200, 8640, 10080, 11520, 14400, 17280][index] * 60000).toISOString();
  return {
    agentSessionId: `sample-${index}`, displayName: item.title, status: item.running ? 'running' : 'completed',
    createdAt: lastActivity, updatedAt: lastActivity, agentName: item.agent, folderId: item.folder,
    reviewRequired: item.review, reviewState: item.review ? 'needs_review' : undefined, historyArchived: item.archived,
    lastMessage: { preview: item.matches[0] },
  };
});

function AppSearchStudio() {
  const t = useTokens();
  const windowSize = useWindowDimensions();
  const [params] = useState(() => new URLSearchParams(Platform.OS === 'web' ? location.search : ''));
  const initial = getDemoState(params);
  const [variant, setVariant] = useState<Variant>(params.get('variant') === 'b' ? 'b' : 'a');
  const [phase, setPhase] = useState<Phase>(params.get('phase') === '2' ? '2' : '1');
  const [device, setDevice] = useState<Device>(() => {
    const value = params.get('device');
    return value === 'landscape' || value === 'portrait' ? value : 'phone';
  });
  const [demo, setDemo] = useState(initial);
  const [query, setQuery] = useState(demoQuery(initial));
  const [scope, setScope] = useState<Scope>('all');
  const [filters, setFilters] = useState(DEFAULT_SEARCH_FILTERS);
  const [toolFilter, setToolFilter] = useState(initial === 'tool');
  const [hideArchived, setHideArchived] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [record, setRecord] = useState<string | null>(null);
  const [draft, setDraft] = useState(draftText);
  const [arrival, setArrival] = useState<Arrival | null>(demoArrival(initial));
  const [showList, setShowList] = useState(!demoArrival(initial));
  const [selected, setSelected] = useState<number | null>(null);
  const [paneWidth, setPaneWidth] = useState<number | null>(null);
  const [expanded, setExpanded] = useState<number | null>(null);
  const input = useRef<TextInput>(null);
  const opener = useRef<HTMLElement | null>(null);
  const phone = device === 'phone';
  const target = devices[device];
  const width = phone ? Math.min(windowSize.width, target.width) : target.width;
  const scale = Math.min(1, windowSize.width / width);
  const frame = { x: 0, y: 0, width, height: target.height };
  const insets = { left: 0, right: 0, top: target.top, bottom: target.bottom };

  const hits = samples.map((sample, index) => ({ sample, index })).filter(({ sample, index }) =>
    matchesQuery(sample, query, scope, sample.origin === '도구' ? toolFilter : eventSources[sample.origin](filters)) &&
    (!filters.folderId || filters.folderId === sample.folder) &&
    (!filters.nodeId || filters.nodeId === (index % 2 ? '개발 노드' : '작업 노드')) &&
    (!filters.statuses.length || filters.statuses.includes(sessionRows[index].status)) &&
    (!filters.backends.length || filters.backends.includes(index % 2 ? '보조' : '기본')) &&
    (index <= ({ today: 2, '7d': 8, '30d': 11, all: 11 })[filters.period]) &&
    (phase === '1' || !hideArchived || !sample.archived));
  const current = hits.find(hit => hit.index === selected) ?? hits[0];
  const shownArrival = !phone && variant === 'b' && current && arrival?.index !== current.index
    ? { index: current.index, match: 0, located: !current.sample.old }
    : arrival;
  const position = hits.findIndex(hit => hit.index === shownArrival?.index);
  const panelGap = t.tabletShell.panelGap;
  const rowWidth = width - t.tabletShell.outerInset * 2;
  const calculatedPaneWidth = Math.min(calculateTwoPaneWidths(rowWidth, panelGap).middle, rowWidth / 2 - panelGap);
  const searchWidth = clampTwoPaneMiddleDrag(paneWidth ?? calculatedPaneWidth, { rowWidth, panelGap });
  const normal = demo !== 'error' && demo !== 'zero' && demo !== 'loading' && !!hits.length;
  const visibleList = !phone || showList;
  const body = { ...t.foundation.typography.body, color: t.colors.textPrimary };
  const title = { ...t.foundation.typography.navigation, color: t.colors.textPrimary };
  const inline = { flexDirection: 'row' as const, alignItems: 'center' as const, flexWrap: 'wrap' as const, gap: t.spacing.xs };
  const appearance = useSettingsStore(store => store.appearance);

  function choose(index: number, match = 0) {
    setSelected(index);
    setArrival({ index, match, located: !samples[index].old });
    setShowList(false);
  }
  function step(delta: number) {
    const next = hits[position + delta];
    if (next) choose(next.index);
  }
  function show(state: DemoState) {
    const next = demoArrival(state);
    setDemo(state);
    setQuery(demoQuery(state));
    setFilters(DEFAULT_SEARCH_FILTERS);
    setToolFilter(state === 'tool');
    setScope('all');
    setSelected(next?.index ?? null);
    setExpanded(null);
    setArrival(next);
    setShowList(!next);
  }
  function changeQuery(text: string) {
    setQuery(text);
    setSelected(null);
    setDemo(text ? 'ready' : 'empty');
  }
  function selectRow(index: number) {
    if (variant === 'b') choose(index);
    else {
      setSelected(index);
      setArrival(null);
      if (phone) setExpanded(index);
    }
  }
  function search() {
    setShowList(true);
    if (phone) setArrival(null);
    requestAnimationFrame(() => input.current?.focus());
  }
  function closeFilter() {
    setFilterOpen(false);
    if (Platform.OS === 'web') requestAnimationFrame(() => opener.current?.focus());
  }
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && filterOpen) closeFilter();
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); search(); }
    };
    document.addEventListener('keydown', keyboard);
    return () => document.removeEventListener('keydown', keyboard);
  }, [filterOpen, phone]);

  const preview = <View nativeID="preview" style={{ flex: 1, minWidth: 0 }}>
    {normal && current && <>
      <TabletPaneHeader>
        <Text accessibilityRole="header" numberOfLines={1} style={[title, { flex: 1 }]}>{current.sample.title}</Text>
      </TabletPaneHeader>
      <View style={{ paddingHorizontal: t.tabletShell.header.paddingHorizontal, gap: t.spacing.md }}>
        <MatchRow sample={current.sample} query={query} match={0} choose={() => setRecord(current.sample.matches[0])} />
        <View style={inline}><DemoButton text="대화 열기" primary onPress={() => choose(current.index)} />
          <DemoButton text="원문 보기" outline onPress={() => setRecord(current.sample.matches[0])} /></View>
      </View>
    </>}
  </View>;

  const row = ({ sample, index }: (typeof hits)[number], skeleton = false) => <AppGlassCard key={index}
    testID={skeleton ? 'skeleton-row' : 'result-row'} role={current?.index === index ? 'glassDense' : 'glassCard'}
    style={{ minWidth: 0, borderWidth: 1, borderColor: !skeleton && current?.index === index ? t.colors.accent : t.colors.border }}>
    <View testID={!sample.running && !sample.review ? "search-quiet-session" : undefined} style={skeleton ? { opacity: 0, pointerEvents: 'none' } : undefined}
      importantForAccessibility={skeleton ? 'no-hide-descendants' : 'auto'}>
      <SessionCard session={sessionRows[index]} surfaceRole={current?.index === index ? undefined : 'canvas'}
        animationActive={false} small embedded narrow={phone} onPress={() => selectRow(index)} />
      {scope !== 'sessions' && <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: t.uiSpacing.md, gap: t.spacing.sm }}>
        <Ionicons name={sample.origin === '도구' ? 'terminal-outline' : 'chatbubble-outline'} size={t.iconSize.standard} color={t.colors.textMuted} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Marked lines={1} text={sample.origin === '관련 요약' ? `관련 요약 / ${sample.matches[0]}` : sample.matches[0]} query={sample.origin === '관련 요약' ? '' : query} />
        </View>
        <DemoButton label={sample.matches.length > 1 ? `추가 근거 ${sample.matches.length - 1}개` : '결과 상세'}
          text={sample.matches.length > 1 ? `+${sample.matches.length - 1}` : undefined}
          icon={sample.matches.length === 1 ? (expanded === index ? 'chevron-up' : 'chevron-down') : undefined} onPress={() => {
            setSelected(index);
            setExpanded(expanded === index ? null : index);
          }} />
      </View>}
    </View>
    {skeleton ? <View pointerEvents="none"
      style={{ position: 'absolute', inset: 0, padding: t.uiSpacing.md, gap: t.spacing.sm }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.spacing.md }}>
        <View testID="skeleton-avatar" style={{ width: t.iconSize.standard, height: t.iconSize.standard, backgroundColor: t.colors.border, borderRadius: t.radius.capsule }} />
        <View style={{ width: '56%', height: t.iconSize.standard, backgroundColor: t.colors.border, borderRadius: t.radius.mark }} />
      </View>
      <View style={{ width: '80%', height: t.spacing.md, backgroundColor: t.colors.border, borderRadius: t.radius.mark }} />
    </View> : scope !== 'sessions' && normal && expanded === index &&
      <View testID="search-expanded" style={{ gap: t.spacing.sm, padding: t.uiSpacing.md }}>
        {sample.matches.slice(1).map((match, item) => <MatchRow key={match} sample={sample} match={item + 1} query={query}
          surfaceRole={current?.index === index ? undefined : 'canvas'} choose={() => choose(index, item + 1)} />)}
        <View style={inline}><DemoButton text="대화 열기" primary onPress={() => choose(index)} />
          <DemoButton text="원문 보기" outline onPress={() => setRecord(sample.matches[0])} /></View>
      </View>}
  </AppGlassCard>;

  const listPanel = <View nativeID="search-layer" style={{ flex: 1, minHeight: 0 }}>
    {phone ? <Text accessibilityRole="header" style={[title, { marginBottom: t.spacing.md }]}>세션 검색</Text>
      : <TabletPaneHeader testID="search-list-header">
        <Text accessibilityRole="header" style={title}>세션 검색</Text>
      </TabletPaneHeader>}
    <View style={{ flex: 1, minHeight: 0, paddingHorizontal: phone ? 0 : t.tabletShell.header.paddingHorizontal, gap: t.spacing.sm }}>
      <SessionSearchField ref={input} value={query} onChangeText={changeQuery} testID="query"
        accessibilityLabel="세션과 대화 검색" onSubmitEditing={() => { if (normal && current) choose(current.index); }}
        onFilterPress={() => {
          if (Platform.OS === 'web') opener.current = document.activeElement as HTMLElement;
          setFilterOpen(true);
        }}
        filterActive={toolFilter || filters !== DEFAULT_SEARCH_FILTERS} />
      <SearchScopeSegment value={scope} onChange={setScope} inactiveSurfaceRole={phone ? undefined : 'canvas'} />
      <View style={inline}>
        {scope !== 'sessions' && <DemoButton text="도구 기록" selected={toolFilter} onPress={() => setToolFilter(!toolFilter)} />}
        {phase === '2' && <DemoButton text="보관 제외" selected={hideArchived} onPress={() => setHideArchived(!hideArchived)} />}
        {filters.folderId && <DemoButton text={filters.folderId} icon="close"
          label={`폴더 조건 해제 ${filters.folderId}`} onPress={() => setFilters({ ...filters, folderId: null })} />}
        {filters.nodeId && <DemoButton text={filters.nodeId} icon="close"
          label={`노드 조건 해제 ${filters.nodeId}`} onPress={() => setFilters({ ...filters, nodeId: null })} />}
        {filters.period !== 'all' && <DemoButton text={appI18n.t(Object.fromEntries(PERIOD_KEYS)[filters.period])} icon="close"
          label="갱신 기간 조건 해제" onPress={() => setFilters({ ...filters, period: 'all' })} />}
      </View>
      <SearchFilterChips filters={{ ...filters, folderId: null, nodeId: null, period: 'all' }}
        folders={folders} onChange={next => setFilters({ ...filters, ...next })} />
      <ScrollView nativeID="list" style={{ flex: 1, minHeight: 0 }} keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ gap: t.spacing.sm, paddingBottom: t.uiSpacing.lg }}>
        {!query && normal && <><Text style={body}>최근 검색</Text><View style={inline}>
          {recents.map(term => <DemoButton key={term} text={term} onPress={() => changeQuery(term)} />)}
        </View><Text style={body}>최근 세션</Text></>}
        {demo === 'loading' ? Array.from({ length: 5 }, (_, index) => row({ sample: samples[0], index }, true))
          : demo === 'error' ? <AppGlassCard role={phone ? 'panel' : 'canvas'} style={{ padding: t.uiSpacing.lg, gap: t.spacing.md }}>
            <Text accessibilityRole="alert" style={body}>검색하지 못했어요</Text>
            <DemoButton primary text="다시 시도" onPress={() => setDemo('ready')} />
          </AppGlassCard>
          : !normal ? <Text style={body}>검색 결과가 없어요</Text>
          : hits.map(hit => row(hit))}
        {normal && scope !== 'sessions' && toolFilter && <Text style={{ ...body, color: t.colors.textMuted }}>도구 기록은 최근 30일만 검색돼요.</Text>}
      </ScrollView>
    </View>
  </View>;

  const conversationPanel = <View style={{ flex: 1, minWidth: 0, minHeight: 0, paddingHorizontal: phone ? 0 : t.uiSpacing.sm }}>
      {demo === 'loading' ? <LoadingPreview /> : !normal ? <View nativeID="preview" />
        : shownArrival || variant === 'b' ? <AppConversation arrival={shownArrival} query={query}
          session={sessionRows[shownArrival?.index ?? 2]} phone={phone} count={hits.length} position={position} openSearch={search}
          choose={match => shownArrival && choose(shownArrival.index, match)} step={step} exit={search}
          find={() => setArrival(shownArrival && { ...shownArrival, located: true })} read={setRecord} draft={draft} changeDraft={setDraft} />
        : preview}
  </View>;

  return <ScrollView style={{ backgroundColor: t.colors.background }} contentContainerStyle={{ alignItems: 'center' }}>
    {!params.has('frameOnly') && <View testID="app-studio" style={{ ...inline, padding: t.spacing.sm, alignSelf: 'stretch' }}>
      <DemoButton text="A 검색대" selected={variant === 'a'} onPress={() => { setVariant('a'); search(); }} />
      <DemoButton text="B 결과 서랍" selected={variant === 'b'} onPress={() => { setVariant('b'); search(); }} />
      {(Object.keys(devices) as Device[]).map(key => <DemoButton key={key} text={devices[key].label}
        selected={device === key} onPress={() => setDevice(key)} />)}
      <DemoButton text="Phase 1" selected={phase === '1'} onPress={() => setPhase('1')} />
      <DemoButton text="Phase 2" selected={phase === '2'} onPress={() => setPhase('2')} />
      <DemoButton text="라이트" selected={appearance === 'light'} onPress={() => useSettingsStore.setState({ appearance: 'light' })} />
      <DemoButton text="다크" selected={appearance === 'dark'} onPress={() => useSettingsStore.setState({ appearance: 'dark' })} />
      {Platform.OS === 'web' && <select aria-label="시연 상태" id="demo-state" value={demo}
        style={{ background: t.colors.background, color: t.colors.textPrimary, padding: t.spacing.sm, borderRadius: t.radius.mark }}
        onChange={event => show(event.target.value as DemoState)}>
        {Object.entries(states).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>}
      {Platform.OS === 'web' && <nav aria-label="관련 자료" style={{ display: 'flex', gap: t.spacing.md }}>
        <a style={{ color: t.colors.accent }} href="https://pages.eiaserinnys.me/d/session-search-ux-2524-web/">웹 시안</a>
        <a style={{ color: t.colors.accent }} href="https://pages.eiaserinnys.me/d/session-search-ux-2524-report/">합의 리포트</a>
      </nav>}
    </View>}
    <View style={{ width: width * scale, height: target.height * scale, overflow: 'hidden' }}>
      <SafeAreaFrameContext.Provider value={frame}>
        <SafeAreaInsetsContext.Provider value={insets}>
          <View testID="app-device" style={{ width, height: target.height, backgroundColor: t.colors.background,
            transform: [{ scale }], transformOrigin: 'top left' }}>
            <View testID="status-bar" style={{ position: 'absolute', top: 0, left: t.uiSpacing.xl, right: t.uiSpacing.xl,
              height: insets.top, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={body}>9:41</Text>
              <View style={inline}>
                <Ionicons name="cellular" size={t.iconSize.standard} color={t.colors.textPrimary} />
                <Ionicons name="wifi" size={t.iconSize.standard} color={t.colors.textPrimary} />
                <Ionicons name="battery-full" size={t.iconSize.standard} color={t.colors.textPrimary} />
              </View>
            </View>
            <SafeAreaView testID="search-safe-area" style={{ flex: 1 }}>
              <View style={{ flex: 1, flexDirection: phone ? 'column' : 'row', paddingHorizontal: phone ? t.foundation.pageInset : t.tabletShell.outerInset }}>
                {phone ? (visibleList ? listPanel : conversationPanel) : <>
                  <SplitPanelSurface testID="search-list-panel" style={{ width: searchWidth }}>{listPanel}</SplitPanelSurface>
                  <Splitter initialWidth={searchWidth} onWidthChange={value => setPaneWidth(clampTwoPaneMiddleDrag(value, { rowWidth, panelGap }))} />
                  <SplitPanelSurface testID="search-conversation-panel" style={{ flex: 1 }}>{conversationPanel}</SplitPanelSurface>
                </>}
              </View>
            </SafeAreaView>
            <View testID="home-indicator" style={{ position: 'absolute', bottom: t.spacing.xs, alignSelf: 'center',
              width: '30%', height: t.spacing.xs, borderRadius: t.radius.capsule, backgroundColor: t.colors.textMuted }} />
          </View>
        </SafeAreaInsetsContext.Provider>
      </SafeAreaFrameContext.Provider>
    </View>
    <SearchFilterModal visible={filterOpen} tablet={!phone} filters={scope === 'sessions' ? { ...filters, eventCategories: DEFAULT_SEARCH_FILTERS.eventCategories } : filters}
      folders={folders} nodeIds={['작업 노드', '개발 노드']} backends={['기본', '보조']}
      onChange={next => setFilters({ ...filters, ...next })} onClose={closeFilter} />
    <SingleRecord text={record} query={query} close={() => setRecord(null)} />
  </ScrollView>;
}

export default function SessionSearchAppMockup() {
  return <I18nextProvider i18n={appI18n}><MockupShell><AppSearchStudio /></MockupShell></I18nextProvider>;
}
