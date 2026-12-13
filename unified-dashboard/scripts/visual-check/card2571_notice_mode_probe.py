#!/usr/bin/env python3
"""카드 #2571 화면 프로브: 브라우저 알림을 눌렀을 때 카드 보드와 PAS가 대상을 여는 모습.

python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run unified-dashboard/scripts/visual-check/card2571_notice_mode_probe.py --out <폴더> --widths 1440,390 --themes light,dark
"""
from __future__ import annotations

import atexit
import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "scripts" / "visual-check"))
from playwright.sync_api import expect
from card2120_desk_fixtures import EMAIL, DeskFake, ago, desk_cards
from card2120_desk_page import NO_SERVICE_WORKER, NO_TRANSITIONS, note
from settings_i18n import start_vite
from settings_toolbar_fakes import SESSION_ID

TARGET_CARD = "desk-2111"
TARGET_SESSION = "desk-session-2111"
TARGET_NAME = "카드 보드 대상 세션"
PLAIN_SESSION = "plain-session"
PLAIN_NAME = "카드 없는 대상 세션"
PAS_TARGET = "components-session-2"
PAS_NAME = "둘째 영구 세션"
CURRENT_PAS_NAME = "새마음 영구 세션"
TARGET_TITLE = "대시보드 검색 결과에 카드 번호 표시"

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
  Object.defineProperty(document, "hidden", {configurable: true, get: () => true});
  Object.defineProperty(document, "visibilityState", {configurable: true, get: () => "hidden"});
})();"""


def raw_session(session_id, name, *, card=None, persistent=False):
    return {
        "agent_session_id": session_id, "display_name": name, "status": "running", "event_count": 3,
        "agent_id": "agent-s", "agent_name": "새마음", "node_id": "node-m", "backend": "claude",
        "folder_id": "desk-folder", "card_id": card, "persistent": persistent,
        "created_at": ago(3), "updated_at": ago(1), "last_event_id": 3,
    }


def sessions():
    return [
        raw_session(SESSION_ID, CURRENT_PAS_NAME, persistent=True),
        raw_session("desk-session-2120", "카드 2120 세션", card="desk-2120"),
        raw_session(TARGET_SESSION, TARGET_NAME, card=TARGET_CARD),
        raw_session(PLAIN_SESSION, PLAIN_NAME),
        raw_session(PAS_TARGET, PAS_NAME, persistent=True),
    ]


def notice(session_id, title="세션 완료", body="세션 작업이 끝났습니다."):
    return {"id": f"{session_id}:7", "sourceEventId": 7, "sessionId": session_id, "kind": "terminal",
            "title": title, "body": body, "createdAt": datetime.now(timezone.utc).isoformat()}


def stream_body(target_session):
    listed = sessions()
    body = f"event: session_list\ndata: {json.dumps({'type': 'session_list', 'sessions': listed, 'total': len(listed)})}\n\n"
    return body + f"id: 7\nevent: session_updated\ndata: {json.dumps({'type': 'session_updated', 'agent_session_id': target_session, 'last_event_id': 7, 'notices': [notice(target_session)]})}\n\n"


class NoticeFake(DeskFake):
    def __init__(self, target_session):
        cards = desk_cards()
        for card in cards:
            if card["id"] == TARGET_CARD:
                card["assigneeSessionId"] = TARGET_SESSION
        super().__init__(cards)
        self.target_session = target_session
        self.pas_sessions = [
            {**self.session(), "session_id": SESSION_ID, "display_name": CURRENT_PAS_NAME},
            {**self.session(), "session_id": PAS_TARGET, "display_name": PAS_NAME, "folder_id": None},
        ]

    def handle(self, route):
        path = urlsplit(route.request.url).path
        if path == "/api/sessions/stream":
            return route.fulfill(content_type="text/event-stream", body=stream_body(self.target_session))
        if path == "/api/sessions":
            listed = sessions()
            return route.fulfill(json={"sessions": listed, "total": len(listed)})
        if path == "/api/planner/starred-folders":
            return route.fulfill(json={"items": [], "nextCursor": None})
        if path == "/api/persistent-sessions" and route.request.method == "GET":
            return route.fulfill(json={"sessions": self.pas_sessions, "total": len(self.pas_sessions), "create_defaults": {
                "node_id": "node-m", "preferred_agent_id": "agent-s", "settings": self.session()["settings"],
                "initial_instruction": "검수용 영구 세션", "unavailable_reason": None}})
        if path == f"/api/persistent-sessions/{PAS_TARGET}":
            return route.fulfill(json={"session": self.pas_sessions[1]})
        if path.startswith("/api/persistent-sessions/") and route.request.method == "GET" and path != f"/api/persistent-sessions/{SESSION_ID}":
            session_id = path.split("/")[3]
            return route.fulfill(json={"session": {**self.session(), "session_id": session_id, "persistent": False}})
        if path.startswith("/api/sessions/") and path.endswith("/background-tasks"):
            session_id = path.split("/")[3]
            return route.fulfill(json={"sessionId": session_id, "sessionState": None, "runtimeSessionId": None, "updatedAt": None, "tasks": []})
        if path.startswith("/api/sessions/") and path.endswith("/schedules"):
            session_id = path.split("/")[3]
            return route.fulfill(json={"sessionId": session_id, "nextRunAt": None, "schedules": []})
        if path.startswith("/api/sessions/") and path.endswith("/delivery-failures"):
            return route.fulfill(json=[])
        if path.startswith("/api/sessions/") and path.endswith("/read-position"):
            return route.fulfill(json={})
        if path == "/api/cards" and route.request.method == "GET" and "folder_id=" in route.request.url:
            return route.fulfill(json={"cards": [card for card in self.cards.values() if card["status"] != "done"], "nextCursor": None})
        return super().handle(route)


def window(page):
    return page.evaluate("() => ({focusCalls: window.__focusCalls, notifications: window.__notifications.map(item => ({title: item.title, body: item.body, tag: item.tag}))})")


def active(page):
    return page.evaluate("""() => {
      const element = document.activeElement;
      return {
        tag: element?.tagName, label: element?.getAttribute('aria-label'),
        card: !!element?.closest('[data-testid="v3-card-workspace"]'),
        standalone: !!element?.closest('[data-testid="v3-standalone-session-chat"]'),
        main: element?.classList.contains('v3-main'),
        pasMain: element?.classList.contains('persistent-session-main'),
      };
    }""")


def wait_notice(page):
    page.wait_for_function("() => (window.__notifications || []).length > 0", timeout=120000)
    seen = window(page)
    assert seen["notifications"][0]["title"] == "세션 완료", seen
    return seen


def click_notice(page, index=0):
    page.evaluate("index => window.__notifications[index].onclick()", index)


def prepare_page(page, ctx, fake, width=None):
    width = width or ctx["width"]
    page.add_init_script(NO_SERVICE_WORKER)
    page.add_init_script(NO_TRANSITIONS)
    page.add_init_script(f"""localStorage.setItem("soul-dashboard-theme", {json.dumps(ctx["theme"])});
localStorage.setItem("soul-language", "ko");
localStorage.setItem("ls.webglGlass", "0");
localStorage.setItem("soulstream-pas-device:{EMAIL}", {json.dumps(json.dumps({"openOnStart": False, "lastSessionId": None, "showWeeklyUsage": False, "weeklyUsageNodeSelection": None}))});""")
    page.route("**/api/**", fake.handle)
    page.route("**/cogito/**", fake.handle)
    page.set_viewport_size({"width": width, "height": 900 if width > 640 else 844})
    page.set_default_timeout(30000)


def open_board(page, ctx, fake):
    prepare_page(page, ctx, fake)
    page.goto(f"{ctx['base_url']}/", wait_until="domcontentloaded")
    expect(page.get_by_test_id("v3-global-toolbar")).to_be_visible(timeout=120000)
    expect(page.get_by_test_id("card-home")).to_be_visible(timeout=120000)
    expect(page.locator(f'.v3-card-board [data-card-id="{TARGET_CARD}"]')).to_be_visible()
    page.evaluate("() => document.fonts.ready")
    page.wait_for_timeout(400)
    return wait_notice(page)


def open_pas(page, ctx, fake):
    prepare_page(page, ctx, fake)
    page.goto(f"{ctx['base_url']}/persistent/{SESSION_ID}", wait_until="domcontentloaded")
    expect(page.get_by_test_id("persistent-session-screen")).to_be_visible(timeout=120000)
    expect(page.get_by_text("지금 진행 중인 카드 상황을 알려 줘.")).to_be_visible(timeout=120000)
    page.evaluate("() => document.fonts.ready")
    page.wait_for_timeout(400)
    return wait_notice(page)


def open_card_from_previous_overlay(page):
    page.locator('.v3-card-board [data-card-id="desk-2120"] .v3-postit-open').click()
    expect(page.get_by_test_id("v3-card-workspace")).to_be_visible()
    expect(page.get_by_test_id("card-detail")).to_be_visible()


def is_mobile(page):
    return page.viewport_size["width"] <= 760


def reveal_card_detail(page):
    # 모바일 카드 작업대는 채팅 탭이 상세를 display:none으로 덮는다. 채팅 헤더 닫기로 상세를 펼친다.
    if not is_mobile(page):
        return
    page.get_by_test_id("v3-card-session-chat").get_by_role("button", name="채팅 닫기").click()
    expect(page.get_by_test_id("card-detail")).to_be_visible()


def assert_card_target(page, ctx, where, target_session=TARGET_SESSION, target_title=TARGET_TITLE, reveal=True):
    page.wait_for_function("""() => {
      const detail = document.querySelector('[data-testid="card-detail"]');
      return detail && document.querySelector('[data-testid="v3-card-workspace"]')
        && detail.textContent.includes('카드 번호 표시');
    }""", timeout=120000)
    expect(page.get_by_test_id("v3-folder-cards-section")).to_have_count(0)
    chat = page.get_by_test_id("v3-card-session-chat")
    expect(chat).to_contain_text(TARGET_NAME if target_session == TARGET_SESSION else target_title)
    page.wait_for_function("""() => !!document.activeElement?.closest('[data-testid="v3-card-workspace"]')""", timeout=120000)
    page.wait_for_timeout(300)
    seen = active(page)
    assert seen["card"], (where, "카드 작업대 초점", seen)
    if reveal:
        reveal_card_detail(page)
        expect(page.get_by_test_id("card-detail").get_by_role("heading", level=1)).to_contain_text(target_title)
    return seen


def assert_card_board_ready(page, where):
    expect(page.get_by_test_id("card-home")).to_be_visible()
    expect(page.get_by_test_id("v3-card-workspace")).to_have_count(0)
    expect(page.get_by_test_id("v3-standalone-session-chat")).to_have_count(0)
    page.wait_for_function("() => document.activeElement?.classList.contains('v3-main')", timeout=30000)
    return active(page)


def card_open(page, ctx):
    fake = NoticeFake(TARGET_SESSION)
    seen = open_board(page, ctx, fake)
    open_card_from_previous_overlay(page)
    click_notice(page)
    focus = assert_card_target(page, ctx, "card-open", reveal=False)
    page.keyboard.press("Tab")
    tab = active(page)
    assert tab["card"], ("카드 작업대 Tab", tab)
    reveal_card_detail(page)
    expect(page.get_by_test_id("card-detail").get_by_role("heading", level=1)).to_contain_text(TARGET_TITLE)
    width_before = page.viewport_size["width"]
    page.set_viewport_size({"width": 390 if width_before > 640 else 1440, "height": 900 if width_before <= 640 else 844})
    page.wait_for_timeout(500)
    expect(page.get_by_test_id("card-detail").get_by_role("heading", level=1)).to_contain_text(TARGET_TITLE)
    page.set_viewport_size({"width": width_before, "height": 900 if width_before > 640 else 844})
    page.wait_for_timeout(500)
    expect(page.get_by_test_id("card-detail").get_by_role("heading", level=1)).to_contain_text(TARGET_TITLE)
    note(ctx, notifications=seen["notifications"], focus=focus, tab=tab, resize="유지")


def card_closed(page, ctx):
    fake = NoticeFake(TARGET_SESSION)
    open_board(page, ctx, fake)
    click_notice(page)
    assert_card_target(page, ctx, "card-closed")
    if ctx["width"] > 640:
        page.keyboard.press("Escape")
        page.wait_for_timeout(400)
        page.keyboard.press("Escape")
    else:
        page.get_by_test_id("card-detail").locator("[data-card-close]").click()
    focus = assert_card_board_ready(page, "card-closed")
    note(ctx, focus=focus)


def standalone_open(page, ctx):
    fake = NoticeFake(PLAIN_SESSION)
    seen = open_board(page, ctx, fake)
    click_notice(page)
    chat = page.get_by_test_id("v3-standalone-session-chat")
    expect(chat).to_be_visible(timeout=120000)
    expect(chat).to_contain_text(PLAIN_NAME)
    page.wait_for_function("""() => !!document.activeElement?.closest('[data-testid="v3-standalone-session-chat"]')""", timeout=120000)
    page.wait_for_timeout(300)
    focus = active(page)
    assert focus["standalone"], focus
    note(ctx, notifications=seen["notifications"], focus=focus)


def standalone_closed(page, ctx):
    fake = NoticeFake(PLAIN_SESSION)
    open_board(page, ctx, fake)
    click_notice(page)
    chat = page.get_by_test_id("v3-standalone-session-chat")
    expect(chat).to_be_visible(timeout=120000)
    chat.get_by_role("button", name="채팅 닫기").click()
    focus = assert_card_board_ready(page, "standalone-closed")
    note(ctx, focus=focus)


def pas_card(page, ctx):
    fake = NoticeFake(TARGET_SESSION)
    seen = open_pas(page, ctx, fake)
    click_notice(page)
    focus = assert_card_target(page, ctx, "pas-card")
    assert page.url.rstrip("/").endswith(f"/persistent/{SESSION_ID}"), page.url
    note(ctx, notifications=seen["notifications"], focus=focus, url=page.url)


def pas_persistent(page, ctx):
    fake = NoticeFake(PAS_TARGET)
    seen = open_pas(page, ctx, fake)
    click_notice(page)
    expect(page).to_have_url(f"{ctx['base_url']}/persistent/{PAS_TARGET}", timeout=120000)
    expect(page.get_by_test_id("persistent-session-screen")).to_be_visible(timeout=120000)
    note(ctx, notifications=seen["notifications"], url=page.url)


BACKGROUND = (
    ".v3-shell > header, .v3-shell > header *",
    ".v3-shell > nav, .v3-shell > nav *",
    ".v3-shell > main, .v3-shell > main *",
    ".v3-shell > aside, .v3-shell > aside *",
    '[data-testid="v3-session-panel"], [data-testid="v3-session-panel"] *',
    '[id^="base-ui-"], [id^="base-ui-"] *',
)
CHAT = ('[data-testid="v3-card-session-chat"] *, [data-testid="v3-standalone-session-chat"] *',)


def overlaid(why="의도한 덮음: 알림으로 연 작업대가 덮은 배경 화면, 대상 밖 기존 결함"):
    return (tuple({"rule": rule, "selector": selector, "why": why}
                  for rule in ("overlap", "contrast", "row-mismatch", "small-target")
                  for selector in BACKGROUND + CHAT)
            + ({"rule": "contrast", "selector": '[data-testid="card-detail"], [data-testid="card-detail"] *',
                "why": "대상 밖 기존 결함: 카드 상세 경과의 시각과 커멘트 글자"},))


def stop(process):
    process.terminate()
    process.wait(timeout=20)


def scenario(probe):
    process, base = start_vite()
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", reduced_motion="reduce")
    probe.before_page(lambda context, ctx: context.add_init_script(NOTICE_SCRIPT))
    widths = [1440, 390]
    themes = ["light", "dark"]
    allow = overlaid()
    probe.state("card-open", card_open, widths=widths, themes=themes, allow=allow)
    probe.state("card-closed", card_closed, widths=widths, themes=themes, allow=allow)
    probe.state("standalone-open", standalone_open, widths=widths, themes=themes, allow=allow)
    probe.state("standalone-closed", standalone_closed, widths=widths, themes=themes, allow=allow)
    probe.state("pas-card", pas_card, widths=widths, themes=themes, allow=allow)
    probe.state("pas-persistent", pas_persistent, widths=widths, themes=themes, allow=allow)
