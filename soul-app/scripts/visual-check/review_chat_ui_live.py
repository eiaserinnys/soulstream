#!/usr/bin/env python3
"""Live-bound chat answer parts visual check (RN web component review bundle) — card #1964 unit 3.

Launch method
-------------
1. Export the review bundle once from the repo root:
       npm --prefix soul-app run export:components
2. Run with only the output directory:
       python3 -P soul-app/scripts/visual-check/review_chat_ui_live.py --out <folder>

It serves unified-dashboard/dist on an ephemeral local port and opens
?section=chatUiRenderer&sample=live&doc=<key>: the documents in
packages/chat-ui/fixtures/live-documents.ts drawn by the real phone ChatScreen, tablet
ChatPane and PAS manuscript. The review API answers every read from the same fixture
(state=loading holds reads, state=offline fails node polls after the first).

Surfaces: phone 390 and 360, tablet 1366, PAS manuscript 390; each in light and dark.

Assertions:
  - no element sticks out of the answer frame horizontally, no text is clipped without an
    ellipsis and no measured-width text is cut (the unit 2 checks of review_chat_ui_display.py)
  - only bound parts carry the live indicator (the nodes document also has a static list)
  - the forbidden scene shows the lock notice and none of the fixture card titles
  - the failed scene shows the notice; "다시 불러오기" brings the rows back
  - the offline node tiles keep their values next to an "HH:MM 기준" label
  - the deleted card's title is struck through and carries "지워짐"
  - loading shows the frame and header first and the skeleton after 150ms, without the indicator
  - pressing a card row opens the card (phone 390 light)

Any failed check exits non-zero and writes checks.json next to the captures.
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import re
import urllib.parse
from pathlib import Path

from playwright.sync_api import Page, sync_playwright

display_spec = importlib.util.spec_from_file_location("review_chat_ui_display", Path(__file__).with_name("review_chat_ui_display.py"))
display = importlib.util.module_from_spec(display_spec)
display_spec.loader.exec_module(display)

RICH = display.RICH
SURFACES = display.SURFACES
DOCS = {"cardList": 1, "cards": 1, "sessions": 1, "nodes": 1, "nodeStats": 1, "locked": 0, "empty": 1, "flaky": 0}
CARD_TITLES = ["소울스트림과 atom 영어, 일본어, 중국어 지원", "카드 기록 파편화 구조 해결 토론", "채팅 답변 동적 UI 조립과 라이브 카드 보기 통합"]
INDICATOR = '[data-testid="chat-ui-live-indicator"]'


def page_url(base: str, surface: dict, theme: str, doc: str, state: str | None = None) -> str:
    query = {"section": "chatUiRenderer", "sample": "live", "doc": doc, "theme": theme}
    if state:
        query["state"] = state
    if surface["manuscript"]:
        query["presentation"] = "manuscript"
    return f"{base}?{urllib.parse.urlencode(query)}"


def open_doc(page: Page, url: str, settle: int = 900) -> bool:
    page.goto(url)
    try:
        page.locator(RICH).last.wait_for(state="visible", timeout=30_000)
    except Exception:  # noqa: BLE001
        return False
    page.evaluate("document.fonts.ready")
    page.wait_for_timeout(settle)
    return True


def rich_text(page: Page) -> str:
    return page.locator(RICH).last.inner_text()


def common_checks(page: Page, scene: str, result: dict) -> None:
    overflow = page.evaluate(display.OVERFLOW_JS, RICH)
    display.record(result, "답변 틀 밖 가로 넘침 없음", scene, overflow["scrollWidth"] <= overflow["clientWidth"] + 1 and not overflow["offenders"], overflow)
    display.record(result, "말줄임 없이 잘린 글 없음", scene, not overflow["clipped"], overflow["clipped"])
    cut = page.evaluate(display.MEASURED_CUT_JS, [RICH, display.TABLE_WRAP_WIDTH, display.TABLE_FIRST_COLUMN_SHARE, display.MEASURED_CUT_TOLERANCE])
    display.record(result, "측정 폭 때문에 잘린 글 없음", scene, not cut, cut)


def check_doc(page: Page, base: str, surface: dict, theme: str, doc: str, scene: str, out: Path, result: dict) -> None:
    root = page.locator(RICH).last
    common_checks(page, f"{scene}/{doc}", result)
    indicators = root.locator(INDICATOR).count()
    display.record(result, "묶인 부품에만 실시간 표시", f"{scene}/{doc}", indicators == DOCS[doc], {"indicators": indicators, "expected": DOCS[doc]})
    text = rich_text(page)
    if doc == "locked":
        leaked = [title for title in CARD_TITLES if title in text]
        display.record(result, "권한 없음 장면에 견본 카드 제목 없음", f"{scene}/{doc}", "이 폴더를 볼 권한이 없습니다" in text and not leaked, {"leaked": leaked, "text": text[:120]})
    if doc == "empty":
        display.record(result, "빈 목록 안내", f"{scene}/{doc}", "열린 카드 없음" in text, {"text": text[:120]})
    if doc == "cards":
        struck = page.evaluate("""sel => {
          const root = [...document.querySelectorAll(sel)].pop();
          const el = root.querySelector('[data-testid="chat-ui-live-deleted-title"]');
          return el ? { line: getComputedStyle(el).textDecorationLine, text: el.textContent } : null;
        }""", RICH)
        display.record(result, "지워짐 행 제목이 취소선", f"{scene}/{doc}", bool(struck) and "line-through" in struck["line"] and "지워짐" in text, struck)
    if doc == "flaky":
        failed = "카드 목록을 불러오지 못했습니다" in text
        result["captures"].append(display.capture(page, out, f"{scene}-{doc}"))
        root.get_by_text("다시 불러오기").click()
        page.wait_for_timeout(900)
        display.record(result, "실패 뒤 다시 불러오기가 행을 다시 읽음", f"{scene}/{doc}", failed and CARD_TITLES[0] in rich_text(page), {"failedFirst": failed})
        doc = "flaky-retried"
    result["captures"].append(display.capture(page, out, f"{scene}-{doc}"))


def check_states(page: Page, base: str, surface: dict, theme: str, scene: str, out: Path, result: dict) -> None:
    if open_doc(page, page_url(base, surface, theme, "cardList", "loading"), settle=0):
        early = page.locator(RICH).last.locator('[data-testid="chat-ui-live-loading"]').evaluate(
            "el => ({ label: el.innerText, opacity: getComputedStyle(el.lastElementChild).opacity })")
        page.wait_for_timeout(400)
        late = page.locator(RICH).last.locator('[data-testid="chat-ui-live-loading"]').evaluate("el => getComputedStyle(el.lastElementChild).opacity")
        indicators = page.locator(RICH).last.locator(INDICATOR).count()
        display.record(result, "불러오는 중: 머리 이름 먼저, 150ms 뒤 뼈대, 실시간 표시 없음", f"{scene}/loading",
                       "지금 카드 현황" in early["label"] and late == "1" and indicators == 0, {"early": early, "late": late, "indicators": indicators})
        result["captures"].append(display.capture(page, out, f"{scene}-loading"))
    if open_doc(page, page_url(base, surface, theme, "nodeStats", "offline")):
        page.wait_for_timeout(11_500)
        text = rich_text(page)
        stale = re.search(r"\d\d:\d\d 기준", text)
        display.record(result, "끊김: 값과 HH:MM 기준이 함께", f"{scene}/offline", bool(stale) and "91" in text, {"text": text[-160:]})
        common_checks(page, f"{scene}/offline", result)
        result["captures"].append(display.capture(page, out, f"{scene}-offline"))


def check_open_card(page: Page, base: str, surface: dict, theme: str, scene: str, out: Path, result: dict) -> None:
    if not open_doc(page, page_url(base, surface, theme, "cardList")):
        return
    page.locator(RICH).last.get_by_label(CARD_TITLES[0], exact=False).first.click()
    try:
        page.locator('[data-testid="card-detail-title"]').last.wait_for(state="visible", timeout=10_000)
        opened = CARD_TITLES[0] in page.locator('[data-testid="card-detail-title"]').last.inner_text()
    except Exception:  # noqa: BLE001
        opened = False
    display.record(result, "카드 행을 누르면 카드가 열림", f"{scene}/open-card", opened, {"opened": opened})
    path = out / f"{scene}-open-card.png"
    page.screenshot(path=str(path), animations="disabled")
    result["captures"].append(str(path))


def run_scene(page: Page, base: str, surface: dict, theme: str, out: Path, result: dict) -> None:
    scene = f"{surface['name']}-{surface['width']}-{theme}"
    page.set_viewport_size({"width": surface["width"], "height": surface["height"]})
    for doc in DOCS:
        opened = open_doc(page, page_url(base, surface, theme, doc))
        display.record(result, "답변이 부품으로 그려짐", f"{scene}/{doc}", opened, {"doc": doc})
        if not opened:
            continue
        try:
            check_doc(page, base, surface, theme, doc, scene, out, result)
        except Exception as error:  # noqa: BLE001
            display.record(result, "검사 실행", f"{scene}/{doc}", False, {"error": str(error)[:300]})
    try:
        check_states(page, base, surface, theme, scene, out, result)
        if scene == "phone-390-light":
            check_open_card(page, base, surface, theme, scene, out, result)
    except Exception as error:  # noqa: BLE001
        display.record(result, "검사 실행", f"{scene}/states", False, {"error": str(error)[:300]})


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", required=True, help="capture output directory")
    parser.add_argument("--scene", action="append", help="only run scenes like phone-390-light (repeatable)")
    args = parser.parse_args()
    out = Path(args.out).resolve()
    out.mkdir(parents=True, exist_ok=True)
    result: dict = {"checks": [], "failures": [], "captures": []}
    server, base = display.start_server()
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch()
            try:
                page = browser.new_page(locale="ko-KR", timezone_id="Asia/Seoul")
                page.route("**/api/auth/status", lambda route: route.fulfill(status=200, content_type="application/json", body='{"authenticated":true}'))
                for surface in SURFACES:
                    for theme in ("light", "dark"):
                        if args.scene and f"{surface['name']}-{surface['width']}-{theme}" not in args.scene:
                            continue
                        run_scene(page, base, surface, theme, out, result)
                        (out / "checks.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
            finally:
                browser.close()
    finally:
        server.shutdown()
        server.server_close()
    (out / "checks.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    for failure in result["failures"]:
        print(f"FAIL {failure['scene']} · {failure['check']}: {json.dumps(failure['detail'], ensure_ascii=False)[:400]}")
    print(f"checks: {len(result['checks']) - len(result['failures'])}/{len(result['checks'])} passed")
    print(f"captures: {len(result['captures'])} in {out}")
    return 0 if not result["failures"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
