"""카드 #2527 검색대 웹 대화 도착 화면 검수. screen-probe 시나리오이며 빌드한 unified-dashboard/dist를 띄운다.

    pnpm --dir unified-dashboard run build
    python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
        unified-dashboard/scripts/visual-check/card2527_web_landing_probe.py --out <캡처 폴더>
"""
import functools
import io
import json
import re
import threading
from collections import Counter
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

DIST = Path(__file__).resolve().parents[2] / "dist"
NOW = "2026-12-13T01:30:00.000Z"
SESSION = "session-landing"
CHAT = '[data-slot="chat-root"]'
SCROLLER = f'{CHAT} [data-virtuoso-scroller="true"]'
ORIGINAL = '[data-slot="chat-search-original"]'
ORIGINAL_BODY = '[data-slot="chat-search-original-body"]'
ORIGINAL_KIND = '[data-slot="chat-search-original-kind"]'
TOGGLE = ".chat-original-toggle"
RING = ".chat-focus-ring"
LONG = "도착한 자리를 지키는 고리는 사용자가 스크롤해도 남아야 하고, 새 검색이나 세션 전환에서만 걷혀야 합니다. " * 3
ANSWER = "도착한 자리를 지키는 대화입니다."
ORIGINAL_TEXT = "검색 색인이 가리킨 원문 대화의 본문입니다."
LONG_PARAGRAPH = ("검색 색인이 가리킨 원문 대화의 본문입니다. 실제 에이전트 응답은 이렇게 여러 문단과 목록, "
                  "코드 블록을 담고 길게 이어지는 경우가 흔합니다. ")
LONG_ORIGINAL = "\n\n".join(
    f"## 결과 {i}\n\n" + LONG_PARAGRAPH * 3 + "\n\n- 항목 하나\n- 항목 둘\n\n```ts\nconst value = 1;\n```"
    for i in range(1, 9)
)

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


def long_pages():
    pages = []
    for page in range(6):
        base = 3000 - page * 100
        rows = []
        for i in range(0, 100, 2):
            if i == 50:
                use = f"tool-p{page}"
                rows.append(message(base + i, "tool_start", {
                    "type": "tool_start", "tool_name": "Grep", "tool_input": {"pattern": f"쪽 {page}"},
                    "tool_use_id": use, "timestamp": base + i}))
                rows.append(message(base + i + 1, "tool_result", {
                    "type": "tool_result", "tool_use_id": use,
                    "result": {"content": f"grep 결과 쪽 {page}"}, "timestamp": base + i + 1}))
            else:
                rows.append(message(base + i, "user_message", {
                    "type": "user_message", "text": f"질문 {base + i}", "timestamp": base + i}))
                rows.append(message(base + i + 1, "assistant_message", {
                    "type": "assistant_message", "content": f"응답 {base + i + 1}", "timestamp": base + i + 1}))
        pages.append(rows)
    return pages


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
        self.original_missing = False
        self.failing = False
        self.held = []
        self.calls = {}
        self.pages = []
        self.read_pages = set()

    def event_calls(self, event_id):
        return self.calls.get(event_id, 0)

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
                "type": "history_sync", "last_event_id": 3099 if self.pages else 1008, "is_live": True, "status": "running"}))
        if path == f"/api/sessions/{SESSION}/timeline":
            if self.pages:
                index = int(parse_qs(urlparse(request.url).query).get("before", ["0"])[0])
                self.read_pages.add(index)
                cursor = str(index + 1) if index + 1 < len(self.pages) else None
                return route.fulfill(json={"messages": list(reversed(self.pages[index])), "next_cursor": cursor})
            return route.fulfill(json={"messages": list(reversed(TIMELINE)), "next_cursor": None})
        match = re.fullmatch(rf"/api/sessions/{SESSION}/events/(\d+)", path)
        if match:
            event_id = int(match.group(1))
            self.calls[event_id] = self.event_calls(event_id) + 1
            if self.pages:
                if event_id == 3051:
                    self.held.append(route)
                    return None
                row = next(row for rows in self.pages for row in rows if row["id"] == event_id)
                return route.fulfill(json={"id": event_id, "event": row["payload"]})
            if event_id >= 9000:
                if self.original_missing:
                    return route.fulfill(status=404, json={"error": {"code": "SESSION_EVENT_NOT_FOUND",
                                                                    "message": "not found"}})
                if self.failing:
                    return route.fulfill(status=500, json={"error": {"code": "EVENT_READ_FAILED",
                                                                    "message": "boom"}})
                if event_id == 9004:
                    self.held.append(route)
                    return None
                if event_id == 9010:
                    return route.fulfill(json={"id": event_id,
                                               "event": {"type": "assistant_message", "text": LONG_ORIGINAL}})
            event = SINGLE_EVENTS.get(event_id, {"type": "assistant_message", "text": ORIGINAL_TEXT})
            return route.fulfill(json={"id": event_id, "event": event})
        return route.fulfill(json={})


def scenario(probe):
    url = probe.serve(DIST)
    components_url = serve_spa(probe, DIST)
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

    def header(page):
        return card(page).locator(TOGGLE).first

    def require_no_card(page):
        count = chat_root(page).locator(ORIGINAL).count()
        require(count == 0, f"고리가 붙은 도착에 원문 카드 {count}개")

    def paged_tool(page, ctx, event_id):
        server = server_of(page)
        server.pages = long_pages()
        page.goto(f"{ctx['base_url'] or url}/?session={SESSION}&event={event_id}")
        if event_id == 3051:
            for _ in range(60):
                if server.held and 1 in server.read_pages:
                    break
                page.wait_for_timeout(50)
            require(server.held and 1 in server.read_pages, "단건 조회와 이전 쪽 읽기가 겹치지 않음")
            page.wait_for_timeout(900)
            for route in server.held:
                route.fulfill(json={"id": event_id, "event": server.pages[0][51]["payload"]})
        target = chat_root(page).locator(f'[data-tree-node-id="tool-{event_id - 1}"].chat-focus-ring')
        target.wait_for(timeout=30000)
        settle(page)
        require("Grep" in target.text_content(), "고리가 검색한 도구 행에 없음")
        require_no_card(page)

    def arrival_ring(page, ctx):
        open_landing(page, ctx, 1001)
        page.wait_for_timeout(3500)
        require_no_card(page)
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
        require_no_card(page)
        require(target.count() == 1, "도구 항목이 그룹 안에 없음")
        require(target.locator('[data-slot="tool-call-item-toggle"]').get_attribute("aria-expanded") == "true",
                "도구 항목이 펼쳐지지 않음")
        require(target.evaluate("el => el.classList.contains('chat-focus-ring')"), "고리가 도구 항목에 없음")
        require("grep 결과" in target.text_content(), "펼친 도구 결과 본문이 없음")

    def original_collapsed(page, ctx):
        open_landing(page, ctx, 9001)
        card(page).wait_for()
        require(header(page).get_attribute("aria-expanded") == "false", "원문 카드가 접힌 채로 뜨지 않음")
        require("최근 3쪽에서 위치를 찾지 못했어요" in header(page).text_content(), "카드 머리 문구가 아님")
        require(ORIGINAL_TEXT not in card(page).text_content(), "접힌 카드에 본문이 보임")

    def message_edges(page):
        return chat_root(page).locator('[data-slot="chat-message-row"]').first.evaluate(
            "el => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el);"
            " return { left: r.left + parseFloat(s.paddingLeft), right: r.right - parseFloat(s.paddingRight) }; }")

    def check_original_edges(page):
        edges = card(page).evaluate("""(el, [kind, body, toggle]) => {
          const left = node => {
            const range = document.createRange();
            range.selectNodeContents(node);
            return range.getClientRects()[0].left;
          };
          const content = el.querySelector(body);
          const head = el.querySelector(toggle).getBoundingClientRect();
          const box = content.getBoundingClientRect();
          const outer = el.getBoundingClientRect();
          return {
            starts: [el.querySelector(toggle + ' svg').getBoundingClientRect().left,
                     left(el.querySelector(kind)), left(content.querySelector('p,h1,h2,h3'))],
            inside: box.left > outer.left && box.right < outer.right && content.scrollWidth <= content.clientWidth,
            code: [...content.querySelectorAll('pre')].every(pre => {
              const r = pre.getBoundingClientRect();
              return r.left >= box.left && r.right <= head.right + 1;
            }),
          };
        }""", [ORIGINAL_KIND, ORIGINAL_BODY, TOGGLE])
        print("COORDS original", edges)
        require(max(edges["starts"]) - min(edges["starts"]) <= 1, f"원문 시작선 불일치 {edges}")
        require(edges["inside"] and edges["code"], f"본문 또는 코드 상자 넘침 {edges}")

    def original_expanded(page, ctx):
        open_landing(page, ctx, 9001)
        header(page).click()
        card(page).locator(ORIGINAL_KIND).get_by_text("검수원", exact=True).wait_for()
        require("assistant_message" not in card(page).text_content(), "내부 이벤트 이름 assistant_message가 보임")
        require(ORIGINAL_TEXT in card(page).text_content(), "펼친 원문 본문이 없음")
        require(header(page).get_attribute("aria-expanded") == "true", "펼친 뒤 aria-expanded가 아님")
        check_original_edges(page)
        contrast = pixel_contrast(card(page))
        require(contrast >= 4.5, f"원문 카드 글 대비 {contrast}:1")
        card_box = card(page).bounding_box()
        row_edges = message_edges(page)
        if card_box:
            left_gap = abs(card_box["x"] - row_edges["left"])
            right_gap = abs((card_box["x"] + card_box["width"]) - row_edges["right"])
            print("COORDS card", card_box, "row content edges", row_edges, "gaps", left_gap, right_gap)
            require(left_gap <= 1 and right_gap <= 1,
                    f"카드 가장자리 선이 대화 행 내용선과 {left_gap}/{right_gap}px 어긋남")

    def original_collapse(page, ctx):
        open_landing(page, ctx, 9001)
        header(page).click()
        card(page).get_by_text(ORIGINAL_TEXT).wait_for()
        require(header(page).get_attribute("aria-expanded") == "true", "펼치지 못함")
        header(page).click()
        page.wait_for_timeout(200)
        require(header(page).get_attribute("aria-expanded") == "false", "다시 접히지 않음")
        require(card(page).locator(ORIGINAL_BODY).count() == 0, "접은 뒤에도 원문 본문이 남음")
        require(header(page).evaluate("node => node === document.activeElement"), "접은 뒤 초점이 머리 단추를 떠남")

    def long_original(page, ctx):
        open_landing(page, ctx, 9010)
        card(page).wait_for()
        header(page).click()
        card(page).locator(ORIGINAL_BODY).get_by_text("결과 8").wait_for()
        page.wait_for_timeout(300)
        geom = chat_root(page).evaluate("""root => {
          const r = el => { if (!el) return null; const b = el.getBoundingClientRect();
            return {top: b.top, bottom: b.bottom, left: b.left, right: b.right,
                    width: b.width, height: b.height}; };
          const card = root.querySelector('[data-slot="chat-search-original"]');
          const body = card && card.querySelector('[data-slot="chat-search-original-body"]');
          const scroller = root.querySelector('[data-virtuoso-scroller="true"]');
          const composer = root.querySelector('textarea, [contenteditable="true"]');
          const ul = body && body.querySelector('ul');
          const style = body ? getComputedStyle(body) : null;
          return {
            root: r(root), card: r(card), scroller: r(scroller), composer: r(composer),
            cardMax: card ? getComputedStyle(card).maxHeight : null,
            bodyScroll: body ? [body.scrollHeight, body.clientHeight, body.scrollWidth, body.clientWidth] : null,
            bodyPaddingLeft: style ? parseFloat(style.paddingLeft) : null,
            ulGap: ul ? ul.getBoundingClientRect().left - body.getBoundingClientRect().left : null,
          };
        }""")
        check_original_edges(page)
        print("COORDS long-original", geom)
        limit = geom["root"]["height"] * 0.4
        require(geom["card"] is not None, "원문 카드가 없음")
        require(geom["card"]["height"] <= limit + 1,
                f"원문 카드 높이 {geom['card']['height']:.1f} > 40% 상한 {limit:.1f}")
        require(geom["bodyScroll"] is not None, "원문 본문 칸이 없음")
        require(geom["bodyScroll"][0] > geom["bodyScroll"][1] + 10,
                f"긴 원문이 본문 칸 안에서 스크롤되지 않음: {geom['bodyScroll'][:2]}")
        require(geom["bodyScroll"][2] <= geom["bodyScroll"][3] + 1,
                f"본문 칸이 가로로 넘침: {geom['bodyScroll'][2:4]}")
        require(geom["bodyPaddingLeft"] >= 8, f"본문 칸 왼쪽 여백 {geom['bodyPaddingLeft']}px")
        require(geom["ulGap"] >= 18, f"목록 머리점 자리 {geom['ulGap']}px: 스크롤 칸이 머리점 왼쪽을 자름")
        require(geom["scroller"]["height"] >= geom["root"]["height"] * 0.2,
                f"원문 카드가 목록을 덮음: 목록 높이 {geom['scroller']['height']:.1f}")
        require(geom["composer"] is not None, "입력창이 없음")
        require(geom["composer"]["top"] >= geom["card"]["bottom"] - 1, "원문 카드가 입력창을 덮음")
        require(geom["composer"]["bottom"] <= geom["root"]["bottom"] + 1, "입력창이 대화 칸 밖으로 나감")

    def original_wheel(page, ctx):
        open_landing(page, ctx, 9001)
        header(page).click()
        card(page).get_by_text(ORIGINAL_TEXT).wait_for()
        scroller = page.locator(SCROLLER).filter(visible=True).first
        scroller.hover()

        def stays(step):
            require(card(page).count() == 1, f"{step} 뒤 원문 카드가 사라짐")
            require(header(page).get_attribute("aria-expanded") == "true", f"{step} 뒤 카드가 접힘")
            require(ORIGINAL_TEXT in card(page).text_content(), f"{step} 뒤 원문 본문이 사라짐")

        page.mouse.wheel(0, -240)
        page.wait_for_timeout(400)
        stays("휠 위")
        page.mouse.wheel(0, 240)
        page.wait_for_timeout(400)
        stays("휠 아래")
        page.keyboard.press("PageDown")
        page.wait_for_timeout(400)
        stays("PageDown")
        page.keyboard.press("Tab")
        page.wait_for_timeout(200)
        stays("Tab")

    def original_error(page, ctx):
        server_of(page).original_missing = True
        open_landing(page, ctx, 9002)
        header(page).click()
        card(page).get_by_text("원문을 불러오지 못했어요").wait_for()
        require(header(page).get_attribute("aria-expanded") == "true", "오류 뒤 카드가 사라짐")
        require("원문을 불러오지 못했어요" in card(page).text_content(), "오류 문구가 없음")
        require("다시 시도" in card(page).text_content(), "다시 시도 단추가 없음")

    def original_loading(page, ctx):
        open_landing(page, ctx, 9004)
        header(page).click()
        card(page).get_by_text("불러오는 중").wait_for()
        server = server_of(page)
        for _ in range(40):
            if server.held:
                break
            page.wait_for_timeout(100)
        require(len(server.held) >= 1, "원문 단건 조회 요청이 붙잡히지 않음")

    def original_loaded(page, ctx):
        original_loading(page, ctx)
        for route in server_of(page).held:
            route.fulfill(json={"id": 9004, "event": {"type": "assistant_message", "text": ORIGINAL_TEXT}})
        card(page).get_by_text(ORIGINAL_TEXT).wait_for()
        require("불러오는 중" not in card(page).text_content(), "본문이 온 뒤에도 진행 표시가 남음")

    def original_retry(page, ctx):
        open_landing(page, ctx, 9003)
        server = server_of(page)
        server.failing = True
        header(page).click()
        card(page).get_by_text("원문을 불러오지 못했어요").wait_for()
        require("다시 시도" in card(page).text_content(), "다시 시도 단추가 없음")
        before = server.event_calls(9003)
        server.failing = False
        card(page).get_by_role("button", name="다시 시도").click()
        card(page).get_by_text(ORIGINAL_TEXT).wait_for()
        after = server.event_calls(9003)
        require(after > before, f"다시 시도가 단건 조회를 다시 부르지 않음: {before} -> {after}")
        require("원문을 불러오지 못했어요" not in card(page).text_content(), "성공한 뒤에도 오류 문구가 남음")

    def original_focus_ring(page, ctx):
        open_landing(page, ctx, 9001)
        header(page).click()
        page.wait_for_timeout(200)
        mouse = header(page).evaluate("""node => { const s = getComputedStyle(node);
          return { focusVisible: node.matches(':focus-visible'), outline: s.outlineStyle, shadow: s.boxShadow }; }""")
        require(not mouse["focusVisible"], "마우스로 누른 머리 단추가 :focus-visible임")
        require(mouse["outline"] == "none", f"마우스 초점 외곽선이 남음: {mouse}")
        require(mouse["shadow"] == "none", f"마우스 초점에 고리가 남음: {mouse}")
        header(page).evaluate("node => node.blur()")
        found = None
        for index in range(160):
            page.keyboard.press("Tab")
            if header(page).evaluate("node => node === document.activeElement"):
                found = index
                break
        require(found is not None, "Tab으로 원문 카드 머리에 초점이 닿지 않음")
        for _ in range(20):
            if "2px" in header(page).evaluate("node => getComputedStyle(node).boxShadow"):
                break
            page.wait_for_timeout(100)
        style = header(page).evaluate("""node => {
          const s = getComputedStyle(node);
          const probe = document.createElement('span');
          probe.style.borderRadius = 'var(--radius-floor)';
          probe.style.color = 'var(--ring)';
          document.body.appendChild(probe);
          const ps = getComputedStyle(probe);
          const floor = ps.borderRadius;
          const ring = ps.color;
          probe.remove();
          return { focusVisible: node.matches(':focus-visible'), outline: s.outlineStyle,
                   outlineWidth: s.outlineWidth, radius: s.borderRadius, boxShadow: s.boxShadow,
                   floor, ring };
        }""")
        print("COORDS original-focus-ring", {"tabs": found, **style})
        require(style["focusVisible"], "키보드 초점이 :focus-visible이 아님")
        require(style["outline"] == "none", f"키보드 초점 외곽선이 남음: {style}")
        require(style["radius"] == style["floor"], f"초점 고리 모서리 {style['radius']} != {style['floor']}")
        require(style["boxShadow"] != "none" and "2px" in style["boxShadow"],
                f"키보드 초점 고리가 없음: {style['boxShadow']}")
        require(style["ring"].replace(" ", "") in style["boxShadow"].replace(" ", ""),
                f"초점 고리 색이 --ring과 다름: {style}")
        return card(page)

    def tool_ring(page, ctx):
        open_landing(page, ctx, 1006)
        target = chat_root(page).locator('[data-chat-tool-item="tool-1005"]').first
        target.wait_for()
        page.wait_for_timeout(3500)
        require_no_card(page)
        require(target.evaluate("el => el.classList.contains('chat-focus-ring')"), "고리가 도구 항목에 없음")
        metrics = target.evaluate("""el => {
          const s = getComputedStyle(el);
          const prev = el.previousElementSibling;
          const glyph = el.querySelector('[data-slot="tool-call-item-toggle"] > span');
          const prevGlyph = prev && prev.querySelector('[data-slot="tool-call-item-toggle"] > span');
          const r = el.getBoundingClientRect();
          const pr = prev ? prev.getBoundingClientRect() : null;
          const g = glyph ? glyph.getBoundingClientRect() : null;
          const pg = prevGlyph ? prevGlyph.getBoundingClientRect() : null;
          return {
            padding: [parseFloat(s.paddingTop), parseFloat(s.paddingRight),
                      parseFloat(s.paddingBottom), parseFloat(s.paddingLeft)],
            right: r.right,
            radius: s.borderRadius, shadow: s.boxShadow,
            hasPrev: prev !== null, gapAbove: pr ? r.top - pr.bottom : null,
            glyphLeft: g ? g.left : null, prevGlyphLeft: pg ? pg.left : null,
          };
        }""")
        metrics["edge"] = message_edges(page)["right"]
        print("COORDS tool-ring", metrics)
        require(metrics["padding"] == [4, 8, 4, 8], f"도구 항목 안쪽 여백 {metrics['padding']}")
        require(abs(metrics["right"] - metrics["edge"]) <= 1, f"도구 고리 오른쪽 불일치 {metrics}")
        require(metrics["hasPrev"], "고리 앞 도구 항목이 없음")
        require(metrics["gapAbove"] >= 4,
                f"고리 윗선이 위 항목과 {metrics['gapAbove']:.1f}px밖에 안 떨어짐")
        require(abs(metrics["glyphLeft"] - metrics["prevGlyphLeft"]) <= 0.6,
                f"▼ 시작선이 위 항목과 {metrics['glyphLeft'] - metrics['prevGlyphLeft']:.1f}px 어긋남")
        require(metrics["shadow"] != "none" and "2px" in metrics["shadow"], "도구 항목 고리가 없음")
        require(metrics["radius"] != "0px", "도구 항목 고리 모서리가 각짐")

    def tool_ring_manuscript(page, ctx):
        page.goto(f"{components_url}/components")
        sample = page.locator('[data-testid="manuscript-activity-review-sample"]').first
        sample.wait_for(timeout=30000)
        sample.scroll_into_view_if_needed()
        target = sample.locator('[data-chat-tool-item="review-tool-search"]').first
        target.wait_for()
        sibling = sample.locator('[data-chat-tool-item="review-tool-read"]').first
        sibling_toggle = sibling.locator('[data-slot="tool-call-item-toggle"]').first
        target.evaluate("el => el.classList.add('chat-focus-ring')")
        page.wait_for_timeout(100)
        metrics = target.evaluate("""el => {
          const s = getComputedStyle(el);
          const prev = el.previousElementSibling;
          const toggle = el.querySelector('[data-slot="tool-call-item-toggle"]');
          const r = el.getBoundingClientRect();
          const pr = prev ? prev.getBoundingClientRect() : null;
          const tr = toggle ? toggle.getBoundingClientRect() : null;
          return {
            padding: [parseFloat(s.paddingTop), parseFloat(s.paddingRight),
                      parseFloat(s.paddingBottom), parseFloat(s.paddingLeft)],
            right: r.right,
            edge: el.closest('[data-slot="chat-activity-row"]').querySelector('[data-slot="manuscript-activity-toggle"]').getBoundingClientRect().right,
            hasPrev: prev !== null, gapAbove: pr ? r.top - pr.bottom : null,
            toggleLeft: tr ? tr.left : null, radius: s.borderRadius, shadow: s.boxShadow,
          };
        }""")
        plain = sibling_toggle.evaluate("el => el.getBoundingClientRect().left")
        print("COORDS tool-ring-manuscript", metrics, "plain toggle", plain)
        require(metrics["padding"] == [4, 8, 4, 8], f"원고형 도구 항목 안쪽 여백 {metrics['padding']}")
        require(abs(metrics["right"] - metrics["edge"]) <= 1, f"도구 고리 오른쪽 불일치 {metrics}")
        require(metrics["hasPrev"], "원고형 고리 앞 줄이 없음")
        require(metrics["gapAbove"] >= 4,
                f"원고형 고리 윗선이 위 줄과 {metrics['gapAbove']:.1f}px밖에 안 떨어짐")
        require(abs(metrics["toggleLeft"] - plain) <= 0.6,
                f"원고형 ▼ 시작선이 앞 도구 항목과 {metrics['toggleLeft'] - plain:.1f}px 어긋남")
        require(metrics["shadow"] != "none" and "2px" in metrics["shadow"], "원고형 도구 항목 고리가 없음")
        require(metrics["radius"] != "0px", "원고형 도구 항목 고리 모서리가 각짐")

    def op14_focus_after_original(page, ctx):
        open_landing(page, ctx, 9001)
        header(page).focus()
        header(page).click()
        page.wait_for_timeout(200)
        require(header(page).evaluate("node => node === document.activeElement"), "펼친 뒤 초점이 머리 단추를 떠남")
        header(page).click()
        page.wait_for_timeout(200)
        require(header(page).evaluate("node => node === document.activeElement"), "접은 뒤 초점이 머리 단추를 떠남")

    def op16_narrow(page, ctx):
        open_landing(page, ctx, 9001)
        header(page).click()
        page.wait_for_timeout(200)
        overflow = chat_root(page).evaluate(
            "root => [...root.querySelectorAll('*')].filter(node => node.scrollWidth > node.clientWidth + 1"
            " && getComputedStyle(node).overflowX === 'visible').length")
        require(overflow == 0, f"좁은 폭에서 가로로 넘치는 요소 {overflow}개")
        width = page.evaluate("() => [document.documentElement.scrollWidth, window.innerWidth]")
        require(width[0] <= width[1], f"좁은 폭에서 문서가 넘침: {width}")
        require(header(page).is_visible(), "좁은 폭에서 카드 머리가 사라짐")

    def op18_resize(page, ctx):
        open_landing(page, ctx, 9001)
        header(page).click()
        card(page).get_by_text(ORIGINAL_TEXT).wait_for()
        box = header(page).bounding_box()
        page.set_viewport_size({"width": 390, "height": 844})
        page.wait_for_timeout(500)
        if page.get_by_test_id("v3-mobile-tab-chat").count() and not chat_root(page).count():
            page.get_by_test_id("v3-mobile-tab-chat").click()
        require(card(page).count() == 1, "좁은 폭에서 원문 카드가 사라짐")
        require(ORIGINAL_TEXT in card(page).text_content(), "좁은 폭에서 원문 본문이 사라짐")
        page.set_viewport_size({"width": 1440, "height": 900})
        page.wait_for_timeout(500)
        require(card(page).count() == 1, "넓은 폭으로 돌아와 카드가 사라짐")
        require(header(page).get_attribute("aria-expanded") == "true", "창 크기를 바꾼 뒤 카드가 접힘")
        after = header(page).bounding_box()
        require(after is not None and box is not None and after["width"] > 0, "창 크기를 바꾼 뒤 머리가 없음")

    both = {"widths": [1440, 390], "themes": ["light", "dark"]}
    probe.state("arrival-ring", arrival_ring, allow=BASE_ALLOW, **both)
    probe.state("tool-focus", tool_focus, allow=BASE_ALLOW, **both)
    probe.state("tool-page-two", functools.partial(paged_tool, event_id=2951),
                widths=[1440], themes=["light"], allow=BASE_ALLOW)
    probe.state("tool-slow", functools.partial(paged_tool, event_id=3051),
                widths=[1440], themes=["light"], allow=BASE_ALLOW)
    probe.state("original-collapsed", original_collapsed, allow=BASE_ALLOW,
                widths=[1440, 390], themes=["light"])
    probe.state("original-expanded", original_expanded, allow=BASE_ALLOW,
                widths=[1440, 390, 360], themes=["light"])
    probe.state("original-collapse", original_collapse, allow=BASE_ALLOW,
                widths=[1440], themes=["light"])
    probe.state("long-original", long_original, allow=BASE_ALLOW,
                widths=[1440, 390, 360], themes=["light"])
    probe.state("original-wheel", original_wheel, allow=BASE_ALLOW,
                widths=[1440], themes=["light"])
    probe.state("original-focus-ring", original_focus_ring, allow=BASE_ALLOW,
                widths=[1440], themes=["light", "dark"])
    probe.state("original-loaded", original_loaded, allow=BASE_ALLOW,
                widths=[1440], themes=["light"])
    probe.state("original-loading", original_loading, allow=BASE_ALLOW,
                widths=[1440, 390], themes=["light"])
    probe.state("original-error", original_error, allow=BASE_ALLOW + CONSOLE_ALLOW,
                widths=[1440, 390], themes=["light"])
    probe.state("original-retry", original_retry, allow=BASE_ALLOW + CONSOLE_ALLOW,
                widths=[1440], themes=["light"])
    probe.state("tool-ring", tool_ring, allow=BASE_ALLOW,
                widths=[1440, 390, 360], themes=["light", "dark"])
    probe.state("tool-ring-manuscript", tool_ring_manuscript,
                allow=BASE_ALLOW + COMPONENTS_ALLOW + COMPONENTS_CONSOLE_ALLOW,
                widths=[1440, 390, 360], themes=["light"])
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
    {"rule": "row-mismatch", "selector": ".v3-navigation .v3-project-drag-handle",
     "why": OLD + "폴더 탐색 행과 끌기 손잡이의 높이 차이"},
    {"rule": "small-target", "selector": f"{ORIGINAL} {TOGGLE}",
     "why": "이 단위에서 만든 원문 카드 머리 단추로 카드 폭 전체를 쓰는 한 줄 단추"},
    {"rule": "small-target", "selector": f"{ORIGINAL} button.text-accent-blue",
     "why": OLD + "공용 ShowFullContentButton의 로딩과 재시도 단추는 본문 한 줄 높이"},
    {"rule": "contrast", "selector": f"{ORIGINAL} button.text-accent-blue",
     "why": OLD + "공용 ShowFullContentButton의 로딩과 다시 시도 글자는 text-accent-blue를 사용"},
    {"rule": "contrast", "selector": f"{ORIGINAL_BODY} pre code span",
     "why": OLD + "공용 코드 블록의 구문 강조 글자"},
    {"rule": "contrast", "selector": f".v3-chat-pane *:not({ORIGINAL}, {ORIGINAL} *)",
     "why": OLD + "대화 행과 입력창의 옅은 글자(이번 변경 밖, 새 원문 카드는 화소 대비로 따로 잼)"},
    {"rule": "overlap", "selector": '[data-slot="chat-message-row"] > span',
     "why": OLD + "맨 아래 사용자 메시지 아바타가 하단 이동 단추에 가려짐(이번 변경 밖)"},
)
CONSOLE_ALLOW = ({"rule": "console-error", "selector": "console",
                  "why": "일부러 404·500을 돌려준 원문 조회 장면의 브라우저 자원 오류"},)
COMPONENTS_ALLOW = tuple(
    {"rule": rule, "selector": selector,
     "why": OLD + "정적 부품 검수 페이지의 옅은 글자와 겹침(이번 변경은 원고형 도구 항목 여백만 확인)"}
    for rule in ("contrast", "overlap", "clipped-text")
    for selector in (".v3-components-main", ".v3-components-main *")
) + tuple(
    {"rule": rule, "selector": '.v3-components-main *:not([data-testid="manuscript-activity-review-sample"] *)',
     "why": OLD + "원고형 도구 묶음 밖의 부품 견본에서 " + reason}
    for rule, reason in (
        ("small-target", "단추 누름 영역이 작음"),
        ("row-mismatch", "이웃한 조작 요소의 높이가 다름"),
        ("control-selectable", "조작 요소의 글자가 선택됨"),
        ("broken-token", "좁은 폭에서 긴 낱말이 나뉨"),
    )
)
COMPONENTS_CONSOLE_ALLOW = ({"rule": "console-error", "selector": "console",
                             "why": OLD + "부품 검수 페이지가 부르는 부가 API의 빈 응답(이번 변경 밖)"},)
