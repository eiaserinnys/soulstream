import { dialoguesFolders } from "./dialogues-api-fixtures";

const now = "2026-10-03T00:00:00Z";
const folder = dialoguesFolders[0]!;

export const SAMPLE_RECENT_QUERIES = [
  "세션 검색",
  "아주 긴 검색어가 최근 검색 칩 안에서도 넘치지 않고 말줄임으로 처리되는지 확인하는 표본",
  "원문 보기",
];
export const SAMPLE_RECENT_SESSION_IDS = [
  "search-sample-nameless",
  "components-session",
  "search-sample-messages-only",
];

const sessionRows = [
  {
    session_id: "search-sample-nameless",
    agent_session_id: "search-sample-nameless",
    title: "",
    status: "running",
    backend: "codex",
    agent_name: "라온빈",
    folder_id: folder.id,
    folder_name: folder.name,
    created_at: now,
    updated_at: now,
    review_required: true,
    prompt: "이름 없는 세션의 다중 일치를 확인합니다.",
  },
  {
    session_id: "search-sample-messages-only",
    agent_session_id: "search-sample-messages-only",
    display_name: "대화 일치 세션",
    status: "completed",
    backend: "codex",
    agent_name: "라온빈",
    folder_id: folder.id,
    folder_name: folder.name,
    created_at: now,
    updated_at: now,
    prompt: "이벤트 결과만 있는 세션의 보충 이름을 확인합니다.",
  },
  {
    session_id: "components-session",
    agent_session_id: "components-session",
    display_name: "세션 행 기본 제목이 아주 길어져도 좁은 화면에서 말줄임으로 처리되는지 확인하는 검수용 세션 이름",
    status: "running",
    backend: "codex",
    agent_name: "라온빈",
    folder_id: folder.id,
    folder_name: folder.name,
    created_at: now,
    updated_at: now,
  },
];

const sessionResults = [
  {
    session_id: "search-sample-nameless",
    card_id: null,
    card_number: null,
    card_title: "검색대 적용",
    card_status: "working",
    folder_id: folder.id,
    node_id: "sample-node",
    status: "running",
    created_at: now,
    backend: "codex",
    agent_name: "라온빈",
    review_required: true,
    title: "",
    excerpt: "세션 검색 창의 결과 행을 확인합니다.",
    updated_at: now,
    folder_name: folder.name,
    parent_session_id: null,
    best_match: {
      event_id: 101,
      match_source: "message",
      excerpt: "세션 검색 결과의 첫 일치입니다.",
      event_type: "assistant",
    },
    evidence: [
      { source: "message", event_id: 102, excerpt: "세션 검색 창의 사고 일치입니다.", event_type: "thinking" },
      { source: "message", event_id: 103, excerpt: "세션 검색에서 도구 일치를 확인합니다.", event_type: "tool" },
    ],
    session_url: "/?session=search-sample-nameless",
  },
  {
    session_id: "components-session",
    card_id: null,
    card_number: null,
    card_title: null,
    card_status: null,
    folder_id: folder.id,
    node_id: "sample-node",
    status: "running",
    created_at: now,
    backend: "codex",
    agent_name: "라온빈",
    review_required: false,
    title: "세션 행 기본 제목이 아주 길어져도 좁은 화면에서 말줄임으로 처리되는지 확인하는 검수용 제목",
    excerpt: "같은 행에서 제목과 발췌를 대조합니다.",
    updated_at: now,
    folder_name: folder.name,
    parent_session_id: null,
    best_match: {
      event_id: null,
      match_source: "session_title",
      excerpt: "세션 행 기본",
      event_type: null,
    },
    evidence: [],
    session_url: "/?session=components-session",
  },
];

const eventResults = [
  {
    session_id: "search-sample-messages-only",
    event_id: 201,
    score: 1,
    preview: "세션 검색 결과의 발췌 줄입니다.",
    event_type: "assistant",
    match_source: "message",
  },
  {
    session_id: "search-sample-messages-only",
    event_id: 202,
    score: 0.9,
    preview: "세션 검색 창에서 사고 일치를 펼칩니다.",
    event_type: "thinking",
    match_source: "message",
  },
  {
    session_id: "components-session",
    event_id: 203,
    score: 0.8,
    preview: "세션 행 기본에서 찾은 일치입니다.",
    event_type: "assistant",
    match_source: "message",
  },
];

export type SearchDeskSampleState = "normal" | "empty" | "error" | "loading" | "source-error";

export async function searchDeskSampleRoute(
  path: string,
  method: string,
  state: string = "normal",
): Promise<Response | null> {
  if (path === "/api/cards/search" && method === "GET") {
    if (state === "error") return Response.json({}, { status: 503 });
    if (state === "loading") await new Promise(resolve => setTimeout(resolve, 5000));
    return Response.json({ truncated: false, results: state === "empty" ? [] : [{
      id: "sample-card-search",
      number: 4123,
      title: "Release checklist for the international dashboard and its workspace search panel",
      folderId: folder.id,
      folderName: folder.name,
      status: "running",
      archived: false,
      now: { text: "Checking workspace search", ask: null },
      assigneeKind: null,
      assigneeAgentId: null,
      assigneeSessionId: null,
      updatedAt: now,
      matchSource: "request",
      exactNumberPin: false,
      snippet: "Release the dashboard after checking the four search translations and keyboard navigation.",
    }] });
  }
  if (path === "/api/admin/settings/search-index-retention") {
    return Response.json({ toolIndexRetentionDays: 7 });
  }
  if (path === "/api/sessions" && method === "GET") {
    return Response.json({ sessions: sessionRows, total: sessionRows.length });
  }
  if (method === "GET" && /^\/api\/sessions\/[^/]+\/events\/[^/]+$/.test(path)) {
    if (state === "source-error") {
      return Response.json({ detail: "이벤트를 불러오지 못했습니다." }, { status: 503 });
    }
    const eventId = Number(decodeURIComponent(path.split("/").pop() ?? ""));
    return Response.json({
      id: Number.isFinite(eventId) ? eventId : 0,
      event: {
        id: Number.isFinite(eventId) ? eventId : 0,
        event_type: "assistant",
        content: "세션 검색대 원문 보기 표본입니다. 단건 이벤트 조회로 가져온 본문을 미리보기 안에 보여 줍니다.",
      },
    });
  }
  if (path === "/cogito/search" || (path === "/api/team-search" && method === "GET")) {
    if (state === "error") {
      return Response.json({ detail: "검색을 처리하지 못했습니다." }, { status: 503 });
    }
    if (state === "loading") await new Promise((resolve) => setTimeout(resolve, 5000));
    if (path === "/api/team-search") {
      const session = sessionRows[1]!;
      return Response.json({
        results: state === "empty" ? [] : [{
          kind: "session",
          id: session.session_id,
          title: session.display_name,
          excerpt: eventResults[0]!.preview,
          folder_name: session.folder_name,
          updated_at: session.updated_at,
        }],
        sources: ["atom", "document", "page", "card", "session"].map(kind => ({
          kind, status: "complete", reason: null,
        })),
      });
    }
    if (state === "empty") {
      return Response.json({ results: [], navigation_results: [], session_results: [] });
    }
    return Response.json({
      results: eventResults,
      navigation_results: [],
      session_results: sessionResults,
    });
  }
  return null;
}
