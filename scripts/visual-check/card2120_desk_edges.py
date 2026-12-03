#!/usr/bin/env python3
"""card2120_desk_probe.py의 작업대 폭, 경계, 바닥 상태(카드 #2159 화면 검수 반려 재현)."""
from __future__ import annotations

import json
import sys
from pathlib import Path
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import expect
from card2120_desk_fixtures import ago, desk_cards
from card2120_desk_page import (UNREAD, detail, note, open_dashboard, open_from_list, open_pas, prepare, rail, row, settled, task_list,
                                toggle, drawer)

BOTTOMS = """() => {
  const bottom = selector => document.querySelector(selector)?.getBoundingClientRect().bottom ?? null;
  const tabs = document.querySelector('.v3-mobile-tabs');
  return {height: innerHeight, scrim: bottom('.v3-workspace-scrim'), bar: bottom('[data-testid="card-decide-bar"]'),
    tabsTop: tabs ? tabs.getBoundingClientRect().top : null};
}"""

SHEET = """() => {
  const box = selector => { const b = document.querySelector(selector).getBoundingClientRect(); return {left: b.left, right: b.right, width: b.width}; };
  const handle = document.querySelector('[data-testid="v3-card-workspace-left-divider"]');
  return {client: document.documentElement.clientWidth, workspace: box('[data-testid="v3-card-workspace"]'), pair: box('.v3-card-workspace-pair'),
    rail: box('[data-testid="v3-card-rail"]'), detail: box('[data-testid="card-detail"]'),
    aria: ['aria-valuenow', 'aria-valuemin', 'aria-valuemax'].map(name => Number(handle.getAttribute(name)))};
}"""

LINE = """element => {
  const line = getComputedStyle(element, '::after'), own = getComputedStyle(element);
  const radius = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--radius-root'));
  return {radius, top: parseFloat(line.top), bottom: parseFloat(line.bottom), width: line.width, opacity: line.opacity,
    outlineColor: own.outlineColor, outlineStyle: own.outlineStyle, focusVisible: element.matches(':focus-visible'), cursor: own.cursor};
}"""

CHAT_SESSION = {"agentSessionId": "desk-session-2120", "displayName": "PAS 카드 작업대와 카드 상태 알림 말풍선 정리", "status": "completed",
                "eventCount": 2, "createdAt": ago(30), "updatedAt": ago(1), "nodeId": "eiaserinnys", "agentId": "seosoyoung"}


def near(value, target, tolerance=0.5):
    return value is not None and abs(value - target) <= tolerance


def pas_bottom(page, ctx, with_drawer):
    open_pas(page, ctx)
    open_from_list(page, "desk-2120")
    if with_drawer:
        toggle(page).click()
        expect(drawer(page)).to_be_visible()
        page.wait_for_timeout(200)
    seen = page.evaluate(BOTTOMS)
    if with_drawer:
        seen["drawer"] = drawer(page).evaluate("element => element.getBoundingClientRect().bottom")
    note(ctx, **seen)
    assert near(seen["scrim"], seen["height"]), ("작업대 막 아래 끝", seen)
    assert near(seen["bar"], seen["height"] - 16), ("결재 바 아래 여백", seen)
    if with_drawer:
        assert near(seen["drawer"], seen["height"]), ("서랍 아래 끝", seen)


def pas_bottom_detail(page, ctx):
    pas_bottom(page, ctx, False)


def pas_bottom_drawer(page, ctx):
    pas_bottom(page, ctx, True)


def dashboard_bottom(page, ctx):
    open_dashboard(page, ctx, desk_cards())
    seen = page.evaluate(BOTTOMS)
    note(ctx, **seen)
    assert seen["tabsTop"] is not None and seen["scrim"] <= seen["tabsTop"] + 0.5, ("탭 막대 위에서 끝남", seen)


def dashboard_width(page, ctx):
    open_dashboard(page, ctx, desk_cards())
    seen = page.evaluate(SHEET)
    note(ctx, **seen)
    left_gap, right_gap = seen["pair"]["left"], seen["client"] - seen["pair"]["right"]
    assert near(right_gap, 16), ("오른쪽 여백", seen)
    assert near(left_gap, 16) or seen["pair"]["left"] >= seen["workspace"]["left"] - 0.5, ("한쪽에만 좁은 틈", seen)


def drag_edge(page, handle, dx):
    box = handle.bounding_box()
    x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x + dx, y, steps=8)
    page.mouse.up()
    page.mouse.move(10, 10)
    page.wait_for_timeout(200)


def edge_left_before(page, ctx):
    open_pas(page, ctx)
    open_from_list(page, "desk-2120")
    seen = page.evaluate(SHEET)
    note(ctx, **seen)
    assert seen["aria"][0] == round(seen["pair"]["width"]) and seen["aria"][2] == seen["client"] - 32, ("바깥 경계 aria", seen)


def edge_left_wider(page, ctx):
    open_pas(page, ctx)
    open_from_list(page, "desk-2120")
    before = page.evaluate(SHEET)
    handle = page.get_by_test_id("v3-card-workspace-left-divider")
    drag_edge(page, handle, -200)
    after = page.evaluate(SHEET)
    handle.focus()
    page.keyboard.press("ArrowLeft")
    page.wait_for_timeout(200)
    keyed = page.evaluate(SHEET)
    page.keyboard.press("ArrowRight")
    page.wait_for_timeout(200)
    note(ctx, before=before, after=after, keyed=keyed)
    assert near(after["pair"]["width"], before["pair"]["width"] + 200, 2), ("왼쪽으로 200 끌기", before, after)
    assert near(after["rail"]["width"], before["rail"]["width"], 1) and near(after["pair"]["right"], before["pair"]["right"], 1), ("목록 폭과 오른쪽 끝", before, after)
    assert near(after["detail"]["width"], before["detail"]["width"] + 200, 2), ("상세만 넓어짐", before, after)
    assert keyed["pair"]["width"] > after["pair"]["width"] + 1, ("ArrowLeft로 넓히기", after, keyed)
    assert after["aria"][0] == round(after["pair"]["width"]), ("aria 값", after)


def open_session_chat(page, ctx):
    prepare(page, ctx, desk_cards(), UNREAD, ctx["width"])
    path = lambda url: urlsplit(url).path
    page.route(lambda url: path(url) == "/api/sessions", lambda route: route.fulfill(json={"sessions": [CHAT_SESSION], "total": 1}))
    page.route(lambda url: path(url) == "/api/sessions/stream", lambda route: route.fulfill(
        content_type="text/event-stream", body="event: session_list\ndata: " + json.dumps({"type": "session_list", "sessions": [CHAT_SESSION], "total": 1}) + "\n\n"))
    page.route(lambda url: path(url) == "/api/sessions/desk-session-2120/timeline", lambda route: route.fulfill(json={"messages": [
        {"id": 1, "parent_event_id": None, "event_type": "user_message", "created_at": ago(1),
         "payload": {"content": "작업대를 정리해 주세요.", "text": "작업대를 정리해 주세요."}}], "next_cursor": None}))
    page.route(lambda url: path(url) == "/api/sessions/desk-session-2120", lambda route: route.fulfill(json={"session": CHAT_SESSION, **CHAT_SESSION}))
    page.goto(f"{ctx['base_url']}/", wait_until="domcontentloaded")
    expect(page.get_by_test_id("v3-global-toolbar")).to_be_visible(timeout=120000)
    page.locator('.v3-card-board [data-card-id="desk-2120"] .v3-postit-open').click()
    settled(page)
    detail(page).get_by_role("tab", name="세션").click()
    detail(page).get_by_role("button", name="PAS 카드 작업대", exact=False).first.click()
    expect(page.get_by_test_id("v3-card-session-chat")).to_be_visible()
    page.wait_for_timeout(500)


HANDLES = {"left": "v3-card-workspace-left-divider", "rail": "v3-card-rail-resizer"}


def edge_line(page, ctx, edge, action):
    if edge == "chat":
        open_session_chat(page, ctx)
        handle = page.locator(".v3-card-chat-resizer").first
    else:
        open_pas(page, ctx)
        open_from_list(page, "desk-2120")
        handle = page.get_by_test_id(HANDLES[edge])
    box = handle.bounding_box()
    x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    if action == "focus":
        page.mouse.move(10, 10)
        handle.focus()
        page.keyboard.press("Shift")
    else:
        page.mouse.move(x, y)
        if action == "dragging":
            page.mouse.down()
            page.mouse.move(x + (-40 if edge == "left" else 40), y, steps=4)
    page.wait_for_timeout(200)
    seen = handle.evaluate(LINE)
    note(ctx, line=seen, handle=handle.bounding_box())
    assert seen["opacity"] == "1" and seen["width"] == "2px", ("강조선 표시", seen)
    assert seen["top"] >= seen["radius"] - 0.5 and seen["bottom"] >= seen["radius"] - 0.5, ("강조선이 모서리 곡선 안", seen)
    if action == "focus":
        assert seen["focusVisible"] and seen["outlineColor"] == "rgba(0, 0, 0, 0)" and seen["outlineStyle"] == "solid", ("각진 초점 상자", seen)


def edge_state(edge, action):
    return lambda page, ctx: edge_line(page, ctx, edge, action)


def rail_draft_reveal(page, ctx):
    open_pas(page, ctx)
    page.get_by_role("button", name="작업 목록", exact=True).click()
    lst = task_list(page)
    lst.get_by_role("button", name="드래프트").first.click()
    lst.locator('[data-card-id="desk-2122"]').click()
    settled(page)
    expect(row(page, "desk-2122")).to_have_attribute("aria-current", "true")
    assert_list_margin(page, ctx, "desk-2122")


def assert_list_margin(page, ctx, card_id):
    page.wait_for_timeout(200)
    seen = row(page, card_id).evaluate("""element => {
      const area = element.closest('[data-slot="scroll-area-viewport"]').getBoundingClientRect(), box = element.getBoundingClientRect();
      return {top: Math.round(box.top - area.top), bottom: Math.round(area.bottom - box.bottom)};
    }""")
    note(ctx, list_margin=seen)
    assert seen["bottom"] >= 16 and seen["top"] >= 16, ("목록 끝 여백", seen)
    return seen
