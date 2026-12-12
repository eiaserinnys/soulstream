import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Asset } from 'expo-asset';
import { ScrollView, Switch, Text, View, useWindowDimensions } from 'react-native';
import { useTokens } from '../theme';
import { ChatBody } from '../components/chat/ChatBody';
import { SearchArrivalRecordCard } from '../components/chat/SearchArrivalRecordCard';
import { SearchMarkedText } from '../components/chat/searchHighlight';
import { ChatComposer } from '../components/chat/ChatComposer';
import { AttachmentChips } from '../components/chat/AttachmentChips';
import { ChatInterruptButton } from '../components/chat/ChatInterruptButton';
import { getChatRowHorizontalInset, makeStyles } from '../components/chat/ChatBody.styles';
import { UserMessage } from '../components/events/UserMessage';
import { AssistantMessage } from '../components/events/AssistantMessage';
import { SystemEvent } from '../components/events/SystemEvent';
import { TurnSummaryCaption } from '../components/events/TurnSummaryCaption';
import { CollapsibleCaption, CollapsibleCaptionLine } from '../components/chat/CollapsibleCaption';
import { LabeledDivider } from '../components/chat/LabeledDivider';
import { AttachmentImage, ChatRefinedImageGallery, getChatAttachmentFilename, isChatImageAttachmentPath } from '../components/AttachmentImage';
import { MessageAttachmentLoaderProvider, type MessageAttachmentLoader } from '../hooks/MessageAttachmentLoader';
import type { AttachmentView } from '../lib/attachment-view';
import { SettingsSegmentedControl } from '../components/settings/SettingsSegmentedControl';
import { GlassButton } from '../components/GlassSurface';
import { createReviewApi, message, reviewComposerAttachment, sessions } from './fixtures';
import { ReviewSection } from './ReviewSection';
import { TodayCardComposer } from '../components/planner/TodayCardComposer';
import { formatAssignedCardContextSnapshot } from '../components/chat/turnSummaryProjection';
import type { SessionEvent } from '../api/types';
import { useChatStore } from '../store/chatStore';
import { persistentJevCandidatesFixture } from './persistentJevCandidatesFixture';
import { EventRenderer } from '../components/events/EventRenderer';
import { ToolEvent } from '../components/events/ToolEvent';
import { ThinkingEvent } from '../components/events/ThinkingEvent';
import { TypingIndicator } from '../components/chat/TypingIndicator';
import type { PersistentTurnUsageMode } from '../../../packages/wire-schema/src/persistent_session_settings';
import { appendAttachmentPathNotes } from '../../../packages/wire-schema/src/attachment_path_notes';
import { ReviewNoticeInput } from './ReviewNoticeInput';

const reviewImageUris = [
  Asset.fromModule(require('../../assets/icon.png')).uri,
  Asset.fromModule(require('../../assets/icon-symbol.png')).uri,
];

/**
 * 검수 표본의 첨부는 운영 첨부 대신 앱에 포함된 그림으로 투영한다.
 * 실제 대화 화면은 이 문맥 없이 기존 경로를 그대로 쓴다.
 */
function reviewAttachmentView(path: string, index: number, eventId: string): AttachmentView {
  const name = getChatAttachmentFilename(path);
  const readContext = { type: 'session', id: 'review-pas-1' } as const;
  if (!isChatImageAttachmentPath(path)) {
    return {
      key: `${eventId}:${path}`, name, mimeType: null, byteSize: null, previewKind: 'info', readContext,
      source: { kind: 'unavailable', availability: 'unresolved' },
    };
  }
  const previewUrl = reviewImageUris[index % reviewImageUris.length]!;
  return {
    key: `${eventId}:${path}`,
    name,
    mimeType: 'image/png',
    byteSize: null,
    previewKind: 'image',
    readContext,
    source: { kind: 'ready', attachmentId: `${eventId}:${path}`, previewUrl, originalUrl: previewUrl },
  };
}

const reviewAttachmentLoader: MessageAttachmentLoader = async ({ eventId, signals }) =>
  signals.paths.map((path, index) => reviewAttachmentView(path, index, eventId));

const options = [
  { value: 'normal', label: '기본' }, { value: 'sending', label: '전송 중' },
  { value: 'uploading', label: '첨부 업로드 중' }, { value: 'attachment-only', label: '첨부만 전송' },
  { value: 'interrupting', label: '정지 중' },
  { value: 'disabled', label: '비활성' },
] as const;
const attachmentOnlyTextPath = '/component-review/2026-10-17 서버 로그 전체.txt';
const assignedCardPreview = formatAssignedCardContextSnapshot({
  capturedAt: '2026-10-02T01:00:00.000Z',
  cards: [{
    id: '860fe149-ae89-46bd-bb3e-b6115229edba',
    title: '담당 카드 현황 매 턴 주입·외부 변경 알림',
    status: 'running',
    latestCommentAt: '2026-10-02T00:55:00.000Z',
    latestReportAt: '2026-10-02T00:40:00.000Z',
  }],
});

const pasImagePaths = [
  '/srv/soulstream/incoming/review-sample/pas-settings-1.png',
  '/srv/soulstream/incoming/review-sample/pas-settings-2.png',
];
const pas251LandscapeImagePaths = [
  '/srv/soulstream/incoming/review-sample/IMG_0168.jpg',
  '/srv/soulstream/incoming/review-sample/IMG_0169.jpg',
];

const PAS_REVIEW_COMPLETION_DELIVERY_ID = '00000000-0000-4000-8000-000000002251';
const PAS_REVIEW_FOLLOWUP_DELIVERY_ID = '00000000-0000-4000-8000-000000002252';
const PAS_REVIEW_AGENT_INPUT_ID = 'pas251-projection-agent-report';
const PAS_REVIEW_HUMAN_INPUT_ID = 'pas251-projection-human-image';
const PAS_REVIEW_ASSISTANT_RESPONSE = 'PAS 응답: 첨부 이미지를 확인했습니다.';

export const persistentChatEvents: SessionEvent[] = [
  { id: '900', type: 'assistant_message', data: { text: '앞 답변입니다. 다음 세대를 준비합니다.' } },
  { id: '901', type: 'generation_started', data: { generation: 2 } },
  { id: '902', type: 'assistant_message', data: { text: '다음 세대의 첫 답변입니다.' } },
  { id: '903', type: 'context_usage', data: {
    used_tokens: 630_000, max_tokens: 1_000_000, percent: 63, estimated: true,
  } },
  { id: '904', type: 'complete', data: {
    result: '응답을 마쳤습니다.', model: 'public-model',
    usage: { input_tokens: 6, cache_read_input_tokens: 645_361, output_tokens: 6_139 },
    turn_cost_usd: 0.621749, session_cost_usd: 17.91,
  } },
  { id: '905', type: 'user_message', data: { input_id: 'public-input-1', text: '다음 요청으로 넘어갑니다.' } },
  { id: '906', type: 'assistant_message', data: { text: '다음 턴의 응답입니다.' } },
  { id: '907', type: 'context_usage', data: {
    used_tokens: 220_000, max_tokens: 1_000_000, percent: 22,
  } },
  { id: '908', type: 'complete', data: {
    result: '두 번째 턴을 마쳤습니다.', model: 'public-model',
    usage: { input_tokens: 12, cache_read_input_tokens: 1_304_862, output_tokens: 18_244 },
    turn_cost_usd: 1.4, session_cost_usd: 1_234.5,
  } },
  { id: '909', type: 'user_message', data: { input_id: 'public-input-2', text: '정가만 있는 완료 기록을 확인합니다.' } },
  { id: '910', type: 'complete', data: { result: '비용 기록', turn_cost_usd: 0.8 } },
  { id: '911', type: 'user_message', data: { input_id: 'public-input-3', text: '입출력 토큰만 있는 완료 기록을 확인합니다.' } },
  { id: '912', type: 'complete', data: {
    result: '토큰 기록', usage: { input_tokens: 150, output_tokens: 35 },
  } },
  { id: '913', type: 'user_message', data: { input_id: 'public-input-4', text: '관련 자료를 찾아줘.' } },
  persistentJevCandidatesFixture('914', 'public-input-4'),
  { id: '915', type: 'user_message', data: { input_id: 'public-input-5', text: '비슷한 기록이 있는지 확인해줘.' } },
  persistentJevCandidatesFixture('916', 'public-input-5', { selectedCount: 0 }),
  { id: '917', type: 'user_message', data: { input_id: 'public-input-6', text: '긴 후보 요약이 입력 말풍선 아래에서 어떻게 보이는지 확인해줘.' } },
  persistentJevCandidatesFixture('918', 'public-input-6', { selectedCount: 1, longLine: true }),
  { id: '919', type: 'user_message', data: { input_id: 'public-input-7', text: 'Jev 후보와 담당 카드 기록의 순서를 확인해줘.' } },
  {
    id: '920',
    type: 'debug',
    data: {
      kind: 'assigned_card_context_snapshot',
      content: '담당 카드 입력 준비',
      capture: {
        source: 'prepared_model_input',
        identityMissing: false,
        registrationId: 'review-registration',
        executionCommandId: 'review-command',
        inputId: 'public-input-7',
        snapshot: {
          capturedAt: '2026-10-02T01:00:00.000Z',
          cards: [{ title: 'PAS 후보와 담당 카드 기록 함께 표시', status: 'running', latestReportAt: null }],
        },
      },
    },
  },
  persistentJevCandidatesFixture('921', 'public-input-7', { selectedCount: 1 }),
  { id: '922', type: 'context_usage', data: {
    used_tokens: 415_000, max_tokens: 1_000_000, percent: 41.5, estimated: true,
  } },
  { id: '923', type: 'error', data: { message: '예시 오류: 연결이 끊겼습니다.' } },
  { id: '924', type: 'context_usage', data: {
    used_tokens: 500_000, max_tokens: 1_000_000, percent: 50,
  } },
  { id: '925', type: 'user_message', data: { input_id: 'public-input-8', text: '사용량이 없는 완료 기록도 확인합니다.' } },
  { id: '926', type: 'assistant_message', data: { text: '사용량이 없으면 아래 사용량 줄을 표시하지 않습니다.' } },
  { id: '927', type: 'complete', data: { result: '통계 없는 완료' } },
  { id: '928', type: 'user_message', data: {
    input_id: 'thumbnail-review',
    text: '세로와 가로 원본 세 장입니다.',
    attachments: [pasImagePaths[0], ...pas251LandscapeImagePaths],
    node_id: 'node-m',
  } },
  { id: '929', type: 'assistant_message', data: {
    text: `![정사각 썸네일](${reviewImageUris[0]})`,
  } },
  { id: '930', type: 'session_notification', data: {
    delivery_id: PAS_REVIEW_COMPLETION_DELIVERY_ID,
    delivery_intent: 'completion_notification',
    source: 'review-sample-producer',
    text: 'PAS 완료 알림입니다.',
    disposition: 'queued',
  } },
  { id: '931', type: 'session_notification', data: {
    delivery_id: PAS_REVIEW_FOLLOWUP_DELIVERY_ID,
    delivery_intent: 'runtime_followup',
    source: 'review-sample-producer',
    text: 'PAS 런타임 후속 알림입니다.',
    disposition: 'auto_resume',
  } },
  { id: '932', type: 'user_message', data: {
    input_id: PAS_REVIEW_AGENT_INPUT_ID,
    text: '위임 에이전트 검수 보고입니다.',
    caller_info: {
      source: 'agent',
      agent_node: 'node-m',
      agent_id: 'review-agent',
      agent_name: '검수 에이전트',
    },
  } },
  { id: '933', type: 'user_message', data: {
    input_id: PAS_REVIEW_HUMAN_INPUT_ID,
    text: '첨부 이미지를 확인해주세요.',
    attachments: [pasImagePaths[0]],
    node_id: 'node-m',
    caller_info: { source: 'browser', display_name: '디렉터님' },
  } },
  { id: '934', type: 'assistant_message', data: { text: PAS_REVIEW_ASSISTANT_RESPONSE } },
  { id: '935', type: 'report_timeline', data: {
    line_key: 'review-card-1', status: 'review', title: '보고 타임라인 첫 검수', detail: '담당자가 확인 중', card_id: 'review-card-1', card_number: 881,
  } },
  { id: '936', type: 'report_timeline', data: {
    line_key: 'review-card-1', status: 'blocked', title: '보고 타임라인 최신 상태', detail: '답변을 기다리는 중', card_id: 'review-card-1', card_number: 881,
  } },
  { id: '937', type: 'user_message', data: { input_id: 'timeline-boundary', text: '이전 상태를 확인했습니다.' } },
  { id: '938', type: 'report_timeline', data: {
    line_key: 'review-card-1', status: 'question', title: '같은 카드의 질문 상태', detail: '대화 뒤에는 별도 줄', card_id: 'review-card-1', card_number: 881,
  } },
  { id: '939', type: 'report_timeline', data: {
    line_key: 'review-card-2', status: 'done', title: '완료된 보고 카드', detail: '확인 항목을 마쳤습니다', card_id: 'review-card-2', card_number: 882,
  } },
  { id: '940', type: 'report_timeline', data: {
    line_key: 'review-card-3', status: 'cancelled', title: '취소된 카드', detail: '', card_id: 'review-card-3', card_number: 883,
  } },
  { id: '941', type: 'report_timeline', data: {
    line_key: 'review-card-4', status: 'on_hold', title: '보류된 카드', detail: '외부 확인 대기', card_id: 'review-card-4', card_number: 884,
  } },
  { id: '942', type: 'report_timeline', data: {
    line_key: 'report-without-card', status: 'report', title: '카드 연결이 없는 보고',
    detail: '긴 제목과 상세가 좁은 화면에서 한 줄로 말줄임됩니다', card_id: null, card_number: null,
  } },
  { id: '950', type: 'report_timeline', data: {
    line_key: 'card-930', status: 'review', title: '#930 보고 검수', detail: '', card_id: 'card-930', card_number: 930,
  } },
  { id: '951', type: 'user_message', data: {
    input_id: 'timeline-agent-hidden', text: '위임 에이전트 보고',
    caller_info: { source: 'agent', agent_node: 'node-m', agent_id: 'review-agent', agent_name: '검수 에이전트' },
  } },
  { id: '952', type: 'report_timeline', data: {
    line_key: 'card-930', status: 'done', title: '#930 보고 완료', detail: '', card_id: 'card-930', card_number: 930,
  } },
  { id: '953', type: 'report_timeline', data: {
    line_key: 'card-926', status: 'done', title: '#926 보고 완료', detail: '', card_id: 'card-926', card_number: 926,
  } },
  { id: '954', type: 'session_ended', data: { status: 'completed', termination_reason: 'completed_ok' } },
  { id: '955', type: 'session_notification', data: {
    delivery_id: '00000000-0000-4000-8000-000000002253',
    delivery_intent: 'completion_notification', source: 'review-sample-producer',
    text: '완료 알림', disposition: 'queued',
  } },
  { id: '956', type: 'report_timeline', data: {
    line_key: 'card-932', status: 'review', title: '#932 보고 검수', detail: '', card_id: 'card-932', card_number: 932,
  } },
  { id: '957', type: 'assistant_message', data: { text: '[SILENT]' } },
  { id: '958', type: 'report_timeline', data: {
    line_key: 'card-932', status: 'done', title: '#932 보고 완료', detail: '', card_id: 'card-932', card_number: 932,
  } },
  { id: '959', type: 'report_timeline', data: {
    line_key: 'card-918', status: 'review', title: '#918 보고 검수', detail: '', card_id: 'card-918', card_number: 918,
  } },
  { id: '960', type: 'complete', data: { result: '완료' } },
  { id: '961', type: 'report_timeline', data: {
    line_key: 'card-932', status: 'review', title: '#932 최신 검수', detail: '', card_id: 'card-932', card_number: 932,
  } },
  { id: '962', type: 'turn_summary', data: {
    content: '보고 카드 상태 갱신을 확인했습니다.',
    final_response_event_id: 957,
    parent_event_id: 957,
  } },
  { id: '963', type: 'report_timeline', data: {
    line_key: 'card-932', status: 'done', title: '#932 최신 완료', detail: '', card_id: 'card-932', card_number: 932,
  } },
  { id: '964', type: 'report_timeline', data: {
    line_key: 'card:review-card-1208', status: 'question', question_id: 'review-question-1208',
    title: '#1208 카드 상태 규칙을 XState로 리뉴얼하고 생성 그림으로 구멍 검증',
    detail: '카드 상태 규칙 리뉴얼을 이번 주에 머지할까요, 생성 그림 검증을 먼저 마칠까요?',
    card_id: 'review-card-1208', card_number: 1208,
  } },
  { id: '965', type: 'report_timeline_question_closed', data: {
    closures: [{
      question_id: 'review-question-1208', line_key: 'card:review-card-1208',
      detail: '카드 상태 규칙 리뉴얼을 이번 주에 머지할까요, 생성 그림 검증을 먼저 마칠까요?',
      status: 'answered',
    }],
  } },
  { id: '966', type: 'user_message', data: {
    input_id: 'timeline-question-closed-boundary', text: '이전 질문의 답을 확인했습니다.',
  } },
  { id: '967', type: 'report_timeline', data: {
    line_key: 'card:review-card-1217', status: 'question', question_id: 'review-question-1217',
    title: '#1217 크랙 17호 세자르 만들기: 소개 문구, 상황 그림, 대화 시험',
    detail: '소개 문구를 먼저 확정할까요, 상황 그림을 먼저 뽑을까요?',
    card_id: 'review-card-1217', card_number: 1217,
  } },
  { id: '968', type: 'assistant_message', data: { text: '상황 그림의 방향을 먼저 정리했습니다.' } },
  { id: '969', type: 'report_timeline_question_closed', data: {
    closures: [{
      question_id: 'review-question-1217', line_key: 'card:review-card-1217',
      detail: '소개 문구를 먼저 확정할까요, 상황 그림을 먼저 뽑을까요?',
      status: 'answered',
    }],
  } },
  { id: '970', type: 'report_timeline', data: {
    line_key: 'card:review-card-1220', status: 'question', question_id: 'review-question-1220',
    title: '#1220 PAS 채팅창의 질문 줄: 답이나 철회 뒤 표시 바꾸기',
    detail: '백필을 배포 직후에 돌릴까요, 다음 정기 점검에 함께 돌릴까요?',
    card_id: 'review-card-1220', card_number: 1220,
  } },
  { id: '971', type: 'report_timeline', data: {
    line_key: 'card:review-card-1197', status: 'question', question_id: 'review-question-1197',
    title: '#1197 PAS 판 카드 질문 장 표시 정리',
    detail: '질문 장 색을 지금 바꿀까요, 다음 배포에 함께 넣을까요?',
    card_id: 'review-card-1197', card_number: 1197,
  } },
  { id: '972', type: 'report_timeline_question_closed', data: {
    closures: [{
      question_id: 'review-question-1197', line_key: 'card:review-card-1197',
      detail: '질문 장 색을 지금 바꿀까요, 다음 배포에 함께 넣을까요?',
      status: 'withdrawn',
    }],
  } },
];
const persistentWorkDetailsSample: SessionEvent = {
  id: '935',
  type: 'tool_start',
  data: { tool_use_id: 'review-work-details-tool', tool_name: 'exec_command', input: { command: 'npm test' } },
};

const persistentTurnSummary: SessionEvent = {
  id: '940',
  type: 'turn_summary',
  data: {
    content: '관련 파일을 확인하고 필요한 수정과 검증을 마쳤습니다.',
    final_response_event_id: 902,
    parent_event_id: 902,
  },
};

function ReviewPersistentChatProjection() {
  const t = useTokens();
  const { width, height } = useWindowDimensions();
  const columnWidth = getPersistentReviewColumnWidth(width);
  const reviewParams = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
  const includeTurnSummary = reviewParams?.get('turnSummary') === '1';
  const includeWorkDetailsSample = reviewParams?.get('workDetails') === '1';
  const settings = useChatStore(state => {
    return state.persistentDisplaySettingsBySession['review-pas-1']?.settings ?? null;
  });
  const showGenerationSeparator = settings?.show_generation_separator === true;
  const showJevCandidates = settings?.show_jev_candidates === true;
  const showWorkDetails = settings?.show_work_details === true;
  const turnUsageMode = settings?.turn_usage_mode ?? 'collapsed';
  const updateDisplaySetting = (key: 'show_generation_separator' | 'show_jev_candidates' | 'show_work_details', value: boolean) => {
    const current = useChatStore.getState().persistentDisplaySettingsBySession['review-pas-1'];
    if (!current?.settings) return;
    useChatStore.getState().applyPersistentDisplaySettings('review-pas-1', { ...current.settings, [key]: value });
  };
  const updateTurnUsageMode = (value: PersistentTurnUsageMode) => {
    const current = useChatStore.getState().persistentDisplaySettingsBySession['review-pas-1'];
    if (!current?.settings) return;
    useChatStore.getState().applyPersistentDisplaySettings('review-pas-1', { ...current.settings, turn_usage_mode: value });
  };
  useEffect(() => {
    initializePersistentReviewChat(includeTurnSummary, includeWorkDetailsSample);
    if (typeof window === 'undefined') return;
    const reviewWindow = window as Window & {
      __appendReviewManuscriptStream?: (text: string) => void;
      __clearReviewManuscriptStream?: () => void;
    };
    let deltaId = 0;
    reviewWindow.__appendReviewManuscriptStream = (text) => {
      deltaId += 1;
      useChatStore.getState().setStreamingEvent('review-pas-1', 'assistant', {
        id: `review-manuscript-delta-${deltaId}`,
        type: 'text_delta',
        data: {
          streamIdentity: 'review-manuscript-stream',
          liveTextMode: deltaId === 1 ? 'replace' : 'append',
          text,
        },
      });
    };
    reviewWindow.__clearReviewManuscriptStream = () => {
      useChatStore.getState().clearStreamingEvent('review-pas-1', 'assistant', 'review-manuscript-stream');
    };
    return () => {
      delete reviewWindow.__appendReviewManuscriptStream;
      delete reviewWindow.__clearReviewManuscriptStream;
    };
  }, [includeTurnSummary, includeWorkDetailsSample]);
  return <View testID="review-persistent-chat-projection" style={{ gap: t.spacing.md }}>
    <View>
      <Text style={{ ...t.foundation.typography.body, color: t.colors.textSecondary }}>세대 구분선 표시</Text>
      <Switch accessibilityLabel="검수 창 세대 구분선 표시" testID="review-persistent-generation-toggle" value={showGenerationSeparator} onValueChange={value => updateDisplaySetting('show_generation_separator', value)} />
      <Text style={{ ...t.foundation.typography.body, color: t.colors.textSecondary }}>Jev 후보 표시</Text>
      <Switch accessibilityLabel="검수 창 Jev 후보 표시" testID="review-persistent-jev-toggle" value={showJevCandidates} onValueChange={value => updateDisplaySetting('show_jev_candidates', value)} />
      <Text style={{ ...t.foundation.typography.body, color: t.colors.textSecondary }}>작업 세부 표시</Text>
      <Switch accessibilityLabel="검수 창 작업 세부 표시" testID="review-persistent-work-details-toggle" value={showWorkDetails} onValueChange={value => updateDisplaySetting('show_work_details', value)} />
      <Text style={{ ...t.foundation.typography.body, color: t.colors.textSecondary }}>턴 끝 사용량</Text>
      <SettingsSegmentedControl<PersistentTurnUsageMode>
        id="review-persistent-turn-usage"
        value={turnUsageMode}
        options={[
          { value: 'collapsed', label: '접어서' },
          { value: 'expanded', label: '펼쳐서' },
          { value: 'hidden', label: '숨김' },
        ]}
        onChange={updateTurnUsageMode}
      />
    </View>
    <ScrollView
      testID="review-persistent-chat-columns"
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={{ flexDirection: 'row', gap: t.spacing.md }}
    >
      <ReviewPersistentChatColumn title="기본" width={columnWidth} height={height} />
      <ReviewPersistentChatColumn title="원고형" width={columnWidth} height={height} presentation="manuscript" />
    </ScrollView>
  </View>;
}

function getPersistentReviewColumnWidth(viewportWidth: number): number {
  const requestedWidth = typeof window === 'undefined'
    ? null
    : Number(new URLSearchParams(window.location.search).get('pasColumnWidth'));
  if (requestedWidth === 340 || requestedWidth === 350 || requestedWidth === 400 || requestedWidth === 480) return requestedWidth;
  return viewportWidth >= 768 ? 480 : 350;
}

function initializePersistentReviewChat(includeTurnSummary: boolean, includeWorkDetailsSample = false) {
  const store = useChatStore.getState();
  store.mergeEvents('review-pas-1', [
    ...persistentChatEvents,
    ...(includeTurnSummary ? [persistentTurnSummary] : []),
    ...(includeWorkDetailsSample ? [persistentWorkDetailsSample] : []),
  ]);
  const requestId = store.beginPersistentDisplaySettingsLoad('review-pas-1');
  store.finishPersistentDisplaySettingsLoad('review-pas-1', requestId, {
    show_generation_separator: true,
    show_jev_candidates: true,
    show_work_details: false,
    turn_usage_mode: 'collapsed',
  });
}

function ReviewPersistentChatColumn({
  title,
  width,
  height,
  presentation = 'default',
}: {
  title: string;
  width: number;
  height: number;
  presentation?: 'default' | 'manuscript';
}) {
  const t = useTokens();
  return (
    <View
      testID={`review-persistent-column-${presentation}`}
      style={{ width, height, gap: t.spacing.sm, backgroundColor: t.colors.background }}
    >
      <Text style={{ ...t.foundation.typography.section, color: t.colors.textPrimary }}>{title}</Text>
      <ChatBody sessionId="review-pas-1" active={false} presentation={presentation} />
    </View>
  );
}

// 카드 #1524: 전달 장부에서 실패로 닫힌 이벤트 말풍선의 표본. 실제 화면에서는
// EventRenderer가 input_id 실패 맵을 보고 같은 값을 넘긴다.
const DELIVERY_FAILURE_LONG_TEXT =
  '오늘 오후에 진행한 배포 검수 결과를 정리해서 알려주세요. 웹과 앱 양쪽에서 같은 문장이 어떻게 보이는지, 실패 줄과 두 단추가 말풍선 폭 안에서 자연스럽게 이어지는지 함께 확인하는 긴 문장 표본입니다.';
const DELIVERY_FAILURE_QUESTION_TEXT = '???';
const DELIVERY_DELIVERED_TEXT = '이 메시지는 전달까지 끝난 표본입니다.';

function DeliveryFailureSamples() {
  return <View testID="review-delivery-failure-samples">
    <View testID="review-delivery-failure-long">
      <UserMessage event={message('user_message', DELIVERY_FAILURE_LONG_TEXT)}
        pendingStatus="failed" failureReason="전달을 확인하지 못했습니다"
        onRetry={() => {}} onRestore={() => {}} />
    </View>
    <View testID="review-delivery-failure-question">
      <UserMessage event={message('user_message', DELIVERY_FAILURE_QUESTION_TEXT)}
        pendingStatus="failed" failureReason="전달을 확인하지 못했습니다"
        onRetry={() => {}} onRestore={() => {}} />
    </View>
    <View testID="review-delivery-delivered">
      <UserMessage event={message('user_message', DELIVERY_DELIVERED_TEXT)} />
    </View>
  </View>;
}

function SearchArrivalSamples() {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = makeStyles(t);
  const query = '도착';
  const state = typeof window !== 'undefined'
    ? new URLSearchParams(window.location.search).get('state')
    : null;
  const recordApi = useMemo(() => ({
    getSessionEvent: async (): Promise<SessionEvent> => {
      if (state === 'record-failed') throw new Error('review record failure');
      if (state === 'record-loading') return new Promise<SessionEvent>(() => {});
      return message('user_message', '도착 지점의 원문 글입니다.');
    },
  }), [state]);
  const markedResultStyle = {
    color: t.colors.codeText,
    fontFamily: 'Courier',
    fontSize: t.chatFontSize.meta,
    lineHeight: t.chatFontSize.meta * t.lineHeightRatio,
  };
  return <View testID="review-search-arrival-samples" style={{ gap: t.spacing.md, padding: t.spacing.md }}>
    <UserMessage event={message('user_message', '사용자 말풍선에서 도착한 낱말을 표시합니다.')} highlightQuery={query} highlighted />
    <AssistantMessage event={message('assistant_message', '에이전트 말풍선은 도착 고리만 남습니다.')} highlighted />
    <ToolEvent
      start={{ id: 'review-search-tool-start', type: 'tool_start', data: { tool_name: 'Read', tool_input: 'search.md' } }}
      result={{ id: 'review-search-tool-result', type: 'tool_result', data: { result: '도착한 도구 결과 글입니다.' } }}
      defaultExpanded
      renderResult={(text) => <SearchMarkedText text={text} query={query} style={markedResultStyle} />}
    />
    <SearchArrivalRecordCard sessionId="review-pas-1" eventId={42} query={query} api={recordApi} onFindMore={() => {}} />
    <SearchArrivalRecordCard sessionId="review-pas-1" eventId={42} query={query} api={recordApi} onFindMore={() => {}} defaultExpanded />
    <View style={{ alignItems: 'center' }}>
      <GlassButton
        size="compact"
        variant="secondary"
        testID="review-search-arrival-jump"
        accessibilityLabel={translate('app-chat:searchArrival.jumpToMatch')}
        onPress={() => {}}
      >
        <Text style={styles.jumpToMatchText}>{translate('app-chat:searchArrival.jumpToMatch')}</Text>
      </GlassButton>
    </View>
  </View>;
}

function ExternalSenderSamples({ presentation }: { presentation: 'default' | 'manuscript' }) {
  const callers = [
    { source: 'browser', display_name: '디렉터' },
    { source: 'agent', display_name: '라온빈' },
    { source: 'external', transport: 'access_link', display_name: '외부 작업자' },
    { source: 'external', transport: 'webhook', display_name: '알림 서비스' },
    { source: 'external', transport: 'access_link', display_name: '가'.repeat(80) },
  ];
  return <View testID={`external-sender-${presentation}`}>
    {callers.map((caller, index) => <UserMessage key={index} presentation={presentation}
      variant={index === 3 ? 'intervention' : 'normal'} event={{ id: String(index),
        type: index === 3 ? 'intervention_sent' : 'user_message',
        data: { text: ['이 내용을 확인해 주세요.', '조사 결과를 전합니다.', '접속 링크로 요청했습니다.', '웹훅에서 추가한 메시지입니다.', '긴 이름을 확인합니다.'][index], caller_info: caller } }} />)}
  </View>;
}

export function ReviewChat() {
  const t = useTokens();
  const { width } = useWindowDimensions();
  const styles = makeStyles(t);
  const composerApi = useMemo(() => createReviewApi(), []);
  const [input, setInput] = useState('');
  const [sent, setSent] = useState('');
  const [state, setState] = useState<typeof options[number]['value']>('normal');
  const [selection, setSelection] = useState(false);
  const [failure, setFailure] = useState(true);
  const [attachment, setAttachment] = useState(false);
  const composerAttachments = state === 'attachment-only' ? [reviewComposerAttachment] : [];
  const composerInput = state === 'sending' || state === 'attachment-only' ? '' : input;
  const sample = typeof window !== 'undefined'
    ? new URLSearchParams(window.location.search).get('sample')
    : null;
  const markdown = '**공개 예시 답변**\n\n> 핵심 내용을 인용문으로 표시합니다.\n\n- 본문 크기와 줄 간격\n- `코드`와 **강조**\n\n```ts\nconst answer = "코드 블록 복사";\n```\n\n[공개 문서](https://expo.dev)';
  const finalReply = '조사 결과를 확인했습니다. 다음 단계에서 수정 내용을 검증하겠습니다.';
  if (sample === 'search-arrival') return <SearchArrivalSamples />;
  if (sample === 'external-sender') return <ExternalSenderSamples presentation={new URLSearchParams(window.location.search).get('presentation') === 'manuscript' ? 'manuscript' : 'default'} />;
  if (sample === 'delivery-failure') return <DeliveryFailureSamples />;
  if (sample === 'pas-images') return <MessageAttachmentLoaderProvider loader={reviewAttachmentLoader}><ReviewChatPasImageSample /></MessageAttachmentLoaderProvider>;
  return <MessageAttachmentLoaderProvider loader={reviewAttachmentLoader}>
    <ReviewSection title="PAS 대화 목록 · 기본 / 원고형">
      <ReviewPersistentChatProjection />
    </ReviewSection>
    <ReviewSection testID="review-chat-composer" title="입력창 · 빈 입력·여러 줄·전송·첨부·정지·비활성">
      <SettingsSegmentedControl<typeof options[number]['value']> id="review-composer-state" value={state} onChange={setState} options={options} />
      <View testID="review-chat-composer-input-group" style={{ gap: 0 }}>
        {composerAttachments.length > 0 ? (
          <View testID="review-chat-composer-generated-row" style={[styles.generatedTextRow, { paddingHorizontal: getChatRowHorizontalInset(t), paddingTop: 0 }]}>
            <View style={styles.generatedAttachmentSlot}>
              <AttachmentChips
                attachments={composerAttachments}
                styles={styles}
                containerStyle={[styles.attachmentRow, { paddingHorizontal: 0, paddingTop: 0 }]}
                textSecondaryColor={t.colors.textSecondary}
                textMutedColor={t.colors.textMuted}
                onRemove={() => setState('normal')}
                disabled={state === 'disabled'}
              />
            </View>
          </View>
        ) : null}
        <ChatComposer input={composerInput} onChangeInput={setInput} onSend={() => { setSent(input); setInput(''); }}
          onPickAttachment={() => setAttachment(true)} uploading={state === 'uploading'}
          hasAttachments={composerAttachments.length > 0} sendDisabled={state === 'uploading'}
          sending={state === 'sending'} disabled={state === 'disabled'} voiceControls={null}
          interruptControls={state === 'interrupting' ? <ChatInterruptButton
            interrupting={state === 'interrupting'} styles={styles} accentTextColor={t.colors.accentText}
            textPrimaryColor={t.colors.textPrimary} disabled
            onPress={() => {}}
          /> : null}
          inputAccessibilityLabel="공개 예시 메시지" />
      </View>
      {attachment ? <AttachmentImage source={require('../../assets/icon.png')} accessibilityLabel="공개 예시 첨부 열기" /> : null}
      {sent ? <UserMessage event={message('user_message', sent)} /> : null}
    </ReviewSection>
    <ReviewSection title="입력창 · embedded · 프레임이 바깥 여백 소유">
      <View testID="review-chat-composer-embedded" style={{ padding: t.uiSpacing.md }}>
        <ChatComposer embedded input={state === 'sending' ? '' : input} onChangeInput={setInput} onSend={() => { setSent(input); setInput(''); }}
          onPickAttachment={() => setAttachment(true)} uploading={state === 'uploading'}
          sending={state === 'sending'} disabled={state === 'disabled'} voiceControls={null}
          inputAccessibilityLabel="embedded 예시 메시지" />
      </View>
    </ReviewSection>
    <ReviewSection title="입력창 · embedded · surface none (오늘 카드 입력과 같은 바깥 프레임)">
      <View testID="review-chat-composer-surface-none" style={{ padding: t.uiSpacing.md }}>
        <TodayCardComposer api={composerApi} />
      </View>
    </ReviewSection>
    <ReviewSection title="PAS 알림 입력 한 줄">
      <ReviewNoticeInput />
    </ReviewSection>
    <ReviewSection title="외부 발신자 기본과 원고">
      <ExternalSenderSamples presentation="default" /><ExternalSenderSamples presentation="manuscript" />
    </ReviewSection>
    <ReviewSection testID="review-chat-bubbles" title="사용자 말풍선 · 일반·개입·전송 실패">
      <UserMessage event={message('user_message', '이 프로젝트의 화면을 검수해주세요. 긴 문장과 여러 줄을 확인합니다.')} />
      <UserMessage variant="intervention" event={message('intervention_sent', '추가 지시를 보내는 공개 예시입니다.')} />
      {failure ? <UserMessage event={message('user_message', '다시 보낼 공개 예시 메시지')}
        pendingStatus="failed" failureReason="공개 예시: 전송하지 못했습니다."
        onRetry={() => setFailure(false)} onRestore={() => { setInput('다시 보낼 공개 예시 메시지'); setFailure(false); }} /> : null}
    </ReviewSection>
    <ReviewSection title="첨부만 보낸 사용자 메시지 · 이미지 1, TXT 1">
      <View testID="review-chat-attachment-only-user-message">
        <UserMessage session={sessions[0]} event={{
          id: 'review-chat-attachment-only',
          type: 'user_message',
          data: {
            text: appendAttachmentPathNotes('', [pasImagePaths[0], attachmentOnlyTextPath]),
            attachments: [pasImagePaths[0], attachmentOnlyTextPath],
            node_id: 'public-node',
          },
        }} />
      </View>
    </ReviewSection>
    <ReviewSection title="에이전트 말풍선 · Markdown·스트리밍·텍스트 선택">
      <GlassButton onPress={() => setSelection((value) => !value)} accessibilityLabel="답변 텍스트 선택">
        <Text style={{ ...t.foundation.typography.body, color: t.colors.textPrimary }}>답변 텍스트 선택</Text>
      </GlassButton>
      <AssistantMessage session={sessions[0]} event={message('assistant_message', markdown)}
        selectionModel={selection ? { kind: 'markdown', text: markdown } : null} onSelectionDone={() => setSelection(false)} />
      <AssistantMessage session={sessions[0]} event={message('text_delta', '응답을 작성하고 있습니다…')} />
    </ReviewSection>
    <ReviewSection title="안내문 · 완료·실패·하위 보고">
      <AssistantMessage session={sessions[0]} event={message('assistant_message', finalReply)} />
      <SystemEvent event={{ id: 'public-context-usage', type: 'context_usage', data: {
        used_tokens: 326300, max_tokens: 1000000, percent: 32.6,
      } }} />
      <SystemEvent event={{ id: 'public-context-usage-estimated', type: 'context_usage', data: {
        used_tokens: 14223, max_tokens: 1000000, percent: 1.4, estimated: true,
      } }} />
      <SystemEvent event={{ id: 'public-complete', type: 'complete', data: { result: finalReply } }} />
      <SystemEvent event={{ id: 'public-complete-usage', type: 'complete', data: {
        result: finalReply,
        model: 'model-a-1',
        usage: {
          input_tokens: 6, output_tokens: 6139,
          cache_read_input_tokens: 637594, cache_creation_input_tokens: 7767,
        },
        total_cost_usd: 17.91, turn_cost_usd: 0.621749, session_cost_usd: 17.91,
      } }} />
      <SystemEvent event={{ id: 'public-complete-codex', type: 'complete', data: {
        result: finalReply,
        model: 'gpt-6.1-sol',
        usage: { input_tokens: 14124, cached_input_tokens: 12288, output_tokens: 5, reasoning_output_tokens: 0 },
        turn_cost_usd: 0.004951, session_cost_usd: 0.004951,
      } }} />
      <SystemEvent event={{ id: 'public-complete-partial', type: 'complete', data: {
        result: finalReply,
        model: 'model-a-1',
        usage: {
          input_tokens: 6, output_tokens: 6139,
          cache_read_input_tokens: 637594, cache_creation_input_tokens: 7767,
        },
        turn_cost_usd: 0.621749, session_cost_usd: 3.2, session_cost_partial: true,
      } }} />
      <SystemEvent event={{ id: 'public-complete-no-price', type: 'complete', data: {
        result: finalReply,
        model: 'gpt-6-luna',
        usage: { input_tokens: 14124, cached_input_tokens: 12288, output_tokens: 5 },
      } }} />
      <CollapsibleCaption title="Jev 후보 3">
        <CollapsibleCaptionLine>T38 · 요약 한 줄 · 3/3</CollapsibleCaptionLine>
        <CollapsibleCaptionLine>#412 · 카드 한 줄 · 2/3</CollapsibleCaptionLine>
        <CollapsibleCaptionLine>세션 제목 · 한 줄 · 2/3</CollapsibleCaptionLine>
      </CollapsibleCaption>
      <CollapsibleCaption title="Jev 후보 3 · 오른쪽 정렬" align="end">
        <CollapsibleCaptionLine>T38 · 요약 한 줄 · 3/3</CollapsibleCaptionLine>
        <CollapsibleCaptionLine>#412 · 카드 한 줄 · 2/3</CollapsibleCaptionLine>
      </CollapsibleCaption>
      <CollapsibleCaption title="Jev 후보 1 · 오른쪽 정렬 펼침" align="end" initiallyCollapsed={false}>
        <CollapsibleCaptionLine>T38 · 요약 한 줄 · 3/3</CollapsibleCaptionLine>
      </CollapsibleCaption>
      <CollapsibleCaption title="Jev 후보 1 · 오른쪽 정렬 긴 줄" align="end" initiallyCollapsed={false}>
        <CollapsibleCaptionLine>이 후보의 긴 요약은 좁은 화면에서 한 줄 말줄임 처리가 실제 캡션에 적용되는지 확인하기 위한 문장입니다</CollapsibleCaptionLine>
      </CollapsibleCaption>
      <CollapsibleCaption title="처음부터 펼친 예시" initiallyCollapsed={false}>
        <CollapsibleCaptionLine>T38 · 요약 한 줄 · 3/3</CollapsibleCaptionLine>
      </CollapsibleCaption>
      <CollapsibleCaption title="Jev 후보 0">
        <CollapsibleCaptionLine>2점 이상인 후보가 없습니다.</CollapsibleCaptionLine>
      </CollapsibleCaption>
      <CollapsibleCaption title="아주 긴 제목은 한 줄을 유지하며 끝에서 말줄임합니다">
        <CollapsibleCaptionLine>
          아주 긴 내용 줄도 글자 수로 자르지 않고 화면 폭에 맞춰 끝에서 말줄임합니다.
        </CollapsibleCaptionLine>
      </CollapsibleCaption>
      <AssistantMessage session={sessions[0]} event={message('assistant_message', '앞 답변입니다. 다음 세대를 준비합니다.')} />
      <LabeledDivider label="새 세대" />
      <AssistantMessage session={sessions[0]} event={message('assistant_message', '다음 세대의 첫 답변입니다.')} />
      <LabeledDivider label="응답 교체" />
      <AssistantMessage session={sessions[0]} event={message('assistant_message', '교체된 답변 뒤에도 간격이 이어집니다.')} />
      <LabeledDivider label="이 라벨은 길이가 달라져도 두 선의 가운데를 확인합니다" />
      <AssistantMessage session={sessions[0]} event={message('assistant_message', '긴 라벨 다음의 답변입니다.')} />
      <SystemEvent event={{ id: 'public-error', type: 'error', data: {
        message: '응답 연결이 끊겼습니다. 현재 작업의 오류 내용을 확인해주세요.\n조사한 내용과 남은 작업을 확인할 수 있도록 긴 오류 문구를 표시합니다.',
      } }} />
      <SystemEvent event={{ id: 'public-notification', type: 'session_notification', data: {
        text: '하위 세션에서 조사 결과를 전달했습니다. 확인한 내용과 남은 작업을 함께 보고합니다.\n긴 보고 문구도 같은 안내문 안에서 읽을 수 있습니다.',
      } }} />
    </ReviewSection>
    <ReviewSection title="기존 caption · 기존 요약">
      <UserMessage event={message('user_message', '외부 카드 알림을 확인해줘')} />
      <TurnSummaryCaption content={assignedCardPreview} />
      <AssistantMessage session={sessions[0]} event={message('assistant_message', '구현을 맡겼습니다. 다른 작업 결과를 기다립니다.')} />
      <TurnSummaryCaption content="기존 요약: 다른 작업 결과를 기다립니다." />
    </ReviewSection>
    <ReviewSection title="기본 채팅 / 원고형 · 같은 메시지와 첨부·승인·도구">
      <ScrollView testID="manuscript-presentation-scroll" horizontal showsHorizontalScrollIndicator={false}>
        <View style={{ flexDirection: 'row', gap: t.spacing.lg }}>
          <ReviewMessagePresentation title="기본" presentation="default" width={width >= 768 ? 480 : Math.min(width, 360)} />
          <ReviewMessagePresentation title="원고형" presentation="manuscript" width={width >= 768 ? 480 : Math.min(width, 360)} />
        </View>
      </ScrollView>
    </ReviewSection>
  </MessageAttachmentLoaderProvider>;
}

function ReviewChatPasImageSample() {
  const t = useTokens();
  const assistantText = [
    '링크만 붙였군요. 비교 이미지를 바로 보여드리겠습니다.',
    '',
    '기존 배치',
    '',
    `![기존 폰 배치](${reviewImageUris[0]})`,
    '',
    '변경 시안: ‘세션 스토리’ 버튼을 둘째 줄로 옮깁니다.',
    '',
    `![폰 변경 시안](${reviewImageUris[1]})`,
    '',
    `![정사각 앱 아이콘](${reviewImageUris[0]})`,
  ].join('\n');
  const session = { ...sessions[0], nodeId: 'node-m' };
  return <ScrollView testID="review-pas-chat-images" style={{ flex: 1, backgroundColor: t.colors.background }}
    contentContainerStyle={{ padding: t.foundation.pageInset, gap: t.spacing.lg }} showsVerticalScrollIndicator={false}>
    <ReviewSection title="응답 · event 8309">
      <View testID="review-pas-event8309">
        <AssistantMessage presentation="manuscript" session={session} event={{
          id: '8309', type: 'assistant_message', data: { text: assistantText },
        }} />
      </View>
    </ReviewSection>
    <ReviewSection title="응답 · 원본 가로 이미지">
      <View testID="review-pas-original-landscape">
        <AssistantMessage presentation="manuscript" session={session} event={{
          id: 'review-pas-original-landscape', type: 'assistant_message', data: {
            text: '원본 이미지를 응답 위치에 표시합니다.\n\n![원본 가로 이미지](https://pub-236dc9dc170e487faec4c8b5e2d084c6.r2.dev/pages/the-superposition/work/2026-10-11/quantum-aircraft-entanglement-v1/aircraft-entanglement-alice-canon.png)',
          },
        }} />
      </View>
    </ReviewSection>
    <ReviewSection title="사용자 첨부 · 원문 순서">
      <View testID="review-pas-structured-user-images">
        <UserMessage presentation="manuscript" session={session} event={{
          id: 'review-pas-user-images', type: 'user_message', data: {
            text: '첨부한 두 화면을 확인해주세요.', attachments: pasImagePaths, node_id: 'node-m',
          },
        }} />
      </View>
      <View testID="review-pas-single-image">
        <UserMessage presentation="manuscript" session={session} event={{
          id: 'review-pas-user-single-image', type: 'user_message', data: {
            text: '이 화면 하나만 확인해주세요.', attachments: [pasImagePaths[0]], node_id: 'node-m',
          },
        }} />
      </View>
    </ReviewSection>
    <ReviewSection title="사용자 첨부 세 장">
      <View testID="review-pas-three-images">
        <UserMessage presentation="manuscript" session={session} event={{
          id: 'review-pas-user-three-images', type: 'user_message', data: {
            text: '첨부 이미지 세 장을 확인해주세요.',
            attachments: [pasImagePaths[0], ...pas251LandscapeImagePaths],
            node_id: 'node-m',
          },
        }} />
      </View>
    </ReviewSection>
    <ReviewSection title="외부 이미지 응답 실패">
      <View testID="review-pas-401-image">
        <ChatRefinedImageGallery
          testID="review-pas-401-gallery"
          role="assistant"
          images={[{ source: { uri: 'https://httpbin.org/status/401' }, filename: '401.png', alt: '인증되지 않은 외부 이미지' }]}
        />
      </View>
    </ReviewSection>
  </ScrollView>;
}

function ReviewMessagePresentation({
  title,
  presentation,
  width,
}: {
  title: string;
  presentation: 'default' | 'manuscript';
  width: number;
}) {
  const t = useTokens();
  const styles = makeStyles(t);
  const [draft, setDraft] = useState('');
  const markdown = '**검수용 답변**\n\n긴 한글 문단으로 본문 폭과 행간, Markdown 링크 [도움말](https://expo.dev), 글자 선택을 확인합니다.\n\n- 도구와 시스템 행 유지\n- 답변 본문은 기존 채팅을 사용';
  const presentationSession = { ...sessions[0], agentSessionId: 'review-presentation-session' };
  const approval = { id: 'review-approval', type: 'tool_approval_requested' as const, data: {
    approval_id: 'review-approval-1', tool_name: '파일 읽기', agent_name: '예시 에이전트',
  } };
  const imageMessage = message('user_message', '첨부 이미지를 눌러 확대할 수 있습니다.') as SessionEvent;
  imageMessage.data = { ...imageMessage.data, attachments: ['/review/one.png'], node_id: 'public-node' };

  return (
    <View style={{ width, paddingHorizontal: presentation === 'manuscript' && width >= 480 ? 0 : presentation === 'manuscript' ? t.spacing.xl : t.spacing.md,
      backgroundColor: presentation === 'manuscript' ? t.persistentSession.paper : t.colors.background }}>
      <View testID={`manuscript-presentation-column-${presentation}`} style={{ width: width - 2 * (presentation === 'manuscript' && width >= 480 ? 0 : presentation === 'manuscript' ? t.spacing.xl : t.spacing.md), gap: t.spacing.md }}>
        <Text style={{ ...t.foundation.typography.section, color: t.colors.textPrimary }}>{title}</Text>
        {presentation === 'manuscript' ? <TypingIndicator presentation="manuscript" session={presentationSession} /> : null}
        <UserMessage presentation={presentation} event={message('user_message', '긴 요청 문단입니다. 조사한 결과와 다음 행동을 알려주세요.')} />
        <UserMessage presentation={presentation} variant="intervention" event={message('intervention_sent', '실행 중 추가한 개입 발언입니다.')} />
        {presentation === 'manuscript' ? <>
          <UserMessage presentation={presentation} event={message('user_message', '전송에 실패한 메시지입니다.')}
            pendingStatus="failed" failureReason="전송하지 못했습니다." onRetry={() => {}} onRestore={() => {}} />
          <UserMessage presentation={presentation} event={message('user_message', '전송 중인 메시지입니다.')}
            pendingStatus="sending" />
        </> : null}
        <UserMessage presentation={presentation} event={imageMessage} session={{ ...presentationSession, nodeId: 'public-node' }} />
        <AttachmentImage source={require('../../assets/icon.png')} accessibilityLabel="공개 이미지 첨부 열기" />
        <AssistantMessage presentation={presentation} session={presentationSession} event={message('assistant_message', markdown)} />
        <AssistantMessage presentation={presentation} session={presentationSession} event={message('text_delta', '지금 응답을 작성하고 있습니다…')} />
        <EventRenderer presentation={presentation} event={approval} session={presentationSession} sessionId={presentationSession.agentSessionId} />
        <ToolEvent presentation={presentation} start={message('tool_start', '')} result={message('tool_result', '')} sessionId={presentationSession.agentSessionId} />
        <SystemEvent event={{ id: 'review-shape-error', type: 'error', data: { message: '도구 요청에서 발생한 오류입니다. 재시도할 수 있습니다.' } }}
          {...(presentation === 'manuscript' ? { presentation } : {})} />
        {presentation === 'manuscript' ? <ThinkingEvent presentation={presentation} event={{
          id: 'review-thinking', type: 'thinking_delta', data: { thinking: '생각 행 안쪽에 표시되는 내용입니다.' },
        }} /> : null}
        <CollapsibleCaption title="Jev 후보 2 · 본문 시작선" align="end" alignmentInset={presentation === 'manuscript' ? 'content' : 'avatar'}>
          <CollapsibleCaptionLine>요약 · 일치도 3/3</CollapsibleCaptionLine>
          <CollapsibleCaptionLine>카드 · 일치도 2/3</CollapsibleCaptionLine>
        </CollapsibleCaption>
        <TurnSummaryCaption content={assignedCardPreview} presentation={presentation} />
        <LabeledDivider label="새 세대" alignmentInset={presentation === 'manuscript' ? 'content' : 'avatar'}
          {...(presentation === 'manuscript' ? { lineColor: t.persistentSession.line } : {})} />
        <AttachmentChips
          attachments={[{ path: '/review/waiting.png', name: '대기 첨부.png' }]}
          styles={styles}
          textSecondaryColor={t.colors.textSecondary}
          textMutedColor={t.colors.textMuted}
          onRemove={() => {}}
          {...(presentation === 'manuscript' ? { presentation } : {})}
        />
        <ChatComposer presentation={presentation} input="한 줄 입력" onChangeInput={() => {}} onSend={() => {}}
          onPickAttachment={() => {}} uploading={false} sending={false} voiceControls={null} />
        <ChatComposer presentation={presentation} input={'여러 줄로 자라는 입력\n두 번째 줄도 확인합니다'} onChangeInput={() => {}} onSend={() => {}}
          onPickAttachment={() => {}} uploading={false} sending={false} voiceControls={null} />
        {presentation === 'manuscript' ? <ChatComposer presentation={presentation} input={draft} onChangeInput={setDraft} onSend={() => setDraft('')}
          onPickAttachment={() => {}} uploading={false} sending={false} voiceControls={null}
          inputAccessibilityLabel={`검수용 입력 ${presentation}`} /> : null}
        <Text style={{ ...t.foundation.typography.meta, color: t.colors.textMuted }}>입력창의 줄 높이와 대기 첨부를 비교합니다.</Text>
      </View>
    </View>
  );
}
