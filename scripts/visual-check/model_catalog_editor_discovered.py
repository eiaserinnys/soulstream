"""노드 발견 모델의 목록과 추가 동작을 확인한다."""
from playwright.sync_api import expect

from model_catalog_editor_common import button, capture, draft, field, no_overflow, open_tab, rows, section, settled, shot


def discovered_list(page, ctx):
    tab = open_tab(page, ctx)
    found = section(tab, "discovered")
    expect(found.get_by_text("Auto B")).to_be_visible()
    expect(found.get_by_text("node-a, node-b", exact=False)).to_be_visible()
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
    expect(rows(tab, "presets").last.locator(".." )).to_have_attribute("data-selected", "true")
    expect(found.get_by_text("Auto B")).to_have_count(0)
    assert draft(tab)["presets"][-1]["model"] == "model-b"
    capture(page, ctx, "discovered-added", presets)
    return page.locator('[data-slot="dialog-popup"]')


def discovered_empty(page, ctx):
    tab = open_tab(page, ctx, "&discovered=empty")
    found = section(tab, "discovered")
    expect(found.get_by_text("문서에 없는 자동 모델이 없습니다.")).to_be_visible()
    return shot(page, ctx, "discovered-empty", found)


def discovered_failure(page, ctx):
    tab = open_tab(page, ctx, "&discovered=failure")
    found = section(tab, "discovered")
    expect(found.get_by_text("모델을 불러오지 못했습니다.")).to_be_visible()
    return shot(page, ctx, "discovered-failure", found)
