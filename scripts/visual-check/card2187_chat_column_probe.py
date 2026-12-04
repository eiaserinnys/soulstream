#!/usr/bin/env python3
"""카드 작업대 채팅 열의 반응형 배치와 조작을 확인한다."""
from __future__ import annotations

import atexit
import json
import sys
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import expect
from card2120_desk_fixtures import LONG_TITLE, ago, desk_cards
from card2120_desk_page import UNREAD, detail, note, open_from_list, open_pas, prepare, settled
from card2120_desk_probe import CHAT_EDGE, COVERED, DRAWER, stop
from card2187_review_fixtures import (DETAIL_ALLOW, FILES_ALLOW, FILES_FIRST_FRAME, RECORD_COLUMNS, UNCACHED_FIRST_FRAME,
                                      assert_columns, assert_files_on_top, files_fixture, files_pane, release_detail)
from settings_i18n import start_vite

FULLSCREEN_CHAT = (
    {"rule": "contrast", "selector": '[data-testid="v3-standalone-session-chat"] [data-slot="chat-message-row"], [data-testid="v3-standalone-session-chat"] [data-slot="chat-message-row"] *',
     "why": "대상 밖 기존 결함: 일반 세션 채팅 말풍선과 메타 글자의 기존 대비"},
    {"rule": "overlap", "selector": '[data-testid="v3-standalone-session-chat"] [data-slot="chat-follow-toggle"]',
     "why": "대상 밖 기존 결함: 일반 세션 채팅의 자동 스크롤 단추가 마지막 말풍선 위에 뜸"},
)
def route_sessions(page, cards, fail=False):
    failure_pending = [fail]

    def timeline(route):
        if failure_pending[0]:
            failure_pending[0] = False
            return route.fulfill(status=503, json={"error": "불러오기 실패"})
        turns = [("user_message", "카드 작업대와 알림 말풍선을 함께 정리해 주세요."),
                 ("assistant_message", "목록과 상세를 유지하고 세션 채팅을 오른쪽에 표시했습니다. 좁은 화면에서도 선택한 카드를 유지합니다."),
                 ("user_message", "세 화면 폭에서 동작을 확인해 주세요."),
                 ("assistant_message", "작업을 확인했습니다. 넓은 화면과 좁은 화면의 배치와 입력을 확인했습니다.")]
        messages = [{"id": index + 1, "parent_event_id": None, "event_type": kind, "created_at": ago(2 - index / 4),
                     "payload": {"content": body, "text": body}} for index, (kind, body) in enumerate(turns)]
        return route.fulfill(json={"messages": messages, "next_cursor": None})

    sessions = [{"agentSessionId": card["assigneeSessionId"], "displayName": card["title"], "status": "completed",
                 "eventCount": 2, "createdAt": ago(30), "updatedAt": ago(1), "nodeId": card["nodeId"],
                 "agentId": "seosoyoung", "agentName": "서소영", "folderId": "desk-folder"}
                for card in cards if card.get("assigneeSessionId")]
    path = lambda url: urlsplit(url).path
    page.route(lambda url: path(url) == "/api/sessions", lambda route: route.fulfill(json={"sessions": sessions, "total": len(sessions)}))
    page.route(lambda url: path(url) == "/api/sessions/stream", lambda route: route.fulfill(content_type="text/event-stream", body="event: session_list\ndata: " + json.dumps({"type": "session_list", "sessions": sessions, "total": len(sessions)}, ensure_ascii=False) + "\n\n"))
    for session in sessions:
        sid = session["agentSessionId"]
        page.route(lambda url, target=f"/api/sessions/{sid}": path(url) == target, lambda route, row=session: route.fulfill(json={"session": row, **row}))
        page.route(lambda url, target=f"/api/sessions/{sid}/timeline": path(url) == target,
                   timeline)


def open_desk(page, ctx, card="desk-2120", long=False, fail=False):
    cards = desk_cards(LONG_TITLE if long else None)
    fake = prepare(page, ctx, cards, UNREAD, ctx["width"])
    page.add_init_script("""document.addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style');
      style.textContent = '[data-testid="v3-session-stream-retry"] { display: none !important; }';
      document.head.append(style);
    });""")
    route_sessions(page, cards, fail)
    files_fixture(page)
    page.goto(f"{ctx['base_url']}/", wait_until="domcontentloaded")
    expect(page.get_by_test_id("v3-global-toolbar")).to_be_visible(timeout=120000)
    page.locator(f'.v3-card-board [data-card-id="{card}"] .v3-postit-open').click()
    settled(page)
    return fake

def chat(page):
    return page.get_by_test_id("v3-card-session-chat")

def toggle(page):
    return page.locator("[data-card-chat-toggle]")

def open_chat(page, wait=True):
    toggle(page).click()
    expect(chat(page)).to_be_visible()
    if wait:
        expect(chat(page)).to_contain_text("작업을 확인했습니다.", timeout=30000)

def three(page, ctx):
    open_desk(page, ctx)
    open_chat(page)
    expect(detail(page).get_by_test_id("card-evidence-strip")).to_be_visible()
    expect(page.get_by_test_id("v3-card-rail")).to_be_visible()
    assert detail(page).bounding_box()["x"] < chat(page).bounding_box()["x"]

def fullscreen(page, ctx):
    three(page, ctx)
    title = chat(page).locator(".v3-chat-session-title").inner_text()
    chat(page).get_by_role("button", name="전체 화면으로 보기").click()
    expect(page.get_by_test_id("v3-card-workspace")).to_have_count(0)
    session = page.locator(".v3-workspace .v3-chat-pane")
    expect(session).to_be_visible()
    expect(session.locator(".v3-chat-session-title")).to_have_text(title)
    expect(session).to_contain_text("작업을 확인했습니다.", timeout=30000)
    note(ctx, session_title=title, card_workspace="닫힘")


def closed(page, ctx):
    open_desk(page, ctx)
    open_chat(page)
    chat(page).get_by_role("button", name="채팅 닫기").click()
    expect(toggle(page)).to_be_visible()
    expect(chat(page)).to_have_count(0)
    assert round(page.get_by_test_id("v3-card-rail").bounding_box()["x"]) == 511
    assert round(detail(page).bounding_box()["x"]) == 911


def assigned(page, ctx):
    open_desk(page, ctx)
    expect(toggle(page)).to_be_visible()
    expect(chat(page)).to_have_count(0)


def no_assignee(page, ctx):
    open_desk(page, ctx, "desk-2117")
    expect(toggle(page)).to_have_count(0)


def edge(page, ctx):
    three(page, ctx)
    page.get_by_test_id("v3-card-workspace-divider").hover()


def middle(page, ctx):
    open_desk(page, ctx)
    open_chat(page)
    expect(page.get_by_test_id("v3-card-rail")).to_have_count(0)
    expect(page.locator("[data-card-list-toggle]")).to_be_visible()


def drawer(page, ctx):
    middle(page, ctx)
    page.locator("[data-card-list-toggle]").click()
    expect(page.locator(".v3-card-rail-drawer")).to_be_visible()


def cover(page, ctx):
    open_desk(page, ctx)
    open_chat(page)
    expect(page.locator('[data-card-chat="cover"]')).to_be_visible()
    assert detail(page).evaluate("el => !!el.closest('[inert]')")


def cover_closed(page, ctx):
    cover(page, ctx)
    chat(page).get_by_role("button", name="채팅 닫기").click()
    expect(detail(page)).to_be_visible()
    expect(toggle(page)).to_be_visible()


def change_card(page, ctx):
    three(page, ctx)
    page.locator('[data-testid="v3-card-rail"] [data-card-id="desk-2098"]').click()
    expect(chat(page)).to_contain_text("세션 묶음")


def begin_change(page, ctx, target):
    fake = open_desk(page, ctx)
    open_chat(page)
    if ctx["width"] == 1200:
        page.locator("[data-card-list-toggle]").click()
        scope = page.locator(".v3-card-rail-drawer")
    else:
        scope = page.get_by_test_id("v3-card-rail")
    fake.hold_detail = True
    page.evaluate(RECORD_COLUMNS)
    scope.locator(f'[data-card-id="{target}"]').click()
    page.wait_for_timeout(400)
    page.screenshot(path=str(ctx["out"] / f"during-{ctx['name']}-{ctx['width']}-{ctx['theme']}.png"))
    assert fake.held, "새 카드 상세 응답을 붙잡지 못함"
    frames = page.evaluate("() => window.__card2187frames")
    assert_columns(frames, ctx["width"])
    expect(chat(page).get_by_role("status", name="대화를 불러오는 중")).to_be_visible()
    expect(chat(page).locator(".v3-chat-session-title")).not_to_have_text("선택된 세션 없음")
    return fake, frames


def switch_pending(page, ctx):
    fake, frames = begin_change(page, ctx, "desk-2098")
    release_detail(fake)
    expect(chat(page)).to_contain_text("세션 묶음", timeout=30000)
    frames = page.evaluate("() => window.__card2187frames")
    assert_columns(frames, ctx["width"])
    if ctx["width"] == 1200:
        page.locator("[data-card-list-toggle]").click()
        scope = page.locator(".v3-card-rail-drawer")
    else:
        scope = page.get_by_test_id("v3-card-rail")
    page.evaluate(RECORD_COLUMNS)
    scope.locator('[data-card-id="desk-2120"]').click()
    expect(chat(page)).to_contain_text("PAS 카드 작업대")
    page.wait_for_timeout(200)
    back = page.evaluate("() => window.__card2187frames")
    expected = (435, 964) if ctx["width"] == 1440 else (16, 724)
    assert back and all(frame["mode"] == "column" and (frame["detail"], frame["chat"]) == expected for frame in back), back
    note(ctx, frames=frames, cached_return=back, new_session="세션 묶음 읽기의 출력 예산 안내")


def switch_no_assignee(page, ctx):
    fake, frames = begin_change(page, ctx, "desk-2117")
    release_detail(fake)
    expect(chat(page)).to_have_count(0)
    expect(detail(page)).to_contain_text("첨부 이미지 보기")
    page.wait_for_timeout(100)
    modes = page.evaluate("() => window.__card2187frames.map(frame => frame.mode)")
    assert "column" in modes and None in modes and modes == sorted(modes, key=lambda mode: mode is None), modes
    note(ctx, frames=frames, modes=modes, final="담당 없음 확인 뒤 2패널로 한 번 전환")


def uncached(page, ctx):
    cards = desk_cards()
    prepare(page, ctx, cards, UNREAD, ctx["width"])
    route_sessions(page, cards)
    files_fixture(page)
    rows = {card["assigneeSessionId"]: {"agentSessionId": card["assigneeSessionId"], "displayName": card["title"], "status": "completed", "eventCount": 2,
            "createdAt": ago(30), "updatedAt": ago(1), "nodeId": card["nodeId"], "agentId": "seosoyoung", "agentName": "서소영", "folderId": "desk-folder"}
            for card in cards if card.get("assigneeSessionId")}
    held = []
    def sessions(route):
        query = parse_qs(urlsplit(route.request.url).query)
        ids = [part for key, values in query.items() if "id" in key.lower() for value in values for part in value.split(",")]
        picked = [rows[session_id] for session_id in ids if session_id in rows]
        if picked:
            held.append((route, picked))
        else:
            route.fulfill(json={"sessions": [], "total": 0})
    page.route(lambda url: urlsplit(url).path == "/api/sessions", sessions)
    page.route(lambda url: urlsplit(url).path == "/api/sessions/stream", lambda route: route.fulfill(content_type="text/event-stream", body='event: session_list\ndata: {"type":"session_list","sessions":[],"total":0}\n\n'))
    page.goto(f"{ctx['base_url']}/", wait_until="domcontentloaded")
    expect(page.get_by_test_id("v3-global-toolbar")).to_be_visible(timeout=120000)
    page.locator('.v3-card-board [data-card-id="desk-2120"] .v3-postit-open').click()
    settled(page)
    page.wait_for_timeout(500)
    assert held, "담당 세션 조회를 붙잡지 못함"
    toggle(page).evaluate(UNCACHED_FIRST_FRAME)
    toggle(page).click()
    page.wait_for_function("() => !!window.__uncachedFirstFrame")
    first = page.evaluate("() => window.__uncachedFirstFrame")
    assert first == {"mode": "column", "loading": True, "toggle": False}, first
    page.screenshot(path=str(ctx["out"] / f"uncached-loading-{ctx['width']}-{ctx['theme']}.png"))
    expect(page.locator('[data-card-chat="column"]')).to_be_visible()
    expect(chat(page).get_by_role("status", name="대화를 불러오는 중")).to_be_visible()
    expect(toggle(page)).to_have_count(0)
    for route, picked in held:
        route.fulfill(json={"sessions": picked, "total": len(picked)})
    expect(chat(page).locator("textarea")).to_be_focused(timeout=30000)
    expect(chat(page)).to_contain_text("작업을 확인했습니다.", timeout=30000)
    settled(page)
    note(ctx, first_frame=first, session_lookup="지연 중 즉시 3열, 응답 뒤 입력 초점")


def cover_files(page, ctx):
    open_desk(page, ctx)
    open_chat(page)
    button = chat(page).get_by_role("button", name="파일", exact=True)
    button.evaluate(FILES_FIRST_FRAME)
    button.click()
    page.wait_for_function("() => typeof window.__filesFirstFrame === 'boolean'")
    assert page.evaluate("() => window.__filesFirstFrame"), "파일 판의 첫 프레임이 덮여 있음"
    page.screenshot(path=str(ctx["out"] / f"files-open-{ctx['width']}-{ctx['theme']}.png"))
    assert_files_on_top(page)
    page.keyboard.press("Escape")
    expect(files_pane(page)).to_have_count(0)
    expect(chat(page)).to_be_visible()
    chat(page).get_by_role("button", name="파일", exact=True).click()
    assert_files_on_top(page)
    files_pane(page).get_by_role("button", name="파일 닫기").click()
    expect(chat(page)).to_be_visible()
    chat(page).get_by_role("button", name="파일", exact=True).click()
    page.keyboard.press("Escape")
    page.keyboard.press("Escape")
    expect(chat(page)).to_have_count(0)
    expect(toggle(page)).to_be_visible()
    page.keyboard.press("Escape")
    expect(page.get_by_test_id("v3-card-workspace")).to_have_count(0)
    note(ctx, hit="파일 판", escape="파일 → 채팅 → 작업대", close="덮기 채팅으로 복귀")


def files_resize(page, ctx):
    three(page, ctx)
    chat(page).get_by_role("button", name="파일", exact=True).click()
    expect(files_pane(page)).to_be_visible()
    page.set_viewport_size({"width": 960, "height": 1000})
    expect(page.locator('[data-card-chat="cover"]')).to_be_visible()
    assert_files_on_top(page)


def enter_fullscreen(page, ctx, keyboard=False):
    open_desk(page, ctx)
    open_chat(page)
    title = chat(page).locator(".v3-chat-session-title").inner_text()
    button = chat(page).get_by_role("button", name="전체 화면으로 보기")
    if keyboard:
        button.focus()
        page.keyboard.press("Enter")
    else:
        button.click()
    expect(page.get_by_test_id("v3-card-workspace")).to_have_count(0)
    session = page.locator(".v3-workspace .v3-chat-pane")
    expect(session).to_be_visible()
    expect(session.locator(".v3-chat-session-title")).to_have_text(title)
    return session


def fullscreen_focus(page, ctx):
    session = enter_fullscreen(page, ctx, keyboard=ctx["name"] == "fullscreen-enter")
    editor = session.locator("textarea")
    expect(editor).to_be_visible()
    expect(editor).to_be_focused(timeout=10000)
    assert editor.evaluate("""el => { const b=el.getBoundingClientRect(), hit=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2); return !!hit && (hit===el || el.contains(hit)); }""")
    page.keyboard.press("Enter")
    expect(page.get_by_test_id("v3-card-workspace")).to_have_count(0)
    note(ctx, focus="일반 세션 입력창", enter="작업대 닫힌 상태 유지")


def normal_header(page, ctx):
    session = enter_fullscreen(page, ctx)
    if ctx["name"] == "normal-header-wide":
        divider = page.locator(".v3-workspace .v3-workspace-divider")
        original_width = session.bounding_box()["width"]
        expect(session.locator("textarea")).to_be_focused()
        divider.focus()
        for _ in range(8):
            page.keyboard.press("ArrowLeft")
        assert session.bounding_box()["width"] >= original_width + 100
    header = session.locator(".v3-chat-header")
    page.screenshot(path=str(ctx["out"] / f"{ctx['name']}-before-check-{ctx['width']}-{ctx['theme']}.png"))
    geometry = header.evaluate("""el => {
      const row=el.querySelector('.v3-chat-title-row'), title=el.querySelector('.v3-chat-session-title strong');
      const pill=el.querySelector('.v3-chat-status'), h=el.getBoundingClientRect(), r=row.getBoundingClientRect(), p=pill.getBoundingClientRect();
      return {header:[h.x,h.y,h.width,h.height],row:[r.x,r.y,r.width,r.height],pill:[p.x,p.y,p.width,p.height],title:[title.clientWidth,title.scrollWidth],text:title.textContent};
    }""")
    note(ctx, **geometry)
    assert geometry["row"][2] >= geometry["header"][2] - 50, geometry
    assert geometry["pill"][1] >= geometry["row"][1] + geometry["row"][3] - 1, geometry
    if ctx["width"] >= 1200:
        assert geometry["title"][1] <= geometry["title"][0] + 1, geometry


def files_header(page, ctx):
    three(page, ctx)
    chat(page).get_by_role("button", name="파일", exact=True).click()
    expect(files_pane(page)).to_be_visible()
    expect(files_pane(page)).to_contain_text("card2187-chat-column")
    geometry = files_pane(page).locator(".v3-chat-header").evaluate("""el => {
      const box = e => {const r=e.getBoundingClientRect(); return [r.x,r.y,r.width,r.height].map(Math.round)};
      return {header:box(el), title:box(el.querySelector('.v3-session-files-title')),
        buttons:[...el.querySelectorAll('button')].map(box)};
    }""")
    note(ctx, **geometry)
    assert geometry == {"header": [436, 17, 511, 57], "title": [456, 35, 387, 20],
                        "buttons": [[853, 29, 32, 32], [895, 29, 32, 32]]}, geometry


def pas_card(page, ctx):
    fake = open_pas(page, ctx)
    route_sessions(page, list(fake.cards.values()))
    files_fixture(page)
    open_from_list(page, "desk-2120")
    open_chat(page)
    expect(chat(page).get_by_role("button", name="전체 화면으로 보기")).to_have_count(0)


def focus(page, ctx):
    open_desk(page, ctx)
    open_chat(page)
    expect(chat(page).locator("textarea")).to_be_focused()
    chat(page).get_by_role("button", name="채팅 닫기").click()
    expect(toggle(page)).to_be_focused()


def keyboard(page, ctx):
    cover(page, ctx)
    for _ in range(12):
        page.keyboard.press("Tab")
        assert page.evaluate("() => !document.activeElement.closest('[inert]')")
    page.keyboard.press("Escape")
    expect(chat(page)).to_have_count(0)
    expect(detail(page)).to_be_visible()
    page.keyboard.press("Escape")
    expect(page.get_by_test_id("v3-card-workspace")).to_have_count(0)


def keyboard_layers(page, ctx):
    middle(page, ctx)
    detail(page).get_by_role("button", name="지시 적기", exact=True).click()
    editor = detail(page).locator(".v3-card-composer-slot textarea")
    expect(editor).to_be_focused()
    editor.fill("입력 중인 지시")
    page.keyboard.press("Escape")
    expect(editor).to_have_count(0)
    expect(chat(page)).to_be_visible()
    page.locator("[data-card-list-toggle]").click()
    expect(page.locator(".v3-card-rail-drawer")).to_be_visible()
    page.keyboard.press("Escape")
    expect(page.locator(".v3-card-rail-drawer")).to_have_count(0)
    expect(chat(page)).to_be_visible()
    page.keyboard.press("Escape")
    expect(chat(page)).to_have_count(0)
    page.keyboard.press("Escape")
    expect(page.get_by_test_id("v3-card-workspace")).to_have_count(0)


def tab_order(page, ctx):
    three(page, ctx)
    page.get_by_test_id("v3-card-workspace-left-divider").focus()
    regions = []
    for _ in range(80):
        region = page.evaluate("""() => {
          const el = document.activeElement;
          if (el.matches('[data-testid="v3-card-workspace-left-divider"]')) return 'start';
          if (el.closest('[data-testid="v3-card-rail"]') || el.matches('[data-testid="v3-card-rail-resizer"]')) return 'rail';
          if (el.closest('[data-testid="card-detail"]') || el.matches('[data-testid="v3-card-workspace-divider"]')) return 'detail';
          if (el.closest('[data-testid="v3-card-session-chat"]')) return 'chat';
          return 'outside';
        }""")
        regions.append(region)
        page.keyboard.press("Tab")
        if page.get_by_test_id("v3-card-workspace-left-divider").evaluate("el => el === document.activeElement"):
            break
    assert regions[0] == "start" and regions[-1] == "chat" and "outside" not in regions, regions
    ordered = [region for region in regions if region != "start"]
    assert ordered == sorted(ordered, key=["rail", "detail", "chat"].index), regions
    note(ctx, regions=regions)


def long_text(page, ctx):
    open_desk(page, ctx, long=True)
    open_chat(page)
    assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth")
    assert chat(page).locator(".v3-chat-session-title").evaluate("el => el.clientWidth > 0 && el.getBoundingClientRect().right <= innerWidth")


def failure_view(page, ctx):
    open_desk(page, ctx, fail=True)
    open_chat(page, wait=False)
    expect(chat(page).get_by_role("button", name="다시 시도")).to_be_visible()


def failure(page, ctx):
    failure_view(page, ctx)
    retry = chat(page).get_by_role("button", name="다시 시도")
    retry.click()
    expect(chat(page)).to_contain_text("작업을 확인했습니다.")


def resize(page, ctx):
    three(page, ctx)
    editor = chat(page).locator("textarea")
    editor.fill("입력 중인 글")
    for width, mode in [(1200, "column"), (960, "cover"), (1440, "column")]:
        page.set_viewport_size({"width": width, "height": 900})
        expect(page.locator(f'[data-card-chat="{mode}"]')).to_be_visible()
        expect(editor).to_have_value("입력 중인 글")
    note(ctx, widths=[1440, 1200, 960, 1440], draft=editor.input_value())


def scenario(probe):
    process, base = start_vite()
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce")
    base_allow = COVERED + DETAIL_ALLOW + CHAT_EDGE + FILES_ALLOW
    for name, fn, widths, themes, allow in [
        ("three", three, [1440], ["light", "dark"], base_allow),
        ("fullscreen", fullscreen, [1440], ["light"], base_allow + FULLSCREEN_CHAT),
        ("closed", closed, [1440], ["light"], base_allow),
        ("assigned", assigned, [1440, 1200, 960], ["light"], base_allow),
        ("no-assignee", no_assignee, [1440], ["light"], base_allow),
        ("edge", edge, [1440], ["light"], base_allow),
        ("middle", middle, [1200], ["light"], base_allow),
        ("drawer", drawer, [1200], ["light"], base_allow + DRAWER),
        ("cover", cover, [960], ["light"], base_allow),
        ("cover-closed", cover_closed, [960], ["light"], base_allow),
        ("card-change", change_card, [1440], ["light"], base_allow),
        ("switch-pending", switch_pending, [1440, 1200], ["light"], base_allow),
        ("switch-no-assignee", switch_no_assignee, [1440], ["light"], base_allow),
        ("uncached", uncached, [1440], ["light"], base_allow),
        ("cover-files", cover_files, [960], ["light"], base_allow),
        ("files-resize", files_resize, [1440], ["light"], base_allow),
        ("fullscreen-click", fullscreen_focus, [1440, 1200, 960], ["light"], base_allow + FULLSCREEN_CHAT),
        ("fullscreen-enter", fullscreen_focus, [1440, 1200, 960], ["light"], base_allow + FULLSCREEN_CHAT),
        ("normal-header", normal_header, [1440, 900], ["light"], base_allow + FULLSCREEN_CHAT),
        ("normal-header-wide", normal_header, [1440], ["light"], base_allow + FULLSCREEN_CHAT),
        ("files-header", files_header, [1440], ["light"], base_allow),
        ("pas-card", pas_card, [1440], ["light"], base_allow),
        ("op14-focus", focus, [1440], ["light"], base_allow),
        ("op15-keyboard", keyboard, [960], ["light"], base_allow),
        ("op15-layers", keyboard_layers, [1200], ["light"], base_allow),
        ("op15-order", tab_order, [1440], ["light"], base_allow),
        ("op16-long", long_text, [960, 1200], ["light"], base_allow),
        ("failure-view", failure_view, [1440], ["light"], base_allow),
        ("op17-failure", failure, [1440], ["light"], base_allow),
        ("op18-resize", resize, [1440], ["light"], base_allow),
    ]:
        probe.state(name, fn, widths=widths, themes=themes, allow=allow)
