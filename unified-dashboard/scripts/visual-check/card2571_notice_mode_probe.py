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
from folders_i18n import EMPTY_PAGE, snapshot
from card2120_desk_fixtures import FOLDER, EMAIL, DeskFake, ago, desk_cards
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
        {**raw_session("unfiled", "독립 대화"), "folder_id": None},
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
        folder = {**FOLDER, "projectPageId": "desk-page"}
        if path == "/api/folders":
            return route.fulfill(json={"folders": [folder], "sessions": {}})
        if path == "/api/planner/folders/desk-folder":
            return route.fulfill(json={**snapshot(folder), "folder": folder, "cards": [],
                                       "sessions": EMPTY_PAGE, "subfolders": EMPTY_PAGE})
        if path == "/api/pages/desk-page":
            return route.fulfill(json=snapshot(folder))
        if path == "/api/pages/desk-page/session-defaults":
            return route.fulfill(body="null", content_type="application/json")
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


FRAME_LOG = """() => {
  window.__frames = [];
  const rect = element => {
    if (!element) return null;
    const box = element.getBoundingClientRect();
    return [box.left, box.top, box.right, box.bottom].map(Math.round);
  };
  const surface = element => element && [getComputedStyle(element).backgroundColor, getComputedStyle(element).backdropFilter, element.className];
  const tick = now => {
    const frame = document.querySelector('[data-notice-status]');
    const result = document.querySelector('.v3-workspace-scrim:not([data-notice-status]) > .v3-workspace');
    const card = !!result?.matches('[data-testid="v3-card-workspace"]');
    const resultPane = result && (card ? result : result.querySelector('.v3-chat-pane'));
    window.__frames.push({
      t: Math.round(now), status: frame?.dataset.noticeStatus ?? null,
      frame: rect(frame?.querySelector('.v3-chat-pane')),
      frameWorkspace: frame ? getComputedStyle(frame.querySelector('.v3-workspace')).backgroundColor : null,
      frameSurface: surface(frame?.querySelector('.v3-chat-pane')),
      result: rect(resultPane), card, resultSurface: card ? null : surface(resultPane),
      opacity: result ? Number(getComputedStyle(result).opacity) : null,
    });
    if (window.__frames.length < 900) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}"""

MARK_CLICK = "() => window.addEventListener('click', () => { window.__clickAt = performance.now(); }, {capture: true, once: true})"

CHIPS = """() => [...document.querySelectorAll('.v3-chat-pane :is([data-slot="chat-input-mode"], [data-slot="chat-thinking-indicator"] > span:first-child)')]
  .filter(element => element.checkVisibility()).map(element => [element.dataset.slot || 'thinking-avatar', getComputedStyle(element).backgroundColor])"""

CHIP_SELECTOR = ('[data-slot="chat-input-mode"], [data-slot="chat-input-mode"] *, '
                 '[data-slot="chat-thinking-indicator"] > span:first-child, [data-slot="chat-thinking-indicator"] > span:first-child *')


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
    page.evaluate("index => { window.__clickAt = performance.now(); window.__notifications[index].onclick(); }", index)


def frames(page):
    return page.evaluate("() => ({clickAt: window.__clickAt, frames: window.__frames})")


def assert_clear_chips(page):
    chips = page.evaluate(CHIPS)
    assert any(slot == "chat-input-mode" for slot, _ in chips), ("입력창 모드 칩 없음", chips)
    assert all(color == "rgba(0, 0, 0, 0)" for _, color in chips), ("칩과 아바타 배경", chips)
    return chips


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
    fake = NoticeFake("unfiled")
    seen = open_board(page, ctx, fake)
    click_notice(page)
    chat = page.get_by_test_id("v3-standalone-session-chat")
    expect(chat).to_be_visible(timeout=120000)
    expect(chat).to_contain_text("독립 대화")
    page.wait_for_function("""() => !!document.activeElement?.closest('[data-testid="v3-standalone-session-chat"]')""", timeout=120000)
    page.wait_for_timeout(300)
    focus = active(page)
    assert focus["standalone"], focus
    note(ctx, notifications=seen["notifications"], focus=focus, chips=assert_clear_chips(page))


def standalone_closed(page, ctx):
    fake = NoticeFake("unfiled")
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
    focus = assert_card_target(page, ctx, "pas-card", reveal=False)
    assert page.url.rstrip("/").endswith(f"/persistent/{SESSION_ID}"), page.url
    note(ctx, notifications=seen["notifications"], focus=focus, url=page.url)


def pas_persistent(page, ctx):
    fake = NoticeFake(PAS_TARGET)
    seen = open_pas(page, ctx, fake)
    click_notice(page)
    expect(page).to_have_url(f"{ctx['base_url']}/persistent/{PAS_TARGET}", timeout=120000)
    expect(page.get_by_test_id("persistent-session-screen")).to_be_visible(timeout=120000)
    note(ctx, notifications=seen["notifications"], url=page.url)


def open_folder(page):
    if is_mobile(page):
        page.get_by_test_id("v3-mobile-tab-projects").click()
    page.get_by_text("가상 프로젝트", exact=True).locator("visible=true").first.click()
    page.wait_for_timeout(650)


def check_return(page, selector):
    page.wait_for_function("s => document.activeElement.matches(s)", arg=selector, timeout=5000)
    focus = page.evaluate("""() => {
        const e = document.activeElement;
        return [e.className, e.checkVisibility(), getComputedStyle(e).outlineStyle];
    }""")
    assert page.locator(selector).evaluate("e => e === document.activeElement"), focus
    assert focus[1], focus
    if selector.startswith("main"):
        assert focus[2] == "none", focus
        page.keyboard.press("Tab")
        assert page.locator(selector).evaluate("e => e.contains(document.activeElement)"), active(page)
        page.locator(selector).focus()
    return focus


def folder_session(page, ctx):
    name = ctx["name"]
    panel = name.startswith("panel")
    (open_pas if name.startswith("pas") else open_board)(page, ctx, NoticeFake(PLAIN_SESSION))
    if name.startswith("folder-") or name == "ordinary":
        open_folder(page)
        if name == "ordinary":
            return
    if name.startswith("projects"):
        page.get_by_test_id("v3-mobile-tab-projects").click()
    if panel:
        page.get_by_test_id("v3-session-panel").get_by_text(PLAIN_NAME, exact=True).first.click()
    else:
        click_notice(page)
    chat = page.locator(".v3-workspace .v3-chat-pane")
    expect(chat).to_be_visible(timeout=15000)
    expect(chat).to_contain_text(PLAIN_NAME)
    expect(page.get_by_test_id("v3-standalone-session-chat")).to_have_count(0)
    page.wait_for_function("() => document.activeElement.closest('.v3-workspace .v3-chat-pane')", timeout=5000)
    assert chat.evaluate("e => e.contains(document.activeElement)"), active(page)
    if is_mobile(page):
        expect(page.get_by_test_id("v3-mobile-tab-chat")).to_have_attribute("aria-selected", "true")
    if name.endswith("open"):
        note(ctx, chips=assert_clear_chips(page))
        return
    if name.endswith("esc"):
        page.keyboard.press("Escape")
    else:
        chat.get_by_role("button", name="채팅 닫기").click()
    expect(chat).to_have_count(0)
    projects = name.startswith("projects")
    task = is_mobile(page) and name.startswith("folder-")
    if task:
        expect(page.get_by_test_id("v3-folder-cards-section")).to_be_visible()
    elif not projects:
        expect(page.get_by_test_id("card-home")).to_be_visible()
    if is_mobile(page):
        tab = "projects" if projects else "task" if task else "today"
        expect(page.get_by_test_id("v3-mobile-tab-" + tab)).to_have_attribute("aria-selected", "true")
    selector = ".v3-session-panel .v3-run-open:focus" if panel else ".v3-mobile-tab.is-active" if projects else "main.v3-main"
    note(ctx, focus=check_return(page, selector))


def card_return(page, ctx):
    pas = ctx["name"].startswith("pas")
    (open_pas if pas else open_board)(page, ctx, NoticeFake(TARGET_SESSION))
    if not pas:
        open_folder(page)
    click_notice(page)
    assert_card_target(page, ctx, ctx["name"], reveal=False)
    if ctx["name"].endswith("open"):
        return
    reveal_card_detail(page)
    if is_mobile(page):
        page.locator("[data-card-close]").first.click()
    else:
        page.keyboard.press("Escape")
        page.wait_for_timeout(400)
        page.keyboard.press("Escape")
    if not pas and is_mobile(page):
        expect(page.get_by_test_id("v3-mobile-tab-task")).to_have_attribute("aria-selected", "true")
    note(ctx, focus=check_return(page, "main.persistent-session-main" if pas else "main.v3-main"))


def assert_glass_frame(log):
    shown = [entry for entry in log if entry["status"]]
    assert shown, "틀이 그려지지 않음"
    for entry in shown:
        assert entry["frameWorkspace"] == "rgba(0, 0, 0, 0)", ("틀 바탕 덮어쓰기", entry)
        assert "glass-strong" in entry["frameSurface"][2] and "v3-chat-pane" in entry["frameSurface"][2], ("틀 재질", entry)
    return shown


def lookup(page, ctx):
    name = ctx["name"]
    pas = name.startswith("pas")
    failure = "error" in name
    (open_pas if pas else open_board)(page, ctx, NoticeFake(PLAIN_SESSION))
    url = page.url
    held = []
    page.route("**/api/cards?includeCompleted=true", lambda route: route.fulfill(content_type="application/json", body="invalid") if failure else held.append(route))
    page.evaluate(FRAME_LOG)
    click_notice(page)
    frame = page.locator(f'[data-notice-status="{"error" if failure else "loading"}"]')
    expect(frame).to_be_visible(timeout=5000)
    page.wait_for_timeout(100)
    seen = frames(page)
    shown = assert_glass_frame(seen["frames"])
    first = shown[0]["t"] - seen["clickAt"]
    if not failure:
        assert 195 <= first <= 300, ("로딩 틀이 보인 시각", first)
    else:
        retry_button = frame.get_by_role("button", name="다시 시도")
        expect(retry_button).to_be_focused()
        expect(frame.get_by_role("button", name="닫기")).to_be_visible()
    assert page.url == url
    if name.endswith(("close", "esc")):
        if name.endswith("esc"):
            page.keyboard.press("Escape")
        else:
            frame.get_by_role("button", name="닫기").click()
        expect(page.locator("[data-notice-status]")).to_have_count(0)
        note(ctx, first=first, focus=check_return(page, "main.persistent-session-main" if pas else "main.v3-main"))
        return
    note(ctx, first=first, frame=shown[0]["frame"])


def lookup_retry(page, ctx):
    open_board(page, ctx, NoticeFake(PLAIN_SESSION))
    calls = []

    def cards(route):
        calls.append(route.request.url)
        if len(calls) == 1:
            route.fulfill(content_type="application/json", body="invalid")
        else:
            route.fallback()
    page.route("**/api/cards?includeCompleted=true", cards)
    click_notice(page)
    frame = page.locator('[data-notice-status="error"]')
    expect(frame.get_by_role("button", name="다시 시도")).to_be_focused(timeout=5000)
    page.keyboard.press("Enter")
    chat = page.locator(".v3-workspace-scrim:not([data-notice-status]) .v3-chat-pane")
    expect(chat).to_contain_text(PLAIN_NAME, timeout=15000)
    expect(page.locator("[data-notice-status]")).to_have_count(0)
    assert len(calls) == 2, calls
    note(ctx, calls=len(calls))


def arrive(page, ctx):
    page.emulate_media(reduced_motion="no-preference")
    card = ctx["name"].startswith("card")
    open_board(page, ctx, NoticeFake(PLAIN_SESSION))
    held = []
    page.route("**/api/cards?includeCompleted=true", lambda route: held.append(route))
    page.evaluate(FRAME_LOG)
    click_notice(page)
    expect(page.locator('[data-notice-status="loading"]')).to_be_visible(timeout=5000)
    page.wait_for_timeout(400)
    for route in held:
        if card:
            assigned = [{**item, "assigneeSessionId": PLAIN_SESSION} for item in NoticeFake(PLAIN_SESSION).cards.values() if item["id"] == TARGET_CARD]
            route.fulfill(json={"cards": assigned, "nextCursor": None})
        else:
            route.fallback()
    page.wait_for_timeout(60)
    page.screenshot(path=str(ctx["out"] / f"{ctx['name']}-{ctx['width']}-{ctx['theme']}-arrive-60.png"))
    target = page.get_by_test_id("v3-card-workspace") if card else page.locator(".v3-workspace-scrim:not([data-notice-status]) .v3-chat-pane")
    expect(target).to_be_visible(timeout=15000)
    page.wait_for_timeout(700)
    log = frames(page)["frames"]
    shown = assert_glass_frame(log)
    loading = shown[-1]["frame"]
    start = log.index(shown[0])
    blank = [entry for entry in log[start:] if not entry["status"] and not entry["result"]]
    assert not blank, ("빈 프레임", blank[:3])
    arrived = [entry for entry in log[start:] if entry["result"]]
    assert arrived, "결과 칸 없음"
    edges = [1, 2, 3] if card else [0, 1, 2, 3]
    for entry in arrived:
        assert entry["opacity"] == 1, ("등장 움직임이 다시 돎", entry)
        assert all(abs(entry["result"][i] - loading[i]) <= 1 for i in edges), ("칸 끝 이동", loading, entry)
        if not card:
            assert entry["resultSurface"][:2] == shown[-1]["frameSurface"][:2], ("재질 차이", shown[-1]["frameSurface"], entry["resultSurface"])
    page.emulate_media(reduced_motion="reduce")
    page.wait_for_timeout(300)
    if not card:
        note(ctx, loading=loading, result=arrived[-1]["result"], chips=assert_clear_chips(page))
    else:
        note(ctx, loading=loading, result=arrived[-1]["result"])


def panel_open_frames(page, name, held_ms=0):
    held = []
    if held_ms:
        page.route("**/api/cards?includeCompleted=true", lambda route: held.append(route))
    page.evaluate(FRAME_LOG)
    page.evaluate(MARK_CLICK)
    page.get_by_test_id("v3-session-panel").get_by_text(name, exact=True).first.click()
    if held_ms:
        page.wait_for_timeout(held_ms)
        for route in held:
            route.fallback()
        page.unroute("**/api/cards?includeCompleted=true")
    expect(page.locator(".v3-workspace-scrim:not([data-notice-status]) > .v3-workspace")).to_be_visible(timeout=15000)
    page.wait_for_timeout(300)
    seen = frames(page)
    drawn = [round(entry["t"] - seen["clickAt"]) for entry in seen["frames"] if entry["status"]]
    painted = [round(entry["t"] - seen["clickAt"]) for entry in seen["frames"] if entry["t"] >= seen["clickAt"]]
    return drawn, painted


def panel_fast(page, ctx):
    open_board(page, ctx, NoticeFake(PLAIN_SESSION))
    chat = page.locator(".v3-workspace-scrim:not([data-notice-status]) .v3-chat-pane")
    page.get_by_test_id("v3-session-panel").get_by_text(PLAIN_NAME, exact=True).first.click()
    expect(chat).to_contain_text(PLAIN_NAME, timeout=15000)
    page.keyboard.press("Escape")
    expect(chat).to_have_count(0)
    page.wait_for_timeout(400)
    card_drawn, card_painted = panel_open_frames(page, TARGET_NAME)
    assert not card_drawn, ("즉시 끝난 조회에 틀이 그려짐", card_drawn)
    page.keyboard.press("Escape")
    page.wait_for_timeout(400)
    page.keyboard.press("Escape")
    expect(page.get_by_test_id("v3-card-workspace")).to_have_count(0)
    page.wait_for_timeout(400)
    folder_drawn, folder_painted = panel_open_frames(page, PLAIN_NAME, held_ms=120)
    early = [moment for moment in folder_painted if moment < 200]
    assert early, ("200ms 안 프레임 기록 없음", folder_painted[:5])
    assert not [moment for moment in folder_drawn if moment < 195], ("200ms 안에 틀이 그려짐", folder_drawn[:5])
    expect(chat).to_contain_text(PLAIN_NAME)
    note(ctx, card_drawn=card_drawn, folder_drawn=folder_drawn[:3], folder_early_frames=len(early))


def exceptions(name):
    if name == "pas-persistent":
        return ()
    if name.endswith(("close", "closed", "esc")) or name == "ordinary":
        return (
            dict(rule="contrast", selector=".v3-session-panel *", why="이번 변경 밖 기존 공용 부품: 세션 패널 행의 보조 글과 상태 시각 대비"),
            dict(rule="contrast", selector=".v3-global-toolbar *", why="이번 변경 밖 기존 공용 부품: 전역 도구 막대 검색 단축키와 검색 문구 대비"),
            dict(rule="contrast", selector=".v3-card-board *", why="이번 변경 밖 기존 공용 부품: 카드 보드 포스트잇 상태 라벨 대비"),
            dict(rule="contrast", selector=".v3-mobile-tabs *, .v3-mobile-projects *", why="이번 변경 밖 기존 공용 부품: 모바일 탭과 폴더 목록 그림문자 대비"),
            dict(rule="contrast", selector=".v3-navigation *", why="이번 변경 밖 기존 공용 부품: 폴더 탐색 행 보조 글 대비"),
            dict(rule="row-mismatch", selector=".v3-navigation *", why="이번 변경 밖 기존 공용 부품: 폴더 탐색 행 높이 차이"),
            dict(rule="overlap", selector=".v3-card-board *", why="이번 변경 밖 기존 공용 부품: 카드 보드 포스트잇 위 상태 단추 겹침"),
        )
    background = ".v3-shell > :is(header, nav, main, aside, .v3-mobile-projects) *"
    return tuple(dict(rule=rule, selector=background, why="이번 변경 밖 기존 공용 부품: 작업대 스크림 아래에 덮인 보드, 탐색, 세션 패널")
                 for rule in ("contrast", "overlap", "row-mismatch", "small-target")) + (
        dict(rule="contrast", selector=CHIP_SELECTOR, why="이번 변경 밖: 이모지 글리프 색 대비"),
        dict(rule="contrast", selector='[data-testid="card-detail"] *', why="이번 변경 밖 기존 공용 부품: card-detail 사용자 말풍선과 경과 시각 대비"),
        dict(rule="small-target", selector='[data-testid="card-detail"] *', why="이번 변경 밖 기존 공용 부품: card-detail 머리의 카드 상태 단추 높이"),
        dict(rule="overlap", selector='[data-testid="v3-folder-cards-section"] *', why="이번 변경 밖 기존 공용 부품: 폴더 보드 포스트잇 상태 단추 겹침"),
        dict(rule="small-target", selector='[data-testid="v3-folder-cards-section"] *', why="이번 변경 밖 기존 공용 부품: 폴더 보드 포스트잇 상태 단추 높이"),
        dict(rule="contrast", selector='[data-testid="v3-folder-cards-section"] *', why="이번 변경 밖 기존 공용 부품: 폴더 보드 포스트잇 상태 라벨 대비"),
    )


def stop(process):
    process.terminate()
    process.wait(timeout=20)


def scenario(probe):
    process, base = start_vite()
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", reduced_motion="reduce")
    probe.before_page(lambda context, ctx: context.add_init_script(NOTICE_SCRIPT))
    states = {"card-open": card_open, "card-closed": card_closed, "standalone-open": standalone_open,
              "standalone-closed": standalone_closed, "pas-card": pas_card, "pas-persistent": pas_persistent,
              "from-folder-open": card_return, "from-folder-closed": card_return, "pas-card-closed": card_return}
    for name in ("ordinary", "plain-open", "plain-close", "folder-esc", "folder-open", "panel-open",
                 "panel-close", "panel-esc", "projects-close", "pas-plain-open"):
        states[name] = folder_session
    for name in ("board-loading", "board-error", "pas-loading", "pas-error", "board-error-close", "board-error-esc", "pas-error-close"):
        states[name] = lookup
    states.update({"board-retry": lookup_retry, "folder-arrive": arrive, "card-arrive": arrive, "panel-fast": panel_fast})
    behavior = ("board-error-close", "board-error-esc", "pas-error-close", "board-retry", "panel-fast")
    for name, fn in states.items():
        widths = [1440] if name.startswith("panel") or name == "card-arrive" else [390] if name.startswith("projects") else [1440, 390]
        themes = ["light"] if name in behavior else ["light", "dark"]
        probe.state(name, fn, widths=widths, themes=themes, allow=exceptions(name))
