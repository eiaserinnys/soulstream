#!/usr/bin/env python3
"""카드 #2508 P3 화면 단위: 기록 보관됨 표시, 보관 기록 되살림, 보관 불가, 검색 기간 안내."""
from __future__ import annotations

import atexit
import json
import sys
from pathlib import Path
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
from PIL import Image
from playwright.sync_api import expect
from card2120_desk_fixtures import EMAIL, DeskFake, ago, desk_cards
from card2120_desk_page import NO_SERVICE_WORKER, NO_TRANSITIONS, note
from card2155_status_chips import install_api, open_review
from settings_i18n import start_vite
from settings_toolbar_fakes import SESSION_ID, SUMMARY

THAW_TEXT = "보관된 기록을 불러오는 중"
FAILED_TEXT = "이전 대화를 불러오지 못했습니다."
RETRY_TEXT = "다시 시도"
UNAVAILABLE_TEXT = "보관된 도구 기록을 불러오지 못했습니다. 대화는 그대로 보입니다."
ARCHIVED_TEXT = "기록 보관됨"
ARCHIVED_HINT = "처음 열 때 잠시 걸릴 수 있습니다"
RETENTION_TEXT = "에이전트 내부 사고는 최근 7일 것만 검색됩니다"
AGENT_THINKING_LABEL = "에이전트 내부 사고"
TASK_TOGGLE_LABEL = "작업 목록"
CHAT_LINES = ["앞선 대화: 보관된 세션을 열었습니다.", "답변: 보관 기록을 확인하고 있습니다."]
CHAT_SUMMARY = {**SUMMARY, "status": "completed", "historyArchived": True}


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
    """채팅 고정값은 실행 중이 아닌 보관된 완료 세션이다."""

    def __init__(self, mode):
        super().__init__(desk_cards())
        self.mode = mode
        self.timeline_calls = 0
        self.held = []

    def handle(self, route):
        path = urlsplit(route.request.url).path
        if path == "/api/sessions" and route.request.method == "GET":
            return route.fulfill(json={"sessions": [CHAT_SUMMARY], "total": 1})
        if path == "/api/sessions/stream":
            body = f"event: session_list\ndata: {json.dumps({'type': 'session_list', 'sessions': [CHAT_SUMMARY], 'total': 1})}\n\n"
            return route.fulfill(content_type="text/event-stream", body=body)
        if path.endswith("/events"):
            return route.fulfill(content_type="text/event-stream",
                                 body='event: history_sync\ndata: {"type":"history_sync","last_event_id":2,"is_live":false,"status":"completed"}\n\n')
        if path == f"/api/sessions/{SESSION_ID}/timeline":
            self.timeline_calls += 1
            if self.mode == "hold":
                self.held.append(route)
                return None
            if self.mode in ("thawing", "timeout"):
                return route.fulfill(status=202, json={"code": "SESSION_ARCHIVE_THAWING", "retryAfterMs": 4000 if self.mode == "thawing" else 1000})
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
    note(ctx, archived=chip.inner_text(), hint=chip.get_attribute("title"), title=title_box, normalChip=0)


def row_small(page, ctx):
    """작은 행 시료: 보관된 행에 칩이 없고, 이웃한 일반 작은 행과 높이가 같다."""
    open_review(page, ctx)
    sample = page.locator(".v3-components-sample").filter(has_text="작은 행(칩 없음")
    expect(sample).to_have_count(1)
    rows = sample.locator(".v3-run-row--small")
    expect(rows).to_have_count(2)
    assert sample.locator(".v3-run-secondary-status").count() == 0
    heights = [round(rows.nth(index).evaluate("e => e.getBoundingClientRect().height")) for index in range(2)]
    assert heights[0] == heights[1], heights
    plain = page.locator(".v3-components-sample").filter(has_text="small · 긴 한국어 제목").locator(".v3-run-row--small").first
    expect(plain).to_be_visible()
    plain_height = round(plain.evaluate("e => e.getBoundingClientRect().height"))
    assert plain_height == heights[0], (plain_height, heights)
    default_chips = page.locator(".v3-components-sample").filter(has_text="기록 보관됨 · 긴 제목").locator(".v3-run-secondary-status")
    expect(default_chips).to_have_count(1)
    rows.first.scroll_into_view_if_needed()
    page.wait_for_timeout(500)
    note(ctx, heights=heights, plainHeight=plain_height, smallChips=0, defaultChips=default_chips.count())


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
        if path == "/cogito/search":
            return route.fulfill(json={"results": [], "navigation_results": [], "session_results": [], "search_status": {}})
        return super().handle(route)


def open_search(page, ctx, days, thinking=False, width=None, height=1000, via_button=False):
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
    if thinking:
        dialog.get_by_label(AGENT_THINKING_LABEL).check()
        page.wait_for_timeout(300)
    return fake, dialog


def search_state(page, ctx):
    fake, _ = open_search(page, ctx, 7, thinking=True)
    notice = page.get_by_text(RETENTION_TEXT)
    expect(notice).to_be_visible()
    size = notice.evaluate("e => ({font: getComputedStyle(e).fontSize, color: getComputedStyle(e).color})")
    assert fake.retention_reads == 1, fake.retention_reads
    assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth")
    note(ctx, text=RETENTION_TEXT, reads=fake.retention_reads, style=size)


def search_none(page, ctx):
    fake, _ = open_search(page, ctx, 7)
    expect(page.get_by_text(RETENTION_TEXT)).to_have_count(0)
    assert fake.retention_reads == 1, fake.retention_reads
    assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth")
    note(ctx, reads=fake.retention_reads, notice=0, thinking="꺼짐")


def search_null(page, ctx):
    fake, _ = open_search(page, ctx, None, thinking=True)
    expect(page.get_by_text(RETENTION_TEXT)).to_have_count(0)
    assert fake.retention_reads == 1, fake.retention_reads
    note(ctx, reads=fake.retention_reads, notice=0, thinking="켬", days=None)


def word_break_report(page):
    return page.evaluate("""() => {
      const p = document.querySelector('[data-slot="chat-history-notice"]');
      if (!p) return null;
      const text = p.textContent || '';
      const node = p.firstChild;
      const words = [];
      const re = /\\S+/g;
      let match;
      while ((match = re.exec(text))) {
        const range = document.createRange();
        range.setStart(node, match.index);
        range.setEnd(node, match.index + match[0].length);
        const tops = new Set([...range.getClientRects()].map(rect => Math.round(rect.top)));
        words.push({ word: match[0], lines: tops.size });
      }
      const style = getComputedStyle(p);
      const seatStyle = getComputedStyle(p.parentElement);
      const rect = p.getBoundingClientRect();
      return { text, words, wordBreak: style.wordBreak, overflowWrap: style.overflowWrap,
               paddingLeft: seatStyle.paddingLeft, paddingRight: seatStyle.paddingRight,
               notice: [rect.left, rect.top, rect.right, rect.bottom] };
    }""")


def assert_word_breaks(page):
    report = word_break_report(page)
    assert report, "이력 안내 문단이 없습니다"
    broken = [word for word in report["words"] if word["lines"] != 1]
    assert not broken, broken
    assert report["wordBreak"] == "keep-all", report
    assert report["overflowWrap"] == "anywhere", report
    assert report["paddingLeft"] == report["paddingRight"] == "12px", report
    return {"words": len(report["words"]), "broken": 0, "wordBreak": report["wordBreak"],
            "overflowWrap": report["overflowWrap"], "padding": [report["paddingLeft"], report["paddingRight"]],
            "notice": report["notice"]}


def button_border_contrast(page, ctx, button, tag):
    path = ctx["out"] / f"contrast-{ctx['name']}-{ctx['width']}-{ctx['theme']}-{tag}.png"
    button.scroll_into_view_if_needed()
    page.wait_for_timeout(300)
    page.screenshot(path=str(path), animations="disabled")
    box = button.bounding_box()
    assert box, tag
    image = Image.open(path).convert("RGB")
    left, top, right = int(box["x"]), int(box["y"]), int(box["x"] + box["width"])
    crop = image.crop((left + 16, top - 2, right - 16, top + 2))
    pixels = crop.get_flattened_data() if hasattr(crop, "get_flattened_data") else crop.getdata()

    def luminance(rgb):
        linear = [c / 255 / 12.92 if c / 255 <= .04045 else ((c / 255 + .055) / 1.055) ** 2.4 for c in rgb]
        return sum(level * weight for level, weight in zip(linear, [.2126, .7152, .0722]))

    levels = [luminance(pixel) for pixel in pixels]
    ratio = round((max(levels) + .05) / (min(levels) + .05), 2)
    assert ratio >= 3, (tag, ratio)
    return ratio


def assert_task_toggle_clear(page, elements):
    task = page.get_by_role("button", name=TASK_TOGGLE_LABEL).first
    if task.count() == 0:
        return {"task": None}
    task_box = task.bounding_box()
    assert task_box, "작업 목록 단추 상자가 없습니다"
    boxes = {}
    for name, element in elements.items():
        box = element.bounding_box()
        assert box, name
        boxes[name] = [round(box["x"]), round(box["y"]), round(box["x"] + box["width"]), round(box["y"] + box["height"])]
        intersects = (box["x"] < task_box["x"] + task_box["width"] and box["x"] + box["width"] > task_box["x"]
                      and box["y"] < task_box["y"] + task_box["height"] and box["y"] + box["height"] > task_box["y"])
        assert not intersects, (name, boxes[name], task_box)
    return {"task": [round(task_box["x"]), round(task_box["y"]), round(task_box["x"] + task_box["width"]), round(task_box["y"] + task_box["height"])],
            "elements": boxes}


def chat_thawing(page, ctx):
    fake = open_chat(page, ctx, "thawing")
    label = page.locator('[data-slot="frame-loading"]').filter(has_text=THAW_TEXT).first
    expect(label).to_be_visible(timeout=120000)
    page.wait_for_timeout(500)
    expect(label).to_be_visible()
    assert page.get_by_text("생각 중입니다").count() == 0
    assert page.get_by_text(CHAT_LINES[1], exact=True).count() == 0
    note(ctx, thawing=True, calls=fake.timeline_calls, thinking=0)


def chat_loaded(page, ctx):
    open_chat(page, ctx, "normal")
    expect(page.get_by_text(CHAT_LINES[1], exact=True)).to_be_visible(timeout=120000)
    expect(page.get_by_text(THAW_TEXT)).to_have_count(0)
    assert page.get_by_text("생각 중입니다").count() == 0
    assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth")
    note(ctx, loaded=True, thawing=0, thinking=0)


def chat_unavailable(page, ctx):
    open_chat(page, ctx, "unavailable")
    notice = page.get_by_text(UNAVAILABLE_TEXT).first
    expect(notice).to_be_visible(timeout=120000)
    retry = page.get_by_role("button", name=RETRY_TEXT).first
    expect(retry).to_be_visible()
    expect(page.get_by_text(CHAT_LINES[1], exact=True)).to_be_visible()
    assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth")
    words = assert_word_breaks(page)
    ratio = button_border_contrast(page, ctx, retry, "unavailable")
    note(ctx, notice=True, retry=True, borderContrast=ratio, wordBreaks=words)


def chat_timeout(page, ctx):
    open_chat(page, ctx, "timeout")
    expect(page.get_by_text(THAW_TEXT).first).to_be_visible(timeout=120000)
    page.evaluate("window.__dateOffset = 130000")
    notice = page.get_by_text(FAILED_TEXT).first
    expect(notice).to_be_visible(timeout=15000)
    retry = page.get_by_role("button", name=RETRY_TEXT).first
    expect(retry).to_be_visible()
    expect(page.get_by_text(THAW_TEXT)).to_have_count(0)
    assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth")
    words = assert_word_breaks(page)
    ratio = button_border_contrast(page, ctx, retry, "timeout")
    clear = assert_task_toggle_clear(page, {"notice": notice, "retry": retry})
    note(ctx, timedOut=True, retry=True, borderContrast=ratio, wordBreaks=words, **clear)


def retry_pending(page, ctx, mode):
    fake = open_chat(page, ctx, mode)
    if mode == "unavailable":
        notice = page.get_by_text(UNAVAILABLE_TEXT).first
        expect(notice).to_be_visible(timeout=120000)
    else:
        expect(page.get_by_text(THAW_TEXT).first).to_be_visible(timeout=120000)
        page.evaluate("window.__dateOffset = 130000")
        notice = page.get_by_text(FAILED_TEXT).first
        expect(notice).to_be_visible(timeout=15000)
    retry = page.get_by_role("button", name=RETRY_TEXT).first
    expect(retry).to_be_visible()
    before = notice.bounding_box()
    fake.mode = "hold"
    retry.focus()
    expect(retry).to_be_focused()
    page.keyboard.press("Enter")
    expect(retry).to_have_attribute("aria-disabled", "true", timeout=15000)
    expect(retry.locator("svg.animate-spin")).to_have_count(1)
    expect(notice).to_be_visible()
    page.wait_for_timeout(600)
    after = notice.bounding_box()
    assert before and after, (before, after)
    assert abs(after["x"] - before["x"]) <= 2 and abs(after["y"] - before["y"]) <= 2, (before, after)
    active = page.evaluate("""() => ({
      tag: document.activeElement?.tagName,
      isBody: document.activeElement === document.body,
      text: (document.activeElement?.textContent || '').trim().slice(0, 20),
      inNotice: !!document.activeElement?.closest('[data-slot="chat-history-notice"]')?.parentElement,
    })""")
    assert not active["isBody"] and active["tag"] != "BODY", active
    assert fake.held, fake.timeline_calls
    note(ctx, mode=mode, held=len(fake.held), noticeStays=True, buttonDisabled=True, spinner=1,
         focus=active, noticeBox=[before, after])


def retry_focus_unavailable(page, ctx):
    retry_pending(page, ctx, "unavailable")


def retry_focus_timeout(page, ctx):
    retry_pending(page, ctx, "timeout")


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
    open_chat(page, ctx, "timeout", width=360)
    expect(page.get_by_text(THAW_TEXT).first).to_be_visible(timeout=120000)
    page.evaluate("window.__dateOffset = 130000")
    notice = page.get_by_text(FAILED_TEXT).first
    expect(notice).to_be_visible(timeout=15000)
    retry = page.get_by_role("button", name=RETRY_TEXT).first
    expect(retry).to_be_visible()
    assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth")
    box = retry.bounding_box()
    assert box and box["x"] >= 0 and box["x"] + box["width"] <= 360, box
    words = assert_word_breaks(page)
    clear = assert_task_toggle_clear(page, {"notice": notice, "retry": retry})
    note(ctx, width=360, retry=box, wordBreaks=words, **clear)


def op17_retry(page, ctx):
    fake = open_chat(page, ctx, "unavailable")
    expect(page.get_by_text(UNAVAILABLE_TEXT).first).to_be_visible(timeout=120000)
    fake.mode = "normal"
    page.get_by_role("button", name=RETRY_TEXT).first.click()
    expect(page.get_by_text(UNAVAILABLE_TEXT)).to_have_count(0, timeout=30000)
    expect(page.get_by_text(CHAT_LINES[1], exact=True)).to_be_visible()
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
     "why": "대상 밖 기존 결함: 검색 대화상자 보조 글 대비"},
    {"rule": "overlap", "selector": ".v3-postit-open", "why": "의도한 덮음: 포스트잇 열기 단추 위의 상태 트리거"},
)


def scenario(probe):
    process, base = start_vite()
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce", service_workers="block")
    for name, fn in [("row-archived", row_state), ("row-small", row_small),
                     ("search-retention", search_state), ("search-none", search_none), ("search-null", search_null),
                     ("chat-thawing", chat_thawing), ("chat-loaded", chat_loaded),
                     ("chat-unavailable", chat_unavailable), ("chat-timeout", chat_timeout)]:
        probe.state(name, fn, widths=[1440, 360], themes=["light", "dark"], allow=ALLOW)
    for name, fn in [("retry-focus-unavailable", retry_focus_unavailable), ("retry-focus-timeout", retry_focus_timeout)]:
        probe.state(name, fn, widths=[1440], themes=["light", "dark"], allow=ALLOW)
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
