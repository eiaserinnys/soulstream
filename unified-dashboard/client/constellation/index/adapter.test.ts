import { describe, expect, it } from "vitest";
import type { CardDetail, CardLinkedSession, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import type { SessionSummary } from "@seosoyoung/soul-ui/shared/session-types";
import {
  buildSystems,
  classifySnapshotChange,
  isConstellationCard,
  mapCardState,
  snapshotFor,
} from "./adapter";

const NOW = "2026-12-13T12:00:00Z";

function card(over: Partial<CardRow> & Pick<CardRow, "id">): CardRow {
  return {
    folderId: "folder-1",
    title: "카드",
    request: "",
    brief: "",
    attachments: [],
    status: "todo",
    blockedKind: null,
    blockedDetail: null,
    positionKey: over.id,
    queuePositionKey: null,
    assigneeKind: null,
    assigneeAgentId: null,
    assigneeUserId: null,
    assigneeSessionId: null,
    nodeId: null,
    modelPreset: null,
    version: 1,
    archived: false,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

function summary(id: string, over: Partial<SessionSummary> = {}): SessionSummary {
  return {
    agentSessionId: id,
    status: "completed",
    eventCount: 1,
    updatedAt: NOW,
    ...over,
  };
}

function linked(id: string, over: Partial<CardLinkedSession> = {}): CardLinkedSession {
  return {
    sessionId: id,
    cardId: "card-a",
    displayName: id,
    nodeId: "node-1",
    agentId: "agent-1",
    status: "completed",
    createdAt: NOW,
    callerSessionId: null,
    updatedAt: NOW,
    ...over,
  };
}

function detail(cardId: string, sessions: CardLinkedSession[], descendantSessions: CardLinkedSession[] = []): CardDetail {
  return {
    card: card({ id: cardId }),
    reports: [],
    questions: [],
    sessions,
    descendantSessions,
  };
}

describe("constellation snapshot adapter", () => {
  it("완료와 취소 카드는 별이 아니다", () => {
    const cards = [
      card({ id: "a", status: "todo" }),
      card({ id: "b", status: "done" }),
      card({ id: "c", status: "cancelled" }),
      card({ id: "d", status: "running" }),
    ];
    expect(cards.filter(isConstellationCard).map((item) => item.id)).toEqual(["a", "d"]);
    expect(buildSystems(cards, [], {}).map((system) => system.cardId)).toEqual(["a", "d"]);
  });

  it("카드 상태를 별 상태로 옮긴다", () => {
    expect(mapCardState("todo", null)).toBe("draft");
    expect(mapCardState("on_hold", null)).toBe("draft");
    expect(mapCardState("queued", null)).toBe("queue");
    expect(mapCardState("awaiting_verification", null)).toBe("queue");
    expect(mapCardState("running", null)).toBe("run");
    expect(mapCardState("blocked", "question")).toBe("ask");
    expect(mapCardState("blocked", "no_report")).toBe("block");
    expect(mapCardState("blocked", null)).toBe("block");
    expect(mapCardState("review", null)).toBe("review");
    expect(mapCardState("supervisor_review", null)).toBe("review");
  });

  it("카드 세션만 callerSessionId로 이어 붙이고 담당 세션은 owner로 채운다", () => {
    const owner = summary("s1", {
      cardId: "card-a",
      status: "running",
      agentId: "agent-1",
      nodeId: "node-1",
      modelLabel: "opus",
      displayName: "담당",
      lastMessage: { type: "assistant_message", preview: "지금 하는 중", timestamp: NOW },
    });
    const child = summary("s2", { cardId: "card-a", callerSessionId: "s1", displayName: "자식" });
    const orphan = summary("s3", { cardId: "card-a", callerSessionId: "missing", displayName: "고아" });
    const foreign = summary("sx", { cardId: "card-b", displayName: "남의 카드" });

    const systems = buildSystems(
      [card({ id: "card-a", number: 7, title: "별", status: "running", assigneeSessionId: "s1" })],
      [owner, child, orphan, foreign],
      {},
    );

    expect(systems).toHaveLength(1);
    expect(systems[0]!.sessions.map((session) => session.id)).toEqual(["s1", "s2", "s3"]);
    expect(systems[0]!.sessions.map((session) => session.parentId)).toEqual([null, "s1", null]);
    expect(systems[0]!.owner).toMatchObject({
      id: "s1",
      status: "running",
      displayName: "담당",
      agentName: "agent-1",
      node: "node-1",
      modelLabel: "opus",
      message: "지금 하는 중",
    });
  });

  it("담당 세션이 목록에 없으면 owner를 비운다", () => {
    const systems = buildSystems(
      [card({ id: "card-a", assigneeSessionId: "missing" })],
      [summary("s1", { cardId: "card-a" })],
      {},
    );
    expect(systems[0]!.owner).toBeNull();
  });

  it("고른 카드 상세가 오면 그 카드 세션을 더하되 다른 카드 세션은 섞지 않는다", () => {
    const systems = buildSystems(
      [card({ id: "card-a" })],
      [
        summary("s1", { cardId: "card-a", displayName: "목록" }),
        summary("other", { cardId: "card-b" }),
      ],
      {
        "card-a": detail(
          "card-a",
          [linked("s2", { cardId: "card-a", callerSessionId: "s1" }), linked("foreign", { cardId: "card-b" })],
          [linked("s3", { cardId: "card-a", callerSessionId: "s2", status: "running" })],
        ),
      },
    );

    expect(systems[0]!.sessions.map((session) => session.id)).toEqual(["s1", "s2", "s3"]);
    expect(systems[0]!.sessions.map((session) => session.parentId)).toEqual([null, "s1", "s2"]);
    expect(systems[0]!.sessions.find((session) => session.id === "s3")?.status).toBe("running");
  });

  it("세션 400개 카드의 위성은 99개이고 실행·오류·고른 세션을 남기며 원래 순서를 지킨다", () => {
    const sessions: SessionSummary[] = [];
    for (let index = 0; index < 5; index += 1) {
      sessions.push(summary(`run-${index}`, { cardId: "card-a", status: "running" }));
    }
    for (let index = 0; index < 2; index += 1) {
      sessions.push(summary(`err-${index}`, { cardId: "card-a", status: "error" }));
    }
    const base = Date.UTC(2026, 11, 13, 12, 0, 0);
    for (let index = 0; index < 393; index += 1) {
      sessions.push(summary(`done-${index}`, { cardId: "card-a", updatedAt: new Date(base - index * 60_000).toISOString() }));
    }
    const selected = "done-300";

    const systems = buildSystems(
      [card({ id: "card-a" })],
      sessions,
      {},
      { selectedSessionId: selected },
    );
    const ids = systems[0]!.sessions.map((session) => session.id);

    expect(ids).toHaveLength(99);
    expect(ids.filter((id) => id.startsWith("run-"))).toHaveLength(5);
    expect(ids.filter((id) => id.startsWith("err-"))).toHaveLength(2);
    expect(ids).toContain(selected);

    const order = new Map(sessions.map((session, index) => [session.agentSessionId, index]));
    const positions = ids.map((id) => order.get(id)!);
    expect(positions).toEqual([...positions].sort((left, right) => left - right));
  });

  it("첫 스냅샷과 상세로 늘어난 세션은 조용히 넘기고 카드 변화만 살아 있는 갱신으로 본다", () => {
    const base = buildSystems([card({ id: "a" })], [summary("s1", { cardId: "a" })], {});
    expect(classifySnapshotChange(null, base)).toBe("initial");

    const afterDetail = buildSystems(
      [card({ id: "a" })],
      [summary("s1", { cardId: "a" }), summary("s2", { cardId: "a", callerSessionId: "s1" })],
      {},
    );
    expect(classifySnapshotChange(base, afterDetail)).toBe("detail");

    const changed = buildSystems([card({ id: "a", status: "running" })], [], {});
    expect(classifySnapshotChange(afterDetail, changed)).toBe("live");

    const added = buildSystems([card({ id: "a" }), card({ id: "b" })], [], {});
    expect(classifySnapshotChange(changed, added)).toBe("live");
  });

  it("reconnect는 첫 스냅샷과 상세 증가에서만 켠다", () => {
    const base = buildSystems([card({ id: "a" })], [], {});
    expect(snapshotFor(base, null).reconnect).toBe(true);

    const detailChanged = buildSystems([card({ id: "a" })], [summary("s1", { cardId: "a" })], {});
    expect(snapshotFor(detailChanged, base).reconnect).toBe(true);

    const live = buildSystems([card({ id: "a", status: "running" })], [summary("s1", { cardId: "a" })], {});
    expect(snapshotFor(live, detailChanged).reconnect).toBe(false);
  });
});
