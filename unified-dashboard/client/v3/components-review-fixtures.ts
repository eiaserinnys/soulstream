import type { CatalogFolder, SessionSummary } from "@seosoyoung/soul-ui";
import type { CardCheckItem, CardComment, CardDetail, CardNow, CardNowHistoryEntry, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import type { ChatMessage } from "@seosoyoung/soul-ui/lib/flatten-tree";
import type { PlannerFolder } from "./planner-data";

export const reviewTitle = "목록의 안쪽 여백과 긴 한국어 제목, 오른쪽 아이콘과 버튼의 정렬을 함께 확인하는 검수 샘플입니다";
const now = "2026-10-01T00:00:00Z";
export const sampleAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

export function sampleCard(overrides: Partial<CardRow> & Pick<CardRow, "id" | "number" | "title">): CardRow {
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
    createdAt: sampleAgo(240),
    updatedAt: sampleAgo(12),
    statusChangedAt: sampleAgo(12),
    ...overrides,
  };
}

export const reviewSession: SessionSummary = {
  agentSessionId: "components-session", displayName: "세션 행 기본",
  status: "running", eventCount: 1, agentId: "agent-q", agentName: "라온빈",
  nodeId: "node-m", modelLabel: "Quebec", backend: "codex",
  agentPortraitUrl: "/system-portrait.png", createdAt: now, updatedAt: now,
  prompt: "같은 행에서 제목과 미리보기, 초상과 상태를 대조합니다.",
};

export const reviewCard: CardRow = {
  id: "components-card", folderId: "components-folder", title: "카드 행 기본",
  attachments: [],
  request: "샘플을 눌러 보고 입력창에 한 줄과 여러 줄을 작성합니다.", brief: "",
  status: "running", blockedKind: null, blockedDetail: null,
  positionKey: "a", queuePositionKey: null, assigneeKind: "session",
  assigneeAgentId: "agent-q", assigneeUserId: null, assigneeSessionId: reviewSession.agentSessionId,
  nodeId: "node-m", modelPreset: "Quebec", version: 1, archived: false,
  createdAt: now, updatedAt: now,
};

export const reviewCardItems: CardCheckItem[] = [
  { id: 1, title: "요청된 화면 상태가 실제 응답대로 보입니다", state: "todo", result: null, evidence: [], caveat: null, rev: 1, confirmed: null, fixOpen: 0, reopened: null, from: null, createdAt: now, reportedAt: null, display: "todo" },
  { id: 2, title: "세션 카드와 같은 실행 띠가 보입니다", state: "doing", result: "작업 화면에서 실행 중인 항목입니다.", evidence: [], caveat: null, rev: 1, confirmed: null, fixOpen: 0, reopened: null, from: null, createdAt: now, reportedAt: null, display: "doing" },
  { id: 3, title: "보고한 결과가 파란 바탕으로 보입니다", state: "done", result: "완료 결과를 확인할 수 있습니다.", evidence: [{ type: "image", url: "/icon-192.png", label: "완료 화면" }], caveat: null, rev: 1, confirmed: null, fixOpen: 0, reopened: null, from: { commentId: "sample-comment", kind: "comment", at: now }, createdAt: now, reportedAt: now, display: "reported" },
  { id: 4, title: "다시 확인할 항목이 표시됩니다", state: "doing", result: "최신 설명을 읽어 주세요.", evidence: [{ type: "link", url: "/components", label: "설계 설명" }], caveat: null, rev: 2, confirmed: null, fixOpen: 0, reopened: "변경된 화면을 한 번 더 확인해 주세요.", from: null, createdAt: now, reportedAt: now, display: "changed" },
  { id: 5, title: "남겨진 고칠 점이 표시됩니다", state: "doing", result: "대상 댓글이 연결된 항목입니다.", evidence: [], caveat: "입력 폭이 좁은 화면을 확인해 주세요.", rev: 2, confirmed: null, fixOpen: 2, reopened: null, from: null, createdAt: now, reportedAt: now, display: "fix" },
  { id: 6, title: "이미 확인한 항목 하나", state: "done", result: "사용자가 이미 확인했습니다.", evidence: [], caveat: null, rev: 1, confirmed: { at: now, rev: 1 }, fixOpen: 0, reopened: null, from: null, createdAt: now, reportedAt: now, display: "confirmed" },
  { id: 7, title: "요청에서 뺀 항목", state: "dropped", result: "현재 범위에 포함되지 않습니다.", evidence: [{ type: "image", url: "/icon-512.png", label: "제외 근거" }], caveat: null, rev: 1, confirmed: null, fixOpen: 0, reopened: null, from: null, createdAt: now, reportedAt: now, display: "dropped" },
  { id: 8, title: "목록 점에는 잘리지 않고 포함됩니다", state: "todo", result: null, evidence: [], caveat: null, rev: 1, confirmed: null, fixOpen: 0, reopened: null, from: null, createdAt: now, reportedAt: null, display: "todo" },
  { id: 9, title: "긴 설명도 자연스럽게 줄바꿈하며 읽을 수 있습니다", state: "todo", result: "화면이 좁아도 전송 버튼과 다른 글을 밀지 않도록 내용을 나누어 확인합니다.", evidence: [], caveat: null, rev: 1, confirmed: null, fixOpen: 0, reopened: null, from: null, createdAt: now, reportedAt: null, display: "todo" },
  { id: 10, title: "처음 확인한 항목 둘", state: "done", result: "확인함 묶음 안에 표시합니다.", evidence: [], caveat: null, rev: 1, confirmed: { at: now, rev: 1 }, fixOpen: 0, reopened: null, from: null, createdAt: now, reportedAt: now, display: "confirmed" },
  { id: 11, title: "처음 확인한 항목 셋", state: "done", result: "확인함 묶음에 세 항목이 모입니다.", evidence: [], caveat: null, rev: 1, confirmed: { at: now, rev: 1 }, fixOpen: 0, reopened: null, from: null, createdAt: now, reportedAt: now, display: "confirmed" },
];

// #245 C-12 review states: server-projected card attachments (normal image, internal
// file link, an image whose bytes fail to load, and missing/unavailable rows).
// Kept out of reviewCardItems so list-card samples keep their item counts.
export const reviewAttachmentCardItem: CardCheckItem = { id: 12, title: "다른 노드에서 붙인 첨부가 보입니다", state: "done", result: "카드 주소로 읽은 첨부와 실패 상태입니다.", evidence: [
    { type: "image", label: "등록한 화면", url: "/icon-192.png", attachment_id: "review-image",
      descriptor: { attachment_id: "review-image", name: "screen.png", mime_type: "image/png", byte_size: 4096, checksum_sha256: null, width: 192, height: 192, preview_kind: "image", preview_mime_type: "image/png" },
      read_context: { type: "card", id: "components-card" }, previewUrl: "/icon-192.png", originalUrl: "/icon-192.png" },
    { type: "image", label: "읽기 실패 화면", url: "/review-missing-preview.png", attachment_id: "review-broken",
      descriptor: { attachment_id: "review-broken", name: "broken.png", mime_type: "image/png", byte_size: 4096, checksum_sha256: null, width: null, height: null, preview_kind: "image", preview_mime_type: "image/png" },
      read_context: { type: "card", id: "components-card" }, previewUrl: "/review-missing-preview.png", originalUrl: "/review-missing-preview.png" },
    { type: "image", label: "지워진 화면", url: "", attachment_id: "review-missing",
      read_context: { type: "card", id: "components-card" }, availability: "missing", previewUrl: null, originalUrl: "" },
    { type: "link", label: "보고 파일", url: "/components", attachment_id: "review-file",
      descriptor: { attachment_id: "review-file", name: "report.txt", mime_type: "text/plain", byte_size: 512, checksum_sha256: null, width: null, height: null, preview_kind: "text", preview_mime_type: "text/plain" },
      read_context: { type: "card", id: "components-card" }, previewUrl: null, originalUrl: "/components" },
    { type: "link", label: "올리는 중인 파일", url: "", attachment_id: "review-pending",
      read_context: { type: "card", id: "components-card" }, availability: "unavailable", previewUrl: null, originalUrl: "" },
  ], caveat: null, rev: 1, confirmed: null, fixOpen: 0, reopened: null, from: null, createdAt: now, reportedAt: now, display: "reported" };

export const reviewNow: CardNow = {
  text: "요청된 카드 화면을 확인하고 있습니다.", turn: "user", ask: "보고된 결과 두 개를 확인해 주세요.",
  updatedAt: "2026-10-05T08:00:00Z", sessionId: reviewSession.agentSessionId,
};

export const reviewNowHistory: CardNowHistoryEntry[] = [
  { id: "now-1", text: "초기 확인 항목을 정리하고 있습니다.", turn: "agent", ask: "결과를 작성하고 있습니다.", at: "2026-10-05T06:30:00Z" },
  { id: "now-2", text: "사용자가 마지막으로 요청한 것을 확인하고 있습니다.", turn: "user", ask: "확인이 끝나면 완료를 알려 주세요.", at: "2026-10-05T07:00:00Z" },
  { id: "now-3", text: "상황판 이력의 마지막 저장 글입니다.", turn: "outside", ask: null, at: "2026-10-05T07:30:00Z" },
  { id: "now-4", text: reviewNow.text, turn: reviewNow.turn, ask: reviewNow.ask, at: reviewNow.updatedAt },
];

export const reviewNotes: CardComment[] = Array.from({ length: 6 }, (_, index) => ({
  id: `sample-note-${index + 1}`, cardId: reviewCard.id, authorKind: index % 2 ? "user" : "agent",
  authorId: index % 2 ? "sample-user" : "agent-q", sessionId: index % 2 ? null : reviewSession.agentSessionId,
  kind: "note", body: `노트 ${index + 1} · 인계에 필요한 결정과 진행 내용을 기록합니다.`,
  createdAt: `2026-10-05T0${index + 1}:00:00Z`,
}));

export const reviewDetail: CardDetail = {
  card: reviewCard, sessions: [], questions: [], comments: [],
  notes: [], nowHistory: [],
  reports: [{ id: "components-report", title: "말풍선과 첨부 검수", format: "markdown", sessionId: null, createdAt: now,
    body: "긴 한국어 본문이 자연스럽게 줄바꿈되는지 확인합니다.\n\n![검수 이미지](/icon-192.png)\n\n[샘플 첨부 열기](/icon-512.png)" }],
};

// 카드 #1524: 전달 장부에서 실패로 닫힌 이벤트 말풍선 표본과 전달된 표본.
// 마지막 행은 실패 표시가 붙지 않는 대조군이다.
export const reviewDeliveryFailureMessages: ChatMessage[] = [
  {
    id: "review-delivery-failure-long", role: "user",
    treeNodeId: "review-delivery-failure-long", treeNodeType: "user_message",
    inputId: "review-input-failed-long",
    content: "오늘 오후에 진행한 배포 검수 결과를 정리해서 알려주세요. 웹과 앱 양쪽에서 같은 문장이 어떻게 보이는지, 실패 줄과 두 단추가 말풍선 폭 안에서 자연스럽게 이어지는지 함께 확인하는 긴 문장 표본입니다.",
  },
  {
    id: "review-delivery-failure-question", role: "user",
    treeNodeId: "review-delivery-failure-question", treeNodeType: "user_message",
    inputId: "review-input-failed-question",
    content: "???",
  },
  {
    id: "review-delivery-delivered", role: "user",
    treeNodeId: "review-delivery-delivered", treeNodeType: "user_message",
    inputId: "review-input-delivered",
    content: "이 메시지는 전달까지 끝난 표본입니다.",
  },
];

export const reviewFolders: CatalogFolder[] = [
  { id: "components-folder", name: "검수 폴더", parentFolderId: null, sortOrder: 0, status: "open", version: 1, archived: false },
  { id: "components-emoji", name: "👩‍💻 검수 폴더", parentFolderId: null, sortOrder: 2, status: "open", version: 1, archived: false },
  { id: "components-child", name: reviewTitle, parentFolderId: "components-folder", sortOrder: 1, status: "open", version: 1, archived: false },
];

export function reviewFolder(title: string, id: string): PlannerFolder {
  return {
    page: { id, title, daily_date: null, version: 1, metadata: {}, archived: false, created_at: now, updated_at: now },
    blocks: [], stateVector: "", folderId: id, status: "in_progress", assignee: "라온빈",
    contextCount: 0, progress: null, parentFolderId: null, sessionIds: [reviewSession.agentSessionId],
  };
}

export const reviewSessionFiles: import('../../../packages/wire-schema/src/session_workspace').SessionWorkspaceResponse = {
  session_id: 'components-session', root: '/workspace/card1789', node: { id: 'node-m', status: 'ok' },
  snapshot: { state: 'ready', observed_at: '2026-11-22T15:12:00Z', refreshing: false, branch: 'card1789-files-dashboard', head: 'abc123', upstream: 'origin/main', ahead: 1, behind: 0, truncated: false },
  attribution: 'partial',
  files: [
    { path: 'soul-server-ts/src/config.ts', git_status: 'modified', orig_path: null, added: 3, deleted: 1, session_added: null, session_deleted: null, size: 24, wrote: false, read: false, committed: false, last_activity_at: null },
    { path: 'soul-server-ts/src/upstream/event_outbox_types.ts', git_status: null, orig_path: null, added: null, deleted: null, session_added: 142, session_deleted: 27, size: 24, wrote: true, read: false, committed: true, last_activity_at: null },
    { path: 'soul-server-ts/src/upstream/event_outbox.ts', git_status: 'modified', orig_path: null, added: 42, deleted: 18, session_added: null, session_deleted: null, size: 24, wrote: true, read: true, committed: false, last_activity_at: null },
    { path: 'soul-server-ts/src/upstream/outbox_retry.ts', git_status: 'untracked', orig_path: null, added: 33, deleted: 0, session_added: null, session_deleted: null, size: 24, wrote: true, read: false, committed: false, last_activity_at: null },
  ],
  read_only: [{ path: 'soul-server-ts/src/upstream/dispatcher.ts', size: null, last_read_at: null }],
};

export const reviewSessionFileHistory: import('../../../packages/wire-schema/src/session_workspace').SessionWorkspaceSessionDiffResponse = {
  path: 'session.ts', unrecorded: 0, truncated: false,
  edits: [
    {at:'2026-11-22T15:12:00Z',tool:'Edit',kind:'edit',text:'@@ @@\n 같은 줄\n-이전 내용\n+바뀐 내용',line_numbers:false,replace_all:false},
    {at:'2026-11-22T15:13:00Z',tool:'Write',kind:'write',text:'@@ -0,0 +1,2 @@\n+첫 줄\n+둘째 줄',line_numbers:true,replace_all:false},
    {at:'2026-11-22T15:14:00Z',tool:'file_change',kind:'edit',text:'@@ -10,1 +10,1 @@\n-old\n+new',line_numbers:true,replace_all:false},
  ],
};
