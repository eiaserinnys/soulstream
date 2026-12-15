import atexit
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import card2571_panels_probe as panels
from card2571_index_probe import star_label
from playwright.sync_api import expect


def hover(page, ctx):
    panels.open_index(page, panels.index_ctx(ctx), panels.IndexFake())
    row = panels.card_row(page, panels.TARGET_CARD)
    label = star_label(page)
    label.hover()
    expect(row).to_have_attribute("data-hot", "true")
    page.wait_for_timeout(250)
    color = row.evaluate("el => getComputedStyle(el).backgroundColor")
    row.click()
    page.mouse.move(5, 5)
    page.wait_for_timeout(300)
    assert color == row.evaluate("el => getComputedStyle(el).backgroundColor")
    page.locator("[data-card-close]").click()
    expect(page.locator(panels.CARD_DETAIL)).to_have_count(0)
    star_label(page).hover()
    page.wait_for_timeout(300)
    expect(row).to_have_attribute("data-hot", "true")


def chat(page, ctx):
    panels.open_index(page, panels.index_ctx(ctx), panels.IndexFake())
    panels.card_row(page, panels.TARGET_CARD).click()
    detail = page.locator(".ci-card-detail .v3-detail-pane")
    toggle = page.locator("[data-chronicle-tree-toggle]").first
    toggle.click(timeout=30000)
    row = page.locator("[data-chronicle-session]").first
    before = detail.bounding_box()
    row.click()
    pane = page.get_by_test_id("v3-card-session-chat")
    field = pane.locator("textarea").last
    expect(field).to_be_focused(timeout=15000)
    page.wait_for_timeout(350)
    box = pane.bounding_box()
    width = ctx["width"]
    print("MEASURE", width, before, detail.bounding_box(), box, flush=True)
    assert box["width"] > 0 and box["x"] + box["width"] <= width
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    if width >= 1440:
        after = detail.bounding_box()
        assert abs(before["width"] - after["width"]) < 1
        assert abs(box["x"] - after["x"] - after["width"] - 16) < 1
        expect(page.locator(".constellation-index")).to_have_attribute("data-left", "true" if width == 1920 else "false")
    else:
        expect(page.locator('[data-card-chat="cover"]')).to_be_visible()
    if ctx["name"] in ("keys", "resize"):
        return row, field


def keys(page, ctx):
    row, field = chat(page, ctx)
    field.press("Tab")
    assert not page.evaluate("document.activeElement.closest('.v3-detail-pane') !== null")
    field.press("Escape")
    expect(row).to_be_focused()


def resize(page, ctx):
    _, field = chat(page, ctx)
    field.fill("작성 중인 글")
    scroll = page.locator(".ci-card-detail [data-chronicle-scroll]")
    top = scroll.evaluate("el => { el.scrollTop = 40; return el.scrollTop; }")
    for width, layout in [(1024, "cover"), (1920, "column")]:
        page.set_viewport_size({"width": width, "height": 900})
        expect(page.locator(f'[data-card-chat="{layout}"]')).to_be_visible()
        expect(field).to_have_value("작성 중인 글")
    page.wait_for_timeout(300)
    assert scroll.evaluate("el => el.scrollTop") == top


def scenario(probe):
    panels.SERVER, panels.URL = panels.P.start_server()
    atexit.register(lambda: (panels.SERVER.shutdown(), panels.SERVER.server_close()))
    probe.context_options(locale="ko-KR", reduced_motion="reduce")
    for name, action, widths in [
        ("hover", hover, [1920]), ("focus", chat, [1920, 1440, 1280]),
        ("minimum", chat, [1024]), ("keys", keys, [1024]), ("resize", resize, [1920]),
    ]:
        probe.state(name, action, widths=widths, themes=["dark"], allow=panels.PANELS_ALLOW)
