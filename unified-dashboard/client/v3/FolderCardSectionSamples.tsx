import type { CatalogFolder } from "@seosoyoung/soul-ui";
import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import type { SessionNodeConnectivity } from "@seosoyoung/soul-ui/lib/session-node-connectivity";
import { FolderCardSection } from "./FolderCardSection";
import { useIndexDesignAttributes } from "./v3-dashboard-styles";
import type { CompletedPageLoader } from "./use-completed-cards";
import type { MembershipLoader } from "./use-card-membership";

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const DAY = 24 * 60;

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

const connectivity: SessionNodeConnectivity = { ready: true, connectedNodeIds: new Set(["sample-node-a", "sample-node-b"]) };

const busyActiveCards: CardRow[] = [
  card({ id: "sample-fc-incident-a", number: 201, title: "연결이 끊긴 노드에서 실행 중인 카드", nodeId: "sample-node-c", assigneeAgentId: "sample-agent-c",
    now: { text: "작업이 멈춰 연결을 기다립니다.", turn: "agent", ask: null, updatedAt: ago(1), sessionId: null } }),
  card({ id: "sample-fc-incident-b", number: 202, title: "보고 없이 막힌 카드", status: "blocked", blockedKind: "no_report", blockedDetail: "보고가 없습니다." }),
  card({ id: "sample-fc-ask-a", number: 203, title: "확인을 기다리는 질문 카드", status: "blocked", blockedKind: "question", blockedDetail: null,
    now: { text: "방향을 정해 주세요.", turn: "user", ask: "이대로 진행할까요?", updatedAt: ago(4), sessionId: null } }),
  card({ id: "sample-fc-accept-a", number: 204, title: "검수를 기다리는 결과 카드", status: "review" }),
  card({ id: "sample-fc-accept-b", number: 205, title: "검증 대기 카드", status: "awaiting_verification" }),
  card({ id: "sample-fc-blocked-a", number: 206, title: "사용 한도로 막힌 카드", status: "blocked", blockedKind: "limit", blockedDetail: "사용 한도를 기다립니다." }),
  card({ id: "sample-fc-running-a", number: 207, title: "실행 중인 작업 카드", status: "running",
    now: { text: "문서를 정리하고 있습니다.", turn: "agent", ask: null, updatedAt: ago(3), sessionId: null } }),
  card({ id: "sample-fc-queued-a", number: 208, title: "대기열 카드", status: "queued" }),
  card({ id: "sample-fc-todo-a", number: 209, title: "시작 전 카드", status: "todo" }),
  card({ id: "sample-fc-hold-a", number: 210, title: "보류 중인 카드", status: "on_hold" }),
  card({ id: "sample-fc-cancelled-recent", number: 211, title: "최근 취소한 카드", status: "cancelled", completedAt: ago(DAY * 2.5), statusChangedAt: ago(DAY * 2.5) }),
  card({ id: "sample-fc-cancelled-old", number: 212, title: "오래전 취소한 카드", status: "cancelled", completedAt: ago(DAY * 45), statusChangedAt: ago(DAY * 45) }),
];

const busyDoneCards: CardRow[] = [
  card({ id: "sample-fc-done-1", number: 213, title: "하루 전 완료한 작업 카드", status: "done", completedAt: ago(DAY * 1), statusChangedAt: ago(DAY * 1) }),
  card({ id: "sample-fc-done-2", number: 214, title: "이틀 전 완료한 작업 카드", status: "done", completedAt: ago(DAY * 2), statusChangedAt: ago(DAY * 2) }),
  card({ id: "sample-fc-done-3", number: 215, title: "사흘 전 완료한 작업 카드", status: "done", completedAt: ago(DAY * 3), statusChangedAt: ago(DAY * 3) }),
  card({ id: "sample-fc-done-4", number: 216, title: "나흘 전 완료한 작업 카드", status: "done", completedAt: ago(DAY * 4), statusChangedAt: ago(DAY * 4) }),
  card({ id: "sample-fc-done-5", number: 217, title: "닷새 전 완료한 작업 카드", status: "done", completedAt: ago(DAY * 5), statusChangedAt: ago(DAY * 5) }),
  card({ id: "sample-fc-done-month", number: 218, title: "스무 날 전 완료한 작업 카드", status: "done", completedAt: ago(DAY * 20), statusChangedAt: ago(DAY * 20) }),
  card({ id: "sample-fc-done-ancient", number: 219, title: "예순 날 전 완료한 작업 카드", status: "done", completedAt: ago(DAY * 60), statusChangedAt: ago(DAY * 60) }),
];

const completedPageSize = 4;

function makeCompletedLoader(cards: readonly CardRow[]): CompletedPageLoader {
  return async params => {
    const filtered = cards
      .filter(item => {
        const at = Date.parse(item.completedAt ?? item.statusChangedAt ?? item.updatedAt);
        const from = params.completedFrom ? Date.parse(params.completedFrom) : null;
        const before = params.completedBefore ? Date.parse(params.completedBefore) : null;
        if (from !== null && at < from) return false;
        if (before !== null && at > before) return false;
        if (params.q && !`${item.title} ${item.request}`.toLocaleLowerCase().includes(params.q.toLocaleLowerCase())) return false;
        return true;
      })
      .sort((left, right) => Date.parse(right.completedAt ?? right.updatedAt) - Date.parse(left.completedAt ?? left.updatedAt));
    const offset = Number(params.cursor ?? 0);
    const page = filtered.slice(offset, offset + completedPageSize);
    return { cards: page, nextCursor: offset + completedPageSize < filtered.length ? String(offset + completedPageSize) : null };
  };
}

const busyLoaders: { membership: MembershipLoader; completed: CompletedPageLoader } = {
  membership: async () => ({ cards: busyActiveCards }),
  completed: makeCompletedLoader(busyDoneCards),
};

const loadingLoaders: { membership: MembershipLoader; completed: CompletedPageLoader } = {
  membership: () => new Promise(() => {}),
  completed: () => new Promise(() => {}),
};

const errorLoaders: { membership: MembershipLoader; completed: CompletedPageLoader } = {
  membership: async () => { throw new Error("샘플 카드 목록 조회 실패"); },
  completed: async () => { throw new Error("샘플 완료 카드 조회 실패"); },
};

const emptyLoaders: { membership: MembershipLoader; completed: CompletedPageLoader } = {
  membership: async () => ({ cards: [] }),
  completed: async () => ({ cards: [], nextCursor: null }),
};

const completedErrorLoaders: { membership: MembershipLoader; completed: CompletedPageLoader } = {
  membership: async () => ({ cards: [card({ id: "sample-fc-completed-error-running", folderId: "sample-folder-completed-error", number: 221, title: "진행 중인 카드", status: "running" })] }),
  completed: async () => { throw new Error("샘플 완료 카드 조회 실패"); },
};

const sampleBoxStyle = { maxWidth: 880, minWidth: 0, display: "grid" } as const;

export function FolderCardSectionSamples() {
  return <div data-testid="folder-card-section-samples" style={{ display: "grid", gap: "var(--v3-space-8)" }}>
    <section className="v3-components-sample" data-component="FolderCardSection 바쁜 날">
      <p className="v3-components-label">FolderCardSection / 바쁜 날 / 지금 개입 / 활성 묶음 / 완료 포함</p>
      <div style={sampleBoxStyle}>
        <FolderCardSection folderId="sample-folder-a" folders={folders} nodeConnectivity={connectivity} loaders={busyLoaders} />
      </div>
    </section>
    <section className="v3-components-sample" data-component="FolderCardSection 빈 상태">
      <p className="v3-components-label">FolderCardSection / 빈 상태 / 완료 포함</p>
      <div style={sampleBoxStyle}>
        <FolderCardSection folderId="sample-folder-empty" folders={folders} nodeConnectivity={connectivity} loaders={emptyLoaders} />
      </div>
    </section>
    <section className="v3-components-sample" data-component="FolderCardSection 로딩">
      <p className="v3-components-label">FolderCardSection / 로딩</p>
      <div style={sampleBoxStyle}>
        <FolderCardSection folderId="sample-folder-loading" folders={folders} nodeConnectivity={connectivity} loaders={loadingLoaders} />
      </div>
    </section>
    <section className="v3-components-sample" data-component="FolderCardSection 실패">
      <p className="v3-components-label">FolderCardSection / 활성 목록 실패와 다시 불러오기</p>
      <div style={sampleBoxStyle}>
        <FolderCardSection folderId="sample-folder-error" folders={folders} nodeConnectivity={connectivity} loaders={errorLoaders} />
      </div>
    </section>
    <section className="v3-components-sample" data-component="FolderCardSection 완료 실패">
      <p className="v3-components-label">FolderCardSection / 완료 목록 실패와 다시 불러오기</p>
      <div style={sampleBoxStyle}>
        <FolderCardSection folderId="sample-folder-completed-error" folders={folders} nodeConnectivity={connectivity} loaders={completedErrorLoaders} />
      </div>
    </section>
  </div>;
}

export function FolderCardSectionReviewPage() {
  useIndexDesignAttributes();
  return <div className="v3-detail-pane v3-detail-pane--inline" data-testid="card2742-folder-cards-review-page">
    <section className="v3-detail-section">
      <div className="v3-detail-section-head"><h3>폴더 카드 구역</h3></div>
      <FolderCardSectionSamples />
    </section>
  </div>;
}
