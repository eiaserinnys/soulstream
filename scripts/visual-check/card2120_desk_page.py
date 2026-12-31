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
    : element.matches('.v3-card-rail-resizer') || element.closest('[data-testid="v3-card-rail"]') ? 'rail'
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


DESK_COLUMNS = """() => {
  const box = element => element.getBoundingClientRect();
  const lines = elements => new Set([...elements].map(element => Math.round(box(element).top + box(element).height / 2))).size;
  const detail = document.querySelector('[data-testid="card-detail"]');
  const title = detail.querySelector('h1');
  const chip = detail.querySelector('header [data-slot="status-chip"]');
  const owner = chip.closest('button') || chip;
  const c = box(chip);
  const covering = [...detail.querySelectorAll('button')].filter(button => button !== owner).filter(button => {
    const b = box(button);
    return b.left < c.right - 0.5 && b.right > c.left + 0.5 && b.top < c.bottom - 0.5 && b.bottom > c.top + 0.5;
  }).map(button => button.getAttribute('aria-label') || button.textContent.trim());
  const rail = box(document.querySelector('[data-testid="v3-card-rail"]'));
  const divider = box(document.querySelector('[data-testid="v3-card-workspace-left-divider"]'));
  const pane = box(detail);
  return {
    detail: Math.round(pane.width), title: [title.scrollHeight, title.clientHeight], covering,
    chipShown: [c.left + 2, c.right - 2].every(x => owner.contains(document.elementFromPoint(x, c.top + c.height / 2))),
    tabLines: lines(detail.querySelectorAll('[role="tab"]')),
    decideLines: lines(detail.querySelectorAll('[data-testid="card-decide-bar"] button')),
    page: [document.documentElement.scrollWidth, innerWidth], margins: [Math.round(rail.left), Math.round(innerWidth - pane.right)],
    beside: rail.right <= pane.left, divider: [Math.round(divider.left), Math.round(divider.right)],
  };
}"""


def assert_desk_columns(page, ctx):
    page.wait_for_timeout(300)
    seen = page.evaluate(DESK_COLUMNS)
    note(ctx, **seen)
    assert seen["title"][0] <= seen["title"][1], ("제목 말줄임", seen)
    assert not seen["covering"] and seen["chipShown"], ("상태 칩 가림", seen)
    assert seen["tabLines"] == 1 and (ctx["width"] < 1024 or seen["decideLines"] == 1), ("탭이나 결재 단추 줄바꿈", seen)
    assert seen["page"][0] <= seen["page"][1] and seen["beside"], ("가로 넘침", seen)
    assert seen["divider"][0] >= 0 and seen["divider"][1] <= seen["page"][1], ("폭 손잡이", seen)
    # 시트가 창을 채우는 820에서만 좌우 여백을 맞춘다. 더 넓으면 1440과 같이 오른쪽에 붙는다.
    if ctx["width"] == 820:
        assert abs(seen["margins"][0] - seen["margins"][1]) <= 8, ("바깥 여백", seen)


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


def appearance_for_theme(theme):
    if theme == "dark":
        return "dark"
    if theme in ("light", "solarized-light"):
        return "solarized-light"
    raise ValueError(f"unsupported theme: {theme!r}")


def preferences_route(ctx, *, email=EMAIL, base_preferences=None):
    appearance = appearance_for_theme(ctx["theme"])
    prefs = {"appearance": appearance, "wallpaper": {"mode": "bokeh"}, "language": "ko"}
    if base_preferences:
        prefs.update(base_preferences)
    prefs["appearance"] = appearance

    def handle(route):
        if route.request.method == "PUT":
            prefs.update(route.request.post_data_json or {})
        return route.fulfill(json={"email": email, "preferences": dict(prefs), "hasBackground": False,
                                   "backgroundUrl": None, "updatedAt": None})

    return handle


def assert_skin(page, ctx, *, require_index_design=True, surface_selector=None, timeout=10000):
    appearance = appearance_for_theme(ctx["theme"])
    dark = "true" if appearance == "dark" else "false"
    light = "false" if appearance == "dark" else "true"
    conditions = [
        f"h.classList.contains('dark') === {dark}",
        f"h.hasAttribute('data-solarized-light') === {light}",
    ]
    if require_index_design:
        conditions.append("h.dataset.design === 'index' && h.dataset.look === 'obsidian'")
    if surface_selector:
        bright = "avg >= 180" if appearance != "dark" else "avg <= 60"
        conditions.append(
            "(() => { const el = document.querySelector(" + json.dumps(surface_selector) + ");"
            " if (!el) return false;"
            " const rgb = getComputedStyle(el).backgroundColor.match(/\\d+/g);"
            " if (!rgb || rgb.length < 3) return false;"
            " const avg = (Number(rgb[0]) + Number(rgb[1]) + Number(rgb[2])) / 3;"
            f" return {bright}; }})()"
        )
    page.wait_for_function("() => { const h = document.documentElement; return " + " && ".join(conditions) + "; }",
                           timeout=timeout)


def prepare(page, ctx, cards, unread, width):
    appearance = appearance_for_theme(ctx["theme"])
    fake = DeskFake(cards)
    fake.preferences["appearance"] = appearance
    resize(page, width)
    seen = {card["id"]: ago(0) for card in cards if card["id"] not in unread}
    storage = {
        "soul-dashboard-theme": appearance, "ls.webglGlass": "0", "soul-language": "ko",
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
    assert_skin(page, ctx, require_index_design=False)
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
    assert_skin(page, ctx)
    page.locator('.v3-card-board [data-card-id="desk-2120"] .v3-postit-open').click()
    settled(page)
    expect(detail(page).get_by_test_id("card-now-panel")).to_have_count(0)
    if ctx["width"] < 820:
        toggle(page).click()
    expect(rail(page)).to_be_visible()
    expect(row(page, "desk-2120")).to_have_attribute("aria-current", "true")
    assert_row_visible(page, "desk-2120")
    if ctx["width"] < 820:
        page.keyboard.press("Escape")
    strip = detail(page).get_by_test_id("card-evidence-strip")
    if any(item["evidence"] for item in cards[0].get("items", [])):
        expect(strip).to_be_visible()
    else:
        expect(strip).to_have_count(0)
    bar = detail(page).get_by_test_id("card-decide-bar")
    expect(bar.get_by_role("button", name="완료", exact=True)).to_be_visible()
    page.wait_for_timeout(300)
    frame, box = detail(page).bounding_box(), bar.bounding_box()
    assert box["x"] >= frame["x"] and box["x"] + box["width"] <= frame["x"] + frame["width"] + 0.5, (frame, box)
    return fake


def assert_row_visible(page, card_id):
    bounds = row(page, card_id).evaluate("""element => {
      const row = element.getBoundingClientRect();
      const viewport = element.closest('[data-slot="scroll-area-viewport"]').getBoundingClientRect();
      return {top: row.top, bottom: row.bottom, viewTop: viewport.top, viewBottom: viewport.bottom};
    }""")
    assert bounds["top"] >= bounds["viewTop"] - 1 and bounds["bottom"] <= bounds["viewBottom"] + 1, bounds
