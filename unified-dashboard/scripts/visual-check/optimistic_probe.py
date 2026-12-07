"""낙관 반영 화면 검수. screen-probe 시나리오이며 빌드한 unified-dashboard/dist를 띄운다.

    pnpm --dir unified-dashboard run build
    python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
        unified-dashboard/scripts/visual-check/optimistic_probe.py --out <캡처 폴더>
"""
import json
import re
from pathlib import Path
from urllib.parse import urlparse

DIST = Path(__file__).resolve().parents[2] / "dist"
NOW = "2026-07-14T01:30:00.000Z"
SESSION = "session-review"
COMPOSER = '[data-testid="chat-input"]'
LONG_TITLE = "아주 긴 카드 제목은 좁은 폭에서도 단추를 밀어내지 않고 두 줄 안에서 말줄임으로 끊겨야 합니다"
FIRST = "첫 번째 지시: 배포 전 점검 목록을 정리해 주세요."
SECOND = "두 번째 지시: " + "긴 설명이 이어져도 말풍선 안에서 줄이 바뀌어야 합니다. " * 3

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


def card(card_id, number, title, status, queue_key=None):
    return {
        "id": card_id, "number": number, "folderId": "folder-1", "title": title, "request": "", "brief": "",
        "attachments": [], "status": status, "blockedKind": None, "blockedDetail": None,
        "positionKey": f"a{number}", "queuePositionKey": queue_key, "assigneeKind": None,
        "assigneeAgentId": None, "assigneeUserId": None, "assigneeSessionId": None, "nodeId": None,
        "modelPreset": None, "version": 1, "archived": False, "createdAt": NOW, "updatedAt": NOW,
    }


CARDS = [
    card("card-review", 11, "검색 결과 정렬 확인", "review"),
    card("card-running", 12, "알림 설정 화면 손질", "running"),
    card("card-queue-1", 21, "대기 첫째: 목록 불러오기 개선", "queued", "a1"),
    card("card-queue-2", 22, "대기 둘째: " + LONG_TITLE, "queued", "a2"),
    card("card-queue-3", 23, "대기 셋째: 내보내기 형식 추가", "queued", "a3"),
]

FOLDER = {"id": "folder-1", "name": "검수 폴더", "sortOrder": 1, "parentFolderId": None,
          "projectPageId": "page-1", "projectPageVersion": 4, "status": "open", "version": 1,
          "archived": False, "settings": {}}
PAGE = {"id": "page-1", "title": "검수 폴더", "daily_date": None, "version": 4, "archived": False,
        "metadata": {"starred": False}, "created_at": NOW, "updated_at": NOW}
SUMMARY = {"agentSessionId": SESSION, "folderId": "folder-1", "status": "running", "sessionType": "claude",
           "createdAt": NOW, "updatedAt": NOW, "nodeId": "node-a", "agentId": "agent-a",
           "agentName": "검수원", "displayName": "낙관 반영 검수 세션"}

OLD = "대상 밖 기존 결함: "


def allow(rule, why, *selectors):
    return tuple({"rule": rule, "selector": selector, "why": why} for selector in selectors)


SHELL = (
    allow("contrast", OLD + "머리 줄, 폴더 목록, 세션 목록, 카드 화면의 옅은 글자(이번 변경은 CSS를 바꾸지 않음)",
          ".v3-global-toolbar *", ".v3-navigation *", ".v3-session-panel *", ".v3-planner *", ".v3-mobile-tabs *")
    + allow("overlap", OLD + "카드 전체를 덮는 열기 단추와 카드 목록 아래 입력 띠의 의도된 겹침",
            ".v3-postit-card *", ".v3-card-handoff *")
    + allow("clipped-text", OLD + "스크롤되는 카드 목록의 아래 끝", ".v3-planner-scroll")
)
CHAT = SHELL + (
    allow("overlap", "작업 창이 뒤 화면을 덮는 의도된 겹침", ".v3-global-toolbar *", ".v3-session-panel *", ".v3-planner *")
    + tuple(item for rule in ("contrast", "overlap", "clipped-text") for item in allow(
        rule, OLD + "작업 창 왼쪽의 폴더 화면(채팅이 아니며 이번에 바꾸지 않음)", ".v3-workspace article *"))
    + allow("contrast", OLD + "채팅 머리 줄 단추의 옅은 글자", ".v3-workspace header button *")
    + allow("contrast", OLD + "사용자 말풍선의 흰 글자와 발신자 표기 대비(공용 말풍선 색)",
            '[data-slot="chat-pending-message"]', '[data-slot="chat-pending-message"] *',
            '[data-slot="chat-message-bubble"] *')
)
REJECTED = (
    allow("console-error", "거절 응답(422)을 일부러 돌려준 장면의 브라우저 자원 오류", "console")
    + allow("overlap", OLD + "좁은 폭에서 공용 알림이 잠시 아래 탭 줄 위에 뜨는 위치", ".v3-mobile-tabs *")
)


def sse(event, payload):
    return f"event: {event}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"


class Server:
    def __init__(self):
        self.writes = {}
        self.requests = []
        self.starred = False
        self.held = []

    def answer(self, key, route, success):
        mode = self.writes.get(key, "success")
        if mode == "hold":
            self.held.append(route)
        elif mode == "fail":
            route.fulfill(status=422, json={"error": {"code": "NODE_REJECTED", "message": "검수용 거절"}})
        else:
            route.fulfill(json=success)

    def stream(self, route, body):
        route.fulfill(status=200, content_type="text/event-stream", body="retry: 60000\n\n" + body)

    def __call__(self, route):
        request = route.request
        path = urlparse(request.url).path
        method = request.method
        if method != "GET":
            self.requests.append((method, path, request.post_data))
        static = {
            "/api/auth/config": {"authEnabled": False, "devModeEnabled": False},
            "/api/auth/status": {"authenticated": True, "user": None},
            "/api/health": {"healthy": True, "ready": True, "draining": False, "build_id": "dev"},
            "/api/nodes": {"nodes": NODES},
            "/api/config/settings": {"categories": []},
            "/api/ui-events/config": {"enabled": False},
            "/api/persistent-sessions": {"sessions": [], "total": 0, "create_defaults": {
                "node_id": "node-a", "preferred_agent_id": "agent-a"}},
            "/api/sessions/folder-counts": {"counts": {}},
        }
        if method == "GET" and path in static:
            return route.fulfill(json=static[path])
        if path == "/api/nodes/stream":
            return self.stream(route, sse("snapshot", NODES))
        if path == "/api/sessions/stream":
            return self.stream(route, sse("session_list", {"type": "session_list", "sessions": [SUMMARY], "total": 1}))
        if path == f"/api/sessions/{SESSION}/events":
            return self.stream(route, sse("history_sync", {
                "type": "history_sync", "last_event_id": 1, "is_live": True, "status": "running"}))
        if path == f"/api/sessions/{SESSION}/timeline":
            return route.fulfill(json={"messages": [{"id": 1, "parent_event_id": None,
                "event_type": "assistant_message", "created_at": NOW,
                "payload": {"timestamp": 1, "content": "점검을 시작했습니다.", "tool_use_id": "t1"}}],
                "next_cursor": None})
        if path == "/api/sessions" and method == "GET":
            return route.fulfill(json={"sessions": [SUMMARY], "total": 1})
        if path == f"/api/sessions/{SESSION}/intervene":
            return self.answer("intervene", route, {
                "outcome": "queued", "delivered": False, "consumeWhen": "next_turn", "reason": "durable_accepted"})
        if path == "/api/cards" and method == "GET":
            query = urlparse(request.url).query
            return route.fulfill(json={"cards": [] if "status=done" in query else CARDS})
        if re.fullmatch(r"/api/cards/[^/]+/status", path):
            row = next(item for item in CARDS if item["id"] == path.split("/")[3])
            body = request.post_data_json
            return self.answer("status", route, {"card": {**row, "status": body.get("status"), "version": 2}})
        if re.fullmatch(r"/api/cards/[^/]+/queue-position", path):
            row = next(item for item in CARDS if item["id"] == path.split("/")[3])
            return self.answer("queue", route, {"card": {**row, "version": 2}})
        match = re.fullmatch(r"/api/cards/([^/]+)", path)
        if match and method == "GET":
            row = next(item for item in CARDS if item["id"] == match.group(1))
            return route.fulfill(json={"card": row, "reports": [], "questions": [], "sessions": []})
        if path == "/api/folders" and method == "GET":
            return route.fulfill(json={"folders": [FOLDER], "sessions": {}})
        if path == "/api/folders/folder-1" and method == "GET":
            return route.fulfill(json={"folder": FOLDER, "sections": [], "items": []})
        if path == "/api/folders/folder-1/children":
            return route.fulfill(json={"items": [], "nextCursor": None})
        if path == "/api/planner/today":
            return route.fulfill(json={"attention": CARDS[:1], "running": CARDS[1:2], "queued": CARDS[2:],
                                       "reviewSessionIds": []})
        if path == "/api/planner/starred-folders":
            items = [{"folder": FOLDER, "page": {**PAGE, "metadata": {"starred": True}}, "itemCounts": {},
                      "itemTotal": 0, "completedItemCount": 0, "assignee": None}] if self.starred else []
            return route.fulfill(json={"items": items, "nextCursor": None})
        if path == "/api/planner/folders/folder-1":
            return route.fulfill(json={"cards": CARDS, "folder": FOLDER, "page": PAGE, "blocks": [],
                "sections": [], "items": [], "subfolders": {"items": [], "nextCursor": None},
                "sessions": {"items": [{**SUMMARY, "eventCount": 1}], "nextCursor": None}})
        if path == "/api/pages/page-1" and method == "GET":
            return route.fulfill(json={"page": PAGE, "blocks": []})
        if path == "/api/pages/page-1/starred":
            return self.answer("star", route, {
                "page": {**PAGE, "version": 5, "metadata": {"starred": True}}, "blocks": [],
                "operation": {"id": "star-1"}, "temp_id_mapping": {}})
        if path == "/api/board-items":
            return route.fulfill(json={"boardItems": []})
        return route.fulfill(json={})


def require(condition, message):
    if not condition:
        raise AssertionError(message)


def scenario(probe):
    url = probe.serve(DIST)
    probe.context_options(locale="ko-KR", reduced_motion="reduce")
    servers = {}

    def before(context, ctx):
        server = Server()
        servers[id(context)] = server
        context.add_init_script(INIT_SCRIPT.replace("__THEME__", ctx["theme"]))
        context.route("**/api/**", server)

    probe.before_page(before)

    def server_of(page):
        return servers[id(page.context)]

    def settle(page):
        page.evaluate("() => document.fonts.ready")
        page.wait_for_timeout(300)

    def open_inbox(page, ctx):
        page.goto(ctx["base_url"] or url)
        page.get_by_role("button", name="일반 보기").click()
        page.locator('[data-card-group="queued"] [data-card-id]').first.wait_for()
        settle(page)

    def group_ids(page, group):
        return page.locator(f'[data-card-group="{group}"] [data-card-id]').evaluate_all(
            "nodes => [...new Set(nodes.map(node => node.getAttribute('data-card-id')))]")

    def status_trigger(page, card_id):
        return page.locator(f'[data-card-id="{card_id}"] [aria-label="카드 상태 변경"]').first

    def move_running_to_review(page):
        status_trigger(page, "card-running").click()
        page.locator("[data-card-status-picker]").get_by_role("button", name="검수 대기", exact=True).click()

    def drag_second_first(page):
        status_trigger(page, "card-queue-2").focus()
        first = page.locator('[data-card-id="card-queue-1"]').first.bounding_box()
        second = page.locator('[data-card-id="card-queue-2"]').first.bounding_box()
        page.keyboard.press("Space")
        page.wait_for_timeout(100)
        page.keyboard.press("ArrowUp" if second["y"] - first["y"] > first["height"] / 2 else "ArrowLeft")
        page.wait_for_timeout(100)
        page.keyboard.press("Space")

    def card_status_pending(page, ctx):
        open_inbox(page, ctx)
        server_of(page).writes["status"] = "hold"
        move_running_to_review(page)
        page.wait_for_timeout(100)
        require("card-running" in group_ids(page, "attention"), "응답 전에 확인할 묶음으로 옮겨지지 않음")

    def card_status_rejected(page, ctx):
        open_inbox(page, ctx)
        server_of(page).writes["status"] = "fail"
        move_running_to_review(page)
        page.get_by_text("검수용 거절", exact=False).first.wait_for()
        require("card-running" in group_ids(page, "running"), "거절 뒤 원래 묶음으로 돌아오지 않음")

    def queue_reordered_pending(page, ctx):
        open_inbox(page, ctx)
        server_of(page).writes["queue"] = "hold"
        drag_second_first(page)
        page.wait_for_timeout(300)
        require(group_ids(page, "queued")[0] == "card-queue-2", f"끌어 놓은 순서가 바로 안 보임: {group_ids(page, 'queued')}")

    def queue_reorder_rejected(page, ctx):
        open_inbox(page, ctx)
        server_of(page).writes["queue"] = "fail"
        drag_second_first(page)
        page.get_by_text("검수용 거절", exact=False).first.wait_for()
        page.wait_for_timeout(300)
        require(group_ids(page, "queued")[0] == "card-queue-1", f"거절 뒤 서버 순서가 아님: {group_ids(page, 'queued')}")

    def chat_root(page):
        return page.locator('[data-slot="chat-root"]').filter(visible=True).first

    def composer(page):
        return page.locator('[data-testid="chat-input"]').filter(visible=True).first

    def open_chat(page, ctx):
        page.goto(f"{ctx['base_url'] or url}/?session={SESSION}")
        if page.viewport_size["width"] <= 760:
            for _ in range(3):
                page.wait_for_timeout(1500)
                if chat_root(page).get_by_text("점검을 시작했습니다.").count():
                    break
                page.get_by_test_id("v3-mobile-tab-chat").click()
        chat_root(page).get_by_text("점검을 시작했습니다.").wait_for()
        settle(page)

    def send(page, text):
        box = composer(page).locator("textarea").first
        box.fill(text)
        box.press("Control+Enter")

    def bubbles(page):
        return chat_root(page).locator('[data-slot="chat-pending-message"]')

    def statuses(page):
        return bubbles(page).evaluate_all("nodes => nodes.map(node => node.getAttribute('data-status'))")

    def failed_pair(page, ctx):
        open_chat(page, ctx)
        server_of(page).writes["intervene"] = "fail"
        send(page, FIRST)
        send(page, SECOND)
        chat_root(page).get_by_role("button", name="닫기", exact=True).nth(1).wait_for()
        settle(page)

    def chat_two_sending(page, ctx):
        open_chat(page, ctx)
        server_of(page).writes["intervene"] = "hold"
        send(page, FIRST)
        send(page, SECOND)
        page.wait_for_timeout(300)
        require(bubbles(page).count() == 2, f"전송 중 말풍선이 두 개가 아님: {statuses(page)}")
        require(composer(page).locator("textarea").first.is_enabled(), "전송 중에 입력창이 막힘")

    def chat_failed(page, ctx):
        failed_pair(page, ctx)
        root = chat_root(page)
        for name in ("다시 보내기", "입력창으로", "닫기"):
            require(root.get_by_role("button", name=name, exact=True).count() == 2, f"{name} 단추가 두 개가 아님")

    def focus_name(page):
        return page.evaluate("() => `${document.activeElement?.tagName} ${document.activeElement?.getAttribute('aria-label') ?? ''}`")

    def require_focus(page, selector, message):
        try:
            page.wait_for_function("selector => Boolean(document.activeElement?.closest(selector))", arg=selector, timeout=10000)
        except Exception as exc:
            raise AssertionError(f"{message}: {focus_name(page)}") from exc

    def op14_focus_after_actions(page, ctx):
        failed_pair(page, ctx)
        root = chat_root(page)
        root.get_by_role("button", name="닫기", exact=True).first.click()
        page.wait_for_timeout(200)
        require(bubbles(page).count() == 1, "닫기 뒤 말풍선이 남음")
        require_focus(page, COMPOSER, "닫기 뒤 초점")
        root.get_by_role("button", name="입력창으로", exact=True).first.click()
        page.wait_for_timeout(200)
        require_focus(page, COMPOSER, "입력창으로 뒤 초점")
        require(composer(page).locator("textarea").first.input_value().startswith("두 번째"), "입력창 복원 실패")

    def op14_focus_after_retry(page, ctx):
        failed_pair(page, ctx)
        server_of(page).writes["intervene"] = "hold"
        chat_root(page).get_by_role("button", name="다시 보내기", exact=True).first.click()
        page.wait_for_timeout(300)
        require_focus(page, COMPOSER, "다시 보내기 뒤 초점")

    def op14_focus_after_status(page, ctx):
        open_inbox(page, ctx)
        server_of(page).writes["status"] = "hold"
        move_running_to_review(page)
        page.wait_for_timeout(300)
        require_focus(page, '[data-card-id="card-running"] [aria-label="카드 상태 변경"]', "상태를 바꾼 뒤 초점")

    def op15_tab_and_escape(page, ctx):
        failed_pair(page, ctx)
        root = chat_root(page)
        root.get_by_role("button", name="다시 보내기", exact=True).first.focus()
        order = ["다시 보내기"]
        for _ in range(2):
            page.keyboard.press("Tab")
            order.append(page.evaluate("() => document.activeElement?.textContent?.trim()"))
        require(order == ["다시 보내기", "입력창으로", "닫기"], f"Tab 순서: {order}")

    def op15_picker_escape(page, ctx):
        open_inbox(page, ctx)
        trigger = status_trigger(page, "card-running")
        trigger.focus()
        page.keyboard.press("Enter")
        page.locator("[data-card-status-picker]").wait_for()
        require_focus(page, "[data-card-status-picker]", "상태 고르기를 연 뒤 초점")
        page.keyboard.press("Escape")
        page.locator("[data-card-status-picker]").wait_for(state="detached")
        require_focus(page, '[data-card-id="card-running"] [aria-label="카드 상태 변경"]', "Esc 뒤 초점")

    def op16_narrow(page, ctx):
        failed_pair(page, ctx)
        overflow = page.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth")
        require(overflow <= 1, f"가로 넘침 {overflow}px")
        width = page.viewport_size["width"]
        for button in chat_root(page).locator('[data-slot="chat-pending-message"] button').all():
            box = button.bounding_box()
            require(box["x"] >= 0 and box["x"] + box["width"] <= width, f"단추가 화면 밖: {box}")
            require(button.evaluate("node => node.getClientRects().length === 1 && node.scrollWidth <= node.clientWidth + 1"),
                    "단추 글이 잘림")

    def op17_star_rejected(page, ctx):
        open_folder(page, ctx)
        server_of(page).writes["star"] = "fail"
        star = page.locator(".v3-task-detail-star").filter(visible=True).first
        star.click()
        page.wait_for_timeout(500)
        require(star.get_attribute("aria-pressed") == "false", "거절 뒤 별표가 남음")
        require(star.is_enabled(), "거절 뒤 다시 누를 수 없음")

    def op18_resize(page, ctx):
        failed_pair(page, ctx)
        composer(page).locator("textarea").first.fill("창을 바꿔도 남아야 하는 입력")
        page.set_viewport_size({"width": 390, "height": 1000})
        page.wait_for_timeout(500)
        if composer(page).count() == 0:
            page.get_by_test_id("v3-mobile-tab-chat").click()
        require(composer(page).locator("textarea").first.input_value() == "창을 바꿔도 남아야 하는 입력", "좁힌 뒤 입력이 사라짐")
        page.set_viewport_size({"width": 1440, "height": 1000})
        page.wait_for_timeout(500)
        require(composer(page).locator("textarea").first.input_value() == "창을 바꿔도 남아야 하는 입력", "넓힌 뒤 입력이 사라짐")
        require(bubbles(page).count() == 2, "창 크기를 바꾼 뒤 실패 말풍선이 사라짐")

    def open_folder(page, ctx):
        page.goto(ctx["base_url"] or url)
        if page.viewport_size["width"] <= 760:
            page.get_by_test_id("v3-mobile-tab-projects").click()
            page.locator('[data-testid="v3-mobile-project-list"] button').first.click()
        else:
            page.locator('[data-testid="v3-project-row-folder-1"] .v3-project-nav-link').click()
        page.locator(".v3-task-detail-star").filter(visible=True).first.wait_for()
        settle(page)

    def folder_star_pending(page, ctx):
        open_folder(page, ctx)
        server = server_of(page)
        server.writes["star"] = "hold"
        star = page.locator(".v3-task-detail-star").filter(visible=True).first
        gets = []
        page.on("request", lambda request: gets.append(request.url) if "/api/pages/page-1" in request.url
                and request.method == "GET" else None)
        star.click()
        page.wait_for_timeout(300)
        require(star.get_attribute("aria-pressed") == "true", "응답 전에 별표가 켜지지 않음")
        require(len(server.held) == 1 and not gets, f"별표 요청이 한 번의 PATCH가 아님: {gets}")

    both = {"widths": [1440, 390], "themes": ["light"]}
    probe.state("card-status-pending", card_status_pending, allow=SHELL)
    probe.state("card-status-rejected", card_status_rejected, allow=SHELL + REJECTED)
    probe.state("queue-reordered-pending", queue_reordered_pending, allow=SHELL)
    probe.state("queue-reorder-rejected", queue_reorder_rejected, allow=SHELL + REJECTED)
    probe.state("chat-two-sending", chat_two_sending, allow=CHAT)
    probe.state("chat-failed", chat_failed, allow=CHAT + REJECTED)
    probe.state("folder-star-pending", folder_star_pending, allow=SHELL)
    probe.state("op14-focus-after-chat-actions", op14_focus_after_actions, allow=CHAT + REJECTED, **both)
    probe.state("op14-focus-after-retry", op14_focus_after_retry, allow=CHAT + REJECTED, **both)
    probe.state("op15-picker-escape", op15_picker_escape, allow=SHELL, widths=[1440], themes=["light"])
    probe.state("op14-focus-after-status", op14_focus_after_status, allow=SHELL, **both)
    probe.state("op15-tab-order", op15_tab_and_escape, allow=CHAT + REJECTED, widths=[1440], themes=["light"])
    probe.state("op16-narrow", op16_narrow, allow=CHAT + REJECTED, widths=[360], themes=["light", "dark"])
    probe.state("op17-star-rejected", op17_star_rejected, allow=SHELL + REJECTED, **both)
    probe.state("op18-resize", op18_resize, allow=CHAT + REJECTED, widths=[1440], themes=["light"])
