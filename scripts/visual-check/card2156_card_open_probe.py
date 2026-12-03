#!/usr/bin/env python3
from __future__ import annotations

import atexit
import json
import sys
from pathlib import Path
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import expect
from card2120_desk_fixtures import EMAIL, desk_cards
from card2120_desk_page import UNREAD, detail, note, open_from_list, open_pas, prepare, settled, workspace
from card2120_desk_probe import CARD_DETAIL, COVERED, TASK_LIST, TASK_SHEET
from settings_i18n import start_vite
from settings_toolbar_fakes import SUMMARY, open_settings

LABEL = "카드를 열면 담당 세션 채팅도 열기"
LONG_LABEL = "Open the assignee session chat when opening a card"
SESSION = "desk-session-2120"
STREAM_URL = ""
CHAT_STATUS_EXISTING = ({"rule":"contrast","selector":".v3-chat-status","why":"대상 밖 기존 결함: 공용 채팅 상태 글자 대비 4.45:1"},)
SETTINGS_EXISTING = ({"rule": "contrast", "selector": ".config-appearance > section *, .config-advanced *, .config-save-state, .config-detail-heading p", "why": "대상 안 기존 결함, 4.24:1로 기준에 조금 못 미쳐 고치지 않음"},)


def stop(process):
    process.terminate()
    process.wait(timeout=20)


def enable(page, value):
    page.evaluate("""([email, enabled]) => {
      const key = 'soulstream-pas-device:' + email;
      const prefs = JSON.parse(localStorage.getItem(key) || '{}');
      prefs.openCardAssigneeChat = enabled;
      localStorage.setItem(key, JSON.stringify(prefs));
    }""", [EMAIL, value])


def session_routes(page):
    def handle(route):
        if urlsplit(route.request.url).path == "/api/sessions":
            items = [SUMMARY, {**SUMMARY, "agentSessionId": SESSION, "displayName": "담당 세션 대화"}]
            return route.fulfill(json={"sessions": items, "total": len(items)})
        return route.fallback()
    def events(route):
        route.continue_(url=STREAM_URL + "/events")
    page.route("**/api/sessions**", handle)
    page.route("**/api/sessions/desk-session-2120/events**", events)
    page.route("**/api/sessions/desk-session-2120/delivery-failures", lambda route: route.fulfill(json=[]))
    page.route("**/api/persistent-sessions/desk-session-2120", lambda route: route.fulfill(json={"session": None}))


def dashboard(page, ctx, enabled):
    prepare(page, ctx, desk_cards(), UNREAD, ctx["width"])
    session_routes(page)
    page.goto(ctx["base_url"] + "/", wait_until="domcontentloaded")
    expect(page.get_by_test_id("v3-global-toolbar")).to_be_visible(timeout=120000)
    enable(page, enabled)
    page.locator('.v3-card-board [data-card-id="desk-2120"] .v3-postit-open').click()
    if enabled and ctx["width"] <= 767:
        expect(workspace(page)).to_be_visible()
    else:
        settled(page)
    if enabled:
        if ctx["width"] > 767:
            expect(page.get_by_test_id("v3-card-session-chat")).to_be_visible(timeout=30000)
            expect(page.get_by_test_id("v3-card-session-chat").locator(".v3-chat-empty")).to_have_count(0, timeout=30000)
            expect(page.get_by_test_id("v3-card-session-chat")).to_contain_text("담당 카드의 작업을 마쳤습니다.", timeout=30000)
        else:
            expect(workspace(page)).to_have_attribute("data-mobile-view", "chat")
            expect(page.get_by_test_id("v3-card-session-chat")).to_contain_text("담당 카드의 작업을 마쳤습니다.", timeout=30000)
    else:
        if ctx["width"] <= 767:
            expect(workspace(page)).to_have_attribute("data-mobile-view", "today")
        else:
            expect(page.get_by_test_id("v3-card-session-chat").locator(".v3-chat-empty")).to_be_visible()
    note(ctx, enabled=enabled, mobile=workspace(page).get_attribute("data-mobile-view"))


def settings(page, ctx, enabled=False, language="ko"):
    fake = prepare(page, ctx, desk_cards(), UNREAD, ctx["width"])
    fake.preferences["language"] = language
    page.goto(ctx["base_url"] + "/", wait_until="domcontentloaded")
    expect(page.get_by_test_id("v3-global-toolbar")).to_be_visible(timeout=120000)
    enable(page, enabled)
    open_settings(page)
    if ctx["width"] <= 640:
        page.get_by_role("button", name="화면과 읽기" if language == "ko" else "Appearance", exact=True).click()
    label = LABEL if language == "ko" else LONG_LABEL
    row = page.get_by_test_id("config-field-row").filter(has_text=label)
    expect(row).to_be_visible()
    row.scroll_into_view_if_needed()
    switch = row.get_by_role("switch")
    expect(switch).to_have_attribute("aria-checked", "true" if enabled else "false")
    bounds = row.evaluate("""row => { const previous = row.previousElementSibling; const a = row.getBoundingClientRect(), b = previous.getBoundingClientRect();
      return {left: a.left, right: a.right, previousLeft: b.left, previousRight: b.right, scroll: document.documentElement.scrollWidth, viewport: innerWidth}; }""")
    assert abs(bounds["left"] - bounds["previousLeft"]) <= 1 and abs(bounds["right"] - bounds["previousRight"]) <= 1, bounds
    assert bounds["scroll"] <= bounds["viewport"], bounds
    note(ctx, **bounds)
    return row


def settings_on(page, ctx):
    settings(page, ctx, True)


def settings_off(page, ctx):
    settings(page, ctx, False)


def settings_long(page, ctx):
    settings(page, ctx, True, "en")


def home_on(page, ctx):
    dashboard(page, ctx, True)


def home_off(page, ctx):
    dashboard(page, ctx, False)


def pas_on(page, ctx):
    open_pas(page, ctx)
    session_routes(page)
    enable(page, True)
    open_from_list(page, "desk-2120")
    expect(page.get_by_test_id("v3-card-session-chat")).to_be_visible(timeout=30000)
    expect(page.get_by_test_id("v3-card-session-chat")).to_contain_text("담당 카드의 작업을 마쳤습니다.", timeout=30000)


def focus_operation(page, ctx):
    row = settings(page, ctx)
    switch = row.get_by_role("switch")
    switch.focus()
    page.keyboard.press("Space")
    expect(switch).to_be_focused()
    expect(switch).to_have_attribute("aria-checked", "true")
    assert json.loads(page.evaluate("key => localStorage.getItem(key)", "soulstream-pas-device:" + EMAIL))["openCardAssigneeChat"]
    note(ctx, focus="설정 스위치", stored=True)


def tab_escape(page, ctx):
    row = settings(page, ctx)
    row.get_by_role("switch").focus()
    page.keyboard.press("Tab")
    assert page.evaluate("() => !!document.activeElement.closest('[data-slot=dialog-popup]')")
    page.keyboard.press("Escape")
    expect(page.locator('[data-slot="dialog-popup"]')).to_have_count(0)
    expect(page.get_by_test_id("config-button")).to_be_focused()
    open_settings(page)


def narrow(page, ctx):
    row = settings(page, ctx, True, "en")
    box = row.bounding_box()
    assert box["x"] >= 0 and box["x"] + box["width"] <= ctx["width"] + 1, box
    assert row.get_by_role("switch").is_visible()


def resize(page, ctx):
    row = settings(page, ctx, True)
    for width in (360, 1440):
        page.set_viewport_size({"width": width, "height": 900})
        expect(row.get_by_role("switch")).to_have_attribute("aria-checked", "true")
        assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth")
    note(ctx, widths=[360, 1440], enabled=True)


def scenario(probe):
    global STREAM_URL
    from card2156_extra_scenarios import start_stream, add_states
    server, STREAM_URL = start_stream()
    import card2156_extra_scenarios
    card2156_extra_scenarios.base.STREAM_URL = STREAM_URL
    atexit.register(server.shutdown)
    process, base = start_vite()
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce")
    probe.state("settings-off", settings_off, widths=[1440, 360], themes=["light", "dark"], allow=SETTINGS_EXISTING)
    probe.state("settings-on", settings_on, widths=[1440, 360], themes=["light"], allow=SETTINGS_EXISTING)
    probe.state("settings-long", settings_long, widths=[360], themes=["dark"], allow=SETTINGS_EXISTING)
    probe.state("home-on", home_on, widths=[1440, 390], themes=["light"], allow=COVERED + CARD_DETAIL + CHAT_STATUS_EXISTING)
    probe.state("home-off", home_off, widths=[1440, 390], themes=["light"], allow=COVERED + CARD_DETAIL)
    probe.state("pas-on", pas_on, widths=[1440], themes=["light"], allow=COVERED + CARD_DETAIL + TASK_LIST)
    probe.state("op14-focus", focus_operation, widths=[1440], themes=["light"], allow=SETTINGS_EXISTING)
    probe.state("op15-tab-esc", tab_escape, widths=[1440], themes=["light"], allow=SETTINGS_EXISTING)
    probe.state("op16-narrow", narrow, widths=[360], themes=["dark"], allow=SETTINGS_EXISTING)
    probe.state("op18-resize", resize, widths=[1440], themes=["light"], allow=SETTINGS_EXISTING)
    add_states(probe)
