#!/usr/bin/env python3
"""카드 #2120 화면 프로브: PAS 알림 말풍선, 카드 작업대, 대시보드 카드 상세.

python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run scripts/visual-check/card2120_desk_probe.py --out <폴더>
"""
from __future__ import annotations

import atexit
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import expect
from card2120_desk_fixtures import LONG_NOW, LONG_TITLE, ago, desk_card, desk_cards
from card2120_desk_edges import (assert_list_margin, dashboard_bottom, dashboard_width, edge_left_before, edge_left_wider, edge_state,
                                 pas_bottom_detail, pas_bottom_drawer, rail_draft_reveal)
from card2120_desk_ops import (detail_loading, focus_after_press, inline_layers, list_error, list_retry, narrow_dashboard, narrow_detail,
                               narrow_drawer, narrow_list, tab_and_escape, window_resize)
from card2120_desk_page import (UNREAD, assert_desk_columns, detail, drawer, note, notice, open_dashboard, open_from_list, open_from_notice, open_pas,
                                open_task_list, rail, resize, row, settled, task_list, toggle, unread_rows, assert_row_visible)
from settings_i18n import start_vite
from card2120_desk_evidence import assert_evidence_chips, evidence_drag, evidence_end, evidence_focus, evidence_return_focus, evidence_touch, evidence_mouse_drag, evidence_edge_press, evidence_narrow_head, evidence_samples

THEMES = ["light", "dark"]
NOTICE_WIDTHS = [1179, 1180, 1440, 1920]
# 작업대가 열리면 뒤의 PAS 화면과 대시보드는 막(scrim) 밑에 놓인다. 감사는 막 밑의 글과 단추를 겹침과 낮은 대비로 센다.
BEHIND = ".v3-shell > :not(.v3-workspace-scrim):not(:has(.v3-workspace-scrim))"
COVERED = tuple({"rule": rule, "selector": f"{BEHIND}, {BEHIND} *", "why": "의도한 덮음: 작업대 막 밑의 바깥 화면"}
                for rule in ("overlap", "contrast"))
def contrast(why, *selectors):
    return tuple({"rule": "contrast", "selector": f"{item}, {item} *", "why": why} for item in selectors)


TASK_LIST = contrast("대상 밖 기존 결함: 오른쪽 한 줄 목록의 묶음 개수와 카드 번호의 흐린 글자(목록 모양은 바꾸지 않음)",
                     ".v3-persistent-task-group-count", ".v3-card-summary-number-slot")
TASK_SHEET = ({"rule": "overlap", "selector": ".persistent-session-main, .persistent-session-main *",
               "why": "의도한 덮음: 좁은 폭의 작업 목록은 대화창 위를 덮는 판"},)
DRAWER = tuple({"rule": rule, "selector": ".v3-card-workspace-pair > :not(.v3-card-rail-drawer-layer), "
                ".v3-card-workspace-pair > :not(.v3-card-rail-drawer-layer) *", "why": "의도한 덮음: 카드 목록 서랍 밑의 카드 상세"}
               for rule in ("overlap", "contrast"))
CARD_DETAIL = (contrast("대상 밖 기존 결함: 공용 카드 상세 탭의 고르지 않은 탭 글자", ".v3-card-detail-tabs")
    + contrast("대상 밖 기존 결함: 작업 이력 말풍선과 시각의 기존 채팅 색", ".v3-card-timeline > div:not(:has(.pas-rt-notes))")
    + contrast("대상 밖 기존 결함: 확인 항목 번호의 기존 흐린 글자", ".v3-card-check-item-number")
    + contrast("대상 밖 기존 결함: packages/soul-ui 공용 Button 기본 변형(파란 바탕 흰 글)", '.v3-card-decide-row > [data-slot="button"]:first-child'))
FAILED_LIST = ({"rule": "console-error", "selector": "console", "why": "의도한 목록 503 응답의 브라우저 기록"},)
CHAT_EDGE = (contrast("대상 밖 기존 결함: 세션 탭의 공용 세션 행(SessionRunList) 흐린 메타 글자", ".v3-card-session-history")
             + ({"rule": "console-error", "selector": "console",
                 "why": "검수용 가짜 서버에 없는 대화 세션의 부가 조회(PAS 세션 정보, 전달 실패 목록) 응답 500"},))
DRAFT_SETTINGS = contrast("대상 밖 기존 결함: 드래프트 상세 실행 설정 줄의 장식용 사람 이모지(aria-hidden, CardExecutionSettings)",
                          ".v3-card-detail .v3-emoji, [data-testid='card-detail'] .v3-emoji")
DIMMED_ARCHIVE = contrast("대상 밖 기존 결함: 보관 행의 흐린 노드와 모델 칩", ".v3-card-rail-row[data-dimmed] .v3-card-rail-chips")
FOLDED_PROGRESS = ({"rule": "clipped-text", "selector": ".pas-rt-progress-preview",
                    "why": "의도한 접힘: 경과 본문은 세 줄 높이로 감추고 더 보기로 전문을 연다"},)
CODE_HIGHLIGHT = contrast("대상 밖 기존 결함: packages/soul-ui globals.css의 공용 코드 블록 강조 색(채팅 MarkdownContent와 같은 팔레트)",
                          '.pas-rt-progress-entry pre[data-slot="codeblock-copy-content"] [class*="hljs-"]')



def stop(process):
    process.terminate()
    process.wait(timeout=20)


def assert_notice(page, ctx, text):
    if ctx["width"] < 1180:
        expect(notice(page)).to_have_count(0)
        note(ctx, notice="없음")
        return
    expect(notice(page)).to_contain_text(text)
    page.wait_for_timeout(300)
    box = notice(page).bounding_box()
    main = page.locator(".persistent-session-main").bounding_box()
    header = page.locator(".persistent-session-header").bounding_box()
    assert box["x"] >= 0 and box["x"] + box["width"] <= main["x"], (box, main)
    assert box["y"] >= header["y"] + header["height"], (box, header)
    note(ctx, notice=box, main=main, gap=main["x"] - box["x"] - box["width"])


def notice_unread(page, ctx):
    open_pas(page, ctx)
    assert_notice(page, ctx, "새 변경 3건")


def notice_seen(page, ctx):
    open_pas(page, ctx, unread=())
    assert_notice(page, ctx, "새 변경 없음")


def notice_empty(page, ctx):
    open_pas(page, ctx, cards=[])
    assert_notice(page, ctx, "작업대에 카드가 없습니다.")
    if ctx["width"] >= 1180:
        expect(notice(page)).to_be_disabled()


def notice_worst(page, ctx):
    open_pas(page, ctx, cards=desk_cards(LONG_TITLE, LONG_NOW))
    assert_notice(page, ctx, "새 변경 3건")
    lines = notice(page).evaluate("""element => ['.persistent-card-notice-title', '.persistent-card-notice-change'].map(name => {
      const text = element.querySelector(name);
      return {rows: Math.round(text.clientHeight / parseFloat(getComputedStyle(text).lineHeight)), width: text.clientWidth,
        inside: text.getBoundingClientRect().bottom <= element.getBoundingClientRect().bottom};
    })""")
    assert [line["rows"] for line in lines] == [1, 2] and all(line["inside"] and line["width"] > 200 for line in lines), lines


def tasklist_dots(page, ctx):
    open_pas(page, ctx)
    open_task_list(page)
    expect(task_list(page).locator(".v3-card-unread-dot")).to_have_count(3)
    assert unread_rows(task_list(page)) == sorted(UNREAD)
    heights = task_list(page).locator("[data-card-id]").evaluate_all("rows => rows.map(row => row.getBoundingClientRect().height)")
    assert max(heights) <= 44, heights
    if ctx["width"] >= 1180:
        main = page.locator(".persistent-session-main").bounding_box()
        assert main["x"] + main["width"] <= task_list(page).bounding_box()["x"], main


def desk_from_notice(page, ctx):
    open_pas(page, ctx, width=1440)
    open_task_list(page)
    assert unread_rows(task_list(page)) == sorted(UNREAD)
    open_from_notice(page)
    resize(page, ctx["width"])
    settled(page)
    expect(detail(page).get_by_role("heading", level=1)).to_contain_text("대시보드 검색 결과에 카드 번호 표시")
    expect(detail(page).get_by_test_id("card-now-panel")).to_have_count(0)
    if ctx["width"] < 820:
        expect(rail(page)).to_have_count(0)
        expect(toggle(page).locator(".v3-card-unread-dot")).to_be_visible()
        toggle(page).click()
        expect(drawer(page)).to_be_visible()
    expect(row(page, "desk-2111")).to_have_attribute("aria-current", "true")
    assert unread_rows(rail(page)) == sorted(UNREAD)
    current = row(page, "desk-2111")
    for text in ("#2111", "실행 중", "검색 응답에 번호를 싣고 목록 행을 고치고 있습니다", "silent-manari-ts"):
        expect(current).to_contain_text(text)
    current.evaluate("""async element => {
      const selectors = ['.v3-card-rail-avatar', '.v3-card-rail-heading'];
      const measure = () => selectors.flatMap(selector => {
        const r = element.querySelector(selector).getBoundingClientRect();
        return [r.x, r.y, r.width, r.height];
      });
      let previous = null, stable = 0;
      const deadline = performance.now() + 5000;
      while (performance.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 50));
        const current = measure();
        stable = previous && current.every((value, index) => Math.abs(value - previous[index]) < 0.1) ? stable + 1 : 0;
        if (stable >= 3) return;
        previous = current;
      }
      throw new Error('카드 목록 행 좌표가 안정되지 않았습니다');
    }""")
    parts = [current.locator(name).bounding_box() for name in
             (".v3-card-rail-avatar", ".v3-card-rail-heading", ".v3-card-rail-now", ".v3-card-rail-chips")]
    assert parts[0]["x"] + parts[0]["width"] <= parts[1]["x"], parts
    assert parts[1]["y"] + parts[1]["height"] <= parts[2]["y"] + 0.5 and parts[2]["y"] + parts[2]["height"] <= parts[3]["y"] + 0.5, parts
    page.wait_for_timeout(200)
    if ctx["width"] >= 820:
        assert_desk_columns(page, ctx)


def desk_from_list(page, ctx):
    open_pas(page, ctx)
    open_from_list(page, "desk-2120")
    expect(row(page, "desk-2120")).to_have_attribute("aria-current", "true")
    assert_desk_columns(page, ctx)


def dashboard_detail(page, ctx):
    open_dashboard(page, ctx, desk_cards())


def decide_review(page, ctx):
    open_dashboard(page, ctx, desk_cards())
    bar = detail(page).get_by_test_id("card-decide-bar")
    values = bar.evaluate("""element => {
      const rect = node => { const r = node.getBoundingClientRect(); return {left:r.left, right:r.right}; };
      const buttons = [...element.querySelectorAll('button')];
      return {bar:rect(element), buttons:buttons.map(button => ({text:button.textContent.trim(), ...rect(button)})),
        dividers:element.querySelectorAll('.v3-card-decide-divider').length};
    }""")
    buttons = {button["text"]: button for button in values["buttons"]}
    assert buttons["지시 적기"]["left"] < buttons["보류"]["left"] < buttons["완료"]["left"], values
    assert abs(values["bar"]["right"] - buttons["완료"]["right"]) <= 2 and values["dividers"] == 0, values
    assert all(button["left"] >= values["bar"]["left"] - 1 and button["right"] <= values["bar"]["right"] + 1 for button in values["buttons"]), values
    note(ctx, **values)


def progress_markdown(page, ctx, expanded):
    open_pas(page, ctx)
    at = ago(1)
    milestone = {"id": "markdown-progress", "text": "작업 이력을 확인합니다", "turn": "agent", "ask": None, "at": at}
    text = ("**굵은 진행 요약**과 `검증 명령`을 확인했습니다.\n\n"
            "- 첫 번째 작업을 완료했습니다.\n- 두 번째 작업의 화면을 확인했습니다.\n\n"
            "[작업 기록](https://example.com/progress)을 확인합니다.\n\n"
            "```ts\nconst result = '완료';\nconsole.log(result);\n```")
    progress = {"cardId": "desk-2120", "sessionIds": ["desk-session-2120"], "bundles": [{"milestone": milestone,
        "entries": [{"sessionId": "desk-session-2120", "eventId": 1, "startedAt": at, "at": at, "text": text, "truncated": False}]}]}
    page.route("**/api/cards/desk-2120/progress", lambda route: route.fulfill(json=progress))
    open_from_list(page, "desk-2120")
    entry = detail(page).locator(".pas-rt-progress-entry").first
    expect(entry).to_be_visible()
    preview = entry.locator('[data-slot="chat-body"]')
    expect(preview.locator("strong")).to_contain_text("굵은 진행 요약")
    expect(preview.locator("li")).to_have_count(2)
    link = preview.get_by_role("link", name="작업 기록")
    expect(link).to_have_attribute("href", "https://example.com/progress")
    expect(link).to_have_attribute("target", "_blank")
    expect(link).to_have_attribute("rel", "noopener noreferrer")
    expect(preview.locator("code")).to_have_count(2)
    button = entry.get_by_role("button", name="더 보기", exact=True)
    expect(button).to_be_visible()
    bounds = preview.evaluate("""element => {
      const style = getComputedStyle(element);
      const comment = [...document.querySelectorAll('.v3-card-timeline [data-slot="chat-body"]')]
        .find(node => !node.closest('.pas-rt-progress-entry'));
      const other = getComputedStyle(comment);
      return {height:element.clientHeight, total:element.scrollHeight, line:parseFloat(style.lineHeight),
        font:style.fontSize, commentFont:other.fontSize, commentLine:parseFloat(other.lineHeight),
        overflow:style.overflow, list:getComputedStyle(element.querySelector('li')).display};
    }""")
    assert bounds["total"] > bounds["height"] and bounds["height"] <= bounds["line"] * 3 + 1 and bounds["overflow"] == "hidden" and bounds["list"] == "list-item", bounds
    assert bounds["font"] == bounds["commentFont"] and bounds["line"] == bounds["commentLine"], bounds
    revealed = None
    if expanded:
        button.click()
        expect(entry.get_by_role("button", name="접기", exact=True)).to_be_visible()
        opened = preview.evaluate("""element => ({height:element.clientHeight, total:element.scrollHeight,
          maxHeight:getComputedStyle(element).maxHeight, overflow:getComputedStyle(element).overflow})""")
        assert opened["maxHeight"] == "none" and opened["overflow"] == "visible", opened
        expect(preview.locator("pre")).to_be_visible()
        revealed = detail(page).evaluate("""element => {
          const scroll = element.querySelector('.v3-card-panel-scroll');
          scroll.scrollTop = scroll.scrollHeight;
          const strip = element.querySelector('[data-testid="card-evidence-strip"]');
          const bar = element.querySelector('[data-testid="card-decide-bar"]');
          return {insideScroll: scroll.contains(strip), stripBottom: strip.getBoundingClientRect().bottom,
            barTop: bar.getBoundingClientRect().top, fixButtons: [...strip.querySelectorAll('button')].filter(button => button.textContent.trim() === '고칠 점 남기기').length};
        }""")
        assert not revealed["insideScroll"] and revealed["stripBottom"] <= revealed["barTop"] + 1 and revealed["fixButtons"] == 0, revealed
    entry.scroll_into_view_if_needed()
    note(ctx, folded=bounds, expanded=expanded, revealed_at_bottom=revealed)


def progress_collapsed(page, ctx):
    progress_markdown(page, ctx, False)


def progress_expanded(page, ctx):
    progress_markdown(page, ctx, True)


def long_selected(page, ctx):
    cards = [desk_card(3000 + i, "running", i + 1, f"긴 목록 확인 카드 {i + 1}", "진행 상황을 확인하고 있습니다") for i in range(36)]
    open_pas(page, ctx, cards=cards)
    open_from_list(page, "desk-3035")
    expect(row(page, "desk-3035")).to_have_attribute("aria-current", "true")
    assert_row_visible(page, "desk-3035")
    assert_list_margin(page, ctx, "desk-3035")


def edge_scene(page, ctx, edge, action):
    open_pas(page, ctx)
    open_from_list(page, "desk-2120")
    handle = page.get_by_test_id("v3-card-workspace-left-divider" if edge == "left" else "v3-card-rail-resizer")
    box = handle.bounding_box()
    x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    page.mouse.move(x, y)
    if action in ("dragging", "expanded"):
        page.mouse.down()
        page.mouse.move(x + (40 if edge == "rail" else -40), y, steps=4)
        if action == "expanded":
            page.mouse.up()
            page.mouse.move(10, 10)
    else:
        page.wait_for_timeout(200)
    style = handle.evaluate("""element => ({ width: element.getBoundingClientRect().width, cursor: getComputedStyle(element).cursor,
      background: getComputedStyle(element).backgroundColor, line: getComputedStyle(element, '::after').width,
      opacity: getComputedStyle(element, '::after').opacity })""")
    assert style["width"] == 8 and style["cursor"] == "col-resize" and style["background"] == "rgba(0, 0, 0, 0)" and style["line"] == "2px", style
    if action != "expanded":
        assert style["opacity"] == "1", style
    if action == "dragging":
        assert page.evaluate("() => document.body.style.cursor") == "col-resize"
    note(ctx, handle=style, rail=rail(page).bounding_box(), detail=detail(page).bounding_box())


def edge_left_hover(page, ctx):
    edge_scene(page, ctx, "left", "hover")


def edge_rail_hover(page, ctx):
    edge_scene(page, ctx, "rail", "hover")


def edge_dragging(page, ctx):
    edge_scene(page, ctx, "rail", "dragging")


def edge_expanded(page, ctx):
    edge_scene(page, ctx, "rail", "expanded")


def evidence_scene(page, ctx, state):
    cards = desk_cards()
    if state == "empty":
        cards[0] = {**cards[0], "items": []}
    open_dashboard(page, ctx, cards)
    strip = detail(page).get_by_test_id("card-evidence-strip")
    if state == "empty":
        expect(strip).to_have_count(0)
        return
    bar = detail(page).get_by_test_id("card-decide-bar")
    expect(strip).to_contain_text("증거 10건")
    assert strip.evaluate("node => !node.closest('.v3-card-panel-scroll') && node.nextElementSibling.matches('[data-testid=card-decide-bar]')")
    expect(strip.get_by_role("button", name="고칠 점 남기기")).to_have_count(0)
    if state in ("desktop-folded",):
        strip.get_by_role("button", name="접기", exact=True).click()
    if state in ("mobile-expanded", "video", "hover", "focus") and ctx["width"] <= 760:
        strip.get_by_role("button", name="펼치기", exact=True).click()
    if state in ("desktop-folded", "mobile-folded"):
        expect(strip.get_by_role("button", name="펼치기", exact=True)).to_be_visible()
        expect(strip.locator('[data-evidence-stack] img')).to_have_count(3)
    if state in ("mobile-expanded", "poster-failure"):
        scroll = strip.locator('.v3-card-evidence-scroll')
        scroll.evaluate("element => element.scrollLeft = element.scrollWidth")
        page.wait_for_timeout(200)
        expect(strip.locator('[data-fade-left]')).to_be_visible()
        assert_evidence_chips(strip, bar, ctx)
    if state == "composer":
        bar.get_by_role("button", name="지시 적기", exact=True).click()
        expect(detail(page).locator("textarea")).to_be_visible()
        assert strip.evaluate("node => node.nextElementSibling.matches('.v3-card-comment-dock')")
    if state == "poster-failure":
        expect(strip.locator('a[title="포스터 실패.mp4"]')).to_have_count(1)
    if state in ("video", "hover", "focus"):
        video = strip.get_by_role("button", name="영상 하나.mp4", exact=True)
        video.scroll_into_view_if_needed()
        if state == "video":
            video.click()
            expect(page.get_by_role("dialog").locator("video")).to_be_visible()
            player = page.get_by_role("dialog").locator("video")
            assert player.evaluate("node => node.currentSrc.includes('영상') || node.currentSrc.includes('%EC%98%81')")
            player.evaluate("node => node.play()")
            page.wait_for_function("() => document.querySelector('video')?.currentTime > 0")
        elif state == "hover":
            video.hover()
        else:
            video.focus()
            expect(video).to_be_focused()
    note(ctx, strip=strip.bounding_box(), bar=bar.bounding_box() if bar.count() else None)


def evidence_state(state):
    return lambda page, ctx: evidence_scene(page, ctx, state)


def scenario(probe):
    process, base = start_vite()
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce")

    def state(name, fn, widths, allow=()):
        probe.state(name, fn, widths=widths, themes=THEMES, allow=allow)

    for name, width in (("desktop-expanded",1440),("desktop-folded",1440),("mobile-folded",390),
                        ("mobile-expanded",390),("empty",1440),("composer",1440),("poster-failure",1440),
                        ("video",1440),("hover",1440),("focus",1440)):
        viewer = contrast("대상 밖 기존 결함: 공용 첨부 뷰어의 파일 정보와 페이지 수 글자", ".chat-image-viewer-metadata", ".chat-image-viewer-count") if name == "video" else ()
        state(f"evidence-{name}", evidence_state(name), [width], COVERED + CARD_DETAIL + viewer)

    samples_allow = ({"rule":"contrast", "selector":'*:not([data-testid="card-evidence-strip"]):not([data-testid="card-evidence-strip"] *)', "why":"대상 밖 기존 결함: 검토 페이지의 다른 견본 대비"},
                     {"rule":"console-error", "selector":"console", "why":"검토 페이지 가짜 서버 부가 조회"})
    state("evidence-samples", evidence_samples, [1440, 390], samples_allow)
    state("evidence-desktop-end", lambda page, ctx: evidence_end(page, ctx), [1440], COVERED + CARD_DETAIL)
    state("evidence-many-chips", lambda page, ctx: evidence_end(page, ctx, True), [1440], COVERED + CARD_DETAIL)
    state("evidence-scrollbar-drag", evidence_drag, [1440], COVERED + CARD_DETAIL)
    state("evidence-thumb-focus", lambda page, ctx: evidence_focus(page, ctx, "thumb"), [1440], COVERED + CARD_DETAIL)
    state("evidence-chip-focus", lambda page, ctx: evidence_focus(page, ctx, "chip"), [1440], COVERED + CARD_DETAIL)
    state("evidence-return-focus", evidence_return_focus, [1440], COVERED + CARD_DETAIL)
    state("evidence-touch", evidence_touch, [390], COVERED + CARD_DETAIL)
    for side in ("right", "left"):
        state(f"evidence-edge-{side}", lambda page, ctx, side=side: evidence_edge_press(page, ctx, side), [1440], COVERED + CARD_DETAIL)
    state("evidence-edge-chip", lambda page, ctx: evidence_edge_press(page, ctx, "right", "chip"), [1440], COVERED + CARD_DETAIL + contrast("의도한 페이드: 스크롤 끝에 걸친 칩", ".v3-card-evidence-chips a"))
    state("evidence-edge-still", lambda page, ctx: evidence_edge_press(page, ctx, "right", still=True), [1440], COVERED + CARD_DETAIL + contrast("대상 밖 기존 결함: 공용 첨부 뷰어", ".chat-image-viewer-metadata", ".chat-image-viewer-count"))
    for count in (10, 17):
        state(f"evidence-head-{count}", lambda page, ctx, count=count: evidence_narrow_head(page, ctx, count), [360, 383, 384, 390], COVERED + CARD_DETAIL)
    state("evidence-mouse-dragging", lambda page, ctx: evidence_mouse_drag(page, ctx, False), [1440], COVERED + CARD_DETAIL)
    state("evidence-mouse-drag", lambda page, ctx: evidence_mouse_drag(page, ctx, True), [1440], COVERED + CARD_DETAIL +
          contrast("대상 밖 기존 결함: 공용 첨부 뷰어의 파일 정보와 페이지 수 글자", ".chat-image-viewer-metadata", ".chat-image-viewer-count"))

    state("notice-unread", notice_unread, NOTICE_WIDTHS)
    state("notice-seen", notice_seen, NOTICE_WIDTHS)
    state("notice-empty", notice_empty, NOTICE_WIDTHS)
    state("notice-worst", notice_worst, [1180])
    state("tasklist-dots", tasklist_dots, [1440], TASK_LIST)
    state("tasklist-dots-sheet", tasklist_dots, [390], TASK_LIST + TASK_SHEET)
    state("desk-from-notice", desk_from_notice, [1440, 1100, 1024, 960, 900, 820], COVERED + CARD_DETAIL)
    state("desk-from-list", desk_from_list, [820, 1024], COVERED + CARD_DETAIL)
    state("desk-from-notice-drawer", desk_from_notice, [390], COVERED + DRAWER + CARD_DETAIL)
    state("edge-left-hover", edge_left_hover, [1440], COVERED + CARD_DETAIL)
    state("edge-rail-hover", edge_rail_hover, [1440], COVERED + CARD_DETAIL)
    state("edge-dragging", edge_dragging, [1440], COVERED + CARD_DETAIL)
    state("edge-expanded", edge_expanded, [1440], COVERED + CARD_DETAIL)
    state("dashboard-detail", dashboard_detail, [1440, 390], COVERED + CARD_DETAIL)
    state("decide-review", decide_review, [1440, 390], COVERED + CARD_DETAIL)
    state("progress-collapsed", progress_collapsed, [1440, 390], COVERED + CARD_DETAIL + FOLDED_PROGRESS)
    state("progress-expanded", progress_expanded, [1440, 390], COVERED + CARD_DETAIL + CODE_HIGHLIGHT)
    state("long-selected", long_selected, [1440], COVERED + CARD_DETAIL)
    state("op14-focus", focus_after_press, [1440], TASK_LIST)
    state("op15-tab-esc", tab_and_escape, [1440])
    state("op15-tab-esc-drawer", tab_and_escape, [390], TASK_LIST + TASK_SHEET)
    state("op15-layers", inline_layers, [1440], COVERED + CARD_DETAIL)
    state("op16-tasklist", narrow_list, [360], TASK_LIST + TASK_SHEET)
    state("op16-drawer", narrow_drawer, [360], COVERED + DRAWER)
    state("op16-detail", narrow_detail, [360], COVERED + CARD_DETAIL)
    state("op16-dashboard", narrow_dashboard, [360], COVERED + CARD_DETAIL)
    state("op17-list-error", list_error, [1440], COVERED + CARD_DETAIL + FAILED_LIST)
    state("op17-list-error-drawer", list_error, [390], COVERED + DRAWER + CARD_DETAIL + FAILED_LIST)
    state("op17-list-retry", list_retry, [1440], COVERED + CARD_DETAIL + FAILED_LIST + DIMMED_ARCHIVE)
    state("op17-list-retry-drawer", list_retry, [390], COVERED + DRAWER + CARD_DETAIL + FAILED_LIST + DIMMED_ARCHIVE)
    state("op18-resize", window_resize, [1440], COVERED + CARD_DETAIL)
    state("pas-bottom-detail", pas_bottom_detail, [360, 390], COVERED + CARD_DETAIL)
    state("pas-bottom-drawer", pas_bottom_drawer, [360, 390], COVERED + DRAWER + CARD_DETAIL)
    state("dashboard-bottom", dashboard_bottom, [390], COVERED + CARD_DETAIL)
    state("dashboard-width", dashboard_width, [1440, 1024, 900], COVERED + CARD_DETAIL)
    state("edge-left-before", edge_left_before, [1440], COVERED + CARD_DETAIL)
    state("edge-left-wider", edge_left_wider, [1440], COVERED + CARD_DETAIL)
    for edge in ("left", "rail", "chat"):
        for action in ("hover", "dragging", "focus"):
            state(f"edge-line-{edge}-{action}", edge_state(edge, action), [1440], COVERED + CARD_DETAIL + (CHAT_EDGE if edge == "chat" else ()))
    state("rail-draft-reveal", rail_draft_reveal, [1440], COVERED + CARD_DETAIL + DRAFT_SETTINGS)
    state("detail-loading", detail_loading, [1440, 390], COVERED + CARD_DETAIL)
