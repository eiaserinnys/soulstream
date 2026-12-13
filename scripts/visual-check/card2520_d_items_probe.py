#!/usr/bin/env python3
"""카드 #2520 단위 D: 크로니클 확인 항목 행, 판 비교, 갤러리와 라이트박스 조작 검수."""
from __future__ import annotations

import atexit
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import expect
from card2120_desk_fixtures import LONG_NOW, LONG_TITLE, ago, desk_cards, detail_of
from card2120_desk_page import IMAGES_READY, UNREAD, detail, note, open_task_list, prepare as prepare_desk, settled, task_list
from card2120_desk_probe import CARD_DETAIL, CHAT_EDGE, COVERED, DRAWER
from settings_i18n import start_vite
from settings_toolbar_fakes import SESSION_ID, SUMMARY

CHILD = "chronicle-child"
OWNER = "desk-session-2120"
PID_FILE = Path(__file__).resolve().parents[2] / ".local/tmp/card2520-d-vite.pid"
CAVEAT = ("좁은 화면과 넓은 화면 모두에서 주의 첫 줄만 행에 보이고 펼치면 전문이 보여야 합니다. "
          "이 문장은 말줄임이 실제로 일어나는지 확인하려고 일부러 길게 적었습니다.")


def stop(process):
    process.terminate()
    process.wait(timeout=20)
    PID_FILE.unlink(missing_ok=True)


def picture(label, url="/image-viewer-screen.png"):
    return {"type": "image", "url": url, "label": label, "posterUrl": None, "durationMs": None}


def verdict(marks=(), exit_code=0):
    return {"schema": 1, "mode": "review", "exit_code": exit_code, "commit": "b640fbe7d",
            "spec_sha256_match": True, "ci": {"state": "success", "url": None},
            "marks": list(marks), "sealed_at": ago(2)}


def revision(rev, result, evidence=(), caveat=None):
    return {"rev": rev, "result": result, "evidence": list(evidence), "caveat": caveat, "reportedAt": ago(4)}


def item(item_id, title, display, **patch):
    return {"id": item_id, "title": title, "state": "todo" if display == "todo" else "done",
            "result": None, "evidence": [], "caveat": None, "rev": 1, "confirmed": None, "fixOpen": 0,
            "reopened": None, "from": None, "createdAt": ago(30), "reportedAt": ago(3), "display": display, **patch}


NO_EVIDENCE = item(1, "증거 없이 남은 항목의 제목이 아주 길게 이어져도 행이 무너지지 않고 그대로 읽힙니다", "todo")
REVISIONS = item(2, "세 번 고친 항목의 판 비교와 일곱 장 갤러리", "reported", rev=3,
                 result="3판에서 고친 결과입니다.", caveat=CAVEAT,
                 evidence=[picture(f"3판 화면 {name}") for name in ("첫째", "둘째", "셋째", "넷째", "다섯째", "여섯째", "일곱째")],
                 check="machine", verdict=verdict(), machinePassed=True,
                 revisions=[revision(1, "1판 결과입니다.", [picture("1판 화면")], "1판에서 남은 주의입니다."),
                            revision(2, "2판에서 고친 결과입니다.", [picture("2판 화면 첫째"), picture("2판 화면 둘째")])])
BROKEN_IMAGE = item(4, "그림을 불러오지 못하는 항목", "reported", result="실패한 그림은 타일 대신 안내로 바뀝니다.",
                    evidence=[picture("지워진 화면", "/review-missing-preview.png")])
JUDGED = item(5, "판정 표시가 남은 항목", "reported", result="기계 검사는 통과했지만 표시가 남았습니다.",
              evidence=[picture("판정 화면 첫째"), picture("판정 화면 둘째"), picture("판정 화면 셋째")],
              check="machine",
              verdict=verdict([{"kind": "test_weakening", "target": "tests/item.test.ts"},
                               {"kind": "out_of_scope", "target": "client/v3/CardDetailPane.tsx"},
                               {"kind": "new_file", "target": "chronicle/items"}]))
LONG_NAME = "아주 긴 증거 이름을 가진 화면 캡처입니다. " * 4 + "끝"
LONG_EVIDENCE = item(6, "증거 이름이 아주 긴 항목", "reported", result="긴 이름은 말줄임됩니다.",
                     evidence=[picture(LONG_NAME)])
MANY = item(7, "그림 일곱 장과 확인 체크가 함께 있는 항목", "reported", result="넘는 그림은 +N으로 보입니다.",
            evidence=[picture(f"화면 {n}") for n in range(1, 8)])
PADDING_DOING = item(41, "진행 중인 확인 항목의 제목", "doing", check="eye", result="작업을 하는 중입니다.")
PADDING_REPORTED = item(42, "보고된 확인 항목의 제목", "reported", check="taste", result="보고 결과입니다.")
PADDING_TODO = item(43, "아직 시작하지 않은 항목", "todo")
PADDING_CONFIRMED = [item(44 + n, f"이미 확인한 항목 {n}", "confirmed",
                          confirmed={"at": ago(5), "rev": 1}, result="확인했습니다.",
                          **({"machinePassed": True} if n == 2 else {}))
                     for n in (1, 2, 3)]


def prepare(page, ctx, items):
    cards = desk_cards(LONG_TITLE, LONG_NOW)
    cards[0]["items"] = items
    fake = prepare_desk(page, ctx, cards, UNREAD, ctx["width"])
    original = fake.card

    def card(route, tail):
        if tail == ["desk-2120"]:
            value = detail_of(fake.cards["desk-2120"])
            root = value["sessions"][0]
            root["status"] = "running"
            value["descendantSessions"] = [{**root, "sessionId": CHILD, "callerSessionId": OWNER, "agentName": "하위 수행자"}]
            return route.fulfill(json=value)
        return original(route, tail)
    fake.card = card
    summaries = [{**SUMMARY, "agentSessionId": sid, "displayName": name, "agentName": name,
                  "callerSessionId": parent, "status": "running", "createdAt": ago(3), "updatedAt": ago(1)}
                 for sid, name, parent in ((OWNER, "담당자", None), (CHILD, "하위 수행자", OWNER))]
    page.route("**/api/sessions?**", lambda route: route.fulfill(json={"sessions": summaries, "total": len(summaries)}))
    page.goto(f"{ctx['base_url']}/persistent/{SESSION_ID}", wait_until="domcontentloaded")
    task_button = page.get_by_role("button", name="작업 목록", exact=True)
    try:
        expect(task_button).to_be_enabled(timeout=20000)
    except Exception:
        page.reload(wait_until="domcontentloaded")
        expect(task_button).to_be_enabled(timeout=120000)
    open_task_list(page)
    task_list(page).locator('[data-card-id="desk-2120"]').click()
    settled(page)
    page.wait_for_load_state("networkidle")
    page.wait_for_function(IMAGES_READY)
    section = detail(page).locator("[data-chronicle-items]")
    expect(section.locator("[data-item-id]").first).to_be_visible()
    page.wait_for_timeout(400)
    return section


BOX = "el => { const b = el.getBoundingClientRect(); return {l: Math.round(b.left), r: Math.round(b.right), t: Math.round(b.top), b: Math.round(b.bottom), cy: Math.round(b.top + b.height / 2), w: Math.round(b.width), h: Math.round(b.height)}; }"


def wait_dialog_image(page):
    try:
        page.wait_for_function("""() => { const image = document.querySelector('[role="dialog"] .chat-image-viewer-panel img, [role="dialog"] img');
          return Boolean(image && image.complete && image.naturalWidth > 0); }""", timeout=15000)
        return True
    except Exception:
        return False


def row(items, item_id):
    return items.locator(f'[data-item-id="{item_id}"]')


def gallery_tile(items, index, item_id=2):
    return row(items, item_id).locator(".v3-chronicle-evidence-tile").nth(index)


def columns_of(items, item_id=2):
    return row(items, item_id).locator(".v3-chronicle-item-gallery").evaluate(
        "el => getComputedStyle(el).gridTemplateColumns.split(' ').length")


def expected_columns(width):
    return 4 if width >= 860 else 3 if width >= 560 else 2


def pane_width(items):
    return items.evaluate("el => el.closest('.v3-card-detail').clientWidth")


def gallery_width(items):
    return row(items, 2).locator(".v3-chronicle-item-gallery").evaluate("el => el.clientWidth")


def measure(items):
    value = {"pane": pane_width(items), "gallery": gallery_width(items), "columns": columns_of(items)}
    value["expected_columns"] = expected_columns(value["pane"])
    assert value["columns"] == value["expected_columns"], value
    return value


def layout(page, items, ctx):
    value = measure(items)
    target = row(items, 2)
    value.update({
        "rev_text": target.locator(".v3-chronicle-item-rev").inner_text(),
        "stack_more": target.locator(".v3-chronicle-item-stack-more").inner_text(),
        "no_evidence": row(items, 1).locator(".v3-chronicle-item-noev").inner_text(),
        "cells": target.evaluate('''el => {
          const box = selector => { const node = el.querySelector(selector); return node ? node.getBoundingClientRect() : null; };
          const grade = box('.v3-chronicle-item-grade'), main = box('.v3-chronicle-item-main'),
                stack = box('.v3-chronicle-item-stack'), check = box('.v3-chronicle-item-check');
          return {gradeRight: grade.right, mainLeft: main.left, mainRight: main.right,
                  stackLeft: stack.left, stackRight: stack.right, checkLeft: check.left,
                  centers: [grade, main, stack, check].map(b => b.top + b.height / 2)};
        }'''),
    })
    assert value["rev_text"] == "3판" and value["stack_more"] == "+4", value
    assert value["no_evidence"] == "증거 없음", value
    # The one-line caveat belongs to the collapsed row only; the body shows the full text while open.
    assert target.locator(".v3-chronicle-item-caveat").count() == 0, value
    expect(target.locator(".v3-chronicle-item-caveat-full")).to_contain_text("좁은 화면과 넓은 화면")
    cells = value["cells"]
    assert cells["gradeRight"] <= cells["mainLeft"] + 1, cells
    assert cells["mainRight"] <= cells["stackLeft"] + 1 and cells["stackRight"] <= cells["checkLeft"] + 1, cells
    assert max(cells["centers"]) - min(cells["centers"]) <= 1, cells
    target.locator(".v3-chronicle-item-title").click()
    expect(target.locator(".v3-chronicle-item-title")).to_have_attribute("aria-expanded", "false")
    caveat = target.locator(".v3-chronicle-item-caveat").evaluate(
        "el => ({text: el.textContent, scroll: el.scrollWidth, client: el.clientWidth})")
    assert caveat["scroll"] > caveat["client"] + 1, caveat
    value["caveat"] = caveat
    target.locator(".v3-chronicle-item-title").click()
    expect(target.locator(".v3-chronicle-item-title")).to_have_attribute("aria-expanded", "true")
    note(ctx, layout=value)
    return value


def wide(page, ctx):
    items = prepare(page, ctx, [NO_EVIDENCE, REVISIONS])
    row(items, 2).locator(".v3-chronicle-item-title").scroll_into_view_if_needed()
    page.wait_for_timeout(150)
    layout(page, items, ctx)
    row(items, 1).locator(".v3-chronicle-item-title").scroll_into_view_if_needed()
    page.wait_for_timeout(150)
    page.screenshot(path=str(ctx["out"] / f"card2520-d-wide-{ctx['width']}-{ctx['theme']}.png"))
    return page.get_by_test_id("v3-card-workspace")


def three_panels(page, ctx):
    items = prepare(page, ctx, [REVISIONS])
    detail(page).locator("[data-chronicle-tree-toggle]").click()
    detail(page).locator(f'[data-chronicle-session="{CHILD}"]').click()
    expect(page.get_by_test_id("v3-card-session-chat")).to_be_visible()
    page.wait_for_timeout(400)
    narrow = measure(items)
    assert narrow["columns"] == 2, narrow
    page.screenshot(path=str(ctx["out"] / f"card2520-d-three-panels-1440-{ctx['theme']}.png"))
    page.set_viewport_size({"width": 1700, "height": 1000})
    page.wait_for_timeout(400)
    wide = measure(items)
    assert 560 <= wide["pane"] < 860 and wide["columns"] == 3, wide
    page.screenshot(path=str(ctx["out"] / f"card2520-d-three-panels-1700-{ctx['theme']}.png"))
    note(ctx, three_panels={"1440": narrow, "1700": wide})
    return page.get_by_test_id("v3-card-workspace")


def compare(page, ctx):
    items = prepare(page, ctx, [NO_EVIDENCE, REVISIONS])
    title = row(items, 1).locator(".v3-chronicle-item-title")
    expect(row(items, 1).locator(".v3-chronicle-item-body")).to_have_count(0)
    title.click()
    expect(title).to_have_attribute("aria-expanded", "true")
    expect(row(items, 1).locator(".v3-chronicle-item-body")).to_be_visible()
    focus_after_title = page.evaluate("() => document.activeElement?.textContent?.trim()")
    revision = row(items, 2).locator(".v3-chronicle-item-revision", has_text="2판")
    revision.click()
    expect(row(items, 2).locator(".v3-chronicle-item-result")).to_have_text("2판에서 고친 결과입니다.")
    expect(row(items, 2).locator(".v3-chronicle-evidence-caption").first).to_have_text("2판 화면 첫째")
    focus_after_revision = page.evaluate("() => document.activeElement?.textContent?.trim()")
    button = row(items, 2).locator(".v3-chronicle-item-compare")
    assert "2판 ⇄ 3판 비교" in button.inner_text()
    button.click()
    expect(button).to_have_attribute("aria-pressed", "true")
    focus_after_compare = page.evaluate("() => document.activeElement?.textContent?.trim()")
    panel = row(items, 2).locator(".v3-chronicle-compare")
    expect(panel).to_contain_text("2판에서 고친 결과입니다.")
    expect(panel).to_contain_text("3판에서 고친 결과입니다.")
    panel.scroll_into_view_if_needed()
    page.wait_for_timeout(200)
    page.screenshot(path=str(ctx["out"] / f"card2520-d-compare-{ctx['width']}-{ctx['theme']}.png"))
    note(ctx, compare_focus={"title": focus_after_title, "revision": focus_after_revision, "compare": focus_after_compare})
    return page.get_by_test_id("v3-card-workspace")


def lightbox(page, ctx):
    items = prepare(page, ctx, [JUDGED])
    tile = gallery_tile(items, 1, 5)
    tile.scroll_into_view_if_needed()
    tile.click()
    dialog = page.get_by_role("dialog")
    expect(dialog).to_be_visible()
    expect(dialog.locator('[data-slot="attachment-name"]')).to_have_text("판정 화면 둘째")
    expect(dialog.locator(".chat-image-viewer-count")).to_have_text("2/3")
    page.wait_for_function("""() => { const image = document.querySelector('[role="dialog"] img');
      return Boolean(image && image.complete && image.naturalWidth > 0); }""", timeout=10000)
    page.screenshot(path=str(ctx["out"] / f"card2520-d-lightbox-{ctx['width']}-{ctx['theme']}.png"))
    page.keyboard.press("ArrowRight")
    expect(dialog.locator('[data-slot="attachment-name"]')).to_have_text("판정 화면 셋째")
    expect(dialog.locator(".chat-image-viewer-count")).to_have_text("3/3")
    page.keyboard.press("Escape")
    expect(page.get_by_role("dialog")).to_have_count(0)
    expect(tile).to_be_focused()
    return page.get_by_test_id("v3-card-workspace")


def focus_state(page, ctx):
    items = prepare(page, ctx, [JUDGED])
    tile = gallery_tile(items, 0, 5)
    tile.scroll_into_view_if_needed()
    tile.click()
    dialog = page.get_by_role("dialog")
    expect(dialog).to_be_visible()
    page.wait_for_function('() => Boolean(document.activeElement?.closest(\'[role="dialog"]\'))')
    page.keyboard.press("Escape")
    expect(page.get_by_role("dialog")).to_have_count(0)
    expect(tile).to_be_focused()
    note(ctx, dialog_open_focus="dialog", returned_focus="증거 타일")


def tab_escape(page, ctx):
    items = prepare(page, ctx, [JUDGED])
    tile = gallery_tile(items, 0, 5)
    tile.scroll_into_view_if_needed()
    tile.click()
    expect(page.get_by_role("dialog")).to_be_visible()
    page.wait_for_function('() => Boolean(document.activeElement?.closest(\'[role="dialog"]\'))')
    for _ in range(6):
        page.keyboard.press("Tab")
        page.wait_for_timeout(60)
        inside = page.evaluate("() => Boolean(document.activeElement?.closest('[role=\"dialog\"]'))")
        assert inside, page.evaluate("() => document.activeElement?.outerHTML.slice(0, 160)")
    page.keyboard.press("Escape")
    expect(page.get_by_role("dialog")).to_have_count(0)
    # The lightbox returns focus to the tile it was opened from; wait for that before moving focus.
    expect(tile).to_be_focused(timeout=5000)
    title = row(items, 5).locator(".v3-chronicle-item-title")
    for _ in range(10):
        title.focus()
        if page.evaluate("""() => Boolean(document.activeElement?.classList.contains('v3-chronicle-item-title')
          && document.activeElement.closest('[data-item-id="5"]'))"""):
            break
        page.wait_for_timeout(50)
    expect(title).to_be_focused()
    page.keyboard.press("Enter")
    expect(title).to_have_attribute("aria-expanded", "false")
    page.keyboard.press("Enter")
    expect(title).to_have_attribute("aria-expanded", "true")
    note(ctx, tab_steps=6, escape="라이트박스 닫힘", title_enter="접힘과 펼침")


def revision_rows(page, ctx):
    items = prepare(page, ctx, [NO_EVIDENCE, REVISIONS])
    target = row(items, 2)
    target.scroll_into_view_if_needed()
    # A reported item starts expanded: the row one-liner is gone while its body shows the full caveat once.
    expect(target.locator(".v3-chronicle-item-caveat")).to_have_count(0)
    expect(target.locator(".v3-chronicle-item-caveat-full")).to_contain_text("좁은 화면과 넓은 화면")
    expect(target.locator('[data-slot="status-chip"]')).to_have_text("통과")
    target.locator(".v3-chronicle-item-revision", has_text="1판").click()
    expect(target.locator(".v3-chronicle-item-rev")).to_have_text("1판")
    expect(target.locator('[data-slot="status-chip"]')).to_have_count(0)
    expect(target.locator(".v3-chronicle-item-caveat")).to_have_count(0)
    expect(target.locator(".v3-chronicle-item-caveat-full")).to_have_text("1판에서 남은 주의입니다.")
    page.evaluate("""() => document.querySelector('[data-item-id="2"]').scrollIntoView({block: 'start'})""")
    page.wait_for_timeout(150)
    page.screenshot(path=str(ctx["out"] / f"card2520-d-revision-open-{ctx['width']}-{ctx['theme']}.png"))
    target.locator(".v3-chronicle-item-title").click()
    expect(target.locator(".v3-chronicle-item-title")).to_have_attribute("aria-expanded", "false")
    expect(target.locator(".v3-chronicle-item-rev")).to_have_text("1판")
    expect(target.locator(".v3-chronicle-item-caveat")).to_have_text("1판에서 남은 주의입니다.")
    expect(target.locator(".v3-chronicle-item-stack-tile")).to_have_count(1)
    expect(target.locator(".v3-chronicle-item-stack-more")).to_have_count(0)
    page.wait_for_timeout(150)
    page.screenshot(path=str(ctx["out"] / f"card2520-d-revision-collapsed-{ctx['width']}-{ctx['theme']}.png"))
    # 2판 has neither a verdict nor a caveat: the row keeps only the badge.
    target.locator(".v3-chronicle-item-title").click()
    target.locator(".v3-chronicle-item-revision", has_text="2판").click()
    expect(target.locator(".v3-chronicle-item-rev")).to_have_text("2판")
    expect(target.locator('[data-slot="status-chip"]')).to_have_count(0)
    expect(target.locator(".v3-chronicle-item-caveat-full")).to_have_count(0)
    target.locator(".v3-chronicle-item-title").click()
    expect(target.locator(".v3-chronicle-item-caveat")).to_have_count(0)
    # Back to 3판: the verdict chip and its caveat return together.
    target.locator(".v3-chronicle-item-title").click()
    target.locator(".v3-chronicle-item-revision", has_text="3판").click()
    expect(target.locator('[data-slot="status-chip"]')).to_have_text("통과")
    expect(target.locator(".v3-chronicle-item-caveat-full")).to_contain_text("좁은 화면과 넓은 화면")
    target.locator(".v3-chronicle-item-title").click()
    expect(target.locator(".v3-chronicle-item-caveat")).to_contain_text("좁은 화면과 넓은 화면")
    note(ctx, revision_rows={"open_caveat": "숨김", "collapsed_1": "1판 주의", "collapsed_2": "없음", "back_3": "3판 주의"})
    return target


def single_compare(page, ctx):
    single = item(31, "두 판 모두 한 장", "reported", rev=2, result="2판 결과",
                  evidence=[picture("2판 화면")],
                  revisions=[revision(1, "1판 결과", [picture("1판 화면")])])
    mixed = item(32, "지난 판은 두 장", "reported", rev=2, result="2판 결과",
                 evidence=[picture("2판 화면")],
                 revisions=[revision(1, "1판 결과", [picture("첫째"), picture("둘째")])])
    items = prepare(page, ctx, [single, mixed, REVISIONS])
    for number, previous in [(31, False), (32, False), (2, True), (2, False)]:
        target = row(items, number)
        title = target.locator(".v3-chronicle-item-title")
        if title.get_attribute("aria-expanded") != "true":
            title.click()
        if number == 2:
            target.locator(".v3-chronicle-item-revision", has_text="1판" if previous else "3판").click()
        gallery_tile(items, 0, number).click()
        dialog = page.get_by_role("dialog")
        assert wait_dialog_image(page)
        page.wait_for_timeout(300)
        before = dialog.evaluate(BOX)
        toggle = dialog.locator(".v3-chronicle-viewer-actions button", has_text="비교")
        toggle.click()
        shots = dialog.locator(".v3-chronicle-compare-shot")
        expect(shots).to_have_count(2)
        panel = dialog.locator(".chat-image-viewer-panel").evaluate(BOX)
        cells = [shot.evaluate(BOX) for shot in shots.all()]
        content = dialog.locator(".v3-chronicle-compare-viewer").evaluate(BOX)
        minimum = panel["w"] * 0.4 if ctx["width"] == 1440 else content["w"]
        assert all(c["h"] > 0 and c["w"] > 0 and c["w"] >= minimum
                   for c in cells), cells
        if number == 31:
            page.screenshot(path=str(ctx["out"] / f"card2520-d-single-{ctx['width']}-{ctx['theme']}.png"))
        toggle.click()
        assert wait_dialog_image(page)
        page.wait_for_timeout(300)
        after = dialog.evaluate(BOX)
        assert (before["w"], before["h"]) == (after["w"], after["h"]), (before, after)
        page.keyboard.press("Escape")
        expect(dialog).to_be_hidden()


def viewer(page, ctx):
    items = prepare(page, ctx, [REVISIONS, LONG_EVIDENCE])
    tile = gallery_tile(items, 0)
    tile.scroll_into_view_if_needed()
    tile.click()
    dialog = page.get_by_role("dialog")
    expect(dialog).to_be_visible()
    wait_dialog_image(page)
    page.wait_for_timeout(300)
    title = dialog.locator('[data-slot="attachment-name"]')
    close = dialog.get_by_role("button", name="닫기").first
    actions = dialog.locator(".v3-chronicle-viewer-actions")
    toggle = actions.locator("button", has_text="2판 ⇄ 3판 비교")
    target_action = actions.locator("button", has_text="이 증거에 지시 달기")
    page.screenshot(path=str(ctx["out"] / f"card2520-d-viewer-open-{ctx['width']}-{ctx['theme']}.png"))
    boxes = {"title": title.evaluate(BOX), "close": close.evaluate(BOX),
             "toggle": toggle.evaluate(BOX), "target": target_action.evaluate(BOX), "actions": actions.evaluate(BOX)}
    if ctx["width"] >= 640:
        centers = [boxes["close"]["cy"], boxes["toggle"]["cy"], boxes["target"]["cy"]]
        assert max(centers) - min(centers) <= 1, boxes
        assert boxes["title"]["r"] <= boxes["actions"]["l"] + 1, boxes
    else:
        assert boxes["target"]["t"] >= boxes["title"]["b"] - 1, boxes
        assert abs(boxes["toggle"]["t"] - boxes["target"]["t"]) <= 1, boxes
    toggle.click()
    expect(toggle).to_have_attribute("aria-pressed", "true")
    expect(dialog.locator(".chat-image-viewer-panel .v3-chronicle-compare-viewer")).to_be_visible()
    page.wait_for_function("""() => { const images = [...document.querySelectorAll('[role="dialog"] .v3-chronicle-compare-viewer img')];
      return images.length === 2 && images.every(image => image.complete && image.naturalWidth > 0); }""", timeout=15000)
    page.wait_for_timeout(200)
    panel = dialog.locator(".chat-image-viewer-panel")
    panel_box = panel.evaluate(BOX)
    panes = [pane.evaluate(BOX) for pane in dialog.locator(".v3-chronicle-compare-viewer .v3-chronicle-compare-pane").all()]
    frames = [frame.evaluate(BOX) for frame in dialog.locator(".v3-chronicle-compare-viewer .v3-chronicle-compare-frame").all()]
    compare_text = dialog.locator(".v3-chronicle-compare-viewer").inner_text()
    assert len(frames) == 2 and "2판 화면 첫째" in compare_text and "3판 화면 첫째" in compare_text, (frames, compare_text)
    assert "2판 결과" not in compare_text and "3판 증거" not in compare_text, compare_text
    if ctx["width"] >= 560:
        assert all(frame["w"] >= panel_box["w"] * 0.4 for frame in frames), (panel_box, frames)
        assert abs(frames[0]["t"] - frames[1]["t"]) <= 1, frames
    else:
        assert panes[1]["t"] >= panes[0]["b"] - 1, panes
        assert panes[1]["t"] - panes[0]["b"] <= 24, panes
    page.screenshot(path=str(ctx["out"] / f"card2520-d-viewer-compare-{ctx['width']}-{ctx['theme']}.png"))
    page.keyboard.press("ArrowRight")
    expect(title).to_have_text("3판 화면 둘째")
    expect(dialog.locator(".chat-image-viewer-count")).to_have_text("2/7")
    after_text = dialog.locator(".v3-chronicle-compare-viewer").inner_text()
    assert "2판 화면 둘째" in after_text and "3판 화면 둘째" in after_text, after_text
    assert "3판 화면 첫째" not in after_text and "2판 화면 첫째" not in after_text, after_text
    page.wait_for_function("""() => { const images = [...document.querySelectorAll('[role="dialog"] .v3-chronicle-compare-viewer img')];
      return images.length === 2 && images.every(image => image.complete && image.naturalWidth > 0); }""", timeout=15000)
    page.wait_for_timeout(200)
    page.screenshot(path=str(ctx["out"] / f"card2520-d-viewer-compare-arrow-{ctx['width']}-{ctx['theme']}.png"))
    toggle.click()
    expect(toggle).to_have_attribute("aria-pressed", "false")
    expect(dialog.locator(".v3-chronicle-compare-viewer")).to_have_count(0)
    page.keyboard.press("Escape")
    expect(page.get_by_role("dialog")).to_have_count(0)
    # The long evidence name ellipsizes in the same header without meeting the buttons.
    long_tile = gallery_tile(items, 0, 6)
    long_tile.scroll_into_view_if_needed()
    long_tile.click()
    dialog = page.get_by_role("dialog")
    expect(dialog).to_be_visible()
    wait_dialog_image(page)
    title = dialog.locator('[data-slot="attachment-name"]')
    actions = dialog.locator(".v3-chronicle-viewer-actions")
    long_boxes = {"title": title.evaluate(BOX), "actions": actions.evaluate(BOX),
                  "title_overflow": title.evaluate("el => ({scroll: el.scrollWidth, client: el.clientWidth})")}
    assert len(LONG_NAME) > 80 and long_boxes["title_overflow"]["scroll"] > long_boxes["title_overflow"]["client"] + 1, long_boxes
    if ctx["width"] >= 640:
        assert long_boxes["title"]["r"] <= long_boxes["actions"]["l"] + 1, long_boxes
    page.screenshot(path=str(ctx["out"] / f"card2520-d-viewer-long-{ctx['width']}-{ctx['theme']}.png"))
    page.keyboard.press("Escape")
    expect(page.get_by_role("dialog")).to_have_count(0)
    # The target action closes the lightbox and leaves the caret in the fix input, not on the tile.
    gallery_tile(items, 0).click()
    dialog = page.get_by_role("dialog")
    expect(dialog).to_be_visible()
    wait_dialog_image(page)
    dialog.locator(".v3-chronicle-viewer-actions button", has_text="이 증거에 지시 달기").click()
    expect(page.get_by_role("dialog")).to_have_count(0)
    notice = detail(page).locator('[data-card-input-target][data-target-kind="item"]')
    expect(notice).to_contain_text("항목 2")
    expect(notice).to_contain_text(REVISIONS["title"])
    editor = detail(page).locator(".v3-card-composer-slot textarea")
    expect(editor).to_be_focused()
    focus_after_target = page.evaluate("""() => ({tag: document.activeElement?.tagName,
      label: document.activeElement?.getAttribute('aria-label'), text: document.activeElement?.textContent?.trim().slice(0, 30)})""")
    note(ctx, viewer={"boxes": boxes, "panes": panes, "frames": frames, "long": long_boxes},
         target_notice=notice.inner_text(), viewer_focus={"opened": "dialog", "after_target_action": focus_after_target})
    return page.get_by_test_id("v3-card-workspace")


def stack_hit(page, ctx):
    confirmed = [item(10 + n, f"이미 확인한 항목 {n}", "confirmed", confirmed={"at": ago(5), "rev": 1},
                      evidence=[picture(f"확인 화면 {n}")], result="확인했습니다.") for n in (1, 2, 3)]
    items = prepare(page, ctx, [MANY, REVISIONS, *confirmed])
    calls = []
    page.route("**/api/cards/*/items/*/confirm", lambda route: (calls.append(route.request.url), route.fulfill(json={"ok": True}))[1])
    target = row(items, 7)
    page.evaluate("""() => { const row = document.querySelector('[data-item-id="7"]');
      let el = row.parentElement; while (el && !(el.scrollHeight > el.clientHeight + 4 && /(auto|scroll)/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
      if (el) { const delta = row.getBoundingClientRect().top - el.getBoundingClientRect().top - 200; el.scrollTop += delta; } }""")
    page.wait_for_timeout(400)
    more = target.locator(".v3-chronicle-item-stack-more").evaluate(BOX)
    checkbox = target.locator('[role="checkbox"]').evaluate(BOX)
    visible = target.locator('[role="checkbox"]').evaluate("""el => { const s = getComputedStyle(el, '::before');
      return {before_w: s.width, before_h: s.height, el_w: el.getBoundingClientRect().width}; }""")
    gap = (checkbox["l"] + (checkbox["w"] - 20) / 2) - (more["l"] + more["w"])
    assert gap >= 12, {"gap": gap, "more": more, "checkbox": checkbox, "visible": visible}
    hits = []
    for fraction in (0.1, 0.5, 0.9):
        x = more["l"] + more["w"] * fraction
        hits.append(page.evaluate("""([x, y]) => { const el = document.elementFromPoint(x, y);
          const button = el?.closest('button'); return {tag: el?.tagName ?? null,
            stack: Boolean(button?.classList.contains('v3-chronicle-item-stack')), checkbox: Boolean(el?.closest('[role=checkbox]'))}; }""",
                                   [x, more["cy"]]))
    assert all(hit["stack"] and not hit["checkbox"] for hit in hits), hits
    page.screenshot(path=str(ctx["out"] / f"card2520-d-stack-row-{ctx['width']}-{ctx['theme']}.png"))
    page.mouse.click(more["l"] + more["w"] * 0.9, more["cy"])
    dialog = page.get_by_role("dialog")
    expect(dialog).to_be_visible()
    assert calls == [], calls
    page.keyboard.press("Escape")
    expect(page.get_by_role("dialog")).to_have_count(0)
    tiles = [tile.evaluate(BOX) for tile in target.locator(".v3-chronicle-item-stack-tile").all()]
    box = target.locator(".v3-chronicle-item-stack-tiles").evaluate(BOX)
    assert len(tiles) == 3, tiles
    assert tiles[2]["r"] - tiles[0]["r"] > 3 and tiles[0]["t"] - tiles[2]["t"] > 3, tiles
    assert box["r"] - max(tile["r"] for tile in tiles) <= 1, (box, tiles)
    centers = target.evaluate('''el => ['.v3-chronicle-item-grade', '.v3-chronicle-item-main', '.v3-chronicle-item-stack', '.v3-chronicle-item-check']
      .map(selector => { const node = el.querySelector(selector); const b = node.getBoundingClientRect(); return b.top + b.height / 2; })''')
    assert max(centers) - min(centers) <= 1, centers
    note(ctx, stack_hit={"more": more, "checkbox": checkbox, "gap": gap, "hits": hits,
                         "confirm_calls": calls, "tiles": tiles, "box": box, "centers": centers})
    return target


def fix_input(page, ctx):
    items = prepare(page, ctx, [NO_EVIDENCE, REVISIONS])
    target = row(items, 2).locator(".v3-card-check-item-target")
    target.scroll_into_view_if_needed()
    target.click()
    notice = detail(page).locator('[data-card-input-target][data-target-kind="item"]')
    expect(notice).to_contain_text("항목 2")
    expect(notice).to_contain_text(REVISIONS["title"])
    editor = detail(page).locator(".v3-card-composer-slot textarea")
    expect(editor).to_be_visible()
    expect(editor).to_be_focused()
    draft = "2판 화면의 오른쪽 여백을 조금 줄여 주세요."
    editor.fill(draft)
    expect(editor).to_have_value(draft)
    page.evaluate("""() => document.querySelector('[data-item-id="2"]').scrollIntoView({block: 'start'})""")
    page.wait_for_timeout(150)
    page.screenshot(path=str(ctx["out"] / f"card2520-d-fix-input-{ctx['width']}-{ctx['theme']}.png"))
    note(ctx, fix_input={"notice": notice.inner_text(), "first_focus": "지시 입력", "value": draft})
    return page.get_by_test_id("v3-card-workspace")


def confirm_check(page, ctx):
    items = prepare(page, ctx, [JUDGED])
    page.route("**/api/cards/*/items/*/confirm", lambda route: None)
    checkbox = row(items, 5).locator('[role="checkbox"]')
    checkbox.scroll_into_view_if_needed()
    checkbox.click()
    page.wait_for_timeout(200)
    state = checkbox.evaluate("""el => ({checked: el.getAttribute('aria-checked'),
      disabled: el.getAttribute('aria-disabled'), focus: document.activeElement === el})""")
    page.screenshot(path=str(ctx["out"] / f"card2520-d-confirm-{ctx['width']}-{ctx['theme']}.png"))
    note(ctx, confirm_check=state)
    return page.get_by_test_id("v3-card-workspace")


def components_sample(page, ctx):
    prepare(page, ctx, [REVISIONS])
    failed = []
    page.on("response", lambda response: failed.append([response.status, response.url]) if response.status >= 400 else None)
    page.route("**/api/sessions/components-review-manuscript/schedules",
               lambda route: route.fulfill(json={"schedules": []}))
    page.goto(f"{ctx['base_url']}/components", wait_until="domcontentloaded")
    sample = page.get_by_test_id("chronicle-items-samples")
    expect(sample).to_be_visible(timeout=120000)
    sample.scroll_into_view_if_needed()
    page.wait_for_timeout(400)
    title = sample.locator('[data-item-id="21"] .v3-chronicle-item-title')
    if title.get_attribute("aria-expanded") != "true": title.click()
    expect(title).to_have_attribute("aria-expanded", "true")
    page.wait_for_timeout(300)
    page.screenshot(path=str(ctx["out"] / f"card2520-d-components-{ctx['width']}-{ctx['theme']}.png"))
    note(ctx, components={"items": sample.locator("[data-item-id]").count(),
                          "expanded": title.get_attribute("aria-expanded"),
                          "failed": failed[:12]})
    return sample


def narrow(page, ctx):
    items = prepare(page, ctx, [REVISIONS])
    tile = gallery_tile(items, 1)
    tile.scroll_into_view_if_needed()
    value = items.evaluate('''el => {
      const pane = el.closest('.v3-card-detail'), scroll = el.closest('.v3-card-panel-scroll');
      const texts = [...el.querySelectorAll('.v3-chronicle-item-title,.v3-chronicle-item-caveat,.v3-chronicle-evidence-caption')]
        .map(node => { const box = node.getBoundingClientRect(); return {left: box.left, right: box.right, width: box.width}; });
      return {pageScroll: document.documentElement.scrollWidth, viewport: innerWidth,
              paneScroll: pane.scrollWidth, paneClient: pane.clientWidth,
              bodyScroll: scroll.scrollWidth, bodyClient: scroll.clientWidth, texts};
    }''')
    assert value["pageScroll"] <= value["viewport"] + 1, value
    assert value["bodyScroll"] <= value["bodyClient"] + 1 and value["paneScroll"] <= value["paneClient"] + 1, value
    assert all(text["left"] >= -1 and text["right"] <= ctx["width"] + 1 and text["width"] > 0 for text in value["texts"]), value
    assert columns_of(items) == 2, value
    page.screenshot(path=str(ctx["out"] / f"card2520-d-narrow-{ctx['width']}-{ctx['theme']}.png"))
    note(ctx, narrow=value)
    return page.get_by_test_id("v3-card-workspace")


def image_error(page, ctx):
    items = prepare(page, ctx, [BROKEN_IMAGE])
    failed = row(items, 4)
    failed.scroll_into_view_if_needed()
    expect(failed.locator(".v3-card-check-item-no-image")).to_be_visible()
    expect(failed.locator(".v3-chronicle-evidence-tile")).to_have_count(0)
    expect(failed.locator(".v3-chronicle-item-body")).to_be_visible()
    note(ctx, image_failure=failed.locator(".v3-card-check-item-no-image").inner_text())
    return page.get_by_test_id("v3-card-workspace")


def resize(page, ctx):
    items = prepare(page, ctx, [REVISIONS])
    row(items, 2).locator(".v3-chronicle-item-revision", has_text="2판").click()
    first = {"columns": columns_of(items), "pane": pane_width(items)}
    page.set_viewport_size({"width": 390, "height": 1000})
    expect(row(items, 2).locator(".v3-chronicle-item-result")).to_have_text("2판에서 고친 결과입니다.")
    expect(row(items, 2).locator(".v3-chronicle-item-revision", has_text="2판")).to_have_attribute("aria-pressed", "true")
    expect(row(items, 2).locator(".v3-chronicle-item-rev")).to_have_text("2판")
    small = columns_of(items)
    page.set_viewport_size({"width": 1440, "height": 1000})
    expect(row(items, 2).locator(".v3-chronicle-item-result")).to_have_text("2판에서 고친 결과입니다.")
    back = {"columns": columns_of(items), "pane": pane_width(items)}
    assert first["columns"] == expected_columns(first["pane"]) and back["columns"] == first["columns"], (first, back)
    assert small == 2, (small, first)
    note(ctx, resize={"columns": [first["columns"], small, back["columns"]], "selected_rev": "2판"})


PADDING_MEASURE = '''el => {
  const root = getComputedStyle(el.closest('.v3-shell') || document.documentElement);
  const px = name => parseFloat(root.getPropertyValue(name));
  const pane = el.closest('.v3-card-detail');
  const expected = (pane ? pane.clientWidth : 0) < 560 ? px('--v3-space-3') : px('--v3-space-4');
  const checkSize = px('--v3-space-5');
  const rect = node => { const b = node.getBoundingClientRect();
    return {left: b.left, right: b.right, top: b.top, bottom: b.bottom, center: b.left + b.width / 2}; };
  const rowsOf = scope => [...scope.querySelectorAll('.v3-chronicle-item-row')].map(row => {
    const style = getComputedStyle(row);
    const box = row.getBoundingClientRect();
    const borderLeft = parseFloat(style.borderLeftWidth), borderRight = parseFloat(style.borderRightWidth);
    const grade = rect(row.querySelector('.v3-chronicle-item-grade'));
    const main = rect(row.querySelector('.v3-chronicle-item-main'));
    const control = row.querySelector('.v3-chronicle-item-check [data-slot="checkbox"], .v3-chronicle-item-check .v3-chronicle-item-readonly');
    const controlBox = control ? rect(control) : null;
    const visibleRight = controlBox ? controlBox.center + checkSize / 2 : null;
    const body = row.querySelector('.v3-chronicle-item-body');
    const bodyStyle = body ? getComputedStyle(body) : null;
    const result = body ? body.querySelector('.v3-chronicle-item-result') : null;
    return {id: row.dataset.itemId, display: row.dataset.itemDisplay,
      left: box.left + borderLeft, right: box.right - borderRight,
      leftInset: grade.left - (box.left + borderLeft),
      rightInset: controlBox ? (box.right - borderRight) - visibleRight : null,
      gradeLeft: grade.left, gradeCenter: grade.center, titleLeft: main.left,
      checkRight: visibleRight, checkCenter: controlBox ? controlBox.center : null,
      readonly: control ? control.classList.contains('v3-chronicle-item-readonly') : false,
      body: body ? {left: rect(body).left, right: rect(body).right,
        paddingLeft: parseFloat(bodyStyle.paddingLeft), paddingRight: parseFloat(bodyStyle.paddingRight),
        textLeft: result ? rect(result).left : null} : null};
  });
  const section = el.getBoundingClientRect();
  const toggle = el.querySelector('.v3-card-confirmed-group .v3-folded-toggle');
  const toggleBox = toggle ? toggle.getBoundingClientRect() : null;
  const label = toggle ? toggle.children[1] : null;
  const icon = toggle ? toggle.children[0] : null;
  const chevron = toggle ? toggle.children[2] : null;
  return {expected, checkSize, avatar: px('--v3-session-avatar-size'), gap: px('--v3-space-3'),
    section: {left: section.left, right: section.right},
    rows: rowsOf(el),
    toggle: toggle ? {left: toggleBox.left, right: toggleBox.right, expanded: toggle.getAttribute('aria-expanded'),
      labelLeft: label.getBoundingClientRect().left, iconCenter: icon.getBoundingClientRect().left + icon.getBoundingClientRect().width / 2,
      chevronCenter: chevron ? chevron.getBoundingClientRect().left + chevron.getBoundingClientRect().width / 2 : null} : null};
}'''


PADDING_FOCUS = '''el => {
  const row = el.closest('.v3-chronicle-item-row').getBoundingClientRect();
  const box = el.getBoundingClientRect();
  const before = getComputedStyle(el, '::before');
  const rootStyle = getComputedStyle(el.closest('.v3-shell') || document.documentElement);
  const size = parseFloat(rootStyle.getPropertyValue('--v3-space-5'));
  const width = parseFloat(before.outlineWidth) || 0;
  const offset = parseFloat(before.outlineOffset) || 0;
  const cx = box.left + box.width / 2, cy = box.top + box.height / 2;
  return {focusVisible: el.matches(':focus-visible'), outlineStyle: before.outlineStyle,
    outlineWidth: width, outlineOffset: offset,
    row: {left: row.left, right: row.right, top: row.top, bottom: row.bottom},
    ring: {left: cx - size / 2 - offset - width, right: cx + size / 2 + offset + width,
      top: cy - size / 2 - offset - width, bottom: cy + size / 2 + offset + width}};
}'''


def padding_state(page, ctx):
    items = prepare(page, ctx, [PADDING_DOING, PADDING_REPORTED, PADDING_TODO, *PADDING_CONFIRMED])
    items.evaluate("el => el.scrollIntoView({block: 'start'})")
    page.wait_for_timeout(300)
    collapsed = items.evaluate(PADDING_MEASURE)
    page.screenshot(path=str(ctx["out"] / f"card2520-f-items-after-{ctx['width']}-{ctx['theme']}.png"))
    assert collapsed["toggle"] and collapsed["toggle"]["expanded"] == "false", collapsed
    assert collapsed["rows"], collapsed
    expected_inset = collapsed["expected"]
    for value in collapsed["rows"]:
        assert abs(value["leftInset"] - expected_inset) <= 1, (value, expected_inset)
        assert abs(value["rightInset"] - expected_inset) <= 1, (value, expected_inset)
        assert abs(value["leftInset"] - value["rightInset"]) <= 1, value
        assert abs(value["left"] - collapsed["section"]["left"]) <= 1, (value, collapsed["section"])
        assert abs(value["right"] - collapsed["section"]["right"]) <= 1, (value, collapsed["section"])
    grade_lefts = [value["gradeLeft"] for value in collapsed["rows"]]
    assert max(grade_lefts) - min(grade_lefts) <= 1, grade_lefts
    first = collapsed["rows"][0]
    assert abs(collapsed["toggle"]["labelLeft"] - first["titleLeft"]) <= 1, (collapsed["toggle"], first)
    assert abs(collapsed["toggle"]["iconCenter"] - first["gradeCenter"]) <= 1, (collapsed["toggle"], first)
    assert abs(collapsed["toggle"]["chevronCenter"] - first["checkCenter"]) <= 1, (collapsed["toggle"], first)
    todo_check = row(items, 43).locator('.v3-chronicle-item-check [data-slot="checkbox"]')
    page.keyboard.press("Tab")
    todo_check.focus()
    page.wait_for_timeout(60)
    focus = todo_check.evaluate(PADDING_FOCUS)
    assert focus["focusVisible"], focus
    assert focus["outlineStyle"] == "solid" and focus["outlineWidth"] >= 2, focus
    assert focus["ring"]["left"] >= focus["row"]["left"] - 0.5, focus
    assert focus["ring"]["right"] <= focus["row"]["right"] + 0.5, focus
    assert focus["ring"]["top"] >= focus["row"]["top"] - 0.5, focus
    assert focus["ring"]["bottom"] <= focus["row"]["bottom"] + 0.5, focus
    body = next(value["body"] for value in collapsed["rows"] if value["body"])
    assert abs(body["paddingLeft"] - (collapsed["avatar"] + collapsed["gap"])) <= 1, body
    assert body["paddingRight"] == 0, body
    assert body["textLeft"] is not None and abs(body["textLeft"] - first["titleLeft"]) <= 1, (body, first)
    assert abs(body["right"] - first["checkRight"]) <= 1, (body, first)
    items.locator(".v3-card-confirmed-group .v3-folded-toggle").click()
    expect(items.locator(".v3-card-confirmed-group [data-item-id]").first).to_be_visible()
    page.wait_for_timeout(200)
    expanded = items.evaluate(PADDING_MEASURE)
    confirmed = [value for value in expanded["rows"] if value["display"] == "confirmed"]
    assert len(confirmed) == 3, expanded
    confirmed_lefts = grade_lefts + [value["gradeLeft"] for value in confirmed]
    assert max(confirmed_lefts) - min(confirmed_lefts) <= 1, confirmed_lefts
    readonly_seen = False
    for value in confirmed:
        assert abs(value["leftInset"] - expected_inset) <= 1, (value, expected_inset)
        assert abs(value["rightInset"] - expected_inset) <= 1, (value, expected_inset)
        assert value["checkCenter"] is not None and abs(value["checkCenter"] - first["checkCenter"]) <= 1, (value, first)
        readonly_seen = readonly_seen or value["readonly"]
    assert readonly_seen, confirmed
    assert abs(expanded["toggle"]["chevronCenter"] - first["checkCenter"]) <= 1, (expanded["toggle"], first)
    items.locator(".v3-card-confirmed-group .v3-folded-toggle").click()
    expect(items.locator(".v3-card-confirmed-group .v3-folded-toggle")).to_have_attribute("aria-expanded", "false")
    page.wait_for_timeout(200)
    items.evaluate("el => el.scrollIntoView({block: 'start'})")
    page.wait_for_timeout(250)
    viewport = 1000
    seen = {}
    for label, locator in (("doing", row(items, 41)), ("reported", row(items, 42)),
                           ("toggle", items.locator(".v3-card-confirmed-group .v3-folded-toggle")),
                           ("body", row(items, 42).locator(".v3-chronicle-item-body"))):
        box = locator.evaluate(BOX)
        seen[label] = box
        assert box["t"] >= 0 and box["b"] <= viewport, (label, box, viewport)
    border = row(items, 41).evaluate("el => getComputedStyle(el).borderTopColor")
    assert border != "rgba(0, 0, 0, 0)", border
    note(ctx, padding={"expected": expected_inset, "collapsed": collapsed["rows"], "toggle": collapsed["toggle"],
                       "confirmed": confirmed, "focus": focus, "seen": seen, "doing_border": border})
    return page.get_by_test_id("v3-card-workspace")


def scenario(probe):
    process, base = start_vite()
    PID_FILE.parent.mkdir(parents=True, exist_ok=True)
    PID_FILE.write_text(str(process.pid), encoding="utf-8")
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce")
    existing = (
        {"rule": "contrast", "selector": ".v3-card-check-item-row button span", "why": "대상 밖 기존 결함: 확인 항목 행의 보조 문구"},
        {"rule": "contrast", "selector": ".v3-card-detail .v3-task-default-values span", "why": "대상 밖 기존 결함: 실행 설정의 보조 문구"},
        {"rule": "contrast", "selector": ".v3-card-notes .v3-detail-empty", "why": "대상 밖 기존 결함: 노트의 빈 상태 문구"},
        {"rule": "small-target", "selector": '.v3-chronicle-head-meta .v3-postit-status-trigger',
         "why": "대상 밖 기존 결함: 카드 머리 검수 대기 단추 높이 21px"},
        {"rule": "contrast", "selector": "span[class*='w-8'][class*='h-8'][class*='rounded-']",
         "why": "대상 밖 기존 결함: 공용 ProfileAvatar의 장식용 이모지 대체 그림(32px 초상 자리). base 커밋에서도 초상 로드 전 1.77~4.11:1로 측정되는 기존 대비"},
    )
    # The stacked evidence thumbnails overlap on purpose: each later thumbnail is drawn behind and inset.
    intended = ({"rule": "overlap", "selector": ".v3-chronicle-item-stack-tile",
                 "why": "의도한 겹침: 증거 스택 썸네일 셋을 겹쳐 놓은 시안 구조"},)
    floaters = ({"rule": "overlap",
                 "selector": "[data-chronicle-scroll] [data-chapter], [data-chronicle-scroll] [data-chapter] *, "
                             "[data-chronicle-scroll] .v3-card-check-item-row, [data-chronicle-scroll] .v3-card-check-item-row *, "
                             "[data-chronicle-scroll] .v3-card-stream-seam, [data-chronicle-scroll] .v3-card-stream-seam *",
                 "why": "의도한 덮음: 경과 부유 칩은 스크롤 보이는 영역 위에 떠 장과 확인 항목을 덮는다"},)
    outside_sample = (
        {"rule": "control-selectable", "selector": "#components-bubbles *",
         "why": "대상 밖 기존 결함: 채팅 샘플의 앱 먼저 선택 문구"},
        {"rule": "small-target", "selector": "#components-bubbles *, #components-controls *",
         "why": "대상 밖 기존 결함: 말풍선과 설정 샘플 단추 크기"},
        {"rule": "row-mismatch", "selector": "#components-bubbles *, #components-controls *",
         "why": "대상 밖 기존 결함: 말풍선 예약 행과 설정 샘플 정렬"},
        {"rule": "overlap", "selector": "#components-board > :not(:has(.v3-chronicle-samples)) button",
         "why": "대상 밖 기존 결함: 검토 페이지의 기존 카드 작업대 샘플 단추 겹침"},
        {"rule": "contrast", "selector": "#components-board .v3-components-label",
         "why": "대상 밖 기존 결함: 검토 페이지 공용 샘플 설명 문구의 낮은 대비"},
    )
    allowed = COVERED + CARD_DETAIL + existing + intended + floaters
    for name, fn, widths, extra in [
            ("items-wide", wide, [1440], ()),
            ("items-three-panels", three_panels, [1440], CHAT_EDGE),
            ("items-compare", compare, [1440], ()),
            ("items-lightbox", lightbox, [1440], ()),
            ("items-single", single_compare, [1440, 390], ()),
            ("items-viewer", viewer, [1440, 390], ()),
            ("items-revision-rows", revision_rows, [1440, 390], ()),
            ("items-stack-hit", stack_hit, [1440, 390], ()),
            ("items-fix-input", fix_input, [1440], ()),
            ("items-confirm", confirm_check, [1440], ()),
            ("items-padding", padding_state, [1440, 390], ()),
            ("items-components", components_sample, [1440, 390], outside_sample),
            ("14-focus", focus_state, [1440], ()),
            ("15-tab-escape", tab_escape, [1440], ()),
            ("16-long-narrow", narrow, [390], DRAWER),
            ("17-error", image_error, [1440, 390], ()),
            ("18-resize", resize, [1440], ())]:
        probe.state(name, fn, widths=widths, themes=["light", "dark"], allow=allowed + extra)
