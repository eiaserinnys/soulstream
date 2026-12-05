#!/usr/bin/env python3
"""설정 창 「노드 배치와 격리」 탭의 상태와 조작을 검수 견본(/dialogues?sample=settings)에서 잰다."""
from __future__ import annotations

import atexit
import io
import re
import sys
from pathlib import Path

from PIL import Image
from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from model_catalog_editor_probe import no_wrap
from settings_i18n import start_vite
from settings_toolbar_fakes import Fake

TAB_NAME = "노드 배치와 격리"
TAB = '[data-testid="node-placement-tab"]'
DIALOG = '[data-slot="dialog-popup"]'
CONFLICT = "다른 곳에서 먼저 바뀌었습니다"
SAVED = "저장했습니다."
UNSET_HELP = "정하기 전에는 시작되지 않습니다."
EMPTY = "저장된 문서가 없습니다."
MARK = "(연결 안 됨)"
LOCALES = {
    "ko": ("노드 배치와 격리", "노드 배치와 격리"),
    "en": ("Node placement", "Node placement and isolation"),
    "ja": ("ノード配置と分離", "ノード配置と分離"),
    "zh-Hans": ("节点部署与隔离", "节点部署与隔离"),
}


def stop(process):
    process.terminate()
    process.wait(timeout=20)


def open_tab(page, ctx, query="", language="ko"):
    fake = Fake(user_prefs={"wallpaper": {"mode": "bokeh"}, "uploaded": False})
    page.route("**/api/**", fake.handle)
    page.route("**/cogito/**", fake.handle)
    page.add_init_script(f"localStorage.setItem('soul-language', '{language}')")
    page.add_init_script("""localStorage.setItem('ls.webglGlass', '0');
      Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: {
        addEventListener() {}, removeEventListener() {}, register: async () => ({ update: async () => {}, addEventListener() {} })
      }});""")
    page.add_init_script(f"localStorage.setItem('soul-dashboard-theme', '{ctx['theme']}')")
    page.goto(f"{ctx['base_url']}/dialogues?sample=settings{query}", wait_until="domcontentloaded")
    expect(page.get_by_test_id("config-category-nav")).to_be_visible(timeout=30000)
    return select_tab(page, LOCALES[language][1])


def select_tab(page, name=TAB_NAME):
    page.get_by_test_id("config-category-nav").get_by_role("button", name=name, exact=True).click()
    tab = page.locator(TAB)
    expect(tab).to_have_count(0 if name == "스킬과 카탈로그" else 1)
    return tab


def settled(page):
    """대화상자의 늦은 초점 복원까지 지난 뒤의 초점을 본다."""
    page.wait_for_timeout(300)


def node_part(tab):
    return tab.get_by_role("region", name="기본 실행 노드", exact=True)


def isolation_part(tab):
    return tab.get_by_role("region", name="제한 세션 격리", exact=True)


def node_field(tab):
    return node_part(tab).get_by_role("combobox", name="기본 실행 노드", exact=True)


def editor(tab):
    return isolation_part(tab).get_by_label("격리 문서(JSON)", exact=True)


def button(part, name):
    return part.get_by_role("button", name=name, exact=True)


def choose(page, tab, name="node-b"):
    node_field(tab).click()
    page.get_by_role("option", name=name, exact=True).click()
    expect(node_field(tab)).to_contain_text(name)


def edit(tab):
    field = editor(tab)
    expect(field).to_have_value(re.compile("server-a"))
    field.fill(field.input_value().replace('"port": 4300', '"port": 4301'))


def no_overflow(page):
    sizes = page.evaluate("""selectors => selectors.flatMap(selector => [...document.querySelectorAll(selector)]
      .filter(el => el.scrollWidth > el.clientWidth || el.clientWidth === 0).map(el => [selector, el.scrollWidth, el.clientWidth]))""",
        [DIALOG, ".config-detail", TAB, f"{TAB} section"])
    assert not sizes, sizes
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")


def aligned(tab):
    box = tab.bounding_box()
    right = box["x"] + box["width"]
    for item in tab.locator('[data-slot="input-control"], section button[type=submit]').all():
        rect = item.bounding_box()
        assert abs(rect["x"] + rect["width"] - right) <= 1, (rect, box)
    for item in tab.locator('h3, [data-slot="input-control"], [role="combobox"]').all():
        assert abs(item.bounding_box()["x"] - box["x"]) <= 1, (item.bounding_box(), box)


def gap(above, below):
    top, bottom = above.bounding_box(), below.bounding_box()
    return bottom["y"] - top["y"] - top["height"]


def no_field_label(tab, rows):
    expect(node_part(tab).locator("label")).to_have_count(0)
    for above, below in zip(rows, rows[1:]):
        assert abs(gap(above, below) - 16) <= 1, gap(above, below)


def shot(page, ctx, name):
    no_overflow(page)
    no_wrap(page, TAB)
    aligned(page.locator(TAB))
    breaks = page.locator(f"{TAB} section p").evaluate_all("items => items.map(el => getComputedStyle(el).wordBreak)")
    assert breaks and set(breaks) == {"keep-all"}, breaks
    path = ctx["out"].parent
    page.screenshot(path=str(path / f"{name}-{ctx['width']}-{ctx['theme']}.png"), animations="disabled")
    last = page.locator(f"{TAB} section").last
    if not last.evaluate("""el => { const a = el.getBoundingClientRect(), b = el.closest('.config-detail').getBoundingClientRect();
      return a.top >= b.top && a.bottom <= b.bottom; }"""):
        page.locator(".config-detail").evaluate("el => { el.scrollTop = el.scrollHeight; }")
        page.screenshot(path=str(path / f"{name}-end-{ctx['width']}-{ctx['theme']}.png"), animations="disabled")
        page.locator(".config-detail").evaluate("el => { el.scrollTop = 0; }")
    return page.locator(DIALOG)


def value_set(page, ctx):
    tab = open_tab(page, ctx)
    expect(node_field(tab)).to_have_text("node-a")
    expect(editor(tab)).to_have_value(re.compile("server-a"))
    expect(button(node_part(tab), "저장")).to_be_disabled()
    expect(button(isolation_part(tab), "저장")).to_be_disabled()
    no_field_label(tab, [node_part(tab).locator("h3 + p"), node_field(tab)])
    return shot(page, ctx, "set")


def no_value(page, ctx):
    tab = open_tab(page, ctx, "&defaultNode=none&isolationDocument=absent")
    expect(node_field(tab)).to_have_text("정해지지 않음")
    help_line = node_part(tab).get_by_text(UNSET_HELP, exact=True)
    no_field_label(tab, [node_part(tab).locator("h3 + p"), help_line, node_field(tab)])
    expect(isolation_part(tab)).to_contain_text(EMPTY)
    expect(editor(tab)).to_have_count(0)
    expect(button(node_part(tab), "저장")).to_be_disabled()
    expect(button(isolation_part(tab), "새 문서 만들기")).to_be_enabled()
    return shot(page, ctx, "none")


def mark_visible(tab):
    mark = node_field(tab).get_by_text(MARK, exact=True)
    expect(mark).to_be_visible()
    inner, outer = mark.bounding_box(), node_field(tab).bounding_box()
    assert inner["width"] > 40 and inner["x"] + inner["width"] <= outer["x"] + outer["width"], (inner, outer)
    assert mark.evaluate("el => el.getClientRects().length") == 1


def disconnected(page, ctx):
    tab = open_tab(page, ctx, "&defaultNode=disconnected")
    mark_visible(tab)
    node_field(tab).click()
    expect(page.get_by_role("option")).to_have_count(3)
    expect(page.get_by_role("option", name=re.compile(re.escape(MARK)))).to_have_count(1)
    page.keyboard.press("Escape")
    expect(page.get_by_role("option")).to_have_count(0)
    return shot(page, ctx, "disconnected")


def saved(page, ctx):
    tab = open_tab(page, ctx)
    choose(page, tab)
    button(node_part(tab), "저장").click()
    expect(node_part(tab).get_by_role("status").filter(has_text=SAVED)).to_be_visible()
    expect(button(node_part(tab), "저장")).to_be_disabled()
    edit(tab)
    button(isolation_part(tab), "저장").click()
    expect(isolation_part(tab).get_by_role("status").filter(has_text=SAVED)).to_be_visible()
    expect(button(isolation_part(tab), "저장")).to_be_disabled()
    return shot(page, ctx, "saved")


def editing(page, ctx):
    tab = open_tab(page, ctx)
    edit(tab)
    expect(button(isolation_part(tab), "저장")).to_be_enabled()
    styles = editor(tab).evaluate("el => [getComputedStyle(el).fontFamily, getComputedStyle(el).resize, parseFloat(getComputedStyle(el).fontSize)]")
    assert "monospace" in styles[0] and styles[1] == "none" and styles[2] >= 13, styles
    return shot(page, ctx, "editing")


def create(page, ctx):
    tab = open_tab(page, ctx, "&isolationDocument=absent")
    button(isolation_part(tab), "새 문서 만들기").click()
    expect(editor(tab)).to_have_value(re.compile('"excludedMcpServerNames": \\[\\]'))
    settled(page)
    expect(editor(tab)).to_be_focused()
    expect(button(isolation_part(tab), "저장")).to_be_enabled()
    return shot(page, ctx, "create")


def syntax_error(page, ctx):
    tab = open_tab(page, ctx)
    expect(editor(tab)).to_have_value(re.compile("server-a"))
    editor(tab).fill('{ "nodes": ')
    button(isolation_part(tab), "저장").click()
    alert = isolation_part(tab).get_by_role("alert")
    expect(alert).to_contain_text("JSON 문법 오류")
    expect(editor(tab)).to_have_attribute("aria-invalid", "true")
    assert alert.get_attribute("id") == editor(tab).get_attribute("aria-describedby")
    assert alert.bounding_box()["y"] >= editor(tab).bounding_box()["y"] + editor(tab).bounding_box()["height"]
    return shot(page, ctx, "syntax")


def conflict(page, ctx):
    tab = open_tab(page, ctx, "&nodePlacementSave=conflict")
    choose(page, tab)
    button(node_part(tab), "저장").click()
    edit(tab)
    draft = editor(tab).input_value()
    button(isolation_part(tab), "저장").click()
    for part in (node_part(tab), isolation_part(tab)):
        expect(part.get_by_role("alert")).to_contain_text(CONFLICT)
        expect(button(part, "저장")).to_be_disabled()
    expect(editor(tab)).to_have_value(draft)
    expect(node_field(tab)).to_have_text("node-b")
    return shot(page, ctx, "conflict")


def invalid(page, ctx):
    tab = open_tab(page, ctx, "&nodePlacementSave=invalid")
    choose(page, tab)
    button(node_part(tab), "저장").click()
    expect(node_part(tab).get_by_role("alert")).to_have_text("Invalid settings")
    edit(tab)
    draft = editor(tab).input_value()
    button(isolation_part(tab), "저장").click()
    items = isolation_part(tab).get_by_role("alert").get_by_role("listitem")
    expect(items).to_have_count(2)
    expect(items.first).to_contain_text("writableSensitiveRoots: Writable root")
    expect(editor(tab)).to_have_value(draft)
    return shot(page, ctx, "invalid")


def loading(page, ctx):
    tab = open_tab(page, ctx, "&nodePlacement=loading")
    expect(tab.locator('[data-slot="frame-loading"]')).to_have_count(2)
    expect(page.locator(".config-detail-heading h2")).to_have_text(TAB_NAME)
    expect(tab.get_by_role("button")).to_have_count(0)
    no_overflow(page)
    page.screenshot(path=str(ctx["out"].parent / f"loading-{ctx['width']}-{ctx['theme']}.png"), animations="disabled")
    return page.locator(DIALOG)


def load_failure(page, ctx):
    tab = open_tab(page, ctx, "&nodePlacement=failure")
    for part in (node_part(tab), isolation_part(tab)):
        expect(part.get_by_role("alert")).to_contain_text("설정 저장소에 연결하지 못했습니다.")
        expect(button(part, "다시 불러오기")).to_be_enabled()
        expect(button(part, "저장")).to_have_count(0)
    button(node_part(tab), "다시 불러오기").click()
    expect(node_part(tab).get_by_role("alert")).to_be_visible()
    settled(page)
    expect(button(node_part(tab), "다시 불러오기")).to_be_focused()
    return shot(page, ctx, "load-failure")


def focus_after_action(page, ctx):
    tab = open_tab(page, ctx)
    choose(page, tab)
    settled(page)
    expect(node_field(tab)).to_be_focused()
    button(node_part(tab), "저장").click()
    expect(node_part(tab).get_by_text(SAVED)).to_be_visible()
    settled(page)
    expect(node_field(tab)).to_be_focused()
    edit(tab)
    button(isolation_part(tab), "저장").click()
    expect(isolation_part(tab).get_by_text(SAVED)).to_be_visible()
    settled(page)
    expect(editor(tab)).to_be_focused()
    tab = open_tab(page, ctx, "&nodePlacementSave=conflict")
    for part, change, field in (
        (node_part(tab), lambda: choose(page, tab), node_field(tab)),
        (isolation_part(tab), lambda: edit(tab), editor(tab)),
    ):
        change()
        button(part, "저장").click()
        expect(part.get_by_text(CONFLICT)).to_be_visible()
        settled(page)
        expect(button(part, "다시 불러오기")).to_be_focused()
        page.keyboard.press("Enter")
        expect(part.get_by_text(CONFLICT)).to_have_count(0)
        settled(page)
        expect(field).to_be_focused()
    return page.locator(DIALOG)


def keyboard(page, ctx):
    tab = open_tab(page, ctx)
    choose(page, tab)
    edit(tab)
    node_field(tab).focus()
    order = [button(node_part(tab), "다시 불러오기"), button(node_part(tab), "저장"), editor(tab),
             button(isolation_part(tab), "다시 불러오기"), button(isolation_part(tab), "저장")]
    for item in order:
        page.keyboard.press("Tab")
        expect(item).to_be_focused()
    node_field(tab).focus()
    settled(page)
    page.keyboard.press("Enter")
    expect(page.get_by_role("option", name="node-b", exact=True)).to_be_focused()
    page.keyboard.press("ArrowUp")
    expect(page.get_by_role("option", name="node-a", exact=True)).to_be_focused()
    page.keyboard.press("Enter")
    expect(node_field(tab)).to_have_text("node-a")
    settled(page)
    expect(node_field(tab)).to_be_focused()
    page.keyboard.press("Enter")
    expect(page.get_by_role("option").first).to_be_visible()
    page.keyboard.press("Escape")
    expect(page.get_by_role("option")).to_have_count(0)
    expect(page.locator(DIALOG)).to_be_visible()
    settled(page)
    expect(node_field(tab)).to_be_focused()
    page.keyboard.press("Escape")
    expect(page.locator(DIALOG)).to_have_count(0)
    open_tab(page, ctx)
    return page.locator(DIALOG)


def overflow(page, ctx):
    tab = open_tab(page, ctx, "&defaultNode=disconnected&nodePlacementSave=invalid")
    mark_visible(tab)
    edit(tab)
    button(isolation_part(tab), "저장").click()
    expect(isolation_part(tab).get_by_role("alert")).to_be_visible()
    for part in (node_part(tab), isolation_part(tab)):
        for item in (button(part, "다시 불러오기"), button(part, "저장")):
            item.scroll_into_view_if_needed()
            rect = item.bounding_box()
            assert rect["x"] >= 0 and rect["x"] + rect["width"] <= ctx["width"], rect
            assert item.evaluate("el => el.getClientRects().length === 1 && el.scrollWidth <= el.clientWidth")
    for item in isolation_part(tab).get_by_role("listitem").all():
        assert item.evaluate("el => el.scrollWidth <= el.clientWidth && el.clientWidth > 0")
    no_overflow(page)
    return page.locator(DIALOG)


def resize(page, ctx):
    tab = open_tab(page, ctx)
    edit(tab)
    draft = editor(tab).input_value()
    editor(tab).evaluate("el => { el.scrollTop = 120; }")
    node_field(tab).scroll_into_view_if_needed()
    node_field(tab).click()
    expect(page.get_by_role("option").first).to_be_visible()
    for width in (360, 1440):
        page.set_viewport_size({"width": width, "height": 1000})
        settled(page)
        for option in page.get_by_role("option").all():
            rect = option.bounding_box()
            assert rect["x"] >= 0 and rect["x"] + rect["width"] <= width, rect
        expect(editor(tab)).to_have_value(draft)
        assert editor(tab).evaluate("el => el.scrollTop") > 0
        no_overflow(page)
    return page.locator(DIALOG)


def draft_away(page, ctx):
    tab = open_tab(page, ctx)
    edit(tab)
    draft = editor(tab).input_value()
    if ctx["width"] <= 640:
        page.get_by_role("button", name="모든 설정", exact=True).click()
    select_tab(page, "스킬과 카탈로그")
    if ctx["width"] <= 640:
        page.get_by_role("button", name="모든 설정", exact=True).click()
    tab = select_tab(page)
    expect(editor(tab)).to_have_value(draft)
    expect(button(isolation_part(tab), "저장")).to_be_enabled()
    return shot(page, ctx, "draft-away")


def long_lines(page, ctx):
    tab = open_tab(page, ctx)
    expect(editor(tab)).to_have_value(re.compile("server-a"))
    assert len(editor(tab).input_value().split("\n")) > 20
    no_wrap(page, TAB)
    no_overflow(page)
    assert editor(tab).evaluate("el => el.scrollWidth > el.clientWidth")
    editor(tab).evaluate("el => { el.scrollLeft = 120; }")
    assert editor(tab).evaluate("el => el.scrollLeft") > 0
    editor(tab).scroll_into_view_if_needed()
    page.screenshot(path=str(ctx["out"].parent / f"long-lines-{ctx['width']}-{ctx['theme']}.png"), animations="disabled")
    return page.locator(DIALOG)


def scrollbar(page, ctx):
    """기본 헤드리스는 스크롤바를 숨기므로 막대를 그리는 브라우저를 따로 띄워 잰다."""
    open_tab(page, ctx)
    browser = page.context.browser.browser_type.launch(ignore_default_args=["--hide-scrollbars"])
    try:
        context = browser.new_context(viewport={"width": ctx["width"], "height": 1000}, color_scheme=ctx["theme"],
                                      locale="ko-KR", reduced_motion="reduce", service_workers="block")
        tab = open_tab(context.new_page(), ctx)
        field = editor(tab)
        expect(field).to_have_value(re.compile("server-a"))
        field.scroll_into_view_if_needed()
        sizes = field.evaluate("""el => { const s = getComputedStyle(el);
          return [el.offsetWidth - el.clientWidth - parseFloat(s.borderLeftWidth) - parseFloat(s.borderRightWidth),
            el.offsetHeight - el.clientHeight - parseFloat(s.borderTopWidth) - parseFloat(s.borderBottomWidth)]; }""")
        assert sizes == [6, 6], sizes
        image = Image.open(io.BytesIO(field.screenshot(animations="disabled"))).convert("RGB")
        corner = image.getpixel((image.width - 3, image.height - 3))
        surface = image.getpixel((3, image.height // 2))
        assert max(abs(a - b) for a, b in zip(corner, surface)) <= 40, (corner, surface)
        image.crop((0, image.height - 80, image.width, image.height)).save(
            ctx["out"].parent / f"scrollbar-{ctx['width']}-{ctx['theme']}.png")
    finally:
        browser.close()
    return page.locator(DIALOG)


def locales(page, ctx):
    for language, (short, full) in LOCALES.items():
        view = page.context.new_page()
        tab = open_tab(view, ctx, "&defaultNode=none", language)
        expect(view.locator(".config-detail-heading h2")).to_have_text(full)
        if ctx["width"] > 640:
            label = view.get_by_test_id("config-category-nav").get_by_role("button", name=full, exact=True).locator("span")
            expect(label).to_have_text(short)
            assert label.evaluate("el => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth"), language
        help_line = tab.locator("section").first.locator("form > p")
        expect(help_line).to_be_visible()
        lines = help_line.evaluate("el => { const r = document.createRange(); r.selectNodeContents(el); return r.getClientRects().length; }")
        assert lines == 1, (language, lines)
        no_overflow(view)
        view.screenshot(path=str(ctx["out"].parent / f"locale-{language}-{ctx['width']}-{ctx['theme']}.png"), animations="disabled")
        view.close()
    open_tab(page, ctx)
    return page.locator(DIALOG)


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
        {"rule": "contrast", "selector": f"{TAB} form > div:last-child > button[type=button]:nth-child(2)", "why": "대상 밖 기존 결함: 공용 주 단추의 대비"},
        {"rule": "contrast", "selector": f"{TAB} h3 + p.text-muted-foreground", "why": "대상 밖 기존 결함: 설정 창 보조 글 공용 토큰의 대비(밝음)"},
    ]
    every = [1440, 800, 360]
    ends = [1440, 360]
    both = ["light", "dark"]
    for name, fn, widths, themes in [
        ("set", value_set, every, both),
        ("none", no_value, every, both),
        ("disconnected", disconnected, ends, both),
        ("saved", saved, ends, ["light"]),
        ("editing", editing, ends, both),
        ("create", create, ends, ["light"]),
        ("syntax", syntax_error, ends, both),
        ("conflict", conflict, every, both),
        ("invalid", invalid, every, both),
        ("loading", loading, ends, ["light"]),
        ("focus-14", focus_after_action, [1440], ["light"]),
        ("keyboard-15", keyboard, [1440], ["light"]),
        ("overflow-16", overflow, [360], both),
        ("load-failure-17", load_failure, ends, both),
        ("resize-18", resize, [1440], ["light"]),
        ("draft-away", draft_away, ends, ["light"]),
        ("nowrap", long_lines, [1440, 390, 360], both),
        ("scrollbar", scrollbar, [1440, 390], both),
        ("locales", locales, [1440, 390], ["light"]),
    ]:
        probe.state(name, fn, widths=widths, themes=themes, allow=allow)
