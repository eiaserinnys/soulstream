#!/usr/bin/env python3
"""카드 상세 중앙부 크로니클 장 흐름의 화면 확인."""
from __future__ import annotations

import atexit
import re
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import expect
from card2120_desk_fixtures import desk_cards, ago
from card2120_desk_page import ANIMATIONS_DONE, IMAGES_READY, UNREAD, detail, note, open_task_list, prepare as prepare_desk, settled, task_list
from card2120_desk_probe import CARD_DETAIL, CHAT_EDGE, COVERED, DRAFT_SETTINGS
from settings_i18n import start_vite
from settings_toolbar_fakes import SESSION_ID, SUMMARY

CARD = "desk-2120"
OWNER = "desk-session-2120"
WORKER = "stream-worker"
FINDER = "stream-finder"
PID_FILE = Path(__file__).resolve().parents[2] / ".local/tmp/card2520-c-vite.pid"

AVATAR_EMOJI = ({"rule": "contrast",
                 "selector": "span[class*='w-8'][class*='h-8'][class*='rounded-']",
                 "why": "대상 밖 기존 결함: 공용 ProfileAvatar의 장식용 이모지 대체 그림(32px 초상 자리). base 커밋에서도 스크롤 위치에 따라 1.77~4.11:1로 측정되는 기존 대비"},)
CHECK_ITEM_TEXT = ({"rule": "contrast",
                    "selector": ".v3-card-check-item-body, .v3-card-check-item-body *",
                    "why": "대상 밖 기존 결함: 확인 항목 본문의 기존 흐린 글자(확인 항목은 단위 D 몫)"},
                   {"rule": "contrast", "selector": ".v3-chronicle-item-title",
                    "why": "대상 밖 기존 결함: 확인 항목 제목의 기존 흐린 글자(카드 #2619는 확인 항목 구역 모양을 바꾸지 않는다)"},)
FLOATERS = ({"rule": "overlap",
             "selector": "[data-chronicle-scroll] [data-chapter], [data-chronicle-scroll] [data-chapter] *, "
                         "[data-chronicle-scroll] .v3-card-check-item-row, [data-chronicle-scroll] .v3-card-check-item-row *, "
                         "[data-chronicle-scroll] .v3-card-stream-seam, [data-chronicle-scroll] .v3-card-stream-seam *",
             "why": "의도한 덮음: 부유 칩은 경과 스크롤 보이는 영역 위에 떠 장과 확인 항목을 덮는다"},)

NOW = datetime.now(timezone.utc)
def at(days, hour, minute=0):
    return (NOW - timedelta(days=days)).replace(hour=hour, minute=minute, second=0, microsecond=0).isoformat()

OLDER = [{"id": f"older-{index}", "text": f"앞선 기록 {index}", "turn": "agent", "ask": None,
          "at": at(5, 2 + index)} for index in range(1, 9)]
RECENT = [{"id": f"recent-{index}", "text": text, "turn": "agent", "ask": None, "at": when}
          for index, (when, text) in enumerate([
              (at(3, 6), "정렬 기준을 서버와 맞췄습니다"),
              (at(3, 7), "첫 점검을 마쳤습니다"),
              (at(2, 5), "오류 지점을 다시 확인합니다"),
              (at(2, 6), "같은 자리에서 다시 맡겼습니다"),
              (at(2, 7), "두 번째 점검을 기다립니다"),
              (at(0, 2, 30), "오늘 지시를 읽었습니다"),
              (at(0, 3, 30), "마지막 보고를 정리합니다"),
          ], start=1)]
TOTAL = len(OLDER) + len(RECENT)
LATE_ANSWER = False
MANY_COMMENTS = 0
EXTRA_REPORT = False
CAPTURE_ES = """
(() => {
  const Native = window.EventSource;
  window.__es = [];
  window.EventSource = class extends Native {
    constructor(url, options) { super(url, options); window.__es.push(this); }
  };
})();
"""


def session(session_id, name, status, created, caller):
    return {"sessionId": session_id, "cardId": CARD, "displayName": name, "nodeId": "node-m",
            "agentId": "agent-s", "agentName": name, "agentPortraitUrl": "/api/agent-portraits/agent-s",
            "modelPreset": None, "modelLabel": "opus-4.6", "status": status,
            "createdAt": created, "updatedAt": created, "callerSessionId": caller}


def comment(comment_id, body, created, author):
    return {"id": comment_id, "cardId": CARD, "authorKind": author, "authorId": author,
            "sessionId": f"{author}-{comment_id}", "kind": "comment", "body": body, "createdAt": created}


def report(report_id, created, body):
    return {"id": report_id, "title": "결과 보고", "format": "markdown", "body": body, "createdAt": created, "sessionId": WORKER}


def detail_for(mode):
    card = {**desk_cards()[0], "status": "running", "assigneeSessionId": OWNER, "assigneeKind": "session",
            "createdAt": at(6, 2), "updatedAt": at(0, 3),
            "request": "첫 요청입니다. 물류 목록의 정렬 기준을 서버와 맞춰 주세요.\n둘째 줄은 접힌 장 머리에 나오면 안 됩니다."}
    if mode == "request-only":
        card.update({"createdAt": at(1, 1), "request": "새 카드의 원래 요청만 있습니다."})
        return {"card": card, "reports": [], "questions": [], "comments": [], "nowHistory": [],
                "sessions": [session(OWNER, "새마음", "running", card["createdAt"], None)]}
    value = {
        "card": card,
        "sessions": [session(OWNER, "새마음", "running", at(6, 2), None),
                     session(WORKER, "로젤린", "error", at(2, 3), OWNER),
                     session(FINDER, "세라피엘", "completed", at(3, 7), OWNER)],
        "reports": [
            report("r1", at(3, 5), "첫째 날 결론입니다.\n\n![첫 화면](/image-viewer-screen.png)"),
            report("r2", at(1, 2), "둘째 날 결론입니다.\n\n![둘째 화면](/icon-512.png)"),
            report("r3", at(0, 3), "마지막 보고입니다."),
        ],
        "questions": [
            {"id": "q1", "text": "정렬 기준을 어느 쪽으로 맞출까요?", "options": None, "answer": "서버 기준으로 맞춥니다",
             "askedAt": at(3, 8), "answeredAt": at(3, 9)},
            {"id": "q2", "text": "이전 기록을 더 받아 볼까요?", "options": None, "answer": None,
             "askedAt": at(1, 4), "answeredAt": None},
        ],
        "comments": [
            comment("c1", "물류 목록의 정렬 기준을 먼저 맞춰 주세요.\n둘째 줄은 접힌 머리에 나오면 안 됩니다.", at(3, 2), "user"),
            comment("c2", "같은 날 이어진 두 번째 지시입니다.", at(3, 3), "user"),
            comment("a1", "두 지시를 반영해 첫 보고를 올렸습니다.", at(3, 4), "agent"),
            comment("c3", "오류가 난 수행자는 세션 열기로 확인하게 해 주세요.", at(2, 2), "user"),
            comment("a2", "수행자 오류를 확인하고 같은 자리에서 다시 맡겼습니다.", at(2, 4), "agent"),
            comment("c4", "이전 기록을 더 받아 볼 수 있어야 합니다.", at(1, 3), "user"),
            comment("c5", "오늘 지시입니다. 중앙부 장만 바뀌고 좌우 패널은 그대로여야 합니다.", at(0, 2), "user"),
        ],
        "nowHistory": RECENT,
        "nowHistoryTotal": TOTAL,
        "nowHistoryCursor": "stream-cursor-1",
    }
    if LATE_ANSWER:
        value["questions"][0]["answeredAt"] = at(2, 3)
    if EXTRA_REPORT:
        value["reports"] = [*value["reports"], report("rx-new", at(0, 4), "새로 들어온 보고입니다.")]
    if MANY_COMMENTS:
        extra = []
        for index in range(MANY_COMMENTS):
            extra.append(comment(f"many-u{index}", f"추가 지시 {index}번입니다.", at(4, 1, index * 3), "user"))
            extra.append(comment(f"many-a{index}", f"추가 지시 {index}번을 반영했습니다.", at(4, 1, index * 3 + 1), "agent"))
        value["comments"] = extra + value["comments"]
    if mode == "progress-loading":
        value["progressLoading"] = True
    return value


def expect_task_list_ready(page):
    button = page.get_by_role("button", name="작업 목록", exact=True)
    try:
        expect(button).to_be_enabled(timeout=60000)
    except AssertionError:
        page.reload()
        page.wait_for_load_state("networkidle")
        expect(button).to_be_enabled(timeout=120000)
    return button


def prepare(page, ctx, mode="full"):
    fake = prepare_desk(page, ctx, desk_cards(), UNREAD, ctx["width"])
    fake.older_fail = False
    fake.older_hold = False
    fake.held_older = []
    fake.held_detail = []
    fake.held_progress = []
    original = fake.card
    def card(route, tail):
        if tail == [CARD]:
            if mode == "detail-loading":
                return fake.held_detail.append(route)
            return route.fulfill(json=detail_for(mode))
        if tail == [CARD, "now-history"]:
            if fake.older_hold:
                return fake.held_older.append(route)
            if fake.older_fail:
                return route.fulfill(status=503, json={"message": "이전 기록을 불러오지 못했습니다"})
            return route.fulfill(json={"items": OLDER, "nextCursor": None})
        if tail == [CARD, "progress"] and mode == "progress-loading":
            return fake.held_progress.append(route)
        return original(route, tail)
    fake.card = card
    summaries = [{**SUMMARY, "agentSessionId": item["sessionId"], "displayName": item["displayName"],
                  "agentName": item["agentName"], "callerSessionId": item["callerSessionId"], "status": item["status"],
                  "createdAt": item["createdAt"], "updatedAt": item["updatedAt"]}
                 for item in detail_for(mode)["sessions"]]
    page.route("**/api/sessions?**", lambda route: route.fulfill(json={"sessions": summaries, "total": len(summaries)}))
    page.goto(f"{ctx['base_url']}/persistent/{SESSION_ID}", wait_until="domcontentloaded")
    expect_task_list_ready(page)
    open_task_list(page)
    task_list(page).locator(f'[data-card-id="{CARD}"]').click()
    if mode == "detail-loading":
        expect(detail(page).locator('[data-slot="frame-loading"]').first).to_be_visible()
        return fake
    settled(page)
    if mode == "progress-loading":
        expect(detail(page).locator("[data-chronicle-timeline]").locator('[data-slot="frame-loading"]')).to_be_visible()
        return fake
    expect(detail(page).locator('[data-chapter]').first).to_be_visible()
    page.wait_for_load_state("networkidle")
    page.wait_for_function(IMAGES_READY)
    return fake


def pane(page):
    return detail(page).locator("[data-chronicle-scroll]")


def chapter(page, text):
    return detail(page).locator("[data-chapter]").filter(has_text=text).first


def expand(page, text):
    head = chapter(page, text).locator("[data-chapter-head]")
    head.scroll_into_view_if_needed()
    head.click()
    expect(chapter(page, text)).to_have_attribute("data-open", "true")
    page.evaluate(ANIMATIONS_DONE)
    page.wait_for_function(IMAGES_READY)


def scroll_state(page):
    return pane(page).evaluate("el => ({top: el.scrollTop, height: el.clientHeight, total: el.scrollHeight})")


def pane_box(page):
    return pane(page).evaluate("el => { const r = el.getBoundingClientRect(); return {left: r.left, right: r.right, top: r.top, bottom: r.bottom}; }")


def chip_rects(page):
    return detail(page).locator("[data-stream-floaters] .v3-card-stream-chip").evaluate_all(
        "els => els.map(el => { const r = el.getBoundingClientRect(); return {text: el.innerText, left: r.left, right: r.right, top: r.top, bottom: r.bottom}; })")


def assert_chips_in_view(page):
    box = pane_box(page)
    chips = chip_rects(page)
    group = detail(page).locator("[data-stream-floaters]").bounding_box()
    style = detail(page).locator("[data-stream-floaters]").evaluate(
        "el => { const own = getComputedStyle(el); return {position: own.position, bottom: own.bottom, display: own.display}; }")
    assert chips and group, "부유 칩이 없다"
    for chip in chips:
        assert box["left"] - 0.5 <= chip["left"] and chip["right"] <= box["right"] + 0.5, (box, chip, style)
        assert box["top"] - 0.5 <= chip["top"] and chip["bottom"] <= box["bottom"] + 0.5, (box, chip, style)
    assert group["x"] > (box["left"] + box["right"]) / 2, (box, group)
    assert group["x"] + group["width"] >= box["right"] - 32, (box, group)
    assert group["y"] + group["height"] >= box["bottom"] - 40, (box, group)
    return chips


def pseudo_before(locator):
    return locator.evaluate("el => { const style = getComputedStyle(el, '::before'); return [style.content, style.borderInlineStartWidth]; }")


def chapters(page, ctx):
    prepare(page, ctx)
    pane(page).evaluate("el => el.scrollTop = el.scrollHeight")
    heads = detail(page).locator("[data-chapter]")
    assert heads.count() == 6, heads.count()
    assert heads.evaluate_all("els => els.map(el => el.dataset.open)") == ["false"] * 4 + ["true"] * 2
    kinds = heads.evaluate_all("els => els.map(el => el.dataset.chapterKind)")
    assert kinds == ["request", "comment", "answer", "comment", "comment", "comment"], kinds
    edges = heads.evaluate_all("els => els.map(el => { const r = el.getBoundingClientRect(); const h = el.querySelector('[data-chapter-head], [data-chapter-open-head]').getBoundingClientRect(); return [Math.round(r.left * 10) / 10, Math.round(r.right * 10) / 10, Math.round(h.left * 10) / 10, Math.round(h.right * 10) / 10]; })")
    for column in range(4):
        values = [edge[column] for edge in edges]
        assert max(values) - min(values) <= 1, edges
    merged = chapter(page, "물류 목록의 정렬 기준을 먼저")
    merged_head = merged.locator("[data-chapter-head]").inner_text()
    assert "외 1" in merged_head and "증거 1" in merged_head and "결정 1" in merged_head, merged_head
    error = chapter(page, "오류가 난 수행자")
    error_head = error.locator("[data-chapter-head]").inner_text()
    assert "오류 1" in error_head and "증거 1" in error_head, error_head
    answer_head = chapter(page, "서버 기준으로 맞춥니다").locator("[data-chapter-head]").inner_text()
    assert "결정" not in answer_head, answer_head
    text = detail(page).inner_text()
    assert "9999" not in text
    stamps = heads.evaluate_all("els => els.map(el => el.querySelector('time').innerText)")
    for stamp in stamps:
        assert re.fullmatch(r"\d{1,2}\.\d{2} \d{2}:\d{2}", stamp), stamps
    assert len(set(stamps)) == len(stamps), stamps
    before = scroll_state(page)
    expand(page, "오류가 난 수행자")
    pane(page).evaluate("el => el.scrollTop = 0")
    head = chapter(page, "오류가 난 수행자").locator("[data-chapter-open-head]")
    sticky = head.evaluate("el => getComputedStyle(el).position")
    assert sticky == "sticky", sticky
    assert "오류가 난 수행자는 세션 열기로" in head.inner_text(), head.inner_text()
    days = chapter(page, "오류가 난 수행자").locator("[data-chapter-day]")
    expect(days).to_have_count(1)
    assert "년" in days.first.inner_text(), days.first.inner_text()
    body = chapter(page, "오류가 난 수행자").locator("[data-chapter-body]")
    first_entry = body.locator("[data-card-entry]").first
    assert first_entry.evaluate("el => el.compareDocumentPosition(el.parentElement.querySelector('[data-chapter-day]')) & Node.DOCUMENT_POSITION_FOLLOWING") != 0
    toggle = chapter(page, "오류가 난 수행자").locator(".pas-rt-notes-toggle")
    assert "작업 3건" in toggle.inner_text(), toggle.inner_text()
    toggle.click()
    expect(chapter(page, "오류가 난 수행자").locator(".pas-rt-milestone-text").first).to_be_visible()
    zoom = detail(page).evaluate("el => ({scroll: el.scrollWidth, client: el.clientWidth})")
    assert zoom["scroll"] <= zoom["client"] + 1, zoom
    open_before_resize = heads.evaluate_all("els => els.map(el => el.dataset.open)")
    size = page.viewport_size
    page.set_viewport_size({"width": 390, "height": size["height"]})
    page.wait_for_timeout(150)
    assert heads.evaluate_all("els => els.map(el => el.dataset.open)") == open_before_resize
    page.set_viewport_size(size)
    page.wait_for_timeout(150)
    assert heads.evaluate_all("els => els.map(el => el.dataset.open)") == open_before_resize
    chapter(page, "서버 기준으로 맞춥니다").evaluate("el => el.scrollIntoView({block: 'center', behavior: 'instant'})")
    page.wait_for_timeout(300)
    page.evaluate("() => document.fonts.ready")
    page.wait_for_timeout(100)
    note(ctx, chapters=heads.count(), open=heads.evaluate_all("els => els.map(el => el.dataset.open)"),
         kinds=kinds, merged=merged.locator("[data-chapter-head]").inner_text(), error=error_head,
         date=days.first.inner_text(), sticky=sticky, work=toggle.inner_text(), before=before,
         edges=edges[0], edge_spread=[round(max(edge[column] for edge in edges) - min(edge[column] for edge in edges), 1) for column in range(4)],
         resize="1440<->390 open state kept")


def collapse(page, ctx):
    prepare(page, ctx)
    pane(page).evaluate("el => el.scrollTop = el.scrollHeight")
    expand(page, "오류가 난 수행자")
    page.wait_for_function("() => document.activeElement?.hasAttribute('data-chapter-recollapse')")
    state = scroll_state(page)
    chapter(page, "오류가 난 수행자").locator("[data-chapter-recollapse]").click()
    expect(chapter(page, "오류가 난 수행자")).to_have_attribute("data-open", "false")
    expect(chapter(page, "오류가 난 수행자").locator("[data-chapter-head]")).to_be_visible()
    page.wait_for_function("() => document.activeElement?.hasAttribute('data-chapter-head')")
    assert chapter(page, "오류가 난 수행자").locator("[data-chapter-body]").count() == 0
    restored = scroll_state(page)["top"]
    assert abs(restored - state["top"]) <= 2, (state, restored)
    note(ctx, collapsed=state["top"], restored=restored, focus="re-collapse -> head")


def error_row(page, ctx):
    prepare(page, ctx)
    expand(page, "오류가 난 수행자")
    row = detail(page).locator(f'[data-error-session="{WORKER}"]')
    expect(row).to_be_visible()
    assert "수행자 오류" in row.inner_text() and "로젤린" in row.inner_text()
    row.get_by_role("button", name="세션 열기").click()
    chat = page.get_by_test_id("v3-card-session-chat")
    expect(chat).to_be_visible()
    expect(chat).to_contain_text("로젤린")
    note(ctx, error_row=row.inner_text(), chat=chat.inner_text()[:120])


def seam_view(page, ctx):
    prepare(page, ctx)
    seam_locator = detail(page).locator('[data-stream-seam="idle"]')
    expect(seam_locator).to_be_visible()
    assert "이전 기록 8건" in seam_locator.inner_text()
    rail = pseudo_before(seam_locator)
    assert rail[0] in ("none", ""), rail
    seam_locator.evaluate("el => el.scrollIntoView({block: 'center'})")
    page.wait_for_timeout(150)
    note(ctx, seam=seam_locator.inner_text(), rail=rail)


def assert_inside_pane(box, rect, what):
    assert box["top"] - 0.5 <= rect["y"] and rect["y"] + rect["height"] <= box["bottom"] + 0.5, (what, box, rect)


def assert_loaded_records(page, first_chapter):
    expect(first_chapter).to_have_attribute("data-open", "true")
    group = first_chapter.locator(".pas-rt-notes-toggle")
    expect(group).to_have_attribute("aria-expanded", "true")
    for item in (OLDER[0], OLDER[-1]):
        expect(detail(page).get_by_text(item["text"], exact=True)).to_have_count(1)
    box = pane_box(page)
    head = first_chapter.locator("[data-chapter-open-head]").bounding_box()
    first = detail(page).get_by_text(OLDER[0]["text"], exact=True).bounding_box()
    assert_inside_pane(box, head, "장 머리")
    assert_inside_pane(box, first, "새로 받은 첫 기록")
    assert first["y"] >= head["y"] + head["height"] - 1, (head, first)
    return head, first, group


def seam_load(page, ctx):
    prepare(page, ctx)
    seam_locator = detail(page).locator('[data-stream-seam="idle"]')
    expect(seam_locator).to_be_visible()
    assert "이전 기록 8건" in seam_locator.inner_text()
    heads = detail(page).locator("[data-chapter]")
    assert heads.evaluate_all("els => els.map(el => el.dataset.open)") == ["false"] * 4 + ["true"] * 2
    seam_locator.scroll_into_view_if_needed()
    page.wait_for_timeout(150)
    anchor = seam_locator.bounding_box()
    page.screenshot(path=str(ctx["out"].parent / f"f-older-before-{ctx['width']}-{ctx['theme']}.png"))
    seam_locator.get_by_role("button", name="불러오기").click()
    expect(detail(page).locator("[data-stream-seam]")).to_have_count(0, timeout=10000)
    first_chapter = chapter(page, "첫 요청입니다")
    expect(first_chapter).to_have_attribute("data-open", "true")
    page.wait_for_timeout(250)
    page.screenshot(path=str(ctx["out"].parent / f"f-older-after-{ctx['width']}-{ctx['theme']}.png"))
    head, first, group = assert_loaded_records(page, first_chapter)
    assert heads.evaluate_all("els => els.map(el => el.dataset.open)") == ["true", "false", "false", "false", "true", "true"]
    assert abs(head["y"] - anchor["y"]) <= 2, (anchor, head)
    zoom = detail(page).evaluate("el => ({scroll: el.scrollWidth, client: el.clientWidth})")
    assert zoom["scroll"] <= zoom["client"] + 1, zoom
    note(ctx, seam="이전 기록 8건", anchor=anchor["y"], head=head["y"], first=first["y"],
         open=heads.evaluate_all("els => els.map(el => el.dataset.open)"), group=group.inner_text(),
         scroll=scroll_state(page), zoom=zoom)


def seam(page, ctx):
    fake = prepare(page, ctx)
    seam_locator = detail(page).locator('[data-stream-seam="idle"]')
    expect(seam_locator).to_be_visible()
    assert "이전 기록 8건" in seam_locator.inner_text()
    expand(page, "첫 요청입니다")
    seam_locator.scroll_into_view_if_needed()
    page.wait_for_timeout(150)
    fake.older_hold = True
    seam_locator.get_by_role("button", name="불러오기").click()
    expect(detail(page).locator('[data-stream-seam="loading"]')).to_be_visible(timeout=5000)
    assert fake.held_older
    fake.older_hold = False
    fake.held_older[0].fulfill(json={"items": OLDER, "nextCursor": None})
    expect(detail(page).locator("[data-stream-seam]")).to_have_count(0, timeout=10000)
    first_chapter = chapter(page, "첫 요청입니다")
    expect(first_chapter).to_have_attribute("data-open", "true")
    page.wait_for_timeout(250)
    head, first, group = assert_loaded_records(page, first_chapter)
    note(ctx, seam="이전 기록 8건", head=head["y"], first=first["y"], group=group.inner_text(),
         scroll=scroll_state(page), older_first=OLDER[0]["text"], older_last=OLDER[-1]["text"])


def seam_loading(page, ctx):
    fake = prepare(page, ctx)
    fake.older_hold = True
    seam_locator = detail(page).locator('[data-stream-seam="idle"]')
    seam_locator.scroll_into_view_if_needed()
    seam_locator.get_by_role("button", name="불러오기").click()
    loading = detail(page).locator('[data-stream-seam="loading"]')
    expect(loading).to_be_visible(timeout=5000)
    assert fake.held_older
    rail = pseudo_before(loading)
    assert rail[0] in ("none", ""), rail
    note(ctx, text=loading.inner_text(), rail=rail)


def seam_error(page, ctx):
    fake = prepare(page, ctx)
    fake.older_fail = True
    seam_locator = detail(page).locator('[data-stream-seam="idle"]')
    seam_locator.scroll_into_view_if_needed()
    seam_locator.get_by_role("button", name="불러오기").click()
    failed = detail(page).locator('[data-stream-seam="error"]')
    expect(failed).to_be_visible()
    assert "이전 기록을 받지 못했습니다" in failed.inner_text()
    expect(chapter(page, "오늘 지시")).to_have_attribute("data-open", "true")
    rail = pseudo_before(failed)
    assert rail[0] in ("none", ""), rail
    note(ctx, text=failed.inner_text(), rail=rail)


def seam_retry(page, ctx):
    fake = prepare(page, ctx)
    fake.older_fail = True
    detail(page).locator('[data-stream-seam="idle"]').get_by_role("button", name="불러오기").click()
    failed = detail(page).locator('[data-stream-seam="error"]')
    expect(failed).to_be_visible()
    fake.older_fail = False
    failed.get_by_role("button", name="다시 시도").click()
    expect(detail(page).locator("[data-stream-seam]")).to_have_count(0, timeout=10000)
    first_chapter = chapter(page, "첫 요청입니다")
    expect(first_chapter).to_have_attribute("data-open", "true")
    page.wait_for_timeout(250)
    assert_loaded_records(page, first_chapter)
    note(ctx, retry="실패 뒤 다시 시도로 이음매가 사라지고 받은 기록이 보임")


def floaters(page, ctx):
    prepare(page, ctx)
    expand(page, "오류가 난 수행자")
    state = pane(page).evaluate("el => { el.scrollTop = Math.min(320, el.scrollHeight - el.clientHeight - 200); return el.scrollTop; }")
    assert state > 240, state
    latest = detail(page).locator("[data-jump-latest]")
    collapse_all = detail(page).locator("[data-stream-collapse-all]")
    expect(latest).to_be_visible()
    expect(latest).to_contain_text("최신")
    expect(collapse_all).to_be_visible()
    chips = assert_chips_in_view(page)
    rail = pseudo_before(detail(page).locator("[data-stream-floaters]"))
    assert rail[0] in ("none", ""), rail
    latest.click()
    page.wait_for_timeout(250)
    position = scroll_state(page)
    assert position["total"] - position["height"] - position["top"] <= 1, position
    last_entry = detail(page).locator("[data-chapter]").last.locator("[data-chapter-body] [data-card-entry]").last
    if last_entry.count():
        entry_box = last_entry.bounding_box()
        floater_box = detail(page).locator("[data-stream-floaters]").bounding_box()
        assert entry_box["y"] + entry_box["height"] <= floater_box["y"] + 1, (entry_box, floater_box)
    pane(page).evaluate("el => { el.scrollTop = 300; }")
    page.wait_for_timeout(200)
    collapse_all = detail(page).locator("[data-stream-collapse-all]")
    expect(collapse_all).to_be_visible()
    assert_chips_in_view(page)
    collapse_all.click()
    expect(chapter(page, "오류가 난 수행자")).to_have_attribute("data-open", "false")
    expect(detail(page).locator("[data-stream-collapse-all]")).to_have_count(0)
    note(ctx, scroll_top=state, floaters=["모두 접기"], jump=latest.inner_text(), bottom=position, chips=chips, rail=rail)


def floaters_in_chat(page, ctx):
    prepare(page, ctx)
    expand(page, "오류가 난 수행자")
    detail(page).locator(f'[data-error-session="{WORKER}"]').get_by_role("button", name="세션 열기").click()
    expect(page.get_by_test_id("v3-card-session-chat")).to_be_visible()
    page.wait_for_timeout(300)
    pane(page).evaluate("el => { el.scrollTop = Math.min(320, el.scrollHeight - el.clientHeight - 200); }")
    page.wait_for_timeout(250)
    expect(detail(page).locator("[data-jump-latest]")).to_be_visible()
    chips = assert_chips_in_view(page)
    note(ctx, floaters=chips, pane=pane_box(page), chat="3패널")


def new_report(page, ctx):
    page.add_init_script(CAPTURE_ES)
    prepare(page, ctx)
    pane(page).evaluate("el => { el.scrollTop = el.scrollHeight - el.clientHeight - 260; }")
    page.wait_for_timeout(200)
    global EXTRA_REPORT
    EXTRA_REPORT = True
    try:
        page.evaluate("() => { for (const es of window.__es || []) es.dispatchEvent(new MessageEvent('card_updated', {data: JSON.stringify({type: 'card_updated', cardId: 'desk-2120', folderId: 'f'})})); }")
        chip = detail(page).locator("[data-jump-latest]")
        expect(chip).to_contain_text("새 보고 1", timeout=8000)
        expect(chip).to_be_in_viewport()
        assert "새 보고 1" in chip.inner_text(), chip.inner_text()
        chip.click()
        page.wait_for_timeout(250)
        position = scroll_state(page)
        assert position["total"] - position["height"] - position["top"] <= 1, position
        expect(chip).to_contain_text("최신")
        assert "새 보고" not in chip.inner_text(), chip.inner_text()
        page.mouse.move(4, 4)
        page.wait_for_timeout(150)
        note(ctx, chip=chip.inner_text(), bottom=position)
    finally:
        EXTRA_REPORT = False


def request_only(page, ctx):
    prepare(page, ctx, "request-only")
    expect(detail(page).locator("[data-chapter]")).to_have_count(1)
    expect(detail(page).locator("[data-chapter]")).to_have_attribute("data-open", "true")
    expect(detail(page).locator("[data-stream-seam]")).to_have_count(0)
    expect(detail(page).locator("[data-stream-floaters]")).to_have_count(0)
    note(ctx, request_only=detail(page).locator("[data-chapter]").inner_text()[:120])


def progress_loading(page, ctx):
    prepare(page, ctx, "progress-loading")
    timeline = detail(page).locator("[data-chronicle-timeline]")
    expect(timeline.locator('[data-slot="frame-loading"]')).to_be_visible()
    expect(timeline.locator("[data-chapter]")).to_have_count(0)


def detail_loading(page, ctx):
    fake = prepare(page, ctx, "detail-loading")
    assert fake.held_detail
    expect(detail(page).locator('[data-slot="frame-loading"]').first).to_be_visible()
    fake.held_detail[0].fulfill(json=detail_for("full"))
    expect(detail(page).locator('[data-chapter]').first).to_be_visible(timeout=10000)


def head(page, ctx):
    prepare(page, ctx)
    pane(page).evaluate("el => el.scrollTop = el.scrollHeight")
    page.wait_for_timeout(200)
    fonts = detail(page).evaluate("""
      (root) => {
        const font = (el) => { const style = getComputedStyle(el); return {size: style.fontSize, line: style.lineHeight, weight: style.fontWeight}; };
        const collapsed = root.querySelector('[data-chapter-head]');
        const open = root.querySelector('[data-chapter-open-head]');
        const text = collapsed.querySelector('.v3-card-chapter-text');
        const openText = open.querySelector('.v3-card-chapter-text');
        const meta = text.parentElement.querySelector('.v3-card-chapter-meta');
        return {
          collapsed: font(collapsed), open: font(open), text: font(text), openText: font(openText),
          headWidth: Math.round(collapsed.getBoundingClientRect().width), textWidth: Math.round(text.getBoundingClientRect().width),
          ownRow: text.getBoundingClientRect().bottom <= meta.getBoundingClientRect().top + 1,
        };
      }
    """)
    assert fonts["collapsed"]["size"] == "12px" and fonts["collapsed"]["weight"] == "500", fonts
    assert fonts["open"]["size"] == "12px", fonts
    assert fonts["text"]["size"] == "14px" and fonts["openText"]["size"] == "14px", fonts
    assert fonts["ownRow"], fonts
    assert fonts["textWidth"] >= fonts["headWidth"] * 0.8, fonts
    error_color = detail(page).locator("[data-chapter-errors]").first.evaluate("el => getComputedStyle(el).color")
    expand(page, "오류가 난 수행자")
    dot_color = detail(page).locator(".v3-card-chapter-error-dot").first.evaluate("el => getComputedStyle(el).backgroundColor")
    assert error_color == dot_color, (error_color, dot_color)
    sticky = chapter(page, "오류가 난 수행자").locator("[data-chapter-open-head]")
    assert "오류가 난 수행자는 세션 열기로" in sticky.inner_text(), sticky.inner_text()
    note(ctx, fonts=fonts, error_color=error_color, sticky=sticky.inner_text())


def long_card(page, ctx):
    global MANY_COMMENTS
    MANY_COMMENTS = 18
    try:
        prepare(page, ctx)
    finally:
        MANY_COMMENTS = 0
    pane(page).evaluate("el => el.scrollTop = el.scrollHeight")
    page.wait_for_timeout(200)
    assert detail(page).locator("[data-chronicle-timeline] > .v3-card-timeline").count() == 1
    wrapper = detail(page).locator(".v3-card-chapter-flow")
    assert wrapper.count() == 1
    gap = wrapper.evaluate("el => getComputedStyle(el).rowGap")
    assert gap == "16px", gap
    count = detail(page).locator("[data-chapter]").count()
    assert count >= 19, count
    pane(page).evaluate("el => { el.scrollTop = Math.min(320, el.scrollHeight - el.clientHeight - 200); }")
    page.wait_for_timeout(250)
    bar = detail(page).locator('[data-testid="chronicle-jump"]')
    expect(bar).to_be_visible()
    latest = bar.locator("[data-jump-latest]")
    expect(latest).to_be_visible()
    expect(latest).to_contain_text("최신")
    assert bar.bounding_box()["y"] < pane_box(page)["top"] + 1, (bar.bounding_box(), pane_box(page))
    note(ctx, chapters=count, gap=gap, latest=latest.inner_text())


def late_answer(page, ctx):
    global LATE_ANSWER
    LATE_ANSWER = True
    try:
        prepare(page, ctx)
    finally:
        LATE_ANSWER = False
    values = detail(page).locator("[data-chapter]").evaluate_all(
        "els => els.map(el => ({kind: el.dataset.chapterKind, text: el.querySelector('[data-chapter-head], [data-chapter-open-head]').innerText}))")
    kinds = [value["kind"] for value in values]
    assert kinds == ["request", "comment", "comment", "answer", "comment", "comment"], kinds
    answer_index = kinds.index("answer")
    comment_index = next(index for index, value in enumerate(values) if "오류가 난 수행자" in value["text"])
    assert answer_index == comment_index + 1, values
    assert "서버 기준으로 맞춥니다" in values[answer_index]["text"], values
    assert "결정" not in values[answer_index]["text"], values
    question_index = next(index for index, value in enumerate(values) if "물류 목록의 정렬 기준을 먼저" in value["text"])
    assert "결정 1" in values[question_index]["text"], values
    expand(page, "물류 목록의 정렬 기준을 먼저")
    body = chapter(page, "물류 목록의 정렬 기준을 먼저").locator("[data-chapter-body]").inner_text()
    assert "정렬 기준을 어느 쪽으로 맞출까요?" in body, body
    note(ctx, kinds=kinds, answer=values[answer_index]["text"], question=values[question_index]["text"])


CLIPPED = ({"rule": "clipped-text", "selector": ".v3-card-chapter-text, .v3-card-chapter-text *",
            "why": "의도한 말줄임: 접힌 장 머리는 디렉터 말 첫 줄만 남기고 줄임"},)
BUBBLES = ({"rule": "contrast",
            "selector": ".v3-card-chapter-body [data-card-entry], .v3-card-chapter-body [data-card-entry] *",
            "why": "대상 밖 기존 결함: 장 안에 든 기존 채팅 말풍선과 보고 미리보기의 흐린 시각과 머리 글자"},
           {"rule": "contrast", "selector": ".v3-card-check-item-title",
            "why": "대상 밖 기존 결함: 확인 항목 제목의 기존 흐린 글자"},)
INTENDED_503 = ({"rule": "console-error", "selector": "console",
                 "why": "의도한 이전 기록 503 응답의 브라우저 기록"},)
STICKY_RECOLLAPSE = ({"rule": "small-target", "selector": "[data-chapter-recollapse]",
                      "why": "대상 밖 기존 결함: 지난 장 머리의 「다시 접기」 글자 단추(43×18px)가 아래 의사결정 독 단추와 12px 안에 붙어 보이는 기존 배치(base 커밋에서도 같음)"},)


def with_portraits_ready(state):
    def capture(page, ctx):
        target = state(page, ctx)
        page.wait_for_function("""() => {
          const root = document.querySelector('[data-testid="card-detail"]');
          if (!root) return false;
          const images = [...root.querySelectorAll('img')];
          const avatars = [...root.querySelectorAll('span.w-8.h-8')];
          return images.length > 0 && images.every(image => image.complete && image.naturalWidth > 0)
            && !avatars.some(avatar => avatar.textContent.trim() === '🤖');
        }""", timeout=15000)
        return target
    return capture


def scenario(probe):
    process, base = start_vite()
    PID_FILE.parent.mkdir(parents=True, exist_ok=True)
    PID_FILE.write_text(str(process.pid), encoding="utf-8")
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce")
    allowed = COVERED + CARD_DETAIL + DRAFT_SETTINGS + CLIPPED + BUBBLES + CHECK_ITEM_TEXT + FLOATERS + AVATAR_EMOJI + STICKY_RECOLLAPSE
    for name, fn, widths, extra in [
        ("chapters", chapters, [1440, 390], ()),
        ("head", head, [1440, 390], ()),
        ("collapse", collapse, [1440], ()),
        ("error-session", error_row, [1440], CHAT_EDGE),
        ("seam-view", seam_view, [1440, 390], ()),
        ("seam-loading", seam_loading, [1440, 390], ()),
        ("seam-load", seam_load, [1440, 390], ()),
        ("seam", seam, [1440, 390], ()),
        ("seam-error", seam_error, [1440], INTENDED_503 + FLOATERS),
        ("seam-retry", seam_retry, [1440], INTENDED_503),
        ("floaters", floaters, [1440, 390], FLOATERS),
        ("floaters-chat", floaters_in_chat, [1440], CHAT_EDGE + FLOATERS),
        ("new-report", new_report, [1440, 390], ()),
        ("long-card", long_card, [1440], ()),
        ("late-answer", late_answer, [1440], ()),
        ("request-only", request_only, [1440], ()),
        ("progress-loading", progress_loading, [1440], ()),
        ("detail-loading", detail_loading, [1440], ()),
    ]:
        probe.state(name, with_portraits_ready(fn), widths=widths, themes=["light", "dark"], allow=allowed + extra)


def stop(process):
    process.terminate()
    process.wait(timeout=20)
    PID_FILE.unlink(missing_ok=True)
