import { useMemo, useState } from "react";
import { createChatSessionStore, ChatStoreScopeProvider, type CatalogFolder } from "@seosoyoung/soul-ui";
import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import type { SessionNodeConnectivity } from "@seosoyoung/soul-ui/lib/session-node-connectivity";
import type { SoulSSEEvent } from "@seosoyoung/soul-ui/shared/types";
import type { OrchestratorNode } from "../store/orchestrator-store";
import { HomePasDock, type HomePasDockMode } from "./HomePasDock";
import { ManagerCockpit } from "./ManagerCockpit";
import { PersistentSessionChatView } from "./PersistentSessionChatView";
import { useIndexDesignAttributes } from "./v3-dashboard-styles";
import type { PersistentSession } from "../lib/persistent-sessions";

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const folders: CatalogFolder[] = [
  { id: "sample-folder-a", name: "가상 작업실", parentFolderId: null, sortOrder: 0, status: "open", version: 1, archived: false },
  { id: "sample-folder-b", name: "가상 검수실", parentFolderId: null, sortOrder: 1, status: "open", version: 1, archived: false },
];

function card(overrides: Partial<CardRow> & Pick<CardRow, "id" | "number" | "title">): CardRow {
  return {
    folderId: "sample-folder-a",
    request: "",
    brief: "",
    attachments: [],
    status: "running",
    blockedKind: null,
    blockedDetail: null,
    positionKey: `position-${overrides.number}`,
    queuePositionKey: null,
    assigneeKind: "agent",
    assigneeAgentId: "sample-agent-a",
    assigneeUserId: null,
    assigneeSessionId: null,
    nodeId: "sample-node-a",
    modelPreset: null,
    version: 1,
    archived: false,
    createdAt: ago(240),
    updatedAt: ago(12),
    statusChangedAt: ago(12),
    ...overrides,
  };
}

const nodes = new Map<string, OrchestratorNode>([
  ["sample-node-a", { nodeId: "sample-node-a", host: "sample-node-a", port: 1, status: "connected", capabilities: {}, connectedAt: 0, sessionCount: 1 }],
  ["sample-node-b", { nodeId: "sample-node-b", host: "sample-node-b", port: 1, status: "connected", capabilities: {}, connectedAt: 0, sessionCount: 1 }],
  ["sample-node-c", { nodeId: "sample-node-c", host: "sample-node-c", port: 1, status: "disconnected", capabilities: {}, connectedAt: 0, sessionCount: 0 }],
]);
const connectivity: SessionNodeConnectivity = { ready: true, connectedNodeIds: new Set(["sample-node-a", "sample-node-b"]) };

const busyCards: CardRow[] = [
  card({ id: "sample-incident-a", number: 101, title: "연결이 끊긴 노드에서 실행 중인 카드", nodeId: "sample-node-c", assigneeAgentId: "sample-agent-c",
    now: { text: "작업이 멈춰 연결을 기다립니다.", turn: "agent", ask: null, updatedAt: ago(1), sessionId: null } }),
  card({ id: "sample-incident-b", number: 102, title: "보고 없이 막힌 카드", status: "blocked", blockedKind: "no_report", blockedDetail: "보고가 없습니다." }),
  card({ id: "sample-ask-a", number: 103, title: "확인을 기다리는 질문 카드", status: "blocked", blockedKind: "question",
    now: { text: "방향을 정해 주세요.", turn: "user", ask: "이대로 진행할까요?", updatedAt: ago(4), sessionId: null } }),
  card({ id: "sample-accept-a", number: 104, title: "검수를 기다리는 결과 카드", status: "review", folderId: "sample-folder-b" }),
  card({ id: "sample-accept-b", number: 105, title: "검증 대기 카드", status: "awaiting_verification", folderId: "sample-folder-b" }),
  card({ id: "sample-blocked-a", number: 106, title: "사용 한도로 막힌 카드", status: "blocked", blockedKind: "limit", blockedDetail: "사용 한도를 기다립니다." }),
  card({ id: "sample-running-a", number: 107, title: "실행 중인 작업 카드", status: "running",
    now: { text: "문서를 정리하고 있습니다.", turn: "agent", ask: null, updatedAt: ago(3), sessionId: null } }),
  card({ id: "sample-queued-a", number: 108, title: "대기열 카드", status: "queued" }),
  card({ id: "sample-done-a", number: 109, title: "최근 완료한 작업 카드", status: "done", completedAt: ago(8), statusChangedAt: ago(8) }),
];

function makeSession(id: string, name: string, agentName: string): PersistentSession {
  return {
    session_id: id,
    display_name: name,
    node_id: "sample-node-a",
    folder_id: null,
    agent_id: "sample-agent-a",
    agent_name: agentName,
    persistent: true,
    settings: {
      default_model: { model_preset: null, reasoning_effort: null },
      fallback_models: [],
      show_generation_separator: true,
      show_character: true,
      show_jev_candidates: true,
      show_work_details: false,
      notify_node_connected: false,
      animate_character: true,
      turn_usage_mode: "collapsed",
      show_turn_usage: false,
    },
    runtime: { current_model: { model: null, model_preset: null, reasoning_effort: null }, pending: null },
  };
}

const sessions: PersistentSession[] = [
  makeSession("components-review-home-pas", "컴포넌트 검수 PAS", "검수 에이전트"),
  makeSession("components-review-home-pas-2", "두 번째 PAS", "검수 에이전트"),
];

function SamplePasChat({ sessionId, register }: { sessionId: string; register: Parameters<typeof PersistentSessionChatView>[0]["registerGeneratedTextActions"] }) {
  const scope = useMemo(() => {
    const sessionScope = createChatSessionStore(sessionId);
    const state = sessionScope.store.getState();
    state.setActiveSession(sessionId);
    state.setActiveSessionSummary({
      agentSessionId: sessionId, status: "completed", sessionType: "claude", backend: "claude", eventCount: 2,
      nodeId: "sample-node-a", createdAt: ago(60), updatedAt: ago(1),
    });
    state.setPersistentSessionDisplaySettings(sessionId, null);
    const events: SoulSSEEvent[] = [
      { type: "user_message", timestamp: 1, text: "홈 작업대의 PAS 입력창에서 보내는 검수 메시지입니다." } as SoulSSEEvent,
      { type: "assistant_message", timestamp: 2, content: "PAS 응답입니다. 카드 참조 #109와 작업 현황을 함께 확인합니다." } as SoulSSEEvent,
    ];
    state.processEvents(events.map((event, index) => ({ event, eventId: index + 1 })));
    return sessionScope;
  }, [sessionId]);
  return <ChatStoreScopeProvider scope={scope}>
    <PersistentSessionChatView
      sessionId={sessionId}
      storeScope={scope}
      presentation="manuscript"
      loadDisplaySettings={false}
      noticeInputLines
      hideCardStatusTimelineRows
      historyEnabled={false}
      showRuntimeStrips={false}
      chatInputDisabled={false}
      registerGeneratedTextActions={register}
    />
  </ChatStoreScopeProvider>;
}

export function SampleHomePasDock({ mode: controlledMode, onModeChange }: {
  mode?: HomePasDockMode;
  onModeChange?(mode: HomePasDockMode): void;
}) {
  const [mode, setMode] = useState<HomePasDockMode>("default");
  const [selected, setSelected] = useState(sessions[0]!.session_id);
  const activeMode = controlledMode ?? mode;
  const changeMode = (next: HomePasDockMode) => { setMode(next); onModeChange?.(next); };
  return <HomePasDock
    email={null}
    isAdmin
    isMobile={false}
    mode={activeMode}
    onModeChange={changeMode}
    onRestore={() => changeMode("default")}
    isNodeConnected={() => true}
    onCreate={() => undefined}
    onOpenCodingAgents={() => undefined}
    sample={{
      title: sessions.find(session => session.session_id === selected)?.display_name ?? "PAS",
      connected: true,
      portrait: null,
      sessions,
      selectedSessionId: selected,
      onSelectSession: setSelected,
      body: register => <SamplePasChat key={selected} sessionId={selected} register={register} />,
    }}
  />;
}

export function HomeCockpitSamples() {
  return <div data-testid="home-cockpit-samples" style={{ display: "grid", gap: "var(--v3-space-8)" }}>
    <div className="v3-components-sample" data-component="ManagerCockpit 바쁜 날">
      <p className="v3-components-label">ManagerCockpit / 바쁜 날 / 상태 바 / 지금 개입 / 세 구역 / 폴더별 진행</p>
      <div style={{ maxWidth: 880, height: 960, display: "grid" }}>
        <ManagerCockpit cards={busyCards} folders={folders} nodes={nodes} nodeConnectivity={connectivity}
          onOpenCard={() => undefined} onOpenFolder={() => undefined} onInsertRef={() => undefined} />
      </div>
    </div>
    <div className="v3-components-sample" data-component="ManagerCockpit 평소">
      <p className="v3-components-label">ManagerCockpit / 평소 / 결과 확인과 실행 중 카드</p>
      <div style={{ maxWidth: 880, height: 620, display: "grid" }}>
        <ManagerCockpit cards={busyCards.slice(3, 7)} folders={folders} nodes={nodes} nodeConnectivity={connectivity}
          onOpenCard={() => undefined} onOpenFolder={() => undefined} onInsertRef={() => undefined} />
      </div>
    </div>
    <div className="v3-components-sample" data-component="ManagerCockpit 빈 상태">
      <p className="v3-components-label">ManagerCockpit / 빈 상태</p>
      <div style={{ maxWidth: 880, height: 200, display: "grid" }}>
        <ManagerCockpit cards={[]} folders={[]} nodes={nodes} nodeConnectivity={connectivity}
          onOpenCard={() => undefined} onOpenFolder={() => undefined} onInsertRef={() => undefined} />
      </div>
    </div>
    <div className="v3-components-sample" data-component="ManagerCockpit 로딩">
      <p className="v3-components-label">ManagerCockpit / 로딩</p>
      <div style={{ maxWidth: 880, height: 200, display: "grid" }}>
        <ManagerCockpit cards={[]} folders={[]} nodes={nodes} nodeConnectivity={connectivity} loading
          onOpenCard={() => undefined} />
      </div>
    </div>
    <div className="v3-components-sample" data-component="ManagerCockpit 실패">
      <p className="v3-components-label">ManagerCockpit / 실패와 다시 불러오기</p>
      <div style={{ maxWidth: 880, height: 240, display: "grid" }}>
        <ManagerCockpit cards={[]} folders={[]} nodes={nodes} nodeConnectivity={connectivity}
          error="카드 목록을 불러오지 못했습니다." onRetry={() => undefined} onOpenCard={() => undefined} />
      </div>
    </div>
    <div className="v3-components-sample" data-component="HomePasDock">
      <p className="v3-components-label">HomePasDock / PAS 머리 / 크기 단추 / 격리된 manuscript 채팅</p>
      <div style={{ maxWidth: 880, height: 420, display: "grid" }}>
        <SampleHomePasDock />
      </div>
    </div>
  </div>;
}

export function HomeCockpitReviewPage() {
  useIndexDesignAttributes();
  return <div className="v3-detail-pane v3-detail-pane--inline" data-testid="card2742-home-cockpit-review-page">
    <section className="v3-detail-section">
      <div className="v3-detail-section-head"><h3>홈 조종석과 PAS 도크</h3></div>
      <HomeCockpitSamples />
    </section>
  </div>;
}
