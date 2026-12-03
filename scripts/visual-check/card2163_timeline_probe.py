#!/usr/bin/env python3
from __future__ import annotations

import atexit
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import expect
import card2120_desk_fixtures as fixtures
from card2120_desk_fixtures import ago, desk_cards
from card2120_desk_ops import detail_loading
from card2120_desk_page import detail, note, open_dashboard, prepare, resize
from card2120_desk_probe import COVERED, contrast, stop
from settings_i18n import start_vite

original_detail = fixtures.detail_of
original_card = fixtures.DeskFake.card
mode = "normal"
EXISTING = (contrast("대상 밖 기존 결함: 상세 탭의 흐린 글자", ".v3-card-detail-tabs")
    + contrast("대상 밖 기존 결함: 채팅 말풍선의 시간과 본문 색", ".v3-card-timeline [data-card-entry]")
    + contrast("대상 밖 기존 결함: 확인 항목 번호", ".v3-card-check-item-number")
    + contrast("대상 밖 기존 결함: 공용 기본 완료 단추", '.v3-card-decide-row > [data-slot="button"]:first-child')
    + contrast("시안에서 끝난 세션을 흐리게 표시", '.v3-card-session-line[data-running="false"]'))
EVIDENCE_OVERLAP = ({"rule": "overlap", "selector": ".v3-card-evidence-strip, .v3-card-evidence-strip *",
                     "why": "대상 밖 기존 영역: 스크롤 중 하단 고정 결재 막대가 증거를 덮음"},
                    {"rule": "contrast", "selector": ".v3-card-check-item-target",
                     "why": "대상 밖 기존 영역: 하단 고정 결재 막대에 가려진 증거 단추"})
ERROR_CONSOLE = ({"rule": "console-error", "selector": "console", "why": "의도한 카드 상세 503 응답"},)


def timeline_detail(card):
    value = original_detail(card)
    owner = value["sessions"][0]
    owner.update(status="running", agentName="서소영", lastActivity={"kind": "thinking", "text": "디렉터의 요청을 확인하고 작업하고 있습니다.", "at": ago(0)})
    def child(session_id, parent, status, name, hours):
        return {**owner, "sessionId": session_id, "callerSessionId": parent, "status": status, "agentName": name,
                "createdAt": ago(hours), "lastActivity": {"kind": "text", "text": "긴 마지막 활동을 확인하면서 수정한 화면과 연결된 동작을 점검하고 있습니다.", "at": ago(0)}}
    value["sessions"] += [child("finished-child", owner["sessionId"], "completed", "완료된 위임", 18),
                          child("running-child", owner["sessionId"], "running", "긴 이름을 가진 하위 구현 세션", 1)]
    value["descendantSessions"] = [child("running-grandchild", "running-child", "running", "하위 세션의 위임", 0.5)]
    value["nowHistory"] = [{"id": f"now-{i}", "at": ago(hours), "text": text, "ask": None, "turn": "agent"}
                           for i, hours, text in [(1, 19, "첫 번째 중간 작업"), (2, 17, "두 번째 중간 작업"), (3, 15, "세 번째 중간 작업")]]
    value["comments"][0]["createdAt"] = ago(21)
    value["reports"][0]["createdAt"] = ago(14)
    return value


def card_route(self, route, tail):
    if tail == ["desk-2120", "progress"]:
        return route.fulfill(json={"cardId": "desk-2120", "sessionIds": ["desk-session-2120"], "bundles": [{"milestone": None, "entries": [
            {"sessionId": "desk-session-2120", "eventId": 1, "startedAt": ago(16), "at": ago(16),
             "text": "경과 전문을 눌러 펼쳐 볼 수 있습니다. 실제 작업의 변경 사항을 계속 확인하고 있습니다.", "truncated": False}]}]})
    if mode == "error" and tail == ["desk-2120"]:
        return route.fulfill(status=503, json={"error": "상세를 불러올 수 없습니다"})
    return original_card(self, route, tail)


def opened(page, ctx):
    global mode
    mode = "normal"
    open_dashboard(page, ctx, desk_cards())
    expect(page.locator('[data-session-line="running-grandchild"]')).to_be_visible()
    return detail(page)


def inspect_lines(page):
    return page.locator("[data-session-line]").evaluate_all("""rows => rows.map(row => {
      const rect=row.getBoundingClientRect(), activity=row.querySelector('.v3-card-session-activity');
      return {id:row.dataset.sessionLine, x:rect.x, right:rect.right, height:rect.height,
        nowrap:getComputedStyle(row).whiteSpace, textWidth:activity.getBoundingClientRect().width,
        activityHeight:activity.getBoundingClientRect().height, viewport:innerWidth};
    })""")


def folded(page, ctx):
    pane = opened(page, ctx)
    toggle = pane.get_by_role("button", name="중간 작업 5건")
    expect(toggle).to_have_attribute("aria-expanded", "false")
    toggle.scroll_into_view_if_needed()
    expect(pane.get_by_text("첫 번째 중간 작업")).to_have_count(0)
    note(ctx, lines=inspect_lines(page))


def expanded(page, ctx):
    pane = opened(page, ctx)
    toggle = pane.get_by_role("button", name="중간 작업 5건")
    toggle.click()
    expect(toggle).to_have_attribute("aria-expanded", "true")
    expect(pane.get_by_text("첫 번째 중간 작업")).to_be_visible()
    expect(pane.locator('[data-session-line="finished-child"]')).to_be_visible()
    progress = pane.locator(".pas-rt-progress-entry")
    expect(progress).to_have_attribute("aria-expanded", "false")
    progress.click()
    expect(progress).to_have_attribute("aria-expanded", "true")
    note(ctx, lines=inspect_lines(page))


def focus(page, ctx):
    pane = opened(page, ctx)
    toggle = pane.get_by_role("button", name="중간 작업 5건")
    toggle.focus()
    page.keyboard.press("Enter")
    expect(toggle).to_be_focused()
    expect(toggle).to_have_attribute("aria-expanded", "true")
    note(ctx, focused="중간 작업 5건", expanded=True)


def keyboard(page, ctx):
    pane = opened(page, ctx)
    toggle = pane.get_by_role("button", name="중간 작업 5건")
    toggle.focus()
    page.keyboard.press("Enter")
    page.keyboard.press("Tab")
    active = page.evaluate("() => ({tag:document.activeElement.tagName, visible:!!document.activeElement.getClientRects().length})")
    assert active["visible"] and active["tag"] == "BUTTON", active
    page.keyboard.press("Escape")
    expect(detail(page)).to_have_count(0)
    note(ctx, next=active, escape="카드 상세 닫힘")


def narrow(page, ctx):
    pane = opened(page, ctx)
    pane.get_by_role("button", name="중간 작업 5건").scroll_into_view_if_needed()
    lines = inspect_lines(page)
    assert len(lines) == 3 and all(line["nowrap"] == "nowrap" and line["x"] >= 0 and line["right"] <= line["viewport"] + .5 and line["textWidth"] >= 128 for line in lines), lines
    assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth")
    note(ctx, lines=lines)


def error(page, ctx):
    global mode
    mode = "error"
    prepare(page, ctx, desk_cards(), (), ctx["width"])
    page.goto(f"{ctx['base_url']}/", wait_until="domcontentloaded")
    expect(page.get_by_test_id("v3-global-toolbar")).to_be_visible(timeout=120000)
    page.locator('.v3-card-board [data-card-id="desk-2120"] .v3-postit-open').click()
    expect(detail(page).get_by_role("alert")).to_be_visible()
    expect(detail(page).get_by_role("alert").get_by_role("button")).to_be_visible()
    note(ctx, error=detail(page).get_by_role("alert").inner_text())
    mode = "normal"


def retry(page, ctx):
    error(page, ctx)
    detail(page).get_by_role("alert").get_by_role("button").click()
    expect(page.locator('[data-session-line="running-grandchild"]')).to_be_visible()
    note(ctx, retry="카드 상세 재조회 성공")


def resizing(page, ctx):
    pane = opened(page, ctx)
    toggle = pane.get_by_role("button", name="중간 작업 5건")
    toggle.click()
    pane.get_by_role("button", name="지시 적기", exact=True).click()
    editor = pane.locator(".v3-card-composer-slot textarea")
    editor.fill("크기를 바꾸어도 남는 글")
    for width in (390, 360, 1440):
        resize(page, width)
        expect(toggle).to_have_attribute("aria-expanded", "true")
        expect(editor).to_have_value("크기를 바꾸어도 남는 글")
        assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth")
    note(ctx, widths=[390, 360, 1440], expanded=True)


def scenario(probe):
    fixtures.detail_of = timeline_detail
    fixtures.DeskFake.card = card_route
    process, base = start_vite()
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce")
    for name, fn, widths in [("folded", folded, [1440, 390, 360]), ("expanded", expanded, [1440]),
                             ("op14-focus", focus, [1440]), ("op15-keyboard", keyboard, [1440]),
                             ("op16-narrow", narrow, [360]), ("op17-error", error, [1440]), ("op17-retry", retry, [1440]),
                             ("op18-resize", resizing, [1440]), ("detail-loading", detail_loading, [1440, 390])]:
        probe.state(name, fn, widths=widths, themes=["light", "dark"], allow=COVERED + EXISTING + EVIDENCE_OVERLAP + (ERROR_CONSOLE if name in ("op17-error", "op17-retry") else ()))
