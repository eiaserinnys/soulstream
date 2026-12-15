import atexit
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import card2571_panels_probe as panels
from card2571_index_probe import HOVER_TIP, STATE, click_notice, open_notice, star_label, wait_notice
from playwright.sync_api import expect


def check_hot(page, row, number):
    expect(page.locator(".v3-card-rail-row[data-hot]")).to_have_count(1)
    expect(row).to_have_attribute("data-hot", "true")
    expect(page.locator(".constellation-hud .lbl.is-hot")).to_have_count(1)
    expect(star_label(page, number)).to_have_class(re.compile(r".*\bis-hot\b.*"))
    expect(page.locator(HOVER_TIP)).to_have_count(0)


def dock_bounds(page):
    dock = page.get_by_test_id("ci-pas-dock")
    box = dock.bounding_box()
    left = page.get_by_test_id("ci-ledger").bounding_box()
    right = page.get_by_test_id("ci-inspector").bounding_box()
    gap = dock.evaluate("el => parseFloat(getComputedStyle(el).getPropertyValue('--cst-space-2'))")
    assert left["x"] + left["width"] + gap <= box["x"], (left, box)
    assert box["x"] + box["width"] <= right["x"] - gap, (box, right)
    hits = dock.locator('[data-slot="chat-composer-anchor"] button').evaluate_all("""buttons =>
      buttons.filter(b => b.checkVisibility()).map(b => {
        const r = b.getBoundingClientRect();
        return b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      })""")
    print("DOCK", page.viewport_size["width"], box, hits, flush=True)
    assert hits == [True, True, True], hits


def hover(page, ctx):
    panels.open_index(page, panels.index_ctx(ctx), panels.IndexFake())
    row = panels.card_row(page, panels.TARGET_CARD)
    label = star_label(page)
    label.hover()
    expect(row).to_have_attribute("data-hot", "true")
    page.wait_for_timeout(250)
    other = panels.card_row(page, "desk-2111")
    other.hover()
    check_hot(page, other, "#2111")
    label.hover()
    expect(row).to_have_attribute("data-hot", "true")
    page.mouse.move(4, 4)
    expect(page.locator(".v3-card-rail-row[data-hot], .lbl.is-hot")).to_have_count(0)
    label.hover()
    color = row.evaluate("el => getComputedStyle(el).backgroundColor")
    row.click()
    page.mouse.move(5, 5)
    page.wait_for_timeout(300)
    assert color == row.evaluate("el => getComputedStyle(el).backgroundColor")
    star_label(page, "#2105").hover()
    same = panels.card_row(page, "desk-2105")
    same.hover()
    check_hot(page, same, "#2105")
    page.locator("[data-card-close]").click()
    expect(page.locator(panels.CARD_DETAIL)).to_have_count(0)
    star_label(page).hover()
    other.hover()
    check_hot(page, other, "#2111")


def chat(page, ctx):
    panels.open_index(page, panels.index_ctx(ctx), panels.IndexFake())
    panels.card_row(page, panels.TARGET_CARD).click()
    detail = page.locator(".ci-card-detail .v3-detail-pane")
    toggle = page.locator("[data-chronicle-tree-toggle]").first
    toggle.click(timeout=30000)
    row = page.locator("[data-chronicle-session]").first
    held = []
    if ctx["name"] == "history":
        page.route(f"**/sessions/{panels.CARD_SESSION}/timeline*", lambda route: held.append(route))
    before = detail.bounding_box()
    row.click()
    pane = page.get_by_test_id("v3-card-session-chat")
    field = pane.locator("textarea").last
    if ctx["name"] == "history":
        expect(pane.locator(".v3-frame-loading-label").first).to_be_visible(timeout=15000)
        assert held
    else:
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
    if ctx["name"] == "focus" and width >= 1440:
        dock_bounds(page)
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


def expanded(page, ctx):
    chat(page, ctx)
    dock = page.get_by_test_id("ci-pas-dock")
    dock.locator("textarea").last.click()
    expect(dock).to_have_attribute("data-expanded", "true")
    dock_bounds(page)


def close_card(page, ctx):
    panels.open_index(page, panels.index_ctx(ctx), panels.IndexFake())
    for method in ["Escape", "back"]:
        panels.card_row(page, panels.TARGET_CARD).click()
        close = page.locator("[data-card-close]")
        expect(close).to_be_visible()
        if ctx["width"] > 1024:
            page.locator("[data-chronicle-tree-toggle]").first.click()
            page.locator("[data-chronicle-session]").first.click()
            expect(page.locator('[data-card-chat="column"]')).to_be_visible()
        expect(page.locator(".ci-left.is-collapsed")).to_be_visible()
        if method == "back":
            close.click()
        else:
            page.keyboard.press("Escape")
            if ctx["width"] > 1024:
                expect(page.get_by_test_id("v3-card-session-chat")).to_have_count(0)
                page.keyboard.press("Escape")
        expect(page.locator(panels.CARD_DETAIL)).to_have_count(0)
        expect(page.locator(".ci-left.is-collapsed")).to_have_count(0)
        expect(page.locator(f'.v3-card-rail-row[data-card-id="{panels.TARGET_CARD}"]')).to_be_focused()
        page.mouse.move(4, 4)


def notice(page, ctx):
    fake = panels.IndexFake()
    fake.lookup_fails = ctx["name"] == "notice-fail"
    fake.hold_lookup = not fake.lookup_fails
    open_notice(page, panels.index_ctx(ctx), fake)
    wait_notice(page, index=1)
    click_notice(page, index=1)
    status = "error" if fake.lookup_fails else "loading"
    frame = page.locator(f'[data-notice-status="{status}"]')
    expect(frame).to_be_visible(timeout=30000)
    toggle = page.locator(".ci-left-toggle")
    ledger = page.get_by_test_id("ci-ledger")
    for step, expanded in enumerate([True, False, True]):
        if step:
            toggle.click()
        expect(toggle).to_have_attribute("aria-expanded", str(expanded).lower())
        expect(frame).to_be_visible()
        left = ledger.bounding_box()
        dock = page.get_by_test_id("ci-pas-dock").bounding_box()
        slot = page.get_by_test_id("ci-notice-slot").bounding_box()
        edges = [(round(r["x"]), round(r["x"] + r["width"])) for r in (left, dock, slot)]
        print("NOTICE", status, step, edges, flush=True)
        assert left["x"] + left["width"] <= dock["x"]
        assert dock["x"] + dock["width"] <= slot["x"]
        if expanded:
            expect(ledger.locator(".v3-card-rail-row").first).to_be_visible()
            assert edges == [(16, 282), (298, 550), (578, 1008)], edges
        else:
            expect(ledger.locator(".v3-card-rail-row")).to_have_count(0)


def scenario(probe):
    panels.SERVER, panels.URL = panels.P.start_server()
    atexit.register(lambda: (panels.SERVER.shutdown(), panels.SERVER.server_close()))
    probe.context_options(locale="ko-KR", reduced_motion="reduce")
    for name, action, widths in [
        ("hover", hover, [1920]), ("focus", chat, [1920, 1600, 1440, 1280]),
        ("history", chat, [1920, 1440]), ("expanded", expanded, [1440]),
        ("closed", close_card, [1024, 1440, 1600]), ("notice", notice, [1024]),
        ("minimum", chat, [1024]), ("keys", keys, [1024]), ("resize", resize, [1920]),
    ]:
        probe.state(name, action, widths=widths, themes=["dark"], allow=panels.PANELS_ALLOW)
    probe.state("notice-fail", notice, widths=[1024], themes=["dark"], allow=panels.PANELS_ALLOW + STATE["notice-fail"])
