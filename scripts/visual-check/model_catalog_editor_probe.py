#!/usr/bin/env python3
"""설정 창 「모델 카탈로그」 탭의 상태와 조작을 검수 견본(/dialogues?sample=settings)에서 잰다."""
from __future__ import annotations

import atexit
import re
import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from settings_i18n import start_vite
from settings_toolbar_fakes import Fake

TAB = '[data-testid="model-catalog-tab"]'
DIALOG = '[data-slot="dialog-popup"]'
FILE_NOTE = "리포 파일 값입니다"
EMPTY = "저장된 문서가 없습니다."
CONFLICT = "다른 곳에서 먼저 바뀌었습니다"


def stop(process):
    process.terminate()
    process.wait(timeout=20)


def open_tab(page, ctx, query=""):
    fake = Fake(user_prefs={"wallpaper": {"mode": "bokeh"}, "uploaded": False})
    page.route("**/api/**", fake.handle)
    page.route("**/cogito/**", fake.handle)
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


def editor(tab):
    return tab.get_by_label("모델 카탈로그 문서(JSON)", exact=True)


def button(tab, name):
    return tab.get_by_role("button", name=name, exact=True)


def relabel(tab):
    field = editor(tab)
    field.fill(field.input_value().replace('"Preset A"', '"Preset B"'))


def save(tab):
    button(tab, "저장").click()


def no_overflow(page):
    sizes = page.evaluate("""selectors => selectors.flatMap(selector => [...document.querySelectorAll(selector)]
      .filter(el => el.scrollWidth > el.clientWidth).map(el => [selector, el.scrollWidth, el.clientWidth]))""",
        [DIALOG, ".config-detail", TAB])
    assert not sizes, sizes
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")


def no_wrap(page, tab_selector):
    for field in page.locator(f"{tab_selector} textarea").all():
        metrics = field.evaluate("""el => { const s = getComputedStyle(el);
          return { wrap: el.getAttribute('wrap'), space: s.whiteSpace, scroll: el.scrollHeight, client: el.clientHeight,
            content: el.value.split('\\n').length * parseFloat(s.lineHeight) + parseFloat(s.paddingTop) + parseFloat(s.paddingBottom) }; }""")
        assert metrics["wrap"] == "off" and metrics["space"] == "pre", metrics
        assert abs(metrics["scroll"] - max(metrics["content"], metrics["client"])) <= 1, metrics


def aligned(tab):
    box = tab.bounding_box()
    right = box["x"] + box["width"]
    for item in (tab.locator('[data-slot="input-control"]'), button(tab, "저장"), button(tab, "새 문서 만들기")):
        if item.count():
            rect = item.bounding_box()
            assert abs(rect["x"] + rect["width"] - right) <= 1, (rect, box)
    if tab.locator("textarea").count():
        assert abs(tab.locator('[data-slot="input-control"]').bounding_box()["x"] - box["x"]) <= 1


def shot(page, ctx, name, last=None):
    no_overflow(page)
    no_wrap(page, TAB)
    aligned(page.locator(TAB))
    path = ctx["out"].parent
    page.screenshot(path=str(path / f"model-catalog-{name}-{ctx['width']}-{ctx['theme']}.png"), animations="disabled")
    if last is not None and not last.evaluate("""el => { const a = el.getBoundingClientRect(), b = el.closest('.config-detail').getBoundingClientRect();
      return a.top >= b.top && a.bottom <= b.bottom; }"""):
        last.scroll_into_view_if_needed()
        page.screenshot(path=str(path / f"model-catalog-{name}-end-{ctx['width']}-{ctx['theme']}.png"), animations="disabled")
        page.locator(".config-detail").evaluate("el => { el.scrollTop = 0; }")
    return page.locator(DIALOG)


def file_source(page, ctx):
    tab = open_tab(page, ctx)
    expect(tab.get_by_text(FILE_NOTE)).to_be_visible()
    expect(editor(tab)).to_have_value(re.compile('"preset-a"'))
    expect(button(tab, "저장")).to_be_disabled()
    styles = editor(tab).evaluate("el => [getComputedStyle(el).fontFamily, getComputedStyle(el).resize, parseFloat(getComputedStyle(el).fontSize)]")
    assert "monospace" in styles[0] and styles[1] == "none" and styles[2] >= 13, styles
    return shot(page, ctx, "file", button(tab, "저장"))


def settings_source(page, ctx):
    tab = open_tab(page, ctx, "&modelCatalog=settings")
    expect(editor(tab)).to_have_value(re.compile('"preset-a"'))
    expect(tab.get_by_text(FILE_NOTE)).to_have_count(0)
    return shot(page, ctx, "settings")


def saved(page, ctx):
    tab = open_tab(page, ctx)
    relabel(tab)
    save(tab)
    expect(tab.get_by_role("status").filter(has_text="저장했습니다.")).to_be_visible()
    expect(tab.get_by_text(FILE_NOTE)).to_have_count(0)
    expect(button(tab, "저장")).to_be_disabled()
    return shot(page, ctx, "saved", button(tab, "저장"))


def empty(page, ctx):
    tab = open_tab(page, ctx, "&modelCatalog=empty")
    expect(tab.get_by_text(EMPTY)).to_be_visible()
    expect(editor(tab)).to_have_count(0)
    expect(button(tab, "저장")).to_have_count(0)
    note = tab.get_by_text(EMPTY).bounding_box()
    reload_box = button(tab, "다시 불러오기").bounding_box()
    create_box = button(tab, "새 문서 만들기").bounding_box()
    assert reload_box["y"] == create_box["y"] and reload_box["x"] < create_box["x"], (reload_box, create_box)
    assert abs(reload_box["y"] - note["y"] - note["height"] - 16) <= 1, (note, reload_box)
    return shot(page, ctx, "empty")


def create(page, ctx):
    tab = open_tab(page, ctx, "&modelCatalog=empty")
    button(tab, "새 문서 만들기").click()
    expect(editor(tab)).to_have_value(re.compile('"schema_version": 1'))
    settled(page)
    expect(editor(tab)).to_be_focused()
    expect(tab.get_by_text(EMPTY)).to_have_count(0)
    expect(button(tab, "새 문서 만들기")).to_have_count(0)
    expect(button(tab, "저장")).to_be_disabled()
    return shot(page, ctx, "create")


def syntax_error(page, ctx):
    tab = open_tab(page, ctx)
    editor(tab).fill('{ "schema_version": ')
    save(tab)
    alert = tab.get_by_role("alert")
    expect(alert).to_contain_text("JSON 문법 오류")
    expect(editor(tab)).to_have_attribute("aria-invalid", "true")
    assert alert.get_attribute("id") == editor(tab).get_attribute("aria-describedby")
    assert alert.bounding_box()["y"] >= editor(tab).bounding_box()["y"] + editor(tab).bounding_box()["height"]
    return shot(page, ctx, "syntax", button(tab, "저장"))


def conflict(page, ctx):
    tab = open_tab(page, ctx, "&modelCatalogSave=conflict")
    relabel(tab)
    draft = editor(tab).input_value()
    save(tab)
    expect(tab.get_by_role("alert")).to_contain_text(CONFLICT)
    expect(button(tab, "저장")).to_be_disabled()
    expect(editor(tab)).to_have_value(draft)
    return shot(page, ctx, "conflict", button(tab, "저장"))


def invalid(page, ctx):
    tab = open_tab(page, ctx, "&modelCatalogSave=invalid")
    relabel(tab)
    draft = editor(tab).input_value()
    save(tab)
    expect(tab.get_by_role("alert").get_by_role("listitem").first).to_have_text("presets.0.label: model preset label required")
    expect(editor(tab)).to_have_value(draft)
    return shot(page, ctx, "invalid", button(tab, "저장"))


def load_failure(page, ctx):
    tab = open_tab(page, ctx, "&modelCatalog=failure")
    expect(tab.get_by_role("alert")).to_be_visible()
    expect(button(tab, "다시 불러오기")).to_be_enabled()
    expect(editor(tab)).to_have_count(0)
    button(tab, "다시 불러오기").click()
    expect(tab.get_by_role("alert")).to_be_visible()
    settled(page)
    expect(button(tab, "다시 불러오기")).to_be_focused()
    return shot(page, ctx, "load-failure")


def loading(page, ctx):
    tab = open_tab(page, ctx, "&modelCatalog=loading")
    expect(tab.locator('[data-slot="frame-loading"]')).to_be_visible()
    expect(page.locator(".config-detail-heading h2")).to_have_text("모델 카탈로그")
    no_overflow(page)
    page.screenshot(path=str(ctx["out"].parent / f"model-catalog-loading-{ctx['width']}-{ctx['theme']}.png"), animations="disabled")
    return page.locator(DIALOG)


def focus_after_action(page, ctx):
    tab = open_tab(page, ctx, "&modelCatalogSave=conflict")
    relabel(tab)
    save(tab)
    settled(page)
    expect(button(tab, "다시 불러오기")).to_be_focused()
    page.keyboard.press("Enter")
    expect(tab.get_by_text(CONFLICT)).to_have_count(0)
    settled(page)
    expect(editor(tab)).to_be_focused()
    tab = open_tab(page, ctx)
    relabel(tab)
    save(tab)
    expect(tab.get_by_text("저장했습니다.")).to_be_visible()
    settled(page)
    expect(editor(tab)).to_be_focused()
    return page.locator(DIALOG)


def keyboard(page, ctx):
    tab = open_tab(page, ctx)
    relabel(tab)
    editor(tab).focus()
    page.keyboard.press("Tab")
    expect(button(tab, "다시 불러오기")).to_be_focused()
    page.keyboard.press("Tab")
    expect(button(tab, "저장")).to_be_focused()
    page.keyboard.press("Shift+Tab")
    page.keyboard.press("Shift+Tab")
    expect(editor(tab)).to_be_focused()
    page.keyboard.press("Escape")
    expect(page.locator(DIALOG)).to_have_count(0)
    open_tab(page, ctx)
    return page.locator(DIALOG)


def overflow(page, ctx):
    tab = open_tab(page, ctx, "&modelCatalogSave=invalid")
    expect(editor(tab)).to_have_value(re.compile("아주 긴 프리셋 이름"))
    relabel(tab)
    save(tab)
    expect(tab.get_by_role("alert")).to_be_visible()
    for item in (button(tab, "다시 불러오기"), button(tab, "저장")):
        item.scroll_into_view_if_needed()
        rect = item.bounding_box()
        assert rect["x"] >= 0 and rect["x"] + rect["width"] <= ctx["width"], rect
    no_overflow(page)
    return page.locator(DIALOG)


def resize(page, ctx):
    tab = open_tab(page, ctx)
    relabel(tab)
    draft = editor(tab).input_value()
    editor(tab).evaluate("el => { el.scrollTop = 120; }")
    page.set_viewport_size({"width": 360, "height": 1000})
    expect(editor(tab)).to_be_visible()
    expect(editor(tab)).to_have_value(draft)
    assert editor(tab).evaluate("el => el.scrollTop") > 0
    no_overflow(page)
    page.set_viewport_size({"width": 1440, "height": 1000})
    expect(editor(tab)).to_have_value(draft)
    assert editor(tab).evaluate("el => el.scrollTop") > 0
    return page.locator(DIALOG)


def long_lines(page, ctx):
    tab = open_tab(page, ctx, "&modelCatalogSave=invalid")
    expect(editor(tab)).to_have_value(re.compile("아주 긴 프리셋 이름"))
    assert len(editor(tab).input_value().split("\n")) > 20
    no_wrap(page, TAB)
    no_overflow(page)
    assert editor(tab).evaluate("el => el.scrollWidth > el.clientWidth") or ctx["width"] > 640
    editor(tab).scroll_into_view_if_needed()
    page.screenshot(path=str(ctx["out"].parent / f"model-catalog-long-lines-{ctx['width']}-{ctx['theme']}.png"), animations="disabled")
    return page.locator(DIALOG)


def kept(page, ctx, tab, draft, name):
    expect(editor(tab)).to_have_value(draft)
    expect(button(tab, "저장")).to_be_enabled()
    print("DRAFT_KEPT", name, ctx["width"], "text=same save=enabled", flush=True)
    return shot(page, ctx, name, button(tab, "저장"))


def draft_away(page, ctx):
    tab = open_tab(page, ctx)
    relabel(tab)
    draft = editor(tab).input_value()
    if ctx["width"] <= 640:
        page.get_by_role("button", name="모든 설정", exact=True).click()
    select_tab(page, "스킬과 카탈로그")
    if ctx["width"] <= 640:
        page.get_by_role("button", name="모든 설정", exact=True).click()
    return kept(page, ctx, select_tab(page), draft, "draft-away")


def draft_reopen(page, ctx):
    tab = open_tab(page, ctx)
    relabel(tab)
    draft = editor(tab).input_value()
    page.keyboard.press("Escape")
    expect(page.locator(DIALOG)).to_have_count(0)
    page.get_by_role("button", name="다시 열기", exact=True).click()
    return kept(page, ctx, select_tab(page), draft, "draft-reopen")


def scenario(probe):
    process, base = start_vite()
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce", service_workers="block")
    outside = "대상 밖 기존 결함: 설정 창 머리글과 왼쪽 목록의 대비"
    allow = [
        {"rule": "contrast", "selector": "header p", "why": outside},
        {"rule": "contrast", "selector": "aside p, aside button.text-muted-foreground span", "why": outside},
        {"rule": "contrast", "selector": ".config-save-state", "why": "대상 밖 기존 결함: 설정 창 아래 안내 줄의 대비"},
        {"rule": "contrast", "selector": f"{TAB} button[type=submit]", "why": "대상 밖 기존 결함: 공용 단추(주 단추와 비활성 모양)의 대비"},
        {"rule": "contrast", "selector": f"{TAB} > div:last-child > button[type=button]:nth-child(2)", "why": "대상 밖 기존 결함: 공용 주 단추의 대비"},
        {"rule": "contrast", "selector": f"{TAB} > p.text-muted-foreground", "why": "이웃 원천 줄과 같은 토큰을 쓰라는 기준본 지시(밝음 4.24:1)"},
    ]
    every = [1440, 800, 360]
    both = ["light", "dark"]
    for name, fn, widths, themes in [
        ("file", file_source, every, both),
        ("settings", settings_source, [1440, 360], both),
        ("saved", saved, [1440, 360], ["light"]),
        ("empty", empty, every, both),
        ("create", create, [1440, 360], ["light"]),
        ("syntax", syntax_error, [1440, 360], both),
        ("conflict", conflict, every, both),
        ("invalid", invalid, every, both),
        ("load-failure", load_failure, [1440, 360], both),
        ("loading", loading, [1440, 360], ["light"]),
        ("focus-14", focus_after_action, [1440], ["light"]),
        ("keyboard-15", keyboard, [1440], ["light"]),
        ("overflow-16", overflow, [360], ["light"]),
        ("resize-18", resize, [1440], ["light"]),
        ("draft-away", draft_away, [1440, 360], ["light"]),
        ("draft-reopen", draft_reopen, [1440, 360], ["light"]),
        ("nowrap", long_lines, [1440, 390, 360], both),
    ]:
        probe.state(name, fn, widths=widths, themes=themes, allow=allow)
