"""모델 카탈로그 탭의 칸별 폼 상태."""
from __future__ import annotations

from playwright.sync_api import expect

from model_catalog_editor_common import (
    DIALOG, FILE_NOTE, open_tab, settled, section, rows, field, button, advanced, draft, relabel, save, choose, capture, shot,
    right_of, middle_of, columns,
)

LOCKED = "고급 편집의 문법 오류를 먼저 고쳐 주세요."
RATES = ["입력", "캐시 읽기", "캐시 쓰기 5분", "캐시 쓰기 1시간", "출력"]
BASIS = ["통화", "단위", "기준일", "확인일", "모델 매핑 판"]


def switch_row(presets):
    switch = presets.get_by_role("switch", name="신뢰 실행", exact=True)
    label = presets.get_by_text("신뢰 실행", exact=True)
    toggle, edge = switch.bounding_box(), field(presets, "컨텍스트 창(토큰)").bounding_box()
    assert abs(right_of(toggle) - right_of(edge)) <= 1, (toggle, edge)
    line = label.evaluate("""el => { const range = document.createRange(); range.selectNodeContents(el);
      const r = range.getClientRects()[0]; return { x: r.x, y: r.y, width: r.width, height: r.height }; }""")
    assert abs(middle_of(line) - middle_of(toggle)) <= 1 and right_of(line) <= toggle["x"], (line, toggle)
    assert abs(line["x"] - field(presets, "ID").bounding_box()["x"]) <= 1, line
    label.click()
    expect(switch).not_to_be_checked()
    label.click()
    expect(switch).to_be_checked()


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
    switch_row(presets)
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
    detail = columns([field(prices, "모델"), field(prices, "별칭(쉼표로 구분)")])
    assert len(detail) == (1 if ctx["width"] < 640 else 2), detail
    assert columns([field(prices, name) for name in RATES]) == detail, detail
    width = field(prices, "모델").bounding_box()["width"]
    assert all(abs(field(prices, name).bounding_box()["width"] - width) <= 1 for name in RATES), width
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
    expect(defaults.get_by_role("combobox")).to_have_count(4)
    expect(defaults.get_by_role("textbox")).to_have_count(0)
    prices = section(tab, "prices")
    basis = prices.get_by_role("group", name="단가 기준", exact=True)
    expect(basis.get_by_role("textbox")).to_have_count(5)
    inputs = [field(basis, name) for name in BASIS]
    assert len(columns(inputs)) == (1 if ctx["width"] < 640 else 2), columns(inputs)
    outer, boxes = prices.bounding_box(), [item.bounding_box() for item in inputs]
    assert abs(min(box["x"] for box in boxes) - outer["x"]) <= 1, (outer, boxes)
    assert abs(max(right_of(box) for box in boxes) - right_of(outer)) <= 1, (outer, boxes)
    capture(page, ctx, "price-basis", basis)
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
    currency = field(prices, "통화")
    expect(currency).to_have_attribute("aria-invalid", "true")
    currency_error = page.locator(f'[id="{currency.get_attribute("aria-describedby")}"]')
    expect(currency_error).to_have_text("currency is not supported")
    assert currency_error.bounding_box()["y"] >= currency.bounding_box()["y"] + currency.bounding_box()["height"]
    items = tab.get_by_role("alert").get_by_role("listitem")
    expect(items).to_have_count(1)
    expect(items.first).to_contain_text("price_snapshot.sources.sample")
    capture(page, ctx, "invalid-list", tab.get_by_role("alert"))
    capture(page, ctx, "invalid-price", field(prices, "출처"))
    return shot(page, ctx, "invalid", presets)


def group_row(page, ctx):
    tab = open_tab(page, ctx, "&modelCatalog=settings")
    presets = section(tab, "presets")
    name = presets.locator("#model-catalog-new-group")
    add = button(presets, "추가")
    name.evaluate("el => el.scrollIntoView({ block: 'center' })")
    background = "el => getComputedStyle(el).backgroundColor"
    assert name.evaluate(background) == field(presets, "이름표").evaluate(background)
    entry, press = name.bounding_box(), add.bounding_box()
    assert abs(entry["height"] - press["height"]) <= 1 and abs(middle_of(entry) - middle_of(press)) <= 1, (entry, press)
    head = button(presets, "프리셋 추가").bounding_box()
    assert abs(right_of(press) - right_of(head)) <= 1 and press["x"] >= right_of(entry), (entry, press, head)
    assert abs(entry["x"] - presets.bounding_box()["x"]) <= 1, entry
    bounds = [section(tab, name).bounding_box() for name in ("presets", "discovered", "prices")]
    for above, below in zip(bounds, bounds[1:]):
        assert abs(below["y"] - above["y"] - above["height"] - 24) <= 1, (above, below)
    expect(field(presets, "새 그룹")).to_have_count(1)
    capture(page, ctx, "group-row")
    return page.locator(DIALOG)


def unpriced_back(page, ctx):
    tab = open_tab(page, ctx, "&modelCatalog=settings")
    prices = section(tab, "prices")
    values = lambda: [field(prices, name).input_value() for name in RATES]
    before = values()
    box = prices.get_by_role("checkbox", name="단가 없음", exact=True)
    box.click()
    expect(field(prices, "입력")).to_have_count(0)
    box.click()
    expect(field(prices, "입력")).to_have_value(before[0])
    assert values() == before, (before, values())
    return shot(page, ctx, "unpriced-toggle-back", prices)


def edit_after_invalid(page, ctx):
    tab = open_tab(page, ctx, "&modelCatalogSave=invalid")
    relabel(tab)
    save(tab)
    presets, prices = section(tab, "presets"), section(tab, "prices")
    label = field(presets, "이름표")
    expect(label).to_have_attribute("aria-invalid", "true")
    settled(page)
    effort = presets.get_by_role("combobox", name="기본 추론 강도", exact=True)
    badges = tab.locator("[data-settings-list-row]", has_text="오류")
    items = tab.get_by_role("alert").get_by_role("listitem")
    expect(badges).to_have_count(2)
    capture(page, ctx, "edit-after-422-before", presets)
    label.press("End")
    page.keyboard.type("x")
    expect(label).not_to_have_attribute("aria-invalid", "true")
    expect(effort).to_have_attribute("aria-invalid", "true")
    expect(field(prices, "출처")).to_have_attribute("aria-invalid", "true")
    expect(badges).to_have_count(2)
    expect(items).to_have_count(1)
    capture(page, ctx, "edit-after-422-after", presets)
    choose(page, presets, "기본 추론 강도", "low")
    expect(effort).not_to_have_attribute("aria-invalid", "true")
    expect(badges).to_have_count(1)
    expect(items).to_have_count(1)
    presets.evaluate("el => el.scrollIntoView({ block: 'start' })")
    return page.locator(DIALOG)
