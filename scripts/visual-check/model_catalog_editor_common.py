"""모델 카탈로그 탭 화면 점검이 함께 쓰는 열기, 찾기, 배치 단언."""
from __future__ import annotations

import json
import shutil
import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from settings_toolbar_fakes import Fake

TAB = '[data-testid="model-catalog-tab"]'
DIALOG = '[data-slot="dialog-popup"]'


def stop(process):
    process.terminate()
    process.wait(timeout=20)


def open_tab(page, ctx, query=""):
    fake = Fake(user_prefs={"wallpaper": {"mode": "bokeh"}, "uploaded": False})
    page.route("**/api/**", fake.handle)
    page.route("**/cogito/**", fake.handle)
    page.route("**/api/bootstrap", lambda route: route.fulfill(json={}))
    page.add_init_script("""localStorage.setItem('soul-language', 'ko'); localStorage.setItem('ls.webglGlass', '0');
      Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: {
        addEventListener() {}, removeEventListener() {}, register: async () => ({ update: async () => {}, addEventListener() {} })
      }});""")
    page.add_init_script(f"localStorage.setItem('soul-dashboard-theme', '{ctx['theme']}')")
    page.goto(f"{ctx['base_url']}/dialogues?sample=settings{query}", wait_until="domcontentloaded")
    expect(page.get_by_test_id("config-category-nav")).to_be_visible(timeout=30000)
    return select_tab(page)


def select_tab(page, name="모델 카탈로그"):
    page.get_by_test_id("config-category-nav").get_by_role("button", name=name, exact=True).click()
    tab = page.locator(TAB)
    if name == "모델 카탈로그":
        expect(tab).to_be_visible()
    else:
        expect(tab).to_have_count(0)
    return tab


def settled(page):
    """대화상자의 늦은 초점 복원까지 지난 뒤의 초점을 본다."""
    page.wait_for_timeout(300)


def section(tab, name):
    return tab.locator(f'[data-catalog-section="{name}"]')


def rows(tab, name):
    return section(tab, name).locator("[data-settings-list-row]")


def field(scope, label):
    return scope.get_by_label(label, exact=True)


def button(scope, name):
    return scope.get_by_role("button", name=name, exact=True)


def advanced(tab):
    details = tab.locator("details.config-advanced")
    if details.get_attribute("open") is None:
        details.locator("summary").click()
    return field(tab, "모델 카탈로그 문서(JSON)")


def draft(tab):
    return json.loads(tab.locator("textarea").input_value())


def relabel(tab, value="Preset Z"):
    field(section(tab, "presets"), "이름표").fill(value)


def save(tab):
    button(tab, "저장").click()


def choose(page, scope, label, option):
    scope.get_by_role("combobox", name=label, exact=True).click()
    page.get_by_role("option", name=option, exact=True).click()
    expect(page.get_by_role("listbox")).to_have_count(0)


def no_overflow(page):
    wide = page.evaluate("""selectors => selectors.flatMap(selector => [...document.querySelectorAll(selector)]
      .filter(el => el.scrollWidth > el.clientWidth).map(el => [selector, el.scrollWidth, el.clientWidth]))""",
        [DIALOG, ".config-detail", f"{TAB} aside", f"{TAB} [data-catalog-section=defaults]", f"{TAB} details"])
    assert not wide, wide
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    outside = page.evaluate("""tab => { const box = document.querySelector(tab).getBoundingClientRect();
      return [...document.querySelectorAll(tab + ' :is(input, button, [role=combobox], [role=checkbox], [role=switch])')]
        .map(el => [el, el.getBoundingClientRect()])
        .filter(([, r]) => r.width > 1 && r.height > 1 && (r.left < box.left - 1 || r.right > box.right + 1))
        .map(([el, r]) => [el.outerHTML.slice(0, 120), r.left, r.right, box.left, box.right]); }""", TAB)
    assert not outside, outside


def no_wrap(page, tab_selector):
    for item in page.locator(f"{tab_selector} textarea").all():
        metrics = item.evaluate("""el => { const s = getComputedStyle(el);
          return { wrap: el.getAttribute('wrap'), space: s.whiteSpace, scroll: el.scrollHeight, client: el.clientHeight,
            content: el.value.split('\\n').length * parseFloat(s.lineHeight) + parseFloat(s.paddingTop) + parseFloat(s.paddingBottom) }; }""")
        assert metrics["wrap"] == "off" and metrics["space"] == "pre", metrics
        assert abs(metrics["scroll"] - max(metrics["content"], metrics["client"])) <= 1, metrics


def right_of(box):
    return box["x"] + box["width"]


def middle_of(box):
    return box["y"] + box["height"] / 2


def columns(controls):
    return sorted({round(control.bounding_box()["x"]) for control in controls})


def aligned(tab):
    box = tab.bounding_box()
    right = box["x"] + box["width"]
    for item in (tab.locator('[data-catalog-section="presets"] > div:first-child > button'),
                 tab.locator('[data-catalog-section="aliases"] > div:first-child > button'),
                 tab.locator('[data-catalog-section="prices"] > div:first-child > button'),
                 button(tab, "저장"), button(tab, "새 문서 만들기")):
        if item.count():
            rect = item.bounding_box()
            assert abs(rect["x"] + rect["width"] - right) <= 1, (rect, box)
    for item in tab.locator("[data-catalog-section]").all():
        rect = item.bounding_box()
        assert abs(rect["x"] - box["x"]) <= 1 and abs(rect["x"] + rect["width"] - right) <= 1, (rect, box)
    for group in tab.locator("[data-catalog-section] .grid.gap-3").all():
        controls = group.locator('input:not([aria-hidden=true]):not([type=checkbox]), [data-slot="select-trigger"]').all()
        tops = {}
        for control in controls:
            rect = control.bounding_box()
            tops.setdefault(round(rect["x"]), []).append(round(rect["height"]))
        assert len({height for heights in tops.values() for height in heights}) <= 1, tops


def capture(page, ctx, name, target=None):
    if target is not None:
        target.evaluate("el => el.scrollIntoView({ block: 'start' })")
    path = ctx["out"] / f"{name}-{ctx['width']}-{ctx['theme']}.png"
    page.screenshot(path=str(path), animations="disabled")
    shutil.copyfile(path, ctx["out"].parent / path.name)


def shot(page, ctx, name, target=None):
    no_overflow(page)
    aligned(page.locator(TAB))
    capture(page, ctx, name, target)
    return page.locator(DIALOG)
