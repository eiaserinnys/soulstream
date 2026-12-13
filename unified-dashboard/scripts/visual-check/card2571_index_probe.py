#!/usr/bin/env python3
"""카드 #2571 Constellation 첫 화면(/constellation) 검수.

python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
    unified-dashboard/scripts/visual-check/card2571_index_probe.py \
    --out <캡처 폴더> --widths 1440,1024,768,390 --themes dark,light
"""
from __future__ import annotations

import atexit
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "scripts" / "visual-check"))
from playwright.sync_api import expect
from card2120_desk_fixtures import EMAIL, FOLDER, DeskFake, ago, desk_card, desk_cards, detail_of
from card2120_desk_page import NO_SERVICE_WORKER, NO_TRANSITIONS, note
from settings_i18n import start_vite

PATH = "/constellation"
INDEX = '[data-testid="constellation-index"]'
MOBILE = '[data-testid="constellation-index-mobile"]'
CANVAS = '[data-testid="constellation-canvas"]'
LEDGER = '[data-testid="ci-ledger"]'
INSPECTOR = '[data-testid="ci-inspector"]'
DOCK = '[data-testid="ci-pas-dock"]'
TOOLSTRIP = '[data-testid="ci-toolstrip"]'
SEARCH = '[data-testid="ci-search-open"]'
LABEL = ".constellation-hud .lbl.is-on:not([inert])"
FAILURE = ".constellation-failure"

TARGET_CARD = "desk-2120"
TARGET_NO = "#2120"
TARGET_TITLE = "PAS 카드 작업대와 카드 상태 알림 말풍선 정리"
TARGET_NUMBER = re.compile(r"#(\d+)")
CARD_SESSION = "desk-session-2120"
LEDGER_SESSION = "desk-session-2111"
LEDGER_NAME = "대시보드 검색 결과에 카드 번호 표시"
PLAIN_SESSION = "plain-session"
PLAIN_NAME = "카드 없는 대상 세션"
MANY_CARD = "desk-2170"
MANY_SESSION = "desk-session-2170"
NO_OWNER_CARD = "desk-2159"
PAS_ONE = "components-session-2"
PAS_TWO = "components-session-3"
PAS_ONE_NAME = "둘째 영구 세션"
PAS_TWO_NAME = "셋째 영구 세션"

NOTICE_SCRIPT = """(() => {
  window.__notifications = [];
  window.__focusCalls = 0;
  window.focus = () => { window.__focusCalls += 1; };
  class FakeNotification {
    static permission = "granted";
    static requestPermission = () => Promise.resolve("granted");
    constructor(title, options = {}) {
      this.title = title;
      this.body = options.body || "";
      this.tag = options.tag || "";
      this.onclick = null;
      this.closed = false;
      this.close = () => { this.closed = true; };
      window.__notifications.push(this);
    }
  }
  Object.defineProperty(window, "Notification", {configurable: true, writable: true, value: FakeNotification});
})();"""

WEBGL_FAIL = """
(() => {
  const original = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
    if (String(type).startsWith('webgl')) return null;
    return original.call(this, type, ...rest);
  };
})();
"""

GEOMETRY = """() => {
  const box = element => {
    if (!element) return null;
    const r = element.getBoundingClientRect();
    return [r.left, r.top, r.right, r.bottom].map(value => Math.round(value * 10) / 10);
  };
  const rect = selector => box(document.querySelector(selector));
  const labels = [...document.querySelectorAll('.constellation-hud .lbl.is-on:not([inert])')]
    .filter(element => element.checkVisibility())
    .map(element => ({text: element.textContent.trim(), box: box(element), orb: element.classList.contains('orb')}));
  const calls = [...document.querySelectorAll('.constellation-hud .call.linked')]
    .filter(element => element.checkVisibility?.() !== false)
    .map(element => ({t: element.getAttribute('data-kind') || 'call', box: box(element)}));
  const fonts = [...document.querySelectorAll('.ci-session-row, .ci-panel-title, .ci-panel-meta, .ci-toolstrip button, .ci-search-open, .ci-legend, .ci-note, .ci-dock .ci-panel-title')]
    .filter(element => element.checkVisibility())
    .map(element => ({text: element.textContent.trim().slice(0, 24), size: parseFloat(getComputedStyle(element).fontSize)}));
  const hudFonts = [...document.querySelectorAll('.constellation-hud .lbl')]
    .filter(element => element.checkVisibility())
    .map(element => ({text: element.textContent.trim().slice(0, 16), size: parseFloat(getComputedStyle(element).fontSize)}));
  const surfaces = ['ci-ledger', 'ci-inspector', 'ci-pas-dock'].map(id => {
    const element = document.querySelector(`[data-testid="${id}"]`);
    return [id, element ? getComputedStyle(element).backgroundColor : null];
  });
  return {
    width: innerWidth, height: innerHeight, scroll: document.documentElement.scrollWidth,
    panes: {
      ledger: rect('[data-testid="ci-ledger"]'),
      inspector: rect('[data-testid="ci-inspector"]'),
      dock: rect('[data-testid="ci-pas-dock"]'),
      toolstrip: rect('[data-testid="ci-toolstrip"]'),
      search: rect('[data-testid="ci-search-open"]'),
    },
    labels, calls, fonts, hudFonts, surfaces,
    design: document.documentElement.getAttribute('data-design'),
    look: document.documentElement.getAttribute('data-look'),
    dark: document.documentElement.classList.contains('dark'),
    obstacles: document.querySelectorAll('[data-obstacle]').length,
  };
}"""

HTML_SIGNATURE = """() => ({
  design: document.documentElement.getAttribute('data-design'),
  look: document.documentElement.getAttribute('data-look'),
  dark: document.documentElement.classList.contains('dark'),
  className: document.documentElement.className,
})"""


def raw_session(session_id, name, *, card=None, caller=None, status="running", persistent=False):
    return {
        "agent_session_id": session_id, "display_name": name, "status": status, "event_count": 3,
        "agent_id": "agent-s", "agent_name": "새마음", "node_id": "node-m", "backend": "claude",
        "folder_id": "desk-folder", "card_id": card, "persistent": persistent,
        "caller_session_id": caller, "model_label": "Sonnet 4.5",
        "created_at": ago(3), "updated_at": ago(1), "last_event_id": 3,
        "last_message": {"type": "assistant_message", "preview": f"{name} 마지막 작업 내용입니다", "timestamp": ago(1)},
    }


def card_rows():
    rows = desk_cards()
    no_owner = desk_card(2159, "running", 4, "담당 세션이 없는 카드", "에이전트가 직접 맡고 있습니다")
    no_owner.update(assigneeKind="agent", assigneeSessionId=None, assigneeAgent={"agentId": "agent-s", "nodeId": "node-m",
                     "agentName": "새마음", "portraitUrl": "/api/agent-portraits/agent-s", "modelPreset": None, "modelLabel": "Sonnet 4.5"})
    rows.append(no_owner)
    rows.append(desk_card(2170, "running", 5, "세션 예순 개를 거느린 카드", "자식 세션이 많이 달렸습니다", preset=1))
    rows.append(desk_card(2133, "supervisor_review", 7, "검수자 검토를 기다리는 카드", "검수자 확인을 기다립니다"))
    rows.append(desk_card(2077, "cancelled", 9, "취소한 카드", "취소되었습니다"))
    return rows


def session_rows(rows):
    sessions = []
    for card in rows:
        if not card["assigneeSessionId"]:
            continue
        sessions.append(raw_session(card["assigneeSessionId"], f"{card['title']} 담당", card=card["id"],
                                    status="running" if card["status"] == "running" else "completed"))
    for index in range(1, 61):
        sessions.append(raw_session(f"{MANY_SESSION}-child-{index:02d}", f"자식 세션 {index:02d}", card=MANY_CARD,
                                    caller=MANY_SESSION, status=("completed", "running", "error")[index % 3]))
    sessions.append(raw_session(PLAIN_SESSION, PLAIN_NAME))
    sessions.append(raw_session("plain-session-2", "카드 없는 둘째 세션"))
    sessions.append(raw_session(PAS_ONE, PAS_ONE_NAME, persistent=True))
    sessions.append(raw_session(PAS_TWO, PAS_TWO_NAME, persistent=True))
    return sessions


def notice(session_id, title="세션 완료", body="세션 작업이 끝났습니다.", seq=7):
    return {"id": f"{session_id}:{seq}", "sourceEventId": seq, "sessionId": session_id, "kind": "terminal",
            "title": title, "body": body, "createdAt": datetime.now(timezone.utc).isoformat()}


def pas_session(session_id, name):
    return {"session_id": session_id, "display_name": name, "node_id": "node-m", "folder_id": None,
            "agent_id": "agent-s", "agent_name": "새마음", "persistent": True,
            "settings": {"show_character": True, "animate_character": False},
            "runtime": {"current_model": {"model_preset": "sample-sol", "reasoning_effort": None, "model": "sample-sol-model"}, "pending": None}}


class IndexFake(DeskFake):
    def __init__(self):
        rows = card_rows()
        super().__init__(rows)
        self.rows = rows
        self.session_rows = session_rows(rows)
        self.pas_sessions = [pas_session(PAS_ONE, PAS_ONE_NAME), pas_session(PAS_TWO, PAS_TWO_NAME)]
        self.stream_calls = 0
        self.held_stream = []
        self.live_update = None
        self.list_fails = False
        self.list_mode = "normal"
        self.search_queries = []
        self.detail_reads = []
        self.hold_lookup = False
        self.held_lookup = []
        self.lookup_fails = False
        self.notice_stream = False
        self.held_notice_stream = []

    def first_stream_body(self):
        listed = self.session_rows
        body = f"event: session_list\ndata: {json.dumps({'type': 'session_list', 'sessions': listed, 'total': len(listed)})}\n\n"
        for session_id in (CARD_SESSION, PLAIN_SESSION):
            event = {"type": "session_updated", "agent_session_id": session_id, "last_event_id": 7,
                     "notices": [notice(session_id)]}
            body += f"id: 7\nevent: session_updated\ndata: {json.dumps(event)}\n\n"
        return body

    def notice_stream_body(self):
        body = ""
        for session_id in (CARD_SESSION, PLAIN_SESSION):
            event = {"type": "session_updated", "agent_session_id": session_id, "last_event_id": 8,
                     "notices": [notice(session_id, seq=8)]}
            body += f"id: 8\nevent: session_updated\ndata: {json.dumps(event)}\n\n"
        return body

    def live_event(self):
        card = self.cards[TARGET_CARD]
        patch = {**card, "status": "running", "version": card["version"] + 1,
                 "statusChangedAt": ago(0), "updatedAt": ago(0)}
        return {"type": "card_updated", "cardId": TARGET_CARD, "folderId": card["folderId"],
                "version": patch["version"], "changeScopes": ["summary"], "card": patch}

    def detail(self, card):
        base = detail_of(card)
        if card["id"] == MANY_CARD:
            linked = [{"sessionId": row["agent_session_id"], "cardId": MANY_CARD, "displayName": row["display_name"],
                       "nodeId": row["node_id"], "agentId": row["agent_id"], "agentName": row["agent_name"],
                       "modelPreset": None, "modelLabel": row["model_label"], "status": row["status"],
                       "createdAt": row["created_at"], "updatedAt": row["updated_at"], "callerSessionId": row["caller_session_id"]}
                      for row in self.session_rows if row["card_id"] == MANY_CARD]
            base["sessions"], base["descendantSessions"] = linked[:20], linked[20:]
        return base

    def card(self, route, tail):
        card = self.cards.get(tail[0])
        if card is None:
            return route.fulfill(status=404, json={})
        if tail[1:]:
            return super().card(route, tail)
        self.detail_reads.append(card["id"])
        return route.fulfill(json=self.detail(card))

    def handle(self, route):
        url = urlsplit(route.request.url)
        path = url.path
        query = parse_qs(url.query)
        if path == "/api/folders":
            return route.fulfill(json={"folders": [FOLDER], "sessions": {}})
        if path == "/api/sessions/stream":
            self.stream_calls += 1
            if self.stream_calls == 1:
                return route.fulfill(content_type="text/event-stream", body=self.first_stream_body())
            if self.notice_stream and not self.held_notice_stream:
                self.held_notice_stream.append(route)
                return
            if self.live_update is not None and not self.held_stream:
                self.held_stream.append(route)
                return
            return route.fulfill(content_type="text/event-stream", body="")
        if path == "/api/sessions":
            if query.get("query"):
                self.search_queries.append(query["query"][0])
            return route.fulfill(json={"sessions": self.session_rows, "total": len(self.session_rows)})
        if path.startswith("/api/sessions/") and path.endswith("/background-tasks"):
            session_id = path.split("/")[3]
            return route.fulfill(json={"sessionId": session_id, "sessionState": None, "runtimeSessionId": None, "updatedAt": None, "tasks": []})
        if path.startswith("/api/sessions/") and path.endswith("/schedules"):
            session_id = path.split("/")[3]
            return route.fulfill(json={"sessionId": session_id, "nextRunAt": None, "schedules": []})
        if path.startswith("/api/sessions/") and path.endswith("/delivery-failures"):
            return route.fulfill(json=[])
        if path == "/api/admin/settings/search-index-retention":
            return route.fulfill(json={"toolIndexRetentionDays": 7})
        if path == "/cogito/search":
            query = (query.get("q") or [""])[0].strip()
            matches = [row for row in self.session_rows if query and query in row["display_name"]]
            return route.fulfill(json={
                "results": [], "navigation_results": [],
                "session_results": [{
                    "session_id": row["agent_session_id"], "card_id": row.get("card_id"), "card_number": None,
                    "card_title": None, "card_status": None, "folder_id": row.get("folder_id"),
                    "node_id": row.get("node_id"), "status": row.get("status"), "created_at": row.get("created_at"),
                    "backend": row.get("backend"), "agent_name": row.get("agent_name"), "review_required": False,
                    "title": row["display_name"], "excerpt": row["last_message"]["preview"],
                    "updated_at": row.get("updated_at"), "folder_name": None,
                    "parent_session_id": row.get("caller_session_id"),
                    "best_match": {"event_id": None, "match_source": "session_metadata", "excerpt": "", "event_type": None},
                    "evidence": [], "session_url": f"/sessions/{row['agent_session_id']}",
                } for row in matches],
                "search_status": {"search": {"status": "ok"}, "query_expansion": {"status": "ok"}},
            })
        if path == "/api/persistent-sessions" and route.request.method == "GET":
            return route.fulfill(json={"sessions": self.pas_sessions, "total": len(self.pas_sessions), "create_defaults": {
                "node_id": "node-m", "preferred_agent_id": "agent-s", "settings": self.session()["settings"],
                "initial_instruction": "검수용 영구 세션", "unavailable_reason": None}})
        if path.startswith("/api/persistent-sessions/") and route.request.method == "GET":
            session_id = path.split("/")[3]
            found = next((session for session in self.pas_sessions if session["session_id"] == session_id), None)
            return route.fulfill(json={"session": found or {**self.session(), "session_id": session_id}})
        if path == "/api/cards" and route.request.method == "GET":
            if self.list_fails:
                return route.fulfill(status=503, json={})
            if self.list_mode == "empty":
                return route.fulfill(json={"cards": [], "nextCursor": None})
            if query.get("status") == ["done"]:
                done = [card for card in self.cards.values() if card["status"] == "done"]
                return route.fulfill(json={"cards": done, "nextCursor": None})
            if query.get("includeCompleted") == ["true"]:
                if self.hold_lookup:
                    self.held_lookup.append(route)
                    return
                if self.lookup_fails:
                    return route.fulfill(status=500, json={})
                return route.fulfill(json={"cards": list(self.cards.values()), "nextCursor": None})
            live = [card for card in self.cards.values() if card["status"] != "done"]
            return route.fulfill(json={"cards": live, "nextCursor": None})
        if path.endswith("/timeline"):
            session_id = path.split("/")[3]
            messages = [
                {"id": 1, "parent_event_id": None, "event_type": "user_message", "created_at": ago(2),
                 "payload": {"content": "화면 확인을 부탁합니다.", "text": "화면 확인을 부탁합니다.", "timestamp": 1}},
                {"id": 2, "parent_event_id": None, "event_type": "assistant_message", "created_at": ago(1),
                 "payload": {"content": f"{session_id} 작업을 마쳤습니다.", "text": f"{session_id} 작업을 마쳤습니다.", "timestamp": 2}},
            ]
            return route.fulfill(json={"messages": messages, "next_cursor": None})
        if path == "/api/usage/summary":
            return route.fulfill(json={"generatedAt": ago(0), "collectedAt": ago(0), "nodes": [{
                "nodeId": "node-m", "fetchedAt": ago(0), "stale": False, "staleSince": None,
                "providers": {
                    "claude": {"status": "auto", "mode": "legacy", "weeklyRemainingPercent": 66, "weeklyResetAt": 1900000000,
                               "shortRemainingPercent": 42, "shortResetAt": 1900000000,
                               "quotas": [{"id": "claude:weekly", "label": "7일", "window": "7d", "model": None,
                                           "remainingPercent": 66, "resetAt": 1900000000}]},
                    "codex": None, "opencode_go": None, "antigravity": None}}]})
        return super().handle(route)


def stop(process):
    process.terminate()
    process.wait(timeout=20)


def prepare_page(page, ctx, fake, width=None):
    width = width or ctx["width"]
    page.add_init_script(NO_SERVICE_WORKER)
    page.add_init_script(NO_TRANSITIONS)
    page.add_init_script(f"""localStorage.setItem("soul-dashboard-theme", {json.dumps(ctx["theme"])});
localStorage.setItem("soul-language", "ko");
localStorage.setItem("soulstream-pas-device:{EMAIL}", {json.dumps(json.dumps({"openOnStart": False, "lastSessionId": None, "showWeeklyUsage": True, "weeklyUsageNodeSelection": None}))});""")
    page.route("**/api/**", fake.handle)
    page.route("**/cogito/**", fake.handle)
    page.set_viewport_size({"width": width, "height": 900 if width > 640 else 844})
    page.set_default_timeout(30000)


def open_index(page, ctx, fake, width=None, labels=True):
    prepare_page(page, ctx, fake, width)
    page.goto(f"{ctx['base_url']}{PATH}", wait_until="domcontentloaded", timeout=120000)
    expect(page.get_by_test_id("constellation-index")).to_be_visible(timeout=120000)
    if labels:
        page.wait_for_function("() => document.querySelectorAll('.constellation-hud .lbl.is-on').length > 0", timeout=120000)
    page.wait_for_function("() => !document.querySelector('[data-testid=ci-loading]')", timeout=120000)
    page.evaluate("() => document.fonts.ready")
    page.wait_for_timeout(900)


def geometry(page):
    return page.evaluate(GEOMETRY)


def overlap(a, b, tolerance=2):
    return a[0] < b[2] - tolerance and a[2] > b[0] + tolerance and a[1] < b[3] - tolerance and a[3] > b[1] + tolerance


def luminance(color):
    if not color or not color.startswith("rgb"):
        return 255
    parts = [int(float(value)) for value in color[color.find("(") + 1:-1].split(",")[:3]]
    return sum(parts) / 3


def assert_layout(page, ctx):
    seen = geometry(page)
    where = f"{ctx['name']}-{ctx['width']}-{ctx['theme']}"
    assert seen["scroll"] <= seen["width"] + 1, (where, "가로 넘침", seen["scroll"], seen["width"])
    panes = seen["panes"]
    for name, rect in panes.items():
        if rect is None:
            raise AssertionError((where, f"{name} 없음"))
        assert rect[0] >= -1 and rect[2] <= seen["width"] + 1, (where, f"{name} 화면 밖", rect)
        assert rect[1] >= -1 and rect[3] <= seen["height"] + 1, (where, f"{name} 세로 밖", rect)
    obstacles = [rect for rect in panes.values() if rect]
    for entry in seen["labels"]:
        if entry["orb"]:
            continue
        for rect in obstacles:
            assert not overlap(entry["box"], rect), (where, "레이블과 칸 겹침", entry, rect)
    for entry in seen["calls"]:
        for rect in obstacles:
            assert not overlap(entry["box"], rect), (where, "인출선과 칸 겹침", entry, rect)
    assert seen["fonts"], (where, "칸 글자 표본 없음", seen)
    assert min(item["size"] for item in seen["fonts"]) >= 13, (where, "칸 글자 13px 미만", seen["fonts"])
    if seen["labels"]:
        assert seen["hudFonts"], (where, "HUD 글자 표본 없음", seen)
        assert min(item["size"] for item in seen["hudFonts"]) >= 13, (where, "HUD 글자 13px 미만", seen["hudFonts"])
    if ctx["theme"] == "light":
        for name, color in seen["surfaces"]:
            assert luminance(color) < 80, (where, "라이트 테마에서 칸이 어둡지 않음", name, color)
    assert seen["design"] == "index" and seen["look"] == "obsidian" and seen["dark"], (where, "표면 표식", seen)
    return seen


def select_card(page):
    labels = page.locator('.constellation-hud .lbl.is-on:not([inert])')
    for index in range(labels.count()):
        label = labels.nth(index)
        text = (label.text_content() or "").strip()
        match = TARGET_NUMBER.search(text)
        if match and label.is_visible():
            title = next(card["title"] for card in card_rows() if card["number"] == int(match.group(1)))
            label.click()
            page.wait_for_timeout(700)
            return f"desk-{match.group(1)}", title
    raise AssertionError("고를 수 있는 카드 별이 없습니다")


def overview(page, ctx):
    fake = IndexFake()
    open_index(page, ctx, fake)
    seen = assert_layout(page, ctx)
    expect(page.locator(LEDGER)).to_be_visible()
    expect(page.locator(INSPECTOR)).to_be_visible()
    expect(page.locator(DOCK)).to_be_visible()
    expect(page.locator(TOOLSTRIP)).to_be_visible()
    expect(page.locator('.ci-session-row')).to_have_count(len(fake.session_rows))
    expect(page.locator('[data-testid="ci-ledger-resizer"]')).to_be_visible()
    expect(page.locator('[data-testid="ci-inspector-resizer"]')).to_be_visible()
    note(ctx, obstacles=seen["obstacles"], labels=len(seen["labels"]), sessions=len(fake.session_rows))


def card_selected(page, ctx):
    fake = IndexFake()
    open_index(page, ctx, fake)
    card_id, title = select_card(page)
    expect(page.locator(INSPECTOR).get_by_role("heading", level=1)).to_contain_text(title, timeout=60000)
    expect(page.locator('.constellation-hud .lbl.is-sel')).to_have_count(1)
    assert card_id in fake.detail_reads, fake.detail_reads
    page.keyboard.press("Escape")
    expect(page.locator(INSPECTOR).get_by_role("heading", level=1)).to_have_count(0, timeout=30000)
    expect(page.locator(INSPECTOR).get_by_role("heading", level=2)).to_contain_text("할 일", timeout=30000)
    assert page.evaluate("() => document.activeElement?.classList.contains('constellation-canvas')"), "Esc 뒤 초점이 캔버스가 아님"
    card_id, title = select_card(page)
    expect(page.locator(INSPECTOR).get_by_role("heading", level=1)).to_contain_text(title, timeout=60000)
    assert_layout(page, ctx)
    note(ctx, detail_reads=fake.detail_reads)


def session_selected(page, ctx):
    fake = IndexFake()
    open_index(page, ctx, fake)
    page.get_by_test_id(f"ci-ledger-{LEDGER_SESSION}").click()
    chat = page.get_by_test_id("ci-session-chat")
    expect(chat).to_be_visible(timeout=60000)
    expect(page.locator(INSPECTOR).get_by_role("heading", level=2)).to_contain_text(LEDGER_NAME, timeout=60000)
    expect(chat).to_contain_text(f"{LEDGER_SESSION} 작업을 마쳤습니다.")
    page.wait_for_function("() => !!document.querySelector('[data-testid=ci-session-chat] textarea')", timeout=60000)
    expect(page.locator('.constellation-hud .lbl.is-sel')).to_have_count(1)
    page.keyboard.press("Escape")
    expect(page.get_by_test_id("ci-session-chat")).to_have_count(0, timeout=30000)
    expect(page.locator(INSPECTOR).get_by_role("heading", level=1)).to_be_visible(timeout=30000)
    assert page.evaluate("() => !!document.activeElement?.closest('[data-testid=ci-ledger]') || document.activeElement?.classList.contains('constellation-canvas')"), "Esc 뒤 초점이 연 행이나 캔버스가 아님"
    page.get_by_test_id(f"ci-ledger-{LEDGER_SESSION}").click()
    expect(chat).to_contain_text(f"{LEDGER_SESSION} 작업을 마쳤습니다.", timeout=60000)
    assert_layout(page, ctx)
    note(ctx, title=LEDGER_NAME)


def search_flow(page, ctx):
    fake = IndexFake()
    open_index(page, ctx, fake)
    page.get_by_test_id("ci-search-open").click()
    dialog = page.locator('[data-slot="dialog-popup"]')
    expect(dialog).to_be_visible(timeout=30000)
    page.wait_for_function("() => !!document.activeElement?.closest('[data-slot=dialog-popup]')", timeout=30000)
    page.keyboard.press("Tab")
    page.wait_for_function("() => !!document.activeElement?.closest('[data-slot=dialog-popup]')", timeout=30000)
    textbox = dialog.get_by_role("textbox").first
    textbox.click()
    textbox.fill(LEDGER_NAME)
    page.wait_for_timeout(800)
    row = dialog.locator(".search-desk-row").first
    expect(row).to_be_visible(timeout=30000)
    textbox.press("Enter")
    expect(dialog).to_have_count(0, timeout=30000)
    page.wait_for_function("() => document.activeElement?.dataset.testid === 'ci-search-open'", timeout=30000)
    chat = page.get_by_test_id("ci-session-chat")
    expect(page.locator(INSPECTOR).get_by_role("heading", level=2)).to_contain_text(LEDGER_NAME, timeout=60000)
    expect(chat).to_contain_text(f"{LEDGER_SESSION} 작업을 마쳤습니다.", timeout=60000)
    expect(page.locator('.constellation-hud .lbl.is-sel')).to_have_count(1)
    assert_layout(page, ctx)
    note(ctx, queries=fake.search_queries[-1:] or [])


def config_modal(page, ctx):
    fake = IndexFake()
    open_index(page, ctx, fake)
    trigger = page.get_by_test_id("ci-settings")
    trigger.click()
    dialog = page.locator('[data-slot="dialog-popup"]')
    expect(dialog).to_be_visible(timeout=60000)
    page.wait_for_function("() => !!document.activeElement?.closest('[data-slot=dialog-popup]')", timeout=30000)
    page.keyboard.press("Tab")
    page.wait_for_function("() => !!document.activeElement?.closest('[data-slot=dialog-popup]')", timeout=30000)
    page.wait_for_timeout(500)
    background = dialog.evaluate("e => getComputedStyle(e).backgroundColor")
    assert luminance(background) < 90, ("설정창이 어둡지 않음", background)
    page.keyboard.press("Escape")
    expect(dialog).to_have_count(0, timeout=30000)
    page.wait_for_function("() => document.activeElement?.dataset.testid === 'ci-settings'", timeout=30000)
    note(ctx, background=background)


def pas_picker(page, ctx):
    fake = IndexFake()
    open_index(page, ctx, fake)
    page.get_by_test_id("ci-pas-picker").click()
    popover = page.get_by_test_id("ci-pas-popover")
    expect(popover).to_be_visible(timeout=30000)
    page.wait_for_function("() => !!document.activeElement?.closest('[data-testid=ci-pas-popover]')", timeout=30000)
    first = page.evaluate("() => document.activeElement?.textContent || ''")
    page.keyboard.press("Tab")
    page.wait_for_function("() => { const el = document.activeElement; return !!el?.closest('[data-testid=ci-pas-popover]') && el.textContent !== undefined; }", timeout=30000)
    second = page.evaluate("() => document.activeElement?.textContent || ''")
    assert first != second, (first, second)
    expect(popover).to_contain_text(PAS_ONE_NAME)
    expect(popover).to_contain_text(PAS_TWO_NAME)
    assert_layout(page, ctx)
    page.keyboard.press("Enter")
    expect(popover).to_have_count(0, timeout=30000)
    page.wait_for_function("() => document.activeElement?.dataset.testid === 'ci-pas-picker'", timeout=30000)
    page.get_by_test_id("ci-pas-picker").click()
    expect(popover).to_be_visible(timeout=30000)
    assert_layout(page, ctx)
    page.set_viewport_size({"width": 768, "height": 900})
    page.wait_for_timeout(700)
    box = popover.bounding_box()
    assert box and box["x"] >= 0 and box["x"] + box["width"] <= 768, box
    page.set_viewport_size({"width": ctx["width"], "height": 900})
    page.wait_for_timeout(700)
    expect(popover).to_be_visible(timeout=30000)
    page.keyboard.press("Escape")
    expect(popover).to_have_count(0, timeout=30000)
    page.wait_for_function("() => document.activeElement?.dataset.testid === 'ci-pas-picker'", timeout=30000)
    note(ctx, first=PAS_ONE_NAME)


def loading(page, ctx):
    fake = IndexFake()
    prepare_page(page, ctx, fake)
    held = []
    page.route("**/api/cards?includeCompleted=false*", lambda route: held.append(route))
    page.goto(f"{ctx['base_url']}{PATH}", wait_until="domcontentloaded", timeout=120000)
    expect(page.get_by_test_id("ci-loading")).to_be_visible(timeout=60000)
    expect(page.locator(LEDGER)).to_be_visible()
    expect(page.locator(INSPECTOR)).to_be_visible()
    expect(page.locator(DOCK)).to_be_visible()
    page.wait_for_timeout(500)
    for route in held:
        route.fallback()
    page.wait_for_function("() => document.querySelectorAll('.constellation-hud .lbl.is-on').length > 0", timeout=120000)
    page.wait_for_function("() => !document.querySelector('[data-testid=ci-loading]')", timeout=120000)
    page.wait_for_timeout(600)
    note(ctx, held=len(held))


def empty_cards(page, ctx):
    fake = IndexFake()
    fake.list_mode = "empty"
    open_index(page, ctx, fake, labels=False)
    note_el = page.locator(".ci-canvas-note")
    expect(note_el).to_be_visible(timeout=30000)
    expect(note_el).to_contain_text("열린 카드가 없습니다")
    expect(page.locator(LEDGER)).to_be_visible()
    expect(page.locator(DOCK)).to_be_visible()
    assert_layout(page, ctx)
    note(ctx, text=note_el.inner_text())


def cards_failed(page, ctx):
    fake = IndexFake()
    fake.list_fails = True
    open_index(page, ctx, fake, labels=False)
    alert = page.locator(".ci-canvas-note[role=alert]")
    expect(alert).to_be_visible(timeout=60000)
    expect(alert).to_contain_text("카드 목록을 불러오지 못했습니다")
    expect(page.locator(LEDGER)).to_be_visible()
    expect(page.locator(DOCK)).to_be_visible()
    fake.list_fails = False
    alert.get_by_role("button", name="다시 시도").click()
    page.wait_for_function("() => document.querySelectorAll('.constellation-hud .lbl.is-on').length > 0", timeout=60000)
    page.wait_for_timeout(900)
    assert_layout(page, ctx)
    note(ctx, retry="ok")


def webgl_failure(page, ctx):
    fake = IndexFake()
    prepare_page(page, ctx, fake)
    page.add_init_script(WEBGL_FAIL)
    page.goto(f"{ctx['base_url']}{PATH}", wait_until="domcontentloaded", timeout=120000)
    failure = page.locator(FAILURE)
    failure.wait_for(state="visible", timeout=120000)
    expect(failure.get_by_role("button")).to_be_visible()
    expect(page.locator(LEDGER)).to_be_visible()
    expect(page.locator(INSPECTOR)).to_be_visible()
    expect(page.locator(DOCK)).to_be_visible()
    page.get_by_test_id(f"ci-ledger-{LEDGER_SESSION}").click()
    expect(page.get_by_test_id("ci-session-chat")).to_be_visible(timeout=60000)
    note(ctx, failure=failure.inner_text())


def live_card(page, ctx):
    fake = IndexFake()
    fake.live_update = True
    open_index(page, ctx, fake)
    mark = page.locator('.constellation-hud .lbl:has-text("#2120") .mark').first
    expect(mark).to_have_class("mark is-review", timeout=30000)
    page.wait_for_function("() => document.querySelectorAll('.constellation-hud .lbl.is-on').length > 0", timeout=30000)
    for _ in range(150):
        if fake.held_stream:
            break
        page.wait_for_timeout(200)
    assert fake.held_stream, "두 번째 스트림 연결이 오지 않음"
    fake.held_stream.pop().fulfill(content_type="text/event-stream",
                                   body=f"event: card_updated\ndata: {json.dumps(fake.live_event())}\n\n")
    expect(mark).to_have_class("mark is-run", timeout=60000)
    page.wait_for_timeout(800)
    assert_layout(page, ctx)
    note(ctx, streams=fake.stream_calls)


def resize(page, ctx):
    fake = IndexFake()
    open_index(page, ctx, fake)
    page.get_by_test_id(f"ci-ledger-{LEDGER_SESSION}").click()
    chat = page.get_by_test_id("ci-session-chat")
    expect(chat).to_be_visible(timeout=60000)
    draft = "창 크기 바꾸기 입력 보존"
    textarea = chat.locator("textarea").first
    textarea.fill(draft)
    before = geometry(page)["panes"]
    ledger_resizer = page.get_by_test_id("ci-ledger-resizer")
    ledger_resizer.focus()
    page.keyboard.press("ArrowRight")
    page.keyboard.press("ArrowRight")
    inspector_resizer = page.get_by_test_id("ci-inspector-resizer")
    inspector_resizer.focus()
    page.keyboard.press("ArrowRight")
    page.keyboard.press("ArrowRight")
    page.wait_for_timeout(900)
    page.evaluate("() => { document.querySelector('.ci-ledger-scroll').scrollTop = 120; }")
    page.wait_for_timeout(300)
    scroll_before = page.evaluate("() => document.querySelector('.ci-ledger-scroll').scrollTop")
    assert scroll_before > 0, scroll_before
    after = assert_layout(page, ctx)["panes"]
    if ctx["width"] >= 1440:
        assert after["ledger"][2] - after["ledger"][0] > before["ledger"][2] - before["ledger"][0] + 20, (before, after)
        assert after["inspector"][2] - after["inspector"][0] > before["inspector"][2] - before["inspector"][0] + 20, (before, after)
    page.set_viewport_size({"width": 768, "height": 900})
    page.wait_for_timeout(700)
    assert_layout(page, ctx)
    page.set_viewport_size({"width": ctx["width"], "height": 900})
    page.wait_for_timeout(700)
    assert_layout(page, ctx)
    assert page.evaluate("() => document.querySelector('[data-testid=ci-session-chat] textarea')?.value") == draft, "창 크기 변경 뒤 입력이 사라짐"
    scroll_after = page.evaluate("() => document.querySelector('.ci-ledger-scroll').scrollTop")
    assert abs(scroll_after - scroll_before) <= 2, (scroll_before, scroll_after)
    note(ctx, before=before, after=after, draft=draft, scroll=[scroll_before, scroll_after])


def set_hidden(page, hidden):
    page.evaluate("""hidden => {
      Object.defineProperty(document, "hidden", {configurable: true, get: () => hidden});
      Object.defineProperty(document, "visibilityState", {configurable: true, get: () => hidden ? "hidden" : "visible"});
      document.dispatchEvent(new Event("visibilitychange"));
    }""", hidden)


def open_notice(page, ctx, fake=None):
    fake = fake or IndexFake()
    fake.notice_stream = True
    page.add_init_script(NOTICE_SCRIPT)
    open_index(page, ctx, fake)
    for _ in range(300):
        if fake.held_notice_stream:
            break
        page.wait_for_timeout(200)
    assert fake.held_notice_stream, "알림 스트림 연결이 오지 않음"
    set_hidden(page, True)
    fake.held_notice_stream.pop().fulfill(content_type="text/event-stream", body=fake.notice_stream_body())
    return fake


def click_notice(page, index=0):
    set_hidden(page, False)
    page.evaluate("index => { window.__clickAt = performance.now(); window.__notifications[index].onclick(); }", index)


def wait_notice(page, index=0):
    page.wait_for_function("() => (window.__notifications || []).length > 0", timeout=120000)
    seen = page.evaluate("() => window.__notifications.map(item => ({title: item.title, tag: item.tag}))")
    assert seen[index]["title"] == "세션 완료", seen
    return seen


def notice_card(page, ctx):
    open_notice(page, ctx)
    seen = wait_notice(page)
    click_notice(page)
    chat = page.get_by_test_id("ci-session-chat")
    expect(chat).to_be_visible(timeout=120000)
    expect(chat).to_contain_text(f"{CARD_SESSION} 작업을 마쳤습니다.")
    expect(page.locator(INSPECTOR).get_by_role("heading", level=2)).to_contain_text(f"{TARGET_TITLE} 담당", timeout=60000)
    expect(page.locator('.constellation-hud .lbl.is-sel')).to_have_count(1)
    assert page.url.split("?")[0].endswith(PATH), page.url
    page.wait_for_function("() => !!document.activeElement?.closest('[data-testid=ci-session-chat]')", timeout=60000)
    assert_layout(page, ctx)
    note(ctx, notifications=seen, focus="chat")


def notice_plain(page, ctx):
    open_notice(page, ctx)
    seen = wait_notice(page, index=1)
    click_notice(page, index=1)
    chat = page.get_by_test_id("ci-session-chat")
    expect(chat).to_be_visible(timeout=120000)
    expect(chat).to_contain_text(f"{PLAIN_SESSION} 작업을 마쳤습니다.")
    expect(page.locator(INSPECTOR).get_by_role("heading", level=2)).to_contain_text(PLAIN_NAME, timeout=60000)
    expect(page.locator(INSPECTOR).get_by_role("heading", level=1)).to_have_count(0)
    expect(page.locator('.constellation-hud .lbl.is-sel')).to_have_count(0)
    assert page.url.split("?")[0].endswith(PATH), page.url
    page.wait_for_function("() => !!document.activeElement?.closest('[data-testid=ci-session-chat]')", timeout=60000)
    note(ctx, notifications=seen)


def notice_slow(page, ctx):
    fake = IndexFake()
    fake.hold_lookup = True
    open_notice(page, ctx, fake)
    wait_notice(page, index=1)
    click_notice(page, index=1)
    frame = page.locator('[data-notice-status="loading"]')
    expect(frame).to_be_visible(timeout=5000)
    page.wait_for_timeout(450)
    for route in fake.held_lookup:
        route.fulfill(json={"cards": [], "nextCursor": None})
    chat = page.get_by_test_id("ci-session-chat")
    expect(chat).to_contain_text(f"{PLAIN_SESSION} 작업을 마쳤습니다.", timeout=30000)
    expect(page.locator("[data-notice-status]")).to_have_count(0)
    note(ctx, frame="보임", held=len(fake.held_lookup))


def notice_fail(page, ctx):
    fake = IndexFake()
    fake.lookup_fails = True
    open_notice(page, ctx, fake)
    wait_notice(page, index=1)
    click_notice(page, index=1)
    frame = page.locator('[data-notice-status="error"]')
    expect(frame).to_be_visible(timeout=30000)
    retry = frame.get_by_role("button", name="다시 시도")
    expect(retry).to_be_focused()
    frame.get_by_role("button", name="닫기").click()
    expect(page.locator("[data-notice-status]")).to_have_count(0)
    page.wait_for_function("() => document.activeElement?.getAttribute('data-testid') === null && document.activeElement?.classList.contains('constellation-canvas')", timeout=30000)
    note(ctx, focus="canvas")


def mobile(page, ctx):
    fake = IndexFake()
    prepare_page(page, ctx, fake)
    page.goto(f"{ctx['base_url']}{PATH}", wait_until="domcontentloaded", timeout=120000)
    expect(page.get_by_test_id("constellation-index-mobile")).to_be_visible(timeout=120000)
    expect(page.locator(CANVAS)).to_have_count(0)
    expect(page.get_by_test_id("constellation-index-mobile").get_by_role("heading")).to_contain_text("넓은 화면")
    expect(page.get_by_role("button", name="카드 보드로")).to_be_visible()
    note(ctx, path=page.url)


def left_to_board(page, ctx):
    fake = IndexFake()
    prepare_page(page, ctx, fake, width=1440)
    page.goto(f"{ctx['base_url']}/", wait_until="domcontentloaded", timeout=120000)
    expect(page.get_by_test_id("v3-global-toolbar")).to_be_visible(timeout=120000)
    page.evaluate("() => document.fonts.ready")
    baseline = page.evaluate(HTML_SIGNATURE)
    page.goto(f"{ctx['base_url']}{PATH}", wait_until="domcontentloaded", timeout=120000)
    expect(page.get_by_test_id("constellation-index")).to_be_visible(timeout=120000)
    page.wait_for_function("() => document.documentElement.getAttribute('data-design') === 'index'", timeout=30000)
    page.get_by_test_id("ci-home").click()
    expect(page.get_by_test_id("v3-global-toolbar")).to_be_visible(timeout=60000)
    page.wait_for_timeout(500)
    after = page.evaluate(HTML_SIGNATURE)
    assert after == baseline, (baseline, after)
    note(ctx, before=baseline, after=after)
    page.goto(f"{ctx['base_url']}{PATH}", wait_until="domcontentloaded", timeout=120000)
    expect(page.get_by_test_id("constellation-index")).to_be_visible(timeout=120000)
    page.wait_for_function("() => document.querySelectorAll('.constellation-hud .lbl.is-on').length > 0", timeout=120000)
    page.wait_for_timeout(900)


def exceptions(name):
    if name != "mobile":
        entries = [
            dict(rule="contrast", selector='[data-testid="ci-inspector"] .v3-detail-pane *', why="이번 변경 밖 기존 공용 부품: CardDetailPane의 보조 글 대비"),
            dict(rule="contrast", selector='[data-testid="ci-inspector"] .v3-chat-pane *, [data-testid="ci-inspector"] .chat-message-selectable *', why="이번 변경 밖 기존 공용 부품: PersistentSessionChatView의 보조 글 대비"),
            dict(rule="contrast", selector='[data-testid="ci-pas-dock"] .v3-chat-pane *, [data-testid="ci-pas-dock"] .chat-message-selectable *', why="이번 변경 밖 기존 공용 부품: PersistentSessionChatView의 보조 글 대비"),
            dict(rule="contrast", selector='[data-testid="ci-inspector"] .persistent-session-task-list *', why="이번 변경 밖 기존 공용 부품: PersistentSessionTaskList의 보조 글 대비"),
            dict(rule="contrast", selector='[data-testid="ci-ledger"] .ci-ledger-usage *', why="이번 변경 밖 기존 공용 부품: PersistentSessionWeeklyUsage의 보조 글 대비"),
            dict(rule="small-target", selector='[data-testid="ci-inspector"] .v3-edge-resizer, [data-testid="ci-ledger"] .v3-edge-resizer', why="이번 변경 밖 기존 공용 부품: EdgeResizer 조작 면"),
            dict(rule="overlap", selector='[data-testid="ci-inspector"] .v3-detail-pane *', why="이번 변경 밖 기존 공용 부품: CardDetailPane 머리 상태 단추 겹침"),
            dict(rule="contrast", selector='.constellation-hud *', why="이번 변경 밖 공용 엔진: HUD 꼬리표 상태 글자의 고정 색(시안)"),
            dict(rule="contrast", selector='.ci-legend *', why="시안: 하늘 위에 놓는 범례 글자"),
            dict(rule="overlap", selector='.constellation-hud *', why="이번 변경 밖 공용 엔진: HUD 꼬리표끼리 겹침"),
            dict(rule="clipped-text", selector='[data-testid="ci-inspector"]', why="이번 변경 밖 기존 공용 부품: 검사관 안쪽 글자 상자 1px 반올림"),
            dict(rule="control-selectable", selector='[data-testid="ci-inspector"] .v3-detail-pane *', why="이번 변경 밖 기존 공용 부품: CardDetailPane 본문 선택 허용"),
        ]
        if name == "cards-failed":
            entries.append(dict(rule="console-error", selector="console", why="카드 목록 실패 상태를 만들려고 낸 503 응답"))
        if name == "notice-fail":
            entries.append(dict(rule="console-error", selector="console", why="알림 대상 조회 실패 상태를 만들려고 낸 500 응답"))
        if name == "left":
            entries.append(dict(rule="console-error", selector="console", why="이동 대상 카드 보드의 응답과 이번 변경 밖 공용 엔진의 NaN 변환 로그"))
        return tuple(entries)
    if name == "mobile":
        return (
            dict(rule="contrast", selector='main > button', why="이번 변경 밖 기존 공용 부품: soul-ui Button 기본 색 대비"),
        )
    return ()


def scenario(probe):
    process, base = start_vite()
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", reduced_motion="reduce")
    desktop = [1440, 1024, 768]
    probe.state("overview", overview, widths=desktop, themes=["dark", "light"], allow=exceptions("overview"))
    probe.state("card-selected", card_selected, widths=[1440, 1024], themes=["dark", "light"], allow=exceptions("card-selected"))
    probe.state("session-selected", session_selected, widths=[1440, 1024], themes=["dark", "light"], allow=exceptions("session-selected"))
    probe.state("search", search_flow, widths=[1440], themes=["dark", "light"], allow=exceptions("search"))
    probe.state("config", config_modal, widths=[1440], themes=["dark", "light"], allow=exceptions("config"))
    probe.state("pas-picker", pas_picker, widths=[1440, 1024], themes=["dark", "light"], allow=exceptions("pas-picker"))
    probe.state("loading", loading, widths=[1440], themes=["dark", "light"], allow=exceptions("loading"))
    probe.state("empty", empty_cards, widths=[1440, 768], themes=["dark", "light"], allow=exceptions("empty"))
    probe.state("cards-failed", cards_failed, widths=[1440, 768], themes=["dark", "light"], allow=exceptions("cards-failed"))
    probe.state("webgl-failure", webgl_failure, widths=[1440, 768], themes=["dark", "light"], allow=exceptions("webgl-failure"))
    probe.state("live-card", live_card, widths=[1440], themes=["dark"], allow=exceptions("live-card"))
    probe.state("resize", resize, widths=[1440, 1024], themes=["dark", "light"], allow=exceptions("resize"))
    probe.state("notice-card", notice_card, widths=[1440], themes=["dark", "light"], allow=exceptions("notice-card"))
    probe.state("notice-plain", notice_plain, widths=[1440], themes=["dark", "light"], allow=exceptions("notice-plain"))
    probe.state("notice-slow", notice_slow, widths=[1440], themes=["dark"], allow=exceptions("notice-slow"))
    probe.state("notice-fail", notice_fail, widths=[1440], themes=["dark"], allow=exceptions("notice-fail"))
    probe.state("mobile", mobile, widths=[360, 390], themes=["dark", "light"], allow=exceptions("mobile"))
    probe.state("left", left_to_board, widths=[1440], themes=["dark", "light"], allow=exceptions("left"))
