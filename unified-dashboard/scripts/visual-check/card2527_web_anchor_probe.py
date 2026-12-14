"""카드 #2527 검색대 앵커 모드 웹 화면 검수. screen-probe 시나리오이며 빌드한 unified-dashboard/dist를 띄운다.

    pnpm --dir unified-dashboard run build
    python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
        unified-dashboard/scripts/visual-check/card2527_web_anchor_probe.py --out <캡처 폴더>

/timeline 가로채기가 before, after, around를 서버 계약대로 흉내 낸다(약 3,000건, 표적은 최신에서
2,500건쯤 전, 같은 세션 안 먼 일치 둘 이상, 창 경계를 걸치는 도구 한 쌍).
"""
import functools
import json
import re
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

DIST = Path(__file__).resolve().parents[2] / "dist"
NOW = "2026-12-13T01:30:00.000Z"
SESSION = "session-anchor"
CHAT = '[data-slot="chat-root"]'
SCROLLER = f'{CHAT} [data-virtuoso-scroller="true"]'
RING = ".chat-focus-ring"
JUMP = '[data-slot="chat-jump-latest"]'
BAND = '[data-slot="search-band"]'
ORIGINAL = '[data-slot="chat-search-original"]'
ORIGINAL_TOGGLE = ".chat-original-toggle"

TOTAL = 3000
TARGET = 501
SECOND = 1201
THIRD = 2201
MISSING = 999999
LATEST = 3000
ANSWER = "표적 응답 501"
SECOND_TEXT = "다른 일치 응답 1201"
LIVE_TEXT = "실시간으로 도착한 응답입니다."
LIVE_ID = 3001
QUERY = "표적"

INIT_SCRIPT = """
localStorage.setItem('soul-dashboard-theme', '__THEME__');
localStorage.setItem('ls.webglGlass', '0');
Object.defineProperty(navigator.serviceWorker, 'register', { configurable: true,
  value: async () => ({ update: async () => undefined, active: null, installing: null,
    addEventListener: () => undefined, removeEventListener: () => undefined }) });
Object.defineProperty(navigator.serviceWorker, 'controller', { configurable: true, get: () => null });
"""

NODES = [{"nodeId": "node-a", "host": "localhost", "port": 3105, "status": "connected",
          "capabilities": {}, "connectedAt": 0, "sessionCount": 1}]
SUMMARY = {"agentSessionId": SESSION, "folderId": "folder-1", "status": "running", "sessionType": "claude",
           "createdAt": NOW, "updatedAt": NOW, "nodeId": "node-a", "agentId": "agent-a",
           "agentName": "검수원", "displayName": "앵커 모드 검수 세션"}
FOLDER = {"id": "folder-1", "name": "검수 폴더", "sortOrder": 1, "parentFolderId": None,
          "projectPageId": "page-1", "projectPageVersion": 1, "status": "open", "version": 1,
          "archived": False, "settings": {}}
PAGE = {"id": "page-1", "title": "검수 폴더", "daily_date": None, "version": 1, "archived": False,
        "metadata": {"starred": False}, "created_at": NOW, "updated_at": NOW}
PERSISTENT_SETTINGS = {
    "default_model": {"model_preset": "default", "reasoning_effort": None},
    "fallback_models": [],
    "show_generation_separator": True,
    "show_character": False,
    "show_jev_candidates": False,
    "show_work_details": True,
    "notify_node_connected": False,
    "animate_character": False,
    "turn_usage_mode": "collapsed",
    "show_turn_usage": False,
}
PERSISTENT = {
    "session_id": SESSION, "display_name": "앵커 모드 PAS", "node_id": "node-a",
    "folder_id": "folder-1", "agent_id": "agent-a", "agent_name": "검수원",
    "persistent": True, "settings": PERSISTENT_SETTINGS,
    "runtime": {"current_model": {"model_preset": "default", "reasoning_effort": None, "model": "claude"},
                "pending": None},
}
PERSISTENT_LIST = {"sessions": [PERSISTENT], "total": 1, "create_defaults": {
    "node_id": "node-a", "preferred_agent_id": "agent-a", "settings": PERSISTENT_SETTINGS,
    "initial_instruction": "", "unavailable_reason": None}}
SEARCH_SESSION_RESULT = {
    "session_id": SESSION, "card_id": None, "card_number": None, "card_title": None,
    "card_status": None, "folder_id": "folder-1", "node_id": "node-a", "status": "running",
    "created_at": NOW, "backend": "claude", "agent_name": "검수원", "review_required": False,
    "title": "앵커 모드 검수 세션", "excerpt": ANSWER, "updated_at": NOW, "folder_name": "검수 폴더",
    "parent_session_id": None,
    "best_match": {"event_id": TARGET, "match_source": "message", "excerpt": ANSWER,
                   "event_type": "assistant_message"},
    "evidence": [
        {"source": "message", "event_id": SECOND, "excerpt": SECOND_TEXT,
         "event_type": "assistant_message"},
        {"source": "message", "event_id": THIRD, "excerpt": "셋째 먼 일치 응답 2201",
         "event_type": "assistant_message"},
    ],
    "session_url": f"/?session={SESSION}&event={TARGET}",
}


def created_at(event_id):
    hours, rest = divmod(event_id, 3600)
    minutes, seconds = divmod(rest, 60)
    return f"2026-01-01T{hours:02d}:{minutes:02d}:{seconds:02d}.000Z"


def message(event_id):
    row = {"id": event_id, "parent_event_id": None, "created_at": created_at(event_id)}
    if event_id == 550:
        return {**row, "event_type": "tool_start", "payload": {
            "type": "tool_start", "tool_name": "Grep", "tool_input": {"pattern": "창 경계"},
            "tool_use_id": "tool-edge", "timestamp": event_id}}
    if event_id == 551:
        return {**row, "event_type": "tool_result", "payload": {
            "type": "tool_result", "tool_use_id": "tool-edge",
            "result": {"content": "창 경계를 걸친 도구 결과"}, "timestamp": event_id}}
    if event_id == 650:
        return {**row, "event_type": "tool_start", "payload": {
            "type": "tool_start", "tool_name": "Read", "tool_input": {"file_path": "/tmp/after"},
            "tool_use_id": "tool-after", "timestamp": event_id}}
    if event_id == 651:
        return {**row, "event_type": "tool_result", "payload": {
            "type": "tool_result", "tool_use_id": "tool-after",
            "result": {"content": "아래로 받은 쪽 도구 결과"}, "timestamp": event_id}}
    if event_id == TARGET:
        return {**row, "event_type": "assistant_message", "payload": {
            "type": "assistant_message", "content": ANSWER + " — 검색대가 찾은 아주 오래된 말풍선의 본문입니다.",
            "timestamp": event_id}}
    if event_id == SECOND:
        return {**row, "event_type": "assistant_message", "payload": {
            "type": "assistant_message", "content": SECOND_TEXT + " — 결과 띠로 옮겨 간 먼 일치입니다.",
            "timestamp": event_id}}
    if event_id == THIRD:
        return {**row, "event_type": "assistant_message", "payload": {
            "type": "assistant_message", "content": "셋째 먼 일치 응답 2201 — 결과 띠의 다른 일치입니다.",
            "timestamp": event_id}}
    if event_id == LATEST:
        return {**row, "event_type": "assistant_message", "payload": {
            "type": "assistant_message", "content": "최신 응답 3000 — 대화의 가장 새 쪽 끝입니다.",
            "timestamp": event_id}}
    if event_id % 2 == 0:
        return {**row, "event_type": "user_message", "payload": {
            "type": "user_message", "text": f"질문 {event_id} — 대화의 한 줄입니다.", "timestamp": event_id}}
    return {**row, "event_type": "assistant_message", "payload": {
        "type": "assistant_message", "content": f"응답 {event_id} — 대화의 한 줄입니다.", "timestamp": event_id}}


EVENTS = [message(event_id) for event_id in range(1, TOTAL + 1)]
BY_ID = {row["id"]: row for row in EVENTS}
INDEX_BY_ID = {row["id"]: index for index, row in enumerate(EVENTS)}


def row_cursor(row):
    return f"{row['created_at']},{row['id']}"


def parse_cursor(cursor):
    timestamp, _, raw_id = cursor.rpartition(",")
    return timestamp, int(raw_id)


def paired_result(row):
    tool_use_id = row["payload"].get("tool_use_id")
    if tool_use_id is None:
        return None
    for candidate in EVENTS[row["id"]:]:
        if candidate["event_type"] == "tool_result" and candidate["payload"].get("tool_use_id") == tool_use_id:
            return candidate
    return None


def paired_start(row):
    tool_use_id = row["payload"].get("tool_use_id")
    if tool_use_id is None:
        return None
    for candidate in reversed(EVENTS[:row["id"] - 1]):
        if candidate["event_type"] == "tool_start" and candidate["payload"].get("tool_use_id") == tool_use_id:
            return candidate
    return None


def around_page(event_id, limit=100):
    index = INDEX_BY_ID[event_id]
    newer_side = (limit + 1) // 2
    start = max(0, index - (limit - newer_side))
    end = min(TOTAL, index + newer_side)
    rows = EVENTS[start:end]
    messages = list(reversed(rows))
    if rows and rows[-1]["event_type"] == "tool_start":
        result = paired_result(rows[-1])
        if result is not None and result["id"] > rows[-1]["id"]:
            messages.insert(0, result)
    next_cursor = row_cursor(rows[0]) if start > 0 else None
    newer_cursor = row_cursor(rows[-1]) if end < TOTAL else None
    return {"messages": messages, "next_cursor": next_cursor, "newer_cursor": newer_cursor}


def before_page(cursor, limit=100):
    timestamp, cursor_id = parse_cursor(cursor)
    older = [row for row in EVENTS if (row["created_at"], row["id"]) < (timestamp, cursor_id)]
    rows = older[-limit:]
    messages = list(reversed(rows))
    if rows and rows[0]["event_type"] == "tool_result":
        start = paired_start(rows[0])
        if start is not None and start["id"] < rows[0]["id"]:
            messages.append(start)
    next_cursor = row_cursor(rows[0]) if rows and INDEX_BY_ID[rows[0]["id"]] > 0 else None
    return {"messages": messages, "next_cursor": next_cursor}


def after_page(cursor, limit=100):
    timestamp, cursor_id = parse_cursor(cursor)
    newer = [row for row in EVENTS if (row["created_at"], row["id"]) > (timestamp, cursor_id)]
    rows = newer[:limit]
    messages = list(reversed(rows))
    if rows and rows[-1]["event_type"] == "tool_start":
        result = paired_result(rows[-1])
        if result is not None and result["id"] > rows[-1]["id"]:
            messages.insert(0, result)
    newer_cursor = row_cursor(rows[-1]) if rows and INDEX_BY_ID[rows[-1]["id"]] < TOTAL - 1 else None
    return {"messages": messages, "next_cursor": None, "newer_cursor": newer_cursor}


def latest_page(limit=100):
    rows = EVENTS[-limit:]
    return {"messages": list(reversed(rows)),
            "next_cursor": row_cursor(rows[0]) if len(EVENTS) > limit else None}


def sse(event, payload, event_id=None):
    identifier = f"id: {event_id}\n" if event_id is not None else ""
    return f"event: {event}\n{identifier}data: {json.dumps(payload, ensure_ascii=False)}\n\n"


def require(condition, message):
    if not condition:
        raise AssertionError(message)


class SpaHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        if not Path(urlparse(self.path).path).suffix:
            self.path = "/index.html"
        return super().do_GET()


def serve_spa(probe, directory):
    handler = functools.partial(SpaHandler, directory=str(Path(directory).resolve()))
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    probe.servers.append(server)
    return f"http://127.0.0.1:{server.server_port}"


class Server:
    def __init__(self):
        self.hold_around = False
        self.around_routes = []
        self.fail_around = False
        self.hold_after_after = None
        self.after_routes = []
        self.fail_after = False
        self.live = []
        self.around_calls = 0
        self.before_calls = 0
        self.after_calls = 0
        self.latest_calls = 0
        self.timeline_urls = []
        self.held_posts = []
        self.fail_intervene = False
        self.search_calls = 0
        # 가짜 대화 스트림은 본문을 보내고 끊기므로 앱이 3초마다 다시 붙고, 그때마다 머리 줄의
        # 연결 칩이 잠깐 사라져 좁은 폭에서 목록 높이가 흔들린다. 아래 끝 자리를 재는 장면은
        # 두 번째 연결부터 붙잡아 머리 줄을 멈춘다.
        self.hold_stream_reconnect = False
        self.stream_calls = 0
        self.stream_routes = []

    def stream(self, route, body):
        route.fulfill(status=200, content_type="text/event-stream",
                      body="retry: 250\n\n" + body)

    def __call__(self, route):
        request = route.request
        parsed = urlparse(request.url)
        path = parsed.path
        method = request.method
        static = {
            "/api/auth/config": {"authEnabled": False, "devModeEnabled": False},
            "/api/auth/status": {"authenticated": True, "user": None},
            "/api/health": {"healthy": True, "ready": True, "draining": False, "build_id": "dev"},
            "/api/nodes": {"nodes": NODES},
            "/api/config/settings": {"categories": []},
            "/api/ui-events/config": {"enabled": False},
            "/api/persistent-sessions": PERSISTENT_LIST,
            "/api/sessions/folder-counts": {"counts": {}},
            "/api/cards": {"cards": []},
            "/api/folders": {"folders": [FOLDER], "sessions": {}},
            "/api/folders/folder-1": {"folder": FOLDER, "sections": [], "items": []},
            "/api/planner/today": {"attention": [], "running": [], "queued": [], "reviewSessionIds": []},
            "/api/planner/starred-folders": {"items": [], "nextCursor": None},
            "/api/planner/folders/folder-1": {
                "cards": [], "folder": FOLDER, "page": PAGE, "blocks": [], "sections": [], "items": [],
                "subfolders": {"items": [], "nextCursor": None},
                "sessions": {"items": [{**SUMMARY, "eventCount": TOTAL}], "nextCursor": None}},
            "/api/pages/page-1": {"page": PAGE, "blocks": []},
            "/api/board-items": {"boardItems": []},
            "/api/admin/settings/search-index-retention": {"toolIndexRetentionDays": 30},
        }
        if method == "GET" and path in static:
            return route.fulfill(json=static[path])
        if path == "/api/persistent-sessions" and method == "POST":
            return route.fulfill(json={"session": PERSISTENT, "creation": "started", "warnings": []})
        if path == f"/api/persistent-sessions/{SESSION}":
            return route.fulfill(json={"session": PERSISTENT})
        if path == f"/api/persistent-sessions/{SESSION}/instructions":
            return route.fulfill(json={"instructions": []})
        if path == f"/api/persistent-sessions/{SESSION}/reports":
            return route.fulfill(json={"ok": True, "changed": False, "entries": [], "persistent_report": []})
        if path == "/cogito/search":
            self.search_calls += 1
            return route.fulfill(json={"results": [], "session_results": [SEARCH_SESSION_RESULT],
                                       "navigation_results": []})
        if path == "/api/nodes/stream":
            return self.stream(route, sse("snapshot", NODES))
        if path == "/api/sessions/stream":
            return self.stream(route, sse("session_list", {
                "type": "session_list", "sessions": [SUMMARY], "total": 1}))
        if path == "/api/sessions" and method == "GET":
            return route.fulfill(json={"sessions": [SUMMARY], "total": 1})
        if path == f"/api/sessions/{SESSION}":
            return route.fulfill(json={"session": SUMMARY, "eventCount": TOTAL})
        if path == f"/api/sessions/{SESSION}/events":
            self.stream_calls += 1
            if self.hold_stream_reconnect and self.stream_calls > 1:
                self.stream_routes.append(route)
                return None
            body = sse("history_sync", {
                "type": "history_sync", "last_event_id": LIVE_ID if self.live else LATEST,
                "is_live": True, "status": "running"})
            for event in self.live:
                body += sse("assistant_message", event["payload"], event["id"])
            return self.stream(route, body)
        if path == f"/api/sessions/{SESSION}/intervene" and method == "POST":
            if self.fail_intervene:
                return route.fulfill(status=500, json={"error": {"code": "SEND_FAILED", "message": "boom"}})
            self.held_posts.append(route)
            return None
        if path == f"/api/sessions/{SESSION}/timeline":
            query = parse_qs(parsed.query)
            self.timeline_urls.append(request.url)
            if "around" in query:
                self.around_calls += 1
                raw = query.get("around", [""])[0]
                event_id = int(raw) if raw.isdigit() else None
                if self.fail_around:
                    return route.fulfill(status=500, json={"error": {"code": "TIMELINE_FAILED",
                                                                    "message": "boom"}})
                if event_id is None or event_id not in BY_ID or event_id == MISSING:
                    return route.fulfill(status=404, json={"error": {
                        "code": "SESSION_EVENT_NOT_FOUND", "message": "not found"}})
                if self.hold_around:
                    self.around_routes.append(route)
                    return None
                return route.fulfill(json=around_page(event_id))
            if "after" in query:
                self.after_calls += 1
                if self.fail_after:
                    return route.fulfill(status=500, json={"error": {"code": "TIMELINE_FAILED",
                                                                    "message": "boom"}})
                if self.hold_after_after is not None and self.after_calls > self.hold_after_after:
                    self.after_routes.append(route)
                    return None
                after = query.get("after", [""])[0]
                if not re.fullmatch(r".+,\d+", after):
                    return route.fulfill(status=400, json={"error": {"code": "INVALID_QUERY",
                                                                    "message": "bad cursor"}})
                return route.fulfill(json=after_page(after))
            if "before" in query:
                self.before_calls += 1
                return route.fulfill(json=before_page(query.get("before", [""])[0]))
            self.latest_calls += 1
            return route.fulfill(json=latest_page())
        match = re.fullmatch(rf"/api/sessions/{SESSION}/events/(\d+)", path)
        if match:
            event_id = int(match.group(1))
            row = BY_ID.get(event_id)
            if row is None:
                return route.fulfill(status=404, json={"error": {
                    "code": "SESSION_EVENT_NOT_FOUND", "message": "not found"}})
            return route.fulfill(json={"id": event_id, "event": row["payload"]})
        return route.fulfill(json={})


def scenario(probe):
    url = probe.serve(DIST)
    probe.context_options(locale="ko-KR", reduced_motion="reduce")
    servers = {}

    def before(context, ctx):
        server = Server()
        servers[id(context)] = server
        context.add_init_script(INIT_SCRIPT.replace("__THEME__", ctx["theme"]))
        context.route("**/api/**", server)
        context.route("**/cogito/**", server)

    probe.before_page(before)

    def server_of(page):
        return servers[id(page.context)]

    def settle(page):
        page.evaluate("() => document.fonts.ready")
        page.wait_for_timeout(400)

    def chat_root(page):
        return page.locator(CHAT).filter(visible=True).first

    def ring(page):
        return chat_root(page).locator(RING).filter(visible=True)

    def scroller(page):
        return page.locator(SCROLLER).filter(visible=True).first

    def open_chat_tab(page):
        if page.viewport_size["width"] > 760:
            return
        tab = page.get_by_test_id("v3-mobile-tab-chat").first
        try:
            tab.wait_for(timeout=15000)
        except Exception:
            return
        for _ in range(8):
            if tab.get_attribute("aria-selected") == "true":
                page.wait_for_timeout(300)
                return
            tab.click()
            page.wait_for_timeout(1000)

    def open_anchor(page, ctx, event_id=TARGET, wait_text=ANSWER, timeout=30000):
        page.goto(f"{ctx['base_url'] or url}/?session={SESSION}&event={event_id}")
        open_chat_tab(page)
        if wait_text is not None:
            chat_root(page).get_by_text(wait_text).first.wait_for(timeout=timeout)
        settle(page)

    def ring_at(page, text):
        target = ring(page).filter(has_text=text).first
        target.wait_for(timeout=30000)
        return target

    def first_item_index(page):
        return int(chat_root(page).get_attribute("data-chat-first-item-index"))

    def item_count(page):
        return int(chat_root(page).get_attribute("data-chat-item-count"))

    def scroll_to_top(page):
        panel = scroller(page)
        panel.hover()
        for _ in range(10):
            page.mouse.wheel(0, -1200)
            page.wait_for_timeout(100)
        panel.evaluate("el => { el.scrollTop = 0; el.dispatchEvent(new Event('scroll', { bubbles: true })); }")
        page.mouse.wheel(0, -400)
        page.wait_for_timeout(250)

    def scroll_to_bottom(page):
        panel = scroller(page)
        panel.hover()
        for _ in range(10):
            page.mouse.wheel(0, 1200)
            page.wait_for_timeout(100)
        panel.evaluate("el => { el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event('scroll', { bubbles: true })); }")
        page.mouse.wheel(0, 400)
        page.wait_for_timeout(250)

    def wait_around(page, server, expected=1):
        for _ in range(120):
            if server.around_calls >= expected:
                return
            page.wait_for_timeout(100)
        require(server.around_calls >= expected, f"around 요청 {server.around_calls} < {expected}")

    def require_no_jump(page):
        require(chat_root(page).locator(JUMP).count() == 0, "최신으로 단추가 평소 모드에 남음")

    def require_jump(page):
        button = chat_root(page).locator(JUMP).first
        button.wait_for(timeout=30000)
        return button

    def require_at_bottom(page):
        at_bottom = scroller(page).evaluate(
            "el => el.scrollHeight - el.scrollTop - el.clientHeight <= 2")
        require(at_bottom, "맨 아래가 아님")

    def arrival(page, ctx):
        server = server_of(page)
        open_anchor(page, ctx)
        target = ring_at(page, ANSWER)
        require_jump(page)
        require(server.around_calls == 1, f"around 요청 {server.around_calls}회(크롤 없이 한 번이어야 함)")
        require(server.before_calls == 0, f"before 크롤 {server.before_calls}회")
        require(any("limit=100" in called and "around=501" in called for called in server.timeline_urls),
                "around 요청에 표적과 limit=100이 없음")
        require(ANSWER in target.text_content(), "고리가 표적 말풍선에 없음")
        require_no_banner(page)
        marker = chat_root(page).get_attribute("data-chat-presentation")
        require(marker is None, f"기본 화면이 원고형으로 표시됨: {marker}")

    def require_footer_clear_of_jump(page, last_selector_text):
        """아래 끝 상태 묶음과 떠 있는 「최신으로」 단추 사이가 묶음 안 간격보다 넓게 떨어져 있다."""
        geo = page.evaluate("""(lastText) => {
          const root = [...document.querySelectorAll('[data-slot="chat-root"]')].find(el => el.getClientRects().length > 0);
          const pill = root.querySelector('[data-slot="chat-jump-latest"]').getBoundingClientRect();
          const all = [...root.querySelectorAll('p, span, button')].filter(el => el.getClientRects().length > 0);
          const last = all.filter(el => el.textContent.trim() === lastText).map(el => el.getBoundingClientRect()).at(-1);
          const notice = root.querySelector('[data-slot="chat-history-notice"]')?.getBoundingClientRect() ?? null;
          return { pillTop: pill.top, lastTop: last?.top ?? null, lastBottom: last?.bottom ?? null,
                   noticeBottom: notice?.bottom ?? null };
        }""", last_selector_text)
        require(geo["lastBottom"] is not None, f"아래 끝 상태 「{last_selector_text}」를 찾지 못함")
        gap = geo["pillTop"] - geo["lastBottom"]
        require(gap >= 16, f"아래 끝 상태와 최신으로 단추 사이 {gap:.1f}px(16 미만이라 한 묶음처럼 붙어 보임)")
        if geo["noticeBottom"] is not None:
            inner = geo["lastTop"] - geo["noticeBottom"]
            require(gap > inner, f"묶음 사이 {gap:.1f}px가 묶음 안 {inner:.1f}px보다 넓지 않음")

    def hold_header_still(page, server):
        """대화 스트림 재연결이 붙잡혀 머리 줄 연결 칩이 더 바뀌지 않을 때까지 기다린다."""
        for _ in range(100):
            if server.stream_routes:
                break
            page.wait_for_timeout(100)
        require(server.stream_routes, "대화 스트림 재연결이 붙잡히지 않음")
        page.wait_for_timeout(300)

    def require_no_banner(page):
        require(chat_root(page).get_by_text("새 메시지", exact=False).count() == 0, "새 메시지 배너가 뜸")

    def around_loading(page, ctx):
        server = server_of(page)
        server.hold_around = True
        page.goto(f"{ctx['base_url'] or url}/?session={SESSION}&event={TARGET}")
        open_chat_tab(page)
        chat_root(page).get_by_text("대화를 불러오는 중").first.wait_for(timeout=30000)
        for _ in range(80):
            if server.around_routes:
                break
            page.wait_for_timeout(100)
        require(server.around_routes, "around 요청이 붙잡히지 않음")
        require_jump(page)
        require_no_banner(page)

    def older_loaded(page, ctx):
        server = server_of(page)
        open_anchor(page, ctx)
        ring_at(page, ANSWER)
        baseline = item_count(page)
        scroll_to_top(page)
        for _ in range(80):
            if server.before_calls >= 1 and item_count(page) > baseline:
                break
            page.wait_for_timeout(100)
        require(server.before_calls >= 1, "위로 받기(before) 요청이 없음")
        require(item_count(page) > baseline, "위로 받은 뒤 항목이 늘지 않음")
        page.wait_for_timeout(300)
        require_jump(page)

    def newer_loading(page, ctx):
        server = server_of(page)
        server.hold_stream_reconnect = True
        server.hold_after_after = 0
        open_anchor(page, ctx)
        ring_at(page, ANSWER)
        for _ in range(120):
            if server.after_calls >= 1:
                break
            scroll_to_bottom(page)
            page.wait_for_timeout(100)
        require(server.after_calls >= 1, "아래 받기(after) 요청이 없음")
        require(server.after_routes, "after 요청이 붙잡히지 않음")
        hold_header_still(page, server)
        scroll_to_bottom(page)
        chat_root(page).get_by_text("이후 대화를 불러오는 중").first.wait_for(timeout=30000)
        require(chat_root(page).get_by_text("이전 대화를 불러오는 중").count() == 0,
                "아래로 받는 중인데 이전 대화 문구를 씀")
        require_jump(page)
        require_no_banner(page)
        require_footer_clear_of_jump(page, "이후 대화를 불러오는 중")

    def newer_loaded(page, ctx):
        server = server_of(page)
        open_anchor(page, ctx)
        ring_at(page, ANSWER)
        baseline = item_count(page)
        baseline_index = first_item_index(page)
        scroll_to_bottom(page)
        for _ in range(100):
            if server.after_calls >= 1 and item_count(page) > baseline:
                break
            scroll_to_bottom(page)
            page.wait_for_timeout(120)
        require(server.after_calls >= 1, "아래 받기(after) 요청이 없음")
        require(item_count(page) > baseline, "아래로 받은 뒤 항목이 늘지 않음")
        require(first_item_index(page) == baseline_index,
                f"아래 붙임이 firstItemIndex를 바꿈: {baseline_index} -> {first_item_index(page)}")
        require(chat_root(page).locator('[data-slot="chat-follow-toggle"]').count() == 0,
                "앵커 모드에 자동 따라가기 단추가 보임")
        require_no_banner(page)
        page.wait_for_timeout(300)

    def newer_failed(page, ctx):
        server = server_of(page)
        server.hold_stream_reconnect = True
        server.fail_after = True
        open_anchor(page, ctx)
        ring_at(page, ANSWER)
        for _ in range(120):
            if server.after_calls >= 1:
                break
            scroll_to_bottom(page)
            page.wait_for_timeout(100)
        require(server.after_calls >= 1, "아래 받기(after) 요청이 없음")
        hold_header_still(page, server)
        scroll_to_bottom(page)
        chat_root(page).get_by_text("이후 대화를 불러오지 못했습니다.").first.wait_for(timeout=30000)
        require(chat_root(page).get_by_text("이전 대화를 불러오지 못했습니다.").count() == 0,
                "아래 받기 실패인데 이전 대화 문구를 씀")
        require(chat_root(page).get_by_role("button", name="다시 시도").first.is_visible(),
                "아래 받기 실패 자리에 다시 시도 단추가 없음")
        require_jump(page)
        require_footer_clear_of_jump(page, "다시 시도")

    def joined_live(page, ctx):
        server = server_of(page)
        open_anchor(page, ctx)
        ring_at(page, ANSWER)
        for _ in range(160):
            if chat_root(page).locator(JUMP).count() == 0:
                break
            scroll_to_bottom(page)
            page.wait_for_timeout(150)
        require(chat_root(page).locator(JUMP).count() == 0, "아래 끝 합류 뒤에도 최신으로 단추가 남음")
        server.live = [{"id": LIVE_ID, "type": "assistant_message",
                        "payload": {"type": "assistant_message", "content": LIVE_TEXT,
                                    "timestamp": LIVE_ID}}]
        # 합류 순간 화면은 읽던 자리에 머문다(좁은 폭에서는 끝보다 수십 행 위). 바닥으로 내려
        # 실시간 말풍선이 그려진 행에 붙는지 본다.
        for _ in range(30):
            scroll_to_bottom(page)
            if chat_root(page).get_by_text(LIVE_TEXT).count():
                break
        chat_root(page).get_by_text(LIVE_TEXT).first.wait_for(timeout=10000)
        scroll_to_bottom(page)
        page.wait_for_timeout(400)
        require_at_bottom(page)
        require_no_jump(page)

    def jump_latest(page, ctx):
        server = server_of(page)
        open_anchor(page, ctx)
        ring_at(page, ANSWER)
        latest_before = server.latest_calls
        require_jump(page).click()
        for _ in range(80):
            if server.latest_calls > latest_before and chat_root(page).get_by_text("최신 응답 3000").count():
                break
            page.wait_for_timeout(100)
        require(chat_root(page).get_by_text("최신 응답 3000").count() > 0, "최신 첫 쪽을 다시 받지 않음")
        require(chat_root(page).locator(JUMP).count() == 0, "누른 뒤에도 최신으로 단추가 남음")
        page.wait_for_timeout(400)
        require_at_bottom(page)
        focused = page.evaluate("() => document.activeElement?.tagName ?? ''")
        require(focused == "TEXTAREA", f"최신 복귀 뒤 초점이 입력창이 아님: {focused}")

    def send_returns_latest(page, ctx):
        server = server_of(page)
        open_anchor(page, ctx)
        ring_at(page, ANSWER)
        composer = chat_root(page).locator('textarea, [contenteditable="true"]').first
        composer.click()
        composer.fill("앵커 모드에서 보낸 메시지")
        page.keyboard.press("Control+Enter")
        for _ in range(80):
            if chat_root(page).locator(JUMP).count() == 0 and chat_root(page).get_by_text("최신 응답 3000").count():
                break
            page.wait_for_timeout(100)
        require(chat_root(page).locator(JUMP).count() == 0, "보낸 뒤에도 최신으로 단추가 남음")
        require(chat_root(page).get_by_text("최신 응답 3000").count() > 0, "보낸 뒤 최신으로 돌아가지 않음")
        page.wait_for_timeout(400)
        require_at_bottom(page)

    def result_band_next(page, ctx):
        server = server_of(page)
        page.goto(f"{ctx['base_url'] or url}/")
        page.get_by_test_id("v3-global-toolbar").wait_for(timeout=30000)
        # 좁은 폭에서는 머리 띠의 검색 칸이 숨는다. 어느 폭에서나 열리는 단축키로 연다.
        page.keyboard.press("Control+k")
        search = page.locator(".search-desk-input input").first
        search.wait_for(timeout=30000)
        search.fill(QUERY)
        row = page.locator(".search-desk-row").first
        row.wait_for(timeout=30000)
        page.keyboard.press("Enter")
        open_chat_tab(page)
        ring_at(page, ANSWER)
        band = page.locator(BAND).filter(visible=True).first
        band.wait_for(timeout=30000)
        require(QUERY in band.text_content(), "결과 띠에 검색어가 없음")
        require(server.around_calls >= 1, "첫 결과의 around 요청이 없음")
        page.keyboard.press("Control+g")
        for _ in range(120):
            if ring(page).filter(has_text=SECOND_TEXT).count():
                break
            page.wait_for_timeout(100)
        ring_at(page, SECOND_TEXT)
        require(server.around_calls >= 2, f"결과 띠 이동이 around를 다시 부르지 않음: {server.around_calls}")
        require_jump(page)

    def around_404(page, ctx):
        open_anchor(page, ctx, event_id=MISSING, wait_text=None)
        card = chat_root(page).locator(ORIGINAL).filter(visible=True).first
        card.wait_for(timeout=30000)
        # around가 404면 비운 대화를 기다리지 않고 최신 첫 쪽으로 다시 채운다. 원문 카드가 뜰 때는
        # 이미 첫 진입의 최신 요청에 이어 재요청이 나가 있어야 한다(전에는 다른 계기가 올 때까지 빈 대화).
        server = server_of(page)
        for _ in range(6):
            if server.latest_calls >= 2:
                break
            page.wait_for_timeout(50)
        require(server.latest_calls >= 2,
                f"404 뒤 최신 첫 쪽을 곧바로 다시 받지 않음(latest {server.latest_calls}회)")
        chat_root(page).get_by_text("최신 응답 3000").first.wait_for(timeout=5000)
        header = card.locator(ORIGINAL_TOGGLE).first
        require("대화에서 자리를 찾지 못했어요" in header.text_content(), "원문 카드 대체 문구가 아님")
        require(ring(page).count() == 0, "404인데 도착 고리가 붙음")
        require(chat_root(page).locator(JUMP).count() == 0, "404인데 최신으로 단추가 남음")

    def metrics(page, ctx):
        open_anchor(page, ctx)
        ring_at(page, ANSWER)
        require_jump(page)
        values = page.evaluate("""() => {
          const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return {left: r.left, right: r.right, top: r.top, bottom: r.bottom, cx: (r.left + r.right) / 2}; };
          const rows = [...document.querySelectorAll('[data-slot="chat-message-row"]')]
            .map(el => { const r = el.getBoundingClientRect(); return {left: r.left, right: r.right, top: r.top, bottom: r.bottom}; })
            .filter(r => r.left !== undefined && r.bottom - r.top > 0 && r.bottom > 0 && r.top < innerHeight);
          return {
            pill: rect(document.querySelector('[data-slot="chat-jump-latest"]')),
            chat: rect(document.querySelector('[data-slot="chat-root"]')),
            ring: rect(document.querySelector('.chat-focus-ring')),
            row: rows.find(r => Math.abs(r.left - document.querySelector('.chat-focus-ring')?.getBoundingClientRect().left) < 1) ?? rows[0] ?? null,
          };
        }""")
        require(values["pill"] is not None and values["chat"] is not None, "최신으로 단추나 대화 틀을 찾지 못함")
        require(abs(values["pill"]["cx"] - values["chat"]["cx"]) <= 1,
                f"최신으로 단추 중심 {values['pill']['cx']} vs 대화 중심 {values['chat']['cx']}")
        require(values["row"] is not None, "보이는 말풍선 행이 없음")
        require(abs(values["ring"]["left"] - values["row"]["left"]) <= 1
                and abs(values["ring"]["right"] - values["row"]["right"]) <= 1,
                f"도착 행 좌우 {values['ring']['left']}~{values['ring']['right']} vs 다른 행 {values['row']['left']}~{values['row']['right']}")

    def keys(page, ctx):
        server = server_of(page)
        open_anchor(page, ctx)
        ring_at(page, ANSWER)
        pill = require_jump(page)
        require(pill.evaluate("el => { el.focus(); return document.activeElement === el; }"),
                "최신으로 단추가 초점을 받지 못함")
        page.keyboard.press("Tab")
        require(page.evaluate("""() => {
          const el = document.activeElement;
          return !!el && el !== document.body && el.getClientRects().length > 0;
        }"""), "Tab 뒤 초점이 보이는 요소로 가지 않음")
        page.keyboard.press("Shift+Tab")
        require(pill.evaluate("el => document.activeElement === el"),
                "Shift+Tab으로 최신으로 단추에 돌아오지 않음")
        page.keyboard.press("Enter")
        for _ in range(80):
            if server.latest_calls > 1 and chat_root(page).get_by_text("최신 응답 3000").count():
                break
            page.wait_for_timeout(100)
        require(chat_root(page).get_by_text("최신 응답 3000").count() > 0, "Enter로 최신으로 돌아가지 않음")
        require(chat_root(page).locator(JUMP).count() == 0, "Enter 뒤에도 최신으로 단추가 남음")
        focused = page.evaluate("() => document.activeElement?.tagName ?? ''")
        require(focused == "TEXTAREA", f"Enter 뒤 초점이 입력창이 아님: {focused}")

    def resize(page, ctx):
        open_anchor(page, ctx)
        ring_at(page, ANSWER)
        require_jump(page)
        composer = chat_root(page).locator('textarea, [contenteditable="true"]').first
        composer.click()
        composer.fill("크기를 바꿔도 남는 글")
        page.set_viewport_size({"width": 390, "height": 844})
        page.wait_for_timeout(800)
        open_chat_tab(page)
        ring_at(page, ANSWER)
        require_jump(page)
        narrow = page.evaluate("""() => {
          const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return {left: r.left, right: r.right, top: r.top, bottom: r.bottom}; };
          return {
            pill: rect(document.querySelector('[data-slot="chat-jump-latest"]')),
            chat: rect(document.querySelector('[data-slot="chat-root"]')),
            composer: rect(document.querySelector('textarea, [contenteditable="true"]')),
          };
        }""")
        require(narrow["pill"]["bottom"] <= narrow["composer"]["top"],
                f"좁은 폭에서 최신으로 단추({narrow['pill']['bottom']})가 입력창({narrow['composer']['top']})을 덮음")
        require(narrow["pill"]["left"] >= narrow["chat"]["left"]
                and narrow["pill"]["right"] <= narrow["chat"]["right"],
                f"좁은 폭에서 최신으로 단추가 대화 틀 밖으로 나감: {narrow['pill']['left']}~{narrow['pill']['right']} vs {narrow['chat']['left']}~{narrow['chat']['right']}")
        require(composer.input_value() == "크기를 바꿔도 남는 글", "폭을 줄인 뒤 입력 중인 글이 사라짐")
        page.set_viewport_size({"width": 1440, "height": 900})
        page.wait_for_timeout(800)
        ring_at(page, ANSWER)
        require_jump(page)
        require(composer.input_value() == "크기를 바꿔도 남는 글", "폭을 늘린 뒤 입력 중인 글이 사라짐")
        require_no_banner(page)

    def pas_arrival(page, ctx):
        server = server_of(page)
        open_anchor(page, ctx)
        ring_at(page, ANSWER)
        entry = page.get_by_test_id("persistent-session-entry").first
        entry.wait_for(timeout=30000)
        entry.evaluate("el => el.click()")
        chat_root(page).get_by_text(ANSWER).first.wait_for(timeout=30000)
        page.wait_for_timeout(800)
        chat_root(page).wait_for(timeout=30000)
        require(chat_root(page).get_attribute("data-chat-presentation") == "manuscript",
                "PAS 화면이 원고형으로 표시되지 않음")
        ring_at(page, ANSWER)
        require_jump(page)
        require_no_banner(page)

    both = {"widths": [1440, 390], "themes": ["light", "dark"]}
    probe.state("anchor-arrival", arrival, allow=BASE_ALLOW, **both)
    probe.state("anchor-around-loading", around_loading, allow=BASE_ALLOW,
                widths=[1440, 390], themes=["light"])
    probe.state("anchor-older-loaded", older_loaded, allow=BASE_ALLOW,
                widths=[1440], themes=["light"])
    probe.state("anchor-newer-loading", newer_loading, allow=BASE_ALLOW,
                widths=[1440, 390], themes=["light"])
    probe.state("anchor-newer-loaded", newer_loaded, allow=BASE_ALLOW, **both)
    probe.state("anchor-newer-failed", newer_failed, allow=BASE_ALLOW + CONSOLE_ALLOW,
                widths=[1440, 390], themes=["light"])
    probe.state("anchor-joined-live", joined_live, allow=BASE_ALLOW,
                widths=[1440, 390], themes=["light"])
    probe.state("anchor-jump-latest", jump_latest, allow=BASE_ALLOW, **both)
    probe.state("anchor-send-latest", send_returns_latest, allow=BASE_ALLOW,
                widths=[1440, 390], themes=["light"])
    probe.state("anchor-band-next", result_band_next, allow=BASE_ALLOW, **both)
    probe.state("anchor-around-404", around_404, allow=BASE_ALLOW + CONSOLE_ALLOW, **both)
    probe.state("anchor-metrics", metrics, allow=BASE_ALLOW, widths=[1440], themes=["light"])
    probe.state("anchor-keys", keys, allow=BASE_ALLOW, widths=[1440], themes=["light"])
    probe.state("anchor-resize", resize, allow=BASE_ALLOW, widths=[1440], themes=["light"])
    probe.state("anchor-pas-arrival", pas_arrival, allow=BASE_ALLOW,
                widths=[1440], themes=["light", "dark"])


OLD = "대상 밖 기존 결함: "
BASE_ALLOW = tuple(
    {"rule": rule, "selector": selector,
     "why": OLD + "검색대 앵커 변경 밖의 대시보드 머리 줄과 작업 창 글자(이번 변경은 대화 도착과 이어 읽기만 고침)"}
    for rule in ("contrast", "overlap", "clipped-text")
    for selector in (".v3-global-toolbar *", ".v3-navigation *", ".v3-session-panel *", ".v3-planner *",
                     ".v3-detail-pane *", ".v3-mobile-tabs *", ".v3-card-home *",
                     '[data-slot="chat-message-bubble"] *', '[data-slot="chat-tool-row"] *',
                     '.v3-chat-pane header *')
) + (
    {"rule": "overlap", "selector": '[data-slot="chat-message-row"] > span',
     "why": OLD + "맨 아래 사용자 메시지 아바타가 최신으로 단추에 가려짐(이번 변경 밖)"},
    {"rule": "row-mismatch", "selector": "nav button",
     "why": OLD + "프로젝트 탐색 단추의 한 줄 높이 차이(이번 변경 밖)"},
    {"rule": "row-mismatch", "selector": '[data-slot="chat-follow-toggle"]',
     "why": "합류 뒤 바닥에 앉은 채 실시간 글이 오면 평소 모드대로 새 메시지 알약이 뜬다. 가운데 알약과"
            " 오른쪽 자동 스크롤 원형 단추는 다른 종류 조작부로 세로 중심만 맞추며 높이가 2px 다르다"},
    {"rule": "contrast", "selector": '[data-slot="chat-pending-message"] *',
     "why": OLD + "보내는 중 말풍선이 공용 사용자 파랑 위 흰 글자를 씀(이번 변경 밖)"},
    {"rule": "small-target", "selector": f"{ORIGINAL} {ORIGINAL_TOGGLE}",
     "why": "원문 카드 머리 단추로 카드 폭 전체를 쓰는 한 줄 단추"},
    {"rule": "small-target", "selector": f"{ORIGINAL} button.text-accent-blue",
     "why": OLD + "공용 ShowFullContentButton의 재시도 단추는 본문 한 줄 높이"},
    {"rule": "contrast", "selector": f"{ORIGINAL} button.text-accent-blue",
     "why": OLD + "공용 ShowFullContentButton의 다시 시도 글자는 text-accent-blue를 사용"},
    {"rule": "overlap", "selector": f'{JUMP}',
     "why": "앵커 모드의 최신으로 단추 자체가 맨 아래 말풍선 위에 뜨는 자리"},
    {"rule": "small-target", "selector": f'{JUMP}',
     "why": "앵커 모드에서 늘 보이는 최신으로 단추로, 누름 영역은 공용 pill 한 줄"},
    {"rule": "contrast", "selector": '.persistent-session-main *',
     "why": OLD + "PAS 화면 머리와 주변 글자(이번 변경은 대화 창 도착과 최신으로 단추만 고침)"},
    {"rule": "overlap", "selector": '.persistent-session-main *',
     "why": OLD + "PAS 화면 주변 겹침(이번 변경 밖)"},
    {"rule": "clipped-text", "selector": '.persistent-session-main *',
     "why": OLD + "PAS 화면 주변 잘림(이번 변경 밖)"},
)
CONSOLE_ALLOW = ({"rule": "console-error", "selector": "console",
                  "why": "일부러 404·500을 돌려준 앵커 조회 장면의 브라우저 자원 오류"},)
