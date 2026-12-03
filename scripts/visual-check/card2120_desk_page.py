#!/usr/bin/env python3
"""card2120_desk_probe.py의 상태들이 함께 쓰는 화면 열기와 위치 찾기."""
from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import expect
from card2120_desk_fixtures import EMAIL, DeskFake, ago, desk_cards
from settings_toolbar_fakes import SESSION_ID

# 서비스 워커를 쓰지 않는 등록 대역. 막아 두기만 하면 앱의 등록 코드가 pageerror를 낸다.
NO_SERVICE_WORKER = """Object.defineProperty(navigator.serviceWorker, "register", {configurable: true,
  value: async () => ({update: async () => undefined, active: null, installing: null,
    addEventListener: () => undefined, removeEventListener: () => undefined})});
Object.defineProperty(navigator.serviceWorker, "controller", {configurable: true, get: () => null});"""
# 감사는 고정 요소를 숨겼다가 다시 보이며 조각 그림을 찍는다. 전환이 남아 있으면 되돌아오는 중간 색을 읽는다.
NO_TRANSITIONS = """document.addEventListener("DOMContentLoaded", () => {
  const style = document.createElement("style");
  style.textContent = "*, *::before, *::after { transition: none !important; }";
  document.head.append(style);
});"""
IMAGES_READY = "() => [...document.images].filter(image => image.loading !== 'lazy').every(image => image.complete)"
UNREAD = ("desk-2120", "desk-2098", "desk-2111")
ANIMATIONS_DONE = """() => Promise.all(document.getAnimations()
  .filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime))
  .map(animation => animation.finished.catch(() => null)))"""
ACTIVE = """() => {
  const element = document.activeElement;
  const box = element.getBoundingClientRect();
  const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  const region = element.matches('.v3-card-workspace-left-divider') ? 'divider'
    : element.closest('[data-testid="v3-card-rail"]') ? 'rail'
    : element.closest('[data-testid="card-detail"]') ? 'detail' : 'outside';
  return {
    label: element.getAttribute('aria-label') || element.getAttribute('placeholder') ||
      (element === document.body ? 'body' : element.textContent.trim().slice(0, 40) || element.tagName),
    region,
    workspace: !!element.closest('[data-testid="v3-card-workspace"]'),
    drawer: !!element.closest('.v3-card-rail-drawer'),
    visible: box.width > 0 && box.height > 0 && box.left >= -1 && box.right <= innerWidth + 1 &&
      getComputedStyle(element).visibility === 'visible' && !element.closest('[hidden], [inert]') &&
      !!hit && (element.contains(hit) || hit.contains(element)),
  };
}"""


def height_for(width):
    return 844 if width <= 640 else 900


def resize(page, width):
    page.set_viewport_size({"width": width, "height": height_for(width)})


def note(ctx, **values):
    folder = ctx["out"] / "observations"
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"{ctx['name']}-{ctx['width']}-{ctx['theme']}.json"
    path.write_text(json.dumps(values, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def shell(page):
    return page.get_by_test_id("persistent-session-screen")


def notice(page):
    return page.get_by_test_id("persistent-card-notice")


def task_list(page):
    return page.get_by_test_id("persistent-session-task-list")


def workspace(page):
    return page.get_by_test_id("v3-card-workspace")


def detail(page):
    return page.get_by_test_id("card-detail")


def rail(page):
    return page.get_by_test_id("v3-card-rail")


def row(page, card_id):
    return rail(page).locator(f'[data-card-id="{card_id}"]')


def toggle(page):
    return page.locator("[data-card-list-toggle]")


def drawer(page):
    return page.get_by_role("dialog", name="카드 목록")


def settled(page):
    expect(detail(page)).to_be_visible()
    expect(workspace(page)).not_to_have_attribute("data-card-width-px", "0")
    page.evaluate(ANIMATIONS_DONE)
    page.evaluate("() => document.fonts.ready")
    page.wait_for_function(IMAGES_READY)


def prepare(page, ctx, cards, unread, width):
    fake = DeskFake(cards)
    resize(page, width)
    seen = {card["id"]: ago(0) for card in cards if card["id"] not in unread}
    storage = {
        "soul-dashboard-theme": ctx["theme"], "ls.webglGlass": "0", "soul-language": "ko",
        "soulstream-pas-device:" + EMAIL: json.dumps({"openOnStart": False, "lastSessionId": None, "showWeeklyUsage": False,
                                                      "weeklyUsageNodeSelection": None}),
        "soulstream:card-status-seen:v1:" + EMAIL: json.dumps({"baseline": "2020-01-01T00:00:00.000Z", "seen": seen}),
    }
    page.add_init_script(NO_SERVICE_WORKER)
    page.add_init_script(NO_TRANSITIONS)
    page.add_init_script(f"for (const [key, value] of Object.entries({json.dumps(storage)})) localStorage.setItem(key, value);")
    page.route("**/api/**", fake.handle)
    page.route("**/cogito/**", fake.handle)
    page.set_default_timeout(30000)
    return fake


def open_pas(page, ctx, cards=None, unread=UNREAD, width=None):
    width = width or ctx["width"]
    fake = prepare(page, ctx, desk_cards() if cards is None else cards, unread, width)
    page.goto(f"{ctx['base_url']}/persistent/{SESSION_ID}", wait_until="domcontentloaded")
    expect(page.get_by_role("button", name="작업 목록", exact=True)).to_be_enabled(timeout=120000)
    expect(page.get_by_text("지금 진행 중인 카드 상황을 알려 줘.")).to_be_visible()
    page.evaluate("() => document.fonts.ready")
    page.wait_for_function(IMAGES_READY)
    if width >= 1180:
        expect(notice(page)).to_be_visible()
    return fake


def open_task_list(page):
    page.get_by_role("button", name="작업 목록", exact=True).click()
    expect(task_list(page).locator("[data-card-id]").first).to_be_visible()


def open_from_list(page, card_id):
    open_task_list(page)
    task_list(page).locator(f'[data-card-id="{card_id}"]').click()
    settled(page)


def open_from_notice(page):
    notice(page).click()
    settled(page)


def unread_rows(scope):
    return scope.locator("[data-card-id]").filter(has=scope.page.locator(".v3-card-unread-dot")).evaluate_all(
        "rows => rows.map(row => row.getAttribute('data-card-id')).sort()")


def open_dashboard(page, ctx, cards):
    fake = prepare(page, ctx, cards, UNREAD, ctx["width"])
    page.goto(f"{ctx['base_url']}/", wait_until="domcontentloaded")
    expect(page.get_by_test_id("v3-global-toolbar")).to_be_visible(timeout=120000)
    page.locator('.v3-card-board [data-card-id="desk-2120"] .v3-postit-open').click()
    settled(page)
    expect(detail(page).get_by_test_id("card-now-panel")).to_have_count(0)
    expect(rail(page)).to_have_count(0)
    expect(detail(page).get_by_test_id("card-evidence-strip")).to_be_visible()
    bar = detail(page).get_by_test_id("card-decide-bar")
    expect(bar.get_by_role("button", name="완료", exact=True)).to_be_visible()
    page.wait_for_timeout(300)
    frame, box = detail(page).bounding_box(), bar.bounding_box()
    assert box["x"] >= frame["x"] and box["x"] + box["width"] <= frame["x"] + frame["width"] + 0.5, (frame, box)
    return fake
