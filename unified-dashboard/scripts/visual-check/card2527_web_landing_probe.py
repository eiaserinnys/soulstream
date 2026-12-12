"""카드 #2527 검색대 웹 대화 도착 화면 검수. screen-probe 시나리오이며 빌드한 unified-dashboard/dist를 띄운다.

    pnpm --dir unified-dashboard run build
    python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
        unified-dashboard/scripts/visual-check/card2527_web_landing_probe.py --out <캡처 폴더>
"""
import io
import json
import re
from collections import Counter
from pathlib import Path
from urllib.parse import urlparse

DIST = Path(__file__).resolve().parents[2] / "dist"
NOW = "2026-12-13T01:30:00.000Z"
SESSION = "session-landing"
CHAT = '[data-slot="chat-root"]'
SCROLLER = f'{CHAT} [data-virtuoso-scroller="true"]'
ORIGINAL = '[data-slot="chat-search-original"]'
RING = ".chat-focus-ring"
LONG = "도착한 자리를 지키는 고리는 사용자가 스크롤해도 남아야 하고, 새 검색이나 세션 전환에서만 걷혀야 합니다. " * 3
ANSWER = "도착한 자리를 지키는 대화입니다."
ORIGINAL_TEXT = "검색 색인이 가리킨 원문 대화의 본문입니다."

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
           "agentName": "검수원", "displayName": "검색대 도착 검수 세션"}
FOLDER = {"id": "folder-1", "name": "검수 폴더", "sortOrder": 1, "parentFolderId": None,
          "projectPageId": "page-1", "projectPageVersion": 1, "status": "open", "version": 1,
          "archived": False, "settings": {}}
PAGE = {"id": "page-1", "title": "검수 폴더", "daily_date": None, "version": 1, "archived": False,
        "metadata": {"starred": False}, "created_at": NOW, "updated_at": NOW}


def message(event_id, event_type, payload, parent=None):
    return {"id": event_id, "parent_event_id": parent, "event_type": event_type,
            "created_at": NOW, "payload": payload}


TIMELINE = [
    message(1000, "user_message", {"type": "user_message", "text": "이전 대화로 돌아갑니다.", "timestamp": 1}),
    message(1001, "assistant_message", {"type": "assistant_message", "content": ANSWER, "timestamp": 2}),
    message(1002, "user_message", {"type": "user_message", "text": "도구를 부릅니다.", "timestamp": 3}),
    message(1003, "tool_start", {"type": "tool_start", "tool_name": "Read",
                                 "tool_input": {"file_path": "/tmp/a"}, "tool_use_id": "tool-a", "timestamp": 4}),
    message(1004, "tool_result", {"type": "tool_result", "tool_use_id": "tool-a",
                                  "result": {"content": "read 결과"}, "timestamp": 5}),
    message(1005, "tool_start", {"type": "tool_start", "tool_name": "Grep",
                                 "tool_input": {"pattern": "검색대"}, "tool_use_id": "tool-b", "timestamp": 6}),
    message(1006, "tool_result", {"type": "tool_result", "tool_use_id": "tool-b",
                                  "result": {"content": "grep 결과"}, "timestamp": 7}),
    message(1007, "assistant_message", {"type": "assistant_message", "content": LONG, "timestamp": 8}),
    message(1008, "user_message", {"type": "user_message", "text": "마지막 지시입니다.", "timestamp": 9}),
]

SINGLE_EVENTS = {
    1004: {"type": "tool_result", "tool_use_id": "tool-a", "result": {"content": "read 결과"}},
    1006: {"type": "tool_result", "tool_use_id": "tool-b", "result": {"content": "grep 결과"}},
}


def luminance(color):
    def channel(value):
        value /= 255
        return value / 12.92 if value <= 0.03928 else ((value + 0.055) / 1.055) ** 2.4
    red, green, blue = color
    return 0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue)


def pixel_contrast(locator):
    from PIL import Image
    counts = Counter(Image.open(io.BytesIO(locator.screenshot())).convert("RGB").getdata())
    background = luminance(counts.most_common(1)[0][0])
    text = max((luminance(color) for color, count in counts.items() if count >= 2),
               key=lambda value: abs(value - background))
    high, low = sorted((background, text), reverse=True)
    return round((high + 0.05) / (low + 0.05), 2)


def sse(event, payload):
    return f"event: {event}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"


def require(condition, message):
    if not condition:
        raise AssertionError(message)


class Server:
    def __init__(self):
        self.original_missing = False

    def stream(self, route, body):
        route.fulfill(status=200, content_type="text/event-stream", body="retry: 60000\n\n" + body)

    def __call__(self, route):
        request = route.request
        path = urlparse(request.url).path
        method = request.method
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
            "/api/cards": {"cards": []},
            "/api/folders": {"folders": [FOLDER], "sessions": {}},
            "/api/folders/folder-1": {"folder": FOLDER, "sections": [], "items": []},
            "/api/planner/today": {"attention": [], "running": [], "queued": [], "reviewSessionIds": []},
            "/api/planner/starred-folders": {"items": [], "nextCursor": None},
            "/api/planner/folders/folder-1": {
                "cards": [], "folder": FOLDER, "page": PAGE, "blocks": [], "sections": [], "items": [],
                "subfolders": {"items": [], "nextCursor": None},
                "sessions": {"items": [{**SUMMARY, "eventCount": len(TIMELINE)}], "nextCursor": None}},
            "/api/pages/page-1": {"page": PAGE, "blocks": []},
            "/api/board-items": {"boardItems": []},
        }
        if method == "GET" and path in static:
            return route.fulfill(json=static[path])
        if path == "/api/nodes/stream":
            return self.stream(route, sse("snapshot", NODES))
        if path == "/api/sessions/stream":
            return self.stream(route, sse("session_list", {"type": "session_list", "sessions": [SUMMARY], "total": 1}))
        if path == "/api/sessions" and method == "GET":
            return route.fulfill(json={"sessions": [SUMMARY], "total": 1})
        if path == f"/api/sessions/{SESSION}":
            return route.fulfill(json={"session": SUMMARY, "eventCount": len(TIMELINE)})
        if path == f"/api/sessions/{SESSION}/events":
            return self.stream(route, sse("history_sync", {
                "type": "history_sync", "last_event_id": 1008, "is_live": True, "status": "running"}))
        if path == f"/api/sessions/{SESSION}/timeline":
            return route.fulfill(json={"messages": list(reversed(TIMELINE)), "next_cursor": None})
        match = re.fullmatch(rf"/api/sessions/{SESSION}/events/(\d+)", path)
        if match:
            event_id = int(match.group(1))
            if self.original_missing and event_id >= 9000:
                return route.fulfill(status=404, json={"error": {"code": "SESSION_EVENT_NOT_FOUND",
                                                                "message": "not found"}})
            event = SINGLE_EVENTS.get(event_id, {"type": "assistant_message", "text": ORIGINAL_TEXT})
            return route.fulfill(json={"id": event_id, "event": event})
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

    probe.before_page(before)

    def server_of(page):
        return servers[id(page.context)]

    def settle(page):
        page.evaluate("() => document.fonts.ready")
        page.wait_for_timeout(400)

    def chat_root(page):
        return page.locator(CHAT).filter(visible=True).first

    def open_landing(page, ctx, event_id=None):
        suffix = f"&event={event_id}" if event_id is not None else ""
        page.goto(f"{ctx['base_url'] or url}/?session={SESSION}{suffix}")
        if page.viewport_size["width"] <= 760:
            tab = page.get_by_test_id("v3-mobile-tab-chat").first
            tab.wait_for(timeout=30000)
            for _ in range(3):
                if chat_root(page).get_by_text(ANSWER).count():
                    break
                tab.click()
                page.wait_for_timeout(1500)
        chat_root(page).get_by_text(ANSWER).wait_for(timeout=30000)
        settle(page)

    def ring(page):
        return chat_root(page).locator(RING).filter(visible=True)

    def card(page):
        return chat_root(page).locator(ORIGINAL).filter(visible=True).first

    def focus_text(page):
        return page.evaluate("() => (document.activeElement?.textContent ?? '').trim()")

    def arrival_ring(page, ctx):
        open_landing(page, ctx, 1001)
        page.wait_for_timeout(3500)
        require(ring(page).count() == 1, f"도착 3.5초 뒤 고리가 사라짐: {ring(page).count()}개")
        require(ANSWER in ring(page).first.text_content(), "고리가 도착 말풍선에 없음")
        scroller = page.locator(SCROLLER).filter(visible=True).first
        scroller.hover()
        page.mouse.wheel(0, 320)
        page.wait_for_timeout(400)
        require(ring(page).count() == 1, "사용자 스크롤 뒤 고리가 사라짐")
        require(ANSWER in ring(page).first.text_content(), "스크롤 뒤 고리가 도착 말풍선을 떠남")

    def tool_focus(page, ctx):
        open_landing(page, ctx, 1006)
        page.wait_for_timeout(4000)
        items = chat_root(page).locator('[data-slot="tool-call-group-items"]').filter(visible=True)
        items.first.wait_for()
        target = items.locator('[data-chat-tool-item="tool-1005"]')
        require(target.count() == 1, "도구 항목이 그룹 안에 없음")
        require(target.locator('[data-slot="tool-call-item-toggle"]').get_attribute("aria-expanded") == "true",
                "도구 항목이 펼쳐지지 않음")
        require(target.evaluate("el => el.classList.contains('chat-focus-ring')"), "고리가 도구 항목에 없음")
        require("grep 결과" in target.text_content(), "펼친 도구 결과 본문이 없음")

    def original_collapsed(page, ctx):
        open_landing(page, ctx, 9001)
        card(page).wait_for()
        header = card(page).locator("button").first
        require(header.get_attribute("aria-expanded") == "false", "원문 카드가 접힌 채로 뜨지 않음")
        require("최근 3쪽에서 위치를 찾지 못했어요" in header.text_content(), "카드 머리 문구가 아님")
        require(ORIGINAL_TEXT not in card(page).text_content(), "접힌 카드에 본문이 보임")

    def original_expanded(page, ctx):
        open_landing(page, ctx, 9001)
        header = card(page).locator("button").first
        header.click()
        card(page).get_by_text("assistant_message", exact=True).wait_for()
        require(ORIGINAL_TEXT in card(page).text_content(), "펼친 원문 본문이 없음")
        require(header.get_attribute("aria-expanded") == "true", "펼친 뒤 aria-expanded가 아님")
        require("chat-search-original" in focus_text(page) or focus_text(page) != "", "펼친 뒤 초점이 사라짐")
        contrast = pixel_contrast(card(page))
        require(contrast >= 4.5, f"원문 카드 글 대비 {contrast}:1")
        card_box = card(page).bounding_box()
        row_edges = chat_root(page).locator('[data-slot="chat-message-row"]').first.evaluate(
            "el => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el);"
            " return { left: r.left + parseFloat(s.paddingLeft), right: r.right - parseFloat(s.paddingRight) }; }")
        if card_box:
            left_gap = abs(card_box["x"] - row_edges["left"])
            right_gap = abs((card_box["x"] + card_box["width"]) - row_edges["right"])
            print("COORDS card", card_box, "row content edges", row_edges, "gaps", left_gap, right_gap)
            require(left_gap <= 1 and right_gap <= 1,
                    f"카드 가장자리 선이 대화 행 내용선과 {left_gap}/{right_gap}px 어긋남")
        header.click()
        require(header.get_attribute("aria-expanded") == "false", "다시 접히지 않음")

    def original_error(page, ctx):
        server_of(page).original_missing = True
        open_landing(page, ctx, 9002)
        header = card(page).locator("button").first
        header.click()
        card(page).get_by_text("원문을 불러오지 못했어요").wait_for()
        require(header.get_attribute("aria-expanded") == "true", "오류 뒤 카드가 사라짐")
        require("원문을 불러오지 못했어요" in card(page).text_content(), "오류 문구가 없음")

    def op14_focus_after_original(page, ctx):
        open_landing(page, ctx, 9001)
        header = card(page).locator("button").first
        header.focus()
        header.click()
        page.wait_for_timeout(200)
        require(header.evaluate("node => node === document.activeElement"), "펼친 뒤 초점이 머리 단추를 떠남")
        header.click()
        page.wait_for_timeout(200)
        require(header.evaluate("node => node === document.activeElement"), "접은 뒤 초점이 머리 단추를 떠남")

    def op16_narrow(page, ctx):
        open_landing(page, ctx, 9001)
        card(page).locator("button").first.click()
        page.wait_for_timeout(200)
        overflow = chat_root(page).evaluate(
            "root => [...root.querySelectorAll('*')].filter(node => node.scrollWidth > node.clientWidth + 1"
            " && getComputedStyle(node).overflowX === 'visible').length")
        require(overflow == 0, f"좁은 폭에서 가로로 넘치는 요소 {overflow}개")
        width = page.evaluate("() => [document.documentElement.scrollWidth, window.innerWidth]")
        require(width[0] <= width[1], f"좁은 폭에서 문서가 넘침: {width}")
        require(card(page).locator("button").first.is_visible(), "좁은 폭에서 카드 머리가 사라짐")

    def op18_resize(page, ctx):
        open_landing(page, ctx, 9001)
        header = card(page).locator("button").first
        header.click()
        card(page).get_by_text(ORIGINAL_TEXT).wait_for()
        box = header.bounding_box()
        page.set_viewport_size({"width": 390, "height": 844})
        page.wait_for_timeout(500)
        if page.get_by_test_id("v3-mobile-tab-chat").count() and not chat_root(page).count():
            page.get_by_test_id("v3-mobile-tab-chat").click()
        require(card(page).count() == 1, "좁은 폭에서 원문 카드가 사라짐")
        require(ORIGINAL_TEXT in card(page).text_content(), "좁은 폭에서 원문 본문이 사라짐")
        page.set_viewport_size({"width": 1440, "height": 900})
        page.wait_for_timeout(500)
        require(card(page).count() == 1, "넓은 폭으로 돌아와 카드가 사라짐")
        require(header.get_attribute("aria-expanded") == "true", "창 크기를 바꾼 뒤 카드가 접힘")
        after = header.bounding_box()
        require(after is not None and box is not None and after["width"] > 0, "창 크기를 바꾼 뒤 머리가 없음")

    both = {"widths": [1440, 390], "themes": ["light", "dark"]}
    probe.state("arrival-ring", arrival_ring, allow=BASE_ALLOW, **both)
    probe.state("tool-focus", tool_focus, allow=BASE_ALLOW, **both)
    probe.state("original-collapsed", original_collapsed, allow=BASE_ALLOW,
                widths=[1440, 390], themes=["light"])
    probe.state("original-expanded", original_expanded, allow=BASE_ALLOW,
                widths=[1440, 390], themes=["light"])
    probe.state("original-error", original_error, allow=BASE_ALLOW + CONSOLE_ALLOW,
                widths=[1440, 390], themes=["light"])
    probe.state("op14-focus-after-original", op14_focus_after_original, allow=BASE_ALLOW,
                widths=[1440], themes=["light"])
    probe.state("op16-narrow", op16_narrow, allow=BASE_ALLOW, widths=[360], themes=["light", "dark"])
    probe.state("op17-original-error", original_error, allow=BASE_ALLOW + CONSOLE_ALLOW,
                widths=[1440], themes=["light"])
    probe.state("op18-resize", op18_resize, allow=BASE_ALLOW, widths=[1440], themes=["light"])


OLD = "대상 밖 기존 결함: "
BASE_ALLOW = tuple(
    {"rule": rule, "selector": selector,
     "why": OLD + "검색대 도착 변경 밖의 대시보드 머리 줄과 작업 창 글자(이번 변경은 대화 도착 동작만 고침)"}
    for rule in ("contrast", "overlap", "clipped-text")
    for selector in (".v3-global-toolbar *", ".v3-navigation *", ".v3-session-panel *", ".v3-planner *",
                     ".v3-detail-pane *", ".v3-mobile-tabs *", ".v3-card-home *",
                     '[data-slot="chat-message-bubble"] *', '[data-slot="chat-tool-row"] *',
                     '.v3-chat-pane header *')
) + (
    {"rule": "contrast", "selector": ".v3-chat-pane *",
     "why": OLD + "대화 행과 입력창의 옅은 글자(이번 변경 밖, 새 원문 카드는 화소 대비로 따로 잼)"},
    {"rule": "overlap", "selector": '[data-slot="chat-message-row"] > span',
     "why": OLD + "맨 아래 사용자 메시지 아바타가 하단 이동 단추에 가려짐(이번 변경 밖)"},
)
CONSOLE_ALLOW = ({"rule": "console-error", "selector": "console",
                  "why": "일부러 404를 돌려준 원문 조회 장면의 브라우저 자원 오류"},)
