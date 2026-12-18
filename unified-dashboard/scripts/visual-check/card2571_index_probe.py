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
from card2120_desk_fixtures import EMAIL, FOLDER, DeskFake, ago, desk_card, desk_cards, detail_of, item
from card2120_desk_page import NO_SERVICE_WORKER, NO_TRANSITIONS, note
from settings_i18n import start_vite

PATH = "/constellation"
INDEX = '[data-testid="constellation-index"]'
MOBILE = '[data-testid="constellation-index-mobile"]'
CANVAS = '[data-testid="constellation-canvas"]'
LEDGER = '[data-testid="ci-ledger"]'
INSPECTOR = '[data-testid="ci-inspector"]'
CARD_DETAIL = '[data-testid="ci-card-detail"]'
SESSION_CHAT = '[data-testid="ci-session-chat"]'
TASKS = '[data-testid="ci-task-list"]'
FILES = '[data-testid="ci-files"]'
PAS_DETAIL = '[data-testid="ci-pas-detail"]'
DOCK = '[data-testid="ci-pas-dock"]'
TOOLSTRIP = '[data-testid="ci-toolstrip"]'
SEARCH = '[data-testid="ci-search"]'
SEARCH_INPUT = '[data-testid="ci-search-input"]'
SEARCH_RESULTS = '[data-testid="ci-search-results"]'
LEGEND = '[data-testid="ci-legend"]'
DIAL = ".ci-dial"
HOVER_TIP = '[data-testid="ci-hover-tip"]'
LABEL = ".constellation-hud .lbl:not([hidden])"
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
DONE_CARD = "desk-2133"
CANCELLED_CARD = "desk-2077"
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
  const shown = selector => {
    const element = document.querySelector(selector);
    return element && element.checkVisibility({visibilityProperty: true}) ? box(element) : null;
  };
  const labels = [...document.querySelectorAll('.constellation-hud .lbl')]
    .filter(element => !element.hidden && element.checkVisibility())
    .map(element => ({text: element.textContent.trim(), box: box(element), pas: element.classList.contains('pas')}));
  const calls = [...document.querySelectorAll('.constellation-hud .call.linked')]
    .filter(element => element.checkVisibility?.() !== false)
    .map(element => ({t: element.getAttribute('data-kind') || 'call', box: box(element)}));
  const fonts = [...document.querySelectorAll(
    '.ci-left-head h2, .ci-left-list, .ci-toolstrip button, .ci-search input, .ci-search-kbd, .ci-legend, .ci-legend li, .ci-tasks, .ci-right-head h2, .ci-pas-detail, .ci-dock-name, .ci-dock-meta, .ci-note, .ci-panel-title')]
    .filter(element => element.checkVisibility())
    .map(element => ({text: element.textContent.trim().slice(0, 24), size: parseFloat(getComputedStyle(element).fontSize)}));
  const hudFonts = [...document.querySelectorAll('.constellation-hud .lbl')]
    .filter(element => !element.hidden && element.checkVisibility())
    .map(element => ({text: element.textContent.trim().slice(0, 16), size: parseFloat(getComputedStyle(element).fontSize)}));
  const surfaces = ['ci-ledger', 'ci-inspector', 'ci-pas-dock', 'ci-toolstrip', 'ci-search'].map(id => {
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
      search: rect('[data-testid="ci-search"]'),
      corner: shown('[data-testid="ci-corner"]'),
      notice: shown('[data-testid="ci-notice-slot"]'),
    },
    labels, calls, fonts, hudFonts, surfaces,
    design: document.documentElement.getAttribute('data-design'),
    look: document.documentElement.getAttribute('data-look'),
    dark: document.documentElement.classList.contains('dark'),
    obstacles: document.querySelectorAll('[data-obstacle]').length,
  };
}"""

NODE_STREAM_SCRIPT = """(() => {
  const nodes = __NODES__;
  const Native = window.EventSource;
  class ProbeNodeStream extends EventTarget {
    constructor(url) {
      super();
      this.url = String(url);
      this.readyState = 0;
      this.withCredentials = false;
      this.onopen = null;
      this.onmessage = null;
      this.onerror = null;
      setTimeout(() => {
        if (this.readyState === 2) return;
        this.readyState = 1;
        this.onopen?.(new Event("open"));
        this.dispatchEvent(new MessageEvent("snapshot", {data: JSON.stringify(nodes)}));
      }, 0);
    }
    close() { this.readyState = 2; }
  }
  function ProbeEventSource(url, options) {
    if (String(url).includes("/api/nodes/stream")) return new ProbeNodeStream(url);
    return new Native(url, options);
  }
  ProbeEventSource.prototype = Native.prototype;
  ProbeEventSource.CONNECTING = 0;
  ProbeEventSource.OPEN = 1;
  ProbeEventSource.CLOSED = 2;
  window.EventSource = ProbeEventSource;
})();"""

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
    rows = [
        {**row, "items": [item(1, "진행 중 확인 항목", "doing")]} if row["id"] == "desk-2111" else row
        for row in rows
    ]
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
        sessions.append(raw_session(card["assigneeSessionId"], f"{card['title']} 담당", card=card["id"]))
    for index in range(1, 61):
        sessions.append(raw_session(f"{MANY_SESSION}-child-{index:02d}", f"자식 세션 {index:02d}", card=MANY_CARD,
                                    caller=MANY_SESSION))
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
            "settings": {"default_model": {"model_preset": "sample-sol", "reasoning_effort": None}, "fallback_models": [], "show_character": True, "animate_character": False},
            "runtime": {"current_model": {"model_preset": "sample-sol", "reasoning_effort": None, "model": "sample-sol-model"}, "pending": None}}


def workspace(session_id):
    file = dict(orig_path=None, added=12, deleted=3, session_added=None, session_deleted=None,
                size=1200, wrote=False, read=False, committed=False, last_activity_at=None)
    return {
        "session_id": session_id, "root": f"/workspace/{session_id}", "node": {"id": "node-m", "status": "ok"},
        "snapshot": {"state": "ready", "observed_at": ago(0), "refreshing": False, "branch": "card2571-index",
                     "head": "abc1234", "upstream": "origin/main", "ahead": 1, "behind": 0, "truncated": False},
        "attribution": "partial",
        "files": [
            {**file, "path": "unified-dashboard/client/constellation/index/ConstellationIndexView.tsx", "git_status": "modified", "wrote": True},
            {**file, "path": "unified-dashboard/client/constellation/index/ConstellationRightPane.tsx", "git_status": "untracked", "added": 40, "deleted": 0, "wrote": True},
        ],
        "read_only": [{"path": "unified-dashboard/client/v3/SessionFilesPanel.tsx", "size": None, "last_read_at": None}],
    }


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
        self.detail_reads = []
        self.hold_lookup = False
        self.held_lookup = []
        self.lookup_fails = False
        self.notice_stream = False
        self.held_notice_stream = []
        self.disconnect_node = False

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

    def done_event(self):
        card = self.cards[DONE_CARD]
        patch = {**card, "status": "done", "version": card["version"] + 1,
                 "statusChangedAt": ago(0), "updatedAt": ago(0)}
        return {"type": "card_updated", "cardId": DONE_CARD, "folderId": card["folderId"],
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
        if path == "/api/nodes/stream":
            nodes = [] if self.disconnect_node else self.node_list()
            return route.fulfill(content_type="text/event-stream", body=f"event: snapshot\ndata: {json.dumps(nodes)}\n\n")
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
                self.session_queries = query["query"]
            return route.fulfill(json={"sessions": self.session_rows, "total": len(self.session_rows)})
        if path.startswith("/api/sessions/") and path.endswith("/background-tasks"):
            session_id = path.split("/")[3]
            return route.fulfill(json={"sessionId": session_id, "sessionState": None, "runtimeSessionId": None, "updatedAt": None, "tasks": []})
        if path.startswith("/api/sessions/") and path.endswith("/schedules"):
            session_id = path.split("/")[3]
            return route.fulfill(json={"sessionId": session_id, "nextRunAt": None, "schedules": []})
        if path.startswith("/api/sessions/") and path.endswith("/delivery-failures"):
            return route.fulfill(json=[])
        if path.startswith("/api/sessions/") and path.endswith("/workspace"):
            return route.fulfill(json=workspace(path.split("/")[3]))
        if path.startswith("/api/sessions/") and path.endswith("/events"):
            event = {"type": "history_sync", "last_event_id": 50, "is_live": True}
            return route.fulfill(content_type="text/event-stream", body=f"id: 50\nevent: history_sync\ndata: {json.dumps(event)}\n\n")
        if path.startswith("/api/sessions/") and path.endswith("/resume-after-limit"):
            return route.fulfill(json={"eligible": False, "reason": None, "resets_at": None, "schedule": None})
        if path == "/api/admin/settings/search-index-retention":
            return route.fulfill(json={"toolIndexRetentionDays": 7})
        if path == "/cogito/search":
            return route.fulfill(json={"results": [], "navigation_results": [], "session_results": [],
                                       "search_status": {"search": {"status": "ok"}, "query_expansion": {"status": "ok"}}})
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
    nodes = [] if getattr(fake, "disconnect_node", False) else fake.node_list()
    page.add_init_script(NODE_STREAM_SCRIPT.replace("__NODES__", json.dumps(nodes)))
    pref = json.dumps({"openOnStart": False, "lastSessionId": None, "showWeeklyUsage": True, "weeklyUsageNodeSelection": None})
    unread = json.dumps({"baseline": "2020-01-01T00:00:00.000Z", "seen": {}})
    page.add_init_script(f"""localStorage.setItem("soul-dashboard-theme", {json.dumps(ctx["theme"])});
localStorage.setItem("soul-language", "ko");
localStorage.setItem("soulstream-pas-device:{EMAIL}", {json.dumps(pref)});
localStorage.setItem("soulstream:card-status-seen:v1:{EMAIL}", {json.dumps(unread)});""")
    page.route("**/api/**", fake.handle)
    page.route("**/cogito/**", fake.handle)
    page.set_viewport_size({"width": width, "height": 900 if width > 640 else 844})
    page.set_default_timeout(30000)


def open_index(page, ctx, fake, width=None, labels=True):
    prepare_page(page, ctx, fake, width)
    page.goto(f"{ctx['base_url']}{PATH}", wait_until="domcontentloaded", timeout=120000)
    expect(page.get_by_test_id("constellation-index")).to_be_visible(timeout=120000)
    if labels:
        page.wait_for_function("() => [...document.querySelectorAll('.constellation-hud .lbl')].some(el => !el.hidden)", timeout=120000)
    page.wait_for_function("() => !document.querySelector('[data-testid=ci-loading]')", timeout=120000)
    page.evaluate("() => document.fonts.ready")
    page.mouse.move(4, 4)
    page.wait_for_timeout(900)


def geometry(page):
    return page.evaluate(GEOMETRY)


SKIN_SCRIPT = """({selector, side, background, color, border, radius, font}) => {
  const element = document.querySelector(selector);
  if (!element) return null;
  const style = getComputedStyle(element);
  const probe = document.createElement("div");
  probe.style.position = "absolute";
  probe.style.width = "1px";
  probe.style.height = "1px";
  probe.style.visibility = "hidden";
  probe.style.backgroundColor = background;
  probe.style.color = color;
  probe.style[side === "bottom" ? "borderBottom" : "borderTop"] = "1px solid " + border;
  probe.style.borderTopLeftRadius = radius;
  probe.style.fontFamily = font;
  document.body.appendChild(probe);
  const expected = getComputedStyle(probe);
  const result = {
    background: [style.backgroundColor, expected.backgroundColor],
    color: [style.color, expected.color],
    border: [style[side === "bottom" ? "borderBottomColor" : "borderTopColor"],
             expected[side === "bottom" ? "borderBottomColor" : "borderTopColor"]],
    radius: [style.borderTopLeftRadius, expected.borderTopLeftRadius],
    font: [style.fontFamily, expected.fontFamily],
    blur: style.backdropFilter || style.webkitBackdropFilter || "none",
  };
  probe.remove();
  return result;
}"""


def assert_skin(page, selector, *, side="top", background="var(--cst-chrome-solid)", color="var(--cst-ink)",
                border="var(--cst-rule)", radius="var(--cst-radius-root)", font="var(--cst-sans)", blur=None):
    result = page.evaluate(SKIN_SCRIPT, {"selector": selector, "side": side, "background": background,
                                         "color": color, "border": border, "radius": radius, "font": font})
    assert result, f"스킨 대상 없음: {selector}"
    for key in ("background", "color", "border", "radius", "font"):
        if key == "border" and border is None:
            continue
        actual, expected = result[key]
        assert actual == expected, (selector, key, actual, expected)
    if blur is not None:
        assert result["blur"] == blur, (selector, "blur", result["blur"])
    return result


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
            continue
        assert rect[0] >= -1 and rect[2] <= seen["width"] + 1, (where, f"{name} 화면 밖", rect)
        assert rect[1] >= -1 and rect[3] <= seen["height"] + 1, (where, f"{name} 세로 밖", rect)
    if page.evaluate("() => !!document.querySelector('.constellation-index[data-card-detail=\"true\"]')"):
        obstacles = page.evaluate("""() => [...document.querySelectorAll('[data-obstacle]')]
          .filter(element => element.checkVisibility({visibilityProperty: true}))
          .map(element => { const r = element.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; })
          .filter(box => box[2] - box[0] > 0 && box[3] - box[1] > 0)""")
    else:
        obstacles = [rect for name, rect in panes.items() if rect and name in ("ledger", "inspector", "dock", "toolstrip", "search", "corner", "notice")]
    for entry in seen["labels"]:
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
            if color is None:
                continue
            assert luminance(color) < 80, (where, "라이트 테마에서 칸이 어둡지 않음", name, color)
    assert seen["design"] == "index" and seen["look"] == "obsidian" and seen["dark"], (where, "표면 표식", seen)
    return seen


FRAME = """() => {
  const box = element => {
    if (!element) return null;
    const r = element.getBoundingClientRect();
    return [r.left, r.top, r.right, r.bottom].map(value => Math.round(value * 10) / 10);
  };
  const seen = element => !!element && element.checkVisibility({visibilityProperty: true});
  const q = selector => document.querySelector(selector);
  const shown = selector => seen(q(selector)) ? box(q(selector)) : null;
  const strip = q('[data-testid=ci-toolstrip]');
  const right = q('[data-testid=ci-inspector]');
  const top = right ? right.getBoundingClientRect().top : 0;
  const heads = right ? [...right.querySelectorAll('.ci-right-head, .v3-panel-header')]
    .filter(element => seen(element) && element.getBoundingClientRect().top < top + 160) : [];
  const headBottom = heads.length ? Math.max(...heads.map(element => element.getBoundingClientRect().bottom)) : top;
  const closes = right ? [...right.querySelectorAll('button')]
    .filter(element => seen(element) && /닫기/.test(element.getAttribute('aria-label') || '') && element.getBoundingClientRect().top < headBottom)
    .map(element => element.getAttribute('aria-label')) : [];
  const dial = q('.ci-dial');
  const amber = (() => {
    const probe = document.createElement('i');
    probe.style.color = 'var(--cst-gem-amber)';
    (q('[data-testid=constellation-index]') || document.body).appendChild(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  })();
  return {
    width: innerWidth,
    ledger: shown('[data-testid=ci-ledger]'), right: shown('[data-testid=ci-inspector]'),
    notice: shown('[data-testid=ci-notice-slot]'), noticeFrame: shown('[data-notice-status]'),
    dock: shown('[data-testid=ci-pas-dock]'), corner: shown('[data-testid=ci-corner]'),
    dial: shown('.ci-dial'), legend: shown('[data-testid=ci-legend]'),
    dialImage: dial ? getComputedStyle(dial).backgroundImage : null, amber,
    strip: box(strip), slot: strip ? box(strip.parentElement) : null,
    buttons: strip ? [...strip.querySelectorAll('button')].filter(seen).map(element => ({id: element.dataset.testid || element.className.toString().slice(0, 24), box: box(element)})) : [],
    toggle: shown('[data-testid=ci-inspector-toggle]'),
    dot: (() => {
      const toggle = q('[data-testid=ci-inspector-toggle]');
      const dot = toggle?.querySelector('[data-testid=ci-unread-dot]');
      return dot && seen(dot) ? box(dot) : null;
    })(),
    nameCount: document.querySelectorAll('.ci-toolstrip-name').length,
    heads: heads.map(element => ({cls: String(element.className).slice(0, 40), box: box(element)})),
    closes,
  };
}"""

WORKSPACE = """() => {
  const host = document.querySelector('[data-testid=ci-card-detail]');
  if (!host) return null;
  const box = element => {
    if (!element) return null;
    const r = element.getBoundingClientRect();
    return [r.left, r.top, r.right, r.bottom].map(value => Math.round(value * 10) / 10);
  };
  const seen = element => !!element && element.checkVisibility({visibilityProperty: true});
  const pair = host.querySelector('.v3-card-workspace-pair');
  const chat = host.querySelector('.v3-card-workspace-pair > .v3-chat-pane');
  const heading = host.querySelector('.v3-chronicle-head h1');
  let title = null;
  if (heading) {
    const walker = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const text = walker.currentNode;
      const offset = text.textContent.search(/\\S/);
      if (offset < 0) continue;
      const range = document.createRange();
      range.setStart(text, offset);
      range.setEnd(text, offset + 1);
      title = Math.round(range.getBoundingClientRect().left * 10) / 10;
      break;
    }
  }
  const scroll = Object.fromEntries([['host', host], ['pair', pair], ['workspace', host.querySelector('.v3-workspace')],
    ['detail', host.querySelector('.v3-card-detail')]].filter(([, element]) => element).map(([key, element]) => [key, [element.scrollWidth, element.clientWidth]]));
  return {host: box(host), pair: box(pair), chat: seen(chat) ? box(chat) : null, title, scroll,
          drawer: seen(host.querySelector('.v3-card-rail-drawer')) ? box(host.querySelector('.v3-card-rail-drawer')) : null};
}"""

NOTE = """() => {
  const element = [...document.querySelectorAll('.ci-loading, .ci-canvas-note, .constellation-failure')].find(item => item.checkVisibility({visibilityProperty: true}));
  if (!element) return null;
  const rgba = color => {
    const parts = color.match(/[\\d.]+/g).map(Number);
    return [parts[0], parts[1], parts[2], parts.length > 3 ? parts[3] : 1];
  };
  const luminance = ([r, g, b]) => {
    const channel = value => { value /= 255; return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  };
  const ratio = (a, b) => {
    const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return Math.round((high + 0.05) / (low + 0.05) * 100) / 100;
  };
  const style = getComputedStyle(element);
  const background = rgba(style.backgroundColor);
  const texts = [element, ...element.querySelectorAll('p, span')].filter(item => item.textContent.trim() && !item.closest('button'));
  const button = element.querySelector('button');
  const box = item => { const r = item.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map(value => Math.round(value * 10) / 10); };
  const dockBoxes = [];
  const dock = document.querySelector('[data-testid=ci-pas-dock]');
  for (const item of dock ? [dock, ...dock.querySelectorAll('*')] : []) {
    if (!item.checkVisibility({visibilityProperty: true, opacityProperty: true})) continue;
    const paint = getComputedStyle(item);
    if (rgba(paint.backgroundColor)[3] > 0 || paint.backgroundImage !== 'none') dockBoxes.push(box(item));
    for (const node of item.childNodes) {
      if (node.nodeType !== Node.TEXT_NODE || !node.data.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const r of range.getClientRects()) dockBoxes.push([r.left, r.top, r.right, r.bottom]);
    }
  }
  return {
    text: element.innerText.trim().slice(0, 40), box: box(element), background, dockBoxes,
    textRatio: Math.min(...texts.map(item => ratio(rgba(getComputedStyle(item).color), background))),
    button: button ? {box: box(button), border: ratio(rgba(getComputedStyle(button).borderTopColor), background),
                      label: ratio(rgba(getComputedStyle(button).color), background)} : null,
  };
}"""

USAGE = """root => {
  const host = document.querySelector(root + ' .persistent-session-weekly-usage');
  if (!host) return null;
  const box = element => {
    if (!element) return null;
    const r = element.getBoundingClientRect();
    return [r.left, r.top, r.right, r.bottom].map(value => Math.round(value * 10) / 10);
  };
  const labels = host.querySelector('.persistent-session-weekly-usage-row:not(.is-placeholder) .persistent-session-weekly-usage-labels');
  const parts = labels ? [...labels.children].filter(element => element.checkVisibility()).map(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return {text: element.textContent.trim(), box: box(range)};
  }) : [];
  const track = host.querySelector('.persistent-session-weekly-usage-row:not(.is-placeholder) .persistent-session-weekly-usage-track');
  const node = host.querySelector('button.persistent-session-weekly-usage-node');
  return {
    host: box(host), parts, track: box(track), fill: box(track?.querySelector('i')),
    trackColor: track ? getComputedStyle(track).backgroundColor : null,
    fillColor: track?.querySelector('i') ? getComputedStyle(track.querySelector('i')).backgroundColor : null,
    node: box(node), nodeText: box(node?.querySelector('span')), chevron: box(node?.querySelector('.persistent-session-weekly-usage-chevron')),
  };
}"""

LEDGER_ROWS = """() => [...document.querySelectorAll('[data-testid=ci-ledger] .v3-card-rail-row')].filter(row => {
  const r = row.getBoundingClientRect();
  return row.checkVisibility() && r.top >= 0 && r.bottom <= innerHeight;
}).slice(0, 8).map(row => {
  const box = element => {
    if (!element) return null;
    const r = element.getBoundingClientRect();
    return [r.left, r.top, r.right, r.bottom].map(value => Math.round(value * 10) / 10);
  };
  const info = element => {
    if (!element) return null;
    const r = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {text: element.textContent.trim(), box: box(element), height: r.height, sw: element.scrollWidth, cw: element.clientWidth,
            font: parseFloat(style.fontSize), line: parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.5,
            overflow: style.textOverflow, whiteSpace: style.whiteSpace, overflowX: style.overflowX,
            fontVariantNumeric: style.fontVariantNumeric, title: element.getAttribute('title')};
  };
  const avatar = row.querySelector('.v3-card-rail-avatar');
  const shape = avatar?.firstElementChild;
  const avatarImg = avatar ? avatar.querySelector('img') : null;
  const heading = row.querySelector('.v3-card-rail-heading');
  const timeWrap = row.querySelector('.v3-card-rail-time');
  const timeEl = timeWrap ? timeWrap.querySelector('time') : null;
  const meta = row.querySelector('.v3-card-rail-meta');
  const chipsWrap = meta ? meta.querySelector('.v3-card-rail-chips') : null;
  const progressEl = row.querySelector('.v3-card-rail-progress');
  const chips = [...row.querySelectorAll('.v3-card-rail-meta .v3-card-rail-chip')];
  const doingDots = [...row.querySelectorAll('.v3-card-progress-dot--doing')].map(dot => {
    const style = getComputedStyle(dot);
    return {box: box(dot), background: style.backgroundColor, boxShadow: style.boxShadow, animationName: style.animationName};
  });
  const timeStyle = timeWrap ? getComputedStyle(timeWrap) : null;
  const timeInnerStyle = timeEl ? getComputedStyle(timeEl) : null;
  return {
    id: row.dataset.cardId ?? null,
    row: box(row),
    avatar: avatar ? {
      visible: avatar.checkVisibility(), box: box(avatar), child: shape ? box(shape) : null,
      childTag: shape ? shape.tagName : null,
      img: avatarImg ? {box: box(avatarImg), complete: avatarImg.complete, naturalWidth: avatarImg.naturalWidth, naturalHeight: avatarImg.naturalHeight} : null,
    } : null,
    heading: info(heading),
    time: timeWrap ? {
      box: box(timeWrap),
      inHeading: Boolean(heading && heading.contains(timeWrap)),
      inMeta: Boolean(meta && meta.contains(timeWrap)),
      whiteSpace: timeStyle.whiteSpace,
      fontVariantNumeric: timeStyle.fontVariantNumeric,
      font: parseFloat(timeStyle.fontSize),
      inner: timeEl ? {
        box: box(timeEl),
        text: timeEl.textContent.trim(),
        whiteSpace: timeInnerStyle.whiteSpace,
        fontVariantNumeric: timeInnerStyle.fontVariantNumeric,
        rects: [...timeEl.getClientRects()].length,
      } : null,
    } : null,
    meta: info(meta),
    chipsWrap: box(chipsWrap),
    chips: chips.map(chip => {
      const style = getComputedStyle(chip);
      const paddingInline = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
      const canvas = document.createElement('canvas');
      const measureCtx = canvas.getContext('2d');
      if (measureCtx) measureCtx.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const first4 = measureCtx ? measureCtx.measureText(chip.textContent.trim().slice(0, 4)).width : 0;
      return {
        text: chip.textContent.trim(), title: chip.getAttribute('title'), cls: String(chip.className),
        box: box(chip), sw: chip.scrollWidth, cw: chip.clientWidth, font: parseFloat(style.fontSize),
        content: Math.max(0, chip.clientWidth - paddingInline), first4, paddingInline, display: style.display,
        overflow: style.textOverflow, whiteSpace: style.whiteSpace, overflowX: style.overflowX,
        visible: chip.checkVisibility({visibilityProperty: true}),
      };
    }),
    progress: progressEl ? {box: box(progressEl), text: progressEl.textContent.trim()} : null,
    number: info(row.querySelector('.v3-card-rail-number')),
    status: info(row.querySelector('.v3-card-rail-heading .mark')),
    title: info(row.querySelector('.v3-card-rail-title')),
    now: info(row.querySelector('.v3-card-rail-now')),
    doingDots,
  };
})"""

def frame(page):
    return page.evaluate(FRAME)


def inside(inner, outer, tolerance=1):
    return (inner[0] >= outer[0] - tolerance and inner[2] <= outer[2] + tolerance
            and inner[1] >= outer[1] - tolerance and inner[3] <= outer[3] + tolerance)


def where_of(ctx, tag=""):
    return f"{ctx['name']}-{ctx['width']}-{ctx['theme']}{tag}"


def assert_strip(page, ctx, seen=None):
    seen = seen or frame(page)
    where = where_of(ctx)
    strip = seen["strip"]
    assert strip and seen["buttons"], (where, "R2 도구 띠 없음", seen)
    for item in seen["buttons"]:
        assert item["box"][0] >= strip[0] - 0.5 and item["box"][2] <= strip[2] + 0.5, (where, "R2 띠 밖 단추", item, strip)
    if seen["dot"]:
        toggle, dot = seen["toggle"], seen["dot"]
        assert inside(dot, toggle, 0.5) and dot[2] >= toggle[2] - 10 and dot[1] <= toggle[1] + 10, (where, "R2 안 읽음 점 자리", dot, toggle)
    assert seen["nameCount"] == 0, (where, "R2 도구 띠 PAS 이름 남음", seen["nameCount"])
    for key in ("ledger", "right", "notice", "dock"):
        if seen[key]:
            assert not overlap(strip, seen[key], 0), (where, "R3 띠와 칸 겹침", key, strip, seen[key])
    return seen


def assert_head(page, ctx, close):
    seen = frame(page)
    where = where_of(ctx)
    assert len(seen["heads"]) == 1, (where, "R11 머리 수", seen["heads"])
    assert seen["closes"] == [close], (where, "R11 머리의 닫기", seen["closes"])
    return seen


def assert_workspace(page, ctx, chat=False):
    seen = frame(page)
    ws = page.evaluate(WORKSPACE)
    where = where_of(ctx)
    right = seen["right"]
    assert ws and right, (where, "R1 작업대 없음", ws, right)
    for key in ("host", "pair"):
        assert inside(ws[key], right), (where, "R1 작업대가 칸 밖", key, ws[key], right)
    for key, (scroll, client) in ws["scroll"].items():
        assert scroll <= client + 1, (where, "R1 가로 넘침", key, scroll, client)
    assert ws["title"] is not None and ws["title"] >= right[0] + 8, (where, "R1 카드 제목 시작", ws["title"], right)
    if chat:
        assert ws["chat"], (where, "R1 대화 칸 없음", ws)
    if ws["chat"]:
        assert inside(ws["chat"], right), (where, "R1 대화 칸이 칸 밖", ws["chat"], right)
    if ws["drawer"]:
        assert inside(ws["drawer"], right), (where, "R1 서랍이 칸 밖", ws["drawer"], right)
    return ws


def assert_note(page, ctx, tag=""):
    note_seen = page.evaluate(NOTE)
    seen = frame(page)
    where = where_of(ctx, tag)
    assert note_seen, (where, "R5 안내 없음")
    assert note_seen["background"][3] == 1, (where, "R5 안내 판이 비침", note_seen)
    assert note_seen["textRatio"] >= 4.5, (where, "R5 글자 대비", note_seen)
    boxes = [note_seen["box"]]
    if note_seen["button"]:
        assert note_seen["button"]["border"] >= 3 and note_seen["button"]["label"] >= 4.5, (where, "R5 단추 대비", note_seen)
        boxes.append(note_seen["button"]["box"])
    dock_boxes = note_seen.pop("dockBoxes")
    for rect in boxes:
        for key in ("ledger", "right", "strip"):
            if seen[key]:
                assert not overlap(rect, seen[key], 0), (where, "R5 안내와 칸 겹침", key, rect, seen[key])
        for dock_box in dock_boxes:
            assert not overlap(rect, dock_box, 0), (where, "R5 안내와 칸 겹침", "dock", rect, dock_box)
    return note_seen


def assert_corner(page, ctx, visible):
    seen = frame(page)
    where = where_of(ctx)
    if not visible:
        assert seen["corner"] is None and seen["dial"] is None, (where, "R10 칸이 열렸는데 계기판 틀이 보임", seen["corner"])
        return seen
    corner, dial, legend = seen["corner"], seen["dial"], seen["legend"]
    assert corner and dial and legend, (where, "R10 계기판 틀", corner, dial, legend)
    assert inside(dial, corner) and inside(legend, corner), (where, "R10 계기판과 범례가 틀 밖", corner, dial, legend)
    assert abs(dial[0] - legend[0]) <= 1, (where, "R10 왼쪽 시작선", dial, legend)
    assert seen["amber"] in (seen["dialImage"] or ""), (where, "R10 막대 색", seen["dialImage"], seen["amber"])
    return seen


def assert_usage(page, ctx, root):
    usage = page.evaluate(USAGE, root)
    where = where_of(ctx, f" {root}")
    assert usage and len(usage["parts"]) >= 3, (where, "R4 사용량 묶음", usage)
    for left, right in zip(usage["parts"], usage["parts"][1:]):
        assert right["box"][0] - left["box"][2] >= 3, (where, "R4 이름, 남은 날, 퍼센트 사이 간격", left, right)
    track, fill = usage["track"], usage["fill"]
    assert track and track[3] - track[1] >= 2 and fill and fill[2] - fill[0] > 0, (where, "R4 막대", track, fill)
    assert usage["fillColor"] != usage["trackColor"], (where, "R4 막대 색", usage)
    text, chevron = usage["nodeText"], usage["chevron"]
    assert text and chevron and abs((text[1] + text[3]) / 2 - (chevron[1] + chevron[3]) / 2) <= 4 and chevron[0] >= text[2], (where, "R4 꺾쇠 줄", text, chevron)
    return usage


def wait_ledger_images(page):
    page.wait_for_function("""() => {
      const images = [...document.querySelectorAll('[data-testid=ci-ledger] .v3-card-rail-avatar img')];
      if (!images.length) return false;
      return images.every(image => image.complete && image.naturalWidth > 0);
    }""", timeout=30000)


def assert_doing_animation(page, where):
    dot = f'{LEDGER} .v3-card-progress-dot--doing'
    expect(page.locator(dot).first).to_be_visible(timeout=10000)
    try:
        page.emulate_media(reduced_motion="no-preference")
        page.wait_for_timeout(120)
        style = page.locator(dot).first.evaluate("""el => {
          const s = getComputedStyle(el);
          return {animationName: s.animationName, animationDuration: s.animationDuration, boxShadow: s.boxShadow};
        }""")
        assert "v3-card-progress-dot-pulse" in style["animationName"], (where, "R12 진행 점 맥동 애니메이션", style)
        assert style["animationDuration"] == "1.8s", (where, "R12 진행 점 맥동 길이", style)
        assert style["boxShadow"] != "none", (where, "R12 진행 점 발광", style)
    finally:
        page.emulate_media(reduced_motion="reduce")
        page.wait_for_timeout(120)
    reduced = page.locator(dot).first.evaluate("""el => {
      const s = getComputedStyle(el);
      return {animationName: s.animationName, boxShadow: s.boxShadow, background: s.backgroundColor};
    }""")
    assert reduced["animationName"] == "none", (where, "R12 줄인 움직임에서 진행 점 애니메이션 꺼짐", reduced)
    assert reduced["boxShadow"] != "none" and "rgb" in reduced["boxShadow"], (where, "R12 줄인 움직임에서도 정적 발광", reduced)
    assert reduced["background"] not in ("rgba(0, 0, 0, 0)", "transparent"), (where, "R12 진행 점 밝음", reduced)


def assert_rows(page, ctx):
    wait_ledger_images(page)
    rows = page.evaluate(LEDGER_ROWS)
    where = where_of(ctx)
    assert rows, (where, "R12 장부 행 없음")
    doing_rows = [row for row in rows if row.get("doingDots")]
    assert doing_rows and sum(len(row["doingDots"]) for row in doing_rows) >= 1, (
        where, "R12 진행 점 없음(doing 확인 항목)", [(row["id"], row["doingDots"]) for row in rows],
    )
    for row in rows:
        avatar = row["avatar"]
        assert avatar and avatar["visible"] and inside(avatar["box"], row["row"]), (where, "R12 아바타", row)
        avatar_width = avatar["box"][2] - avatar["box"][0]
        avatar_height = avatar["box"][3] - avatar["box"][1]
        assert 48 - 0.5 <= avatar_width <= 52.5 and 48 - 0.5 <= avatar_height <= 52.5, (where, "R12 아바타 크기", avatar)
        assert avatar["child"] and inside(avatar["child"], avatar["box"], tolerance=1.5), (where, "R12 아바타 내용 틀 밖", avatar)
        child_width = avatar["child"][2] - avatar["child"][0]
        child_height = avatar["child"][3] - avatar["child"][1]
        assert abs(child_width - avatar_width) <= 1.5 and abs(child_height - avatar_height) <= 1.5, (where, "R12 아바타 내용 크기", avatar)
        image = avatar["img"]
        assert image, (where, "R12 포트레이트 그림 없음", avatar)
        assert image["complete"] and image["naturalWidth"] > 0 and image["naturalHeight"] > 0, (where, "R12 포트레이트 그림 미로드", image)
        assert inside(image["box"], avatar["box"], tolerance=1.5), (where, "R12 포트레이트 그림이 틀 밖", avatar)
        assert abs(image["box"][2] - image["box"][0] - avatar_width) <= 1.5, (where, "R12 포트레이트 그림 폭", image)
        assert abs(image["box"][3] - image["box"][1] - avatar_height) <= 1.5, (where, "R12 포트레이트 그림 높이", image)
        assert row["heading"], (where, "R12 머리 줄 없음", row)
        time = row["time"]
        assert time and time["inner"], (where, "R12 상대 시각 없음", row)
        assert time["inHeading"] and not time["inMeta"], (where, "R12 상대 시각이 1줄 끝이 아님", row)
        assert time["whiteSpace"] == "nowrap" and time["inner"]["whiteSpace"] == "nowrap", (where, "R12 상대 시각 줄바꿈", time)
        assert "tabular-nums" in (time["fontVariantNumeric"] or "") and "tabular-nums" in (time["inner"]["fontVariantNumeric"] or ""), (where, "R12 상대 시각 숫자 정렬", time)
        assert time["font"] >= 13, (where, "R12 상대 시각 글자 크기", time)
        assert time["inner"]["rects"] == 1 and time["inner"]["text"], (where, "R12 상대 시각 줄 수", time)
        assert inside(time["box"], row["heading"]["box"], tolerance=1.5), (where, "R12 상대 시각이 머리 줄 밖", row)
        heading_box = row["heading"]["box"]
        assert abs(heading_box[2] - time["box"][2]) <= 2, (where, "R12 상대 시각이 머리 줄 오른쪽 끝이 아님", row)
        assert time["box"][0] >= heading_box[0] + (heading_box[2] - heading_box[0]) / 2 - 1, (where, "R12 상대 시각이 가운데 정렬", row)
        for key in ("number", "status", "title", "now"):
            part = row[key]
            if key == "number" and part is None:
                continue
            assert part, (where, f"R12 {key} 없음", row)
            assert inside(part["box"], row["row"]), (where, f"R12 {key}가 행 밖", row)
            assert part["font"] >= 13, (where, f"R12 {key} 글자 크기", row)
        for key in ("title", "now"):
            part = row[key]
            assert part["overflow"] == "ellipsis" and part["whiteSpace"] == "nowrap", (where, f"R12 {key} 넘침 처리", row)
            assert part["height"] <= part["line"] * 1.6, (where, f"R12 {key} 줄 높이", row)
        meta = row["meta"]
        assert meta and inside(meta["box"], row["row"]), (where, "R12 메타 줄 없음", row)
        assert 16 <= meta["height"] <= 22.5, (where, "R12 메타 줄 한 줄 높이", row["id"], meta)
        assert row["now"]["box"][3] <= meta["box"][1] + 1, (where, "R12 지금 줄과 메타 줄 겹침", row)
        chips = row["chips"]
        assert chips, (where, "R12 노드·모델 칩 없음", row)
        assert row["chipsWrap"] and inside(row["chipsWrap"], meta["box"], tolerance=1.5), (where, "R12 칩 묶음이 메타 줄 밖", row)
        assert 16 <= row["chipsWrap"][3] - row["chipsWrap"][1] <= 22.5, (where, "R12 칩 묶음 한 줄 높이", row["id"], row["chipsWrap"])
        progress = row.get("progress")
        if progress:
            assert inside(progress["box"], row["row"], tolerance=1.5), (where, "R12 진행 요약이 행 밖", row["id"], progress)
            assert inside(progress["box"], meta["box"], tolerance=1.5), (where, "R12 진행 요약이 메타 줄 밖", row["id"], progress, meta)
            assert abs(progress["box"][2] - time["box"][2]) <= 2, (where, "R12 확인 요약 오른쪽 끝선", row["id"], progress, time)
        for kind in ("node", "model"):
            chip = next((item_chip for item_chip in chips if f"v3-card-rail-chip--{kind}" in item_chip["cls"].split()), None)
            assert chip, (where, f"R12 {kind} 칩 없음", row)
            assert chip["visible"] and chip["text"], (where, "R12 칩 표시", chip)
            assert chip["display"] != "none", (where, f"R12 {kind} 칩 숨김", chip)
            if progress:
                assert chip["first4"] > 0 and chip["first4"] <= chip["content"] + 0.5, (where, "R12 칩 4글자 보임", row["id"], kind, chip)
            else:
                assert chip["sw"] <= chip["cw"] + 1, (where, "R12 칩 안 잘림", row["id"], kind, chip)
        for chip in chips:
            is_folder = "v3-card-rail-chip--folder" in chip["cls"].split()
            if not chip["visible"]:
                assert is_folder and chip["display"] == "none", (where, "R12 칩 표시", chip)
                continue
            assert chip["text"], (where, "R12 칩 표시", chip)
            assert chip["title"] == chip["text"], (where, "R12 칩 제목", chip)
            assert chip["font"] >= 13, (where, "R12 칩 글자 크기", chip)
            assert chip["whiteSpace"] == "nowrap" and chip["overflow"] == "ellipsis", (where, "R12 칩 말줄임", chip)
            assert chip["overflowX"] in ("hidden", "clip"), (where, "R12 칩 넘침 처리", chip)
            assert inside(chip["box"], row["row"], tolerance=1.5), (where, "R12 칩이 행 밖", chip)
            assert inside(chip["box"], meta["box"], tolerance=1.5), (where, "R12 칩이 메타 줄 밖", chip)
            if is_folder:
                assert chip["box"][2] - chip["box"][0] >= 2 * chip["font"] - 0.5, (where, "R12 폴더 칩 2글자 폭", chip)
        for dot in row.get("doingDots", []):
            assert dot["box"][2] - dot["box"][0] >= 7.5 and dot["box"][3] - dot["box"][1] >= 7.5, (where, "R12 진행 점 크기", dot)
            assert dot["background"] not in ("rgba(0, 0, 0, 0)", "transparent"), (where, "R12 진행 점 바탕", dot)
            assert dot["boxShadow"] != "none" and "rgb" in dot["boxShadow"], (where, "R12 진행 점 발광", dot)
            assert dot["animationName"] == "none", (where, "R12 줄인 움직임에서 진행 점 애니메이션", dot)
        heading = [row[key] for key in ("number", "status", "title") if row[key]]
        for left, right in zip(heading, heading[1:]):
            assert right["box"][0] >= left["box"][2] - 1, (where, "R12 머리 항목 겹침", left, right)
    assert_doing_animation(page, where)
    return rows

def card_stars(page):
    return page.locator('.constellation-hud .lbl:not([data-pas])[aria-label^="#"]').count()


def legend_total(page, scope=LEGEND):
    return sum(int(text) for text in page.locator(f"{scope} li b").all_inner_texts())


def assert_stars(page, ctx):
    stars, total = card_stars(page), legend_total(page)
    assert stars and stars == total, (where_of(ctx), "R7 범례 합계와 별 수", total, stars)
    return stars


def right_box(page):
    open_panel(page)
    box = frame(page)["right"]
    page.get_by_test_id("ci-inspector-toggle").click()
    expect(page.locator(INSPECTOR)).to_have_count(0, timeout=30000)
    return box


def assert_notice_frame(page, ctx, expected):
    seen = frame(page)
    where = where_of(ctx)
    assert same_box(seen["notice"], expected), (where, "R6 틀 상자와 칸 상자", seen["notice"], expected)
    assert seen["noticeFrame"] and inside(seen["noticeFrame"], expected), (where, "R6 틀 내용", seen["noticeFrame"], expected)
    assert seen["corner"] is None and seen["dial"] is None, (where, "R6 틀이 선 동안 계기판 틀이 보임", seen["corner"])
    for key in ("strip", "dock"):
        assert not overlap(seen[key], expected, 0), (where, "R6 틀과 겹침", key, seen[key], expected)
    return seen


def expand_group(page, key):
    head = page.locator(f'[data-testid="ci-ledger"] .v3-card-rail-group[data-rail-group="{key}"] .v3-card-rail-group-head')
    if head.count() and head.first.get_attribute("aria-expanded") == "false":
        head.first.click()
        page.wait_for_timeout(200)


def card_row(page, card_id):
    selector = f'[data-testid="ci-ledger"] .v3-card-rail-row[data-card-id="{card_id}"]'
    row = page.locator(selector)
    if row.count():
        row.first.scroll_into_view_if_needed()
        return row.first
    keys = page.evaluate("""() => [...document.querySelectorAll('[data-testid=ci-ledger] .v3-card-rail-group-head[aria-expanded=false]')]
      .map(head => head.closest('[data-rail-group]')?.dataset.railGroup).filter(Boolean)""")
    for key in keys:
        expand_group(page, key)
        if row.count():
            row.first.scroll_into_view_if_needed()
            return row.first
    debug = page.evaluate("""() => ({
      rows: [...document.querySelectorAll('[data-testid=ci-ledger] .v3-card-rail-row')].map(e => e.dataset.cardId).slice(0, 40),
      groups: [...document.querySelectorAll('[data-testid=ci-ledger] .v3-card-rail-group')].map(e => [e.dataset.railGroup, e.querySelector('.v3-card-rail-group-count')?.textContent]),
      rail: !!document.querySelector('[data-testid=ci-ledger] [data-testid=v3-card-rail]'),
    })""")
    raise AssertionError(f"카드 목록에서 행을 찾지 못했습니다: {card_id} {debug}")


def search_pick(page, query, result_testid):
    input_el = page.get_by_test_id("ci-search-input")
    input_el.click()
    input_el.fill(query)
    chosen = page.get_by_test_id(result_testid)
    expect(chosen).to_be_attached(timeout=30000)
    chosen.click()
    expect(page.locator(SEARCH_RESULTS)).to_have_count(0, timeout=30000)


def pick_session(page, session_id, query):
    search_pick(page, query, f"ci-search-result-{session_id}")


def reopen_card(page, card_id):
    if page.locator(".ci-left.is-collapsed").count():
        page.locator(".ci-left-toggle").click()
        page.wait_for_timeout(200)
    card_row(page, card_id).click()


def reopen_session(page, session_id, query):
    if page.locator(".ci-left.is-collapsed").count():
        page.locator(".ci-left-toggle").click()
        page.wait_for_timeout(200)
    pick_session(page, session_id, query)


def select_pas(page):
    point = page.evaluate("""() => {
      const left = document.querySelector('[data-testid=ci-ledger]').getBoundingClientRect();
      const pane = document.querySelector('[data-testid=ci-inspector]');
      const right = pane ? pane.getBoundingClientRect() : null;
      const edge = right && right.width > 0 ? right.left : innerWidth;
      return {x: (left.right + edge) / 2, y: innerHeight / 2};
    }""")
    page.mouse.click(point["x"], point["y"])


def open_panel(page):
    if page.locator(INSPECTOR).count() == 0:
        select_pas(page)
        expect(page.locator(INSPECTOR)).to_be_visible(timeout=30000)


def star_label(page, number=None):
    return page.locator(f'{LABEL}:not([inert])[aria-label^="{number or TARGET_NO} "]')


def select_star(page, number=None):
    star_label(page, number).click()
    expect(page.locator(CARD_DETAIL)).to_be_visible(timeout=60000)


def overview(page, ctx):
    fake = IndexFake()
    open_index(page, ctx, fake)
    seen = assert_layout(page, ctx)
    expect(page.locator(LEDGER)).to_be_visible()
    expect(page.locator(INSPECTOR)).to_have_count(0)
    expect(page.locator(DOCK)).to_be_visible()
    expect(page.locator(TOOLSTRIP)).to_be_visible()
    expect(page.locator(SEARCH)).to_be_visible()
    expect(page.locator(LEGEND)).to_be_visible()
    expect(page.locator(DIAL)).to_be_visible()
    rows = page.locator('[data-testid="ci-ledger"] .v3-card-rail-row')
    expect(rows.first).to_be_visible(timeout=60000)
    assert rows.count() > 0
    expect(page.locator('[data-testid="ci-ledger"] [data-testid^="v3-session-row-"]')).to_have_count(0)
    assert_skin(page, ".ci-left .v3-card-rail-group > h3", side="bottom")
    assert_skin(page, '[data-testid="ci-pas-dock"] [data-slot="chat-input-composer"]', background="var(--cst-chrome)")
    if ctx["width"] >= 1100:
        expect(page.get_by_test_id("ci-resizer-left")).to_be_visible()
    else:
        expect(page.get_by_test_id("ci-resizer-left")).to_be_hidden()
    expect(page.get_by_test_id("ci-resizer-right")).to_have_count(0)
    assert_strip(page, ctx)
    assert_corner(page, ctx, True)
    usage = assert_usage(page, ctx, ".constellation-index")
    rows = assert_rows(page, ctx)
    stars = assert_stars(page, ctx)
    dock = page.evaluate("""() => {
      const name = document.querySelector('.ci-dock-name');
      const head = document.querySelector('.ci-dock-head');
      const style = name ? getComputedStyle(name) : null;
      return name ? {rect: name.getBoundingClientRect().toJSON(), height: style.height, display: style.display, cap: getComputedStyle(document.querySelector('[data-testid=constellation-index]')).getPropertyValue('--cst-index-cap')} : null;
    }""")
    note(ctx, obstacles=seen["obstacles"], labels=len(seen["labels"]), sessions=len(fake.session_rows), dock=dock,
         stars=stars, usage=usage, rows=rows[:2])


def card_selected(page, ctx):
    fake = IndexFake()
    open_index(page, ctx, fake)
    select_star(page)
    detail = page.locator(CARD_DETAIL)
    expect(detail).to_be_visible(timeout=60000)
    assert detail.get_attribute("data-card") == TARGET_CARD, detail.get_attribute("data-card")
    expect(page.locator('.constellation-hud .lbl.is-sel')).to_have_count(1)
    assert TARGET_CARD in fake.detail_reads, fake.detail_reads
    assert_skin(page, f"{INSPECTOR}")
    assert_skin(page, f"{CARD_DETAIL} .v3-detail-pane", border=None)
    assert_layout(page, ctx)
    page.wait_for_timeout(700)
    workspace_seen = assert_workspace(page, ctx)
    assert_head(page, ctx, "카드 닫기")
    assert_strip(page, ctx)
    assert_corner(page, ctx, False)
    page.keyboard.press("Escape")
    expect(page.locator(CARD_DETAIL)).to_have_count(0, timeout=30000)
    expect(page.locator(INSPECTOR)).to_have_count(0, timeout=30000)
    assert page.get_by_test_id("ci-inspector-toggle").is_disabled()
    focus = page.evaluate("() => ({tag: document.activeElement?.tagName, cls: document.activeElement?.className || ''})")
    assert "lbl" in focus["cls"] or "constellation-canvas" in focus["cls"], f"Esc 뒤 초점: {focus}"
    select_star(page)
    page.wait_for_timeout(700)
    note(ctx, detail_reads=fake.detail_reads, focus=focus, workspace=workspace_seen)


def card_session(page, ctx):
    open_index(page, ctx, IndexFake())
    pick_session(page, CARD_SESSION, TARGET_TITLE)
    detail = page.locator(CARD_DETAIL)
    expect(detail).to_be_visible(timeout=60000)
    assert detail.get_attribute("data-initial") == CARD_SESSION, detail.get_attribute("data-initial")
    assert detail.get_attribute("data-card") == TARGET_CARD, detail.get_attribute("data-card")
    assert_layout(page, ctx)
    page.wait_for_timeout(700)
    workspace_seen = assert_workspace(page, ctx, chat=True)
    assert_head(page, ctx, "채팅 닫기")
    assert_strip(page, ctx)
    page.keyboard.press("Escape")
    expect(detail).to_be_visible(timeout=30000)
    page.keyboard.press("Escape")
    expect(detail).to_have_count(0, timeout=30000)
    expect(page.locator(INSPECTOR)).to_have_count(0, timeout=30000)
    reopen_session(page, CARD_SESSION, TARGET_TITLE)
    expect(detail).to_be_visible(timeout=60000)
    page.wait_for_timeout(700)
    note(ctx, title=TARGET_TITLE, esc="대화 칸, 카드 상세", workspace=workspace_seen)


def plain_session(page, ctx):
    open_index(page, ctx, IndexFake())
    pick_session(page, PLAIN_SESSION, PLAIN_NAME)
    chat = page.locator(SESSION_CHAT)
    expect(chat).to_be_visible(timeout=60000)
    expect(chat).to_contain_text(f"{PLAIN_SESSION} 작업을 마쳤습니다.", timeout=60000)
    expect(page.locator(INSPECTOR)).to_contain_text(PLAIN_NAME, timeout=60000)
    expect(page.locator('.constellation-hud .lbl.is-sel')).to_have_count(0)
    assert_skin(page, f"{INSPECTOR}")
    assert_skin(page, f"{SESSION_CHAT}", border=None)
    page.wait_for_timeout(1200)
    assert_layout(page, ctx)
    assert_head(page, ctx, "오른쪽 칸 열기와 닫기")
    assert_strip(page, ctx)
    page.keyboard.press("Escape")
    expect(page.locator(SESSION_CHAT)).to_have_count(0, timeout=30000)
    expect(page.locator(INSPECTOR)).to_have_count(0, timeout=30000)
    active = page.evaluate("() => ({tag: document.activeElement?.tagName, cls: document.activeElement?.className, testid: document.activeElement?.dataset?.testid})")
    assert page.evaluate("() => document.activeElement?.classList.contains('constellation-canvas')"), f"Esc 뒤 초점이 캔버스가 아님: {active}"
    reopen_session(page, PLAIN_SESSION, PLAIN_NAME)
    expect(chat).to_contain_text(f"{PLAIN_SESSION} 작업을 마쳤습니다.", timeout=60000)
    page.mouse.move(4, 4)
    expect(page.locator(HOVER_TIP)).to_have_count(0, timeout=30000)
    note(ctx, title=PLAIN_NAME)


def pas_selected(page, ctx):
    open_index(page, ctx, IndexFake())
    select_pas(page)
    detail = page.locator(PAS_DETAIL)
    expect(detail).to_be_visible(timeout=60000)
    expect(detail).to_contain_text(PAS_ONE_NAME)
    expect(page.locator('[data-testid="ci-task-list"]')).to_have_count(0)
    page.wait_for_timeout(1200)
    assert_layout(page, ctx)
    pas_seen = assert_pas_detail(page, ctx)
    assert_head(page, ctx, "오른쪽 칸 열기와 닫기")
    assert_corner(page, ctx, False)
    page.keyboard.press("Escape")
    expect(page.locator(PAS_DETAIL)).to_have_count(0, timeout=30000)
    expect(page.locator(INSPECTOR)).to_have_count(0, timeout=30000)
    focus = page.evaluate("() => ({pas: document.activeElement?.hasAttribute?.('data-pas') ?? false, tag: document.activeElement?.tagName ?? null})")
    select_pas(page)
    expect(detail).to_be_visible(timeout=60000)
    note(ctx, pas=PAS_ONE_NAME, focus=focus, detail=pas_seen)


def assert_pas_detail(page, ctx, connected=True):
    where = where_of(ctx)
    head = page.locator(".ci-pas-head")
    for text in ("PAS", "영구 세션", "KST"):
        expect(head).to_contain_text(text)
    detail = page.locator(PAS_DETAIL)
    expect(detail.locator(".ci-pas-title")).to_have_text(PAS_ONE_NAME)
    expect(detail.locator("p").first).to_contain_text(" / ")
    expect(detail).to_contain_text("연결 노드 1")
    node_item = detail.locator(".ci-pas-nodes li").first
    expect(node_item).to_have_attribute("data-connected", "true" if connected else "false")
    expect(node_item).to_contain_text("연결됨" if connected else "연결 끊김")
    stars = card_stars(page)
    cards = detail.get_by_test_id("ci-pas-cards")
    expect(cards).to_have_attribute("data-count", str(stars))
    expect(cards).to_contain_text(f"카드 {stars}장")
    assert legend_total(page, f"{PAS_DETAIL} .ci-legend") == stars, (where, "R7 P 상세 범례 합계", stars)
    fit = detail.evaluate("e => ({sh: e.scrollHeight, ch: e.clientHeight, last: e.lastElementChild.getBoundingClientRect().bottom, bottom: e.getBoundingClientRect().bottom})")
    assert fit["sh"] <= fit["ch"] + 1 and fit["last"] <= fit["bottom"] + 1, (where, "R9 P 상세가 다 보이지 않음", fit)
    return {"stars": stars, "fit": fit, "node": node_item.inner_text()}


def hover_card(page, ctx):
    open_index(page, ctx, IndexFake())
    label = star_label(page)
    label.hover()
    tip = page.locator(HOVER_TIP)
    expect(tip).to_be_visible(timeout=30000)
    expect(tip).to_contain_text(TARGET_TITLE)
    box = tip.bounding_box()
    assert box and box["x"] >= 0 and box["y"] >= 0 and box["x"] + box["width"] <= ctx["width"] + 1, box
    text = tip.inner_text()[:40]
    page.mouse.move(4, 4)
    expect(tip).to_have_count(0, timeout=30000)
    label.hover()
    expect(tip).to_be_visible(timeout=30000)
    note(ctx, text=text)


def hover_session(page, ctx):
    open_index(page, ctx, IndexFake())
    select_star(page)
    expect(page.locator(CARD_DETAIL)).to_be_visible(timeout=60000)
    page.wait_for_timeout(2200)
    tip = page.locator(HOVER_TIP)
    spot = None
    for _ in range(12):
        spot = page.evaluate("""() => {
          const right = document.querySelector('[data-testid=ci-inspector]')?.getBoundingClientRect();
          const labels = [...document.querySelectorAll('.constellation-hud .lbl.orb')]
            .filter(element => !element.hidden && element.checkVisibility());
          const pick = labels.map(element => {
            const rect = element.getBoundingClientRect();
            return {x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, width: rect.width, height: rect.height};
          }).find(point => point.width > 0 && point.height > 0 && (!right || point.x < right.left - 24));
          return pick ?? null;
        }""")
        if spot:
            page.mouse.move(spot["x"], spot["y"])
            page.wait_for_timeout(250)
            if tip.count():
                break
        page.wait_for_timeout(250)
    if not tip.count():
        debug = page.evaluate("""() => {
          const orbs = [...document.querySelectorAll('.constellation-hud .lbl.orb')].filter(element => !element.hidden && element.checkVisibility());
          const last = orbs.at(-1);
          return {
            orbs: orbs.length,
            sample: last ? last.getBoundingClientRect().toJSON() : null,
            pointer: last ? getComputedStyle(last).pointerEvents : null,
            opacity: last ? getComputedStyle(last).opacity : null,
            at: document.elementFromPoint(innerWidth / 3, innerHeight / 2)?.outerHTML.slice(0, 120),
            hover: !!document.querySelector('[data-testid=ci-hover-tip]'),
          };
        }""")
        raise AssertionError(f"세션 꼬리표 호버 팁이 뜨지 않음: {debug} spot={spot}")
    page.wait_for_timeout(500)
    assert_layout(page, ctx)
    note(ctx, text=tip.inner_text()[:40], spot=spot)


def search_flow(page, ctx):
    open_index(page, ctx, IndexFake())
    input_el = page.get_by_test_id("ci-search-input")
    input_el.click()
    input_el.fill(TARGET_TITLE)
    results = page.locator(SEARCH_RESULTS)
    expect(results).to_be_visible(timeout=30000)
    chosen = page.get_by_test_id(f"ci-search-result-{CARD_SESSION}")
    expect(chosen).to_be_attached(timeout=30000)
    for _ in range(results.get_by_role("option").count()):
        if chosen.get_attribute("aria-selected") == "true":
            break
        input_el.press("ArrowDown")
    input_el.press("Enter")
    expect(results).to_have_count(0, timeout=30000)
    detail = page.locator(CARD_DETAIL)
    expect(detail).to_be_visible(timeout=60000)
    assert detail.get_attribute("data-initial") == CARD_SESSION, detail.get_attribute("data-initial")
    page.keyboard.press("Escape")
    page.keyboard.press("Escape")
    expect(page.locator(CARD_DETAIL)).to_have_count(0, timeout=30000)
    page.locator(CANVAS).focus()
    page.keyboard.press("/")
    page.wait_for_function("() => document.activeElement?.dataset.testid === 'ci-search-input'", timeout=30000)
    expect(results).to_be_visible(timeout=30000)
    assert_layout(page, ctx)
    expect(page.get_by_test_id(f"ci-search-result-card-{CANCELLED_CARD}")).to_have_count(0)
    legend_text = page.locator(LEGEND).inner_text()
    card_meta = page.get_by_test_id(f"ci-search-result-card-{TARGET_CARD}").locator("small").inner_text()
    state, sessions = card_meta.split(" · ")
    assert state and state in legend_text and re.fullmatch(r"세션 \d+.*", sessions), ("R8 카드 행", card_meta)
    session_meta = page.get_by_test_id(f"ci-search-result-{CARD_SESSION}").locator("small").inner_text()
    for part in (TARGET_NO, "새마음", "node-m", "Sonnet 4.5", "실행 중"):
        assert part in session_meta, ("R8 세션 행", part, session_meta)
    assert TARGET_TITLE not in session_meta, ("R8 세션 행에 카드 제목", session_meta)
    note(ctx, query=TARGET_TITLE, card=card_meta, session=session_meta)


def config_modal(page, ctx):
    open_index(page, ctx, IndexFake())
    trigger = page.get_by_test_id("ci-settings")
    trigger.click()
    dialog = page.locator('[data-slot="dialog-popup"]')
    expect(dialog).to_be_visible(timeout=60000)
    page.wait_for_function("() => !!document.activeElement?.closest('[data-slot=dialog-popup]')", timeout=30000)
    page.wait_for_timeout(500)
    background = dialog.evaluate("e => getComputedStyle(e).backgroundColor")
    assert luminance(background) < 90, ("설정창이 어둡지 않음", background)
    assert_skin(page, ".config-dialog", blur="none")
    page.keyboard.press("Escape")
    expect(dialog).to_have_count(0, timeout=30000)
    page.wait_for_function("() => document.activeElement?.dataset.testid === 'ci-settings'", timeout=30000)
    trigger.click()
    expect(dialog).to_be_visible(timeout=60000)
    page.wait_for_timeout(500)
    note(ctx, background=background)


def card_dialog(page, ctx):
    open_index(page, ctx, IndexFake())
    select_star(page)
    expect(page.locator(CARD_DETAIL)).to_be_visible(timeout=60000)
    trigger = page.locator("[data-chronicle-menu]").first
    expect(trigger).to_be_visible(timeout=30000)
    trigger.click()
    popup = page.locator(".v3-card-status-picker")
    expect(popup).to_be_visible(timeout=30000)
    assert_skin(page, ".v3-card-status-picker", blur="none")
    opened = page.evaluate("() => ({inPopup: !!document.activeElement?.closest('.v3-card-status-picker'), tag: document.activeElement?.tagName ?? null})")
    page.keyboard.press("Escape")
    expect(popup).to_have_count(0, timeout=30000)
    focus = page.evaluate("() => ({testid: document.activeElement?.dataset?.testid ?? null, tag: document.activeElement?.tagName ?? null})")
    trigger.click()
    expect(popup).to_be_visible(timeout=30000)
    page.wait_for_timeout(300)
    note(ctx, popup="카드 상태 고르기", opened=opened, focus=focus)


def config_other_tab(page, ctx):
    open_index(page, ctx, IndexFake())
    page.get_by_test_id("ci-settings").click()
    dialog = page.locator('[data-slot="dialog-popup"]')
    expect(dialog).to_be_visible(timeout=60000)
    tab = dialog.get_by_role("button", name="화면과 읽기").first
    expect(tab).to_be_visible(timeout=60000)
    tab.click()
    page.wait_for_timeout(800)
    assert_skin(page, ".config-dialog", blur="none")
    expect(dialog).to_contain_text("화면과 읽기")
    note(ctx, tab="화면과 읽기")


def config_after_board(page, ctx):
    open_index(page, ctx, IndexFake(), width=1440)
    page.get_by_test_id("ci-home").click()
    expect(page.get_by_test_id("v3-global-toolbar")).to_be_visible(timeout=120000)
    trigger = page.get_by_test_id("v3-global-toolbar").get_by_role("button", name="설정")
    trigger.click()
    dialog = page.locator('[data-slot="dialog-popup"]')
    expect(dialog).to_be_visible(timeout=60000)
    page.wait_for_timeout(500)
    style = dialog.evaluate("e => { const s = getComputedStyle(e); return {radius: s.borderTopLeftRadius, background: s.backgroundColor, blur: s.backdropFilter}; }")
    assert style["radius"] != "0px", style
    assert style["background"] != "rgb(12, 16, 14)", style
    assert page.evaluate("() => document.documentElement.getAttribute('data-design')") != "index"
    note(ctx, board=style)


def pas_picker(page, ctx):
    fake = IndexFake()
    open_index(page, ctx, fake)
    page.get_by_test_id("ci-pas-picker").click()
    popover = page.get_by_test_id("ci-pas-popover")
    expect(popover).to_be_visible(timeout=30000)
    assert_skin(page, '[data-testid="ci-pas-popover"]', blur="none")
    expect(popover).to_contain_text(PAS_ONE_NAME)
    expect(popover).to_contain_text(PAS_TWO_NAME)
    popover.locator(f'[data-pas-choice="{PAS_TWO}"] > *').click()
    expect(popover).to_have_count(0, timeout=30000)
    expect(page.locator(DOCK)).to_contain_text(PAS_TWO_NAME, timeout=30000)
    stored = page.evaluate("email => JSON.parse(localStorage.getItem('soulstream-pas-device:' + email)).lastSessionId", EMAIL)
    assert stored == PAS_TWO, stored
    page.get_by_test_id("ci-pas-picker").click()
    expect(popover).to_be_visible(timeout=30000)
    page.keyboard.press("Escape")
    expect(popover).to_have_count(0, timeout=30000)
    page.wait_for_function("() => document.activeElement?.dataset.testid === 'ci-pas-picker'", timeout=30000)
    assert_layout(page, ctx)
    page.get_by_test_id("ci-pas-picker").click()
    expect(popover).to_be_visible(timeout=30000)
    expect(popover.locator('[data-pas-choice]')).to_have_count(2)
    note(ctx, selected=PAS_TWO_NAME)


def files_pane(page, ctx):
    open_index(page, ctx, IndexFake())
    page.get_by_test_id("ci-files-toggle").click()
    expect(page.locator(FILES)).to_be_visible(timeout=60000)
    expect(page.locator('[data-testid="ci-task-list"]')).to_have_count(0)
    assert_layout(page, ctx)
    assert_head(page, ctx, "파일 닫기")
    opened = page.evaluate("() => ({testid: document.activeElement?.dataset?.testid ?? null, tag: document.activeElement?.tagName ?? null})")
    page.keyboard.press("Escape")
    expect(page.locator(FILES)).to_have_count(0, timeout=30000)
    expect(page.locator(INSPECTOR)).to_have_count(0, timeout=30000)
    page.wait_for_function("() => document.activeElement?.dataset.testid === 'ci-files-toggle'", timeout=30000)
    focus = page.evaluate("() => ({testid: document.activeElement?.dataset?.testid ?? null, tag: document.activeElement?.tagName ?? null})")
    page.get_by_test_id("ci-files-toggle").click()
    expect(page.locator(FILES)).to_be_visible(timeout=60000)
    note(ctx, files="open/close", opened=opened, focus=focus)


def session_menu(page, ctx):
    open_index(page, ctx, IndexFake())
    row = card_row(page, TARGET_CARD)
    row.focus()
    active = page.evaluate("() => document.activeElement?.dataset?.cardId ?? null")
    assert active == TARGET_CARD, active
    page.keyboard.press("Enter")
    expect(page.locator(CARD_DETAIL)).to_be_visible(timeout=30000)
    assert card_row(page, TARGET_CARD).get_attribute("aria-current") == "true"
    note(ctx, focus=active, card=TARGET_CARD, keyboard="Enter")


def mark_all(page, ctx):
    open_index(page, ctx, IndexFake())
    expect(page.get_by_test_id("ci-unread-dot")).to_have_count(0, timeout=30000)
    page.locator(".ci-left-toggle").click()
    expect(page.get_by_test_id("ci-unread-dot")).to_be_visible(timeout=30000)
    page.locator(".ci-left-toggle").click()
    expect(page.get_by_test_id("ci-unread-dot")).to_have_count(0, timeout=30000)
    page.locator('[data-testid="ci-ledger"] .ci-left-head button[aria-label="모두 읽음"]').click()
    expect(page.locator('[data-testid="ci-ledger"] .ci-left-head button[aria-label="모두 읽음"]')).to_have_count(0, timeout=30000)
    page.locator(".ci-left-toggle").click()
    expect(page.get_by_test_id("ci-unread-dot")).to_have_count(0, timeout=30000)
    note(ctx, unread="모두 읽음")


def pas_empty(page, ctx):
    fake = IndexFake()
    fake.pas_sessions = []
    open_index(page, ctx, fake)
    expect(page.locator('[data-testid="ci-pas-dock"].is-empty')).to_be_visible(timeout=60000)
    expect(page.get_by_test_id("persistent-empty-manual")).to_be_visible(timeout=30000)
    assert_layout(page, ctx)
    note(ctx, pas="빈 상태")


def node_offline(page, ctx):
    fake = IndexFake()
    fake.disconnect_node = True
    open_index(page, ctx, fake)
    disabled = page.locator(f'{DOCK} textarea:disabled')
    expect(disabled.first).to_be_visible(timeout=60000)
    assert_layout(page, ctx)
    select_pas(page)
    expect(page.locator(PAS_DETAIL)).to_be_visible(timeout=60000)
    page.wait_for_timeout(600)
    assert_pas_detail(page, ctx, connected=False)
    note(ctx, input="막힘")


def loading(page, ctx):
    fake = IndexFake()
    prepare_page(page, ctx, fake)
    held = []
    page.route("**/api/cards?includeCompleted=false*", lambda route: held.append(route))
    page.goto(f"{ctx['base_url']}{PATH}", wait_until="domcontentloaded", timeout=120000)
    expect(page.get_by_test_id("ci-loading")).to_be_visible(timeout=60000)
    expect(page.locator(DOCK)).to_be_visible()
    page.evaluate("() => document.fonts.ready")
    page.wait_for_timeout(500)
    seen = assert_note(page, ctx)
    expect(page.get_by_test_id("ci-loading")).to_be_visible()
    note(ctx, held=len(held), loading=seen)


def note_with_pane(page, ctx):
    closed = assert_note(page, ctx)
    pick_session(page, PLAIN_SESSION, PLAIN_NAME)
    expect(page.locator(INSPECTOR)).to_be_visible(timeout=30000)
    page.wait_for_timeout(500)
    opened = assert_note(page, ctx, " 칸 열림")
    assert_strip(page, ctx)
    page.keyboard.press("Escape")
    expect(page.locator(INSPECTOR)).to_have_count(0, timeout=30000)
    page.mouse.move(4, 4)
    page.wait_for_timeout(500)
    return closed, opened


def empty_cards(page, ctx):
    fake = IndexFake()
    fake.list_mode = "empty"
    open_index(page, ctx, fake, labels=False)
    note_el = page.locator(".ci-canvas-note")
    expect(note_el).to_be_visible(timeout=30000)
    expect(note_el).to_contain_text("열린 카드가 없습니다")
    expect(page.locator(LEDGER)).to_be_visible()
    expect(page.locator(DOCK)).to_be_visible()
    closed, opened = note_with_pane(page, ctx)
    assert_layout(page, ctx)
    note(ctx, text=note_el.inner_text(), closed=closed, opened=opened)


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
    page.wait_for_function("() => [...document.querySelectorAll('.constellation-hud .lbl')].some(el => !el.hidden)", timeout=60000)
    fake.list_fails = True
    page.reload(wait_until="domcontentloaded", timeout=120000)
    expect(alert).to_be_visible(timeout=60000)
    page.evaluate("() => document.fonts.ready")
    page.mouse.move(4, 4)
    page.wait_for_timeout(600)
    closed, opened = note_with_pane(page, ctx)
    expect(alert).to_be_visible()
    assert_layout(page, ctx)
    note(ctx, retry="ok", closed=closed, opened=opened)


def webgl_failure(page, ctx):
    fake = IndexFake()
    prepare_page(page, ctx, fake)
    page.add_init_script(WEBGL_FAIL)
    page.goto(f"{ctx['base_url']}{PATH}", wait_until="domcontentloaded", timeout=120000)
    failure = page.locator(FAILURE)
    failure.wait_for(state="visible", timeout=120000)
    expect(failure.get_by_role("button")).to_be_visible()
    expect(page.locator(LEDGER)).to_be_visible()
    expect(page.locator(DOCK)).to_be_visible()
    page.evaluate("() => document.fonts.ready")
    closed = assert_note(page, ctx)
    card_row(page, TARGET_CARD).click()
    expect(page.locator(CARD_DETAIL)).to_be_visible(timeout=60000)
    page.wait_for_timeout(800)
    opened = assert_note(page, ctx, " 칸 열림")
    workspace_seen = assert_workspace(page, ctx, chat=False)
    assert_strip(page, ctx)
    note(ctx, failure=failure.inner_text(), closed=closed, opened=opened, workspace=workspace_seen)


def live_card(page, ctx):
    fake = IndexFake()
    fake.live_update = True
    open_index(page, ctx, fake)
    mark = star_label(page).locator(".mark")
    expect(mark).to_have_class("mark is-review", timeout=30000)
    for _ in range(150):
        if fake.held_stream:
            break
        page.wait_for_timeout(200)
    assert fake.held_stream, "두 번째 스트림 연결이 오지 않음"
    before = assert_stars(page, ctx)
    body = "".join(f"event: card_updated\ndata: {json.dumps(event)}\n\n" for event in (fake.live_event(), fake.done_event()))
    fake.held_stream.pop().fulfill(content_type="text/event-stream", body=body)
    expect(mark).to_have_class("mark is-run", timeout=60000)
    page.wait_for_function("count => document.querySelectorAll('.constellation-hud .lbl:not([data-pas])[aria-label^=\"#\"]').length === count",
                           arg=before - 1, timeout=60000)
    page.wait_for_timeout(800)
    after = assert_stars(page, ctx)
    assert after == before - 1, ("R7 실시간 완료", before, after)
    assert_layout(page, ctx)
    note(ctx, streams=fake.stream_calls, stars=[before, after])


def resize(page, ctx):
    open_index(page, ctx, IndexFake())
    pick_session(page, PLAIN_SESSION, PLAIN_NAME)
    chat = page.locator(SESSION_CHAT)
    expect(chat).to_be_visible(timeout=60000)
    draft = "창 크기 바꾸기 입력 보존"
    textarea = chat.locator("textarea").first
    textarea.fill(draft)
    before = geometry(page)["panes"]
    left = page.get_by_test_id("ci-resizer-left")
    left.focus()
    page.keyboard.press("ArrowRight")
    page.keyboard.press("ArrowRight")
    right = page.get_by_test_id("ci-resizer-right")
    right.focus()
    page.keyboard.press("ArrowLeft")
    page.keyboard.press("ArrowLeft")
    page.wait_for_timeout(900)
    after = assert_layout(page, ctx)["panes"]
    if ctx["width"] >= 1440:
        assert after["ledger"][2] - after["ledger"][0] > before["ledger"][2] - before["ledger"][0] + 20, (before, after)
        assert after["inspector"][2] - after["inspector"][0] > before["inspector"][2] - before["inspector"][0] + 20, (before, after)
    page.locator('[aria-label="목록 접기"]').first.click()
    page.wait_for_timeout(600)
    seen = assert_layout(page, ctx)
    assert seen["panes"]["ledger"][2] - seen["panes"]["ledger"][0] <= 60, seen["panes"]["ledger"]
    page.locator('[aria-label="카드 목록 열기"]').first.click()
    page.wait_for_timeout(600)
    assert_layout(page, ctx)
    assert page.evaluate("() => document.querySelector('[data-testid=ci-session-chat] textarea')?.value") == draft, "창 크기 변경 뒤 입력이 사라짐"
    note(ctx, before=before, after=after, draft=draft)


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
    detail = page.locator(CARD_DETAIL)
    expect(detail).to_be_visible(timeout=120000)
    assert detail.get_attribute("data-initial") == CARD_SESSION, detail.get_attribute("data-initial")
    expect(detail.locator(".v3-chat-pane")).to_contain_text(f"{CARD_SESSION} 작업을 마쳤습니다.", timeout=60000)
    expect(page.locator('.constellation-hud .lbl.is-sel')).to_have_count(1)
    assert page.url.split("?")[0].endswith(PATH), page.url
    assert_layout(page, ctx)
    page.wait_for_timeout(700)
    workspace_seen = assert_workspace(page, ctx, chat=True)
    assert_head(page, ctx, "채팅 닫기")
    note(ctx, notifications=seen, focus="card-session", workspace=workspace_seen)


def same_box(actual, expected):
    return actual is not None and all(abs(a - b) <= 0.5 for a, b in zip(actual, expected))


def notice_plain(page, ctx):
    open_notice(page, ctx)
    seen = wait_notice(page, index=1)
    expected = right_box(page)
    click_notice(page, index=1)
    chat = page.locator(SESSION_CHAT)
    expect(chat).to_be_visible(timeout=120000)
    done = f"{PLAIN_SESSION} 작업을 마쳤습니다."
    expect(chat).to_contain_text(done)
    expect(chat.get_by_text(done).last).to_be_visible(timeout=60000)
    expect(page.locator(INSPECTOR)).to_contain_text(PLAIN_NAME, timeout=60000)
    expect(page.locator(CARD_DETAIL)).to_have_count(0)
    expect(page.locator('.constellation-hud .lbl.is-sel')).to_have_count(0)
    assert page.url.split("?")[0].endswith(PATH), page.url
    page.wait_for_timeout(1000)
    expect(chat.get_by_text(done).last).to_be_visible()
    actual = frame(page)["right"]
    assert same_box(actual, expected), ("R6 칸 내용으로 바뀐 뒤 자리", actual, expected)
    assert_head(page, ctx, "오른쪽 칸 열기와 닫기")
    note(ctx, notifications=seen, right=actual)


def notice_slow(page, ctx):
    fake = IndexFake()
    fake.hold_lookup = True
    open_notice(page, ctx, fake)
    wait_notice(page, index=1)
    expected = right_box(page)
    click_notice(page, index=1)
    frame_el = page.locator('[data-notice-status="loading"]')
    expect(frame_el).to_be_visible(timeout=5000)
    page.wait_for_timeout(450)
    seen = assert_notice_frame(page, ctx, expected)
    expect(frame_el).to_be_visible()
    note(ctx, frame="보임", held=len(fake.held_lookup), notice=seen["notice"], expected=expected)


def notice_fail(page, ctx):
    fake = IndexFake()
    fake.lookup_fails = True
    open_notice(page, ctx, fake)
    wait_notice(page, index=1)
    expected = right_box(page)
    click_notice(page, index=1)
    frame_el = page.locator('[data-notice-status="error"]')
    expect(frame_el).to_be_visible(timeout=30000)
    retry = frame_el.get_by_role("button", name="다시 시도")
    expect(retry).to_be_focused()
    expect(frame_el.get_by_role("button", name="닫기")).to_have_count(1)
    frame_el.get_by_role("button", name="닫기").click()
    expect(page.locator("[data-notice-status]")).to_have_count(0)
    page.wait_for_function("() => document.activeElement?.classList.contains('constellation-canvas')", timeout=30000)
    click_notice(page, index=1)
    expect(frame_el).to_be_visible(timeout=30000)
    page.wait_for_timeout(300)
    seen = assert_notice_frame(page, ctx, expected)
    note(ctx, focus="canvas", notice=seen["notice"], expected=expected)


def card_pane_range(page, ctx):
    open_index(page, ctx, IndexFake())
    pick_session(page, CARD_SESSION, TARGET_TITLE)
    detail = page.locator(CARD_DETAIL)
    expect(detail).to_be_visible(timeout=60000)
    page.wait_for_timeout(700)
    handle = page.get_by_test_id("ci-resizer-right")
    widths = {}
    for label, key, presses in (("max", "ArrowLeft", 24), ("min", "ArrowRight", 30)):
        handle.focus()
        for _ in range(presses):
            page.keyboard.press(key)
        page.wait_for_timeout(800)
        box = frame(page)["right"]
        widths[label] = round(box[2] - box[0])
        assert_workspace(page, ctx, chat=True)
        assert_head(page, ctx, "채팅 닫기")
        assert_strip(page, ctx)
    assert abs(widths["max"] - 648) <= 2 and abs(widths["min"] - 340) <= 2, ("R1 칸 폭 조절 끝", widths)
    detail.get_by_role("button", name="채팅 닫기").click()
    page.wait_for_timeout(800)
    workspace_seen = assert_workspace(page, ctx)
    assert_head(page, ctx, "카드 닫기")
    assert_layout(page, ctx)
    note(ctx, widths=widths, workspace=workspace_seen)


def any_card_selected(page, ctx):
    open_index(page, ctx, IndexFake())
    page.locator(f'{LABEL}:not([inert]):not([data-pas])[aria-label^="#"]').first.click()
    expect(page.locator(CARD_DETAIL)).to_be_visible(timeout=60000)
    page.wait_for_timeout(900)
    assert_layout(page, ctx)
    workspace_seen = assert_workspace(page, ctx)
    assert_head(page, ctx, "카드 닫기")
    assert_strip(page, ctx)
    assert_corner(page, ctx, False)
    note(ctx, card=page.locator(CARD_DETAIL).get_attribute("data-card"), workspace=workspace_seen)


def at_width(fn, width):
    def run(page, ctx):
        ctx["width"] = width
        return fn(page, ctx)
    return run


def usage_flow(page, ctx):
    fake = IndexFake()
    prepare_page(page, ctx, fake)
    page.goto(f"{ctx['base_url']}/persistent", wait_until="domcontentloaded", timeout=120000)
    page.get_by_role("button", name=re.compile(PAS_ONE_NAME)).first.click(timeout=120000)
    pas_usage = page.locator(".persistent-session-screen .persistent-session-weekly-usage")
    expect(pas_usage.locator("button.persistent-session-weekly-usage-node")).to_be_visible(timeout=120000)
    page.evaluate("() => document.fonts.ready")
    page.wait_for_timeout(800)
    pas_seen = assert_usage(page, ctx, ".persistent-session-screen")
    pas_usage.screenshot(path=str(Path(ctx["out"]) / f"usage-pas-screen-{ctx['width']}-{ctx['theme']}.png"))
    page.goto(f"{ctx['base_url']}{PATH}", wait_until="domcontentloaded", timeout=120000)
    expect(page.get_by_test_id("constellation-index")).to_be_visible(timeout=120000)
    page.wait_for_function("() => [...document.querySelectorAll('.constellation-hud .lbl')].some(el => !el.hidden)", timeout=120000)
    index_usage = page.locator(".constellation-index .persistent-session-weekly-usage")
    expect(index_usage.locator("button.persistent-session-weekly-usage-node")).to_be_visible(timeout=60000)
    page.mouse.move(4, 4)
    page.wait_for_timeout(900)
    index_seen = assert_usage(page, ctx, ".constellation-index")
    note(ctx, pas=pas_seen, index=index_seen)
    return index_usage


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
    page.wait_for_function("() => [...document.querySelectorAll('.constellation-hud .lbl')].some(el => !el.hidden)", timeout=120000)
    page.wait_for_timeout(900)


SQUARE = "시안 r10 정본: index 스킨이 모든 요소의 모서리를 0으로 그림(시안 css 91)"
LEAVE_LOG = "카드 보드로 떠나는 동안 Suspense가 display:none으로 숨긴 0×0 캔버스에서 엔진 HUD가 낸 translate(NaN) 로그(화면에 보이지 않음)"


def allow(rule, selector, why):
    return dict(rule=rule, selector=selector, why=why)


COMMON = (
    allow("contrast", ".ci-left .v3-card-rail-group-head > span", "목록 스크롤 경계에 반쯤 걸린 묶음 머리 글자의 잘린 픽셀(전체가 보일 때 묶음 머리 대비는 통과)"),
    allow("contrast", ".constellation-hud .lbl.pas", "r22 정본: PAS 블랙홀 위 호박색 라벨(r22 737, 2196)"),
    allow("pill-shape", ".constellation-hud .lbl.pas", "r22 정본: PAS 별의 각진 라벨(r22 737, 2196)"),
    allow("pill-shape", '[data-testid="ci-toolstrip"] .dashboard-icon-cap[aria-pressed="true"]', "시안 r10 정본: 눌림을 밑줄로 그리는 각진 아이콘 단추(시안 css 216)"),
    allow("control-selectable", '[data-testid="ci-card-detail"] .v3-card-chapter-body [data-slot="chat-message-bubble"][role="button"]', "이번 변경 밖 기존 공용 부품: CardWorkspace 대화 말풍선(role=button)의 본문 선택 허용"),
    allow("pill-shape", '[data-testid="ci-card-detail"] .v3-postit-status-trigger', SQUARE),
    allow("pill-shape", '[data-testid="card-decide-bar"] .v3-card-decide-actions-start > button[data-slot="button"]', SQUARE),
    allow("pill-shape", '[data-testid="card-decide-bar"] .v3-card-decide-actions-start > button[data-slot="menu-trigger"]', SQUARE),
    allow("pill-shape", '[data-testid="card-decide-bar"] .v3-card-decide-actions-end > button:not([data-card-complete])', SQUARE),
    allow("pill-shape", '[data-testid="card-decide-bar"] [data-card-complete]', SQUARE),
    allow("pill-shape", '[data-testid="ci-card-detail"] [data-testid="session-story-trigger"]', SQUARE),
    allow("pill-shape", '[data-testid="ci-card-detail"] .v3-panel-header-chips button[aria-label="작업 세부"]', SQUARE),
    allow("pill-shape", '[data-testid="ci-card-detail"] .v3-panel-header-chips button[aria-pressed]:not([aria-label])', SQUARE),
    allow("pill-shape", '[data-testid="ci-card-detail"] .v3-chronicle-jump > button', SQUARE),
    allow("pill-shape", '[data-testid="card-decide-bar"] .v3-card-decide-row > button[data-slot="button"]', SQUARE),
    allow("pill-shape", '[data-testid="ci-session-chat"] [data-slot="chat-follow-toggle"]', SQUARE),
    allow("pill-shape", '[data-testid="ci-session-chat"] [data-slot="chat-input-composer"] button[aria-label="세션 중단"]', SQUARE),
    allow("pill-shape", '[data-testid="ci-session-chat"] [data-testid="send-button"]', SQUARE),
    allow("overlap", '[data-testid="ci-hover-tip"] .ci-tip-title', "r22 정본: 커서를 따라 라벨 위에 뜨는 호버 팝업(r22 1316-1317)"),
    allow("pill-shape", '[data-testid="ci-ledger"] .ci-left-toggle', "index 스킨 r22 왼쪽 카드 목록 머리의 접기 단추가 각진 테두리(이번 변경 r22 디자인)"),
)

CONFIG = (
    allow("pill-shape", ".config-category-nav .config-category-item.is-active", SQUARE),
    allow("pill-shape", '[data-testid="persistent-sessions-refresh"]', SQUARE),
    allow("pill-shape", '[data-testid="persistent-sessions-tab"] aside div.flex.gap-2 > button:not([data-testid])', SQUARE),
    allow("pill-shape", '[data-testid="persistent-sessions-tab"] div.flex.flex-wrap.justify-end.gap-2 > button', SQUARE),
    allow("pill-shape", '[data-slot="dialog-footer"] .config-footer-row > button', SQUARE),
    allow("pill-shape", ".config-wallpaper > div > button", SQUARE),
    allow("pill-shape", ".config-advanced div.flex.justify-end > button", SQUARE),
)

BOARD_CONFIG = (
    allow("pill-shape", ".config-category-nav .config-category-item.is-active", "이번 변경 밖 기존 공용 부품: ConfigModal 카테고리 활성 항목의 12px 모서리"),
    allow("contrast", ".config-detail-heading > p", "이번 변경 밖 기존 공용 부품: ConfigModal 라이트 테마 설명 글(#596171) 대비"),
    allow("contrast", ".config-wallpaper-options button > span", "이번 변경 밖 기존 공용 부품: ConfigModal 라이트 테마 배경 고르기 이름(#596171) 대비"),
    allow("contrast", ".config-save-state", "이번 변경 밖 기존 공용 부품: ConfigModal 라이트 테마 저장 상태 글(#596171) 대비"),
    allow("console-error", "console", LEAVE_LOG),
)

STATE = {
    "config": CONFIG,
    "config-other-tab": CONFIG,
    "config-after-board": BOARD_CONFIG,
    "card-dialog": (allow("pill-shape", '.v3-card-status-picker-content button[data-slot="menu-trigger"]', SQUARE),),
    "webgl-failure": (allow("pill-shape", ".constellation-failure > button", SQUARE),),
    "pas-empty": (allow("pill-shape", ".persistent-empty-state > button.bg-gradient-to-b", SQUARE),),
    "cards-failed": (
        allow("console-error", "console", "카드 목록 실패 상태를 만들려고 낸 503 응답"),
        allow("pill-shape", '.ci-canvas-note[role="alert"] > button', SQUARE),
    ),
    "empty": (allow("pill-shape", ".ci-canvas-note > button", SQUARE),),
    "notice-fail": (
        allow("console-error", "console", "알림 대상 조회 실패 상태를 만들려고 낸 500 응답"),
        allow("pill-shape", '[data-notice-status="error"] [role="alert"] + div > button:first-child', SQUARE),
        allow("pill-shape", '[data-notice-status="error"] [role="alert"] + div > button:last-child', SQUARE),
    ),
    "left": (allow("console-error", "console", LEAVE_LOG),),
}


def exceptions(name):
    if name == "mobile":
        return (allow("pill-shape", ".ci-mobile-card > button", SQUARE),)
    if name == "config-after-board":
        return BOARD_CONFIG
    return COMMON + STATE.get(name, ())


def scenario(probe):
    process, base = start_vite()
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", reduced_motion="reduce")
    desktop = [1440, 1024, 768]
    probe.state("overview", overview, widths=desktop, themes=["dark", "light"], allow=exceptions("overview"))
    probe.state("card-selected", card_selected, widths=[1440, 1024], themes=["dark", "light"], allow=exceptions("card-selected"))
    probe.state("card-session", card_session, widths=[1440, 1024], themes=["dark", "light"], allow=exceptions("card-session"))
    probe.state("plain-session", plain_session, widths=[1440, 1024], themes=["dark", "light"], allow=exceptions("plain-session"))
    probe.state("pas-selected", pas_selected, widths=[1440, 1024], themes=["dark", "light"], allow=exceptions("pas-selected"))
    probe.state("hover-card", hover_card, widths=[1440], themes=["dark", "light"], allow=exceptions("hover-card"))
    probe.state("hover-session", hover_session, widths=[1440], themes=["dark"], allow=exceptions("hover-session"))
    probe.state("search", search_flow, widths=[1440, 1024], themes=["dark", "light"], allow=exceptions("search"))
    probe.state("config", config_modal, widths=[1440], themes=["dark", "light"], allow=exceptions("config"))
    probe.state("config-other-tab", config_other_tab, widths=[1440], themes=["dark", "light"], allow=exceptions("config-other-tab"))
    probe.state("config-after-board", config_after_board, widths=[1440], themes=["dark", "light"], allow=exceptions("config-after-board"))
    probe.state("card-dialog", card_dialog, widths=[1440], themes=["dark", "light"], allow=exceptions("card-dialog"))
    probe.state("pas-picker", pas_picker, widths=[1440, 1024], themes=["dark", "light"], allow=exceptions("pas-picker"))
    probe.state("files", files_pane, widths=[1440], themes=["dark", "light"], allow=exceptions("files"))
    probe.state("card-row-keyboard", session_menu, widths=[1440], themes=["dark"], allow=exceptions("card-row-keyboard"))
    probe.state("mark-all", mark_all, widths=[1440], themes=["dark"], allow=exceptions("mark-all"))
    probe.state("loading", loading, widths=[1440, 768], themes=["dark", "light"], allow=exceptions("loading"))
    probe.state("empty", empty_cards, widths=[1440, 768], themes=["dark", "light"], allow=exceptions("empty"))
    probe.state("cards-failed", cards_failed, widths=[1440, 768], themes=["dark", "light"], allow=exceptions("cards-failed"))
    probe.state("webgl-failure", webgl_failure, widths=[1440, 768], themes=["dark", "light"], allow=exceptions("webgl-failure"))
    probe.state("pas-empty", pas_empty, widths=[1440], themes=["dark"], allow=exceptions("pas-empty"))
    probe.state("node-offline", node_offline, widths=[1440], themes=["dark"], allow=exceptions("node-offline"))
    probe.state("live-card", live_card, widths=[1440], themes=["dark"], allow=exceptions("live-card"))
    probe.state("resize", resize, widths=[1440], themes=["dark", "light"], allow=exceptions("resize"))
    probe.state("notice-card", notice_card, widths=[1440], themes=["dark", "light"], allow=exceptions("notice-card"))
    probe.state("notice-plain", notice_plain, widths=[1440], themes=["dark", "light"], allow=exceptions("notice-plain"))
    probe.state("notice-slow", notice_slow, widths=[1440], themes=["dark"], allow=exceptions("notice-slow"))
    probe.state("notice-fail", notice_fail, widths=[1440], themes=["dark"], allow=exceptions("notice-fail"))
    probe.state("mobile", mobile, widths=[360, 390], themes=["dark", "light"], allow=exceptions("mobile"))
    probe.state("left", left_to_board, widths=[1440], themes=["dark", "light"], allow=exceptions("left"))
    probe.state("card-pane-range", card_pane_range, widths=[1440], themes=["dark"], allow=exceptions("card-pane-range"))
    probe.state("usage", usage_flow, widths=[1440], themes=["dark"], allow=exceptions("usage"))
    for name, fn in (("overview", overview), ("card-selected", any_card_selected), ("card-session", card_session)):
        probe.state(f"w1200-{name}", at_width(fn, 1200), widths=[1440], themes=["dark"], allow=exceptions(name))
