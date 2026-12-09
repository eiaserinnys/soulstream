"""모델 카탈로그 탭 「패밀리 이름」 구역의 상태와 조작."""
from __future__ import annotations

from playwright.sync_api import expect

from model_catalog_editor_common import (
    DIALOG, TAB, open_tab, settled, section, rows, field, button, draft, relabel, save, choose, no_overflow, capture, shot,
)

ADD, DELETE, TARGET = "패밀리 이름 추가", "패밀리 이름 삭제", "가리킬 프리셋"
NONE = "패밀리 이름이 없습니다."


def target_of(aliases):
    return aliases.get_by_role("combobox", name=TARGET, exact=True)


def alias_list(page, ctx):
    tab = open_tab(page, ctx)
    aliases = section(tab, "aliases")
    expect(aliases).to_be_visible()
    order = tab.locator("[data-catalog-section]").evaluate_all("els => els.map(el => el.dataset.catalogSection)")
    assert order[:2] == ["presets", "aliases"], order
    expect(rows(tab, "aliases")).to_have_count(4)
    expect(field(aliases, "ID")).to_have_value("family-a")
    expect(field(aliases, "ID")).to_have_attribute("readonly", "")
    expect(field(aliases, "이름표")).to_have_value("Family A")
    expect(target_of(aliases)).to_contain_text("preset-a")
    rows(tab, "aliases").nth(2).click()
    expect(field(aliases, "ID")).to_have_value("family-c")
    expect(target_of(aliases)).to_contain_text("preset-d")
    expect(button(tab, "저장")).to_be_disabled()
    return shot(page, ctx, "aliases", aliases)


def alias_add_save(page, ctx):
    tab = open_tab(page, ctx)
    aliases = section(tab, "aliases")
    button(aliases, ADD).click()
    expect(rows(tab, "aliases")).to_have_count(5)
    settled(page)
    expect(field(aliases, "ID")).to_be_focused()
    expect(field(aliases, "ID")).not_to_have_attribute("readonly", "")
    page.keyboard.type("family-new")
    field(aliases, "이름표").fill("Family New")
    choose(page, aliases, TARGET, "preset-e")
    assert draft(tab)["preset_aliases"][-1] == {"id": "family-new", "target": "preset-e", "label": "Family New"}
    expect(button(tab, "저장")).to_be_enabled()
    capture(page, ctx, "aliases-add", aliases)
    save(tab)
    expect(tab.get_by_role("status").filter(has_text="저장했습니다.")).to_be_visible()
    expect(field(aliases, "ID")).to_have_attribute("readonly", "")
    expect(button(tab, "저장")).to_be_disabled()
    return shot(page, ctx, "aliases-saved", aliases)


def alias_invalid(page, ctx):
    tab = open_tab(page, ctx, "&modelCatalogSave=invalid-alias")
    aliases = section(tab, "aliases")
    field(aliases, "이름표").fill("Family Z")
    save(tab)
    settled(page)
    target = target_of(aliases)
    expect(target).to_have_attribute("aria-invalid", "true")
    expect(aliases.get_by_text("is not a model preset id")).to_be_visible()
    expect(rows(tab, "aliases").nth(0)).to_contain_text("오류")
    expect(rows(tab, "aliases").nth(1)).to_contain_text("오류")
    expect(rows(tab, "aliases").nth(2)).not_to_contain_text("오류")
    capture(page, ctx, "aliases-invalid-target", aliases)
    rows(tab, "aliases").nth(1).click()
    expect(field(aliases, "ID")).to_have_attribute("aria-invalid", "true")
    expect(aliases.get_by_text("collides with model preset id")).to_be_visible()
    field(aliases, "ID").evaluate("el => el.removeAttribute('readonly')")
    return shot(page, ctx, "aliases-invalid-id", aliases)


def alias_empty(page, ctx):
    tab = open_tab(page, ctx, "&modelCatalog=no-aliases")
    aliases = section(tab, "aliases")
    expect(aliases.get_by_text(NONE)).to_be_visible()
    expect(rows(tab, "aliases")).to_have_count(0)
    expect(field(aliases, "ID")).to_have_count(0)
    expect(button(aliases, ADD)).to_be_enabled()
    expect(button(tab, "저장")).to_be_disabled()
    return shot(page, ctx, "aliases-empty", aliases)


def alias_long(page, ctx):
    tab = open_tab(page, ctx, "&modelCatalog=aliases-long")
    aliases = section(tab, "aliases")
    expect(rows(tab, "aliases")).to_have_count(3)
    expect(field(aliases, "ID")).to_have_value("family-" + "long-" * 24 + "end")
    no_overflow(page)
    rows(tab, "aliases").nth(0).evaluate("el => el.scrollIntoView({ block: 'nearest' })")
    return shot(page, ctx, "aliases-long", aliases)


def alias_focus_14(page, ctx):
    tab = open_tab(page, ctx, "&modelCatalog=no-aliases")
    aliases = section(tab, "aliases")
    button(aliases, ADD).click()
    settled(page)
    expect(field(aliases, "ID")).to_be_focused()
    button(aliases, DELETE).click()
    settled(page)
    expect(aliases.get_by_text(NONE)).to_be_visible()
    expect(button(aliases, ADD)).to_be_focused()
    tab = open_tab(page, ctx)
    aliases = section(tab, "aliases")
    button(aliases, ADD).click()
    settled(page)
    expect(field(aliases, "ID")).to_be_focused()
    button(aliases, DELETE).click()
    settled(page)
    expect(rows(tab, "aliases")).to_have_count(4)
    expect(rows(tab, "aliases").nth(3)).to_be_focused()
    return page.locator(DIALOG)


def alias_keyboard_15(page, ctx):
    tab = open_tab(page, ctx)
    aliases = section(tab, "aliases")
    button(aliases, ADD).focus()
    page.keyboard.press("Tab")
    expect(rows(tab, "aliases").first).to_be_focused()
    for _ in range(4):
        page.keyboard.press("Tab")
    expect(button(aliases, DELETE)).to_be_focused()
    page.keyboard.press("Tab")
    expect(field(aliases, "ID")).to_be_focused()
    page.keyboard.press("Tab")
    expect(field(aliases, "이름표")).to_be_focused()
    page.keyboard.press("Tab")
    target = target_of(aliases)
    expect(target).to_be_focused()
    page.keyboard.press("Enter")
    expect(page.get_by_role("listbox")).to_be_visible()
    page.keyboard.press("Escape")
    expect(page.get_by_role("listbox")).to_have_count(0)
    expect(page.locator(DIALOG)).to_have_count(1)
    settled(page)
    expect(target).to_be_focused()
    return page.locator(DIALOG)


def alias_overflow_16(page, ctx):
    tab = open_tab(page, ctx, "&modelCatalog=aliases-long")
    aliases = section(tab, "aliases")
    button(aliases, ADD).click()
    settled(page)
    field(aliases, "ID").fill("긴이름" * 40)
    field(aliases, "이름표").fill("긴이름" * 40)
    no_overflow(page)
    capture(page, ctx, "aliases-overflow-new", aliases)
    rows(tab, "aliases").nth(0).click()
    no_overflow(page)
    for item in (button(tab, "다시 불러오기"), button(tab, "저장")):
        item.scroll_into_view_if_needed()
        rect = item.bounding_box()
        assert rect["x"] >= 0 and rect["x"] + rect["width"] <= ctx["width"], rect
    return shot(page, ctx, "aliases-overflow", aliases)


def alias_resize_18(page, ctx):
    tab = open_tab(page, ctx)
    aliases = section(tab, "aliases")
    rows(tab, "aliases").nth(2).click()
    field(aliases, "이름표").fill("바꾸는 중")
    page.locator(".config-detail").evaluate("el => { el.scrollTop = el.scrollHeight; }")
    target = target_of(aliases)
    target.click()
    page.set_viewport_size({"width": 360, "height": 1000})
    page.wait_for_timeout(300)
    listbox = page.get_by_role("listbox")
    if listbox.count():
        popup = listbox.bounding_box()
        assert popup["x"] >= 0 and popup["x"] + popup["width"] <= 360, popup
    if page.get_by_role("button", name="모든 설정", exact=True).count() and not tab.is_visible():
        page.get_by_test_id("config-category-nav").get_by_role("button", name="모델 카탈로그", exact=True).click()
    expect(field(aliases, "이름표")).to_have_value("바꾸는 중")
    expect(field(aliases, "ID")).to_have_value("family-c")
    no_overflow(page)
    page.set_viewport_size({"width": 1440, "height": 1000})
    expect(field(aliases, "이름표")).to_have_value("바꾸는 중")
    page.wait_for_timeout(300)
    if listbox.count():
        page.keyboard.press("Escape")
        expect(listbox).to_have_count(0)
        expect(page.locator(DIALOG)).to_have_count(1)
    no_overflow(page)
    aliases.evaluate("el => el.scrollIntoView({ block: 'start' })")
    return page.locator(DIALOG)
