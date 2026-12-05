"""모델 카탈로그 탭의 칸별 폼 상태."""
from __future__ import annotations

from playwright.sync_api import expect

from model_catalog_editor_common import (
    DIALOG, FILE_NOTE, open_tab, settled, section, rows, field, button, advanced, draft, relabel, save, choose, capture, shot,
)

LOCKED = "고급 편집의 문법 오류를 먼저 고쳐 주세요."


def preset_detail(page, ctx):
    tab = open_tab(page, ctx, "&modelCatalog=settings")
    presets = section(tab, "presets")
    expect(tab.get_by_text(FILE_NOTE)).to_have_count(0)
    expect(field(presets, "ID")).to_have_value("preset-a")
    expect(field(presets, "ID")).to_have_attribute("readonly", "")
    expect(field(presets, "컨텍스트 창(토큰)")).to_have_value("200000")
    expect(presets.get_by_role("checkbox", name="medium", exact=True)).to_be_checked()
    expect(presets.get_by_role("switch", name="신뢰 실행", exact=True)).to_be_checked()
    shot(page, ctx, "preset-detail", presets)
    capture(page, ctx, "preset-detail-end", field(presets, "컨텍스트 창(토큰)"))
    capture(page, ctx, "preset-fields", presets.get_by_role("heading", name="Preset A", exact=True))
    field(presets, "프리셋 검색").fill("preset-c")
    expect(rows(tab, "presets")).to_have_count(1)
    field(presets, "프리셋 검색").press("Enter")
    expect(button(tab, "저장")).to_be_disabled()
    rows(tab, "presets").first.click()
    expect(field(presets, "ID")).to_have_value("preset-c")
    field(presets, "프리셋 검색").fill("없는 이름")
    expect(presets.get_by_text("검색 결과가 없습니다.")).to_be_visible()
    field(presets, "프리셋 검색").fill("")
    rows(tab, "presets").first.click()
    presets.evaluate("el => el.scrollIntoView({ block: 'start' })")
    return page.locator(DIALOG)


def preset_new(page, ctx):
    tab = open_tab(page, ctx, "&modelCatalog=settings")
    presets = section(tab, "presets")
    button(presets, "프리셋 추가").click()
    expect(rows(tab, "presets")).to_have_count(9)
    settled(page)
    expect(field(presets, "ID")).to_be_focused()
    expect(field(presets, "ID")).not_to_have_attribute("readonly", "")
    page.keyboard.type("preset-new")
    expect(button(tab, "저장")).to_be_enabled()
    choose(page, presets, "백엔드", "claude")
    value = draft(tab)["presets"][-1]
    assert value == {"id": "preset-new", "label": "", "backend": "claude", "model": ""}, value
    assert rows(tab, "presets").last.evaluate("""el => { const row = el.getBoundingClientRect(), box = el.parentElement.parentElement.getBoundingClientRect();
      return row.top >= box.top - 1 && row.bottom <= box.bottom + 1; }""")
    return shot(page, ctx, "preset-new", presets)


def price_detail(page, ctx):
    tab = open_tab(page, ctx, "&modelCatalog=settings")
    prices = section(tab, "prices")
    expect(field(prices, "캐시 읽기")).to_have_value("1")
    field(prices, "입력").focus()
    page.keyboard.press("End")
    page.keyboard.type(".5")
    expect(field(prices, "입력")).to_have_value("2.5")
    field(prices, "캐시 읽기").fill("")
    rates = draft(tab)["models"][0]["rates"]
    assert rates["input"] == 2.5 and rates["cache_read"] is None, rates
    return shot(page, ctx, "price-detail", prices)


def price_unpriced(page, ctx):
    tab = open_tab(page, ctx, "&modelCatalog=settings")
    prices = section(tab, "prices")
    rows(tab, "prices").nth(1).click()
    expect(prices.get_by_role("checkbox", name="단가 없음", exact=True)).to_be_checked()
    expect(field(prices, "입력")).to_have_count(0)
    shot(page, ctx, "price-unpriced", prices)
    prices.get_by_role("checkbox", name="단가 없음", exact=True).click()
    expect(field(prices, "입력")).to_have_value("")
    assert set(draft(tab)["models"][1]["rates"].values()) == {None}
    prices.get_by_text("단가 없음", exact=True).click()
    assert draft(tab)["models"][1]["rates"] is None
    prices.evaluate("el => el.scrollIntoView({ block: 'start' })")
    return page.locator(DIALOG)


def defaults_select(page, ctx):
    tab = open_tab(page, ctx, "&modelCatalog=settings")
    defaults = section(tab, "defaults")
    choose(page, defaults, "턴 요약", "preset-c")
    assert draft(tab)["task_defaults"]["turn_summary"] == {"model_preset": "preset-c"}
    expect(button(tab, "저장")).to_be_enabled()
    shot(page, ctx, "defaults", defaults)
    defaults.get_by_role("combobox", name="영구 세션", exact=True).click()
    expect(page.get_by_role("listbox")).to_be_visible()
    capture(page, ctx, "defaults-open")
    page.keyboard.press("Escape")
    expect(page.get_by_role("listbox")).to_have_count(0)
    defaults.evaluate("el => el.scrollIntoView({ block: 'start' })")
    return page.locator(DIALOG)


def syntax_locked(page, ctx):
    tab = open_tab(page, ctx)
    editor = advanced(tab)
    editor.fill('{ "schema_version": ')
    expect(tab.get_by_text(LOCKED)).to_be_visible()
    expect(field(section(tab, "presets"), "이름표")).to_be_disabled()
    expect(field(section(tab, "presets"), "이름표")).to_have_value("Preset A")
    expect(button(tab, "프리셋 추가")).to_be_disabled()
    expect(section(tab, "presets").get_by_role("checkbox", name="low", exact=True)).to_have_attribute("aria-disabled", "true")
    save(tab)
    alert = tab.get_by_role("alert")
    expect(alert).to_contain_text("JSON 문법 오류")
    expect(editor).to_have_attribute("aria-invalid", "true")
    assert alert.get_attribute("id") == editor.get_attribute("aria-describedby")
    capture(page, ctx, "syntax-end", button(tab, "저장"))
    return shot(page, ctx, "syntax-locked", tab.get_by_text(LOCKED))


def invalid_fields(page, ctx):
    tab = open_tab(page, ctx, "&modelCatalogSave=invalid")
    relabel(tab)
    save(tab)
    presets, prices = section(tab, "presets"), section(tab, "prices")
    label = field(presets, "이름표")
    expect(label).to_have_attribute("aria-invalid", "true")
    settled(page)
    expect(label).to_be_focused()
    expect(field(presets, "ID")).to_have_value("preset-b")
    error = page.locator(f'[id="{label.get_attribute("aria-describedby")}"]')
    expect(error).to_have_text("model preset label required")
    assert error.bounding_box()["y"] >= label.bounding_box()["y"] + label.bounding_box()["height"]
    effort = presets.get_by_role("combobox", name="기본 추론 강도", exact=True)
    expect(effort).to_have_attribute("aria-invalid", "true")
    effort_error = page.locator(f'[id="{effort.get_attribute("aria-describedby")}"]')
    assert effort_error.bounding_box()["y"] >= effort.bounding_box()["y"] + effort.bounding_box()["height"]
    expect(rows(tab, "presets").nth(1)).to_contain_text("오류")
    expect(rows(tab, "prices").nth(1)).to_contain_text("오류")
    expect(field(prices, "출처")).to_have_attribute("aria-invalid", "true")
    items = tab.get_by_role("alert").get_by_role("listitem")
    expect(items).to_have_count(1)
    expect(items.first).to_contain_text("price_snapshot.sources.sample")
    capture(page, ctx, "invalid-list", tab.get_by_role("alert"))
    capture(page, ctx, "invalid-price", field(prices, "출처"))
    return shot(page, ctx, "invalid", presets)
