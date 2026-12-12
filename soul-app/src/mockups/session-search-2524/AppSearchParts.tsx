import { useEffect, useState } from 'react';
import { Platform, ScrollView, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import type { Session, SessionEvent } from '../../api/types';
import { AppGlassCard } from '../../components/AppGlassCard';
import { AppModalSurface } from '../../components/AppModalSurface';
import { GlassButton } from '../../components/GlassSurface';
import { AssistantMessage } from '../../components/events/AssistantMessage';
import { ChatComposer } from '../../components/chat/ChatComposer';
import { ToolEvent } from '../../components/events/ToolEvent';
import { TabletPaneHeader } from '../../components/split/TabletPaneHeader';
import { UserMessage } from '../../components/events/UserMessage';
import { SearchResultMessageRow } from '../../components/search/SearchResultMessageRow';
import { useTokens } from '../../theme';
import { recentConversation, samples, splitMatch, type Arrival, type Sample } from './fixtures';

export function DemoButton({ text, label, icon, onPress, primary, outline, selected, disabled, testID }: {
  text?: string; label?: string; icon?: keyof typeof Ionicons.glyphMap; onPress(): void;
  primary?: boolean; outline?: boolean; selected?: boolean; disabled?: boolean; testID?: string;
}) {
  const t = useTokens();
  return <GlassButton size="compact" variant={primary || selected ? 'primary' : 'secondary'}
    accessibilityLabel={label ?? text} aria-pressed={selected}
    testID={testID} style={outline ? { borderWidth: 1, borderColor: t.colors.border } : undefined} disabled={disabled} onPress={onPress} iconOnly={!text}>
    {icon && <Ionicons name={icon} size={t.iconSize.standard} color={t.colors.textPrimary} />}
    {text && <Text style={{ ...t.foundation.typography.label, color: primary || selected ? t.colors.accentText : t.colors.textPrimary }}>{text}</Text>}
  </GlassButton>;
}

export function Marked({ text, query, lines }: { text: string; query: string; lines?: number }) {
  const t = useTokens();
  const [before, match, after] = splitMatch(text, query);
  return <Text selectable numberOfLines={lines} style={{ ...t.foundation.typography.body, color: t.colors.textPrimary }} testID="search-marked-text">
    {before}{match && (Platform.OS === 'web' ? <mark style={{ backgroundColor: t.colors.warningBg, color: t.colors.textPrimary, borderRadius: t.radius.mark }}>{match}</mark>
      : <Text style={{ backgroundColor: t.colors.warningBg }}>{match}</Text>)}{after}
  </Text>;
}

export function MatchRow({ sample, query, match, choose, selected, surfaceRole }: {
  sample: Sample; query: string; match: number; choose(): void; selected?: boolean; surfaceRole?: 'canvas';
}) {
  const eventType = { 나: 'user_message', 도구: 'tool_result', 사고: 'thinking_start' }[sample.origin as '나' | '도구' | '사고'] ?? 'assistant_message';
  const source = sample.origin === '관련 요약' ? 'turn_summary' : sample.origin === '줄거리' ? 'story' : 'message';
  return <SearchResultMessageRow sessionTitle={sample.title} preview={sample.matches[match]}
    query={sample.origin === '관련 요약' ? '' : query} eventType={eventType} matchSource={source}
    onPress={choose} selected={selected} surfaceRole={surfaceRole} hideTitle renderSnippet={(text, term) => <Marked text={text} query={term} />} />;
}

export function LoadingPreview() {
  const t = useTokens();
  return <View nativeID="preview" accessibilityLabel="미리보기 로딩 중" style={{ flex: 1, gap: t.spacing.md }}>
    {[0.6, 1, 0.76].map(ratio => <View key={ratio} testID="skeleton"
      style={{ backgroundColor: t.colors.border, borderRadius: t.radius.mark, height: t.iconSize.standard, width: `${ratio * 100}%` }} />)}
  </View>;
}

export function SingleRecord({ text, query, close }: { text: string | null; query: string; close(): void }) {
  const t = useTokens();
  return <AppModalSurface visible={text !== null} variant="compact" modalId="modal_search_filter" onRequestClose={close}>
    <View style={{ padding: t.uiSpacing.lg, gap: t.uiSpacing.md }}>
      <Text style={{ ...t.foundation.typography.navigation, color: t.colors.textPrimary }}>단일 기록</Text>
      {text && <Marked text={text} query={query} />}
      <View style={{ flexDirection: 'row', gap: t.spacing.sm }}>
        <DemoButton text="복사" onPress={() => { if (text && Platform.OS === 'web') void navigator.clipboard.writeText(text); }} primary />
        <DemoButton text="닫기" onPress={close} />
      </View>
    </View>
  </AppModalSurface>;
}

export function AppConversation({ arrival, query, session, phone, count, position, openSearch, choose, step, exit, find, read, draft, changeDraft }: {
  arrival: Arrival | null; query: string; session: Session; phone: boolean; count: number; position: number;
  openSearch(): void; choose(match: number): void; step(delta: number): void; exit(): void; find(): void; read(text: string): void;
  draft: string; changeDraft(value: string): void;
}) {
  const t = useTokens();
  const sample = samples[arrival?.index ?? 2];
  const [oldOpen, setOldOpen] = useState(true);
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const hit = arrival?.located && (sample.origin === '나' || sample.origin === '응답' || sample.origin === '도구');
  const line = sample.matches[arrival?.match ?? 0];
  const cardStyle = { padding: t.uiSpacing.md, gap: t.spacing.sm };

  function jump() {
    if (Platform.OS === 'web') document.querySelector('[data-testid="arrival-source"]')?.scrollIntoView({ block: 'nearest' });
  }
  useEffect(() => {
    setOldOpen(true);
    const frame = requestAnimationFrame(jump);
    return () => cancelAnimationFrame(frame);
  }, [arrival, sample, hit]);

  function bubble(text: string, role: 'user' | 'assistant', highlighted = false) {
    const type = role === 'user' ? 'user_message' : 'assistant_message';
    const event: SessionEvent = { id: `sample-${role}`, type, data: { type, text, content: text, message: text } };
    const Bubble = role === 'user' ? UserMessage : AssistantMessage;
    return <View testID={highlighted ? 'arrival-source' : undefined}>
      <Bubble event={event} session={session}><Marked text={text} query={highlighted ? query : ''} /></Bubble>
    </View>;
  }
  return <View style={{ flex: 1, minWidth: 0, gap: t.uiSpacing.sm }}>
    {Platform.OS === 'web' && <style>{`[data-testid="arrival-source"] :is([data-testid="assistant-message-bubble"], [data-testid="user-message-bubble"]), [data-testid="arrival-source"] [data-testid="tool-event-wrapper"] { box-shadow: 0 0 0 ${t.spacing.xs}px ${t.colors.warning}, inset ${t.spacing.xs}px 0 ${t.colors.warning}; }`}</style>}
    <TabletPaneHeader style={phone ? { paddingHorizontal: 0 } : undefined} testID="search-chat-header">
      <Text nativeID="chat-title" numberOfLines={1} style={{ flex: 1, minWidth: 0, ...t.foundation.typography.navigation, color: t.colors.textPrimary }}>{sample.title}</Text>
      {arrival && !phone && <DemoButton text={`근거 ${arrival.match + 1}/${sample.matches.length}`}
        testID="search-evidence" onPress={() => setEvidenceOpen(true)} />}
      <DemoButton text="검색" label="검색 열기" testID="search-open" onPress={openSearch} />
    </TabletPaneHeader>
    <Text numberOfLines={1} style={{ ...t.foundation.typography.meta, color: t.colors.textMuted,
      paddingHorizontal: phone ? 0 : t.tabletShell.header.paddingHorizontal }}>{sample.folder} / {sample.agent}</Text>
    {arrival && phone && <View nativeID="app-hitbar" style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
      <DemoButton text="목록" testID="hit-list" onPress={openSearch} />
      <DemoButton icon="chevron-back" label="이전 세션" onPress={() => step(-1)} disabled={position <= 0} />
      <DemoButton text={`세션 ${position + 1}/${count}`} label="일치 위치로" onPress={jump} />
      <DemoButton icon="chevron-forward" label="다음 세션" onPress={() => step(1)} disabled={position >= count - 1} />
      <DemoButton text={`근거 ${arrival.match + 1}/${sample.matches.length}`} onPress={() => setEvidenceOpen(true)} />
      <DemoButton icon="close" label="탐색 닫기" onPress={exit} />
    </View>}
    {arrival && !arrival.located && sample.old && <AppGlassCard testID="old-record" role="glassCard" style={{ ...cardStyle, borderWidth: 1, borderColor: t.colors.border }}>
      <DemoButton text="최근 3쪽에서 위치를 찾지 못했어요" icon={oldOpen ? 'chevron-down' : 'chevron-forward'} onPress={() => setOldOpen(!oldOpen)} />
      {oldOpen && <>
        <Marked text={line} query={query} />
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: t.spacing.sm }}>
          <DemoButton text="원문 보기" onPress={() => read(line)} outline />
          <DemoButton text="더 찾기" onPress={find} primary />
          <DemoButton text="다음 결과" disabled={position >= count - 1} onPress={() => step(1)} outline />
        </View>
      </>}
    </AppGlassCard>}
    <ScrollView nativeID="chat-body" style={{ flex: 1 }} contentContainerStyle={{ gap: t.uiSpacing.sm, paddingVertical: t.uiSpacing.sm }}>
      {bubble(recentConversation[0], 'user')}
      {hit && sample.origin === '나' && bubble(line, 'user', true)}
      {bubble(recentConversation[1], 'assistant')}
      {sample.origin === '도구' && <View testID={hit ? 'arrival-source' : undefined}>
        <ToolEvent key={arrival?.match} defaultExpanded={!!hit}
          start={{ id: 'search-tool-start', type: 'tool_start', data: { tool_name: '네트워크 확인' } }}
          result={{ id: 'search-tool-result', type: 'tool_result', data: { result: line, is_error: true } }}
          renderResult={text => <Marked text={text} query={hit ? query : ''} />} />
      </View>}
      {hit && sample.origin === '응답' && bubble(line, 'assistant', true)}
    </ScrollView>
    <ChatComposer input={draft} onChangeInput={changeDraft} inputAccessibilityLabel="작성 중인 초안"
      onPickAttachment={() => {}} onSend={() => {}} voiceControls={null}
      sendDisabled uploading={false} sending={false} />
    <AppModalSurface visible={evidenceOpen} variant={phone ? 'compact' : 'popover'} modalId="modal_search_filter" onRequestClose={() => setEvidenceOpen(false)}>
      <ScrollView contentContainerStyle={cardStyle}>
        <Text style={{ ...t.foundation.typography.navigation, color: t.colors.textPrimary }}>이 세션의 일치</Text>
        {sample.matches.map((match, index) => <MatchRow key={match} sample={sample} query={query} match={index}
          selected={arrival?.match === index} choose={() => { choose(index); setEvidenceOpen(false); }} />)}
        <DemoButton text="닫기" onPress={() => setEvidenceOpen(false)} />
      </ScrollView>
    </AppModalSurface>
  </View>;
}
