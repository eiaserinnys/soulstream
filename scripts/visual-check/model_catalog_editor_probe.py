#!/usr/bin/env python3
"""설정 창 「모델 카탈로그」 탭의 상태와 조작을 검수 견본(/dialogues?sample=settings)에서 잰다."""
from __future__ import annotations

import atexit
import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from settings_i18n import start_vite
from model_catalog_editor_common import (
    TAB, DIALOG, stop, open_tab, select_tab, settled, section, rows, field, button, advanced, draft, relabel, save, no_overflow, no_wrap, aligned, capture, shot,
)
from model_catalog_editor_form_states import (
    preset_detail, preset_new, price_detail, price_unpriced, defaults_select, syntax_locked, invalid_fields,
    group_row, unpriced_back, edit_after_invalid,
)
from model_catalog_editor_aliases import (alias_list, alias_add_save, alias_invalid, alias_empty, alias_long, alias_focus_14,
    alias_keyboard_15, alias_overflow_16, alias_resize_18, alias_default_options, alias_default_options_long)
from model_catalog_editor_discovered import (discovered_list, discovered_add, discovered_empty, discovered_failure, discovered_long,
    discovered_retry, discovered_retry_failure, discovered_locked, discovered_conflict, discovered_saving, discovered_loading, discovered_select)

EMPTY = "저장된 문서가 없습니다."
CONFLICT = "다른 곳에서 먼저 바뀌었습니다"


def catalog_document(page, ctx):
    tab = open_tab(page, ctx)
    expect(rows(tab, "presets")).to_have_count(8)
    expect(button(tab, "저장")).to_be_disabled()
    expect(tab.locator("details.config-advanced")).not_to_have_attribute("open", "")
    return shot(page, ctx, "file")


def saved(page, ctx):
    tab = open_tab(page, ctx)
    relabel(tab)
    save(tab)
    expect(tab.get_by_role("status").filter(has_text="저장했습니다.")).to_be_visible()
    expect(button(tab, "저장")).to_be_disabled()
    return shot(page, ctx, "saved", button(tab, "저장"))


def empty(page, ctx):
    tab = open_tab(page, ctx, "&modelCatalog=empty")
    expect(tab.get_by_text(EMPTY)).to_be_visible()
    expect(tab.locator("[data-catalog-section]")).to_have_count(0)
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
    expect(section(tab, "presets").get_by_text("프리셋이 없습니다.")).to_be_visible()
    settled(page)
    expect(button(tab, "프리셋 추가")).to_be_focused()
    expect(tab.get_by_text(EMPTY)).to_have_count(0)
    expect(button(tab, "저장")).to_be_disabled()
    return shot(page, ctx, "create")


def conflict(page, ctx):
    tab = open_tab(page, ctx, "&modelCatalogSave=conflict")
    relabel(tab)
    save(tab)
    expect(tab.get_by_role("alert")).to_contain_text(CONFLICT)
    expect(button(tab, "저장")).to_be_disabled()
    expect(field(section(tab, "presets"), "이름표")).to_have_value("Preset Z")
    dialog = shot(page, ctx, "conflict", button(tab, "저장"))
    page.locator(".config-detail").evaluate("el => { el.scrollTop = 0; }")
    return dialog


def load_failure(page, ctx):
    tab = open_tab(page, ctx, "&modelCatalog=failure")
    expect(tab.get_by_role("alert")).to_be_visible()
    expect(button(tab, "다시 불러오기")).to_be_enabled()
    expect(tab.locator("[data-catalog-section]")).to_have_count(0)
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
    capture(page, ctx, "loading")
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
    expect(button(tab, "다시 불러오기")).to_be_focused()
    tab = open_tab(page, ctx)
    relabel(tab)
    save(tab)
    expect(tab.get_by_text("저장했습니다.")).to_be_visible()
    settled(page)
    expect(button(tab, "다시 불러오기")).to_be_focused()
    presets = section(tab, "presets")
    button(presets, "프리셋 추가").click()
    settled(page)
    expect(field(presets, "ID")).to_be_focused()
    button(presets, "프리셋 삭제").click()
    settled(page)
    expect(rows(tab, "presets")).to_have_count(8)
    expect(rows(tab, "presets").nth(7)).to_be_focused()
    group = field(presets, "새 그룹")
    group.fill("group-new")
    button(presets, "추가").click()
    expect(group).to_be_focused()
    expect(presets.get_by_text("있는 그룹: group-a, group-new")).to_be_visible()
    group.fill("group-more")
    group.press("Enter")
    expect(presets.get_by_text("group-a, group-new, group-more")).to_be_visible()
    prices = section(tab, "prices")
    button(prices, "단가 행 추가").click()
    settled(page)
    expect(field(prices, "모델")).to_be_focused()
    button(prices, "단가 행 삭제").click()
    settled(page)
    expect(rows(tab, "prices").nth(1)).to_be_focused()
    editor = advanced(tab)
    editor.fill("{")
    save(tab)
    settled(page)
    expect(editor).to_be_focused()
    return page.locator(DIALOG)


def keyboard(page, ctx):
    tab = open_tab(page, ctx)
    presets = section(tab, "presets")
    button(presets, "프리셋 추가").focus()
    page.keyboard.press("Tab")
    expect(field(presets, "프리셋 검색")).to_be_focused()
    page.keyboard.press("Tab")
    expect(rows(tab, "presets").first).to_be_focused()
    for _ in range(8):
        page.keyboard.press("Tab")
    expect(button(presets, "프리셋 삭제")).to_be_focused()
    page.keyboard.press("Tab")
    expect(field(presets, "ID")).to_be_focused()
    page.keyboard.press("Tab")
    expect(field(presets, "이름표")).to_be_focused()
    page.keyboard.press("Tab")
    backend = presets.get_by_role("combobox", name="백엔드", exact=True)
    expect(backend).to_be_focused()
    page.keyboard.press("Enter")
    expect(page.get_by_role("listbox")).to_be_visible()
    page.keyboard.press("Escape")
    expect(page.get_by_role("listbox")).to_have_count(0)
    expect(page.locator(DIALOG)).to_have_count(1)
    settled(page)
    expect(backend).to_be_focused()
    summary = tab.locator("details.config-advanced > summary")
    summary.focus()
    page.keyboard.press("Tab")
    expect(button(tab, "다시 불러오기")).to_be_focused()
    page.keyboard.press("Shift+Tab")
    expect(summary).to_be_focused()
    page.keyboard.press("Enter")
    page.keyboard.press("Tab")
    expect(field(tab, "모델 카탈로그 문서(JSON)")).to_be_focused()
    page.keyboard.press("Escape")
    expect(page.locator(DIALOG)).to_have_count(0)
    open_tab(page, ctx)
    return page.locator(DIALOG)


def overflow(page, ctx):
    tab = open_tab(page, ctx, "&modelCatalogSave=invalid")
    relabel(tab)
    save(tab)
    expect(tab.get_by_role("alert")).to_be_visible()
    field(section(tab, "presets"), "컨텍스트 창(토큰)").fill("9" * 40)
    field(section(tab, "prices"), "표시 이름").fill("긴이름" * 40)
    no_overflow(page)
    capture(page, ctx, "overflow-presets", section(tab, "presets"))
    capture(page, ctx, "overflow-prices", section(tab, "prices"))
    for item in (button(tab, "다시 불러오기"), button(tab, "저장")):
        item.scroll_into_view_if_needed()
        rect = item.bounding_box()
        assert rect["x"] >= 0 and rect["x"] + rect["width"] <= ctx["width"], rect
    advanced(tab)
    no_overflow(page)
    section(tab, "prices").get_by_role("group", name="단가 기준", exact=True).evaluate("el => el.scrollIntoView({ block: 'center' })")
    return page.locator(DIALOG)


def resize(page, ctx):
    tab = open_tab(page, ctx)
    presets = section(tab, "presets")
    rows(tab, "presets").nth(2).click()
    relabel(tab, "바꾸는 중")
    page.locator(".config-detail").evaluate("el => { el.scrollTop = 200; }")
    backend = presets.get_by_role("combobox", name="백엔드", exact=True)
    backend.click()
    page.set_viewport_size({"width": 360, "height": 1000})
    listbox = page.get_by_role("listbox")
    page.wait_for_timeout(300)
    if listbox.count():
        popup = listbox.bounding_box()
        assert popup["x"] >= 0 and popup["x"] + popup["width"] <= 360, popup
    if page.get_by_role("button", name="모든 설정", exact=True).count() and not tab.is_visible():
        select_tab(page)
    expect(field(presets, "이름표")).to_have_value("바꾸는 중")
    expect(field(presets, "ID")).to_have_value("preset-c")
    assert page.locator(".config-detail").evaluate("el => el.scrollTop") > 0
    no_overflow(page)
    page.set_viewport_size({"width": 800, "height": 1000})
    no_overflow(page)
    page.set_viewport_size({"width": 1440, "height": 1000})
    expect(field(presets, "이름표")).to_have_value("바꾸는 중")
    page.wait_for_timeout(300)
    if listbox.count():
        popup, anchor = listbox.bounding_box(), backend.bounding_box()
        assert abs(popup["x"] - anchor["x"]) <= 40, (popup, anchor)
        page.keyboard.press("Escape")
        expect(listbox).to_have_count(0)
        expect(page.locator(DIALOG)).to_have_count(1)
    aligned(tab)
    presets.evaluate("el => el.scrollIntoView({ block: 'start' })")
    return page.locator(DIALOG)


def long_lines(page, ctx):
    tab = open_tab(page, ctx)
    editor = advanced(tab)
    metrics = editor.evaluate("""el => { const s = getComputedStyle(el);
      return { font: s.fontFamily, resize: s.resize, size: parseFloat(s.fontSize) }; }""")
    assert "monospace" in metrics["font"] and metrics["resize"] == "none" and metrics["size"] >= 13, metrics
    no_wrap(page, TAB)
    assert editor.evaluate("el => el.scrollWidth > el.clientWidth") or ctx["width"] > 640
    no_overflow(page)
    return shot(page, ctx, "advanced", tab.locator("details.config-advanced"))


def kept(page, ctx, tab, name):
    expect(field(section(tab, "presets"), "이름표")).to_have_value("Preset Z")
    expect(button(tab, "저장")).to_be_enabled()
    print("DRAFT_KEPT", name, ctx["width"], "text=same save=enabled", flush=True)
    return shot(page, ctx, name)


def draft_away(page, ctx):
    tab = open_tab(page, ctx)
    relabel(tab)
    if ctx["width"] <= 640:
        page.get_by_role("button", name="모든 설정", exact=True).click()
    select_tab(page, "스킬과 카탈로그")
    if ctx["width"] <= 640:
        page.get_by_role("button", name="모든 설정", exact=True).click()
    return kept(page, ctx, select_tab(page), "draft-away")


def draft_reopen(page, ctx):
    tab = open_tab(page, ctx)
    relabel(tab)
    page.keyboard.press("Escape")
    expect(page.locator(DIALOG)).to_have_count(0)
    page.get_by_role("button", name="다시 열기", exact=True).click()
    return kept(page, ctx, select_tab(page), "draft-reopen")


def scenario(probe):
    process, base = start_vite()
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce", service_workers="block")
    outside = "대상 밖 기존 결함: 설정 창 머리글과 왼쪽 목록의 대비"
    allow = [
        {"rule": "contrast", "selector": "header p", "why": outside},
        {"rule": "contrast", "selector": "aside p, aside button.text-muted-foreground span",
         "why": "대상 밖 기존 결함: 설정 창 왼쪽 목록의 대비. `aside p`가 함께 덮는 이 탭의 빈 목록 글은 대상 안, 공용 토큰"},
        {"rule": "contrast", "selector": ".config-save-state", "why": "대상 밖 기존 결함: 설정 창 아래 안내 줄의 대비"},
        {"rule": "contrast", "selector": f"{TAB} button[type=submit]", "why": "대상 밖 기존 결함: 공용 단추(주 단추와 비활성 모양)의 대비"},
        {"rule": "contrast", "selector": f"{TAB} > div:last-child > button[type=button]:nth-child(2)", "why": "대상 밖 기존 결함: 공용 주 단추의 대비"},
        {"rule": "contrast", "selector": f"{TAB} > p.text-muted-foreground", "why": "이웃 원천 줄과 같은 토큰을 쓰라는 기준본 지시(밝음 4.24:1)"},
        {"rule": "contrast", "selector": f"{TAB} [data-settings-list-row] .text-muted-foreground", "why": "대상 안, 공용 토큰: 목록 행 부제의 대비"},
        {"rule": "contrast", "selector": f"{TAB} [data-discovered-subtitle]", "why": "기존 목록 행 부제와 같은 토큰을 유지하라는 화면 검수 지시"},
        {"rule": "contrast", "selector": f"{TAB} aside p", "why": "대상 안, 공용 토큰: 빈 목록 글의 대비"},
        {"rule": "contrast", "selector": f"{TAB} details.config-advanced > summary > span", "why": "대상 밖 기존 결함: 공용 접는 묶음 표시 글(.config-advanced summary span)의 대비"},
    ]
    every = [1440, 800, 360]
    both = ["light", "dark"]
    for name, fn, widths, themes in [
        ("discovered-list", discovered_list, every, both),
        ("discovered-add", discovered_add, [1440, 360], ["light"]),
        ("discovered-empty", discovered_empty, [1440, 360], ["light"]),
        ("discovered-failure", discovered_failure, [1440, 360], ["light"]),
        ("discovered-long", discovered_long, every, both),
        ("discovered-retry", discovered_retry, [1440, 360], both),
        ("discovered-retry-failure", discovered_retry_failure, [1440], ["light"]),
        ("discovered-locked", discovered_locked, [1440, 360], ["light"]),
        ("discovered-conflict", discovered_conflict, [1440], ["light"]),
        ("discovered-saving", discovered_saving, [1440], ["light"]),
        ("discovered-loading", discovered_loading, [1440, 360], ["light"]),
        ("discovered-select", discovered_select, [1440], ["light"]),
        ("catalog", catalog_document, every, both),
        ("preset-detail", preset_detail, every, both),
        ("preset-new", preset_new, every, ["light"]),
        ("price-detail", price_detail, every, ["light"]),
        ("price-unpriced", price_unpriced, every, ["light"]),
        ("defaults", defaults_select, every, both),
        ("group-row", group_row, every, both),
        ("unpriced-back", unpriced_back, [1440, 360], ["light"]),
        ("edit-after-422", edit_after_invalid, [1440, 360], ["light"]),
        ("saved", saved, [1440, 360], ["light"]),
        ("empty", empty, every, both),
        ("create", create, every, ["light"]),
        ("syntax-locked", syntax_locked, every, both),
        ("conflict", conflict, every, ["light"]),
        ("invalid-fields", invalid_fields, every, both),
        ("load-failure-17", load_failure, [1440, 360], both),
        ("loading", loading, [1440, 360], ["light"]),
        ("focus-14", focus_after_action, [1440, 360], ["light"]),
        ("keyboard-15", keyboard, [1440], ["light"]),
        ("overflow-16", overflow, [360], both),
        ("resize-18", resize, [1440], ["light"]),
        ("draft-away", draft_away, [1440, 360], ["light"]),
        ("draft-reopen", draft_reopen, [1440, 360], ["light"]),
        ("advanced", long_lines, every, ["light"]),
        ("aliases", alias_list, [1440, 360], both),
        ("aliases-add-save", alias_add_save, [1440], ["light"]),
        ("aliases-error-17", alias_invalid, [1440], ["light"]),
        ("aliases-empty", alias_empty, [1440], ["light"]),
        ("aliases-long", alias_long, [360], ["light"]),
        ("aliases-focus-14", alias_focus_14, [1440], ["light"]),
        ("aliases-keyboard-15", alias_keyboard_15, [1440], ["light"]),
        ("aliases-overflow-16", alias_overflow_16, [360], ["light"]),
        ("aliases-resize-18", alias_resize_18, [1440], ["light"]),
        ("aliases-defaults", alias_default_options, [1440, 360], ["light"]),
        ("aliases-defaults-long", alias_default_options_long, [360], ["light"]),
    ]:
        probe.state(name, fn, widths=widths, themes=themes, allow=allow)
