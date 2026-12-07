import { describe, expect, it } from "vitest";
import type { EventTreeNode, SoulSSEEvent } from "@shared/types";
import {
  at, complete, historyUser, textDelta, textEnd, textStart, thinking, toolResult, toolStart, userMessage, wire,
} from "../stores/event-fixtures.test-fixture";
import { createChatSessionStore } from "../stores/dashboard-store";
import { createFlattenTreeCache } from "./flatten-tree";

const NODE_COUNT = 5000;
type Entry = { event: SoulSSEEvent; eventId: number };

function session(initial: Entry[]) {
  const chat = createChatSessionStore("session-a");
  const root = () => chat.store.getState().tree!;
  const apply = (events: Entry[], history = false) => {
    chat.store.getState()[history ? "processHistoryEvents" : "processEvents"](events);
    return root();
  };
  apply(initial);
  return { apply, root, node: (key: string) => chat.store.getState().processingCtx.nodeMap.get(key)! };
}

function longHistory(count: number): Entry[] {
  return Array.from({ length: count }, (_, index) => {
    const eventId = 100 + index;
    switch (index % 5) {
      case 0: return at(eventId, userMessage(`요청 ${index}`, { input_id: `input-${index}` }));
      case 1: return at(eventId, thinking(`생각 ${index}`));
      case 2: return at(eventId, wire("assistant_message", { content: `응답 ${index}`, timestamp: index }));
      case 3: return at(eventId, complete(`완료 ${index}`));
      default: return at(eventId, wire("turn_summary", {
        content: `요약 ${index}`, final_response_event_id: eventId - 2, timestamp: index,
      }));
    }
  });
}

const fullFlatten = (root: EventTreeNode) => createFlattenTreeCache().flattenTree(root);

function countProjections(nodes: readonly EventTreeNode[]) {
  let reads = 0;
  for (const node of nodes) {
    const value = node.timestamp;
    Object.defineProperty(node, "timestamp", {
      configurable: true, enumerable: true, get: () => { reads += 1; return value; },
    });
  }
  return () => reads;
}

function median(run: () => void): number {
  const samples = Array.from({ length: 15 }, () => {
    const started = performance.now();
    run();
    return performance.now() - started;
  });
  return samples.sort((a, b) => a - b)[7]!;
}

describe("flattenTree 꼬리 증분", () => {
  it("5,000개 트리의 꼬리 추가가 전체 평탄화와 같고 앞 항목 참조를 지킨다", () => {
    const live = session(longHistory(NODE_COUNT));
    const cache = createFlattenTreeCache();
    const before = cache.flattenTree(live.root());
    const reads = countProjections(live.root().children);

    const root = live.apply([at(100 + NODE_COUNT, userMessage("꼬리"))]);
    const after = cache.flattenTree(root);

    expect(reads()).toBe(0);
    expect(after).not.toBe(before);
    expect(after).toHaveLength(before.length + 1);
    before.forEach((message, index) => expect(after[index]).toBe(message));
    expect(after).toEqual(fullFlatten(root));
  });

  it("5,000개 트리의 스트리밍 갱신이 전체 평탄화보다 빠르다", () => {
    const live = session([...longHistory(NODE_COUNT), at(9000, textStart())]);
    const cache = createFlattenTreeCache();
    cache.flattenTree(live.root());

    const incremental = median(() => {
      cache.flattenTree(live.apply([at(0, textDelta("가"))]));
    });
    const full = median(() => { fullFlatten(live.root()); });

    expect(cache.flattenTree(live.root())).toEqual(fullFlatten(live.root()));
    expect(incremental).toBeLessThan(full);
  });

  it("앞쪽 노드가 제자리에서 바뀌면 그 항목을 새로 만든다", () => {
    const live = session([
      at(1, userMessage("첫 요청")),
      at(2, toolStart("Read", "tool-a")),
      at(3, wire("input_request", {
        request_id: "ask-a", questions: [{ question: "계속?" }], started_at: 1, timeout_sec: 60,
      })),
      at(4, wire("tool_approval_requested", { approval_id: "approve-a", tool_name: "Bash", tool_input: {} })),
      at(0, textStart({ streamIdentity: "stream-a" })),
      at(0, textDelta("임시", { streamIdentity: "stream-a" })),
      at(0, textEnd({ streamIdentity: "stream-a" })),
      at(6, userMessage("뒤 요청")),
    ]);
    const cache = createFlattenTreeCache();
    const check = () => expect(cache.flattenTree(live.root())).toEqual(fullFlatten(live.root()));
    check();

    live.apply([at(7, toolResult("Read", "내용", "tool-a"))]);
    check();
    Object.assign(live.node("ask-a"), { expired: true });
    check();
    live.apply([at(8, wire("tool_approval_resolved", { approval_id: "approve-a", approved: true }))]);
    check();
    live.apply([at(9, wire("assistant_message", {
      content: "임시", streamIdentity: "stream-a", _final_for_live_stream: true, attachments: ["a.png"],
    }))]);
    check();
    live.apply([at(10, textStart())]);
    check();
    live.apply([at(0, textDelta("나중에 채워지는 본문"))]);
    check();
  });

  it("삽입, 제거, 교체, 내용 변경에서 낡은 출력을 내지 않는다", () => {
    const live = session(longHistory(40));
    const cache = createFlattenTreeCache();
    const check = () => {
      const messages = cache.flattenTree(live.root());
      expect(messages).toEqual(fullFlatten(live.root()));
      return messages;
    };
    const first = check();

    live.apply([at(50, historyUser("과거 이력"))], true);
    check();
    live.apply([at(0, textStart({ streamIdentity: "gone" })), at(0, textDelta("버릴 글", { streamIdentity: "gone" }))]);
    check();
    live.apply([at(500, userMessage("새 입력"))]);
    check();

    const children = live.root().children;
    children[10] = { ...children[10]!, content: "교체한 노드" };
    check();
    children[12]!.content = "제자리 수정";
    expect(check()).not.toEqual(first);
    children.splice(5, 1);
    check();
    children.length = 3;
    check();
  });
});
