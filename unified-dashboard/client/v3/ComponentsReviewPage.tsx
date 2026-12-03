import { createI18n } from "@soulstream/i18n";
import { SessionFilesFolderReviewSample } from "./SessionFilesFolderReviewSample";
import { SessionFilesPanel } from "./SessionFilesPanel";
import { SessionFilesDiffReviewSample } from "./SessionFilesDiffReviewSample";
import {CardCreateSample} from "./CardCreateSample";
import { SessionMenuProvider } from "./SessionMenuProvider";
import { SessionMenuReviewSample } from "./SessionMenuReviewSample";
import { useState, type ReactNode } from "react";
import { AssistantMessage } from "@seosoyoung/soul-ui/components/chat/AssistantMessage";
import { SystemMessage } from "@seosoyoung/soul-ui/components/chat/SystemMessage";
import { CollapsibleCaption } from "@seosoyoung/soul-ui/components/chat/CollapsibleCaption";
import { LabeledDivider } from "@seosoyoung/soul-ui/components/chat/LabeledDivider";
import { UserMessage } from "@seosoyoung/soul-ui/components/chat/UserMessage";
import { InterventionMessage } from "@seosoyoung/soul-ui/components/chat/InterventionMessage";
import type { ChatMessage } from "@seosoyoung/soul-ui/lib/flatten-tree";
import { FolderPanelHeader, SessionPanelHeader } from "./WorkspacePanelHeaders";
import { Button, DashboardIconCap, Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle, formatAssignedCardContextSnapshot } from "@seosoyoung/soul-ui";
import { Folder, Layers, LayoutDashboard, MessageSquare, MoreHorizontal, Plus, RotateCcw, SendHorizontal, SquarePen, Star } from "lucide-react";
import { CardRowView } from "./CardRow";
import { RichSessionRow } from "./RichSessionRow";
import { PlannerFolderCardView } from "./PlannerFolderCard";
import { InlineMarkdownCard } from "./InlineMarkdownCard";
import { CardTimeline } from "./CardTimeline";
import { CardHandoffSample } from "./CardHandoffSample";
import { FolderDescriptionPanel } from "./FolderDescriptionPanel";
import { ComponentsReviewControls } from "./ComponentsReviewControls";
import { ProjectNavigationTree } from "./ProjectNavigationTree";
import { reviewCard, reviewCardItems, reviewDeliveryFailureMessages, reviewDetail, reviewFolder, reviewFolders, reviewNow, reviewSession, reviewSessionFiles, reviewTitle } from "./components-review-fixtures";
import "./components-review.css";
import { PostItCardSamples } from "./PostItCardSamples";
import { CardDependencySamples } from "./CardDependencySamples";
import { ReadOnlyCardListSample } from "./ReadOnlyCardListSample";
import { CardOrchestrationSettingsSample } from "./CardOrchestrationSettingsSample";
import { PersistentDefaultsSettingsReviewSample } from "./PersistentDefaultsSettingsReviewSample";
import { SummarySettingsReviewSample } from "./SummarySettingsReviewSample";
import { CardBoardSamples } from "./CardBoardSamples";
import { MobilePlannerTabsReviewSample } from "./MobilePlannerTabsReviewSample";
import { CardEvidenceSamples } from "./CardEvidenceSamples";
import { CardDecideSamples } from "./CardDecideSamples";
import { CardRailSamples } from "./CardRailSamples";
import { CardCheckItemsSamples } from "./CardCheckItemsSamples";
import { V3_SESSION_PANEL_DEFAULT_WIDTH_PX } from "./v3-layout-metrics";
import { PersistentChatDisplayReviewSample } from "./PersistentChatDisplayReviewSample";
import { PersistentManuscriptChatReviewSample } from "./PersistentManuscriptChatReviewSample";
import { RuntimeLoadingReviewSample } from "./RuntimeLoadingReviewSample";
import { PersistentTurnEndCaptionsReviewSample } from "./PersistentTurnEndCaptionsReviewSample";
import { PersistentAgentMessageGroupReviewSample } from "./PersistentAgentMessageGroupReviewSample";
import { ManuscriptActivityReviewSample } from "./ManuscriptActivityReviewSample";
import { PersistentSessionSettingsReviewSample } from "./PersistentSessionSettingsReviewSample";
import { McpReviewSample } from "./McpReviewSample";
import { GuideBadgesReviewSample, GuideMatrixReviewSample, SettingsListDetailVariantsReviewSample } from "./GuidesReviewSample";
import { PersistentSessionInstructionsReviewSample } from "./PersistentSessionInstructionsReviewSample";
import { PersistentSessionScreenReviewSample } from './PersistentSessionScreenReviewSample';
import { SwayCharacterReviewSample } from "./SwayCharacterReviewSample";
import { PersistentSessionTaskListReviewSample } from "./PersistentSessionTaskListReviewSample";
import { PersistentSessionPortraitToggleReviewSample } from "./PersistentSessionPortraitToggleReviewSample";
import { FrameLoadingReviewSample } from "./FrameLoadingReviewSample";
import { V3ErrorNotice } from "./V3ErrorNotice";
import { DashboardIconCapBareReviewSample } from "./DashboardIconCapBareReviewSample";
import { ChatInputAccessoriesReviewSample, ChatUiMessageReviewSample } from "./ChatUiPartsReviewSample";
import { ChatUiReviewSample } from './ChatUiReviewSample';
import { PersistentReportReviewSample } from './PersistentReportReviewSample';
import { PasReportThreadReviewSample } from './PasReportThreadReviewSample';
import { MachineCloseReviewSample, type MachineCloseScene } from './MachineCloseReviewSample';
import { CardQuestionPartsSample, CardQuestionReviewSample, type CardQuestionScene } from './CardQuestionReviewSample';
import { PersistentSessionWeeklyUsageReviewSample } from './PersistentSessionWeeklyUsageReviewSample';
import { ReportTimelineRow } from './ReportTimelineRow';
import type { ReportTimelineRowLine, ReportTimelineRowStatus } from '../../../packages/wire-schema/src/persistent_report';
import { exhaustiveList } from '@shared/exhaustive';
import { CENTRAL_REVIEW_SCENES, ClaudeAccountPoolReviewSample, ClaudeCentralPoolReviewSample, ClaudePoolPasReviewSample, isCentralReviewScene } from './ClaudeAccountPoolReviewSample';
import { GitReposTabReviewSample } from "./GitReposTabReviewSample";
import { FolderContextSummaryReviewSample } from "./FolderContextSummaryReviewSample";
import { AgentLoginSheetReviewSamples, AntigravityBackendReviewSamples, CodingAgentRowReviewSamples, CodingAgentsTabReviewSample, PersistentEmptyStateReviewSamples, PersistentSessionsTabReviewSample, SettingsToolbarReviewSamples } from "./SettingsToolbarReviewSamples";
import { UsageShareRow } from "../components/usage-stats/UsageShareRow";
import "../components/usage-stats/usage-stats.css";

const sections = [
  { id: "board", title: "카드 보드", icon: LayoutDashboard },
  { id: "rows", title: "목록 행", icon: Folder },
  { id: "heads", title: "머리·캡", icon: Layers },
  { id: "bubbles", title: "말풍선", icon: MessageSquare },
  { id: "question", title: "카드 질문 장", icon: MessageSquare },
  { id: "input", title: "입력창", icon: SendHorizontal },
  { id: "controls", title: "선택·설정", icon: SquarePen },
  { id: "surfaces", title: "패널 표면", icon: SquarePen },
];

const reportTimelineSampleStatuses = exhaustiveList<ReportTimelineRowStatus>()([
  "todo", "queued", "running", "awaiting_verification", "review", "blocked", "question",
  "done", "cancelled", "on_hold", "report", "answered", "withdrawn",
]);

const assignedCardPreview = formatAssignedCardContextSnapshot({
  total: 1, omitted: 0, capturedAt: "2026-10-02T01:00:00.000Z",
  cards: [{
    id: "860fe149-ae89-46bd-bb3e-b6115229edba",
    title: "담당 카드 현황 매 턴 주입·외부 변경 알림",
    status: "running",
    latestCommentAt: "2026-10-02T00:55:00.000Z",
    latestReportAt: "2026-10-02T00:40:00.000Z",
  }],
}, createI18n("ko").t, "ko");

function Sample({ name, state, children }: { name: string; state: string; children: ReactNode }) {
  return <div className="v3-components-sample" data-component={name}>
    <p className="v3-components-label">{name} · {state}</p>{children}
  </div>;
}

type UsageShareRowSampleItem = { name: string; value: string; share: number | null };

function UsageShareRowsSample({ rows }: { rows: readonly UsageShareRowSampleItem[] }) {
  return <div className="usage-stats-share-list">
    {rows.map(row => <UsageShareRow key={row.name} {...row} />)}
  </div>;
}

function ExternalSenderSamples({ presentation }: { presentation: "default" | "manuscript" }) {
  const rows: ChatMessage[] = [
    { id: "director", role: "user", treeNodeId: "director", treeNodeType: "user_message", content: "이 내용을 확인해 주세요.", callerInfo: { source: "browser", display_name: "디렉터" } },
    { id: "agent", role: "user", treeNodeId: "agent", treeNodeType: "user_message", content: "조사 결과를 전합니다.", callerInfo: { source: "agent" }, agentInfo: { source: "agent", agent_node: "eiaserinnys", agent_id: "roselin", agent_name: "로젤린" } },
    { id: "link", role: "user", treeNodeId: "link", treeNodeType: "user_message", content: "접속 링크로 요청했습니다.", callerInfo: { source: "external", transport: "access_link", display_name: "외부 작업자" } },
    { id: "webhook", role: "intervention", treeNodeId: "webhook", treeNodeType: "intervention", content: "웹훅에서 추가한 메시지입니다.", callerInfo: { source: "external", transport: "webhook", display_name: "알림 서비스" } },
    { id: "long", role: "user", treeNodeId: "long", treeNodeType: "user_message", content: "긴 이름을 확인합니다.", callerInfo: { source: "external", transport: "access_link", display_name: "가".repeat(80) } },
  ];
  return <div data-testid={`external-sender-${presentation}`} style={{ minWidth: 0 }}>
    {rows.map(msg => msg.role === 'intervention'
      ? <InterventionMessage key={msg.id} msg={msg} presentation={presentation} />
      : <UserMessage key={msg.id} msg={msg} presentation={presentation} />)}
  </div>;
}

// 카드 #1524: 전달 장부 실패 표본. 앞의 두 말풍선만 실패 표시를 켜고 마지막은 대조군이다.
function DeliveryFailureSamples() {
  const failedIds = new Set(["review-delivery-failure-long", "review-delivery-failure-question"]);
  return <div data-testid="review-delivery-failure-samples" style={{ minWidth: 0 }}>
    {reviewDeliveryFailureMessages.map(msg => <div key={msg.id} data-testid={msg.id.replace(/^review-/, "review-sample-")}>
      <UserMessage msg={msg} {...(failedIds.has(msg.id)
        ? { deliveryFailure: { onRetry: () => {}, onRestore: () => {} } }
        : {})} />
    </div>)}
  </div>;
}

export function ComponentsReviewPage() {
  const [title, setTitle] = useState("컴포넌트 검수");
  const [notice, setNotice] = useState("샘플을 눌러 비교합니다. 입력과 버튼은 이 페이지 안에서만 동작합니다.");
  const [starred, setStarred] = useState(false);
  const [documentExpanded, setDocumentExpanded] = useState(false);
  const [documentBody, setDocumentBody] = useState("# 문서 샘플\n\n운영 문서 행과 같은 표시와 여백을 사용합니다.");
  const [inputSampleVersion, setInputSampleVersion] = useState(0);
  const [folder, setFolder] = useState(reviewFolders[0]);
  const [panelOpen, setPanelOpen] = useState(false);
  const [description, setDescription] = useState("폴더 설명을 누르면 기존 편집기가 열립니다.\n\n```\npnpm test\n```\n\n```ts\nconst result = \"a deliberately long first line that should wrap without touching the copy button\";\nconsole.log(result);\n```");
  const [comments, setComments] = useState(reviewDetail.comments ?? []);
  const [expandedFolders, setExpandedFolders] = useState<ReadonlySet<string>>(() => new Set());
  const open = (label: string) => setNotice(`${label} 샘플을 열었습니다.`);
  const folderStar = { starred, pending: false, error: null, toggle: async () => setStarred(value => !value) };
  const send = (request:string) => {
    if (!request.trim()) return;
    setComments(current => [...current, { id: `components-comment-${current.length}`, cardId: reviewCard.id,
      authorKind: "user", authorId: "sample", sessionId: null, kind: "comment", body: request,
      createdAt: new Date().toISOString() }]);
    setNotice("샘플 메시지를 페이지의 말풍선에 추가했습니다.");
  };
  const reset = () => {
    setStarred(false); setDocumentExpanded(false); setInputSampleVersion(value=>value+1);
    setFolder(reviewFolders[0]); setComments([]); setNotice("샘플 상태를 초기화했습니다.");
  };
  const folderProps = {
    sessions: [reviewSession], nodeConnectivity: { ready: true, connectedNodeIds: new Set(["eiaserinnys"]) },
    folderStar, onComplete: async () => open("폴더 완료"),
    onMoveToParent: () => open("상위 폴더 이동"),
  };

  const sampleParams = new URLSearchParams(window.location.search);
  if (sampleParams.get('sample') === 'system-card-now') return <div className="v3-detail-pane v3-detail-pane--inline"><CardBoardSamples systemNow /></div>;
  if (sampleParams.get('sample') === 'git-repos') return <div className="v3-detail-pane v3-detail-pane--inline"><GitReposTabReviewSample scene={sampleParams.get('scene')} delayMs={Number(sampleParams.get('delay') ?? 0)} /></div>;
  if (sampleParams.get('sample') === 'mcp') return <McpReviewSample />;
  if (sampleParams.get('sample') === 'session-files-folder') return <SessionFilesFolderReviewSample/>;
  if (sampleParams.get('sample') === 'runtime-loading') return <RuntimeLoadingReviewSample />;
  if (sampleParams.get('sample') === 'external-sender') return <div className="v3-detail-pane v3-detail-pane--inline"><ExternalSenderSamples presentation={sampleParams.get('presentation') === 'manuscript' ? 'manuscript' : 'default'} /></div>;
  if (sampleParams.get('sample') === 'delivery-failure') return <div className="v3-detail-pane v3-detail-pane--inline"><DeliveryFailureSamples /></div>;
  if (sampleParams.get('sample') === 'weekly-usage') return <div className="v3-detail-pane v3-detail-pane--inline">
    <p className="v3-components-label">PersistentSessionWeeklyUsage</p>
    <PersistentSessionWeeklyUsageReviewSample />
  </div>;
  if (sampleParams.get('sample') === 'claude-accounts') return <div className="v3-detail-pane v3-detail-pane--inline" data-testid="claude-accounts-review">
    <p className="v3-components-label">NodeProvidersPanel · 실제 노드 패널 · 가짜 API</p>
    <ClaudeAccountPoolReviewSample
      state={sampleParams.get('state') as 'pool' | 'legacy' | 'codex' | 'none' | null}
      loading={sampleParams.get('loading') === '1'}
    />
  </div>;
  if (sampleParams.get('sample') === 'claude-central') {
    const requested = sampleParams.get('scene');
    return <div className="v3-detail-pane v3-detail-pane--inline" data-testid="claude-central-review">
      <p className="v3-components-label">NodePanel · 중앙 풀 카드 · 노드 받기 스위치 · 가짜 API</p>
      <ClaudeCentralPoolReviewSample scene={isCentralReviewScene(requested) ? requested : CENTRAL_REVIEW_SCENES[1]} />
    </div>;
  }
  if (sampleParams.get('sample') === 'claude-pas') return <div className="v3-detail-pane v3-detail-pane--inline" data-testid="claude-pas-review">
    <p className="v3-components-label">PersistentSessionWeeklyUsage · Claude 계정 풀 · 가짜 요약</p>
    <ClaudePoolPasReviewSample availableCount={Number(sampleParams.get('count') ?? 2)} />
  </div>;
  if (sampleParams.get('sample') === 'machine-close') return <div className="v3-detail-pane v3-detail-pane--inline">
    <MachineCloseReviewSample scene={(sampleParams.get('scene') ?? 'deck') as MachineCloseScene} state={sampleParams.get('state') ?? 'normal'} />
  </div>;
  if (sampleParams.get('sample') === 'pas-report-thread') return <PasReportThreadReviewSample defaultOpen empty={sampleParams.get('empty') === '1'} />;
  if (sampleParams.get('sample') === 'pas-card') return <div className="v3-detail-pane v3-detail-pane--inline"><p className="v3-components-label">PAS 카드 펼친 장</p><PersistentReportReviewSample cardPreview bubble before={sampleParams.get('before') === '1'} /></div>;
  if (sampleParams.get('sample') === 'card-question') {
    const scenes: CardQuestionScene[] = ['ga', 'na', 'da', 'ra', 'legacy'];
    const requested = sampleParams.get('scene') as CardQuestionScene | null;
    return <div className="v3-detail-pane v3-detail-pane--inline" data-testid="card-question-review">
      <p className="v3-components-label">카드 질문 장 · {requested ?? 'ga'} · {sampleParams.get('surface') === 'card' ? '카드 상세' : 'PAS 판'}</p>
      <CardQuestionReviewSample scene={requested && scenes.includes(requested) ? requested : 'ga'}
        surface={sampleParams.get('surface') === 'card' ? 'card' : 'pas'}
        bubble={sampleParams.get('bubble') !== '0'} narrow={sampleParams.get('narrow') === '1'} />
    </div>;
  }
  const completionState = sampleParams.get('state');
  if (sampleParams.get('sample') === 'pas-completion' && ['review', 'blocked', 'undo', 'undo-only'].includes(completionState ?? '')) {
    return <div className="v3-detail-pane v3-detail-pane--inline"><p className="v3-components-label">PAS 완료·되돌리기 · {completionState}</p>
      <PersistentReportReviewSample completionScenario={completionState as 'review' | 'blocked' | 'undo' | 'undo-only'} bubble={sampleParams.get('bubble') === '1'} /></div>;
  }
  return <SessionMenuProvider sessions={[reviewSession]}
    onRename={async()=>open("세션 이름 변경")} onDelete={async()=>open("세션 삭제")}
    onMove={async(_id,target)=>open(`폴더 이동 · ${target.page.title}`)} onCreated={()=>open("세션 승계")}>
    <article className="v3-detail-pane v3-detail-pane--inline" data-testid="components-review">
    <FolderPanelHeader title={title} onRename={async next => setTitle(next)} inline
      backLabel="대시보드로 돌아가기" onBack={() => window.location.assign("/")} actions={
        <DashboardIconCap label="샘플 상태 초기화" onClick={reset}><RotateCcw className="h-4 w-4" /></DashboardIconCap>
      }/>
    <div className="v3-detail-scroll">
      <div className="v3-task-detail-layout">
        <nav className="v3-task-section-nav" aria-label="검수 섹션">
          {sections.map(({ id, title: label, icon: Icon }) => <button key={id} type="button" className="v3-task-section-anchor"
            onClick={() => document.getElementById(`components-${id}`)?.scrollIntoView({ block: "start" })}>
            <Icon className="h-4 w-4" /><span>{label}</span>
          </button>)}
        </nav>
        <div className="v3-task-detail-content">
          <Button variant="link" render={<a href="/dialogues"/>}>다이얼로그 비교</Button>
          <p role="status" className="v3-components-label">{notice}</p>
          <section id="components-board" className="v3-detail-section">
            <Sample name="MobilePlannerTabs" state="360px"><MobilePlannerTabsReviewSample/></Sample>
            <p className="v3-components-label">CardWorkspace / CardDetailPane · 확인 항목·커멘트·세션·노트 탭 · 짧은·긴 대화 · 하단 입력창</p>
            <CardBoardSamples/>
            <Sample name="CardNowPanel / CardCheckItems / CardNotes" state="실제 항목 상태 · 확인함 묶음 · 상황판 이력 · 노트 접기">
              <CardCheckItemsSamples/>
            </Sample>
            <Sample name="CardEvidenceStrip / CardTimelineDelegateMeta" state="작업 이력 · 증거 띠 · 확인됨 묶음 · 위임 이정표"><CardEvidenceSamples/></Sample>
            <Sample name="CardDecideBar / CardCommentInput" state="검수 대기 · 실행 중 · 세션 재개 필요 · 그 밖 · 질문 · 부탁 · 미루기 메뉴 · 미뤄 둠 · 되돌리기 줄 · 펼친 입력창"><CardDecideSamples/></Sample>
            <Sample name="CardRail / CardRailDrawer" state="4묶음 · 안 읽음 · 미뤄 둠 · 보류 · 서랍 단추와 서랍"><CardRailSamples/></Sample>
          </section>
          <section id="components-rows" className="v3-detail-section">
            <div className="v3-detail-section-head"><h3>목록 행</h3></div>
            <div className="v3-components-samples">
              <Sample name="UsageShareRow" state="혼합 목록 비중 칸 유지">
                <div className="config-dialog usage-stats-review-sample" data-testid="usage-share-row-review-samples">
                  <UsageShareRowsSample rows={[
                    { name: "시스템 프롬프트", value: "12", share: 0.6 },
                    { name: "하네스 내부 입력", value: "미기록", share: null },
                  ]} />
                </div>
              </Sample>
              <Sample name="RichSessionRow / RunRowFrame" state="기본 · 행 클릭 · 포커스">
                <div className="v3-run-list"><RichSessionRow session={reviewSession} onOpen={() => open("세션")}/></div>
              </Sample>
              <Sample name="RichSessionRow / RunRowFrame" state="Antigravity · backend 이름">
                <div className="v3-run-list"><RichSessionRow session={{ ...reviewSession, agentSessionId: "components-antigravity", backend: "antigravity", modelLabel: undefined }} onOpen={() => open("Antigravity 세션")}/></div>
              </Sample>
              <Sample name="RichSessionRow" state="small · 긴 한국어 제목">
                <div className="v3-run-list"><RichSessionRow size="small" session={{ ...reviewSession, agentSessionId: "components-small", displayName: reviewTitle }} onOpen={() => open("small 세션")}/></div>
              </Sample>
              <Sample name="RichSessionRow" state="긴 오프라인 상태 · 미리보기 유무">
                <div className="v3-run-list">{(["default", "small"] as const).map(size => <RichSessionRow key={size} size={size}
                  nodeOffline session={{ ...reviewSession, agentSessionId: `components-offline-${size}`, displayName: reviewTitle }}
                  onOpen={() => open("오프라인 세션")}/>)}</div>
              </Sample>
              <Sample name="RichSessionRow / RunRowFrame" state="운영 패널 폭 · 소속 · 긴 제목과 본문 · 오른쪽 상태와 시간">
                <div className="v3-run-list" style={{ width: "100%", maxWidth: V3_SESSION_PANEL_DEFAULT_WIDTH_PX }} data-testid="session-row-operating-sample">
                  <RichSessionRow session={{ ...reviewSession, displayName: reviewTitle }} affiliation={reviewTitle} preview={reviewTitle} onOpen={() => open("운영 폭 세션")}/>
                </div>
              </Sample>
              <Sample name="CardRowView / RunRowFrame" state="기본 · 여러 항목 · 긴 한국어 제목">
                <div className="v3-run-list">{[reviewCard.title, reviewTitle].map((label, index) => <CardRowView key={label}
                  card={{ ...reviewCard, ...(index===0?{items:reviewCardItems,now:reviewNow}:{}), id: `components-card-${index}`, title: label }} assignee={reviewSession} detail={reviewDetail} onOpen={() => open("카드")}/>)}</div>
              </Sample>
              <Sample name="작업 목록" state="예시"><PersistentSessionTaskListReviewSample/></Sample>
              <Sample name="CardRowView / RunRowFrame actions" state="같은 내용 · 막힘 / 검수 · 미리보기 유무 · small 캡">
                {(["blocked", "review"] as const).map(status => <CardRowView key={status}
                  card={{...reviewCard, status, title: "상태별 같은 카드", request: "같은 미리보기", id: `compare-${status}`}}
                  assignee={reviewSession} onOpen={() => open("카드 비교")}
                  completion={{pending:false,onComplete:()=>open("완료 비교")}}/>)}
                <CardRowView card={{...reviewCard, title: "상태별 같은 카드", request: "", id: "compare-no-preview"}}
                  assignee={reviewSession} onOpen={() => open("카드 비교")}/>
              </Sample>
              <Sample name="PostItCardView / PostItGrid" state="채팅 글자 비율 · 상태/색상 메뉴 표면 · 사유 입력 · 질문 · 로컬 샘플">
                <PostItCardSamples onOpen={open}/>
              </Sample>
              <Sample name="선행 카드" state="대기·취소·상세·시작 확인"><CardDependencySamples/></Sample>
              <Sample name="PostItCardView / PostItGrid readonly" state="승인된 iframe 5그룹 · 태그 없음 · 비대화형 카드 · 필터와 새로고침">
                <ReadOnlyCardListSample/>
              </Sample>
              <Sample name="PlannerFolderCardView" state="하위 폴더 · 관리 캡">
                <div className="v3-task-list"><PlannerFolderCardView {...folderProps} task={reviewFolder("폴더 카드 기본", "components-folder-card")}
                  onOpen={() => open("폴더")} onRename={() => open("폴더 관리")} onArchive={() => open("폴더 보관")}/></div>
              </Sample>
              <Sample name="PlannerFolderCardView" state="상위 폴더 · 긴 한국어 제목">
                <div className="v3-task-list"><PlannerFolderCardView {...folderProps} navigationLabel="상위 폴더"
                  sessions={[]} task={{ ...reviewFolder(reviewTitle, "components-parent"), assignee: "담당 미지정" }} onOpen={() => open("상위 폴더")}/></div>
              </Sample>
              <Sample name="InlineMarkdownCard" state="문서 행 · 펼치기 · 본문 편집">
                <div className="v3-inline-board-list"><InlineMarkdownCard title={reviewTitle} expanded={documentExpanded}
                  onToggle={() => setDocumentExpanded(value => !value)} onRename={() => open("문서 이름 수정")}>
                  {documentExpanded ? <div className="v3-inline-markdown"><FolderDescriptionPanel variant="inline" markdown={documentBody}
                    ariaLabel="검수 문서" onSave={async body => setDocumentBody(body)}/></div> : null}
                </InlineMarkdownCard></div>
              </Sample>
            </div>
          </section>
          <section id="components-heads" className="v3-detail-section">
            <div className="v3-components-samples">
            <Sample name="SessionFilesPanel" state="두 구역 · diff · 세션 기록 · 두 탭 · 삭제된 폴더 · 기록 없음 · 잘림 · 로딩 · 실패">
              <div className="v3-components-panel-pair v3-session-files-review-grid">{(["ready", "loading", "offline", "not-git", "error", "long"] as const).map(scene => {
                const data = scene === "loading" || scene === "error" ? null : {
                  ...reviewSessionFiles,
                  node: { ...reviewSessionFiles.node, status: scene === "offline" ? "offline" as const : "ok" as const },
                  snapshot: reviewSessionFiles.snapshot && { ...reviewSessionFiles.snapshot, state: scene === "not-git" ? "not_git" as const : "ready" as const, ...(scene === "not-git" ? { branch: null, upstream: null, ahead: 0, behind: 0 } : {}) },
                  files: scene === "not-git" ? [] : scene === "long" ? [{ ...reviewSessionFiles.files[2], path: "아주-긴-폴더-이름/매우-긴-파일-이름을-좁은-화면에서도-확인하는-예제.ts" }] : reviewSessionFiles.files,
                };
                return <section key={scene} className="v3-detail-pane v3-session-files-pane border border-glass-border glass-strong glass-chrome lg-rim" data-session-files-scene={scene}><SessionFilesPanel sessionId="components-session" data={data} loading={scene === "loading"} error={scene === "error"} onRefresh={() => {}} onClose={() => {}}/></section>;
              })}<SessionFilesDiffReviewSample/></div>
            </Sample>
            <Sample name="FolderPanelHeader / SessionPanelHeader" state="운영 머리와 첫 본문 · 긴 제목 · 모델 · 상태 · 스토리">
              <div className="v3-components-panel-pair" data-testid="components-panel-headers">
                <article className="v3-detail-pane">
                  <FolderPanelHeader title={reviewTitle} onRename={async () => open("폴더 이름")}
                    backLabel="샘플 뒤로" onBack={() => open("뒤로")}
                    status={{value:"in_progress",icon:"○",label:"Open"}} actions={<>
                      <DashboardIconCap label="샘플 폴더 별표" onClick={() => setStarred(value => !value)}><Star className="h-4 w-4"/></DashboardIconCap>
                      <DashboardIconCap label="샘플 폴더 보드" onClick={() => open("보드")}><LayoutDashboard className="h-4 w-4"/></DashboardIconCap>
                      <DashboardIconCap label="샘플 폴더 메뉴" onClick={() => open("메뉴")}><MoreHorizontal className="h-4 w-4"/></DashboardIconCap>
                    </>}/>
                  <div className="v3-detail-scroll"><div className="v3-task-detail-content"><section className="v3-detail-section">
                    <div className="v3-detail-section-head"><h3>정보</h3></div>
                    <FolderDescriptionPanel markdown={description} onSave={async body => setDescription(body)}/>
                  </section></div></div>
                </article>
                <section className="v3-chat-pane">
                  <SessionPanelHeader session={{...reviewSession,displayName:reviewTitle,modelLabel:"Claude Opus",modelPreset:"qa-opus",backend:"claude"}}
                    streamActive connectionStatus="connected" reconnect={() => open("다시 연결")} filesOpen={false} onToggleFiles={() => open("파일")} onClose={() => open("닫기")}/>
                  <div className="v3-chat-content"><AssistantMessage portraitUrl="/system-portrait.png"
                    msg={{id:"header-first-message",role:"assistant",treeNodeId:"header-first-message",treeNodeType:"text",content:"머리 아래 첫 채팅입니다. 구분선 양쪽 여백을 함께 확인합니다."}}/></div>
                </section>
              </div>
            </Sample>
            <Sample name="섹션 머리" state="실제 다음 항목 · small 캡">
            <div>
            <div className="v3-detail-section-head"><h3>섹션 머리와 캡</h3><span className="v3-spacer"/>
              <DashboardIconCap size="small" label="샘플 항목 추가" onClick={() => open("항목 추가")}><Plus className="h-4 w-4"/></DashboardIconCap>
            </div>
            <div className="v3-run-list"><RichSessionRow size="small" session={reviewSession} onOpen={() => open("섹션 항목")}/></div>
            </div></Sample>
            <Sample name="DashboardIconCap" state="기본 · 선택 · 포커스">
              <div className="v3-folder-header-actions">
                <DashboardIconCap label="샘플 별표" aria-pressed={starred} onClick={() => setStarred(value => !value)}>
                  <Star className="h-4 w-4" fill={starred ? "currentColor" : "none"}/>
                </DashboardIconCap>
                <DashboardIconCap label="비활성 샘플" disabled><Plus className="h-4 w-4"/></DashboardIconCap>
              </div>
            </Sample>
            </div>
          </section>
          <section id="components-bubbles" className="v3-detail-section">
            <div className="v3-detail-section-head"><h3>말풍선과 첨부</h3></div>
            <Sample name="외부 발신자" state="기본과 원고"><ExternalSenderSamples presentation="default" /><ExternalSenderSamples presentation="manuscript" /></Sample>
            <Sample name="전달 실패 말풍선" state="긴 문장 · ??? · 전달됨"><DeliveryFailureSamples /></Sample>
            <Sample name="PAS 카드 펼친 장" state="카드와 질문"><PersistentReportReviewSample cardPreview bubble /></Sample>
            <Sample name="PAS 카드 완료" state="검수 대기 · 완료 버튼"><PersistentReportReviewSample completionScenario="review" bubble /></Sample>
            <Sample name="PAS 막힘 카드" state="확인했어 유지"><PersistentReportReviewSample completionScenario="blocked" bubble /></Sample>
            <Sample name="PAS 완료 되돌리기" state="완료 후 되돌리기 줄"><PersistentReportReviewSample completionScenario="undo" bubble /></Sample>
            <Sample name="PAS 결재형 보고 창" state="긴 제목 · 질문 · 검수 · 막힘 · 진행 중 · 미뤄 둠"><PasReportThreadReviewSample /></Sample>
            <Sample name="PAS 결재형 보고 창" state="빈 판"><PasReportThreadReviewSample empty /></Sample>
            <Sample name="PAS 완료 되돌리기" state="마지막 장 완료 · 되돌리기 줄만"><PersistentReportReviewSample completionScenario="undo-only" bubble /></Sample>
            <Sample name="PersistentReportDeck" state="기계 확인으로 끝남 · 볼 것"><MachineCloseReviewSample state="marks" /></Sample>
            <Sample name="CardCheckItems" state="기계 · 눈 · 취향 등급과 판정 칩"><MachineCloseReviewSample scene="items" state="mixed" /></Sample>
            <Sample name="PersistentReportDeck" state="PAS 보고 · 넘김 · 답 · 확인했어"><PersistentReportReviewSample /></Sample>
            <Sample name="PersistentReportDeck" state="PAS 말풍선 · 1440"><PersistentReportReviewSample bubble /></Sample>
            <Sample name="CardTimeline / UserMessage / AssistantMessage" state="보고 · 이미지 확대 · 첨부 열기">
              <CardTimeline card={reviewCard} detail={{ ...reviewDetail, comments }} portraitUrl="/system-portrait.png" userPortraitUrl={null}
                onAnswer={() => open("질문 응답")} pending={false}/>
            </Sample>
            <Sample name="AssistantMessage contentLayout" state="일반 · structured · PAS">
              <ChatUiMessageReviewSample />
            </Sample>
            <Sample name="ChatUiMessage · 일반" state="첫 조각 · 글 대체 · 실제 발행본">
              <ChatUiReviewSample presentation="default" />
            </Sample>
            <Sample name="ChatUiMessage · PAS" state="첫 조각 · 글 대체 · 실제 발행본">
              <ChatUiReviewSample presentation="manuscript" />
            </Sample>
            <Sample name="SystemMessage / CollapsibleCaption / LabeledDivider" state="기존 요약 · 접힘/펼침 · 말줄임 · 가운데 라벨">
              <div data-testid="caption-comparison">
                <UserMessage msg={{id:"assigned-card-input",role:"user",treeNodeId:"assigned-card-input",treeNodeType:"user_message",content:"외부 카드 알림을 확인해줘"}}/>
                <SystemMessage msg={{id:"assigned-card-preview",role:"system",treeNodeId:"assigned-card-preview",treeNodeType:"assigned_card_context",content:assignedCardPreview}}/>
                <AssistantMessage msg={{id:"caption-sample-answer",role:"assistant",treeNodeId:"caption-sample-answer",treeNodeType:"assistant_message",content:"구현을 맡겼습니다. 다른 작업 결과를 기다립니다."}}/>
                <SystemMessage msg={{id:"caption-sample-summary",role:"system",treeNodeId:"caption-sample-summary",treeNodeType:"turn_summary",content:"기존 요약: 다른 작업 결과를 기다립니다."}}/>
                <PersistentChatDisplayReviewSample />
                <PersistentManuscriptChatReviewSample />
                <PersistentTurnEndCaptionsReviewSample />
                <PersistentAgentMessageGroupReviewSample />
                <Sample name="Manuscript activity" state="도구·생각 구간 · 접힘/펼침 · 상태 · 생각 중"><ManuscriptActivityReviewSample /></Sample>
                <LabeledDivider label="다음 대화" />
                <LabeledDivider label="매우 긴 구분선 라벨이 좁은 화면에서 어떻게 보이는지 확인합니다" />
              </div>
            </Sample>
            <Sample name="ReportTimelineRow" state="13개 상태 · 카드 연결/없음 · content/avatar inset · 긴 글">
              <div>
                {reportTimelineSampleStatuses.map((status) => {
                  const line: ReportTimelineRowLine = {
                    line_key: `review-${status}`, status, title: "카드 상태가 갱신되었습니다.", detail: "상황판 또는 질문이 한 줄로 표시됩니다.",
                    card_id: "review-card-812", card_number: 812,
                  };
                  return <ReportTimelineRow key={status} line={line} alignmentInset="content" />;
                })}
                <ReportTimelineRow line={{
                  line_key: "cardless-report", status: "report", title: "보고 카드가 없는 시스템 줄", detail: "카드 번호 없음",
                  card_id: null, card_number: null,
                }} alignmentInset="content" />
                <ReportTimelineRow line={{
                  line_key: "long-report", status: "question", title: "제목이 좁은 화면에서 한 줄로 말줄임되어야 하는 긴 카드 제목".repeat(3),
                  detail: "상황판과 질문의 긴 세부 내용이 좁은 화면에서 한 줄로 말줄임되어야 합니다.".repeat(3),
                  card_id: "review-card-long", card_number: 813,
                }} alignmentInset="avatar" />
              </div>
            </Sample>
            <Sample name="CollapsibleCaption / align=start" state="기본 접힘 · 펼침 · 후보 없음 · 긴 줄 말줄임">
              <div className="space-y-2">
                <CollapsibleCaption title="Jev 후보 3">
                  <>
                    <div className="min-w-0 truncate text-xs text-muted-foreground">T38 · 요약 한 줄 · 3/3</div>
                    <div className="min-w-0 truncate text-xs text-muted-foreground">#412 · 카드 한 줄 · 2/3</div>
                    <div className="min-w-0 truncate text-xs text-muted-foreground">세션 제목 · 한 줄 · 2/3</div>
                  </>
                </CollapsibleCaption>
                <CollapsibleCaption initiallyCollapsed={false} title="Jev 후보 3">
                  <div className="min-w-0 truncate text-xs text-muted-foreground">T38 · 요약 한 줄 · 3/3</div>
                </CollapsibleCaption>
                <CollapsibleCaption initiallyCollapsed={false} title="Jev 후보 0">
                  <div className="min-w-0 truncate text-xs text-muted-foreground">2점 이상인 후보가 없습니다.</div>
                </CollapsibleCaption>
                <CollapsibleCaption initiallyCollapsed={false} title="Jev 후보 제목이 좁은 화면에서 말줄임되는 긴 제목 샘플">
                  <div className="min-w-0 truncate text-xs text-muted-foreground">T38 · 제목과 본문이 좁은 화면에서도 한 줄로 말줄임되는 후보 내용 샘플 · 3/3</div>
                </CollapsibleCaption>
              </div>
            </Sample>
            <Sample name="CollapsibleCaption / align=end" state="사용자 말풍선 방향 · 접힘 · 펼침 · 긴 줄 말줄임">
              <div className="space-y-2">
                <CollapsibleCaption title="Jev 후보 1" align="end">
                  <div className="min-w-0 truncate text-xs text-muted-foreground">#413 · 좁은 화면에서 한 줄 말줄임을 확인하기 위한 매우 긴 Jev 후보 설명 문장입니다 · 3/3</div>
                </CollapsibleCaption>
                <CollapsibleCaption title="Jev 후보 1 · 펼침" align="end" initiallyCollapsed={false}>
                  <div className="min-w-0 truncate text-xs text-muted-foreground">#413 · 좁은 화면에서 한 줄 말줄임을 확인하기 위한 매우 긴 Jev 후보 설명 문장입니다 · 3/3</div>
                </CollapsibleCaption>
              </div>
            </Sample>
          </section>
          <section id="components-question" className="v3-detail-section">
            <div className="v3-detail-section-head"><h3>카드 질문 장</h3></div>
            <div className="v3-components-samples">
            <Sample name="CardQuestionBlock / choice 단추 · InputRequestOptionContent" state="새 질문 · 권함 · 볼 것 · 글타래 · 기다림 · 받은 답 · 카드 부탁 했어"><CardQuestionPartsSample/></Sample>
            <Sample name="PAS 질문 장" state="접힘 → 펼침 · 선택 답 · 다르게 답하기 · 되묻기"><CardQuestionReviewSample scene="ga" surface="pas" bubble/></Sample>
            <Sample name="PAS 질문 장" state="받은 답 · 덧붙이기 · 대상 줄"><CardQuestionReviewSample scene="na" surface="pas" bubble/></Sample>
            <Sample name="PAS 질문 장" state="고친 질문 · 답을 기다리는 중"><CardQuestionReviewSample scene="da" surface="pas" bubble/></Sample>
            <Sample name="PAS 질문 장" state="카드 부탁 · 했어"><CardQuestionReviewSample scene="ra" surface="pas" bubble/></Sample>
            <Sample name="PAS 질문 장" state="옛 질문 원문 전체"><CardQuestionReviewSample scene="legacy" surface="pas" bubble/></Sample>
            <Sample name="카드 상세 질문 장" state="가 새 선택 질문 · 볼 것 · 권함"><CardQuestionReviewSample scene="ga" surface="card"/></Sample>
            <Sample name="카드 상세 질문 장" state="나 받은 답 · 덧붙이기 대상 줄"><CardQuestionReviewSample scene="na" surface="card"/></Sample>
            <Sample name="카드 상세 질문 장" state="바 고친 질문 · 글타래 · 기다림"><CardQuestionReviewSample scene="da" surface="card"/></Sample>
            <Sample name="카드 상세 질문 장" state="라 카드 부탁 · 했어 · 되묻기"><CardQuestionReviewSample scene="ra" surface="card"/></Sample>
            <Sample name="카드 상세 질문 장" state="마 옛 질문 원문 전체"><CardQuestionReviewSample scene="legacy" surface="card"/></Sample>
            </div>
          </section>
          <section id="components-input" className="v3-detail-section">
            <div className="v3-detail-section-head"><h3>입력창</h3></div>
            <Sample name="공통 세션 메뉴 / FolderMoveDialog / SessionSuccessionModal" state="운영 행·헤더 우클릭 · 기존 폴더 선택기 · 승계 · 비활성 사유">
              <SessionMenuReviewSample/>
            </Sample>
            <Sample name="CardCreateDialog / AgentNodeAssignmentFields / SessionAttachmentFields" state="운영 폼 · 폴더·실행 대상·첨부 · 로컬 검수 저장"><CardCreateSample/></Sample>
          <Sample name="CardHandoffView / CardComposer / ChatInputComposer / ChatInputEditor" state="선택행 위 · 한 줄 → 여러 줄 · 전송 · 로컬 첨부">
              <CardHandoffSample key={inputSampleVersion} onSend={send}/>
            </Sample>
            <Sample name="ChatInputAccessories" state="첨부 있음/없음 · 긴 파일명 · 되돌리기와 전송">
              <ChatInputAccessoriesReviewSample />
            </Sample>
          </section>
          <section id="components-controls" className="v3-detail-section">
            <div className="v3-detail-section-head"><h3>선택과 설정</h3></div>
            <div className="v3-components-samples">
            <Sample name="DashboardIconCap" state="bare · 44/small 32 · hover/pressed/포커스/비활성"><DashboardIconCapBareReviewSample/></Sample>
            <Sample name="ProjectNavigationTree / FolderPicker" state="같은 폴더 이름 영역 · 로컬 선택">
              <div className="v3-nav-list"><ProjectNavigationTree folders={reviewFolders} selectedFolderId={folder.id}
                isExpanded={id => expandedFolders.has(id)} onToggleExpanded={id => setExpandedFolders(current => {
                  const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next;
                })} onSelect={setFolder} onContextMenu={() => open("폴더 메뉴")} onReorder={async () => open("폴더 순서")}/></div>
            </Sample>
            <ComponentsReviewControls/>
            <Sample name="FolderContextSummary / ContextSourceMark" state="직접 정한 값 · 물려받은 값과 출처 · 빈 폴더"><FolderContextSummaryReviewSample onOpenSettings={() => open("폴더 설정")}/></Sample>
            <Sample name="PersistentSessionDetails / PersistentSessionMonitoring" state="계정과 모델 · 표시와 모션 · 다른 노드의 기본 모델 · 추론 강도 없는 모델 · 판단 있음/없음 · 값 있음 · 기록 없음 · 불러오는 중 · 조회 실패"><PersistentSessionSettingsReviewSample/></Sample>
            <Sample name="MCP 아이콘과 값 단위" state="타일 · 고르기 · 서버 아이콘 줄 · 참조"><McpReviewSample /></Sample>
            <Sample name="GuideParts 배지와 연결 칩" state="오류 · 경고 · 정보 · 보고에 없음 · 연결 칩 말줄임과 +N · 초상 없는 프로필 · 실린 방식"><GuideBadgesReviewSample/></Sample>
            <Sample name="ProfileOverviewMatrix (한눈에)" state="프로필 18칸 · 조건부 줄 · 오류 열 · 눕힌 열 머리 · 가로 스크롤과 붙은 줄 이름"><GuideMatrixReviewSample/></Sample>
            <Sample name="SettingsListDetail fill · titleBadge · inlineActions" state="두 칸 따로 스크롤 · 제목 줄 배지 · 긴 제목과 설명 · 제목 줄 오른쪽 동작"><SettingsListDetailVariantsReviewSample/></Sample>
            <Sample name="PersistentSessionWeeklyUsage" state="1101px 이상 · 노드 3/2/0개 게이지 · 노드 이동 · 대기 · 조회 실패 · 갱신 지연"><PersistentSessionWeeklyUsageReviewSample/></Sample>
            <Sample name="NodeProvidersPanel / ClaudeAuthLoginSheet" state="공급자 중립 행 · 계정 풀 접힘/펼침 · 미설정 · 조회 오류 · 수집 지연 · 새로 고침"><ClaudeAccountPoolReviewSample/></Sample>
            <Sample name="V3GlobalToolbar" state="PAS 창 툴바와 기존 대시보드 툴바 · atom 단추 있음/없음"><SettingsToolbarReviewSamples/></Sample>
            <Sample name="NodeProvidersPanel · 코딩 에이전트 행" state="연결 안 됨(연결) · 연결됨(다시 연결) · 단추 없음(login_supported 거짓)"><CodingAgentRowReviewSamples/></Sample>
            <Sample name="AgentLoginSheet" state="Codex 주소와 코드 · Antigravity 코드 입력칸 · 확인 중 · 연결됨 · 실패(device_code_disabled, invalid_code)"><AgentLoginSheetReviewSamples/></Sample>
            <Sample name="AntigravityBackendRow / AntigravityConsentDialog" state="꺼짐 · 켜짐 · 확인 대화상자 · 저장 실패"><AntigravityBackendReviewSamples/></Sample>
            <Sample name="CodingAgentsTab" state="맨 위 Antigravity 줄 · 노드 하나를 고른 채 열림 · 공급자 행"><CodingAgentsTabReviewSample/></Sample>
            <Sample name="GitReposTab" state="준비 · 미설정과 키 없음 · 공개키 파일 없음 · 폴더 미설정과 없음 · 로딩 · 읽기 실패 · 노드 끊김과 구버전 · 가져오는 중과 실패 · 연결 확인 성공과 실패 · 최악 데이터"><GitReposTabReviewSample/></Sample>
            <Sample name="PersistentSessionEmptyState" state="만들기 단추 · 연결 필요(관리자/아님) · 만드는 중 · 실패와 다시 시도"><PersistentEmptyStateReviewSamples/></Sample>
            <Sample name="PersistentSessionsTab 상세" state="지속 지시 · 계정과 모델 · 표시와 모션 · 기록 · 세션 스토리"><PersistentSessionsTabReviewSample/></Sample>
            <Sample name="NodePanel · 중앙 풀 / 중앙 풀 받기" state="중앙 빈 상태 · 계정 셋 · 로그인 · 목록 로딩/실패 · 받기 켬/끔/대기/실패">
              <div className="space-y-3">
                {CENTRAL_REVIEW_SCENES.map((scene) => <div key={scene} data-review-scene={scene}>
                  <p className="v3-components-label">{scene}</p>
                  <ClaudeCentralPoolReviewSample scene={scene} />
                </div>)}
              </div>
            </Sample>
            <Sample name="PersistentSessionInstructions" state="빈 목록 · 항목 여럿 · 편집 중 · 상한 안내"><PersistentSessionInstructionsReviewSample/></Sample>
            <Sample name="PersistentSessionPortraitToggle" state="표시 · 숨김"><PersistentSessionPortraitToggleReviewSample/></Sample>
            <Sample name="CardOrchestrationSettingsForm / Input / Button" state="실제 설정 폼 · 모델 순서 · 저장 · 로컬 샘플"><CardOrchestrationSettingsSample/></Sample>
            <Sample name="PersistentDefaultsSettingsForm" state="카탈로그 · 저장된 설정 · 충돌"><PersistentDefaultsSettingsReviewSample/></Sample>
            <Sample name="SummarySettingsForm" state="기본 꺼짐 · 운영 순서 · 충돌 · 서버 거절"><SummarySettingsReviewSample/></Sample>
            </div>
          </section>
          <section id="components-surfaces" className="v3-detail-section">
            <div className="v3-detail-section-head"><h3>패널 표면</h3><span className="v3-spacer"/>
              <DashboardIconCap size="small" label="샘플 패널 열기" onClick={() => setPanelOpen(true)}><Layers className="h-4 w-4"/></DashboardIconCap>
            </div>
            <div className="v3-components-samples">
            <Sample name="FrameLoading / FrameNotice" state="높이 고정 패널 · 대화상자 본문 · 좁은 폭 · 포털 대화상자 · 실패 안내 자리"><FrameLoadingReviewSample/></Sample>
            <Sample name="V3ErrorNotice" state="불러오기 실패 · 기술 상세 · 대화상자 실패">
              <V3ErrorNotice message="카드를 불러오지 못했습니다." detail="카드 요청 실패 (503)" onRetry={() => open("다시 불러오기")}/>
              <V3ErrorNotice message="저장하지 못했습니다." detail="연결이 끊어졌습니다."/>
            </Sample>
            <Sample name="SwayCharacter" state="원본 WebGL · 정지 이미지 · 표시 끔"><SwayCharacterReviewSample/></Sample>
            <Sample name="PersistentSessionScreen" state="운영 전화면 · 우하단 사용량 · 작업 목록 동시 펼침 · 실제 PAS 대화"><PersistentSessionScreenReviewSample/></Sample>
            <Sample name="FolderDescriptionPanel / DialogPopup" state="폴더 설명 · 대화상자">
              <FolderDescriptionPanel markdown={description} onSave={async body => { setDescription(body); open("설명 저장"); }}/>
              <Dialog open={panelOpen} onOpenChange={setPanelOpen}><DialogPopup>
                <DialogHeader><DialogTitle>패널 표면 샘플</DialogTitle></DialogHeader>
                <DialogPanel><FolderDescriptionPanel markdown={documentBody} onSave={async body => { setDocumentBody(body); open("패널 저장"); }}/></DialogPanel>
              </DialogPopup></Dialog>
            </Sample>
            {(["compact", "daily"] as const).map(variant => <Sample key={variant} name="FolderDescriptionPanel" state={`${variant} · 동일 편집 표면`}>
              <FolderDescriptionPanel variant={variant} markdown={description} ariaLabel={`${variant} 설명`}
                onSave={async body => setDescription(body)}/>
            </Sample>)}
            </div>
          </section>
        </div>
      </div>
    </div>
  </article></SessionMenuProvider>;
}
