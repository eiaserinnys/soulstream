"""카드 #2527 검색 결과 띠 화면 검수. screen-probe 시나리오이며 빌드한 unified-dashboard/dist를 띄운다.

    pnpm --dir unified-dashboard run build
    python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
        unified-dashboard/scripts/visual-check/card2527_web_band_probe.py --out <캡처 폴더>
"""
import io
import json
import re
from collections import Counter
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

from playwright.sync_api import expect

DIST = Path(__file__).resolve().parents[2] / "dist"
NOW = "2026-12-13T01:30:00.000Z"
PH = "세션과 대화 검색"
QUERY = "세션"
LONG_QUERY = "세션 " + "아주 긴 검색어 표본 " * 6
BAND = '[data-slot="search-band"]'
CHAT = '[data-slot="chat-root"]'
SCROLLER = '[data-virtuoso-scroller="true"]'
RING = ".chat-focus-ring"
AGENT = "표본 담당"
FOLDER = {
    "id": "f0", "name": "검수 작업실", "sortOrder": 0, "parentFolderId": None,
    "archived": False, "settings": {},
}
FOLDER1 = {
    "id": "f1", "name": "다음 작업실", "sortOrder": 1, "parentFolderId": None,
    "archived": False, "settings": {},
}
PAGE = {
    "id": "p-f0", "title": "검수 작업실", "metadata": {}, "version": 1,
    "createdAt": NOW, "updatedAt": NOW,
}
CARD = {
    "id": "card-band", "number": 2527, "folderId": "f0", "title": "카드 이름 표본",
    "request": "검색 결과 띠를 확인합니다.", "brief": "", "attachments": [],
    "status": "running", "blockedKind": None, "blockedDetail": None,
    "positionKey": "a0", "queuePositionKey": None, "assigneeKind": "agent",
    "assigneeAgentId": "agent-band", "assigneeUserId": None,
    "assigneeSessionId": "s-band-e", "nodeId": "node-band", "modelPreset": None,
    "version": 1, "archived": False, "createdAt": NOW, "updatedAt": NOW,
    "items": [], "now": None, "dependsOn": [],
}
CARD_DETAIL = {"card": CARD, "reports": [], "questions": [], "sessions": [], "comments": [], "notes": []}
SESSIONS = [
    {
        "id": "s-band-a", "first": 1000, "title": "띠 도착 표본 세션",
        "matches": [(1005, "assistant_message"), (1012, "user_message"), (1019, "assistant_message")],
    },
    {
        "id": "s-band-b", "first": 2000, "title": "다음 세션 표본",
        "matches": [(2005, "assistant_message")], "folder": "f1",
    },
    {
        "id": "s-band-tool", "first": 3000, "title": "도구 결과 표본 세션",
        "matches": [(3008, "tool_start")],
    },
    {
        "id": "s-band-c", "first": 4000, "title": "고른 행을 따라가는 세션",
        "matches": [(4005, "assistant_message"), (4016, "user_message"), (4008, "tool_start")],
        "trace": "tool:band-late",
    },
    {
        "id": "s-band-d", "first": 5000, "title": "이름으로 찾은 세션",
        "matches": [],
    },
    {
        "id": "s-band-e", "first": 6000, "title": "카드로 이어지는 세션",
        "matches": [(6005, "assistant_message")],
        "card": "card-band", "card_title": "카드 이름 표본",
    },
]
BY_ID = {session["id"]: session for session in SESSIONS}
EXCERPTS = {
    1005: "세션 검색 결과로 도착한 응답입니다.",
    1012: "세션 검색에서 찾은 질문입니다.",
    1019: "세션의 마지막 일치 응답입니다.",
    2005: "다음 세션에서 찾은 응답입니다.",
    3008: "세션 표본 파일을 읽은 도구 호출입니다.",
    4005: "고른 행을 따라온 응답입니다.",
    4016: "고른 행을 따라온 질문입니다.",
    4008: "세션 표본을 늦게 읽은 도구 결과입니다.",
    6005: "카드로 이어지는 세션의 응답입니다.",
}
TRACES = {
    "tool:band-late": {
        "timeline_id": "tool:band-late", "tool_use_id": "tool-band",
        "tool_name": "Read", "status": "completed",
        "input": {"file_path": "/tmp/card2527/세션-늦게-온-본문.txt"},
        "result": "세션 표본 파일을 늦게 읽은 결과입니다.",
    },
}
SEED_RECENT = (
    "localStorage.setItem('soul-session-search', JSON.stringify({state:{scope:'all',"
    "filters:{folderId:null,nodeId:null,statuses:[],backends:[],period:'all',"
    "eventCategories:['messages','responses'],includeTurnSummaries:false,"
    "includeHighlight:false,includeStory:false},recentQueries:[],"
    "recentSessionIds:['s-band-e']},version:0}));"
)
INIT_SCRIPT = """
localStorage.setItem('soul-dashboard-theme', '__THEME__');
localStorage.setItem('ls.webglGlass','0');
localStorage.setItem('soulstream-pas-device:qa@example.test',
  JSON.stringify({openOnStart:false, showWeeklyUsage:false}));
Object.defineProperty(navigator.serviceWorker, 'register', { configurable: true,
  value: async () => ({ update: async () => undefined, active: null, installing: null,
    addEventListener: () => undefined, removeEventListener: () => undefined }) });
Object.defineProperty(navigator.serviceWorker, 'controller', { configurable: true, get: () => null });
"""


def require(condition, message):
    if not condition:
        raise AssertionError(message)


def message(event_id, event_type, payload):
    return {"id": event_id, "parent_event_id": None, "event_type": event_type,
            "created_at": NOW, "payload": payload}


def timeline_of(session):
    first = session["first"]
    matched = dict(session["matches"])
    rows = []
    for offset in range(24):
        event_id = first + offset
        event_type = matched.get(event_id)
        if event_type == "tool_start":
            late = "trace" in session
            rows.append(message(event_id, "tool_start", {
                "type": "tool_start", "tool_name": "Read",
                "tool_input": {"file_path": "/tmp/card2527/표본-파일.txt" if late else "/tmp/card2527/세션-표본.txt"},
                "tool_use_id": "tool-band",
                **({"timeline_id": session["trace"]} if late else {}),
                "timestamp": event_id}))
            rows.append(message(event_id + 1, "tool_result", {
                "type": "tool_result", "tool_use_id": "tool-band",
                "result": {"content": "표본 파일을 읽은 결과입니다." if late else "세션 표본 파일을 읽은 결과입니다."},
                "timestamp": event_id + 1}))
        elif event_type == "user_message":
            rows.append(message(event_id, "user_message", {
                "type": "user_message", "text": EXCERPTS[event_id], "timestamp": event_id}))
        elif event_type == "assistant_message":
            rows.append(message(event_id, "assistant_message", {
                "type": "assistant_message", "content": EXCERPTS[event_id], "timestamp": event_id}))
        elif offset % 2 == 0:
            rows.append(message(event_id, "user_message", {
                "type": "user_message",
                "text": f"{offset + 1}번째 질문입니다. 세션 기록을 확인해 주세요.",
                "timestamp": event_id}))
        else:
            rows.append(message(event_id, "assistant_message", {
                "type": "assistant_message",
                "content": f"{offset + 1}번째 응답입니다. 검색한 세션의 대화를 이어서 읽습니다.",
                "timestamp": event_id}))
    return rows


TIMELINES = {session["id"]: timeline_of(session) for session in SESSIONS}


def summary(session_id, card_title=False, panel=False):
    session = BY_ID[session_id]
    folder = session.get("folder", "f0")
    row = {
        "agentSessionId": session_id, "agent_session_id": session_id,
        "displayName": session["title"], "display_name": session["title"],
        "title": session["title"],
        "status": "running" if panel and session_id in ("s-band-c", "s-band-e") else "completed", "eventCount": len(TIMELINES[session_id]),
        "agentId": "agent-band", "agentName": AGENT, "agent_name": AGENT,
        "nodeId": "node-band", "backend": "codex",
        "folderId": folder, "folder_id": folder,
        "cardId": session.get("card"), "card_id": session.get("card"),
        "createdAt": NOW, "updatedAt": NOW, "updated_at": NOW,
    }
    if card_title:
        row["cardTitle"] = session.get("card_title")
        row["card_title"] = session.get("card_title")
    return row


def session_result(session):
    matches = session["matches"]
    best_id, best_type = matches[0] if matches else (None, None)
    return {
        "session_id": session["id"],
        "card_id": session.get("card"),
        "card_title": session.get("card_title"),
        "folder_id": session.get("folder", "f0"), "node_id": "node-band", "status": "completed",
        "created_at": NOW, "backend": "codex", "agent_name": AGENT,
        "review_required": False, "title": session["title"],
        "excerpt": EXCERPTS.get(best_id, "세션 기록"),
        "updated_at": NOW, "folder_name": FOLDER["name"], "parent_session_id": None,
        "best_match": {
            "event_id": best_id,
            "match_source": "message" if best_id is not None else "session_metadata",
            "excerpt": EXCERPTS.get(best_id, ""),
            "event_type": best_type,
        },
        "evidence": [
            {"source": "message", "event_id": event_id,
             "excerpt": EXCERPTS[event_id], "event_type": event_type}
            for event_id, event_type in matches[1:]
        ],
        "session_url": f"/?session={session['id']}",
    }


def list_row(session):
    return {
        "session_id": session["id"], "agent_session_id": session["id"],
        "display_name": session["title"], "title": session["title"],
        "folder_id": session.get("folder", "f0"), "folder_name": FOLDER["name"], "node_id": "node-band",
        "status": "completed", "agent_name": AGENT, "backend": "codex",
        "created_at": NOW, "updated_at": NOW, "excerpt": "세션 기록을 확인합니다.",
    }


def sse(event, payload):
    return f"retry: 60000\n\nevent: {event}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"


class BandFake:
    def __init__(self):
        self.search_rows = SESSIONS
        self.missing = False
        self.hold_supplement = False
        self.held = []
        self.hold_snapshot = False
        self.held_snapshots = []
        self.hold_trace = False
        self.held_traces = []
        self.event_reads = []
        self.timeline_reads = []

    def release_supplement(self):
        self.hold_supplement = False
        held, self.held = self.held, []
        for route in held:
            self.handle(route)

    def release_snapshots(self):
        self.hold_snapshot = False
        held, self.held_snapshots = self.held_snapshots, []
        for route in held:
            self.handle(route)

    def release_traces(self):
        self.hold_trace = False
        held, self.held_traces = self.held_traces, []
        for route in held:
            self.handle(route)

    def handle(self, route):
        request = route.request
        url = urlsplit(request.url)
        path = url.path
        query = parse_qs(url.query)
        if path == "/api/sessions" and "session_id" in query:
            if self.hold_supplement:
                self.held.append(route)
                return
            ids = query["session_id"]
            rows = [] if self.missing else [summary(session_id, card_title=True) for session_id in ids]
            return route.fulfill(json={"sessions": rows, "total": len(rows)})
        if path == "/api/sessions" and any(key in query for key in ("search", "q", "query")):
            return route.fulfill(json={"sessions": [list_row(session) for session in self.search_rows],
                                       "total": len(self.search_rows)})
        if path == "/api/sessions" and request.method == "GET":
            return route.fulfill(json={"sessions": [summary(session["id"], panel=True) for session in SESSIONS],
                                       "total": len(SESSIONS)})
        if path == "/api/sessions/stream":
            return route.fulfill(content_type="text/event-stream", body=sse("session_list", {
                "type": "session_list",
                "sessions": [summary(session["id"], panel=True) for session in SESSIONS],
                "total": len(SESSIONS)}))
        if path == "/api/sessions/folder-counts":
            return route.fulfill(json={"counts": {}})
        if path == "/cogito/search":
            return route.fulfill(json={
                "results": [], "navigation_results": [],
                "session_results": [session_result(session) for session in self.search_rows]})
        if path == "/api/folders":
            return route.fulfill(json={"folders": [FOLDER], "sessions": {}})
        if path in ("/api/planner/folders/f0", "/api/planner/folders/f1"):
            second = path.endswith("f1")
            return route.fulfill(json={
                "cards": [], "folder": FOLDER1 if second else FOLDER,
                "page": None if second else PAGE, "blocks": [], "sections": [],
                "items": [], "subfolders": {"items": [], "nextCursor": None},
                "sessions": {"items": [] if second else [
                    {**summary("s-band-c"), "status": "running"},
                    {**summary("s-band-e"), "status": "running"}],
                    "nextCursor": None}})
        if path == "/api/planner/starred-folders":
            return route.fulfill(json={"items": [], "nextCursor": None})
        if path == "/api/planner/today":
            return route.fulfill(json={"attention": [], "running": [], "queued": [],
                                       "reviewSessionIds": []})
        if path == "/api/cards" and request.method == "GET":
            if query.get("view", [""])[0] == "summary":
                return route.fulfill(json={"cards": [CARD], "items": [], "nextCursor": None})
            return route.fulfill(json={"cards": [], "items": [], "nextCursor": None})
        if path == "/api/cards/card-band/progress":
            return route.fulfill(status=404, json={"detail": "not found"})
        if path == "/api/cards/card-band":
            return route.fulfill(json=CARD_DETAIL)
        if path == "/api/admin/settings/search-index-retention":
            return route.fulfill(json={"toolIndexRetentionDays": 7})
        if path == "/api/persistent-sessions":
            return route.fulfill(json={"sessions": [], "total": 0, "create_defaults": {
                "node_id": "node-band", "preferred_agent_id": "agent-band",
                "settings": {}, "initial_instruction": ""}})
        if path.startswith("/api/persistent-sessions/"):
            return route.fulfill(json={"session": None})
        if path == "/api/nodes":
            return route.fulfill(json={"nodes": [{
                "nodeId": "node-band", "host": "localhost", "port": 3105,
                "status": "connected", "capabilities": {}, "connectedAt": 0,
                "sessionCount": len(SESSIONS)}]})
        if path == "/api/nodes/stream":
            return route.fulfill(content_type="text/event-stream", body=sse("snapshot", [{
                "nodeId": "node-band", "host": "localhost", "port": 3105,
                "status": "connected", "capabilities": {}, "connectedAt": 0,
                "sessionCount": len(SESSIONS)}]))
        if path == "/api/status":
            return route.fulfill(json={"status": "ok"})
        if path == "/api/health":
            return route.fulfill(json={"healthy": True, "ready": True, "draining": False,
                                       "build_id": "dev"})
        if path == "/api/auth/status":
            return route.fulfill(json={"authenticated": True,
                                       "user": {"email": "qa@example.test", "name": "QA",
                                                "isAdmin": False}})
        if path == "/api/auth/config":
            return route.fulfill(json={"authEnabled": False, "devModeEnabled": False})
        if path == "/api/config/settings":
            return route.fulfill(json={"categories": []})
        if path == "/api/ui-events/config":
            return route.fulfill(json={"enabled": False})
        if path == "/api/user/preferences":
            return route.fulfill(json={"preferences": {}, "hasBackground": False,
                                       "backgroundUrl": None, "updatedAt": None})
        if path == "/cogito/briefs":
            return route.fulfill(json={"nodes": []})
        if path == "/api/folders/f1":
            if self.hold_snapshot:
                self.held_snapshots.append(route)
                return
            return route.fulfill(json={"folder": FOLDER1, "cards": []})
        parts = path.strip("/").split("/")
        if len(parts) == 3 and parts[1] == "sessions" and parts[2] not in ("stream", "folder-counts"):
            session_id = parts[2]
            if session_id not in BY_ID:
                return route.fulfill(status=404, json={"detail": "not found"})
            return route.fulfill(json={"session": summary(session_id, card_title=True),
                                       "eventCount": len(TIMELINES[session_id])})
        if len(parts) == 4 and parts[1] == "sessions" and parts[3] == "events":
            session_id = parts[2]
            rows = TIMELINES.get(session_id, [])
            return route.fulfill(content_type="text/event-stream", body=sse("history_sync", {
                "type": "history_sync",
                "last_event_id": rows[-1]["id"] if rows else 0,
                "is_live": True, "status": "completed"}))
        if len(parts) == 4 and parts[1] == "sessions" and parts[3] == "timeline":
            session_id = parts[2]
            self.timeline_reads.append(session_id)
            rows = TIMELINES.get(session_id, [])
            return route.fulfill(json={"messages": list(reversed(rows)), "next_cursor": None})
        if len(parts) == 6 and parts[1] == "sessions" and parts[3] == "timeline" and parts[5] == "trace":
            timeline_id = unquote(parts[4])
            if self.hold_trace:
                self.held_traces.append(route)
                return
            trace = TRACES.get(timeline_id)
            if trace is None:
                return route.fulfill(status=404, json={"detail": "not found"})
            return route.fulfill(json=trace)
        if len(parts) == 5 and parts[1] == "sessions" and parts[3] == "events" and parts[4].isdigit():
            session_id, event_id = parts[2], int(parts[4])
            self.event_reads.append((session_id, event_id))
            record = next((row for row in TIMELINES.get(session_id, []) if row["id"] == event_id), None)
            if record is None:
                return route.fulfill(status=404, json={"detail": "not found"})
            return route.fulfill(json={"id": event_id, "event": record["payload"]})
        return route.fulfill(json={})


def luminance(color):
    def channel(value):
        value /= 255
        return value / 12.92 if value <= 0.03928 else ((value + 0.055) / 1.055) ** 2.4
    red, green, blue = color
    return 0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue)


def contrast_of_png(data):
    from PIL import Image
    counts = Counter(Image.open(io.BytesIO(data)).convert("RGB").getdata())
    background = luminance(counts.most_common(1)[0][0])
    text = max((luminance(color) for color, count in counts.items() if count >= 2),
               key=lambda value: abs(value - background))
    high, low = sorted((background, text), reverse=True)
    return round((high + 0.05) / (low + 0.05), 2)


def scenario(probe):
    probe.serve(DIST)
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce")
    fakes = {}

    def before(context, ctx):
        fake = BandFake()
        fakes[id(context)] = fake
        context.add_init_script(INIT_SCRIPT.replace("__THEME__", ctx["theme"]))
        context.route("**/api/**", fake.handle)
        context.route("**/cogito/**", fake.handle)

    probe.before_page(before)

    def fake_of(page):
        return fakes[id(page.context)]

    def open_page(page, ctx, seed=None):
        if seed is not None:
            page.add_init_script(seed)
        page.goto(f"{ctx['base_url']}/", wait_until="domcontentloaded")
        page.get_by_test_id("v3-global-toolbar").wait_for(timeout=60000)
        page.wait_for_timeout(600)

    def open_modal(page):
        page.keyboard.press("Control+k")
        dialog = page.get_by_role("dialog", name="세션 검색")
        dialog.wait_for(timeout=15000)
        page.wait_for_timeout(300)
        return dialog

    def search(page, dialog, query=QUERY):
        box = dialog.get_by_placeholder(PH)
        box.fill(query)
        expect(dialog.locator(".search-desk-row")).to_have_count(len(SESSIONS), timeout=20000)
        return box

    def confirm(page, dialog, index, match=0):
        row = dialog.locator(".search-desk-row").nth(index)
        if match > 0:
            row.get_by_role("button", name=re.compile(r"^\+\d+$")).click()
            row.locator(".search-desk-match").nth(match - 1).click()
        else:
            row.locator(".v3-run-open").click()
            if page.viewport_size["width"] > 768:
                dialog.locator("input").first.press("Enter")
        dialog.wait_for(state="detached", timeout=20000)
        band(page).wait_for(timeout=20000)

    def open_result(page, ctx, index=0, match=0, query=QUERY, seed=None):
        open_page(page, ctx, seed)
        dialog = open_modal(page)
        search(page, dialog, query)
        confirm(page, dialog, index, match)
        chat(page).locator('[data-slot="chat-message-row"]').filter(visible=True).first.wait_for(timeout=20000)
        settle(page)
        return dialog

    def settle(page):
        page.evaluate("() => document.fonts.ready")
        page.wait_for_timeout(500)

    def band(page):
        return page.locator(BAND).filter(visible=True).first

    def chats(page):
        return page.locator(CHAT).filter(visible=True)

    def chat(page):
        roots = chats(page)
        with_band = roots.filter(has=page.locator(BAND))
        return with_band.first if with_band.count() > 0 else roots.first

    def scroller(page):
        return chat(page).locator(SCROLLER).first

    def ring(page):
        return chat(page).locator(RING).filter(visible=True)

    def wait_ring(page, text=None):
        target = ring(page)
        expect(target).to_have_count(1, timeout=20000)
        if text is not None:
            expect(target.first).to_contain_text(text, timeout=20000)
        return target.first

    def wait_position(page, text):
        expect(band(page).locator("[data-search-band-position]")).to_have_text(text, timeout=20000)

    def wait_evidence(page, text):
        expect(band(page).locator("[data-search-band-evidence]")).to_have_text(text, timeout=20000)

    def band_metrics(page):
        return page.evaluate("""() => {
          const band = document.querySelector('[data-slot="search-band"]');
          const chat = band.closest('[data-slot="chat-root"]');
          const root = chat.getBoundingClientRect();
          const paddingLeft = parseFloat(getComputedStyle(chat).paddingLeft);
          const paddingRight = parseFloat(getComputedStyle(chat).paddingRight);
          const row = [...chat.querySelectorAll('[data-slot="chat-message-row"]')]
            .find(el => el.getClientRects().length > 0);
          const rowStyle = row ? getComputedStyle(row) : null;
          const rowBox = row ? row.getBoundingClientRect() : null;
          const content = rowBox === null
            ? {left: root.left + paddingLeft, right: root.right - paddingRight}
            : {left: rowBox.left + parseFloat(rowStyle.paddingLeft),
               right: rowBox.right - parseFloat(rowStyle.paddingRight)};
          const scroller = chat.querySelector('[data-virtuoso-scroller="true"]');
          const box = band.getBoundingClientRect();
          const buttons = [...band.querySelectorAll("button")].map(el => {
            const r = el.getBoundingClientRect();
            return {width: r.width, height: r.height, left: r.left, right: r.right,
                    top: r.top, bottom: r.bottom, radius: parseFloat(getComputedStyle(el).borderRadius),
                    icon: el.matches('[data-search-band-prev], [data-search-band-next], [data-search-band-close]') ||
                          (el.hasAttribute('data-search-band-list') && !!el.querySelector('svg')?.getClientRects().length),
                    navigation: el.matches('[data-search-band-prev], [data-search-band-position], [data-search-band-next], [data-search-band-close]'),
                    disabled: el.disabled};
          });
          const query = band.querySelector('[data-search-band-query]');
          const queryBox = query ? query.getBoundingClientRect() : null;
          return {
            band: {left: box.left, right: box.right, top: box.top, bottom: box.bottom, height: box.height,
                   width: box.width, scrollWidth: band.scrollWidth, clientWidth: band.clientWidth,
                   overflowX: getComputedStyle(band).overflowX},
            host: {width: band.parentElement.getBoundingClientRect().width},
            content,
            scroller: {top: scroller.getBoundingClientRect().top, bottom: scroller.getBoundingClientRect().bottom},
            buttons,
            query: query ? {display: getComputedStyle(query).display, width: queryBox.width,
                            scrollWidth: query.scrollWidth, clientWidth: query.clientWidth,
                            ellipsis: getComputedStyle(query).textOverflow} : null,
            document: [document.documentElement.scrollWidth, window.innerWidth],
          };
        }""")

    def check_layout(page, ctx, long_query=False):
        page.wait_for_function("""() => {
          const band = document.querySelector('[data-slot="search-band"]');
          const chat = band && band.closest('[data-slot="chat-root"]');
          if (chat === null) return false;
          return [...chat.querySelectorAll('[data-slot="chat-message-row"]')]
            .some(el => el.getClientRects().length > 0);
        }""", timeout=20000)
        m = band_metrics(page)
        require(abs(m["band"]["left"] - m["content"]["left"]) <= 1,
                f"띠 왼쪽 선 {m['band']['left']} vs 대화 본문선 {m['content']['left']}")
        require(abs(m["band"]["right"] - m["content"]["right"]) <= 1,
                f"띠 오른쪽 선 {m['band']['right']} vs 대화 본문선 {m['content']['right']}")
        require(m["band"]["bottom"] <= m["scroller"]["top"] + 1,
                f"띠 아래 {m['band']['bottom']}가 스크롤러 위 {m['scroller']['top']}보다 아래")
        require(m["document"][0] <= m["document"][1],
                f"문서 가로 넘침 {m['document']}")
        buttons = m["buttons"]
        require(buttons, "띠에 단추가 없음")
        heights = [button["height"] for button in buttons]
        require(max(heights) - min(heights) <= 0.6, f"띠 단추 높이 {heights}")
        compact = m["host"]["width"] <= 200
        center = (m["band"]["top"] + m["band"]["bottom"]) / 2
        offset = (buttons[-1]["top"] - buttons[0]["top"]) / 2 if compact else 0
        if compact:
            require(buttons[-1]["top"] >= buttons[0]["bottom"], "띠 두 줄이 겹침")
        require(m["band"]["scrollWidth"] <= m["band"]["clientWidth"],
                f"띠 가로 넘침 {m['band']}")
        for index, button in enumerate(buttons):
            require(button["width"] > 8 and button["height"] > 8,
                    f"단추가 0폭으로 줄음 {button}")
            require(button["left"] >= m["band"]["left"] - 1 and button["right"] <= m["band"]["right"] + 1,
                    f"단추가 띠 밖으로 밀림 {button}")
            if index > 0 and not (compact and button["navigation"] != buttons[index - 1]["navigation"]):
                require(button["left"] >= buttons[index - 1]["right"] - 0.6,
                        f"단추가 겹침 {buttons[index - 1]} {button}")
            row_center = center + (offset if button["navigation"] else -offset)
            require(abs((button["top"] + button["bottom"]) / 2 - row_center) <= 0.6,
                    f"단추 세로 중심 {button}")
            if button["icon"]:
                require(abs(button["width"] - button["height"]) <= 0.6,
                        f"아이콘 단추가 정원이 아님 {button['width']}x{button['height']}")
                require(button["radius"] >= button["height"] / 2 - 0.6,
                        f"아이콘 단추 곡률 {button['radius']}")
        if m["host"]["width"] > 380:
            require(m["query"] is not None and m["query"]["display"] != "none",
                    f"넓은 띠에서 검색어가 숨겨짐 {m['host']}")
            if long_query:
                require(m["query"]["scrollWidth"] > m["query"]["clientWidth"],
                        f"긴 검색어가 말줄임되지 않음 {m['query']}")
                require(m["query"]["ellipsis"] == "ellipsis", f"검색어 말줄임 규칙 {m['query']}")
        else:
            require(m["query"] is None or m["query"]["display"] == "none",
                    f"좁은 띠에서 검색어가 남음 {m['host']}")
        return m

    def check_band_text(page, position, evidence=None):
        item = band(page).locator("[data-search-band-position]")
        expect(item).to_have_text(position)
        if evidence is None:
            expect(band(page).locator("[data-search-band-evidence]")).to_have_count(0)
        else:
            expect(band(page).locator("[data-search-band-evidence]")).to_have_text(evidence)

    def highlight_ranges(page):
        return page.evaluate("""() => {
          const highlight = CSS.highlights && CSS.highlights.get('search-result');
          if (!highlight) return [];
          return [...highlight].map(range => {
            const rect = range.getBoundingClientRect();
            return {text: range.toString(), left: rect.left, top: rect.top,
                    width: rect.width, height: rect.height};
          });
        }""")

    def search_again(page, ctx):
        open_page(page, ctx)
        fake = fake_of(page)
        fake.search_rows = SESSIONS[:1]
        dialog = open_modal(page)
        dialog.get_by_placeholder(PH).fill(QUERY)
        expect(dialog.locator(".search-desk-row")).to_have_count(1)
        confirm(page, dialog, 0)
        wait_ring(page, EXCERPTS[1005])
        band(page).locator("[data-search-band-list]").click()
        dialog.wait_for()
        fake.search_rows = SESSIONS[:2]
        dialog.get_by_placeholder(PH).fill("찾은")
        expect(dialog.locator(".search-desk-row")).to_have_count(2)
        confirm(page, dialog, 1)
        wait_position(page, "세션 2/2")
        wait_ring(page, EXCERPTS[2005])
        expect(band(page).locator("[data-search-band-query]")).to_have_text("찾은")
        settle(page)
        require(any(item["text"] == "찾은" for item in highlight_ranges(page)), "새 검색어 표시 누락")

    def arrival(page, ctx):
        open_result(page, ctx, 0)
        expect(band(page)).to_have_attribute("role", "region")
        expect(band(page)).to_have_attribute("aria-label", "검색 결과 띠")
        check_band_text(page, "세션 1/6", "근거 1/3")
        require(band(page).locator("[data-search-band-prev]").is_disabled(), "첫 세션 이전 단추가 눌림")
        require(not band(page).locator("[data-search-band-next]").is_disabled(), "다음 세션 단추가 잠김")
        check_layout(page, ctx)
        target = wait_ring(page, EXCERPTS[1005])
        geometry = target.evaluate("""el => {
          const chat = el.closest('[data-slot="chat-root"]');
          const scroller = chat.querySelector('[data-virtuoso-scroller="true"]');
          const r = el.getBoundingClientRect(), s = scroller.getBoundingClientRect();
          return {top: r.top, bottom: r.bottom, scrollerTop: s.top, scrollerBottom: s.bottom};
        }""")
        require(geometry["top"] >= geometry["scrollerTop"] - 1,
                f"도착 말풍선이 띠 밑에 깔림 {geometry}")
        require(geometry["bottom"] <= geometry["scrollerBottom"] + 1,
                f"도착 말풍선이 스크롤 영역 밖 {geometry}")
        ranges = highlight_ranges(page)
        require(len(ranges) >= 1, "말풍선 안 검색어 표시가 없음")
        require(all(QUERY in item["text"] for item in ranges), f"검색어 표시 범위 {ranges}")
        return None

    def next_session(page, ctx):
        open_result(page, ctx, 0)
        wait_ring(page, EXCERPTS[1005])
        band_before = band(page).bounding_box()
        before = band(page).locator("[data-search-band-position]").bounding_box()
        before_evidence = band(page).locator("[data-search-band-evidence]").bounding_box()
        page.keyboard.press("Alt+ArrowDown")
        wait_position(page, "세션 2/6")
        wait_ring(page, EXCERPTS[2005])
        check_band_text(page, "세션 2/6")
        band_after = band(page).bounding_box()
        after = band(page).locator("[data-search-band-position]").bounding_box()
        require(abs(after["width"] - before["width"]) <= 1,
                f"번호가 바뀌며 단추 폭이 바뀜 {before} -> {after} (띠 {band_before} -> {band_after})")
        require(before_evidence is not None, "이전 세션에 근거 단추가 없음")
        require(not band(page).locator("[data-search-band-prev]").is_disabled(),
                "두 번째 세션에서 이전 단추가 잠김")
        check_layout(page, ctx)
        return None

    def ends(page, ctx):
        open_result(page, ctx, 0)
        require(band(page).locator("[data-search-band-prev]").is_disabled(), "첫 세션 이전 단추가 눌림")
        band(page).locator("[data-search-band-list]").click()
        dialog = page.get_by_role("dialog", name="세션 검색")
        dialog.wait_for(timeout=15000)
        expect(dialog.locator(".search-desk-row")).to_have_count(len(SESSIONS))
        expect(dialog.locator(".search-desk-row[data-active]")).to_have_count(1)
        confirm(page, dialog, len(SESSIONS) - 1, 0)
        wait_position(page, "세션 6/6")
        wait_ring(page, EXCERPTS[6005])
        require(band(page).locator("[data-search-band-next]").is_disabled(), "마지막 세션 다음 단추가 눌림")
        require(not band(page).locator("[data-search-band-prev]").is_disabled(), "마지막 세션 이전 단추가 잠김")
        check_layout(page, ctx)
        return None

    def evidence(page, ctx):
        open_result(page, ctx, 0)
        wait_ring(page, EXCERPTS[1005])
        trigger = band(page).locator("[data-search-band-evidence]")
        before = trigger.bounding_box()
        trigger.click()
        popover = page.locator(".search-band-popover").filter(visible=True)
        popover.wait_for(timeout=5000)
        expect(popover.locator("h2")).to_have_text("이 세션의 일치")
        items = popover.locator("[data-search-band-evidence-item]")
        expect(items).to_have_count(3)
        expect(items.nth(0)).to_have_attribute("data-selected", "true")
        items.nth(1).click()
        wait_evidence(page, "근거 2/3")
        wait_ring(page, EXCERPTS[1012])
        expect(popover).to_have_count(0)
        require(page.evaluate("() => document.activeElement?.hasAttribute('data-search-band-evidence')") is True,
                "근거를 고른 뒤 초점이 근거 단추로 돌아오지 않음")
        after = trigger.bounding_box()
        require(abs(after["width"] - before["width"]) <= 1,
                f"근거 번호가 바뀌며 단추 폭이 바뀜 {before} -> {after}")
        page.keyboard.press("F3")
        wait_evidence(page, "근거 3/3")
        wait_ring(page, EXCERPTS[1019])
        page.keyboard.press("Shift+F3")
        wait_evidence(page, "근거 2/3")
        wait_ring(page, EXCERPTS[1012])
        trigger.click()
        popover.wait_for(timeout=5000)
        page.keyboard.press("Escape")
        expect(popover).to_have_count(0)
        wait_ring(page, EXCERPTS[1012])
        require(page.evaluate("() => document.activeElement?.hasAttribute('data-search-band-evidence')") is True,
                "Esc로 팝오버를 닫은 뒤 초점이 근거 단추가 아님")
        expect(band(page)).to_be_visible()
        require(page.get_by_role("dialog", name="세션 검색").count() == 0,
                "팝오버 Esc가 검색 창을 열음")
        trigger.click()
        popover.wait_for(timeout=5000)
        return None

    def single(page, ctx):
        open_result(page, ctx, 1)
        check_band_text(page, "세션 2/6")
        target = wait_ring(page, EXCERPTS[2005])
        before_ranges = highlight_ranges(page)
        before_reads = list(fake_of(page).event_reads)
        before_text = target.text_content()
        page.keyboard.press("F3")
        page.keyboard.press("Control+g")
        page.wait_for_timeout(400)
        wait_position(page, "세션 2/6")
        require(ring(page).count() == 1, "일치가 하나인데 F3이 고리를 옮김")
        require(ring(page).first.text_content() == before_text, "일치가 하나인데 F3이 대화를 옮김")
        require(fake_of(page).event_reads == before_reads, "일치가 하나인데 F3이 단건 조회를 보냄")
        require(len(highlight_ranges(page)) == len(before_ranges), "일치가 하나인데 F3이 표시를 바꿈")
        check_layout(page, ctx)
        return None

    def name_only(page, ctx):
        open_page(page, ctx)
        dialog = open_modal(page)
        dialog.get_by_role("button", name="이름과 폴더").click()
        search(page, dialog)
        confirm(page, dialog, 4, 0)
        settle(page)
        item = band(page).locator("[data-search-band-position]")
        expect(item).to_have_text("세션 5/6")
        require(item.evaluate("el => el.tagName") == "SPAN", "이벤트 없는 일치의 번호가 단추임")
        check_band_text(page, "세션 5/6")
        require(ring(page).count() == 0, "이름으로만 찾은 세션에 고리가 붙음")
        require(len(highlight_ranges(page)) == 0, "이름으로만 찾은 세션에 검색어 표시가 남음")
        check_layout(page, ctx)
        return None

    def long_query(page, ctx):
        open_result(page, ctx, 0, query=LONG_QUERY)
        check_band_text(page, "세션 1/6", "근거 1/3")
        check_layout(page, ctx, long_query=True)
        return None

    def highlight(page, ctx):
        open_result(page, ctx, 0)
        wait_ring(page, EXCERPTS[1005])
        ranges = highlight_ranges(page)
        require(len(ranges) >= 1, "검색어 표시 범위가 없음")
        require(all(QUERY in item["text"] for item in ranges), f"검색어 표시 범위 {ranges}")
        biggest = max(ranges, key=lambda item: item["width"] * item["height"])
        clip = {"x": biggest["left"] - 2, "y": biggest["top"] - 2,
                "width": biggest["width"] + 4, "height": biggest["height"] + 4}
        png = page.screenshot(clip=clip)
        ratio = contrast_of_png(png)
        require(ratio >= 4.5, f"검색어 표시 위 글자 대비 {ratio}:1")
        return None

    def list_return(page, ctx):
        open_result(page, ctx, 0)
        wait_ring(page, EXCERPTS[1005])
        page.keyboard.press("Alt+ArrowDown")
        wait_position(page, "세션 2/6")
        wait_ring(page, EXCERPTS[2005])
        band(page).locator("[data-search-band-list]").click()
        dialog = page.get_by_role("dialog", name="세션 검색")
        dialog.wait_for(timeout=15000)
        page.wait_for_timeout(300)
        box = dialog.get_by_placeholder(PH)
        require(page.evaluate("el => document.activeElement === el", box.element_handle()) is True,
                "목록에서 검색 창 입력에 초점이 없음")
        selection = box.evaluate("el => [el.selectionStart, el.selectionEnd, el.value]")
        require(selection[0] == 0 and selection[1] == len(selection[2]),
                f"검색 창 입력이 골라지지 않음 {selection}")
        expect(dialog.locator(".search-desk-row")).to_have_count(len(SESSIONS))
        active = dialog.locator(".search-desk-row[data-active]")
        expect(active).to_have_count(1)
        expect(active).to_contain_text("다음 세션 표본")
        active.evaluate("""el => {
          const list = el.closest('.search-desk-list').getBoundingClientRect();
          const r = el.getBoundingClientRect();
          if (r.top < list.top - 1 || r.bottom > list.bottom + 1) throw new Error('active not visible');
        }""")
        page.keyboard.press("Escape")
        dialog.wait_for(state="detached", timeout=10000)
        page.wait_for_timeout(300)
        require(page.evaluate("() => document.activeElement?.hasAttribute('data-search-band-list')") is True,
                "검색 창을 닫은 뒤 초점이 목록 단추가 아님")
        expect(band(page)).to_be_visible()
        check_band_text(page, "세션 2/6")
        return None

    def close(page, ctx):
        open_result(page, ctx, 0)
        target = wait_ring(page, EXCERPTS[1005])
        anchor = target.evaluate("""el => {
          const row = el.closest('[data-slot="chat-message-row"]') || el;
          const r = row.getBoundingClientRect();
          return {top: r.top, bottom: r.bottom};
        }""")
        band(page).locator("[data-search-band-close]").click()
        expect(page.locator(BAND)).to_have_count(0)
        expect(page.locator(RING)).to_have_count(0)
        page.wait_for_timeout(400)
        after = page.evaluate("""anchor => {
          const rows = [...document.querySelectorAll('[data-slot="chat-message-row"]')];
          const hit = rows.find(row => Math.abs(row.getBoundingClientRect().top - anchor.top) <= 40);
          return hit ? hit.getBoundingClientRect().top : null;
        }""", anchor)
        require(after is not None, "띠를 닫은 뒤 읽던 행을 찾지 못함")
        require(abs(after - anchor["top"]) <= 2,
                f"띠를 닫자 읽던 자리가 {after - anchor['top']:.1f}px 튐")
        require(page.evaluate("() => document.activeElement?.hasAttribute('data-v3-global-search')") is True,
                "띠를 닫은 뒤 초점이 툴바 검색 단추가 아님")
        require(len(highlight_ranges(page)) == 0, "띠를 닫은 뒤 검색어 표시가 남음")
        return None

    def close_workspace(page):
        scrim = page.locator(".v3-workspace-scrim").filter(visible=True).first
        scrim.click(position={"x": 4, "y": 300})
        expect(page.locator(".v3-workspace-scrim").filter(visible=True)).to_have_count(0, timeout=15000)
        page.wait_for_timeout(400)

    def other_session(page, ctx):
        open_result(page, ctx, 0)
        wait_ring(page, EXCERPTS[1005])
        close_workspace(page)
        page.locator('[data-testid="v3-session-row-s-band-c"] .v3-run-open').click()
        expect(page.locator(BAND)).to_have_count(0, timeout=15000)
        expect(page.locator(RING)).to_have_count(0)
        chat(page).get_by_text("세션 기록을 확인해 주세요.").first.wait_for(timeout=20000)
        require(len(highlight_ranges(page)) == 0, "다른 세션을 열자 검색어 표시가 남음")
        return None

    def tool(page, ctx):
        open_result(page, ctx, 2)
        wait_position(page, "세션 3/6")
        item = chat(page).locator('[data-chat-tool-item="tool-3008"]').filter(visible=True).first
        item.wait_for(timeout=20000)
        require(item.evaluate("el => el.classList.contains('chat-focus-ring')"), "고리가 낱개 도구 행에 없음")
        toggle = item.locator('[data-slot="tool-call-item-toggle"]').first
        expect(toggle).to_have_attribute("aria-expanded", "true")
        expect(item.locator('[data-slot="chat-tool-body"]')).to_have_count(2)
        expect(item).to_contain_text("세션 표본 파일을 읽은")
        metrics = item.evaluate("""el => {
          const style = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          const chat = el.closest('[data-slot="chat-root"]');
          const row = [...chat.querySelectorAll('[data-slot="chat-message-row"]')]
            .find(item => item.getClientRects().length > 0);
          const rowBox = row.getBoundingClientRect();
          return {padding: [parseFloat(style.paddingTop), parseFloat(style.paddingRight),
                             parseFloat(style.paddingBottom), parseFloat(style.paddingLeft)],
                  right: r.right, radius: style.borderRadius, shadow: style.boxShadow,
                  contentRight: rowBox.right - parseFloat(getComputedStyle(row).paddingRight)};
        }""")
        require(metrics["padding"] == [4, 8, 4, 8], f"도구 고리 안쪽 여백 {metrics['padding']}")
        require(abs(metrics["right"] - metrics["contentRight"]) <= 1,
                f"도구 고리 오른쪽 끝 {metrics['right']} vs 본문선 {metrics['contentRight']}")
        require(metrics["shadow"] != "none" and "2px" in metrics["shadow"], "도구 고리가 없음")
        require(metrics["radius"] != "0px", "도구 고리 모서리가 각짐")
        toggle.click()
        expect(toggle).to_have_attribute("aria-expanded", "false")
        expect(item.locator('[data-slot="chat-tool-body"]')).to_have_count(0)
        page.wait_for_timeout(400)
        expect(toggle).to_have_attribute("aria-expanded", "false")
        require(item.evaluate("el => el.classList.contains('chat-focus-ring')"), "접은 뒤 고리가 사라짐")
        return None

    def mobile_folder_tab(page, ctx):
        open_result(page, ctx, 0)
        wait_ring(page, EXCERPTS[1005])
        shell = page.locator(".v3-shell[data-mobile-tab]")
        expect(shell).to_have_attribute("data-mobile-tab", "chat")
        page.get_by_test_id("v3-mobile-tab-task").click()
        page.wait_for_timeout(400)
        page.get_by_test_id("v3-mobile-tab-chat").click()
        wait_position(page, "세션 1/6")
        wait_evidence(page, "근거 1/3")
        expect(page.locator(BAND).filter(visible=True)).to_have_count(1)
        rows = chat(page).locator('[data-slot="chat-message-row"]').filter(visible=True)
        rows.first.wait_for(timeout=20000)
        require(rows.count() > 0, "탭을 다녀온 뒤 대화가 빈 화면으로 바뀜")
        return None

    def manuscript(page, ctx):
        open_result(page, ctx, len(SESSIONS) - 1)
        wait_ring(page, EXCERPTS[6005])
        close_workspace(page)
        page.locator('[data-testid="v3-session-row-s-band-e"] .v3-run-open').click()
        page.locator('[data-testid="v3-card-session-chat"]').wait_for(timeout=20000)
        chat_root = page.locator(f'{CHAT}[data-chat-presentation="manuscript"]').filter(visible=True).first
        chat_root.wait_for(timeout=20000)
        chat_root.locator(BAND).filter(visible=True).first.wait_for(timeout=20000)
        check_band_text(page, "세션 6/6")
        expect(band(page).locator("[data-search-band-query]")).to_have_text(QUERY)
        m = chat_root.evaluate("""chat => {
          const band = chat.querySelector('[data-slot="search-band"]');
          const root = chat.getBoundingClientRect();
          const b = band.getBoundingClientRect();
          return {left: b.left, right: b.right,
                  contentLeft: root.left + parseFloat(getComputedStyle(chat).paddingLeft),
                  contentRight: root.right - parseFloat(getComputedStyle(chat).paddingRight)};
        }""")
        require(abs(m["left"] - m["contentLeft"]) <= 1,
                f"원고형 띠 왼쪽 선 {m['left']} vs 본문선 {m['contentLeft']}")
        require(abs(m["right"] - m["contentRight"]) <= 1,
                f"원고형 띠 오른쪽 선 {m['right']} vs 본문선 {m['contentRight']}")
        return None

    def open_failure(page, ctx):
        open_result(page, ctx, 0)
        wait_ring(page, EXCERPTS[1005])
        fake = fake_of(page)
        fake.missing = True
        band(page).locator("[data-search-band-next]").click()
        toast = page.locator(".v3-toast.is-visible")
        toast.wait_for(timeout=10000)
        expect(toast).to_contain_text("선택한 세션을 찾을 수 없습니다")
        check_band_text(page, "세션 1/6", "근거 1/3")
        wait_ring(page, EXCERPTS[1005])
        require(not band(page).locator("[data-search-band-next]").is_disabled(),
                "열지 못한 뒤 다음 단추 모양이 바뀜")
        fake.missing = False
        band(page).locator("[data-search-band-next]").click()
        wait_position(page, "세션 2/6")
        wait_ring(page, EXCERPTS[2005])
        return None

    def card_name_empty(page, ctx):
        open_page(page, ctx, seed=SEED_RECENT)
        fake = fake_of(page)
        fake.hold_supplement = True
        dialog = open_modal(page)
        row = page.locator("[data-search-recent-session]").first
        row.wait_for(timeout=15000)
        expect(row).to_contain_text("카드로 이어지는 세션")
        page.evaluate("() => document.fonts.ready")
        page.wait_for_timeout(200)
        before = row.locator(".v3-run-row").bounding_box()
        require("카드 이름 표본" not in row.text_content(), "보충 응답 전에 카드 이름이 보임")
        fake.release_supplement()
        expect(row).to_contain_text("카드 이름 표본", timeout=10000)
        after = row.locator(".v3-run-row").bounding_box()
        require(before is not None and after is not None
                and abs(after["height"] - before["height"]) <= 1,
                f"카드 이름이 채워질 때 행 높이 {before} -> {after}")
        assert_modal = page.get_by_role("dialog", name="세션 검색")
        expect(assert_modal).to_be_visible()
        row.screenshot(path=str(Path(ctx["out"]) / "card-name-row.png"))
        return None

    def opening(page, ctx):
        open_result(page, ctx, 0)
        wait_ring(page, EXCERPTS[1005])
        check_band_text(page, "세션 1/6", "근거 1/3")
        page.evaluate("""() => {
          window.__bandMissing = 0;
          window.__bandWatch = true;
          const check = () => {
            if (window.__bandWatch && document.querySelector('[data-slot="search-band"]') === null) {
              window.__bandMissing += 1;
            }
          };
          new MutationObserver(check).observe(document.body, {childList: true, subtree: true});
          const tick = () => { if (!window.__bandWatch) return; check(); requestAnimationFrame(tick); };
          requestAnimationFrame(tick);
        }""")
        fake = fake_of(page)
        fake.hold_snapshot = True
        band(page).locator("[data-search-band-next]").click()
        expect(page.locator(".v3-chat-pane .v3-chat-session-title")).to_contain_text(
            "다음 세션 표본", timeout=20000)
        for _ in range(100):
            if fake.held_snapshots:
                break
            page.wait_for_timeout(100)
        require(fake.held_snapshots, "다음 세션 열기가 폴더 조회에서 멈추지 않음")
        page.wait_for_timeout(800)
        expect(band(page)).to_be_visible()
        check_band_text(page, "세션 1/6", "근거 1/3")
        require(page.evaluate("() => window.__bandMissing") == 0,
                "폴더 조회를 기다리는 동안 띠가 사라짐")
        fake.release_snapshots()
        wait_position(page, "세션 2/6")
        check_band_text(page, "세션 2/6")
        wait_ring(page, EXCERPTS[2005])
        require(page.evaluate("() => window.__bandMissing") == 0,
                "다음 세션으로 옮기는 동안 띠가 한 번이라도 사라짐")
        page.evaluate("() => { window.__bandWatch = false; }")
        expect(band(page).locator("[data-search-band-query]")).to_have_text(QUERY)
        ranges = highlight_ranges(page)
        require(len(ranges) >= 1, "옮긴 세션에 검색어 표시가 없음")
        require(all(QUERY in item["text"] for item in ranges), f"옮긴 세션의 검색어 표시 범위 {ranges}")
        check_layout(page, ctx)
        return None

    def tool_late(page, ctx):
        open_result(page, ctx, 3)
        wait_position(page, "세션 4/6")
        wait_ring(page, EXCERPTS[4005])
        fake = fake_of(page)
        fake.hold_trace = True
        page.keyboard.press("F3")
        wait_evidence(page, "근거 2/3")
        wait_ring(page, EXCERPTS[4016])
        page.keyboard.press("F3")
        wait_evidence(page, "근거 3/3")
        page.wait_for_function("""() => {
          const item = document.querySelector('[data-chat-tool-item="tool-4008"]');
          return item !== null && item.getClientRects().length > 0
            && item.classList.contains('chat-focus-ring');
        }""", timeout=20000)
        item = chat(page).locator('[data-chat-tool-item="tool-4008"]').filter(visible=True).first
        expect(item.locator('[data-slot="tool-call-item-toggle"]').first).to_have_attribute("aria-expanded", "true")
        for _ in range(100):
            if fake.held_traces:
                break
            page.wait_for_timeout(100)
        require(fake.held_traces, "도구 본문 조회가 시작되지 않음")
        page.wait_for_timeout(500)
        before = highlight_ranges(page)
        require(len(before) == 0, f"늦게 올 본문 전에 검색어 표시가 있음 {before}")
        fake.release_traces()
        page.wait_for_function("""() => {
          const highlight = CSS.highlights && CSS.highlights.get('search-result');
          return highlight !== undefined && highlight !== null
            && [...highlight].some(range => range.toString().includes('세션'));
        }""", timeout=20000)
        ranges = highlight_ranges(page)
        require(any(QUERY in item["text"] for item in ranges),
                f"늦게 온 도구 본문에 검색어 표시가 없음 {ranges}")
        require(item.evaluate("""(el, needle) => {
          const highlight = CSS.highlights && CSS.highlights.get('search-result');
          if (!highlight) return false;
          return [...highlight].some(range =>
            range.toString().includes(needle) && el.contains(range.startContainer));
        }""", QUERY) is True, "늦게 온 본문의 검색어 표시가 도구 행 밖에 있음")
        require(item.evaluate("el => el.classList.contains('chat-focus-ring')"),
                "늦은 본문이 온 뒤 도구 고리가 사라짐")
        return None

    def card_shortcut(page, ctx):
        open_result(page, ctx, len(SESSIONS) - 1)
        wait_ring(page, EXCERPTS[6005])
        close_workspace(page)
        require(page.locator(BAND).filter(visible=True).count() == 0, "작업 창을 닫아도 띠가 남음")
        page.get_by_role("button", name="전체 카드", exact=True).click()
        page.get_by_test_id("card-home").wait_for(timeout=20000)
        page.locator(".v3-card-handoff-execution").click()
        page.locator('[role="dialog"]:not([data-closed])').first.wait_for(timeout=10000)
        page.keyboard.press("Escape")
        page.wait_for_function(
            "() => document.querySelector('[role=\"dialog\"][data-closed]') !== null", timeout=10000)
        page.locator('[data-testid="v3-session-row-s-band-e"] .v3-run-open').click()
        page.locator('[data-testid="v3-card-session-chat"]').wait_for(timeout=20000)
        chat_root = page.locator(f'{CHAT}[data-chat-presentation="manuscript"]').filter(visible=True).first
        chat_root.wait_for(timeout=20000)
        chat_root.locator(BAND).filter(visible=True).first.wait_for(timeout=20000)
        check_band_text(page, "세션 6/6")
        closed = page.evaluate("() => document.querySelectorAll('[role=\"dialog\"][data-closed]').length")
        require(closed > 0, "닫힌 채 남은 대화상자가 없어 단축키 조건을 재현하지 못함")
        page.keyboard.press("Alt+ArrowUp")
        wait_position(page, "세션 5/6")
        expect(band(page)).to_be_visible()
        return None

    def focus(page, ctx):
        open_result(page, ctx, 0)
        wait_ring(page, EXCERPTS[1005])
        band(page).locator("[data-search-band-list]").click()
        dialog = page.get_by_role("dialog", name="세션 검색")
        dialog.wait_for(timeout=15000)
        page.wait_for_timeout(300)
        box = dialog.get_by_placeholder(PH)
        require(page.evaluate("el => document.activeElement === el", box.element_handle()) is True,
                "검색 창을 열었는데 입력에 초점이 없음")
        page.keyboard.press("Escape")
        dialog.wait_for(state="detached", timeout=10000)
        page.wait_for_timeout(300)
        require(page.evaluate("() => document.activeElement?.hasAttribute('data-search-band-list')") is True,
                "검색 창을 닫았는데 목록 단추로 초점이 돌아오지 않음")
        trigger = band(page).locator("[data-search-band-evidence]")
        trigger.click()
        popover = page.locator(".search-band-popover").filter(visible=True)
        popover.wait_for(timeout=5000)
        page.wait_for_timeout(300)
        require(page.evaluate("""popover => {
          const el = document.activeElement;
          return el !== null && (popover.contains(el) || el === document.body);
        }""", popover.element_handle()) is True, "근거 팝오버를 열었는데 초점이 팝오버 밖에 있음")
        page.keyboard.press("Escape")
        expect(popover).to_have_count(0)
        require(page.evaluate("() => document.activeElement?.hasAttribute('data-search-band-evidence')") is True,
                "근거 팝오버를 닫았는데 근거 단추로 초점이 돌아오지 않음")
        return None

    def tab(page, ctx):
        open_result(page, ctx, 3)
        wait_position(page, "세션 4/6")
        wait_ring(page, EXCERPTS[4005])
        band(page).locator("[data-search-band-list]").focus()
        order = []
        for _ in range(5):
            page.keyboard.press("Tab")
            order.append(page.evaluate("""() => {
              const el = document.activeElement;
              const attrs = ['data-search-band-list', 'data-search-band-prev',
                'data-search-band-position', 'data-search-band-next',
                'data-search-band-evidence', 'data-search-band-close'];
              const found = attrs.find(name => el?.hasAttribute(name));
              const r = el?.getBoundingClientRect();
              return {found: found ?? null, width: r ? r.width : 0, height: r ? r.height : 0,
                      inside: r ? r.left >= 0 && r.right <= innerWidth : false};
            }"""))
        names = [item["found"] for item in order]
        require(names == ["data-search-band-evidence", "data-search-band-prev",
                          "data-search-band-position", "data-search-band-next",
                          "data-search-band-close"], f"Tab 순서 {names}")
        for item in order:
            require(item["width"] > 0 and item["height"] > 0, f"Tab 초점 요소 크기 {item}")
            require(item["inside"], f"Tab 초점 요소가 화면 밖 {item}")
        return None

    def resize(page, ctx):
        open_result(page, ctx, 0, query=LONG_QUERY)
        wait_ring(page, EXCERPTS[1005])
        page.set_viewport_size({"width": 1440, "height": 1000})
        page.wait_for_timeout(400)
        popover = page.locator(".search-band-popover").filter(visible=True)

        def open_evidence():
            band(page).locator("[data-search-band-evidence]").click()
            popover.wait_for(timeout=5000)
            page.wait_for_timeout(600)
            return popover.evaluate("""el => {
              const r = el.getBoundingClientRect();
              const trigger = document.querySelector('[data-search-band-evidence]').getBoundingClientRect();
              return {left: r.left, right: r.right, top: r.top, bottom: r.bottom,
                      width: innerWidth, height: innerHeight,
                      triggerLeft: trigger.left, triggerRight: trigger.right,
                      triggerTop: trigger.top, triggerBottom: trigger.bottom};
            }""")

        open_evidence()
        for width in (769, 390, 1440):
            page.set_viewport_size({"width": width, "height": 1000})
            expect(popover).to_have_count(0, timeout=5000)
            page.wait_for_timeout(1000)
            require(page.evaluate("() => document.documentElement.scrollWidth <= innerWidth"),
                    f"{width}에서 문서가 가로로 넘침")
            check_layout(page, ctx if width == ctx["width"] else {**ctx, "width": width},
                         long_query=width > 768)
            target = chat(page).locator(RING).filter(visible=True)
            require(target.count() == 1, f"{width}에서 고리가 사라짐")
            scrolled = target.first.evaluate("""el => {
              const chat = el.closest('[data-slot="chat-root"]');
              return chat.querySelector('[data-virtuoso-scroller="true"]').scrollTop;
            }""")
            require(scrolled > 0, f"{width}에서 읽던 자리가 맨 위로 돌아감 {scrolled}")
            if width != 390:
                geometry = open_evidence()
                sideBySide = abs(geometry["bottom"] - geometry["triggerTop"]) <= 16 \
                    or abs(geometry["top"] - geometry["triggerBottom"]) <= 16
                overlaps = geometry["left"] < geometry["triggerRight"] \
                    and geometry["right"] > geometry["triggerLeft"]
                require(sideBySide and overlaps,
                        f"{width}에서 새로 연 팝오버가 연 단추에서 떨어짐 {geometry}")
                require(geometry["left"] >= -1 and geometry["right"] <= geometry["width"] + 1,
                        f"{width}에서 팝오버가 가로로 벗어남 {geometry}")
                require(geometry["top"] >= -1 and geometry["bottom"] <= geometry["height"] + 1,
                        f"{width}에서 팝오버가 세로로 벗어남 {geometry}")
                page.keyboard.press("Escape")
                expect(popover).to_have_count(0, timeout=5000)
        band(page).locator("[data-search-band-list]").click()
        dialog = page.get_by_role("dialog", name="세션 검색")
        dialog.wait_for(timeout=15000)
        box = dialog.get_by_placeholder(PH)
        require(box.input_value() == LONG_QUERY, "창을 바꾼 뒤 검색어가 사라짐")
        page.set_viewport_size({"width": 390, "height": 1000})
        page.wait_for_timeout(400)
        require(box.input_value() == LONG_QUERY, "좁은 폭에서 검색어가 사라짐")
        page.set_viewport_size({"width": 1440, "height": 1000})
        page.wait_for_timeout(400)
        require(box.input_value() == LONG_QUERY, "넓은 폭으로 돌아오자 검색어가 사라짐")
        return None

    def samples(page, ctx, count, index=0, locale="ko", folderless=False):
        rows = []
        for i in range(count):
            first = (i + 10) * 1000
            sid = f"result-{i}"
            after = [8, 12, 14, 12][i % 4]
            messages = []
            matches = []
            for j in range(15 + after):
                eid = first + j
                user = j % 2 == 0 and j != 14
                kind = "user_message" if user else "assistant_message"
                text = f"{j+1}번째 대화입니다. 기록을 읽습니다."
                if i % 4 and j % 4 == 1:
                    text += "\n\n1. 목록 확인\n2. 바뀐 자리 확인\n\n다음은 화면 확인입니다."
                if j == 14 or (i % 2 == 0 and j < 11):
                    text = f"{i+1}번째 세션의 {j+1}번째 기록입니다."
                    EXCERPTS[eid] = text
                    matches.insert(0, (eid, kind))
                    if i == 3:
                        text = "길게 이어지는 대화 문단입니다.\n\n" * 36 + text
                payload = {"type": kind, "timestamp": eid, "text" if user else "content": text}
                messages.append(message(eid, kind, payload))
            session = {"id": sid, "first": first, "title": f"검색 결과 {i+1}",
                       "matches": matches, "folder": None if folderless and i == 1 else "f0"}
            rows.append(session)
            BY_ID[sid] = session
            TIMELINES[sid] = messages
        fake_of(page).search_rows = rows
        page.add_init_script("""const fetchNow = window.fetch.bind(window);
          window.fetch = async (input, init) => {
            if ((input.url ?? input).includes('/timeline')) await new Promise(r => setTimeout(r, 150));
            return fetchNow(input, init);
          };""")
        open_page(page, ctx, f"localStorage.setItem('soul-language', '{locale}')")
        page.keyboard.press("Control+k")
        dialog = page.locator('[role="dialog"]').filter(has=page.locator(".search-desk"))
        dialog.locator("input").first.fill(QUERY)
        expect(dialog.locator(".search-desk-row")).to_have_count(count, timeout=20000)
        confirm(page, dialog, index)
        settle(page)

    def verify_arrival(page, index):
        wait_position(page, f"세션 {index+1}/5")
        wait_ring(page, f"{index+1}번째 세션의 15번째")
        page.wait_for_timeout(2200)
        bounds = band(page).evaluate("""b => {
          const chat = b.closest('[data-slot="chat-root"]');
          const view = chat.querySelector('[data-virtuoso-scroller]')?.getBoundingClientRect();
          const ring = chat.querySelector('.chat-focus-ring');
          if (!view || !ring) return null;
          const row = ring.getBoundingClientRect();
          const mark = [...(CSS.highlights.get('search-result') ?? [])]
            .find(range => ring.contains(range.startContainer));
          const target = row.height > view.height ? mark?.getBoundingClientRect() : row;
          return [view.top, target?.top, target?.bottom, view.bottom, ring.innerText.slice(-45)];
        }""")
        require(bounds and bounds[1] is not None and bounds[0]-1 <= bounds[1] < bounds[2] <= bounds[3]+1
                and f"{index+1}번째 세션의 15번째" in bounds[4], f"결과 {index+1} 도착 실패 {bounds}")

    def depth(index):
        def run(page, ctx):
            samples(page, ctx, 5, index)
            verify_arrival(page, index)
            band(page).locator("[data-search-band-next]").click()
            verify_arrival(page, index+1)
        return run

    def mobile_move(page, ctx):
        samples(page, ctx, 4, folderless=True)
        for i in (1, 2):
            band(page).locator("[data-search-band-next]").click()
            wait_position(page, f"세션 {i+1}/4")
            settle(page)
            expect(band(page)).to_be_in_viewport(ratio=0.99)
        band(page).locator("[data-search-band-evidence]").click()
        page.locator("[data-search-band-evidence-item]").nth(1).click()
        wait_evidence(page, "근거 2/12")
        settle(page)
        expect(band(page)).to_be_in_viewport(ratio=0.99)
        wait_ring(page, EXCERPTS[12010])

    def localized(page, ctx):
        locale = {360: "en", 1440: "ja"}.get(ctx["width"], "ko")
        count = 118 if ctx["width"] in (1180, 820, 769, 360) else 6
        samples(page, ctx, count, count-2, locale)
        metrics = band(page).evaluate("""b => {
          const list = b.querySelector('[data-search-band-list]').getBoundingClientRect();
          const numbers = [...b.querySelectorAll('.search-band-position > span')];
          const range = document.createRange();
          range.selectNodeContents(numbers[0].lastChild);
          return {
            hostWidth: b.parentElement.getBoundingClientRect().width,
            inset: list.left - b.getBoundingClientRect().left,
            gap: range.getBoundingClientRect().left - list.right,
            styles: numbers.map(n => [parseFloat(getComputedStyle(n).fontSize), getComputedStyle(n).transform])
          };
        }""")
        require(len(metrics["styles"]) == 2 and all(size >= 12 and transform == "none"
                for size, transform in metrics["styles"]), f"번호 크기 또는 압축 {metrics['styles']}")
        if metrics["hostWidth"] <= 280:
            require(min(metrics["inset"], metrics["gap"]) >= 4, f"목록 여백 부족 {metrics}")
        m = check_layout(page, ctx)
        require(len(m["buttons"]) == 6, "여섯 단추가 모두 필요함")
        expect(band(page).locator("[data-search-band-evidence]")).to_contain_text("1/12")
        expect(band(page).locator("[data-search-band-position]")).to_contain_text(f"{count-1}/{count}")

    def steady(page, ctx):
        samples(page, ctx, 6)
        next_button = band(page).locator("[data-search-band-next]")
        def center():
            return next_button.evaluate("e => {const r=e.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]}")
        wait_ring(page, EXCERPTS[10014])
        x, y = center()
        for i in range(2, 6):
            page.mouse.click(x, y)
            wait_position(page, f"세션 {i}/6")
            wait_ring(page, EXCERPTS[(i+9)*1000+14])
            require(abs(center()[0]-x) <= 2 and abs(center()[1]-y) <= 2, f"다음 단추 이동 {x} → {center()}")

    def back(page, ctx):
        samples(page, ctx, 20)
        for i in range(2, 15):
            page.keyboard.press("Alt+ArrowDown")
            wait_position(page, f"세션 {i}/20")
            settle(page)
        band(page).locator("[data-search-band-list]").click()
        row = page.locator(".search-desk-row[data-active]")
        expect(row).to_contain_text("검색 결과 14")
        expect(row).to_be_in_viewport(ratio=0.99)

    for index in range(4):
        probe.state(f"depth-{index}", depth(index), allow=BASE_ALLOW, widths=[1440, 390], themes=["light"])
    probe.state("mobile-move", mobile_move, allow=BASE_ALLOW, widths=[390], themes=["light"])
    probe.state("op16-localized", localized, allow=BASE_ALLOW, widths=[1440, 1180, 1024, 820, 769, 360], themes=["light"])
    probe.state("steady", steady, allow=BASE_ALLOW, widths=[1440], themes=["light"])
    probe.state("back", back, allow=BASE_ALLOW, widths=[1440], themes=["light"])
    probe.state("band-search-again", search_again, allow=BASE_ALLOW, widths=[1440, 390], themes=["light"])
    probe.state("band-arrival", arrival, allow=BASE_ALLOW,
                widths=[1440, 769, 390], themes=["light", "dark"])
    probe.state("band-next-session", next_session, allow=BASE_ALLOW,
                widths=[1440], themes=["light"])
    probe.state("band-ends", ends, allow=BASE_ALLOW, widths=[1440], themes=["light"])
    probe.state("band-evidence", evidence, allow=BASE_ALLOW,
                widths=[1440], themes=["light", "dark"])
    probe.state("band-single", single, allow=BASE_ALLOW, widths=[1440], themes=["light"])
    probe.state("band-name-only", name_only, allow=BASE_ALLOW, widths=[1440], themes=["light"])
    probe.state("band-long-query", long_query, allow=BASE_ALLOW,
                widths=[1440, 1024, 769, 390, 360], themes=["light"])
    probe.state("band-highlight", highlight, allow=BASE_ALLOW,
                widths=[1440], themes=["light", "dark"])
    probe.state("band-list-return", list_return, allow=BASE_ALLOW,
                widths=[1440], themes=["light"])
    probe.state("band-close", close, allow=BASE_ALLOW, widths=[1440], themes=["light"])
    probe.state("band-other-session", other_session, allow=BASE_ALLOW,
                widths=[1440], themes=["light"])
    probe.state("band-tool", tool, allow=BASE_ALLOW, widths=[1440, 390], themes=["light"])
    probe.state("band-390-folder-tab", mobile_folder_tab, allow=BASE_ALLOW,
                widths=[390], themes=["light"])
    probe.state("band-manuscript", manuscript, allow=BASE_ALLOW + CARD_CONSOLE_ALLOW,
                widths=[1440], themes=["light"])
    probe.state("band-open-failure", open_failure, allow=BASE_ALLOW + CONSOLE_ALLOW,
                widths=[1440], themes=["light"])
    probe.state("card-name-empty", card_name_empty, allow=BASE_ALLOW,
                widths=[1440], themes=["light"])
    probe.state("band-opening", opening, allow=BASE_ALLOW,
                widths=[1440], themes=["light"])
    probe.state("band-tool-late", tool_late, allow=BASE_ALLOW,
                widths=[1440], themes=["light"])
    probe.state("band-card-shortcut", card_shortcut, allow=BASE_ALLOW + CARD_CONSOLE_ALLOW,
                widths=[1440], themes=["light"])
    probe.state("op14-focus", focus, allow=BASE_ALLOW, widths=[1440], themes=["light"])
    probe.state("op15-tab", tab, allow=BASE_ALLOW, widths=[1440, 390], themes=["light"])
    probe.state("op18-resize", resize, allow=BASE_ALLOW, widths=[1440], themes=["light"])


OLD = "대상 밖 기존 결함: "
BASE_ALLOW = tuple(
    {"rule": rule, "selector": selector,
     "why": OLD + "검색 결과 띠 변경 밖의 대시보드 머리 줄과 작업 창 글자(이번 변경은 띠와 도착 표시만 고침)"}
    for rule in ("contrast", "overlap", "clipped-text")
    for selector in (".v3-global-toolbar *", ".v3-navigation *", ".v3-session-panel *", ".v3-planner *",
                     ".v3-detail-pane *", ".v3-mobile-tabs *", ".v3-card-home *",
                     '[data-slot="chat-message-bubble"] *', '[data-slot="chat-message-row"] *',
                     '[data-slot="chat-tool-row"] *', ".v3-chat-pane header *", ".search-desk *",
                     '[data-slot="switch"]')
) + (
    {"rule": "row-mismatch", "selector": ".v3-navigation .v3-project-drag-handle",
     "why": OLD + "폴더 탐색 행과 끌기 손잡이의 높이 차이"},
    {"rule": "overlap", "selector": '[data-slot="chat-message-row"] > span',
     "why": OLD + "맨 아래 사용자 메시지 아바타가 하단 이동 단추에 가려짐"},
    {"rule": "overlap", "selector": ".dashboard-icon-cap",
     "why": OLD + "좁은 대화 칸에서 대화 머리 단추가 첫 메시지 줄과 3px 겹침"},
    {"rule": "small-target", "selector": '.search-desk-row [data-slot="button"]',
     "why": OLD + "검색 창 결과 행의 펼치기 단추(이전 단위에서 검수)"},
    {"rule": "small-target", "selector": '[data-slot="switch"]',
     "why": OLD + "폴더 화면의 완료·취소 숨김 스위치(이번 변경 밖)"},
    {"rule": "small-target", "selector": ".v3-chat-pane header *",
     "why": OLD + "대화 머리의 작은 전환 단추(이번 변경 밖)"},
    {"rule": "contrast", "selector": '[data-slot="chat-input-mode"]',
     "why": OLD + "대화 입력 칸의 모드 이모지 글리프 색 대비(이번 변경 밖, 이름은 화면 낭독이 따로 읽음)"},
    {"rule": "contrast", "selector": "span.w-8.h-8",
     "why": OLD + "메시지 아바타 이모지 글리프의 색 대비(이번 변경 밖, 이름은 화면 낭독이 따로 읽음)"},
    {"rule": "contrast", "selector": ".v3-card-rail *",
     "why": OLD + "카드 작업실 왼쪽 카드 레일의 아바타와 글자(이번 변경 밖)"},
)
CONSOLE_ALLOW = ({"rule": "console-error", "selector": "console",
                  "why": "일부러 없는 세션을 돌려준 열기 실패 장면의 브라우저 자원 오류"},)
CARD_CONSOLE_ALLOW = ({"rule": "console-error", "selector": "console",
                       "why": OLD + "카드 진행률 조회를 가짜가 404로 돌려준 브라우저 자원 오류"},)
