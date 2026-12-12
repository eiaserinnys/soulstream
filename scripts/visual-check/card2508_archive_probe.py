#!/usr/bin/env python3
"""카드 #2508 P3 화면 단위: 기록 보관됨 표시, 보관 기록 되살림, 보관 불가, 검색 기간 안내."""
from __future__ import annotations

import atexit
import json
import sys
from pathlib import Path
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import expect
from card2120_desk_fixtures import EMAIL, DeskFake, ago, desk_cards
from card2120_desk_page import NO_SERVICE_WORKER, NO_TRANSITIONS, note
from card2155_status_chips import install_api, open_review
from settings_i18n import start_vite
from settings_toolbar_fakes import SESSION_ID

THAW_TEXT = "보관된 기록을 불러오는 중"
UNAVAILABLE_TEXT = "보관된 도구 기록을 불러오지 못했습니다. 대화는 그대로 보입니다."
RETRY_TEXT = "이전 대화를 불러오지 못했습니다. 다시 시도"
ARCHIVED_TEXT = "기록 보관됨"
ARCHIVED_HINT = "처음 열 때 잠시 걸릴 수 있습니다"
RETENTION_TEXT = "도구 출력은 최근 7일 것만 검색됩니다"
CHAT_LINES = ["앞선 대화: 보관된 세션을 열었습니다.", "답변: 보관 기록을 확인하고 있습니다."]


def stop(process):
    process.terminate()
    process.wait(timeout=20)


def messages():
    return list(reversed([
        {"id": index, "parent_event_id": None, "event_type": kind,
         "created_at": ago(1 - index / 10), "payload": {"content": text, "text": text, "timestamp": index}}
        for index, (kind, text) in enumerate(
            [("user_message", CHAT_LINES[0]), ("assistant_message", CHAT_LINES[1])], start=1)
    ]))


class ArchiveFake(DeskFake):
    def __init__(self, mode):
        super().__init__(desk_cards())
        self.mode = mode
        self.timeline_calls = 0

    def handle(self, route):
        path = urlsplit(route.request.url).path
        if path == f"/api/sessions/{SESSION_ID}/timeline":
            self.timeline_calls += 1
            if self.mode == "timeout":
                return route.fulfill(status=202, json={"code": "SESSION_ARCHIVE_THAWING", "retryAfterMs": 1500})
            if self.mode == "thawing" and self.timeline_calls == 1:
                return route.fulfill(status=202, json={"code": "SESSION_ARCHIVE_THAWING", "retryAfterMs": 4000})
            if self.mode == "unavailable":
                return route.fulfill(json={"messages": messages(), "next_cursor": None, "archive": {"state": "unavailable"}})
            return route.fulfill(json={"messages": messages(), "next_cursor": None})
        return super().handle(route)


def open_chat(page, ctx, mode, width=None, height=1100):
    fake = ArchiveFake(mode)
    page.add_init_script(NO_SERVICE_WORKER)
    page.add_init_script(NO_TRANSITIONS)
    page.add_init_script("window.__dateOffset = 0; const realNow = Date.now; Date.now = () => realNow() + window.__dateOffset;")
    page.add_init_script(
        f"""localStorage.setItem("soul-dashboard-theme", {json.dumps(ctx['theme'])});"""
        """localStorage.setItem("soul-language", "ko");"""
    )
    page.route("**/api/**", fake.handle)
    page.route("**/cogito/**", fake.handle)
    page.set_viewport_size({"width": width or ctx["width"], "height": height})
    page.goto(f"{ctx['base_url']}/persistent/{SESSION_ID}", wait_until="domcontentloaded")
    page.evaluate("theme => document.documentElement.classList.toggle('dark', theme === 'dark')", ctx["theme"])
    page.evaluate("() => document.fonts.ready")
    return fake


def shot(page, ctx, name):
    page.screenshot(path=str(ctx["out"] / f"{name}-{ctx['width']}-{ctx['theme']}.png"), animations="disabled")


def row_state(page, ctx):
    open_review(page, ctx)
    area = page.locator('.v3-run-list').filter(has_text=ARCHIVED_TEXT).first
    row = area.locator(".v3-run-row").first
    expect(row).to_be_visible()
    chip = row.locator(".v3-run-secondary-status")
    expect(chip).to_have_text(ARCHIVED_TEXT)
    expect(chip).to_have_attribute("title", ARCHIVED_HINT)
    title = row.locator(".v3-run-title-line strong").first
    title_box = title.evaluate("e => ({scroll: e.scrollWidth, client: e.clientWidth, rects: e.getClientRects().length, text: e.textContent})")
    assert len(title_box["text"]) > 45, title_box
    assert row.evaluate("e => e.scrollWidth <= e.clientWidth"), title_box
    normal = page.locator('[data-component="RichSessionRow / RunRowFrame"]').first.locator(".v3-run-row").first
    assert normal.locator(".v3-run-secondary-status").count() == 0
    assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth")
    row.scroll_into_view_if_needed()
    page.wait_for_timeout(500)
    shot(page, ctx, "row-archived")
    note(ctx, archived=chip.inner_text(), hint=chip.get_attribute("title"), title=title_box, normalChip=0)


class RetentionFake(DeskFake):
    def __init__(self, days):
        super().__init__(desk_cards())
        self.days = days
        self.retention_reads = 0

    def handle(self, route):
        path = urlsplit(route.request.url).path
        if path == "/api/admin/settings/search-index-retention":
            self.retention_reads += 1
            value = None if self.days is None else {"toolIndexRetentionDays": self.days}
            return route.fulfill(json={"value": value, "version": 0, "source": "settings"})
        return super().handle(route)


def open_search(page, ctx, days, width=None, height=1000, via_button=False):
    fake = RetentionFake(days)
    page.add_init_script(NO_SERVICE_WORKER)
    page.add_init_script(NO_TRANSITIONS)
    page.add_init_script(
        f"""localStorage.setItem("soul-dashboard-theme", {json.dumps(ctx['theme'])});"""
        """localStorage.setItem("soul-language", "ko");"""
        f"""localStorage.setItem("soulstream-pas-device:{EMAIL}", {json.dumps(json.dumps({"openOnStart": False, "lastSessionId": None, "showWeeklyUsage": False, "weeklyUsageNodeSelection": None}))});"""
    )
    page.route("**/api/**", fake.handle)
    page.route("**/cogito/**", fake.handle)
    page.set_viewport_size({"width": width or ctx["width"], "height": height})
    page.goto(f"{ctx['base_url']}/", wait_until="domcontentloaded")
    expect(page.get_by_test_id("v3-global-toolbar")).to_be_visible(timeout=120000)
    page.evaluate("theme => document.documentElement.classList.toggle('dark', theme === 'dark')", ctx["theme"])
    page.evaluate("() => document.fonts.ready")
    if via_button:
        page.locator(".dashboard-toolbar-search").click()
    else:
        page.keyboard.press("Control+k")
    dialog = page.get_by_role("dialog")
    expect(dialog).to_be_visible()
    return fake, dialog


def search_state(page, ctx):
    fake, _ = open_search(page, ctx, 7)
    notice = page.get_by_text(RETENTION_TEXT)
    expect(notice).to_be_visible()
    size = notice.evaluate("e => ({font: getComputedStyle(e).fontSize, color: getComputedStyle(e).color})")
    assert fake.retention_reads == 1, fake.retention_reads
    assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth")
    shot(page, ctx, "search-retention")
    note(ctx, text=RETENTION_TEXT, reads=fake.retention_reads, style=size)


def search_none(page, ctx):
    fake, _ = open_search(page, ctx, None)
    expect(page.get_by_text("도구 출력은 최근")).to_have_count(0)
    assert fake.retention_reads == 1, fake.retention_reads
    shot(page, ctx, "search-none")
    note(ctx, reads=fake.retention_reads, notice=0)


def chat_thawing(page, ctx):
    open_chat(page, ctx, "thawing")
    thawing = page.get_by_text(THAW_TEXT).first
    expect(thawing).to_be_visible(timeout=120000)
    shot(page, ctx, "chat-thawing")
    expect(page.get_by_text(CHAT_LINES[1], exact=True)).to_be_visible(timeout=30000)
    expect(page.get_by_text(THAW_TEXT)).to_have_count(0)
    shot(page, ctx, "chat-loaded")
    note(ctx, thawing=True, loaded=True)


def chat_unavailable(page, ctx):
    open_chat(page, ctx, "unavailable")
    notice = page.get_by_text(UNAVAILABLE_TEXT).first
    expect(notice).to_be_visible(timeout=120000)
    retry = page.get_by_role("button", name="다시 시도").first
    expect(retry).to_be_visible()
    expect(page.get_by_text(CHAT_LINES[1], exact=True)).to_be_visible()
    assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth")
    shot(page, ctx, "chat-unavailable")
    covering = page.evaluate("""() => {
      const button = document.querySelector('#root > div:nth-child(1) > div:nth-child(3) > button:nth-child(1)');
      return button ? {label: button.getAttribute('aria-label'), text: button.textContent.trim(), html: button.outerHTML.slice(0, 200)} : null;
    }""")
    note(ctx, notice=True, retry=True, covering=covering)


def chat_timeout(page, ctx):
    fake = open_chat(page, ctx, "timeout")
    expect(page.get_by_text(THAW_TEXT).first).to_be_visible(timeout=120000)
    page.evaluate("window.__dateOffset = 130000")
    retry = page.get_by_role("button", name=RETRY_TEXT).first
    expect(retry).to_be_visible(timeout=15000)
    expect(page.get_by_text(THAW_TEXT)).to_have_count(0)
    shot(page, ctx, "chat-timeout")
    fake.mode = "normal"
    retry.click()
    expect(page.get_by_text(CHAT_LINES[1], exact=True)).to_be_visible(timeout=30000)
    shotted = page.get_by_role("button", name=RETRY_TEXT).count()
    note(ctx, timedOut=True, retried=True, retryAfterSuccess=shotted)


def op14_focus(page, ctx):
    _, dialog = open_search(page, ctx, 7, via_button=True)
    opener = page.locator(".dashboard-toolbar-search")
    field = dialog.locator('input[type="text"]')
    expect(field).to_be_focused()
    page.keyboard.press("Escape")
    expect(dialog).to_be_hidden()
    expect(opener).to_be_focused()
    note(ctx, firstFocus="검색 입력", escape="대화상자 닫힘", afterEscape="검색 단추")


def op15_keyboard(page, ctx):
    _, dialog = open_search(page, ctx, 7)
    field = dialog.locator('input[type="text"]')
    expect(field).to_be_focused()
    page.keyboard.type("보관")
    assert dialog.locator('input[type="text"]').input_value() == "보관"
    page.keyboard.press("Tab")
    inside = page.evaluate("""() => {
      const active = document.activeElement;
      return {
        inDialog: !!active && !!active.closest('[role="dialog"]'),
        label: active ? (active.getAttribute('aria-label') || active.textContent || active.getAttribute('type') || '').trim().slice(0, 20) : null,
        tag: active ? active.tagName : null,
      };
    }""")
    assert inside["inDialog"], f"Tab moved focus outside the dialog: {inside}"
    page.keyboard.press("Escape")
    expect(dialog).to_be_hidden()
    note(ctx, typed="보관", tabTo=inside, escape="대화상자 닫힘")


def op16_narrow(page, ctx):
    open_chat(page, ctx, "unavailable", width=360)
    expect(page.get_by_text(UNAVAILABLE_TEXT).first).to_be_visible(timeout=120000)
    assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth")
    retry = page.get_by_role("button", name="다시 시도").first
    box = retry.bounding_box()
    assert box and box["x"] >= 0 and box["x"] + box["width"] <= 360, box
    shot(page, ctx, "op16-chat-narrow")
    note(ctx, width=360, retry=box)


def op17_retry(page, ctx):
    fake = open_chat(page, ctx, "unavailable")
    retry = page.get_by_role("button", name="다시 시도").first
    expect(retry).to_be_visible(timeout=120000)
    fake.mode = "normal"
    retry.click()
    expect(page.get_by_text(CHAT_LINES[1], exact=True)).to_be_visible(timeout=30000)
    expect(page.get_by_text(UNAVAILABLE_TEXT)).to_have_count(0)
    note(ctx, retried=True, noticeGone=True)


def op18_resize(page, ctx):
    open_chat(page, ctx, "unavailable", width=1440)
    expect(page.get_by_text(UNAVAILABLE_TEXT).first).to_be_visible(timeout=120000)
    seen = []
    for width in (360, 1440):
        page.set_viewport_size({"width": width, "height": 1000})
        expect(page.get_by_text(UNAVAILABLE_TEXT).first).to_be_visible()
        expect(page.get_by_text(CHAT_LINES[1], exact=True)).to_be_visible()
        assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth")
        seen.append(width)
    note(ctx, widths=seen, notice=True)


ALLOW = (
    {"rule": "contrast", "selector": "#components-rows *",
     "why": "대상 밖 기존 결함: 검수 창 표본 행·카드가 공유하는 글자 토큰의 대비(대상 「기록 보관됨」 칩은 따로 통과)"},
    {"rule": "contrast", "selector": "[id^='base-ui-'] *", "why": "대상 밖 기존 결함: 검수 창 표본 팝오버의 회차 표시"},
    {"rule": "contrast", "selector": ".v3-components-label", "why": "대상 밖 기존 결함: 표본 제목"},
    {"rule": "clipped-text", "selector": "#components-controls *", "why": "대상 밖: 검수 창 조작부 표본의 긴 도구 막대"},
    {"rule": "contrast", "selector": ".config-detail-heading p, .config-save-state", "why": "대상 밖 기존 결함: 설정 설명"},
    {"rule": "contrast", "selector": ".v3-postit-body, .v3-card-progress-count, .v3-postit-assignee span",
     "why": "대상 밖 기존 결함: 포스트잇 본문과 진행 개수"},
    {"rule": "contrast", "selector": ".v3-card-check-item-number", "why": "대상 밖 기존 결함: 확인 항목 번호"},
    {"rule": "contrast", "selector": '[role="dialog"] .text-muted-foreground, [role="dialog"] .text-muted-foreground *',
     "why": "공용 흐린 글 토큰의 기존 대비: 같은 대화상자의 기존 필터와 안내 줄이 쓰는 값"},
    {"rule": "overlap", "selector": ".v3-postit-open", "why": "의도한 덮음: 포스트잇 열기 단추 위의 상태 트리거"},
)


def scenario(probe):
    process, base = start_vite()
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce", service_workers="block")
    for name, fn in [("row-archived", row_state), ("search-retention", search_state), ("search-none", search_none),
                     ("chat-thawing", chat_thawing), ("chat-unavailable", chat_unavailable), ("chat-timeout", chat_timeout)]:
        probe.state(name, fn, widths=[1440, 360], themes=["light", "dark"], allow=ALLOW)
    outside_dialog = tuple(
        {"rule": rule, "selector": ':not([role="dialog"], [role="dialog"] *)',
         "why": "대상 밖: 검색 대화상자 뒤에 남은 기존 대시보드"}
        for rule in ("contrast", "overlap", "clipped-text", "h-overflow")
    )
    for name, fn, widths in [("op14-focus", op14_focus, [1440]), ("op15-keyboard", op15_keyboard, [1440]),
                             ("op16-narrow", op16_narrow, [360]), ("op17-retry", op17_retry, [1440]),
                             ("op18-resize", op18_resize, [1440])]:
        allow = ALLOW + outside_dialog if name in ("op14-focus", "op15-keyboard") else ALLOW
        probe.state(name, fn, widths=widths, themes=["light"], allow=allow)
