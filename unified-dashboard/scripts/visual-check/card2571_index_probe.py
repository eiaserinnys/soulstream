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
  const labels = [...document.querySelectorAll('.constellation-hud .lbl')]
    .filter(element => !element.hidden && element.checkVisibility())
    .map(element => ({text: element.textContent.trim(), box: box(element), pas: element.classList.contains('pas')}));
  const calls = [...document.querySelectorAll('.constellation-hud .call.linked')]
    .filter(element => element.checkVisibility?.() !== false)
    .map(element => ({t: element.getAttribute('data-kind') || 'call', box: box(element)}));
  const fonts = [...document.querySelectorAll(
    '.ci-left-head h2, .ci-left-list, .ci-toolstrip button, .ci-toolstrip-name, .ci-search input, .ci-search-kbd, .ci-legend, .ci-legend li, .ci-tasks, .ci-right-head h2, .ci-pas-detail, .ci-dock-name, .ci-dock-meta, .ci-note, .ci-panel-title')]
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
      legend: rect('[data-testid="ci-legend"]'),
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
    obstacles = [rect for name, rect in panes.items() if rect and name in ("ledger", "inspector", "dock", "toolstrip", "search")]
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


def session_row(page, session_id):
    row = page.get_by_test_id(f"v3-session-row-{session_id}")
    if row.count():
        row.first.scroll_into_view_if_needed()
        return row.first
    scroller = page.locator(".v3-session-panel-scroll")
    total = scroller.evaluate("el => el.scrollHeight")
    client = scroller.evaluate("el => el.clientHeight")
    step = max(client - 60, 200)
    position = 0
    while position <= total:
        scroller.evaluate("(el, y) => { el.scrollTop = y; }", position)
        page.wait_for_timeout(150)
        if row.count():
            row.first.scroll_into_view_if_needed()
            return row.first
        position += step
    debug = page.evaluate("""() => {
      const scroller = document.querySelector('.v3-session-panel-scroll');
      const list = document.querySelector('.v3-session-list');
      return {
        scrollers: document.querySelectorAll('.v3-session-panel-scroll').length,
        scrollHeight: scroller?.scrollHeight, clientHeight: scroller?.clientHeight,
        scrollTop: scroller?.scrollTop,
        listChildren: list?.children.length,
        rows: [...document.querySelectorAll('[data-testid^=v3-session-row-]')].map(e => e.dataset.testid).slice(0, 20),
        groups: [...document.querySelectorAll('.v3-session-group header')].map(e => e.textContent),
        heights: ['[data-testid=ci-ledger]', '.ci-left-list', '.v3-session-panel', '.v3-session-panel-scroll', '.v3-session-list'].map(sel => {
          const el = document.querySelector(sel);
          if (!el) return [sel, null];
          const cs = getComputedStyle(el);
          return [sel, el.clientHeight, el.scrollHeight, cs.height, cs.overflowY, cs.flex, cs.minHeight, cs.marginTop, cs.width];
        }),
      };
    }""")
    raise AssertionError(f"세션 목록에서 행을 찾지 못했습니다: {session_id} {debug}")


def reopen_session(page, session_id):
    if page.locator(".ci-left.is-collapsed").count():
        page.locator(".ci-left-toggle").click()
    session_row(page, session_id).click()


def open_panel(page):
    if page.locator(INSPECTOR).count() == 0:
        page.get_by_test_id("ci-inspector-toggle").click()
    expect(page.locator(INSPECTOR)).to_be_visible(timeout=30000)


def select_star(page, number=None):
    number = number or TARGET_NO
    for _ in range(60):
        labels = page.locator(LABEL)
        for index in range(labels.count()):
            label = labels.nth(index)
            if number in (label.text_content() or "") and label.is_visible():
                label.click()
                page.wait_for_timeout(700)
                return
        page.wait_for_timeout(200)
    labels = page.locator(LABEL)
    visible = [label.text_content() for index in range(labels.count()) if labels.nth(index).is_visible()]
    raise AssertionError(f"고를 수 있는 카드 별이 없습니다: {number} / {visible}")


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
    rows = page.locator('[data-testid^="v3-session-row-"]')
    expect(rows.first).to_be_visible(timeout=60000)
    assert rows.count() > 0
    assert_skin(page, ".v3-session-row", side="bottom")
    assert_skin(page, '[data-testid="ci-pas-dock"] [data-slot="chat-input-composer"]', background="var(--cst-chrome)")
    if ctx["width"] >= 1100:
        expect(page.get_by_test_id("ci-resizer-left")).to_be_visible()
    else:
        expect(page.get_by_test_id("ci-resizer-left")).to_be_hidden()
    expect(page.get_by_test_id("ci-resizer-right")).to_have_count(0)
    dock = page.evaluate("""() => {
      const name = document.querySelector('.ci-dock-name');
      const head = document.querySelector('.ci-dock-head');
      const style = name ? getComputedStyle(name) : null;
      return name ? {rect: name.getBoundingClientRect().toJSON(), height: style.height, display: style.display, cap: getComputedStyle(document.querySelector('[data-testid=constellation-index]')).getPropertyValue('--cst-index-cap')} : null;
    }""")
    note(ctx, obstacles=seen["obstacles"], labels=len(seen["labels"]), sessions=len(fake.session_rows), dock=dock)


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
    page.keyboard.press("Escape")
    expect(page.locator(CARD_DETAIL)).to_have_count(0, timeout=30000)
    expect(page.locator(TASKS)).to_be_visible(timeout=30000)
    assert_skin(page, ".ci-tasks .v3-card-summary-row", side="bottom")
    focus = page.evaluate("() => ({tag: document.activeElement?.tagName, cls: document.activeElement?.className || ''})")
    assert "lbl" in focus["cls"] or "constellation-canvas" in focus["cls"], f"Esc 뒤 초점: {focus}"
    select_star(page)
    expect(detail).to_be_visible(timeout=60000)
    page.wait_for_timeout(700)
    note(ctx, detail_reads=fake.detail_reads, focus=focus)


def card_session(page, ctx):
    open_index(page, ctx, IndexFake())
    session_row(page, CARD_SESSION).click()
    detail = page.locator(CARD_DETAIL)
    expect(detail).to_be_visible(timeout=60000)
    assert detail.get_attribute("data-initial") == CARD_SESSION, detail.get_attribute("data-initial")
    assert detail.get_attribute("data-card") == TARGET_CARD, detail.get_attribute("data-card")
    assert_layout(page, ctx)
    page.keyboard.press("Escape")
    expect(detail).to_be_visible(timeout=30000)
    page.keyboard.press("Escape")
    expect(detail).to_have_count(0, timeout=30000)
    expect(page.locator(TASKS)).to_be_visible(timeout=30000)
    reopen_session(page, CARD_SESSION)
    expect(detail).to_be_visible(timeout=60000)
    page.wait_for_timeout(700)
    note(ctx, title=TARGET_TITLE, esc="대화 칸, 카드 상세")


def plain_session(page, ctx):
    open_index(page, ctx, IndexFake())
    session_row(page, PLAIN_SESSION).click()
    chat = page.locator(SESSION_CHAT)
    expect(chat).to_be_visible(timeout=60000)
    expect(chat).to_contain_text(f"{PLAIN_SESSION} 작업을 마쳤습니다.", timeout=60000)
    expect(page.locator(INSPECTOR)).to_contain_text(PLAIN_NAME, timeout=60000)
    expect(page.locator('.constellation-hud .lbl.is-sel')).to_have_count(0)
    assert_skin(page, f"{INSPECTOR}")
    assert_skin(page, f"{SESSION_CHAT}", border=None)
    page.wait_for_timeout(1200)
    assert_layout(page, ctx)
    page.keyboard.press("Escape")
    expect(page.locator(SESSION_CHAT)).to_have_count(0, timeout=30000)
    expect(page.locator(TASKS)).to_be_visible(timeout=30000)
    active = page.evaluate("() => ({tag: document.activeElement?.tagName, cls: document.activeElement?.className, testid: document.activeElement?.dataset?.testid})")
    assert page.evaluate("() => document.activeElement?.classList.contains('constellation-canvas')"), f"Esc 뒤 초점이 캔버스가 아님: {active}"
    reopen_session(page, PLAIN_SESSION)
    expect(chat).to_contain_text(f"{PLAIN_SESSION} 작업을 마쳤습니다.", timeout=60000)
    note(ctx, title=PLAIN_NAME)


def pas_selected(page, ctx):
    open_index(page, ctx, IndexFake())
    page.locator('.constellation-hud .lbl[data-pas]').click()
    detail = page.locator(PAS_DETAIL)
    expect(detail).to_be_visible(timeout=60000)
    expect(detail).to_contain_text(PAS_ONE_NAME)
    expect(page.locator(TASKS)).to_have_count(0)
    page.wait_for_timeout(1200)
    assert_layout(page, ctx)
    page.keyboard.press("Escape")
    expect(page.locator(PAS_DETAIL)).to_have_count(0, timeout=30000)
    expect(page.locator(TASKS)).to_be_visible(timeout=30000)
    focus = page.evaluate("() => ({pas: document.activeElement?.hasAttribute?.('data-pas') ?? false, tag: document.activeElement?.tagName ?? null})")
    page.locator('.constellation-hud .lbl[data-pas]').click()
    expect(detail).to_be_visible(timeout=60000)
    note(ctx, pas=PAS_ONE_NAME, focus=focus)


def hover_card(page, ctx):
    open_index(page, ctx, IndexFake())
    label = page.locator(LABEL).filter(has_text=TARGET_NO).first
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
    note(ctx, query=TARGET_TITLE)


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
    prepare_page(page, ctx, IndexFake(), width=1440)
    page.goto(f"{ctx['base_url']}/", wait_until="domcontentloaded", timeout=120000)
    expect(page.get_by_test_id("v3-global-toolbar")).to_be_visible(timeout=120000)
    page.get_by_role("button", name="설정").first.click()
    dialog = page.locator('[data-slot="dialog-popup"]')
    expect(dialog).to_be_visible(timeout=60000)
    page.wait_for_timeout(500)
    style = dialog.evaluate("e => { const s = getComputedStyle(e); return {radius: s.borderTopLeftRadius, background: s.backgroundColor, blur: s.backdropFilter}; }")
    assert style["radius"] != "0px", style
    assert style["background"] != "rgb(12, 16, 14)", style
    assert page.evaluate("() => document.documentElement.getAttribute('data-design')") != "index"
    page.keyboard.press("Escape")
    expect(dialog).to_have_count(0, timeout=30000)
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
    open_panel(page)
    page.get_by_test_id("ci-files-toggle").click()
    expect(page.locator(FILES)).to_be_visible(timeout=60000)
    expect(page.locator(TASKS)).to_have_count(0)
    assert_layout(page, ctx)
    opened = page.evaluate("() => ({testid: document.activeElement?.dataset?.testid ?? null, tag: document.activeElement?.tagName ?? null})")
    page.keyboard.press("Escape")
    expect(page.locator(FILES)).to_have_count(0, timeout=30000)
    expect(page.locator(TASKS)).to_be_visible(timeout=30000)
    page.wait_for_function("() => document.activeElement?.dataset.testid === 'ci-files-toggle'", timeout=30000)
    focus = page.evaluate("() => ({testid: document.activeElement?.dataset?.testid ?? null, tag: document.activeElement?.tagName ?? null})")
    page.get_by_test_id("ci-files-toggle").click()
    expect(page.locator(FILES)).to_be_visible(timeout=60000)
    note(ctx, files="open/close", opened=opened, focus=focus)


def session_menu(page, ctx):
    open_index(page, ctx, IndexFake())
    row = session_row(page, LEDGER_SESSION)
    row.click(button="right")
    menu = page.locator('[role="menu"]')
    expect(menu).to_be_visible(timeout=30000)
    assert_skin(page, '[role="menu"]', blur="none")
    page.keyboard.press("Escape")
    expect(menu).to_have_count(0, timeout=30000)
    page.wait_for_timeout(500)
    active = page.evaluate("""() => ({
      row: document.activeElement?.closest('[data-testid]')?.dataset?.testid ?? null,
      tag: document.activeElement?.tagName ?? null,
    })""")
    assert active["row"] == f"v3-session-row-{LEDGER_SESSION}", active
    row.click(button="right")
    expect(menu).to_be_visible(timeout=30000)
    page.wait_for_timeout(300)
    note(ctx, menu="세션 메뉴", focus=active["tag"])


def mark_all(page, ctx):
    open_index(page, ctx, IndexFake())
    expect(page.get_by_test_id("ci-unread-dot")).to_be_visible(timeout=30000)
    open_panel(page)
    page.get_by_test_id("ci-tasks-mark-all").click()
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
    note(ctx, input="막힘")


def loading(page, ctx):
    fake = IndexFake()
    prepare_page(page, ctx, fake)
    held = []
    page.route("**/api/cards?includeCompleted=false*", lambda route: held.append(route))
    page.goto(f"{ctx['base_url']}{PATH}", wait_until="domcontentloaded", timeout=120000)
    expect(page.get_by_test_id("ci-loading")).to_be_visible(timeout=60000)
    expect(page.locator(DOCK)).to_be_visible()
    page.wait_for_timeout(500)
    for route in held:
        route.fallback()
    page.wait_for_function("() => [...document.querySelectorAll('.constellation-hud .lbl')].some(el => !el.hidden)", timeout=120000)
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
    page.wait_for_function("() => [...document.querySelectorAll('.constellation-hud .lbl')].some(el => !el.hidden)", timeout=60000)
    page.wait_for_timeout(900)
    page.mouse.move(4, 4)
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
    expect(page.locator(DOCK)).to_be_visible()
    session_row(page, CARD_SESSION).click()
    expect(page.locator(CARD_DETAIL)).to_be_visible(timeout=60000)
    note(ctx, failure=failure.inner_text())


def live_card(page, ctx):
    fake = IndexFake()
    fake.live_update = True
    open_index(page, ctx, fake)
    mark = page.locator(f'.constellation-hud .lbl:has-text("{TARGET_NO}") .mark').first
    expect(mark).to_have_class("mark is-review", timeout=30000)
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
    open_index(page, ctx, IndexFake())
    session_row(page, PLAIN_SESSION).click()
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
    page.locator('[aria-label="세션 목록 접기"]').first.click()
    page.wait_for_timeout(600)
    seen = assert_layout(page, ctx)
    assert seen["panes"]["ledger"][2] - seen["panes"]["ledger"][0] <= 60, seen["panes"]["ledger"]
    page.locator('[aria-label="세션 목록 열기"]').first.click()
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
    note(ctx, notifications=seen, focus="card-session")


def notice_plain(page, ctx):
    open_notice(page, ctx)
    seen = wait_notice(page, index=1)
    click_notice(page, index=1)
    chat = page.locator(SESSION_CHAT)
    expect(chat).to_be_visible(timeout=120000)
    expect(chat).to_contain_text(f"{PLAIN_SESSION} 작업을 마쳤습니다.")
    expect(page.locator(INSPECTOR)).to_contain_text(PLAIN_NAME, timeout=60000)
    expect(page.locator(CARD_DETAIL)).to_have_count(0)
    expect(page.locator('.constellation-hud .lbl.is-sel')).to_have_count(0)
    assert page.url.split("?")[0].endswith(PATH), page.url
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
    expect(page.locator(SESSION_CHAT)).to_contain_text(f"{PLAIN_SESSION} 작업을 마쳤습니다.", timeout=30000)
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
    page.wait_for_function("() => document.activeElement?.classList.contains('constellation-canvas')", timeout=30000)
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
    page.wait_for_function("() => [...document.querySelectorAll('.constellation-hud .lbl')].some(el => !el.hidden)", timeout=120000)
    page.wait_for_timeout(900)


def exceptions(name):
    if name != "mobile":
        entries = [
            dict(rule="contrast", selector='[data-testid="ci-inspector"] .v3-detail-pane *', why="이번 변경 밖 기존 공용 부품: CardDetailPane의 보조 글 대비"),
            dict(rule="contrast", selector='[data-testid="ci-inspector"] .v3-chat-pane *, [data-testid="ci-inspector"] .chat-message-selectable *', why="이번 변경 밖 기존 공용 부품: PersistentSessionChatView의 보조 글 대비"),
            dict(rule="contrast", selector='[data-testid="ci-session-chat"] [data-slot="chat-message-bubble"] span', why="이번 변경 밖 기존 공용 부품: UserMessage 사용자 말풍선 이름표(white/75) 대비"),
            dict(rule="contrast", selector='[data-testid="ci-pas-dock"] .v3-chat-pane *, [data-testid="ci-pas-dock"] .chat-message-selectable *', why="이번 변경 밖 기존 공용 부품: PersistentSessionChatView의 보조 글 대비"),
            dict(rule="contrast", selector='[data-testid="ci-inspector"] .persistent-session-task-list *', why="이번 변경 밖 기존 공용 부품: PersistentSessionTaskList의 보조 글 대비"),
            dict(rule="contrast", selector='[data-testid="ci-ledger"] .ci-left-usage *', why="이번 변경 밖 기존 공용 부품: PersistentSessionWeeklyUsage의 보조 글 대비"),
            dict(rule="overlap", selector='.constellation-hud .lbl:not(.pas), .constellation-hud .lbl:not(.pas) *', why="이번 변경 밖 기존 공용 부품: 엔진 HUD 카드 꼬리표끼리 겹침"),
            dict(rule="contrast", selector='.constellation-hud .lbl:not(.pas), .constellation-hud .lbl:not(.pas) *', why="이번 변경 밖 기존 공용 부품: 하늘 위 엔진 HUD 카드 꼬리표 글 대비"),
            dict(rule="contrast", selector='.constellation-hud .lbl.pas', why="r22 정본: PAS 블랙홀 위 호박색 라벨(r22 2196)"),
            dict(rule="pill-shape", selector='.constellation-hud .lbl.pas', why="r22 정본: PAS 별의 각진 라벨(r22 2196)"),
            dict(rule="pill-shape", selector='[data-testid="ci-toolstrip"] .dashboard-icon-cap[aria-pressed="true"]', why="시안 r10 정본: 눌림을 밑줄로 그리는 각진 아이콘 단추(시안 css 216)"),
            dict(rule="pill-shape", selector='[data-testid="ci-card-detail"] .v3-detail-pane button', why="시안 r10 정본: 카드 상세 단추를 각지게 그리는 index 스킨(시안 css 91)"),
            dict(rule="pill-shape", selector='[data-testid="ci-card-detail"] section header button', why="시안 r10 정본: 카드 대화 머리 단추를 각지게 그리는 index 스킨(시안 css 91)"),
            dict(rule="pill-shape", selector='[data-testid="ci-session-chat"] button', why="시안 r10 정본: 세션 대화 단추를 각지게 그리는 index 스킨(시안 css 91)"),
            dict(rule="pill-shape", selector='.config-dialog button', why="시안 r10 정본: 설정창 단추를 각지게 그리는 index 스킨(시안 css 91)"),
            dict(rule="pill-shape", selector='.v3-card-status-picker button', why="시안 r10 정본: 카드 상태 고르기 단추를 각지게 그리는 index 스킨(시안 css 91)"),
            dict(rule="pill-shape", selector='.constellation-failure button', why="시안 r10 정본: 각진 단추(시안 css 91)"),
            dict(rule="pill-shape", selector='[data-testid="ci-pas-dock"].is-empty button', why="시안 r10 정본: 영구 세션 빈 안내 단추를 각지게 그리는 index 스킨(시안 css 91)"),
            dict(rule="contrast", selector='.config-dialog [data-slot="select-trigger"] span', why="이번 변경 밖 기존 공용 부품: ConfigModal 폴더 선택의 자리 글 대비"),
            dict(rule="overlap", selector='[data-testid="ci-hover-tip"], [data-testid="ci-hover-tip"] *', why="r22 정본: 커서를 따라 겹쳐 뜨는 호버 팝업(r22 1316-1317)"),
            dict(rule="overlap", selector='[data-testid="ci-card-detail"] .v3-panel-header button, [data-testid="ci-card-detail"] .v3-panel-header button span', why="이번 변경 밖 기존 공용 부품: CardWorkspace 머리의 스토리 칩과 조작 단추가 좁은 칸에서 겹침"),
            dict(rule="clipped-text", selector='[data-testid="ci-inspector"]', why="이번 변경 밖 기존 공용 부품: 검사관 안쪽 글자 상자 1px 반올림"),
            dict(rule="control-selectable", selector='[data-testid="ci-inspector"] .v3-detail-pane *', why="이번 변경 밖 기존 공용 부품: CardDetailPane 본문 선택 허용"),
            dict(rule="control-selectable", selector='[data-testid="v3-session-panel"] *', why="이번 변경 밖 기존 공용 부품: 세션 행 문구 선택 허용"),
            dict(rule="contrast", selector='[data-testid="v3-session-panel"] *', why="이번 변경 밖 기존 공용 부품: RichSessionRow의 보조 글 대비"),
            dict(rule="control-selectable", selector='[data-testid="ci-pas-dock"] .ci-pas-dock-body *', why="이번 변경 밖 기존 공용 부품: 영구 세션 대화 문구 선택 허용"),
        ]
        if name == "cards-failed":
            entries.append(dict(rule="console-error", selector="console", why="카드 목록 실패 상태를 만들려고 낸 503 응답"))
        if name == "pas-empty":
            entries.append(dict(rule="contrast", selector='[data-testid="persistent-empty-manual"] button', why="이번 변경 밖 기존 공용 부품: PersistentSessionEmptyState 기본 단추의 그라데이션과 밝은 글자 대비"))
        if name == "config-after-board":
            entries.extend([
                dict(rule="overlap", selector='main article > button', why="이번 변경 밖 기존 공용 부품: 카드 보드 카드와 조작 단추의 겹침"),
                dict(rule="contrast", selector='[data-testid="v3-global-toolbar"] button > span', why="이번 변경 밖 기존 공용 부품: 설정창 뒤 상단 띠 검색 글 대비"),
                dict(rule="contrast", selector='nav > div > h2', why="이번 변경 밖 기존 공용 부품: 설정창 뒤 카드 보드 폴더 칸 제목 대비"),
                dict(rule="contrast", selector='main .v3-detail-section-head > span', why="이번 변경 밖 기존 공용 부품: 설정창 뒤 카드 보드 열 개수 대비"),
                dict(rule="row-mismatch", selector='nav button', why="이번 변경 밖 기존 공용 부품: 카드 보드 폴더 칸의 줄 높이"),
            ])
        if name == "notice-fail":
            entries.append(dict(rule="console-error", selector="console", why="알림 대상 조회 실패 상태를 만들려고 낸 500 응답"))
        if name == "left":
            entries.append(dict(rule="console-error", selector="console", why="이동 대상 카드 보드의 응답과 이번 변경 밖 공용 엔진의 NaN 변환 로그"))
        return tuple(entries)
    if name == "mobile":
        return (
            dict(rule="contrast", selector='main > button', why="이번 변경 밖 기존 공용 부품: soul-ui Button 기본 색 대비"),
            dict(rule="pill-shape", selector='main > button', why="시안 r10 정본: 각진 단추(시안 css 91)"),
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
    probe.state("session-menu", session_menu, widths=[1440], themes=["dark"], allow=exceptions("session-menu"))
    probe.state("mark-all", mark_all, widths=[1440], themes=["dark"], allow=exceptions("mark-all"))
    probe.state("loading", loading, widths=[1440], themes=["dark", "light"], allow=exceptions("loading"))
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
