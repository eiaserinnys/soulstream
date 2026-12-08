#!/usr/bin/env python3
"""카드 #2344 화면 프로브: 보고 있는 카드를 완료하면 선택이 다음 카드로 옮겨 간다.

python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run scripts/visual-check/card2344_complete_advance_probe.py --out <폴더>
"""
from __future__ import annotations

import atexit
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import expect
from card2120_desk_fixtures import LONG_TITLE, desk_cards
from card2120_desk_page import (ACTIVE, UNREAD, detail, drawer, note, open_dashboard, open_from_list, prepare, rail, resize, row,
                                settled, toggle, workspace)
from card2120_desk_probe import CARD_DETAIL, COVERED, DRAFT_SETTINGS, DRAWER, THEMES, stop
from settings_i18n import start_vite
from settings_toolbar_fakes import SESSION_ID

TITLES = {card["id"]: card["title"] for card in desk_cards()}
FAILED_POST = ({"rule": "console-error", "selector": "console", "why": "의도한 완료 POST 503 응답의 브라우저 기록"},)


def open_pas(page, ctx, cards=None, unread=UNREAD):
    fake = prepare(page, ctx, desk_cards() if cards is None else cards, unread, ctx["width"])
    page.goto(f"{ctx['base_url']}/persistent/{SESSION_ID}", wait_until="domcontentloaded", timeout=120000)
    expect(page.get_by_role("button", name="작업 목록", exact=True)).to_be_enabled(timeout=120000)
    expect(page.get_by_text("지금 진행 중인 카드 상황을 알려 줘.")).to_be_visible()
    return fake


def shot(page, ctx):
    page.wait_for_timeout(400)
    folder = ctx["out"] / "acted"
    folder.mkdir(parents=True, exist_ok=True)
    page.screenshot(path=str(folder / f"{ctx['name']}-{ctx['width']}-{ctx['theme']}.png"))


def decide_complete(page):
    detail(page).get_by_test_id("card-decide-bar").get_by_role("button", name="완료", exact=True).click()


def menu_complete(page):
    detail(page).get_by_role("button", name="상태 변경 메뉴").click()
    page.locator("[data-card-status-picker]").get_by_role("button", name="완료", exact=True).click()


def acted(page, ctx, fake, card_id, act, status="done"):
    with page.expect_response(lambda response: response.url.endswith(f"/api/cards/{card_id}/status")):
        act(page)
    shot(page, ctx)
    if status:
        assert fake.cards[card_id]["status"] == status, fake.cards[card_id]["status"]


def focused(page, ctx, **expected):
    page.wait_for_timeout(200)
    seen = page.evaluate(ACTIVE)
    note(ctx, focus=seen)
    assert seen["label"] != "body" and seen["visible"], seen
    for key, value in expected.items():
        assert seen[key] == value, (key, seen)
    return seen


def selected(page, card_id):
    expect(row(page, card_id)).to_have_attribute("aria-current", "true")
    expect(rail(page).locator('[aria-current="true"]')).to_have_count(1)
    archived = rail(page).locator('[data-rail-group="archived"]')
    expect(archived.locator("button[aria-expanded]")).to_have_attribute("aria-expanded", "false")
    expect(archived.locator(".v3-card-unread-dot")).to_have_count(0)


def moved_beside_list(page, card_id):
    expect(detail(page).locator("h1")).to_contain_text(TITLES[card_id])
    selected(page, card_id)
    expect(page.locator("[data-card-status-picker]")).to_have_count(0)
    expect(row(page, card_id)).to_be_focused()


def pas_decide(page, ctx):
    fake = open_pas(page, ctx)
    open_from_list(page, "desk-2120")
    acted(page, ctx, fake, "desk-2120", decide_complete)
    moved_beside_list(page, "desk-2117")
    focused(page, ctx, region="rail")


def dashboard_menu(page, ctx):
    fake = open_dashboard(page, ctx, desk_cards())
    acted(page, ctx, fake, "desk-2120", menu_complete)
    moved_beside_list(page, "desk-2117")
    focused(page, ctx, region="rail")


def last_candidate(page, ctx):
    fake = open_pas(page, ctx)
    open_from_list(page, "desk-2117")
    acted(page, ctx, fake, "desk-2117", menu_complete)
    moved_beside_list(page, "desk-2120")
    focused(page, ctx, region="rail")


def pas_only_card(page, ctx):
    fake = open_pas(page, ctx, cards=desk_cards()[:1], unread=())
    open_from_list(page, "desk-2120")
    acted(page, ctx, fake, "desk-2120", decide_complete)
    expect(workspace(page)).to_have_count(0)
    focused(page, ctx, workspace=False)


def dashboard_only_card(page, ctx):
    fake = open_dashboard(page, ctx, desk_cards()[:1])
    acted(page, ctx, fake, "desk-2120", menu_complete)
    expect(workspace(page)).to_have_count(0)
    focused(page, ctx, workspace=False)


def narrow(page, ctx):
    cards = desk_cards()
    next(card for card in cards if card["id"] == "desk-2117")["title"] = LONG_TITLE
    fake = open_pas(page, ctx, cards=cards)
    open_from_list(page, "desk-2120")
    acted(page, ctx, fake, "desk-2120", decide_complete)
    expect(detail(page).locator("h1")).to_contain_text(LONG_TITLE)
    expect(drawer(page)).to_have_count(0)
    focused(page, ctx, region="detail")
    for width in (360, ctx["width"]):
        resize(page, width)
        settled(page)
        page.wait_for_timeout(300)
        overflow = page.evaluate("() => [document.documentElement.scrollWidth, innerWidth]")
        assert overflow[0] <= overflow[1], overflow
    toggle(page).click()
    selected(page, "desk-2117")


def post_failure(page, ctx):
    fake = open_pas(page, ctx)
    page.route("**/api/cards/desk-2120/status", lambda route: route.fulfill(status=503, json={}))
    open_from_list(page, "desk-2120")
    acted(page, ctx, fake, "desk-2120", decide_complete, status="review")
    expect(page.locator('[data-slot="toast-title"]')).to_be_visible()
    expect(rail(page).locator('[data-rail-group="review"] [data-card-id="desk-2120"]')).to_be_visible()
    moved_beside_list(page, "desk-2117")
    focused(page, ctx, region="rail")
    row(page, "desk-2120").click()
    expect(detail(page).get_by_test_id("card-decide-bar").get_by_role("button", name="완료", exact=True)).to_be_enabled()


def keyboard_menu(page):
    trigger = detail(page).get_by_role("button", name="상태 변경 메뉴")
    trigger.focus()
    page.keyboard.press("Enter")
    expect(page.locator('[data-card-status-picker] button[aria-pressed="true"]')).to_be_focused()
    return trigger


def keyboard_complete(page):
    keyboard_menu(page)
    page.locator("[data-card-status-picker]").get_by_role("button", name="완료", exact=True).focus()
    page.keyboard.press("Enter")


def tab_and_escape(page, ctx):
    fake = open_dashboard(page, ctx, desk_cards())
    acted(page, ctx, fake, "desk-2120", keyboard_complete)
    moved_beside_list(page, "desk-2117")
    trigger = keyboard_menu(page)
    page.keyboard.press("Escape")
    expect(page.locator("[data-card-status-picker]")).to_have_count(0)
    expect(trigger).to_be_focused()
    expect(detail(page).locator("h1")).to_contain_text(TITLES["desk-2117"])
    page.keyboard.press("Tab")
    focused(page, ctx, workspace=True, region="detail")
    page.keyboard.press("Escape")
    expect(workspace(page)).to_have_count(0)
    focused(page, ctx, workspace=False)


def window_resize(page, ctx):
    fake = open_pas(page, ctx)
    open_from_list(page, "desk-2120")
    acted(page, ctx, fake, "desk-2120", decide_complete)
    moved_beside_list(page, "desk-2117")
    resize(page, 390)
    settled(page)
    expect(detail(page).locator("h1")).to_contain_text(TITLES["desk-2117"])
    toggle(page).click()
    selected(page, "desk-2117")
    resize(page, ctx["width"])
    expect(drawer(page)).to_have_count(0)
    selected(page, "desk-2117")


def scenario(probe):
    process, base = start_vite()
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce")
    base_allow = COVERED + CARD_DETAIL + DRAFT_SETTINGS
    for name, fn, width, allow in (
        ("pas-decide-complete", pas_decide, 1440, base_allow),
        ("dashboard-menu-complete", dashboard_menu, 1440, base_allow),
        ("last-candidate-complete", last_candidate, 1440, base_allow),
        ("pas-only-card-complete", pas_only_card, 1440, base_allow),
        ("dashboard-only-card-complete", dashboard_only_card, 1440, base_allow),
        ("narrow-drawer-complete", narrow, 390, base_allow + DRAWER),
        ("complete-post-failure", post_failure, 1440, base_allow + FAILED_POST),
        ("tab-escape-after-complete", tab_and_escape, 1440, base_allow),
        ("resize-after-complete", window_resize, 1440, base_allow + DRAWER),
    ):
        probe.state(name, fn, widths=[width], themes=THEMES, allow=allow)
