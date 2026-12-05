"""노드 발견 모델의 목록과 추가 동작을 확인한다."""
from playwright.sync_api import expect

from model_catalog_editor_common import button, capture, draft, field, no_overflow, open_tab, rows, section, settled, shot, advanced, relabel, save


def discovered_list(page, ctx):
    tab = open_tab(page, ctx)
    found = section(tab, "discovered")
    expect(found.get_by_text("Auto B")).to_be_visible()
    expect(found.get_by_text("node-a, node-b", exact=False)).to_be_visible()
    check_layout(page, ctx, found)
    no_overflow(page)
    return shot(page, ctx, "discovered-list", found)


def discovered_add(page, ctx):
    tab = open_tab(page, ctx)
    found = section(tab, "discovered")
    button(found, "프리셋으로 추가").first.click()
    settled(page)
    presets = section(tab, "presets")
    expect(field(presets, "ID")).to_have_value("auto-b")
    expect(field(presets, "ID")).to_be_focused()
    expect(rows(tab, "presets").last.locator("..")).to_have_attribute("data-selected", "true")
    expect(found.get_by_text("Auto B")).to_have_count(0)
    assert draft(tab)["presets"][-1]["model"] == "model-b"
    capture(page, ctx, "discovered-added", presets)
    return page.locator('[data-slot="dialog-popup"]')


def discovered_empty(page, ctx):
    tab = open_tab(page, ctx, "&discovered=empty")
    found = section(tab, "discovered")
    line = found.get_by_text("새로 찾은 모델이 없습니다.")
    expect(line).to_be_visible()
    assert line.evaluate("el => parseFloat(getComputedStyle(el).fontSize)") <= found.locator("h3").first.evaluate("el => parseFloat(getComputedStyle(el).fontSize)")
    assert line.evaluate("el => el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)") <= 2
    return shot(page, ctx, "discovered-empty", found)


def discovered_failure(page, ctx):
    tab = open_tab(page, ctx, "&discovered=failure")
    found = section(tab, "discovered")
    expect(found.get_by_role("alert")).to_contain_text("모델을 불러오지 못했습니다.")
    expect(button(found, "다시 시도")).to_be_visible()
    return shot(page, ctx, "discovered-failure", found)


def check_layout(page, ctx, found):
    info = found.evaluate("""el => {
      const row = el.querySelector('.rounded-floor.border'), title = row.querySelector('[data-discovered-title], h3');
      const text = title.parentElement, action = row.querySelector('button');
      const preset = document.querySelector('[data-catalog-section=presets] [data-settings-list-row] .font-medium');
      const heading = el.querySelector('h3');
      const rect = node => { const b = node.getBoundingClientRect(); return {x:b.x, y:b.y, right:b.right, bottom:b.bottom, width:b.width, height:b.height}; };
      const style = node => { const s = getComputedStyle(node); return {size:parseFloat(s.fontSize), weight:s.fontWeight}; };
      return {row:rect(row), text:rect(text), action:rect(action), title:style(title), preset:style(preset), heading:style(heading)};
    }""")
    assert info["title"] == info["preset"] and info["title"]["size"] <= info["heading"]["size"], info
    if ctx["width"] <= 360:
        assert abs(info["text"]["x"] - info["row"]["x"] - 12) <= 1, info
        assert abs(info["text"]["right"] - info["row"]["right"] + 12) <= 1, info
        assert abs(info["action"]["y"] - info["text"]["bottom"] - 8) <= 1, info
        assert abs(info["action"]["right"] - info["row"]["right"] + 12) <= 1, info
    else:
        assert abs(info["action"]["y"] + info["action"]["height"] / 2 - info["text"]["y"] - info["text"]["height"] / 2) <= 1, info
    assert info["action"]["x"] >= info["row"]["x"] and info["action"]["right"] <= info["row"]["right"], info
    no_overflow(page)


def discovered_long(page, ctx):
    tab = open_tab(page, ctx, "&discovered=long")
    found = section(tab, "discovered")
    expect(found.get_by_text("긴 모델 이름", exact=False)).to_be_visible()
    check_layout(page, ctx, found)
    return shot(page, ctx, "discovered-long", found)


def discovered_retry(page, ctx):
    tab = open_tab(page, ctx, "&discovered=failure-once")
    found = section(tab, "discovered")
    expect(found.get_by_role("alert")).to_be_visible()
    presets = section(tab, "presets")
    rows(tab, "presets").nth(1).click()
    relabel(tab, "Preset Z")
    selected = field(presets, "ID").input_value()
    capture(page, ctx, "discovered-retry-before", found)
    button(found, "다시 시도").click()
    expect(found.get_by_text("Auto B")).to_be_visible()
    expect(field(presets, "이름표")).to_have_value("Preset Z")
    expect(field(presets, "ID")).to_have_value(selected)
    return shot(page, ctx, "discovered-retry", found)


def discovered_retry_failure(page, ctx):
    tab = open_tab(page, ctx, "&discovered=failure")
    found = section(tab, "discovered")
    retry = button(found, "다시 시도")
    retry.click()
    expect(found.get_by_role("alert")).to_be_visible()
    expect(retry).to_be_focused()
    return shot(page, ctx, "discovered-retry-failure", found)


def discovered_locked(page, ctx):
    tab = open_tab(page, ctx)
    advanced(tab).fill('{ "schema_version": ')
    expect(button(section(tab, "discovered"), "프리셋으로 추가").first).to_be_disabled()
    return shot(page, ctx, "discovered-locked", section(tab, "discovered"))


def discovered_conflict(page, ctx):
    tab = open_tab(page, ctx, "&modelCatalogSave=conflict")
    relabel(tab)
    save(tab)
    expect(tab.get_by_role("alert")).to_be_visible()
    expect(button(section(tab, "discovered"), "프리셋으로 추가").first).to_be_disabled()
    return shot(page, ctx, "discovered-conflict", section(tab, "discovered"))


def discovered_saving(page, ctx):
    page.add_init_script("""(() => { const original = Response.prototype.json; Response.prototype.json = async function() {
      const value = await original.call(this); if (window.__holdCatalogSave && value && 'version' in value) return new Promise(() => {}); return value;
    }; })()""")
    tab = open_tab(page, ctx)
    relabel(tab)
    page.evaluate("window.__holdCatalogSave = true")
    save(tab)
    expect(button(section(tab, "discovered"), "프리셋으로 추가").first).to_be_disabled()
    return shot(page, ctx, "discovered-saving", section(tab, "discovered"))


def discovered_loading(page, ctx):
    page.add_init_script("""(() => { const original = Response.prototype.json; Response.prototype.json = async function() {
      const value = await original.call(this); if (value && Array.isArray(value.models) && !('version' in value)) return new Promise(() => {}); return value;
    }; })()""")
    tab = open_tab(page, ctx)
    found = section(tab, "discovered")
    expect(found.locator('[data-slot="frame-loading"]')).to_be_visible()
    return shot(page, ctx, "discovered-loading", found)


def discovered_select(page, ctx):
    tab = open_tab(page, ctx)
    found = section(tab, "discovered")
    title = found.locator("[data-discovered-title]").first
    subtitle = found.locator("[data-discovered-subtitle]").first
    title.dblclick()
    assert page.evaluate("window.getSelection().toString()")
    page.evaluate("window.getSelection().removeAllRanges()")
    box = subtitle.bounding_box()
    page.mouse.move(box["x"] + 2, box["y"] + box["height"] / 2)
    page.mouse.down()
    page.mouse.move(box["x"] + box["width"] - 2, box["y"] + box["height"] / 2, steps=8)
    page.mouse.up()
    assert page.evaluate("window.getSelection().toString()")
    page.evaluate("window.getSelection().removeAllRanges()")
    button(found, "프리셋으로 추가").last.dblclick()
    assert not page.evaluate("window.getSelection().toString()")
    if page.get_by_role("listbox").count():
        page.keyboard.press("Escape")
        expect(page.get_by_role("listbox")).to_have_count(0)
    return shot(page, ctx, "discovered-select", found)
