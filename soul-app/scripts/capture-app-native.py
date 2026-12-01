#!/usr/bin/env python3
"""카드 보드 포스트잇 상태 글 폭, 검색어 유지, 태블릿 검색 끝의 입력창 가림을 컴포넌트 검수 번들로 재고 찍는다.

실행 (번들은 `npm --prefix soul-app run export:components`):
    python3 -P soul-app/scripts/capture-app-native.py --bundle unified-dashboard/dist/assets/ios-components \
        --output <캡처 폴더> [--compare <base 캡처 폴더>]

포스트잇: `section=postitStatus`의 모든 상태와 카드 탭 보드(사진이 있는 담당)의 포스트잇을 네 언어 375와 320에서
재, 담당 이름이 ko보다 더 잘리는 곳이 있으면 실패한다. 검색: 375 → 1210 → 375 뒤에 검색어가 남지 않으면 실패한다.
태블릿 검색: ko 1210x834와 834x1210의 결과 있음·검색어 없음에서 끝까지 굴린 뒤, 마지막 행(칩)이 새 세션 입력창
위에 있지 않거나 행 왼쪽을 누른 곳이 그 행이 아니면 실패한다.
`--compare`는 ko 포스트잇 보드 375와 검색 375의 화소 차이를 센다.
`--operations ko,en`은 대신 포스트잇 상태 메뉴의 초점·Tab·Esc와, 메뉴를 연 채·검색 결과를 굴린 채 창 폭을 바꾼 결과를
`operations.json`에 적는다.
"""
import argparse
from functools import partial
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
from runpy import run_path
import sys
from threading import Thread

from PIL import Image, ImageChops
from playwright.sync_api import expect, sync_playwright

review_host = run_path(str(Path(__file__).with_name("capture-app-languages.py")))
planner = run_path(str(Path(__file__).with_name("app_language_planner.py")))
scenes = run_path(str(Path(__file__).with_name("app_language_sessions_scenes.py")))

LANGUAGES = ("ko", "en", "ja", "zh-Hans")
STATES = ("todo", "queued", "running", "blockedQuestion", "blocked", "awaiting_verification", "review",
          "on_hold", "done", "cancelled", "starting")
BOARD = "section=entryShell&safeArea=fixture"
PHONE_HEIGHT = {375: 812, 320: 700}
MEASURE_STATUS = """([card, status]) => {
  const texts = element => [...element.querySelectorAll('div[dir]')].filter(node => node.textContent.trim());
  const paper = card.matches('[data-testid^="postit-card-"]') ? card : card.querySelector('[data-testid^="postit-card-"]');
  const transform = paper.style.transform;
  paper.style.transform = 'none';
  const footer = paper.querySelector('[data-testid^="postit-footer-"]');
  const chip = texts(paper.querySelector('[data-testid^="postit-status-"]')).pop();
  const name = texts(footer.firstElementChild).pop();
  const range = document.createRange();
  range.selectNodeContents(name);
  const room = name.getBoundingClientRect().width;
  const full = name.textContent;
  const context = document.createElement('canvas').getContext('2d');
  context.font = getComputedStyle(name).font;
  let shown = full;
  if (range.getBoundingClientRect().width > room + 0.05) {
    let length = full.length - 1;
    while (length > 0 && context.measureText(full.slice(0, length) + '…').width > room) length -= 1;
    shown = full.slice(0, length) + '…';
  }
  const footerBox = footer.getBoundingClientRect();
  const outside = [...footer.children].some(child => child.getBoundingClientRect().right > footerBox.right + 1);
  const result = { status, chip: chip.textContent, chipWidth: chip.getBoundingClientRect().width,
    chipClipped: chip.scrollWidth > chip.clientWidth, name: shown, nameWidth: Math.round(room * 10) / 10, outside };
  paper.style.transform = transform;
  return result;
}"""


def open_page(browser, site, query, lang, width):
    return planner["open_page"](browser, site, query, lang, width, PHONE_HEIGHT.get(width, 834))


def horizontal_overflow(page):
    return page.evaluate("document.documentElement.scrollWidth - window.innerWidth")


def measure_postit(browser, site, output, results, failures):
    table = {}
    for width in (375, 320):
        for lang in LANGUAGES:
            context, page = open_page(browser, site, "section=postitStatus", lang, width)
            expect(page.get_by_test_id("postit-status-sample-starting")).to_be_visible(timeout=20000)
            page.wait_for_timeout(1200)
            for state in STATES:
                card = page.get_by_test_id(f"postit-status-sample-{state}").element_handle()
                table[f"{lang}|{width}|{state}"] = page.evaluate(MEASURE_STATUS, [card, state])
            page.get_by_test_id("postit-status-sample-todo").scroll_into_view_if_needed()
            cards = [page.get_by_test_id(f"postit-status-sample-{state}") for state in ("review", "blockedQuestion")]
            for state, locator in zip(("review", "blockedQuestion"), cards):
                locator.screenshot(path=output / f"{lang}-postit-{state}-{width}.png", animations="disabled")
            results.setdefault("overflow", {})[f"postit-status-{lang}-{width}"] = horizontal_overflow(page)
            context.close()
    compare_names(table, failures)
    results["postit"] = table


def compare_names(table, failures):
    for (lang, width, item), row in [(key.split("|"), value) for key, value in table.items()]:
        korean = table[f"ko|{width}|{item}"]
        if len(row["name"]) < len(korean["name"]):
            failures.append(f"{lang} {width} {item}: {row['name']!r} < ko {korean['name']!r} ({row['chip']!r})")
        if row["chipClipped"] or row["outside"]:
            failures.append(f"{lang} {width} {item}: chip clipped or footer overflow {row}")


def capture_board(browser, site, output, results, failures):
    table = {}
    for width in (375, 320):
        for lang in LANGUAGES:
            context, page = open_page(browser, site, BOARD, lang, width)
            expect(page.get_by_test_id("card-execution-chip").first).to_be_visible(timeout=20000)
            page.wait_for_timeout(1500)
            page.screenshot(path=output / f"{lang}-postit-board-{width}.png", animations="disabled")
            for card in page.locator('[data-testid^="postit-card-"]').element_handles():
                identity = card.get_attribute("data-testid").removeprefix("postit-card-")
                table[f"{lang}|{width}|{identity}"] = page.evaluate(MEASURE_STATUS, [card, identity])
            results.setdefault("overflow", {})[f"postit-board-{lang}-{width}"] = horizontal_overflow(page)
            if lang == "en" and width == 375:
                states = []
                for next_width, height in ((1210, 834), (375, 812)):
                    page.set_viewport_size({"width": next_width, "height": height})
                    page.wait_for_timeout(1500)
                    states.append({"width": next_width, "overflow": horizontal_overflow(page),
                                   "board": page.get_by_test_id("card-board").filter(visible=True).count()})
                results["boardResize"] = states
            context.close()
    compare_names(table, failures)
    results["board"] = table


def search_value(page):
    field = page.get_by_test_id("session-search-input").filter(visible=True)
    return field.first.input_value() if field.count() else None


def capture_search(browser, site, output, results, failures):
    for lang in ("ko", "en"):
        context, page = open_page(browser, site, scenes["SEARCH"], lang, 375)
        scenes["open_search"](page, lang)
        page.get_by_test_id("session-search-input").first.fill("sample", timeout=20000)
        expect(page.get_by_test_id("search-message-result").first).to_be_visible(timeout=20000)
        page.wait_for_timeout(1200)
        page.evaluate("document.activeElement && document.activeElement.blur()")
        page.screenshot(path=output / f"{lang}-search-375.png", animations="disabled")
        states = [{"width": 375, "value": search_value(page),
                   "results": page.get_by_test_id("search-message-result").filter(visible=True).count()}]
        for step, (width, height) in enumerate(((1210, 834), (375, 812)), start=1):
            page.set_viewport_size({"width": width, "height": height})
            page.wait_for_timeout(2000)
            page.screenshot(path=output / f"{lang}-search-after{step}-{width}.png", animations="disabled")
            states.append({"width": width, "value": search_value(page),
                           "results": page.get_by_test_id("search-message-result").filter(visible=True).count(),
                           "overflow": horizontal_overflow(page)})
        results.setdefault("search", {})[lang] = states
        if any(state["value"] != "sample" or not state["results"] for state in states):
            failures.append(f"{lang}-search-resize: {states}")
        context.close()


TABLET_SEARCH_ENDS = {
    "results": '[data-testid="search-message-result"], [data-testid="search-navigation-result"], '
               '[data-testid="search-session-projection-result"]',
    "recents": '[aria-label$="폴더로 검색 범위 제한"]',
}
COMPOSER_CLEARANCE = """(list, selector) => {
  const rows = [...list.querySelectorAll(selector)].filter(node => node.checkVisibility());
  const last = rows.reduce((low, node) => node.getBoundingClientRect().bottom > low.getBoundingClientRect().bottom ? node : low);
  const box = last.getBoundingClientRect();
  const composer = document.querySelector('[data-testid="home-session-composer-panel"]').getBoundingClientRect();
  return { last: last.getAttribute('aria-label'), rowBottom: Math.round(box.bottom), composerTop: Math.round(composer.top),
    pressable: last.contains(document.elementFromPoint(box.left + 24, box.top + box.height / 2)),
    scrollTop: Math.round(list.scrollTop), scrollMax: list.scrollHeight - list.clientHeight };
}"""


def capture_tablet_search(browser, site, output, results, failures):
    table = {}
    for width, height in ((1210, 834), (834, 1210)):
        for state, selector in TABLET_SEARCH_ENDS.items():
            context, page = planner["open_page"](browser, site, scenes["SEARCH"], "ko", width, height)
            expect(page.get_by_test_id("home-session-composer-panel")).to_be_visible(timeout=20000)
            field = page.get_by_test_id("session-search-input").filter(visible=True)
            if not field.count():
                page.get_by_label("세션 검색", exact=True).first.click(timeout=20000)
            field.first.click(timeout=20000)
            if state == "results":
                field.first.fill("sample", timeout=20000)
            listing = page.get_by_test_id("session-search-results")
            expect(listing.locator(selector).first).to_be_visible(timeout=20000)
            page.wait_for_timeout(4000)
            opened_at = listing.evaluate("list => Math.round(list.scrollTop)")
            listing.evaluate("list => { list.scrollTop = list.scrollHeight; }")
            page.wait_for_timeout(1000)
            row = {"openedAt": opened_at, **listing.evaluate(COMPOSER_CLEARANCE, selector)}
            page.mouse.move(2, 2)
            page.screenshot(path=output / f"ko-search-tablet-{state}-{width}.png", animations="disabled")
            table[f"{width}x{height}|{state}"] = row
            if row["rowBottom"] > row["composerTop"] or not row["pressable"]:
                failures.append(f"ko search tablet {width}x{height} {state}: {row}")
            context.close()
    results["tabletSearch"] = table


SCROLLER = """([element, top]) => {
  let node = element;
  while (node && !(node.scrollHeight > node.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(node).overflowY))) node = node.parentElement;
  if (!node) return null;
  if (top !== null) node.scrollTop = top;
  return Math.round(node.scrollTop);
}"""


def resize_cycle(page):
    for width, height in ((1210, 834), (375, 812)):
        page.set_viewport_size({"width": width, "height": height})
        page.wait_for_timeout(2000)


def measure_operations(browser, site, selected, results):
    for lang in selected:
        context, page = open_page(browser, site, BOARD, lang, 375)
        chip = page.get_by_test_id("postit-status-public-review").first
        expect(chip).to_be_visible(timeout=20000)
        page.wait_for_timeout(1500)
        focus = lambda: page.evaluate(planner["FOCUS"])
        chip.focus()
        steps = {"opener": focus()}
        page.keyboard.press("Enter")
        menu = page.get_by_test_id("card-status-menu")
        expect(menu.first).to_be_visible(timeout=10000)
        page.wait_for_timeout(1000)
        steps["first"] = focus()
        steps["tab"] = []
        for _ in range(4):
            page.keyboard.press("Tab")
            steps["tab"].append(focus())
        page.keyboard.press("Escape")
        page.wait_for_timeout(1000)
        steps["closedByEsc"] = not menu.filter(visible=True).count()
        steps["afterClose"] = focus()
        chip.click()
        expect(menu.first).to_be_visible(timeout=10000)
        resize_cycle(page)
        steps["menuOpenAfterResize"] = bool(menu.filter(visible=True).count())
        context.close()

        context, page = open_page(browser, site, scenes["SEARCH"], lang, 375)
        scenes["open_search"](page, lang)
        page.get_by_test_id("session-search-input").first.fill("sample", timeout=20000)
        first = page.get_by_test_id("search-message-result").first
        expect(first).to_be_visible(timeout=20000)
        page.wait_for_timeout(1000)
        steps["searchScrollBefore"] = page.evaluate(SCROLLER, [first.element_handle(), 120])
        page.wait_for_timeout(500)
        resize_cycle(page)
        after = page.get_by_test_id("search-message-result").filter(visible=True)
        steps["searchScrollAfter"] = page.evaluate(SCROLLER, [after.first.element_handle(), None]) if after.count() else None
        steps["searchValueAfter"] = search_value(page)
        results[lang] = steps
        context.close()


def pixel_difference(before, after):
    first, second = Image.open(before).convert("RGB"), Image.open(after).convert("RGB")
    if first.size != second.size:
        return f"size {first.size} != {second.size}"
    difference = ImageChops.difference(first, second).convert("L")
    changed = difference.point(lambda value: 255 if value else 0)
    return {"pixels": changed.histogram()[255], "box": changed.getbbox(), "max": difference.getextrema()[1]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--compare", type=Path)
    parser.add_argument("--operations", help="쉼표로 나눈 언어. 이 값이 있으면 조작만 잰다")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    results, failures = {}, []
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(review_host["ReviewHandler"], directory=args.bundle.resolve())) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch()
            site = f"http://127.0.0.1:{server.server_port}{review_host['PREFIX']}index.html"
            if args.operations:
                measure_operations(browser, site, args.operations.split(","), results)
                (args.output / "operations.json").write_text(json.dumps(results, ensure_ascii=False, indent=2) + "\n")
                print(json.dumps(results, ensure_ascii=False, indent=1))
                server.shutdown()
                return
            measure_postit(browser, site, args.output, results, failures)
            capture_board(browser, site, args.output, results, failures)
            capture_search(browser, site, args.output, results, failures)
            capture_tablet_search(browser, site, args.output, results, failures)
            browser.close()
        server.shutdown()
    if args.compare:
        results["pixels"] = {name: pixel_difference(args.compare / name, args.output / name)
                             for name in ("ko-postit-board-375.png", "ko-search-375.png")}
    results["failures"] = failures
    (args.output / "results.json").write_text(json.dumps(results, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps({key: results[key] for key in ("overflow", "boardResize", "search", "tabletSearch", "pixels", "failures")
                      if key in results},
                     ensure_ascii=False, indent=1))
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
