#!/usr/bin/env python3
"""카드 #2619 머리 아래 빠른 이동 줄과 경과의 항목 보고 줄 화면 확인."""
from __future__ import annotations

import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import expect
from card2120_desk_fixtures import desk_cards
from card2120_desk_page import IMAGES_READY, UNREAD, detail, note, open_task_list, prepare as prepare_desk, settled, task_list
from card2120_desk_probe import CARD_DETAIL, COVERED
from card2520_c_stream_probe import (BUBBLES, CAPTURE_ES, CHECK_ITEM_TEXT, CLIPPED, FLOATERS, OLDER, RECENT,
                                     STICKY_RECOLLAPSE, chapter, comment, expect_task_list_ready, expand, pane, report,
                                     scroll_state, session)
from settings_i18n import start_vite
from settings_toolbar_fakes import SESSION_ID, SUMMARY

CARD = "desk-2120"
OWNER = "desk-session-2120"
WORKER = "stream-worker"
FINDER = "stream-finder"
PID_FILE = Path(__file__).resolve().parents[2] / ".local/tmp/card2619-jump-evidence-vite.pid"
NOW_TEXT = ("마지막 보고를 정리하고 다음 지시를 기다리는 중입니다. 이 줄이 길어지면 지금 칩 안에서만 "
            "줄임표가 붙고 다른 칩은 그대로 남습니다.")
LONG_RESULT = ("서버 정렬로 맞췄습니다. 결과가 길어지면 두 줄까지만 보이고 나머지는 접힙니다. "
               "이 문장은 일부러 길게 적어 두 줄을 넘기게 만들었습니다.")
EXTRA_REPORT = False
NOW_STATUS = ({"rule": "contrast",
               "selector": "[data-testid='chronicle-now'] [data-slot='status-chip'], [data-testid='chronicle-now'] [data-slot='status-chip'] *",
               "why": "대상 밖 기존 결함: 지금 상자 세션 상태 칩(오류)의 기존 dark 색 4.44:1"},)


def at(days, hour, minute=0):
    now = datetime.now(timezone.utc)
    return (now - timedelta(days=days)).replace(hour=hour, minute=minute, second=0, microsecond=0).isoformat()


def image(name, label):
    return {"type": "image", "url": name, "label": label}


def item(item_id, title, patch):
    return {"id": item_id, "title": title, "state": "done", "result": None, "evidence": [], "caveat": None,
            "rev": 1, "confirmed": None, "fixOpen": 0, "reopened": None, "from": None,
            "createdAt": at(4, 1), "reportedAt": None, "display": "reported", "revisions": [], **patch}


ITEMS = [
    item(1, "정렬 기준 정리", {
        "rev": 2, "result": LONG_RESULT, "reportedAt": at(2, 4), "display": "reported",
        "evidence": [image("/image-viewer-screen.png", "정렬 화면"), image("/icon-512.png", "정렬 아이콘"),
                     image("/icon-192.png", "정렬 작은 아이콘"), image("/favicon.png", "정렬 표식")],
        "revisions": [{"rev": 1, "result": "첫 정렬을 마쳤습니다.", "evidence": [image("/icon-192.png", "첫 판 그림")],
                       "caveat": None, "reportedAt": at(3, 4)}]}),
    item(2, "오류 재현 확인", {
        "result": "재현 경로를 확인했습니다.", "reportedAt": at(2, 4),
        "evidence": [image("/system-portrait.png", "재현 화면"), image("/image-viewer-screen.png", "재현 전체")]}),
    item(3, "문서 갱신", {
        "state": "doing", "rev": 2, "display": "todo",
        "revisions": [{"rev": 1, "result": "문서를 갱신했습니다.", "reportedAt": at(0, 2, 58),
                       "evidence": [image("/favicon.png", "문서 화면")], "caveat": None}]}),
    item(4, "마무리 정리", {
        "result": "증거 없이 결과만 남깁니다.", "reportedAt": at(0, 2, 30), "display": "reported"}),
    item(5, "회귀 확인", {"result": "회귀를 확인했습니다.", "display": "confirmed"}),
    item(6, "릴리스 확인", {"result": "릴리스 화면을 확인했습니다.", "display": "confirmed"}),
]


def detail_for(mode):
    card = {**desk_cards()[0], "status": "running", "assigneeSessionId": OWNER, "assigneeKind": "session",
            "createdAt": at(6, 2), "updatedAt": at(0, 3, 30), "items": ITEMS,
            "now": {"text": NOW_TEXT, "turn": "agent", "ask": None, "updatedAt": at(0, 3, 30), "sessionId": WORKER},
            "request": "첫 요청입니다. 물류 목록의 정렬 기준을 서버와 맞춰 주세요.\n둘째 줄은 접힌 장 머리에 나오면 안 됩니다."}
    questions = [
        {"id": "q1", "text": "정렬 기준을 어느 쪽으로 맞출까요?", "options": None, "answer": "서버 기준으로 맞춥니다",
         "askedAt": at(3, 8), "answeredAt": at(3, 9)},
    ]
    if mode == "turn":
        questions.append({"id": "q3", "text": "이 순서로 마무리할까요?", "options": None, "answer": None,
                          "askedAt": at(0, 3, 20), "answeredAt": None})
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
        "questions": questions,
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
    }
    if EXTRA_REPORT:
        value["reports"] = [*value["reports"], report("rx-new", at(0, 4), "새로 들어온 보고입니다.")]
    return value


def prepare(page, ctx, mode="full"):
    rows = desk_cards()
    rows[0] = {**rows[0], **detail_for(mode)["card"]}
    fake = prepare_desk(page, ctx, rows, UNREAD, ctx["width"])
    original = fake.card

    def card(route, tail):
        if tail == [CARD]:
            return route.fulfill(json=detail_for(mode))
        if tail == [CARD, "now-history"]:
            return route.fulfill(json={"items": OLDER, "nextCursor": None})
        return original(route, tail)
    fake.card = card
    summaries = [{**SUMMARY, "agentSessionId": entry["sessionId"], "displayName": entry["displayName"],
                  "agentName": entry["agentName"], "callerSessionId": entry["callerSessionId"], "status": entry["status"],
                  "createdAt": entry["createdAt"], "updatedAt": entry["updatedAt"]}
                 for entry in detail_for(mode)["sessions"]]
    page.route("**/api/sessions?**", lambda route: route.fulfill(json={"sessions": summaries, "total": len(summaries)}))
    page.goto(f"{ctx['base_url']}/persistent/{SESSION_ID}", wait_until="domcontentloaded")
    expect_task_list_ready(page)
    open_task_list(page)
    task_list(page).locator(f'[data-card-id="{CARD}"]').click()
    settled(page)
    expect(page.locator("[data-testid='chronicle-jump']")).to_be_visible()
    expect(detail(page).locator("[data-chapter]").first).to_be_visible()
    page.wait_for_load_state("networkidle")
    page.wait_for_function(IMAGES_READY)
    page.evaluate("() => document.fonts.ready")
    page.wait_for_timeout(150)
    return fake


def shot(page, ctx, label):
    page.mouse.move(4, 4)
    page.wait_for_timeout(120)
    page.screenshot(path=str(ctx["out"] / f"shot-{label}-{ctx['width']}-{ctx['theme']}.png"), animations="disabled")


def bar_layout(page):
    return detail(page).evaluate("""(root) => {
      const box = el => { const r = el.getBoundingClientRect();
        return {left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height}; };
      const bar = root.querySelector('[data-testid="chronicle-jump"]');
      const header = root.querySelector('header.v3-chronicle-toolbar');
      const head = root.querySelector('.v3-chronicle-head');
      const scroll = root.querySelector('[data-chronicle-scroll]');
      const barStyle = getComputedStyle(bar);
      const ruler = document.createElement('span');
      ruler.className = 'v3-chronicle-jump-ruler';
      ruler.textContent = '……';
      bar.appendChild(ruler);
      const ellipsis = ruler.getBoundingClientRect().width / 2;
      ruler.remove();
      const statusChip = bar.querySelector('[data-jump-status]');
      const dot = statusChip?.querySelector('.v3-status-dot');
      const headDot = root.querySelector('.v3-chronicle-head [data-slot="status-chip"] .v3-status-dot');
      const liveDot = bar.querySelector('[data-jump-live]');
      const dotBox = dot?.getBoundingClientRect(), statusBox = statusChip?.getBoundingClientRect(), liveBox = liveDot?.getBoundingClientRect();
      const chips = [...bar.querySelectorAll('.v3-chronicle-jump-chip')].map(el => {
        const r = el.getBoundingClientRect();
        const text = el.querySelector('.v3-chronicle-jump-text');
        const label = el.querySelector('.v3-chronicle-jump-label');
        const labelBox = label?.getBoundingClientRect();
        return {text: el.innerText.trim(), left: r.left, right: r.right, top: r.top, bottom: r.bottom,
          scrollWidth: el.scrollWidth, clientWidth: el.clientWidth,
          textScroll: text ? text.scrollWidth : null, textClient: text ? text.clientWidth : null,
          textOverflow: text ? getComputedStyle(text).textOverflow : null,
          textHidden: text ? getComputedStyle(text).display === 'none' || text.getBoundingClientRect().width <= 0.5 : null,
          label: labelBox ? {right: labelBox.right, width: labelBox.width} : null,
          paddingRight: parseFloat(getComputedStyle(el).paddingRight)};
      });
      return {bar: box(bar), header: box(header), head: box(head), scroll: box(scroll), chips,
        gap: parseFloat(barStyle.columnGap) || 0, ellipsis,
        dot: dot ? {color: getComputedStyle(dot).backgroundColor, head: headDot ? getComputedStyle(headDot).backgroundColor : null,
          width: dotBox.width, height: dotBox.height, center: dotBox.top + dotBox.height / 2,
          chipCenter: statusBox.top + statusBox.height / 2, live: liveBox ? liveBox.width : null} : null,
        page: [document.documentElement.scrollWidth, innerWidth],
        detail: [root.scrollWidth, root.clientWidth],
        barScroll: [bar.scrollWidth, bar.clientWidth],
        userSelect: getComputedStyle(bar.querySelector('[data-jump-now]')).userSelect,
        live: Boolean(bar.querySelector('[data-jump-live]')),
        expanded: bar.querySelector('[data-jump-sessions]').getAttribute('aria-expanded')};
    }""")


def check_bar(seen, width):
    chips = seen["chips"]
    assert len(chips) == 4, chips
    assert abs(seen["bar"]["left"] - seen["header"]["left"]) <= 1, (seen["bar"], seen["header"])
    assert abs(seen["bar"]["right"] - seen["header"]["right"]) <= 1, (seen["bar"], seen["header"])
    assert seen["bar"]["bottom"] <= seen["scroll"]["top"] + 1, (seen["bar"], seen["scroll"])
    assert abs(chips[0]["left"] - seen["head"]["left"]) <= 1, (chips[0], seen["head"])
    assert abs(chips[3]["right"] - seen["head"]["right"]) <= 1, (chips[3], seen["head"])
    tops = [chip["top"] for chip in chips]
    bottoms = [chip["bottom"] for chip in chips]
    assert max(tops) - min(tops) <= 1, chips
    assert max(bottoms) - min(bottoms) <= 1, chips
    assert seen["barScroll"][0] <= seen["barScroll"][1] + 1, seen["barScroll"]
    assert seen["page"][0] <= seen["page"][1] + 1, seen["page"]
    assert seen["detail"][0] <= seen["detail"][1] + 1, seen["detail"]
    for chip in chips:
        assert seen["bar"]["left"] - 0.5 <= chip["left"] and chip["right"] <= seen["bar"]["right"] + 0.5, (seen["bar"], chip)
        assert chip["scrollWidth"] <= chip["clientWidth"] + 1, chip
    gap = 8 if width > 600 else 4
    for previous, chip in zip(chips, chips[1:]):
        assert chip["left"] - previous["right"] >= gap - 1, (previous, chip, gap)
    assert abs(chips[1]["left"] - chips[0]["right"] - gap) <= 1, (chips[0], chips[1], gap)
    assert abs(chips[2]["left"] - chips[1]["right"] - gap) <= 1, (chips[1], chips[2], gap)
    now = chips[2]
    assert now["label"], now
    assert now["label"]["right"] + now["paddingRight"] <= now["right"] + 0.5, now
    dot = seen["dot"]
    assert dot and dot["head"], dot
    assert dot["color"] == dot["head"], (dot, "카드 머리 상태 칩과 같은 상태 점 색")
    assert abs(dot["center"] - dot["chipCenter"]) <= 1, dot
    if dot["live"] is not None:
        assert abs(dot["width"] - dot["live"]) <= 0.5, dot
    if width <= 500 and now["textClient"] is not None:
        assert now["textHidden"] or now["textClient"] >= seen["ellipsis"] * 2 - 0.5, (now, seen["ellipsis"])
        if not now["textHidden"]:
            assert now["textOverflow"] == "ellipsis", now
            assert now["textScroll"] > now["textClient"] + 1, now


def scroll_away(page, distance=320):
    value = pane(page).evaluate("(el, gap) => { el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight - gap); return el.scrollTop; }", distance)
    page.wait_for_timeout(100)
    for _ in range(2):
        pane(page).evaluate("el => el.dispatchEvent(new Event('scroll', {bubbles: false}))")
        page.wait_for_timeout(100)
    assert value > 100, value
    return scroll_state(page)


def jump(page, ctx):
    prepare(page, ctx)
    seen = bar_layout(page)
    check_bar(seen, ctx["width"])
    assert seen["chips"][0]["text"] == "실행 중", seen["chips"]
    assert "세션 3" in seen["chips"][1]["text"], seen["chips"]
    assert seen["chips"][2]["text"].startswith("지금"), seen["chips"]
    assert seen["chips"][3]["text"] == "최신", seen["chips"]
    assert seen["live"], seen
    assert seen["expanded"] == "false", seen
    detail(page).locator("[data-jump-status]").focus()
    for attr in ("data-jump-sessions", "data-jump-now", "data-jump-latest"):
        page.keyboard.press("Tab")
        assert page.evaluate("attr => Boolean(document.activeElement?.matches('[' + attr + ']'))", attr), attr
    ring = page.evaluate("() => { const s = getComputedStyle(document.activeElement); return {outline: s.outlineStyle, shadow: s.boxShadow}; }")
    assert ring["shadow"] != "none", ring
    pane(page).evaluate("el => el.scrollTop = el.scrollHeight")
    page.wait_for_timeout(150)
    detail(page).locator("[data-jump-status]").click()
    page.wait_for_timeout(250)
    top = scroll_state(page)["top"]
    assert top <= 1, top
    assert page.evaluate("() => Boolean(document.activeElement?.matches('[data-jump-status]'))"), "누른 칩에서 초점 유지"
    detail(page).locator("[data-jump-sessions]").click()
    page.wait_for_function("() => document.querySelector('[data-jump-sessions]').getAttribute('aria-expanded') === 'true'")
    page.wait_for_timeout(300)
    now_box = detail(page).get_by_test_id("chronicle-now")
    expect(now_box).to_be_visible()
    expect(now_box.locator('[role="group"][aria-label="계보"]')).to_be_visible()
    arrows = page.evaluate("""() => ({
      chip: Boolean(document.querySelector('[data-jump-sessions] svg.lucide-chevron-up')),
      tree: Boolean(document.querySelector('[data-chronicle-tree-toggle] svg.lucide-chevron-up'))})""")
    assert arrows == {"chip": True, "tree": True}, arrows
    shot(page, ctx, "jump-sessions")
    now_at_sessions = abs(now_box.bounding_box()["y"] - pane(page).bounding_box()["y"])
    assert now_at_sessions <= 2, now_at_sessions
    pane(page).evaluate("el => el.scrollTop = el.scrollTop + 240")
    page.wait_for_timeout(150)
    detail(page).locator("[data-jump-now]").click()
    page.wait_for_timeout(250)
    now_at_now = abs(now_box.bounding_box()["y"] - pane(page).bounding_box()["y"])
    assert now_at_now <= 2, now_at_now
    detail(page).locator("[data-jump-latest]").click()
    page.wait_for_timeout(300)
    position = scroll_state(page)
    assert position["total"] - position["height"] - position["top"] <= 1, position
    detail(page).locator("[data-jump-now]").dblclick()
    selection = page.evaluate("() => String(window.getSelection() || '')")
    assert selection.strip() == "", selection
    focus = detail(page).locator("[data-jump-now]").evaluate(
        "el => { const s = getComputedStyle(el); return {outline: s.outlineStyle, shadow: s.boxShadow}; }")
    assert focus["outline"] == "none", focus
    detail(page).locator("[data-jump-status]").click()
    page.wait_for_timeout(250)
    rest = scroll_state(page)["top"]
    assert rest <= 1, rest
    if ctx["width"] > 500:
        viewport = page.viewport_size
        page.set_viewport_size({"width": 360, "height": viewport["height"]})
        page.wait_for_timeout(350)
        resized = bar_layout(page)
        check_bar(resized, 360)
        assert scroll_state(page)["top"] <= 1, "창을 좁혀도 스크롤 위치 유지"
        page.set_viewport_size(viewport)
        page.wait_for_timeout(300)
    page.mouse.move(4, 4)
    page.wait_for_timeout(150)
    note(ctx, chips=[chip["text"] for chip in seen["chips"]], bar=seen["bar"], head=seen["head"],
         top=top, now_sessions=now_at_sessions, now_chip=now_at_now, bottom=position,
         user_select=seen["userSelect"], selection=selection, focus=focus, expanded=seen["expanded"], arrows=arrows)


def turn(page, ctx):
    prepare(page, ctx, "turn")
    seen = bar_layout(page)
    check_bar(seen, ctx["width"])
    assert seen["chips"][2]["text"].startswith("내 차례"), seen["chips"]
    assert NOW_TEXT in seen["chips"][2]["text"], seen["chips"]
    assert page.evaluate("() => document.querySelector('[data-jump-now]').hasAttribute('data-my-turn')")
    if ctx["width"] > 500:
        viewport = page.viewport_size
        page.set_viewport_size({"width": 360, "height": viewport["height"]})
        page.wait_for_timeout(350)
        narrow = bar_layout(page)
        check_bar(narrow, 360)
        page.screenshot(path=str(ctx["out"] / f"turn-narrow360-{ctx['theme']}.png"))
        page.set_viewport_size(viewport)
        page.wait_for_timeout(300)
        note(ctx, now_chip=seen["chips"][2]["text"], narrow_text=narrow["chips"][2]["text"],
             narrow_hidden=narrow["chips"][2]["textHidden"])
        return
    note(ctx, now_chip=seen["chips"][2]["text"])


def hold(page, ctx):
    page.add_init_script(CAPTURE_ES)
    prepare(page, ctx)
    state = scroll_away(page)
    global EXTRA_REPORT
    EXTRA_REPORT = True
    try:
        page.evaluate("() => { for (const es of window.__es || []) es.dispatchEvent(new MessageEvent('card_updated', {data: JSON.stringify({type: 'card_updated', cardId: 'desk-2120', folderId: 'f'})})); }")
        chip = detail(page).locator("[data-jump-latest]")
        expect(chip).to_contain_text("새 보고 1", timeout=8000)
        expect(chip).to_be_in_viewport()
        after = scroll_state(page)
        assert abs(after["top"] - state["top"]) <= 1, (state, after)
        chip.click()
        page.wait_for_timeout(300)
        bottom = scroll_state(page)
        assert bottom["total"] - bottom["height"] - bottom["top"] <= 1, bottom
        expect(chip).to_contain_text("최신")
        assert "새 보고" not in chip.inner_text(), chip.inner_text()
        page.mouse.move(4, 4)
        page.wait_for_timeout(150)
        note(ctx, before=state, after=after, chip=chip.inner_text(), bottom=bottom)
    finally:
        EXTRA_REPORT = False


def block(page, text):
    return detail(page).locator("[data-item-report]").filter(has_text=text).first


def gallery_layout(gallery):
    return gallery.evaluate("""el => { const s = getComputedStyle(el); const tile = el.querySelector('button');
      const caption = el.querySelector('.v3-chronicle-evidence-caption'); const c = caption ? getComputedStyle(caption) : null;
      return {tracks: s.gridTemplateColumns.split(' ').filter(Boolean).length, left: el.getBoundingClientRect().left,
        scroll: el.scrollWidth, client: el.clientWidth, tile: tile ? tile.getBoundingClientRect().width : null,
        captionHeight: caption ? caption.getBoundingClientRect().height : null, line: c ? parseFloat(c.lineHeight) : null}; }""")


def newchip(page, ctx):
    page.add_init_script(CAPTURE_ES)
    prepare(page, ctx)
    state = scroll_away(page)
    global EXTRA_REPORT
    EXTRA_REPORT = True
    try:
        page.evaluate("() => { for (const es of window.__es || []) es.dispatchEvent(new MessageEvent('card_updated', {data: JSON.stringify({type: 'card_updated', cardId: 'desk-2120', folderId: 'f'})})); }")
        chip = detail(page).locator("[data-jump-latest]")
        expect(chip).to_contain_text("새 보고 1", timeout=8000)
        expect(chip).to_be_in_viewport()
        assert page.evaluate("() => document.querySelector('[data-jump-latest]').hasAttribute('data-new-reports')")
        seen = bar_layout(page)
        check_bar(seen, ctx["width"])
        after = scroll_state(page)
        assert abs(after["top"] - state["top"]) <= 1, (state, after)
        narrow = None
        if ctx["width"] > 500:
            viewport = page.viewport_size
            page.set_viewport_size({"width": 360, "height": viewport["height"]})
            page.wait_for_timeout(350)
            narrow = bar_layout(page)
            check_bar(narrow, 360)
            page.screenshot(path=str(ctx["out"] / f"newchip-narrow360-{ctx['theme']}.png"))
            page.set_viewport_size(viewport)
            page.wait_for_timeout(300)
        page.mouse.move(4, 4)
        page.wait_for_timeout(120)
        note(ctx, before=state, after=after, chip=chip.inner_text(),
             narrow_text=narrow["chips"][2]["text"] if narrow else None,
             narrow_hidden=narrow["chips"][2]["textHidden"] if narrow else None)
    finally:
        EXTRA_REPORT = False


def detail_loading(page, ctx):
    rows = desk_cards()
    rows[0] = {**rows[0], **detail_for("full")["card"]}
    fake = prepare_desk(page, ctx, rows, UNREAD, ctx["width"])
    original = fake.card
    held = []

    def card(route, tail):
        if tail == [CARD]:
            return held.append(route)
        if tail == [CARD, "now-history"]:
            return route.fulfill(json={"items": OLDER, "nextCursor": None})
        return original(route, tail)
    fake.card = card
    page.goto(f"{ctx['base_url']}/persistent/{SESSION_ID}", wait_until="domcontentloaded")
    expect_task_list_ready(page)
    open_task_list(page)
    task_list(page).locator(f'[data-card-id="{CARD}"]').click()
    expect(detail(page)).to_be_visible()
    bar = page.locator("[data-testid='chronicle-jump']")
    expect(bar).to_be_visible()
    expect(bar.locator("[data-jump-loading] [data-slot='frame-loading']")).to_be_visible()
    page.wait_for_timeout(800)
    assert held, "상세 요청 보류"
    pane(page).evaluate("el => { el.scrollTop = 0; el.dispatchEvent(new Event('scroll', {bubbles: false})); }")
    page.wait_for_timeout(200)
    measure = """(root) => { const s = root.querySelector('[data-chronicle-scroll]'); const h = root.querySelector('.v3-chronicle-head');
      const bar = root.querySelector('[data-testid="chronicle-jump"]');
      return {top: s ? Math.round(s.getBoundingClientRect().top) : null, head: h ? Math.round(h.getBoundingClientRect().top) : null,
              bar: Boolean(bar), loading: Boolean(bar && bar.querySelector('[data-jump-loading]'))}; }"""
    before = detail(page).evaluate(measure)
    page.screenshot(path=str(ctx["out"] / f"loading-before-{ctx['width']}-{ctx['theme']}.png"))
    held[0].fulfill(json=detail_for("full"))
    expect(bar.locator("[data-jump-sessions]")).to_contain_text("세션 3", timeout=8000)
    page.wait_for_timeout(400)
    after = detail(page).evaluate(measure)
    page.screenshot(path=str(ctx["out"] / f"loading-{ctx['width']}-{ctx['theme']}.png"))
    assert before["bar"] and after["bar"], (before, after)
    assert before["loading"] and not after["loading"], (before, after)
    assert abs(before["top"] - after["top"]) <= 1, (before, after)
    assert abs(before["head"] - after["head"]) <= 1, (before, after)
    note(ctx, before=before, after=after)


def reports(page, ctx):
    prepare(page, ctx)
    first_head = chapter(page, "물류 목록의 정렬 기준을 먼저").locator("[data-chapter-head]").inner_text()
    assert "증거 2" in first_head, first_head
    expand(page, "물류 목록의 정렬 기준을 먼저")
    first = block(page, "첫 정렬을 마쳤습니다")
    expect(first).to_be_visible()
    assert "1판" in first.inner_text(), first.inner_text()
    assert first.locator('img[src="/icon-192.png"]').count() == 1, "첫 판 그림"
    merged_head = chapter(page, "오류가 난 수행자는").locator("[data-chapter-head]").inner_text()
    assert "증거 7" in merged_head, merged_head
    expand(page, "오류가 난 수행자는")
    merged = detail(page).locator('[data-item-report][data-items="2"]')
    expect(merged).to_be_visible()
    assert merged.locator("[data-item-report-item]").count() == 2, merged.inner_text()
    text = merged.inner_text()
    assert "2판" in text and "1판" in text and "정렬 기준 정리" in text and "오류 재현 확인" in text, text
    sources = merged.locator('[data-evidence-type="image"] img').evaluate_all(
        "els => els.map(el => el.getAttribute('src'))")
    assert sources == ["/image-viewer-screen.png", "/system-portrait.png", "/icon-512.png", "/image-viewer-screen.png"], sources
    assert merged.locator(".v3-chronicle-evidence-more-count").inner_text() == "+3"
    badges = merged.locator(".v3-chronicle-evidence-badge").evaluate_all("els => els.map(el => el.textContent.trim())")
    assert badges == ["항목 1", "항목 2", "항목 1"], badges
    merged.evaluate("el => el.scrollIntoView({block: 'center', behavior: 'instant'})")
    page.wait_for_timeout(300)
    merged.locator("img").first.wait_for()
    sticky = detail(page).evaluate("""root => { const s = root.querySelector('[data-chronicle-scroll]');
      const heads = [...root.querySelectorAll('[data-chapter-open-head][data-sticky]')];
      const top = s.getBoundingClientRect().top;
      return heads.map(head => Math.round((head.getBoundingClientRect().top - top) * 10) / 10); }""")
    assert sticky, "붙은 장 머리"
    assert any(abs(value) <= 1 for value in sticky), sticky
    shot(page, ctx, "merged")
    plain = block(page, "증거 없이 결과만 남깁니다")
    expect(plain).to_be_visible()
    assert plain.locator("[data-evidence-type]").count() == 0, plain.inner_text()
    result_report = detail(page).locator("[data-card-entry]").filter(has_text="마지막 보고입니다").first
    attached = result_report.evaluate(
        "el => Boolean(el.nextElementSibling && el.nextElementSibling.querySelector('[data-item-report]'))")
    assert attached, result_report.inner_text()
    block(page, "문서를 갱신했습니다").evaluate("el => el.scrollIntoView({block: 'center', behavior: 'instant'})")
    page.wait_for_timeout(300)
    shot(page, ctx, "attached")
    style = block(page, "문서를 갱신했습니다").locator(".v3-chronicle-item-report-result").evaluate(
        "el => { const s = getComputedStyle(el); return {clamp: s.webkitLineClamp, height: el.clientHeight, line: parseFloat(s.lineHeight)}; }")
    assert style["clamp"] == "2", style
    assert style["height"] <= style["line"] * 2 + 1, style
    row = detail(page).locator('[data-item-id="3"]')
    assert row.count() == 1, "확인 항목 행"
    assert row.locator(".v3-chronicle-item-title").get_attribute("aria-expanded") == "false", "접힌 확인 항목"
    before = scroll_state(page)["top"]
    block(page, "문서를 갱신했습니다").locator("[data-item-report-item='3'] .v3-chronicle-item-report-title").click()
    page.wait_for_timeout(600)
    expect(row).to_be_visible()
    assert row.locator(".v3-chronicle-item-title").get_attribute("aria-expanded") == "true", "펼침"
    after = scroll_state(page)["top"]
    assert after < before, (before, after)
    focused = page.evaluate("""() => ({title: Boolean(document.activeElement?.classList.contains('v3-chronicle-item-title')),
      row: document.activeElement?.closest('[data-item-id]')?.getAttribute('data-item-id') ?? null})""")
    assert focused == {"title": True, "row": "3"}, focused
    box = row.bounding_box()
    scroller = pane(page).bounding_box()
    assert scroller["y"] - 0.5 <= box["y"] and box["y"] + box["height"] <= scroller["y"] + scroller["height"] + 0.5, (box, scroller)
    merged_gallery = merged.locator("[data-strip]")
    single_gallery = block(page, "문서를 갱신했습니다").locator("[data-strip]")
    merged_strip = gallery_layout(merged_gallery)
    single_strip = gallery_layout(single_gallery)
    assert merged_strip["tracks"] == 4, merged_strip
    assert single_strip["tracks"] == 4, single_strip
    assert abs(single_strip["tile"] - merged_strip["tile"]) <= 1, (single_strip, merged_strip)
    assert abs(single_strip["left"] - single_gallery.bounding_box()["x"]) <= 1, single_strip
    assert single_strip["scroll"] <= single_strip["client"] + 1, single_strip
    assert merged_strip["scroll"] <= merged_strip["client"] + 1, merged_strip
    narrow_strip = None
    if ctx["width"] > 500:
        viewport = page.viewport_size
        page.set_viewport_size({"width": 360, "height": viewport["height"]})
        page.wait_for_timeout(350)
        narrow_merged = gallery_layout(merged_gallery)
        narrow_single = gallery_layout(single_gallery)
        for gallery in (narrow_merged, narrow_single):
            assert gallery["tracks"] == 4, gallery
            assert gallery["scroll"] <= gallery["client"] + 1, gallery
            assert gallery["captionHeight"] is None or gallery["captionHeight"] <= gallery["line"] * 2 + 1, gallery
        assert abs(narrow_single["tile"] - narrow_merged["tile"]) <= 1, (narrow_single, narrow_merged)
        narrow_strip = [narrow_single, narrow_merged]
        page.set_viewport_size(viewport)
        page.wait_for_timeout(300)
    note(ctx, first=first.inner_text()[:120], sources=sources, badges=badges, merged_head=merged_head,
         first_head=first_head, plain=plain.inner_text()[:120], attached=attached, clamp=style, reveal=[before, after],
         focused=focused, sticky=sticky, strips=[single_strip, merged_strip], narrow_strip=narrow_strip)


def report_evidence(page, ctx):
    prepare(page, ctx)
    expand(page, "오류가 난 수행자는")
    merged = detail(page).locator('[data-item-report][data-items="2"]')
    tile = merged.locator('[data-evidence-type="image"] button').first
    expect(tile).to_be_visible()
    src = tile.locator("img").get_attribute("src")
    tile.click()
    handle = tile.element_handle()
    dialog = page.locator('[role="dialog"]').last
    expect(dialog).to_be_visible()
    expect(dialog.locator(f'img[src="{src}"]')).to_be_visible()
    page.keyboard.press("Tab")
    inside = page.evaluate("() => Boolean(document.activeElement?.closest('[role=\"dialog\"]'))")
    assert inside, page.evaluate("() => document.activeElement?.outerHTML.slice(0, 120)")
    page.keyboard.press("Escape")
    expect(dialog).to_have_count(0)
    returned = page.evaluate("el => document.activeElement === el", handle)
    assert returned, page.evaluate("() => document.activeElement?.outerHTML.slice(0, 120)")
    page.keyboard.press("Enter")
    expect(dialog).to_be_visible()
    expect(dialog.locator(f'img[src="{src}"]')).to_be_visible()
    page.keyboard.press("Escape")
    expect(dialog).to_have_count(0)
    returned_again = page.evaluate("el => document.activeElement === el", handle)
    assert returned_again, page.evaluate("() => document.activeElement?.outerHTML.slice(0, 120)")
    note(ctx, opened=src, closed="Escape", tab_inside=inside, focus_returned=returned, enter_reopened=returned_again)


def stop(process):
    process.terminate()
    process.wait(timeout=20)
    PID_FILE.unlink(missing_ok=True)


def scenario(probe):
    process, base = start_vite()
    PID_FILE.parent.mkdir(parents=True, exist_ok=True)
    PID_FILE.write_text(str(process.pid), encoding="utf-8")
    import atexit
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce")
    allowed = COVERED + CARD_DETAIL + NOW_STATUS + CLIPPED + BUBBLES + CHECK_ITEM_TEXT + STICKY_RECOLLAPSE + FLOATERS
    for name, fn, widths in [
        ("jump", jump, [1440, 390, 360]),
        ("turn", turn, [1440, 390]),
        ("hold", hold, [1440, 390]),
        ("newchip", newchip, [1440, 390]),
        ("loading", detail_loading, [1440, 390]),
        ("reports", reports, [1440, 390]),
        ("report-evidence", report_evidence, [1440]),
    ]:
        probe.state(name, fn, widths=widths, themes=["light", "dark"], allow=allowed)
