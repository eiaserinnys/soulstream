#!/usr/bin/env python3
"""카드 #2520 단위 D: 크로니클 확인 항목 행, 판 비교, 갤러리와 라이트박스 조작 검수."""
from __future__ import annotations

import atexit
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import expect
from card2120_desk_fixtures import LONG_NOW, LONG_TITLE, ago, desk_cards, detail_of
from card2120_desk_page import UNREAD, detail, note, open_task_list, prepare as prepare_desk, settled, task_list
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
    section = detail(page).locator("[data-chronicle-items]")
    expect(section.locator("[data-item-id]").first).to_be_visible()
    page.wait_for_timeout(400)
    return section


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


def layout(items, ctx):
    value = measure(items)
    value.update({
        "rev_text": row(items, 2).locator(".v3-chronicle-item-rev").inner_text(),
        "stack_more": row(items, 2).locator(".v3-chronicle-item-stack-more").inner_text(),
        "no_evidence": row(items, 1).locator(".v3-chronicle-item-noev").inner_text(),
        "caveat": row(items, 2).locator(".v3-chronicle-item-caveat").evaluate(
            "el => ({text: el.textContent, scroll: el.scrollWidth, client: el.clientWidth})"),
        "cells": row(items, 2).evaluate('''el => {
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
    assert value["caveat"]["scroll"] > value["caveat"]["client"] + 1, value
    cells = value["cells"]
    assert cells["gradeRight"] <= cells["mainLeft"] + 1, cells
    assert cells["mainRight"] <= cells["stackLeft"] + 1 and cells["stackRight"] <= cells["checkLeft"] + 1, cells
    assert max(cells["centers"]) - min(cells["centers"]) <= 1, cells
    note(ctx, layout=value)
    return value


def wide(page, ctx):
    items = prepare(page, ctx, [NO_EVIDENCE, REVISIONS])
    row(items, 2).locator(".v3-chronicle-item-title").scroll_into_view_if_needed()
    page.wait_for_timeout(150)
    layout(items, ctx)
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
    title = row(items, 5).locator(".v3-chronicle-item-title")
    title.focus()
    page.keyboard.press("Enter")
    expect(title).to_have_attribute("aria-expanded", "false")
    page.keyboard.press("Enter")
    expect(title).to_have_attribute("aria-expanded", "true")
    note(ctx, tab_steps=6, escape="라이트박스 닫힘", title_enter="접힘과 펼침")


def viewer_compare(page, ctx):
    items = prepare(page, ctx, [REVISIONS])
    tile = gallery_tile(items, 0)
    tile.scroll_into_view_if_needed()
    tile.click()
    dialog = page.get_by_role("dialog")
    expect(dialog).to_be_visible()
    page.wait_for_function('() => Boolean(document.activeElement?.closest(\'[role="dialog"]\'))')
    toggle = dialog.locator(".v3-chronicle-viewer-actions button", has_text="2판 ⇄ 3판 비교")
    expect(toggle).to_have_count(1)
    toggle.click()
    expect(toggle).to_have_attribute("aria-pressed", "true")
    panel = dialog.locator(".chat-image-viewer-panel .v3-chronicle-compare")
    expect(panel).to_be_visible()
    expect(panel).to_contain_text("2판에서 고친 결과입니다.")
    expect(panel).to_contain_text("3판에서 고친 결과입니다.")
    page.screenshot(path=str(ctx["out"] / f"items-viewer-compare-{ctx['width']}-{ctx['theme']}.png"))
    dialog.locator(".v3-chronicle-viewer-actions button", has_text="이 증거에 지시 달기").click()
    expect(page.get_by_role("dialog")).to_have_count(0)
    notice = detail(page).locator(".v3-card-target-notice")
    expect(notice).to_contain_text("대상: 2번")
    focus_after_target = page.evaluate("""() => ({tag: document.activeElement?.tagName,
      label: document.activeElement?.getAttribute('aria-label'), text: document.activeElement?.textContent?.trim().slice(0, 30)})""")
    note(ctx, target_notice=notice.inner_text(), viewer_focus={"opened": "dialog", "after_target_action": focus_after_target})
    return page.get_by_test_id("v3-card-workspace")


def fix_input(page, ctx):
    items = prepare(page, ctx, [NO_EVIDENCE, REVISIONS])
    target = row(items, 2).locator(".v3-card-check-item-target")
    target.scroll_into_view_if_needed()
    target.click()
    notice = detail(page).locator(".v3-card-target-notice")
    expect(notice).to_contain_text("대상: 2번")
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
        {"rule": "contrast", "selector": ".v3-card-target-notice button", "why": "대상 밖 기존 결함: 지시 대상 안내의 해제 단추"},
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
            ("items-viewer-compare", viewer_compare, [1440], ()),
            ("items-fix-input", fix_input, [1440], ()),
            ("items-confirm", confirm_check, [1440], ()),
            ("items-components", components_sample, [1440, 390], outside_sample),
            ("14-focus", focus_state, [1440], ()),
            ("15-tab-escape", tab_escape, [1440], ()),
            ("16-long-narrow", narrow, [390], DRAWER),
            ("17-error", image_error, [1440, 390], ()),
            ("18-resize", resize, [1440], ())]:
        probe.state(name, fn, widths=widths, themes=["light", "dark"], allow=allowed + extra)
