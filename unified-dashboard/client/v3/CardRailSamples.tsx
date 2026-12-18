import { useState } from "react";
import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { CardRail, CardRailDrawer, CardRailToggle, type CardListControl } from "./CardRail";
import { reviewCard, reviewCardItems, reviewFolders } from "./components-review-fixtures";
import { useIndexDesignAttributes } from "./v3-dashboard-styles";

const progressItems = reviewCardItems.filter(item => [1, 2, 3, 5, 6].includes(item.id));

function sampleCards(now: number): CardRow[] {
  const hoursAgo = (hours: number) => new Date(now - hours * 3_600_000).toISOString();
  const card = (id: string, number: number, status: CardRow["status"], hours: number, title: string, text: string, patch: Partial<CardRow> = {}): CardRow => ({
    ...reviewCard, id, number, status, title, blockedKind: null, statusChangedAt: hoursAgo(hours), updatedAt: hoursAgo(hours), nodeId: "node-m",
    items: progressItems,
    assigneeAgent: { agentId: "agent-q", nodeId: "node-m", agentName: "라온빈", portraitUrl: null, modelPreset: null, modelLabel: "검수용 모델" },
    now: { text, turn: "agent", ask: null, updatedAt: hoursAgo(hours), sessionId: null }, ...patch,
  });
  return [
    card("rail-sample-review", 71, "review", 1, "카드 상세 왼쪽에 목록을 두고 긴 제목은 한 줄에서 말줄임합니다", "결과를 확인해 주세요"),
    card("rail-sample-question", 72, "blocked", 2, "실행 설정 위치", "어느 쪽에 둘까요?", { blockedKind: "question" }),
    card("rail-sample-limit", 77, "blocked", 3, "사용 한도 대기 중", "잠시 후 이어서 실행합니다", { blockedKind: "limit" }),
    card("rail-sample-blocked", 78, "blocked", 5, "실행이 막힌 카드", "막힌 원인을 확인합니다", { blockedKind: null }),
    card("rail-sample-running", 73, "running", 1, "시안 구현", "화면을 확인하고 있습니다"),
    card("rail-sample-verification", 74, "awaiting_verification", 2, "배포 뒤 화면 확인", "14:30에 다시 확인합니다"),
    card("rail-sample-todo", 75, "todo", 4, "다음에 할 일", "", { now: null, assigneeAgent: null, nodeId: null, modelPreset: null, items: reviewCardItems.slice(0, 2) }),
    card("rail-sample-snoozed", 76, "review", 3, "내일 다시 볼 카드", "", { snoozedUntil: new Date(now + 24 * 3_600_000).toISOString() }),
    card("rail-sample-hold", 79, "on_hold", 30, "보류한 카드", "다음 지시를 기다립니다"),
  ];
}

export function CardRailSamples() {
  useIndexDesignAttributes();
  const [cards] = useState(() => sampleCards(Date.now()));
  const [selectedCardId, setSelectedCardId] = useState("rail-sample-review");
  const [unreadIds, setUnreadIds] = useState<ReadonlySet<string>>(() => new Set(["rail-sample-question", "rail-sample-running"]));
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [inserted, setInserted] = useState<number | null>(null);
  const list: CardListControl = {
    cards, unreadIds, selectedCardId, folders: reviewFolders,
    onInsertCardRef: number => setInserted(number),
    onOpenCard: cardId => { setSelectedCardId(cardId); setUnreadIds(current => new Set([...current].filter(id => id !== cardId))); setDrawerOpen(false); },
    onMarkSeen: cardId => setUnreadIds(current => new Set([...current].filter(id => id !== cardId))),
    onMarkAllSeen: () => setUnreadIds(new Set()),
  };
  const refList: CardListControl = {
    ...list,
    cards: cards.filter(card => card.id === "rail-sample-review" || card.id === "rail-sample-blocked"),
    selectedCardId: "rail-sample-blocked",
    unreadIds: new Set(["rail-sample-review"]),
  };
  const panelSamples = [
    { id: "card-rail-sample-panel-500", label: "오른쪽 패널 · 500px · 4묶음 · 참조 단추 호버/포커스", className: "v3-card-rail-sample v3-card-rail-sample--panel", list },
    { id: "card-rail-sample-panel-300", label: "오른쪽 패널 · 300px", className: "v3-card-rail-sample v3-card-rail-sample--panel v3-card-rail-sample--panel-300", list },
    { id: "card-rail-sample-loading", label: "불러오는 중 · 300px", className: "v3-card-rail-sample v3-card-rail-sample--panel v3-card-rail-sample--panel-300 v3-card-rail-sample--short", list: { ...list, cards: [], loading: true } },
    { id: "card-rail-sample-error", label: "불러오기 실패 · 300px", className: "v3-card-rail-sample v3-card-rail-sample--panel v3-card-rail-sample--panel-300 v3-card-rail-sample--short", list: { ...list, cards: [], error: "요청 시간이 초과되었습니다.", onRetry: () => undefined } },
    { id: "card-rail-sample-ref", label: "참조 삽입 · 500px · 호버/포커스", className: "v3-card-rail-sample v3-card-rail-sample--panel", list: refList },
  ];
  return <div className="v3-card-rail-samples" data-testid="card-rail-samples">
    <p className="v3-components-label" data-testid="card-rail-ref-result">참조 넣기: {inserted === null ? "없음" : `#${inserted}`}</p>
    {panelSamples.map(sample => <div key={sample.id} className={sample.className} data-testid={sample.id}>
      <p className="v3-components-label">{sample.label}</p>
      <CardRail {...sample.list} surface="panel" />
    </div>)}
    <div className="v3-card-rail-sample" data-testid="card-rail-sample-drawer" onKeyDown={event => { if (event.key === "Escape") setDrawerOpen(false); }}>
      <p className="v3-components-label">서랍 단추와 서랍</p>
      <CardRailToggle unread={unreadIds.size > 0} expanded={drawerOpen} onOpen={() => setDrawerOpen(true)} />
      {drawerOpen ? <CardRailDrawer {...list} onDismiss={() => setDrawerOpen(false)} /> : null}
    </div>
  </div>;
}
