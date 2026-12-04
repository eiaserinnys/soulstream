"""카드 채팅 열 검수에서 쓰는 파일 응답과 배치 기록."""
import json
from urllib.parse import urlsplit

from playwright.sync_api import expect
from card2120_desk_fixtures import ago, detail_of
from card2120_desk_probe import CARD_DETAIL

DETAIL_ALLOW = tuple({**item, "why": "대상 안, 기준 미만(읽을 수 있는 부가 정보): " + item["why"].split(": ", 1)[-1]}
                     if item["rule"] == "contrast" and any(selector in item["selector"] for selector in
                         (".v3-card-detail-tabs", ".v3-card-timeline", ".v3-card-check-item-number")) else item
                     for item in CARD_DETAIL)
FILES_ALLOW = tuple({"rule": "contrast", "selector": selector,
                     "why": "대상 밖 기존 결함: 공용 파일 판의 개수와 변경 수치"}
                    for selector in (".v3-session-files-pane .v3-persistent-task-group-count", ".v3-session-files-pane .v3-session-files-diff span"))


def route_sessions(page, cards, fail=False, long_history=False):
    failure_pending = [fail]

    def timeline(route):
        if failure_pending[0]:
            failure_pending[0] = False
            return route.fulfill(status=503, json={"error": "불러오기 실패"})
        turns = [("user_message", "카드 작업대와 알림 말풍선을 함께 정리해 주세요."),
                 ("assistant_message", "목록과 상세를 유지하고 세션 채팅을 오른쪽에 표시했습니다. 좁은 화면에서도 선택한 카드를 유지합니다."),
                 ("user_message", "세 화면 폭에서 동작을 확인해 주세요."),
                 ("assistant_message", "작업을 확인했습니다. 넓은 화면과 좁은 화면의 배치와 입력을 확인했습니다.")]
        if long_history:
            turns *= 20
        messages = [{"id": index + 1, "parent_event_id": None, "event_type": kind, "created_at": ago(2 - index / 4),
                     "payload": {"content": body, "text": body}} for index, (kind, body) in enumerate(turns)]
        return route.fulfill(json={"messages": messages, "next_cursor": None})

    sessions = [{"agentSessionId": card["assigneeSessionId"], "displayName": card["title"], "status": "completed",
                 "eventCount": 2, "createdAt": ago(30), "updatedAt": ago(1), "nodeId": card["nodeId"],
                 "agentId": "seosoyoung", "agentName": "서소영", "folderId": "desk-folder"}
                for card in cards if card.get("assigneeSessionId")]
    path = lambda url: urlsplit(url).path
    page.route(lambda url: path(url) == "/api/sessions", lambda route: route.fulfill(json={"sessions": sessions, "total": len(sessions)}))
    page.route(lambda url: path(url) == "/api/sessions/stream", lambda route: route.fulfill(content_type="text/event-stream", body="event: session_list\ndata: " + json.dumps({"type": "session_list", "sessions": sessions, "total": len(sessions)}, ensure_ascii=False) + "\n\n"))
    for session in sessions:
        sid = session["agentSessionId"]
        page.route(lambda url, target=f"/api/sessions/{sid}": path(url) == target, lambda route, row=session: route.fulfill(json={"session": row, **row}))
        page.route(lambda url, target=f"/api/sessions/{sid}/timeline": path(url) == target,
                   timeline)


def files_fixture(page):
    def respond(route):
        session_id = urlsplit(route.request.url).path.split("/")[3]
        route.fulfill(json={"session_id": session_id, "root": "/workspace/card2187", "node": {"id": "eiaserinnys", "status": "ok"},
                            "snapshot": {"state": "ready", "observed_at": ago(1), "refreshing": False, "branch": "card2187-chat-column", "head": "abc123", "upstream": "origin/main", "ahead": 1, "behind": 0, "truncated": False},
                            "attribution": "partial", "files": [{"path": "client/CardWorkspace.tsx", "git_status": "modified", "orig_path": None, "added": 3, "deleted": 1, "session_added": None, "session_deleted": None, "size": 24, "wrote": True, "read": True, "committed": False, "last_activity_at": None}], "read_only": []})
    page.route(lambda url: urlsplit(url).path.startswith("/api/sessions/") and urlsplit(url).path.endswith("/workspace"), respond)


def release_detail(fake):
    fake.hold_detail = False
    held, fake.held = fake.held, []
    for route in held:
        route.fulfill(json=detail_of(fake.cards[urlsplit(route.request.url).path.split("/")[3]]))


def assert_columns(frames, width):
    expected = {1440: (35, 435, 964), 1200: (None, 16, 724)}[width]
    assert frames and all(frame["mode"] == "column" and
                          (width != 1440 or frame["rail"] == expected[0]) and
                          (frame["detail"], frame["chat"]) == expected[1:] for frame in frames), frames


def files_pane(page):
    return page.locator(".v3-session-files-pane")


def scroll_chat_up(page, pane):
    scroller = pane.locator('[data-virtuoso-scroller="true"]')
    scroller.hover()
    page.mouse.wheel(0, -scroller.bounding_box()["height"])
    page.wait_for_function("""() => {
      const scroller = document.querySelector('[data-testid="v3-card-session-chat"] [data-virtuoso-scroller="true"]');
      return scroller && scroller.scrollTop > 0 && scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight;
    }""")
    return scroller


def assert_files_on_top(page):
    expect(files_pane(page)).to_be_visible()
    assert files_pane(page).evaluate("""el => {
      const b=el.getBoundingClientRect(), hit=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2);
      return !!hit && (el===hit || el.contains(hit));
    }""")
    assert not files_pane(page).evaluate("el => !!el.closest('[inert]')")


LOADING_STATE = """pane => {
  if (!pane?.querySelector('[role="status"][aria-label="대화를 불러오는 중"]')) return null;
  return {title:pane.querySelector('.v3-chat-session-title strong')?.textContent,
          labels:pane.innerText.match(/불러오는 중/g)?.length ?? 0,
          empty:pane.innerText.includes('선택된 세션 없음')};
}"""

UNCACHED_FIRST_FRAME = """el => el.addEventListener('click', () => requestAnimationFrame(() => {
  const pair=document.querySelector('[data-testid="v3-card-workspace"] .v3-card-workspace-pair');
  window.__uncachedFirstFrame={mode:pair?.dataset.cardChat, loading:(""" + LOADING_STATE + """)(pair?.querySelector('[data-testid="v3-card-session-chat"]')), toggle:!!pair?.querySelector('[data-card-chat-toggle]')};
}), {once:true})"""

FILES_FIRST_FRAME = """el => el.addEventListener('click', () => requestAnimationFrame(() => {
  const pane=document.querySelector('.v3-session-files-pane'), b=pane?.getBoundingClientRect();
  const hit=b && document.elementFromPoint(b.x+b.width/2,b.y+b.height/2);
  const chat=document.querySelector('[data-testid="v3-card-session-chat"]');
  window.__filesFirstFrame={filesOnTop:!!pane && !!hit && (pane===hit || pane.contains(hit)) && !pane.closest('[inert]'),
    chatVisibility:chat && getComputedStyle(chat).visibility};
}), {once:true})"""


RECORD_COLUMNS = """() => {
  const frames = window.__card2187frames = [];
  const frame = () => {
    if (window.__card2187frames !== frames) return;
    const q = selector => document.querySelector(selector);
    const x = element => element ? Math.round(element.getBoundingClientRect().left) : null;
    const pane = q('[data-testid="v3-card-session-chat"]');
    frames.push({mode:q('.v3-card-workspace-pair')?.dataset.cardChat || null,
      rail:x(q('[data-testid="v3-card-rail"]')), detail:x(q('.v3-card-workspace-pair .v3-card-detail')),
      chat:x(pane), loading:(""" + LOADING_STATE + """)(pane)});
    requestAnimationFrame(frame);
  }; requestAnimationFrame(frame);
}"""
