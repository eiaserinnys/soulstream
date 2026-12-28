/**
 * Tree Placer — 노드를 root.children에 시간순으로 삽입하고 필요한 키를 nodeMap에 등록
 *
 * Phase 2-A 평탄화 (atom 작업 이력 260507.01.fe-tree-flattening, §11.1 옵션 C):
 *   parent_event_id를 무시하고 모든 노드를 root.children에 삽입한다. orphan 큐,
 *   adoptees, historyMode 분기, ORPHAN_PARENT sentinel은 모두 폐기되었다.
 *
 *   ChatView가 root.children을 그대로 시간순 표시하며, result/complete 정렬 보정은
 *   flatten-tree.ts:199-210의 UX 정책으로 root.children에서만 동작한다 (§11.2 유지 결정).
 *
 *   tool_use_id·request_id 보조 등록은 유지된다 — tool_result / input_request_expired
 *   이벤트가 같은 ID로 부모 노드를 lookup하기 때문이다 (applyUpdate 호출 경로).
 *
 * Cross-page 정렬 보존 (atom 작업 이력 260508.03.soul-ui-prepend-cross-page-order):
 *   placeInTree / handleTextStart 는 root.children 을 eventId ASC 로 유지한다.
 *   라이브 SSE 의 시간순 도착은 fast-path push 로 처리되고 (마지막 자식의 eventId
 *   비교 1회), history prepend 는 binary search → splice 로 시간순 위치에 삽입된다.
 *   nodeMap.has(String(eventId)) 가드(L70/L150)가 같은 eventId 중복 진입을 차단하므로
 *   splice 시점 children 에 같은 eventId 가 없다 — tie-breaking 안전.
 *
 *   순수한 push-only 가정은 단일 페이지에서만 옳았으나, cross-page (라이브 → prepend)
 *   에선 더 작은 eventId가 더 큰 eventId 뒤에 쌓여 array order 가 어긋났다 (Phase 2-A
 *   회귀, commit 1722be5). 본 fix 는 sorted insert 메커니즘을 부활시키되 라이브 SSE
 *   fast-path push 로 push-only 비용을 보존한다 (단일 정본·단일 경로).
 */

import type {
  EventTreeNode,
  SoulSSEEvent,
  TextStartEvent,
  TextSnapshotEvent,
  ToolStartEvent,
  InputRequestEvent,
  ToolApprovalRequestedEvent,
} from "@shared/types";
import { type ProcessingContext, type TextTargetNode, ensureRoot, makeNode, registerNode } from "./processing-context";
import { diag } from "../lib/diag";
import { extractNodeEventId as readNodeEventId } from "../lib/event-tree-id";

/**
 * insertNodeInOrder 의 caller-local adapter.
 *
 * durable ID가 없는 transient node를 +Infinity로 취급한다. snapshot으로 먼저
 * append된 live text 뒤에 과거 durable history가 hydration되더라도 positive ID는
 * transient tail 앞에 삽입되어야 한다.
 *
 * durable 이벤트 ID 판독의 정본은 lib/event-tree-id.ts 이다.
 */
function extractNodeEventId(node: EventTreeNode): number {
  return readNodeEventId(node) ?? Number.POSITIVE_INFINITY;
}

function textStreamKey(event: TextStartEvent): string | null {
  if (typeof event.streamIdentity === "string" && event.streamIdentity) {
    return event.streamIdentity;
  }
  const toolUseId = (event as unknown as { tool_use_id?: unknown }).tool_use_id;
  return typeof toolUseId === "string" && toolUseId ? toolUseId : null;
}

function liveTextNodeKey(identity: string): string {
  return `app-server-agent-message:${identity}`;
}

function removeLiveTextNode(
  identity: string,
  ctx: ProcessingContext,
  root: EventTreeNode | null,
): boolean {
  const existing = ctx.nodeMap.get(liveTextNodeKey(identity));
  if (!existing || existing.type !== "text") return false;
  if (root) root.children = root.children.filter((child) => child !== existing);
  if (ctx.activeTextTarget === existing) ctx.activeTextTarget = null;
  for (const [key, value] of ctx.nodeMap) {
    if (value === existing) ctx.nodeMap.delete(key);
  }
  return true;
}

/** Removes incomplete transient text nodes without touching completed or durable text. */
export function removeIncompleteTransientTextNodes(
  ctx: ProcessingContext,
  root: EventTreeNode | null,
): boolean {
  const finalizedNodes = new Set<EventTreeNode>();
  for (const identity of ctx.finalizedTextStreams) {
    const node = ctx.nodeMap.get(liveTextNodeKey(identity));
    if (node?.type === "text") finalizedNodes.add(node);
  }
  const isTransient = (node: EventTreeNode): node is TextTargetNode => {
    if (node.type !== "text" || node.textCompleted === true || finalizedNodes.has(node)) return false;
    const eventId = readNodeEventId(node);
    return !(typeof eventId === "number" && Number.isSafeInteger(eventId) && eventId > 0);
  };
  const candidates = new Set<TextTargetNode>();
  for (const child of root?.children ?? []) {
    if (isTransient(child)) candidates.add(child);
  }
  for (const node of ctx.nodeMap.values()) {
    if (isTransient(node)) candidates.add(node);
  }
  if (ctx.activeTextTarget && isTransient(ctx.activeTextTarget)) {
    candidates.add(ctx.activeTextTarget);
  }

  if (candidates.size === 0) return false;
  if (root) root.children = root.children.filter((child) => !candidates.has(child as TextTargetNode));
  if (ctx.activeTextTarget && candidates.has(ctx.activeTextTarget)) {
    ctx.activeTextTarget = null;
  }
  for (const [key, node] of ctx.nodeMap) {
    if (candidates.has(node as TextTargetNode)) ctx.nodeMap.delete(key);
  }
  return true;
}

/**
 * 새 노드를 root.children 의 시간순(eventId ASC) 위치에 삽입한다.
 *
 * Fast-path (라이브 SSE 의 일반 케이스):
 *   eventId 가 마지막 자식의 eventId 보다 크면 push.
 *   event-processor 의 dedup 가드(eventId > 0 && eventId <= lastEventId)가 lastEventId
 *   이하 이벤트를 차단하므로 도달 시점의 eventId 는 store.lastEventId 보다 큼.
 *   binary search 비용 0 으로 push 만 수행.
 *
 * Slow-path (cross-page prepend):
 *   processHistoryEvents 의 skipDedup=true 경로가 store.lastEventId 이하 과거 이벤트를
 *   의도적으로 처리한다. children 의 마지막 자식보다 작은 eventId 가 도달하면 binary
 *   search 로 첫 번째 큰 eventId 위치를 찾아 splice. 같은 배치 내 같은 eventId 중복은
 *   placeInTree:70 / handleTextStart:150 의 nodeMap.has 가드가 진입 전 차단하므로
 *   splice 시점 children 에 같은 eventId 가 없다 — tie-breaking 분기 불필요.
 */
function insertNodeInOrder(
  root: EventTreeNode,
  node: EventTreeNode,
  eventId: number,
): void {
  const children = root.children;
  if (eventId <= 0) {
    // Transient live events are not persisted and therefore do not carry a
    // server event id. They are still "now" for the active chat, so append
    // them instead of sorting them before historical positive ids.
    children.push(node);
    return;
  }
  const len = children.length;
  if (len === 0) {
    children.push(node);
    return;
  }
  const lastEventId = extractNodeEventId(children[len - 1]);
  if (eventId > lastEventId) {
    // Fast-path: 라이브 SSE 의 일반 시간순 도착.
    children.push(node);
    return;
  }
  // Slow-path: cross-page prepend. 첫 번째 `extractNodeEventId(child) > eventId` 위치를 찾는다.
  let lo = 0;
  let hi = len;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (extractNodeEventId(children[mid]) <= eventId) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  children.splice(lo, 0, node);
}

/** Repositions a transient live text node after it receives its durable final ID. */
export function repositionNodeInOrder(
  root: EventTreeNode,
  node: EventTreeNode,
  eventId: number,
): void {
  const index = root.children.indexOf(node);
  if (index >= 0) root.children.splice(index, 1);
  insertNodeInOrder(root, node, eventId);
}

/**
 * 생성된 노드를 root.children에 시간순 삽입하고 nodeMap·tool_use_id·request_id 보조 키를 등록한다.
 *
 * 동작 순서:
 *   1. 같은 배치 내 ancestor 동봉으로 인한 재진입 → nodeMap.has 가드로 skip (silent return)
 *   2. registerNode(ctx, node) — node.id로 nodeMap 등록
 *   3. String(eventId)로 nodeMap 추가 등록 — applyUpdate가 _event_id로 노드 lookup 시 사용
 *   4. tool_start: tool_use_id로도 등록 — tool_result 매칭 (applyUpdate가 사용)
 *   5. input_request: request_id로도 등록 — input_request_expired 매칭
 *   6. insertNodeInOrder(root, node, eventId) — eventId ASC 위치에 삽입 (fast-path push 또는 splice)
 *
 * 시그니처는 평탄화 전과 동일하게 유지하여 호출자(event-processor)는 무변경.
 */
export function placeInTree(
  node: EventTreeNode,
  event: SoulSSEEvent,
  eventId: number,
  ctx: ProcessingContext,
  root: EventTreeNode,
): void {
  // ancestor 동봉으로 같은 배치 내 중복 진입 차단 (event-processor dedup은 배치 간 중복만 차단).
  const key = node.type === "personal_atom_matches" ? node.id : String(eventId);
  if (ctx.nodeMap.has(key)) {
    diag("tree-placer", "→ skip (already in nodeMap)", { eventId, nodeId: node.id });
    return;
  }

  registerNode(ctx, node);
  if (key !== node.id) ctx.nodeMap.set(key, node);

  // tool_start: tool_use_id로도 등록 (tool_result 매칭에 필수)
  if (event.type === "tool_start" && (event as ToolStartEvent).tool_use_id) {
    ctx.nodeMap.set((event as ToolStartEvent).tool_use_id!, node);
  }

  // input_request: request_id로도 등록 (input_request_expired 매칭에 필수)
  if (event.type === "input_request" && (event as InputRequestEvent).request_id) {
    ctx.nodeMap.set((event as InputRequestEvent).request_id, node);
  }

  // tool_approval_requested: approval_id로도 등록 (tool_approval_resolved 매칭)
  if (
    event.type === "tool_approval_requested" &&
    (event as ToolApprovalRequestedEvent).approval_id
  ) {
    ctx.nodeMap.set((event as ToolApprovalRequestedEvent).approval_id, node);
  }

  // 평탄화 + cross-page 시간순 보존: eventId 기준 sorted insert.
  // 라이브 SSE 는 마지막 자식보다 큰 eventId 라 fast-path push.
  // history prepend 는 라이브로 큰 eventId 가 먼저 들어간 뒤 작은 eventId 가 도착하므로
  // binary search → splice 로 시간순 위치에 삽입.
  insertNodeInOrder(root, node, eventId);
  diag("tree-placer", "→ insert", {
    eventId,
    nodeType: node.type,
    nodeId: node.id,
  });
}

/**
 * text_start 이벤트 — 독립 TextNode를 root.children에 시간순 삽입하고 activeTextTarget을 설정한다.
 * 후속 text_delta·text_end는 activeTextTarget을 통해 같은 TextNode에 누적된다.
 *
 * placeInTree와 동일한 sorted insert 패턴을 사용하여 cross-page text_start 도 시간순 보존.
 */
export function handleTextStart(
  event: TextStartEvent,
  eventId: number,
  ctx: ProcessingContext,
  root: EventTreeNode,
): boolean {
  const streamKey = textStreamKey(event);
  const nodeMapKey = eventId > 0 ? String(eventId) : streamKey ? `text:${streamKey}` : String(eventId);
  // ancestor 동봉으로 이미 처리된 text 노드의 재진입 방지 — silent skip.
  // 호출자(event-processor)에 false를 반환하여 activeTextTarget 변경을 막는다.
  if (ctx.nodeMap.has(nodeMapKey)) {
    if (streamKey) {
      const existing = ctx.nodeMap.get(liveTextNodeKey(streamKey));
      if (existing?.type === "text") ctx.activeTextTarget = existing;
    }
    diag("tree-placer", "→ skip text (already in nodeMap)", { eventId });
    return false;
  }
  if (streamKey && ctx.finalizedTextStreams.has(streamKey)) {
    diag("tree-placer", "→ skip text (stream already finalized)", { eventId, streamKey });
    return false;
  }
  const textNode = makeNode(
    eventId > 0 ? `text-${eventId}` : `text-${streamKey ?? eventId}`,
    "text",
    "",
    eventId > 0 ? { eventId } : undefined,
  );
  registerNode(ctx, textNode);
  ctx.nodeMap.set(nodeMapKey, textNode);
  if (streamKey) ctx.nodeMap.set(liveTextNodeKey(streamKey), textNode);
  insertNodeInOrder(root, textNode, eventId);
  diag("tree-placer", "→ insert", {
    eventId,
    nodeType: "text",
    nodeId: textNode.id,
  });

  ctx.activeTextTarget = textNode as TextTargetNode;
  return true;
}


/** Installs a cumulative reconnect prefix without pretending truncated text was recovered. */
export function applyLiveTextSnapshot(
  event: TextSnapshotEvent,
  ctx: ProcessingContext,
  root: EventTreeNode | null,
): { root: EventTreeNode | null; updated: boolean } {
  ctx.liveTextThroughSeq = Math.max(ctx.liveTextThroughSeq, event.throughLiveSeq);
  let updated = false;

  // A reconnect snapshot is the authoritative set of streams that are still
  // active at throughLiveSeq. In particular, the server advances that fence
  // and returns an empty set after terminal/deletion/disconnect retirement.
  // Remove preserved transient nodes that are absent without touching a
  // durable final that already replaced its stream.
  const snapshotIdentities = new Set(
    event.streams
      .map((stream) => stream.streamIdentity)
      .filter((identity): identity is string => Boolean(identity)),
  );
  for (const identity of [...ctx.liveTextLastSeqByIdentity.keys()]) {
    if (snapshotIdentities.has(identity) || ctx.finalizedTextStreams.has(identity)) continue;
    updated = removeLiveTextNode(identity, ctx, root) || updated;
    ctx.liveTextLastSeqByIdentity.delete(identity);
    ctx.resetRequiredTextStreams.delete(identity);
  }

  for (const stream of event.streams) {
    const identity = stream.streamIdentity;
    if (!identity) continue;
    ctx.liveTextLastSeqByIdentity.set(
      identity,
      Math.max(ctx.liveTextLastSeqByIdentity.get(identity) ?? -1, event.throughLiveSeq),
    );
    const mapKey = liveTextNodeKey(identity);
    const existing = ctx.nodeMap.get(mapKey);
    if (ctx.finalizedTextStreams.has(identity)) continue;

    if (stream.resetRequired || stream.text === null) {
      ctx.resetRequiredTextStreams.add(identity);
      updated = removeLiveTextNode(identity, ctx, root) || updated;
      continue;
    }

    ctx.resetRequiredTextStreams.delete(identity);
    root = ensureRoot(root, ctx);
    if (existing?.type === "text") {
      if (existing.content !== stream.text || existing.completed) updated = true;
      existing.content = stream.text;
      existing.completed = false;
      existing.textCompleted = false;
      ctx.activeTextTarget = existing;
      continue;
    }

    const node = makeNode(`text-live:${identity}`, "text", stream.text, {
      timestamp: Date.parse(stream.updatedAt) / 1000,
    }) as TextTargetNode;
    registerNode(ctx, node);
    ctx.nodeMap.set(`text:${identity}`, node);
    ctx.nodeMap.set(mapKey, node);
    insertNodeInOrder(root, node, 0);
    ctx.activeTextTarget = node;
    updated = true;
  }
  return { root, updated };
}
