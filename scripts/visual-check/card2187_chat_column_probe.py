#!/usr/bin/env python3
"""카드 작업대 채팅 열의 반응형 배치와 조작을 확인한다."""
from __future__ import annotations

import atexit
import json
import sys
from pathlib import Path
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import expect
from card2120_desk_fixtures import LONG_TITLE, ago, desk_cards
from card2120_desk_page import UNREAD, detail, note, prepare, settled
from card2120_desk_probe import CARD_DETAIL, CHAT_EDGE, COVERED, DRAWER, stop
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
    prepare(page, ctx, cards, UNREAD, ctx["width"])
    page.add_init_script("""document.addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style');
      style.textContent = '[data-testid="v3-session-stream-retry"] { display: none !important; }';
      document.head.append(style);
    });""")
    route_sessions(page, cards, fail)
    page.goto(f"{ctx['base_url']}/", wait_until="domcontentloaded")
    expect(page.get_by_test_id("v3-global-toolbar")).to_be_visible(timeout=120000)
    page.locator(f'.v3-card-board [data-card-id="{card}"] .v3-postit-open').click()
    settled(page)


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
    base_allow = COVERED + CARD_DETAIL + CHAT_EDGE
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
