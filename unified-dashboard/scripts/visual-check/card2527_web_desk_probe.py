#!/usr/bin/env python3
"""카드 #2527 검색대(웹) 시각 검수.

python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
    unified-dashboard/scripts/visual-check/card2527_web_desk_probe.py --out <폴더>

검수 창(/dialogues?sample=search)의 모의 API가 검색 결과 표본을 돌려준다.
searchDeskState=empty|error|loading|source-error 로 빈 결과, 실패, 로딩, 원문 실패를 만든다.
"""
from __future__ import annotations

import atexit
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts" / "visual-check"))
from playwright.sync_api import expect
from settings_i18n import start_vite

PID_FILE = Path(__file__).resolve().parents[3] / ".local/tmp/card2527-web-desk-vite.pid"
PLACEHOLDER = "세션과 대화 검색"
LONG_TITLE = "세션 행 기본 제목이 아주 길어져도 좁은 화면에서 말줄임으로 처리되는지 확인하는 검수용 제목"
ALLOW = (
    {"rule": "contrast",
     "selector": ".search-desk-preview-actions button[data-slot=button][class*='from-accent-blue']",
     "why": "공용 Button 기본 변형의 기존 대비"},
    {"rule": "contrast",
     "selector": ".search-desk-filter-actions button[data-slot=button][class*='from-accent-blue']",
     "why": "공용 Button 기본 변형의 기존 대비"},
)
FILTER_OVERLAY = (
    {"rule": "overlap", "selector": "[data-slot=dialog-popup] *",
     "why": "검색 필터 팝오버가 뒤의 검색 창 내용을 덮는 것은 의도한 겹침"},
    {"rule": "contrast", "selector": ".search-desk-scopes > button",
     "why": "필터 팝오버가 덮은 스코프 탭의 픽셀"},
)


def stop(process):
    process.terminate()
    process.wait(timeout=20)
    PID_FILE.unlink(missing_ok=True)


def open_desk(page, ctx, state="normal"):
    query = "/dialogues?sample=search" + ("" if state == "normal" else f"&searchDeskState={state}")
    page.goto(f"{ctx['base_url']}{query}", wait_until="domcontentloaded", timeout=120000)
    dialog = page.get_by_role("dialog", name="세션 검색")
    expect(dialog).to_be_visible(timeout=120000)
    return dialog


def search(dialog, query="세션"):
    dialog.get_by_placeholder(PLACEHOLDER).fill(query)
    expect(dialog.locator("[data-search-row-index]").first).to_be_visible(timeout=30000)


def input_state(dialog):
    return dialog.get_by_placeholder(PLACEHOLDER).evaluate(
        "el => ({value: el.value, start: el.selectionStart, end: el.selectionEnd})")


def assert_no_id(dialog):
    assert "search-sample" not in dialog.inner_text()


def no_overflow(dialog):
    values = dialog.evaluate("el => ({scroll: el.scrollWidth, client: el.clientWidth})")
    assert values["scroll"] <= values["client"] + 1, values
    rows = dialog.locator("[data-search-row-index]").evaluate_all(
        "els => els.map(el => ({scroll: el.scrollWidth, client: el.clientWidth}))")
    assert all(row["scroll"] <= row["client"] + 1 for row in rows), rows


def empty(page, ctx):
    dialog = open_desk(page, ctx)
    expect(dialog.locator("[data-search-recent-query]")).to_have_count(3)
    expect(dialog.locator("[data-search-recent-session]")).to_have_count(3)
    expect(dialog.get_by_text("최근 검색", exact=True)).to_be_visible()
    expect(dialog.get_by_text("최근 세션", exact=True)).to_be_visible()
    chip = dialog.locator("[data-search-current-folder]")
    expect(chip).to_be_visible()
    expect(chip).to_contain_text("검수 폴더")
    return dialog


def results(page, ctx):
    dialog = open_desk(page, ctx)
    search(dialog)
    expect(dialog.locator("[data-search-row-index]")).to_have_count(3)
    first = dialog.locator('[data-search-row-index="0"]')
    expect(first).to_contain_text("제목 없음")
    expect(first).to_contain_text("검토 필요")
    expect(first.locator(".search-desk-source-icon")).to_have_count(1)
    expect(first.locator("time")).to_be_visible()
    first.click()
    expect(dialog.locator("[data-search-preview-title]")).to_have_text("제목 없음")
    expect(dialog.locator("[data-search-preview-card]")).to_have_text("검색대 적용")
    expect(dialog.locator("[data-search-preview-match]").first).to_contain_text("응답")
    assert_no_id(dialog)
    return dialog


def matches_expanded(page, ctx):
    dialog = open_desk(page, ctx)
    search(dialog)
    first = dialog.locator('[data-search-row-index="0"]')
    first.get_by_role("button", name="+2").click()
    expect(first.locator("[data-search-match]")).to_have_count(2)
    expect(first).to_contain_text("사고 일치")
    expect(first).to_contain_text("사고 기록")
    expect(first).to_contain_text("도구 기록")
    expect(first).not_to_contain_text("thinking")
    return dialog


def filters(page, ctx):
    dialog = open_desk(page, ctx)
    dialog.get_by_role("button", name="검색 필터", exact=True).click()
    box = page.get_by_role("checkbox", name="사고 기록")
    expect(box).to_be_visible()
    box.check()
    expect(dialog.get_by_role("button", name="검색 필터, 활성 1개")).to_be_visible()
    expect(dialog.locator("[data-search-active-filters]")).to_contain_text("사고 기록")
    expect(dialog.locator("[data-search-retention-notice]")).to_be_visible(timeout=30000)
    return None


def filters_escape(page, ctx):
    dialog = open_desk(page, ctx)
    dialog.get_by_role("button", name="검색 필터", exact=True).click()
    box = page.get_by_role("checkbox", name="사고 기록")
    expect(box).to_be_visible()
    box.check()
    page.keyboard.press("Escape")
    expect(page.get_by_role("checkbox", name="사고 기록")).to_have_count(0)
    expect(dialog.get_by_role("button", name="검색 필터, 활성 1개")).to_be_focused()
    return dialog


def no_results(page, ctx):
    dialog = open_desk(page, ctx, "empty")
    dialog.get_by_placeholder(PLACEHOLDER).fill("없는말")
    expect(dialog.get_by_text("검색 결과가 없습니다")).to_be_visible(timeout=30000)
    return dialog


def loading(page, ctx):
    dialog = open_desk(page, ctx, "loading")
    dialog.get_by_placeholder(PLACEHOLDER).fill("세션")
    expect(dialog.get_by_text("검색 중...")).to_be_visible(timeout=30000)
    return dialog


def search_error(page, ctx):
    dialog = open_desk(page, ctx, "error")
    dialog.get_by_placeholder(PLACEHOLDER).fill("세션")
    expect(dialog.get_by_role("alert")).to_contain_text("다시 검색해 주세요", timeout=30000)
    return dialog


def source(page, ctx):
    dialog = open_desk(page, ctx)
    search(dialog)
    dialog.locator('[data-search-row-index="0"]').click()
    dialog.get_by_role("button", name="원문 보기", exact=True).click()
    expect(dialog.locator("[data-search-source]")).to_contain_text("검색대 원문 보기 표본", timeout=30000)
    expect(dialog.locator("[data-search-source] mark").first).to_be_visible()
    return dialog


def source_error(page, ctx):
    dialog = open_desk(page, ctx, "source-error")
    search(dialog)
    dialog.locator('[data-search-row-index="0"]').click()
    dialog.get_by_role("button", name="원문 보기", exact=True).click()
    expect(dialog.locator("[data-search-source]").get_by_role("alert")).to_contain_text("원문을 불러오지 못했습니다")
    return dialog


def narrow(page, ctx):
    dialog = open_desk(page, ctx)
    search(dialog)
    expect(dialog.locator("[data-search-row-index]")).to_have_count(3)
    expect(dialog.locator("[data-search-preview-title]")).to_have_count(0)
    expect(dialog.locator('[data-testid="search-desk-resizer"]')).to_have_count(0)
    no_overflow(dialog)
    return dialog


def focus_14(page, ctx):
    dialog = open_desk(page, ctx)
    box = dialog.get_by_placeholder(PLACEHOLDER)
    expect(box).to_be_focused()
    assert input_state(dialog) == {"value": "", "start": 0, "end": 0}, input_state(dialog)
    search(dialog)
    page.keyboard.press("Escape")
    expect(dialog).to_have_count(0)
    page.get_by_role("button", name="다시 열기").click()
    dialog = page.get_by_role("dialog", name="세션 검색")
    expect(dialog).to_be_visible()
    box = dialog.get_by_placeholder(PLACEHOLDER)
    expect(box).to_be_focused()
    assert input_state(dialog) == {"value": "세션", "start": 0, "end": 2}, input_state(dialog)
    expect(dialog.locator("[data-search-row-index]")).to_have_count(3)
    return dialog


def tab_escape_15(page, ctx):
    dialog = open_desk(page, ctx)
    page.wait_for_timeout(300)
    seen = []
    for _ in range(8):
        page.keyboard.press("Tab")
        seen.append(page.evaluate("""() => {
          const el = document.activeElement;
          return {tag: el?.tagName, name: el?.getAttribute('aria-label') || (el?.textContent || '').trim().slice(0, 30),
                  inside: Boolean(el?.closest('[data-slot=dialog-popup]')), visible: Boolean(el?.getBoundingClientRect().width)};
        }"""))
    assert all(item["inside"] and item["visible"] for item in seen), seen
    page.keyboard.press("Escape")
    expect(dialog).to_have_count(0)
    page.get_by_role("button", name="다시 열기").click()
    dialog = page.get_by_role("dialog", name="세션 검색")
    expect(dialog).to_be_visible()
    return dialog


def narrow_long_16(page, ctx):
    dialog = open_desk(page, ctx)
    search(dialog)
    expect(dialog.locator('[data-search-row-index="1"]')).to_contain_text(LONG_TITLE)
    no_overflow(dialog)
    return dialog


def resize_18(page, ctx):
    dialog = open_desk(page, ctx)
    search(dialog)
    dialog.locator('[data-search-row-index="1"]').click()
    expect(dialog.locator("[data-search-preview-title]")).to_have_text(LONG_TITLE)
    page.set_viewport_size({"width": 390, "height": 1000})
    expect(dialog.locator("[data-search-preview-title]")).to_have_count(0)
    assert input_state(dialog)["value"] == "세션", input_state(dialog)
    expect(dialog.locator("[data-search-row-index]")).to_have_count(3)
    page.set_viewport_size({"width": 1440, "height": 1000})
    expect(dialog.locator("[data-search-preview-title]")).to_have_text(LONG_TITLE)
    return dialog


def scenario(probe):
    process, base = start_vite()
    PID_FILE.parent.mkdir(parents=True, exist_ok=True)
    PID_FILE.write_text(str(process.pid), encoding="utf-8")
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce")
    probe.before_page(lambda context, ctx: (
        context.add_init_script("localStorage.setItem('soul-language', 'ko')"),
        context.route("**/sw.js", lambda route: route.fulfill(
            body="", content_type="application/javascript")),
        context.route("**/api/**", lambda route: route.fulfill(json={})),
        context.route("**/api/health", lambda route: route.fulfill(
            json={"healthy": True, "ready": True, "draining": False, "build_id": "dev"})),
        context.route("**/api/auth/config", lambda route: route.fulfill(
            json={"authEnabled": True, "devModeEnabled": False})),
        context.route("**/api/auth/status", lambda route: route.fulfill(
            json={"authenticated": True, "user": {"email": "qa@example.test", "name": "QA", "isAdmin": True}})),
    ))
    probe.state("empty", empty, widths=[1440], themes=["light", "dark"], allow=ALLOW)
    probe.state("results", results, widths=[1440], themes=["light", "dark"], allow=ALLOW)
    probe.state("matches-expanded", matches_expanded, widths=[1440], themes=["light"], allow=ALLOW)
    probe.state("filters", filters, widths=[1440], themes=["light", "dark"], allow=ALLOW + FILTER_OVERLAY)
    probe.state("filters-escape", filters_escape, widths=[1440], themes=["light"], allow=ALLOW)
    probe.state("no-results", no_results, widths=[1440], themes=["light"], allow=ALLOW)
    probe.state("loading", loading, widths=[1440], themes=["light"], allow=ALLOW)
    probe.state("14-focus", focus_14, widths=[1440], themes=["light"], allow=ALLOW)
    probe.state("15-tab-escape", tab_escape_15, widths=[1440], themes=["light"], allow=ALLOW)
    probe.state("16-narrow-long", narrow_long_16, widths=[390], themes=["light", "dark"], allow=ALLOW)
    probe.state("17-error", search_error, widths=[1440, 390], themes=["light"], allow=ALLOW)
    probe.state("source", source, widths=[1440], themes=["light"], allow=ALLOW)
    probe.state("source-error", source_error, widths=[1440], themes=["light"], allow=ALLOW)
    probe.state("narrow", narrow, widths=[390], themes=["light", "dark"], allow=ALLOW)
    probe.state("18-resize", resize_18, widths=[1440], themes=["light"], allow=ALLOW)
