#!/usr/bin/env python3
"""card2120_desk_probe.py의 조작 상태: 초점, Tab과 Esc, 좁은 폭, 목록 실패, 창 크기 바꾸기."""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import expect
from card2120_desk_fixtures import LONG_NOW, LONG_TITLE, desk_cards
from card2120_desk_page import (ACTIVE, UNREAD, detail, drawer, note, notice, open_dashboard, open_from_list, open_from_notice,
                                open_pas, open_task_list, rail, resize, row, settled, shell, task_list, toggle, unread_rows,
                                workspace)

FOCUSED = """() => { const element = document.activeElement;
  return [element.getAttribute('role') || element.tagName.toLowerCase(), (element.getAttribute('aria-label') || element.textContent).trim().slice(0, 40),
    !!element.closest('[role="dialog"], [role="menu"]')]; }"""
LOAD_ERROR, RETRY = "작업 목록을 불러오지 못했습니다.", "다시 시도"


def focus_after_press(page, ctx):
    open_pas(page, ctx)
    open_task_list(page)
    notice(page).focus()
    page.keyboard.press("Enter")
    settled(page)
    first = page.evaluate(ACTIVE)
    assert first["label"] == "카드 닫기" and first["visible"], first
    page.keyboard.press("Escape")
    expect(workspace(page)).to_have_count(0)
    expect(notice(page)).to_be_focused()
    expect(notice(page)).to_contain_text("새 변경 3건")
    assert unread_rows(task_list(page)) == sorted(UNREAD)
    returned = page.evaluate(ACTIVE)
    opener = task_list(page).locator('[data-card-id="desk-2111"]')
    opener.focus()
    page.keyboard.press("Enter")
    settled(page)
    page.keyboard.press("Escape")
    expect(workspace(page)).to_have_count(0)
    expect(opener).to_be_focused()
    expect(notice(page)).to_contain_text("새 변경 2건")
    note(ctx, notice_open=first["label"], notice_close=returned["label"][:20], list_close="누른 작업 목록 행")
    notice(page).focus()
    page.keyboard.press("Shift+Tab")
    page.keyboard.press("Tab")
    expect(notice(page)).to_be_focused()


def tab_cycle(page, limit=60):
    seen = []
    for _ in range(limit):
        page.keyboard.press("Tab")
        current = page.evaluate(ACTIVE)
        assert current["workspace"] and current["visible"], (current, seen[-3:])
        seen.append(current)
        if len(seen) > 1 and current == seen[0]:
            return seen[:-1]
    raise AssertionError(f"Tab 순환이 끝나지 않음: {[item['label'] for item in seen]}")


def tab_and_escape(page, ctx):
    draft = "작업대를 열기 전에 적던 글"
    if ctx["width"] >= 1180:
        open_pas(page, ctx)
        composer = page.locator(".persistent-session-main [data-slot='chat-input-composer'] textarea")
        composer.fill(draft)
        open_from_notice(page)
        cycle = tab_cycle(page)
        regions = [item["region"] for item in cycle]
        start = regions.index("divider")
        ordered = regions[start:] + regions[:start]
        order = ["divider", "rail", "detail"]
        assert ordered == sorted(ordered, key=order.index), ordered
        page.keyboard.press("Shift+Tab")
        assert page.evaluate(ACTIVE)["workspace"]
        page.keyboard.press("Escape")
        expect(workspace(page)).to_have_count(0)
        expect(composer).to_have_value(draft)
        expect(notice(page)).to_be_focused()
        note(ctx, cycle=[f"{item['region']}:{item['label']}" for item in cycle])
        return
    open_pas(page, ctx)
    open_from_list(page, "desk-2120")
    toggle(page).focus()
    page.keyboard.press("Enter")
    expect(row(page, "desk-2120")).to_be_focused()
    labels = []
    for _ in range(12):
        page.keyboard.press("Tab")
        current = page.evaluate(ACTIVE)
        assert current["drawer"] and current["visible"], current
        labels.append(current["label"])
    page.keyboard.press("Escape")
    expect(drawer(page)).to_have_count(0)
    expect(toggle(page)).to_be_focused()
    expect(detail(page)).to_be_visible()
    cycle = tab_cycle(page)
    page.keyboard.press("Escape")
    expect(workspace(page)).to_have_count(0)
    expect(shell(page)).to_be_visible()
    note(ctx, drawer=labels, cycle=[f"{item['region']}:{item['label']}" for item in cycle], close=page.evaluate(ACTIVE)["label"][:40])


def inline_layers(page, ctx):
    open_pas(page, ctx, unread=("desk-2120",))
    open_from_notice(page)
    result = {}
    strip = detail(page).get_by_test_id("card-evidence-strip")
    if strip.get_by_role("button", name="펼치기", exact=True).count():
        strip.get_by_role("button", name="펼치기", exact=True).click()
    thumbnail = strip.get_by_role("button", name="1440 PAS 화면", exact=True)
    thumbnail.focus()
    page.keyboard.press("Enter")
    viewer = page.get_by_role("dialog")
    expect(viewer).to_be_visible()
    page.wait_for_timeout(200)
    result["viewer_first"] = page.evaluate(FOCUSED)
    page.keyboard.press("Escape")
    expect(viewer).to_have_count(0)
    expect(thumbnail).to_be_focused()
    bar = detail(page).get_by_test_id("card-decide-bar")
    snooze = bar.locator("[data-card-snooze]")
    snooze.focus()
    page.keyboard.press("Enter")
    expect(page.get_by_role("menu")).to_be_visible()
    page.wait_for_timeout(200)
    result["snooze_first"] = page.evaluate(FOCUSED)
    page.keyboard.press("Escape")
    expect(page.get_by_role("menu")).to_have_count(0)
    expect(snooze).to_be_focused()
    expect(workspace(page)).to_be_visible()
    instruct = bar.get_by_role("button", name="지시 적기", exact=True)
    instruct.focus()
    page.keyboard.press("Enter")
    editor = detail(page).locator(".v3-card-composer-slot textarea")
    expect(editor).to_be_focused()
    result["composer_first"] = page.evaluate(ACTIVE)["label"]
    editor.fill("첫 줄")
    page.keyboard.press("Shift+Enter")
    expect(editor).to_have_value("첫 줄\n")
    page.keyboard.press("Escape")
    expect(editor).to_have_count(0)
    expect(workspace(page)).to_be_visible()
    page.wait_for_timeout(200)
    result["composer_close"] = page.evaluate(ACTIVE)["label"]
    assert result["composer_close"] == "지시 적기", result
    note(ctx, **result)


def narrow_list(page, ctx):
    open_pas(page, ctx, cards=desk_cards(LONG_TITLE, LONG_NOW))
    open_task_list(page)
    assert_fits(page, task_list(page).locator("[data-card-id]"))


def narrow_drawer(page, ctx):
    open_pas(page, ctx, cards=desk_cards(LONG_TITLE, LONG_NOW))
    open_from_list(page, "desk-2120")
    toggle(page).click()
    expect(drawer(page)).to_be_visible()
    assert_fits(page, rail(page).locator("[data-card-id]"))
    texts = row(page, "desk-2120").evaluate("""row => ({
      number: row.querySelector('.v3-card-rail-number').getClientRects().length,
      lines: ['.v3-card-rail-title', '.v3-card-rail-now'].map(name => {
        const text = row.querySelector(name), style = getComputedStyle(text);
        return {width: text.clientWidth, ellipsis: style.textOverflow === 'ellipsis' && text.scrollWidth > text.clientWidth,
          height: text.clientHeight / parseFloat(style.lineHeight)};
      }),
    })""")
    assert texts["number"] == 1 and all(line["width"] >= 60 and line["ellipsis"] and line["height"] < 1.5 for line in texts["lines"]), texts
    note(ctx, rows=texts)


def narrow_detail(page, ctx):
    open_pas(page, ctx, cards=desk_cards(LONG_TITLE, LONG_NOW))
    open_from_list(page, "desk-2120")
    assert_fits(page, detail(page).get_by_test_id("card-decide-bar").get_by_role("button"))


def narrow_dashboard(page, ctx):
    open_dashboard(page, ctx, desk_cards(LONG_TITLE, LONG_NOW))
    assert_fits(page, detail(page).get_by_test_id("card-decide-bar").get_by_role("button"))


def assert_fits(page, elements):
    page.wait_for_timeout(300)
    sizes = page.evaluate("() => [document.documentElement.scrollWidth, innerWidth]")
    assert sizes[0] <= sizes[1], sizes
    assert elements.count() > 0
    for element in elements.all():
        box = element.bounding_box()
        assert box["x"] >= 0 and box["x"] + box["width"] <= sizes[1] + 0.5, (box, sizes)


def fail_list(page, ctx):
    fake = open_pas(page, ctx)
    if ctx["width"] >= 1180:
        open_from_notice(page)
    else:
        open_from_list(page, "desk-2120")
    fake.list_fails = True
    detail(page).get_by_test_id("card-decide-bar").get_by_role("button", name="보류", exact=True).click()
    expect(detail(page).get_by_test_id("card-decide-bar")).to_contain_text("보류")
    if ctx["width"] < 820:
        toggle(page).click()
        expect(drawer(page)).to_be_visible()
    alert = rail(page).get_by_role("alert")
    expect(alert).to_contain_text(LOAD_ERROR, timeout=10000)
    expect(rail(page).locator("[data-card-id]")).to_have_count(0)
    expect(alert.get_by_role("button", name=RETRY, exact=True)).to_be_visible()
    expect(detail(page).get_by_test_id("card-decide-bar").get_by_role("button", name="되돌리기", exact=True)).to_have_count(0, timeout=10000)
    return fake


def list_error(page, ctx):
    fail_list(page, ctx)
    page.wait_for_timeout(300)


def list_retry(page, ctx):
    fake = fail_list(page, ctx)
    retry = rail(page).get_by_role("alert").get_by_role("button", name=RETRY, exact=True)
    fake.list_fails = False
    retry.focus()
    page.keyboard.press("Enter")
    expect(rail(page).get_by_role("alert")).to_have_count(0)
    expect(rail(page).locator("[data-card-id]:focus")).to_have_count(1)
    page.wait_for_timeout(300)
    focused = page.evaluate(ACTIVE)
    assert focused["region"] == "rail" and focused["visible"], focused
    scrolled = page.evaluate("""() => { let moved = 0;
      for (let node = document.activeElement.parentElement; node; node = node.parentElement) { moved += node.scrollTop; node.scrollTop = 0; }
      return moved; }""")
    note(ctx, retry_focus=focused["label"], scrolled_back=scrolled)


def detail_loading(page, ctx):
    fake = open_pas(page, ctx)
    open_task_list(page)
    fake.hold_detail = True
    task_list(page).locator('[data-card-id="desk-2120"]').click()
    settled(page)
    expect(detail(page).get_by_role("heading", level=1)).to_contain_text("카드 상태 알림 말풍선 정리")
    expect(detail(page).get_by_test_id("card-decide-bar")).to_be_visible()
    expect(detail(page).get_by_text("말풍선이 채팅창을 가리지 않게 해 주세요.")).to_have_count(0)
    page.wait_for_timeout(300)
    assert fake.held, "카드 상세 요청이 보류되지 않음"
    assert_fits(page, detail(page).get_by_test_id("card-decide-bar").get_by_role("button"))


def window_resize(page, ctx):
    open_pas(page, ctx, unread=("desk-2120",))
    open_from_notice(page)
    title = detail(page).get_by_role("heading", level=1)
    detail(page).get_by_test_id("card-decide-bar").get_by_role("button", name="지시 적기", exact=True).click()
    editor = detail(page).locator(".v3-card-composer-slot textarea")
    draft = "창을 바꿔도 남아야 하는 지시"
    editor.fill(draft)
    steps = []
    for width in (820, 390, 1440, 820):
        resize(page, width)
        settled(page)
        expect(title).to_contain_text("카드 상태 알림 말풍선 정리")
        expect(editor).to_have_value(draft)
        if width >= 820:
            expect(row(page, "desk-2120")).to_have_attribute("aria-current", "true")
            expect(toggle(page)).to_have_count(0)
        else:
            expect(rail(page)).to_have_count(0)
            toggle(page).click()
            expect(drawer(page)).to_be_visible()
            expect(row(page, "desk-2120")).to_have_attribute("aria-current", "true")
        steps.append(width)
    expect(drawer(page)).to_have_count(0)
    resize(page, 390)
    settled(page)
    expect(drawer(page)).to_have_count(0)
    expect(toggle(page)).to_be_visible()
    expect(editor).to_have_value(draft)
    resize(page, ctx["width"])
    settled(page)
    expect(editor).to_have_value(draft)
    note(ctx, widths=steps + [390, ctx["width"]], draft=editor.input_value())
