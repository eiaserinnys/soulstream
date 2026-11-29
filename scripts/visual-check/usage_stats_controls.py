#!/usr/bin/env python3
"""세션 통계 제어 줄 시각 검수 (카드 #1752).

검수 번들(unified-dashboard/dist/assets/ios-components)을 빈 포트로 서빙하고,
앱 설정 > 세션 통계 화면에서 보기 피커와 측정·캐시 세그먼트 묶음의 배치를 잰다.

단언
  1) 자연 폭 합(간격 포함)이 줄 폭 - 1 이하면 셋이 반드시 한 줄이고 세로 가운데 차이 1px 이하,
     피커 왼쪽 끝과 카드 시작선 차이 1px 이하, 묶음 오른쪽 끝과 카드 끝선 차이 1px 이하
  2) 자연 폭 합이 줄 폭 + 1을 넘으면 반드시 넘어간 모양이고, 넘어간 줄의 첫 컨트롤 왼쪽 끝이
     카드 시작선과 1px 이하, 세그먼트 묶음은 컨트롤 단위로만 갈라진다(컨트롤 하나가 두 줄이 되지 않는다).
     줄 폭과의 차이가 ±1px 안이면 어느 쪽이어도 되지만, 그린 모양의 위치 단언은 그대로 지킨다
  3) 모든 폭에서 컨트롤 라벨 getClientRects().length == 1, 말줄임·잘림 없음, 겹침 없음, 가로 스크롤 없음
  4) 피커 폭이 가장 긴 선택지의 내용 폭과 같고, 같은 뷰포트와 테마에서 「모델별」과 「프로젝트별」의
     피커 폭 차이가 1px 이하다(남은 폭으로 늘어나지 않는다)
  5) 뷰포트 가운데 적어도 하나에서 1)의 한 줄 경우가, 적어도 하나에서 2)의 넘어간 경우가 나온다.
     320(작은 iPhone의 확대 표시 폭)이 넘어간 경우를 보장한다
  6) 같은 뷰포트와 테마에서 두 보기가 둘 다 한 줄이거나 둘 다 넘어간 모양이고,
     차트(usage-stats-*-chart-chart) 위쪽 끝 차이가 1px 이하다
  7) 조작 단언: 한 페이지에서 「모델별」→「프로젝트별」→「모델별」로 바꾸며 차트 위쪽 끝과 묶음 위치를
     전후로 재어 차이가 1px 이하다(320, 360, 390)
  8) 320, 360, 390에서 첫 진입과 기간 「주간」→「월간」 동안 layout-shift를 걸어, 출처에
     usage-stats-view-measure-bundle, 차트(usage-stats-*-chart-chart), 제어 줄이 든 이동이 0건이다.
     피커 폭을 그린 뒤에 재서 첫 그림이 다른 모양으로 한 프레임 그려지는 결함을 잡는다.
  9) 캐시 include 세그먼트의 보이는 글자는 「포함」, 접근성 이름(aria-label)은 「캐시 포함」이다.
     exclude는 둘 다 「캐시 제외」이고 측정 「토큰」·「정가」의 접근성 이름은 보이는 글자와 같다.

사용: python3 -P scripts/visual-check/usage_stats_controls.py --output <출력 폴더>
앞선 번들 내보내기는 scripts/visual-check/usage_stats_controls.sh가 맡는다.
"""
from __future__ import annotations

import argparse
import functools
import http.server
import json
import threading
import urllib.parse
from pathlib import Path

from playwright.sync_api import Page, sync_playwright

REPO_ROOT = Path(__file__).resolve().parents[2]
DIST_ROOT = REPO_ROOT / "unified-dashboard" / "dist"
VIEWPORTS = ((320, 700), (360, 800), (376, 812), (390, 844), (430, 932), (431, 900), (703, 900), (711, 900), (820, 1180), (1180, 820))
THEMES = ("light", "dark")
PICKERS = (("model", "모델별"), ("project", "프로젝트별"))
TOLERANCE = 1.0
FIXED_NOW = "2026-10-18T12:00:00+09:00"
# 9) 세그먼트마다 (보이는 글자, 접근성 이름).
SEGMENT_EXPECTATIONS = {
    "view-model": ("모델별", "모델별"),
    "view-project": ("프로젝트별", "프로젝트별"),
    "measure-tokens": ("토큰", "토큰"),
    "measure-cost": ("정가", "정가"),
    "cache-read-exclude": ("캐시 제외", "캐시 제외"),
    "cache-read-include": ("포함", "캐시 포함"),
}


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format: str, *args: object) -> None:  # noqa: A002
        pass


def start_server() -> tuple[http.server.ThreadingHTTPServer, str]:
    handler = functools.partial(QuietHandler, directory=str(DIST_ROOT))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    port = server.server_address[1]
    return server, f"http://127.0.0.1:{port}/assets/ios-components/index.html"


def build_url(base: str, theme: str) -> str:
    parts = urllib.parse.urlsplit(base)
    query = urllib.parse.parse_qs(parts.query, keep_blank_values=True)
    query["section"] = ["nativeSettings"]
    query["entry"] = ["modal"]
    query["theme"] = [theme]
    query["state"] = ["ready"]
    query["usageStats"] = ["fixture"]
    return urllib.parse.urlunsplit((
        parts.scheme, parts.netloc, parts.path,
        urllib.parse.urlencode(query, doseq=True), parts.fragment,
    ))


def install_routes(page: Page, base_netloc: str) -> None:
    def route_request(route) -> None:
        request_url = urllib.parse.urlsplit(route.request.url)
        if request_url.path == "/api/auth/status":
            route.fulfill(status=200, content_type="application/json", body='{"authenticated":true}')
            return
        if request_url.netloc == base_netloc or route.request.url.startswith(("data:", "blob:")):
            route.continue_()
            return
        route.abort()

    page.route("**/*", route_request)


MEASURE_SCRIPT = """
() => {
  const px = value => Number.parseFloat(value) || 0;
  const box = el => { const r = el.getBoundingClientRect(); return {
    left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height,
    cy: r.top + r.height / 2 }; };
  // 글자 상자는 요소 상자가 아니라 글리프 실측(Range)으로 잰다. 늘어난 요소 안에서
  // 가운데 정렬된 글자도 실제 글자 폭과 줄 수를 그대로 얻기 위해서다.
  const glyph = el => {
    if (!el) return null;
    const range = document.createRange();
    range.selectNodeContents(el);
    const rects = Array.from(range.getClientRects()).filter(r => r.width > 0.5 && r.height > 0.5);
    const r = range.getBoundingClientRect();
    return {
      text: (el.textContent || '').trim(),
      rects: rects.length,
      width: r.width, left: r.left, right: r.right, top: r.top, bottom: r.bottom,
      clientWidth: el.clientWidth, scrollWidth: el.scrollWidth,
    };
  };
  const q = id => document.querySelector(`[data-testid="${id}"]`);
  const track = (el, first, last) => {
    const style = getComputedStyle(el);
    let ancestor = el.parentElement;
    while (ancestor && getComputedStyle(ancestor).backgroundColor === 'rgba(0, 0, 0, 0)') ancestor = ancestor.parentElement;
    return {
      frame: box(el), wrapper: box(el.parentElement),
      first: box(q(`settings-segment-usage-stats-${first}-visual`)),
      last: box(q(`settings-segment-usage-stats-${last}-visual`)),
      background: style.backgroundColor,
      parentBackground: ancestor ? getComputedStyle(ancestor).backgroundColor : null,
      borderWidth: px(style.borderLeftWidth), borderColor: style.borderLeftColor,
      padding: px(style.paddingLeft),
    };
  };
  // 9) 세그먼트 칩의 보이는 글자와 접근성 이름(aria-label)을 함께 잰다.
  const segment = id => {
    const button = q(`settings-segment-usage-stats-${id}`);
    const label = q(`settings-segment-usage-stats-${id}-label`);
    const visual = q(`settings-segment-usage-stats-${id}-visual`);
    const rect = button?.getBoundingClientRect();
    const hit = rect && document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    const style = visual && getComputedStyle(visual);
    return button && label && visual
      ? { text: (label.textContent || '').trim(), ariaLabel: button.getAttribute('aria-label'), clickable:!!hit && (button.contains(hit) || hit.contains(button)),
          label: glyph(label), visual: box(visual), paddingLeft: px(style.paddingLeft), paddingRight: px(style.paddingRight) }
      : null;
  };
  const row = q('usage-stats-view-measure-row');
  const card = q('usage-stats-models');
  const button = q('settings-segment-usage-stats-view-track');
  const filters = q('usage-stats-filters');
  const bundle = q('usage-stats-view-measure-bundle');
  const measure = q('settings-segment-usage-stats-measure-track');
  const cache = q('settings-segment-usage-stats-cache-read-track');
  const chart = q('usage-stats-model-chart-chart') || q('usage-stats-project-chart-chart');
  if (!row || !card || !button || !measure || !cache || !filters) return { missing: true };
  const leaves = Array.from(button.querySelectorAll('*'))
    .filter(el => el.children.length === 0 && (el.textContent || '').trim());
  const text = glyph(leaves[0] ?? null);
  const buttonStyle = getComputedStyle(button);
  const contentWidth = text
    ? text.width + px(buttonStyle.paddingLeft) + px(buttonStyle.paddingRight)
      + px(buttonStyle.borderLeftWidth) + px(buttonStyle.borderRightWidth)
    : null;
  const labels = {};
  for (const [group, values] of [['view', ['model', 'project']], ['measure', ['tokens', 'cost']], ['cacheRead', ['exclude', 'include']]]) {
    for (const value of values) {
      const el = q(`settings-segment-usage-stats-${group === 'measure' ? 'measure' : group === 'view' ? 'view' : 'cache-read'}-${value}-label`);
      labels[value] = el ? glyph(el) : null;
    }
  }
  const rowStyle = getComputedStyle(row);
  const doc = document.documentElement;
  return {
    row: box(row), card: box(card), picker: box(button), button: box(button),
    tracks: {
      view: track(button, 'view-model', 'view-project'),
      measure: track(measure, 'measure-tokens', 'measure-cost'),
      cache: track(cache, 'cache-read-exclude', 'cache-read-include'),
    },
    bundle: bundle ? box(bundle) : null,
    filters: box(filters), filterButtons: Array.from(filters.querySelectorAll('[role="button"]')).map(el => {
      const ancestors = []; let node = el;
      while (node && node !== filters) { const st = getComputedStyle(node); ancestors.push({background:st.backgroundColor, border:st.borderColor, borderWidth:st.borderWidth}); node = node.parentElement; }
      const rect = el.getBoundingClientRect(), hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      const text = [...el.querySelectorAll('[dir="auto"]')].find(node => !node.closest('[aria-hidden="true"]')) || el.firstElementChild;
      return {box:box(el.parentElement), label:el.getAttribute('aria-label'), text:glyph(text), ancestors, clickable:!!hit && (el.contains(hit) || hit.contains(el)), content:el.textContent};
    }),
    measure: box(measure), cache: box(cache), chart: chart ? box(chart) : null,
    pickerContentWidth: contentWidth,
    gap: px(rowStyle.columnGap) || px(rowStyle.gap), labels,
    rowScroll: { scrollWidth: row.scrollWidth, clientWidth: row.clientWidth },
    documentScroll: {
      scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth,
      bodyScrollWidth: document.body.scrollWidth,
    },
    pickerText: text,
    segments: Object.fromEntries(
      ['view-model', 'view-project', 'measure-tokens', 'measure-cost', 'cache-read-exclude', 'cache-read-include']
        .map(id => [id, segment(id)])),
  };
}
"""

SCROLL_TOP_SCRIPT = """
() => {
  let el = document.querySelector('[data-testid="usage-stats-view-measure-row"]');
  while (el && el !== document.body) {
    if (el.scrollHeight > el.clientHeight + 1) return el.scrollTop;
    el = el.parentElement;
  }
  return window.scrollY;
}
"""

FOCUS_SCRIPT = """
() => ({
  tag: document.activeElement?.tagName ?? null,
  label: document.activeElement?.getAttribute('aria-label') ?? null,
  testID: document.activeElement?.getAttribute('data-testid') ?? null,
})
"""


def same_line(a: dict, b: dict) -> bool:
    return min(a["bottom"], b["bottom"]) - max(a["top"], b["top"]) > 0


def judge(measurement: dict) -> tuple[list[str], dict]:
    failures = []
    row, view, measure, cache, filters = (measurement[k] for k in ("row", "picker", "measure", "cache", "filters"))
    groups = (view, measure, cache)
    for name, track in measurement['tracks'].items():
        frame, wrapper, first, last = (track[key] for key in ('frame', 'wrapper', 'first', 'last'))
        if abs(frame['left'] - wrapper['left']) > 1 or abs(frame['right'] - wrapper['right']) > 1:
            failures.append(f"보이는 트랙이 틀 폭을 채우지 못했다: {name}")
        inset = track['padding'] + track['borderWidth']
        if abs(first['left'] - frame['left'] - inset) > 1 or abs(frame['right'] - last['right'] - inset) > 1:
            failures.append(f"보이는 버튼이 트랙 폭을 채우지 못했다: {name}")
        if track['background'] == track['parentBackground'] and (track['borderWidth'] == 0 or track['borderColor'] == track['parentBackground']):
            failures.append(f"트랙 경계가 배경과 구분되지 않는다: {name}")
    rows = []
    for group in groups:
        if rows and same_line(rows[-1][-1], group):
            rows[-1].append(group)
        else:
            rows.append([group])
    for line in rows:
        if abs(line[0]["left"] - row["left"]) > 1 or abs(line[-1]["right"] - row["right"]) > 1:
            failures.append("조작 묶음이 줄 폭을 채우지 못했다")
        for left, right in zip(line, line[1:]):
            gap = right["left"] - left["right"]
            if gap < -0.5 or gap > 16:
                failures.append(f"묶음 사이 겹침 또는 간격 {gap:.1f}px")
    if same_line(view, measure) and not same_line(measure, cache):
        failures.append("보기와 측정은 같은 줄인데 캐시만 다음 줄이다")
    if not (view["top"] <= measure["top"] <= cache["top"] and cache["bottom"] <= filters["top"] + 1):
        failures.append("보기, 측정, 캐시, 필터 순서가 다르다")
    if measurement["chart"] and filters["bottom"] > measurement["chart"]["top"] + 1:
        failures.append("필터가 차트 아래에 있다")
    for key, label in measurement["labels"].items():
        if not label or label["rects"] != 1 or label["scrollWidth"] > label["clientWidth"] + 1:
            failures.append(f"라벨 줄바꿈 또는 잘림: {key}")
    for key, (text, aria) in SEGMENT_EXPECTATIONS.items():
        item = measurement["segments"].get(key)
        if not item or item["text"] != text or item["ariaLabel"] != aria or not item["clickable"]:
            failures.append(f"접근성 이름 불일치: {key}")
        elif not item["label"] or item["label"]["left"] - item["visual"]["left"] < item["paddingLeft"] - 1 or item["visual"]["right"] - item["label"]["right"] < item["paddingRight"] - 1:
            failures.append(f"버튼 글자 좌우 안쪽 여백 부족: {key}")
    for left, right, left_segment, right_segment in (
        (view, measure, "view-project", "measure-tokens"),
        (measure, cache, "measure-cost", "cache-read-exclude"),
    ):
        if same_line(left, right):
            left_item, right_item = measurement["segments"].get(left_segment), measurement["segments"].get(right_segment)
            expected_gap = min(16, 3 * max(left_item["paddingRight"], right_item["paddingLeft"])) if left_item and right_item else 0
            if left_item and right_item and right["left"] - left["right"] < expected_gap - 0.5:
                failures.append(f"조작 묶음 사이 간격 부족: {left_segment}, {right_segment}")
    for key in ("scrollWidth", "bodyScrollWidth"):
        if measurement["documentScroll"][key] > measurement["documentScroll"]["clientWidth"] + 1:
            failures.append(f"문서 가로 넘침: {key}")
    if measurement["rowScroll"]["scrollWidth"] > measurement["rowScroll"]["clientWidth"] + 1:
        failures.append("조작 줄 가로 넘침")
    buttons = measurement["filterButtons"]
    if len(buttons) != 2:
        failures.append(f"필터 버튼 수 {len(buttons)}")
    else:
        if same_line(buttons[0]["box"], buttons[1]["box"]):
            if abs(buttons[0]["box"]["width"] - buttons[1]["box"]["width"]) > 1:
                failures.append("필터 폭이 같지 않다")
        elif any(abs(button["box"]["width"] - filters["width"]) > 1 for button in buttons):
            failures.append("쌓인 필터가 줄 폭을 채우지 못했다")
        for button in buttons:
            if not button["clickable"] or '⌄' not in button["content"]:
                failures.append(f"필터의 클릭 또는 펼침 표시 결함: {button['label']}")
            if not any(a["background"] not in ("rgba(0, 0, 0, 0)", "transparent") and a["borderWidth"] != '0px' for a in button["ancestors"]):
                failures.append(f"필터 상자와 테두리 없음: {button['label']}")
            if not button["text"] or button["text"]["rects"] != 1 or button["text"]["scrollWidth"] > button["text"]["clientWidth"] + 1:
                failures.append(f"기본 필터 글자 줄바꿈 또는 잘림: {button['label']}")
    return failures, {"cardWidth": row["width"], "natural": row["width"], "oneLine": len(rows) == 1}


def compare_views(measurements: dict[str, dict], failures: list[str]) -> None:
    for width, _ in VIEWPORTS:
        for theme in THEMES:
            pair = [measurements.get(f"{width}-{theme}-{view}") for view, _ in PICKERS]
            if any(not m or m.get("missing") for m in pair):
                continue
            for key in ("picker", "measure", "cache", "chart"):
                a, b = (m.get(key) for m in pair)
                if not a or not b or any(abs(a[field] - b[field]) > 1 for field in ("top", "left", "right")):
                    failures.append(f"{width}-{theme}: 보기 전환 시 {key} 위치가 달라진다")


def open_usage_stats(page: Page, base: str, theme: str = "light") -> None:
    page.goto(build_url(base, theme))
    page.get_by_test_id("native-settings-review").wait_for()
    page.get_by_test_id("settings-category-usage-stats").click()
    page.get_by_test_id("usage-stats-view-measure-row").wait_for()
    page.get_by_test_id("usage-stats-total-tokens").wait_for()


def choose_view(page: Page, label: str) -> None:
    page.get_by_role("button", name=label, exact=True).click()
    page.get_by_role("button", name=label, exact=True).wait_for()


def capture(page: Page, out_dir: Path, name: str, store: dict) -> dict:
    row = page.get_by_test_id("usage-stats-view-measure-row")
    row.scroll_into_view_if_needed()
    page.wait_for_timeout(120)
    measurement = page.evaluate(MEASURE_SCRIPT)
    page.screenshot(path=str(out_dir / f"{name}.png"))
    store[name] = measurement
    return measurement


def run_interactions(browser, base: str, out_dir: Path, failures: list[str], store: dict) -> None:
    for width, height in ((376, 812), (390, 844)):
        context = browser.new_context(viewport={"width": width, "height": height}, color_scheme="light", reduced_motion="reduce")
        page = context.new_page()
        page.set_default_timeout(8000)
        install_routes(page, urllib.parse.urlsplit(base).netloc)
        page.clock.set_fixed_time(FIXED_NOW)

        def reset() -> None:
            open_usage_stats(page, base)

        def attempt(name, operation) -> None:
            try:
                reset()
                operation()
            except Exception as error:
                failures.append(f"{width}px {name}: {error}")

        def focus_and_tab(trial: int) -> None:
            choose_view(page, "프로젝트별")
            focus = page.evaluate(FOCUS_SCRIPT)
            store[f"interaction-{width}-focus-after-click-{trial}"] = focus
            if focus["testID"] != "settings-segment-usage-stats-view-project":
                failures.append(f"14) {width}: 보기 단추 클릭 뒤 초점이 단추에 없다: {focus}")
            page.get_by_test_id("settings-segment-usage-stats-view-project").focus()
            page.keyboard.press("Tab")
            focus = page.evaluate(FOCUS_SCRIPT)
            store[f"interaction-{width}-focus-after-tab-{trial}"] = focus
            if focus["testID"] != "settings-segment-usage-stats-measure-tokens":
                failures.append(f"15) {width} 시도 {trial}: 보기 다음 Tab이 측정 단추가 아니다: {focus}")

        for trial in range(1, 4):
            attempt(f"보기 클릭과 Tab {trial}", lambda trial=trial: focus_and_tab(trial))
        for name, selected in (("모델", "모든 모델"), ("프로젝트", "모든 프로젝트")):
            def picker_check(name=name, selected=selected) -> None:
                page.get_by_label(f"{name}: {selected}", exact=True).click()
                search = page.get_by_label(f"{name} 검색", exact=True)
                search.wait_for()
                page.wait_for_timeout(700)
                search.focus()
                page.keyboard.press("Tab")
                after_tab = page.evaluate(FOCUS_SCRIPT)
                search.focus()
                if page.evaluate(FOCUS_SCRIPT)["label"] != f"{name} 검색":
                    raise RuntimeError(f"{name} 검색에 초점을 둘 수 없다")
                page.keyboard.press("Escape")
                search.wait_for(state="detached")
                store[f"interaction-{width}-{name}-escape"] = {"afterTab": after_tab, "afterEscape": page.evaluate(FOCUS_SCRIPT)}
            attempt(f"{name} 선택과 Esc", picker_check)

        def long_filter() -> None:
            page.get_by_label("프로젝트: 모든 프로젝트", exact=True).click()
            page.get_by_label("검수용 이름이 아주 긴 프로젝트 선택값 예시입니다", exact=True).click()
            trigger = page.get_by_label("프로젝트: 검수용 이름이 아주 긴 프로젝트 선택값 예시입니다", exact=True)
            trigger.wait_for()
            ellipsis = trigger.evaluate("""el => [...el.querySelectorAll('*')].some(node => {
              const style = getComputedStyle(node); return style.textOverflow === 'ellipsis' && style.whiteSpace === 'nowrap';
            })""")
            store[f"interaction-{width}-long-filter"] = {"ellipsis": ellipsis}
            if not ellipsis:
                failures.append(f"16) {width}: 긴 선택값이 한 줄 말줄임이 아니다")
            if width == 390:
                trigger.scroll_into_view_if_needed()
                page.screenshot(path=str(out_dir / "app-390-light-long-project.png"))

        attempt("긴 필터", long_filter)

        def resize() -> None:
            scroll_before = page.evaluate(SCROLL_TOP_SCRIPT)
            for resize_width, resize_height in ((360, 800), (390, 844)):
                page.set_viewport_size({"width": resize_width, "height": resize_height})
                page.get_by_test_id("usage-stats-view-measure-row").wait_for()
                page.get_by_test_id("usage-stats-total-tokens").wait_for()
                page.wait_for_timeout(200)
                measurement = page.evaluate(MEASURE_SCRIPT)
                store[f"interaction-{width}-resize-{resize_width}"] = measurement
                if measurement.get("missing"):
                    failures.append(f"18) {resize_width}: 조작 줄을 찾지 못했다")
                else:
                    found, _ = judge(measurement)
                    failures.extend(f"18) {resize_width}: {item}" for item in found)
            scroll_after = page.evaluate(SCROLL_TOP_SCRIPT)
            store[f"interaction-{width}-scroll"] = {"before": scroll_before, "after": scroll_after}
            if abs(scroll_before - scroll_after) > 1:
                failures.append(f"18) {width}: 스크롤 위치가 {scroll_before}에서 {scroll_after}로 바뀌었다")
            page.screenshot(path=str(out_dir / f"interaction-{width}.png"))

        attempt("창 크기 변경", resize)
        context.close()


def run_view_switch(browser, base: str, failures: list[str], store: dict, viewports=((320, 700), (360, 800), (390, 844))) -> None:
    """단언 7): 한 페이지에서 보기를 바꿔도 차트 위쪽 끝과 묶음 자리가 그대로다. 320, 360, 390."""
    for width, height in viewports:
        context = browser.new_context(viewport={"width": width, "height": height},
                                      color_scheme="light", reduced_motion="reduce")
        page = context.new_page()
        page.set_default_timeout(20000)
        install_routes(page, urllib.parse.urlsplit(base).netloc)
        page.clock.set_fixed_time(FIXED_NOW)
        open_usage_stats(page, base)
        states: list[dict] = []
        for label in ("모델별", "프로젝트별", "모델별"):
            choose_view(page, label)
            page.get_by_test_id("usage-stats-project-chart-chart" if label == "프로젝트별"
                                else "usage-stats-model-chart-chart").wait_for()
            page.wait_for_timeout(200)
            measurement = page.evaluate(MEASURE_SCRIPT)
            states.append({
                "label": label,
                "chart": measurement.get("chart"),
                "measure": measurement["measure"],
                "cache": measurement["cache"],
            })
        store[f"interaction-{width}-view-switch"] = states
        chart_tops = [state["chart"]["top"] if state["chart"] else None for state in states]
        if any(value is None for value in chart_tops):
            failures.append(f"7) {width}: 차트를 찾지 못했다")
        else:
            spread = max(chart_tops) - min(chart_tops)
            if spread > TOLERANCE:
                failures.append(f"7) {width}: 보기를 바꾸면 차트 위쪽 끝이 {spread:.1f}px 움직인다"
                                + " (" + ", ".join(f"{value:.1f}" for value in chart_tops) + ")")
        for key in ("measure", "cache"):
            for field in ("top", "left", "right"):
                values = [state[key][field] for state in states]
                spread = max(values) - min(values)
                if spread > TOLERANCE:
                    failures.append(f"7) {width}: 보기를 바꾸면 {key}.{field}가 {spread:.1f}px 움직인다"
                                    + " (" + ", ".join(f"{value:.1f}" for value in values) + ")")
        context.close()

SHIFT_OBSERVER = """
(() => {
  window.__shifts = [];
  const watched = '[data-testid="usage-stats-view-measure-bundle"], [data-testid="usage-stats-view-measure-row"], [data-testid$="-chart-chart"]';
  const describe = source => {
    // 글자 노드가 출처로 오면 그 부모 요소로 판정한다.
    const node = source && source.nodeType === 3 ? source.parentElement : source;
    if (!node || !node.closest) return { node: node ? node.nodeName : null, watched: false };
    const own = node.closest('[data-testid]');
    return { node: (own ? own.getAttribute('data-testid') : '') + '|' + (node.getAttribute('aria-label') || (node.textContent || '').slice(0, 16)),
             watched: !!node.closest(watched) };
  };
  new PerformanceObserver(list => {
    for (const entry of list.getEntries()) {
      window.__shifts.push({
        t: Math.round(entry.startTime), value: entry.value, hadRecentInput: entry.hadRecentInput,
        sources: (entry.sources || []).map(source => ({
          ...describe(source.node),
          prev: [Math.round(source.previousRect.x), Math.round(source.previousRect.y), Math.round(source.previousRect.width)],
          cur: [Math.round(source.currentRect.x), Math.round(source.currentRect.y), Math.round(source.currentRect.width)],
        })),
      });
    }
  }).observe({ type: 'layout-shift', buffered: true });
})();
"""


def run_layout_shift(browser, base: str, failures: list[str], store: dict, viewports=((320, 700), (360, 800), (390, 844))) -> None:
    """단언 8): 첫 진입과 기간 전환 동안 제어 줄과 차트가 그려진 뒤에 움직이지 않는다. 320, 360, 390.

    브라우저는 입력 직후 500ms의 이동에 hadRecentInput을 달아 누적값에서 빼지만, 이 단언은
    그 표시와 상관없이 모든 이동을 센다. 기간 전환이 곧 입력이기 때문이다.
    """
    for width, height in viewports:
        context = browser.new_context(viewport={"width": width, "height": height},
                                      color_scheme="dark", reduced_motion="reduce")
        context.add_init_script(SHIFT_OBSERVER)
        page = context.new_page()
        page.set_default_timeout(20000)
        install_routes(page, urllib.parse.urlsplit(base).netloc)
        page.clock.set_fixed_time(FIXED_NOW)
        page.goto(build_url(base, "dark"))
        page.get_by_test_id("native-settings-review").wait_for()
        page.get_by_test_id("settings-category-usage-stats").click()
        page.get_by_test_id("usage-stats-view-measure-row").wait_for()
        page.get_by_test_id("usage-stats-total-tokens").wait_for()
        page.wait_for_timeout(800)
        first = page.evaluate("() => window.__shifts.splice(0)")
        page.get_by_text("월간", exact=True).click()
        page.wait_for_timeout(1200)
        period = page.evaluate("() => window.__shifts.splice(0)")
        store[f"layout-shift-{width}"] = {"firstEntry": first, "periodSwitch": period}
        for scene, entries in (("첫 진입", first), ("기간 전환", period)):
            hits = [entry for entry in entries if any(source["watched"] for source in entry["sources"])]
            print(f"layout-shift {width} {scene}: 이동 {len(entries)}건, 제어 줄·차트 관련 {len(hits)}건")
            if hits:
                value = sum(entry["value"] for entry in hits)
                moved = [source["node"] for entry in hits for source in entry["sources"] if source["watched"]]
                failures.append(f"8) {width}: {scene}에 제어 줄·차트가 그려진 뒤 움직였다 {len(hits)}건"
                                f"(값 {value:.4f}, 출처 {sorted(set(moved))[:3]})")
        context.close()


def run_model_colors(browser, base: str, out_dir: Path, failures: list[str], store: dict, theme: str) -> None:
    context = browser.new_context(viewport={"width": 390, "height": 1900}, color_scheme=theme, reduced_motion="reduce")
    page = context.new_page()
    install_routes(page, urllib.parse.urlsplit(base).netloc)
    page.clock.set_fixed_time(FIXED_NOW)
    open_usage_stats(page, base, theme)
    page.get_by_label("모델: 모든 모델", exact=True).click()
    page.get_by_label("Claude", exact=True).click()
    page.get_by_test_id("usage-stats-model-row-claude-fixture-model-11-track").wait_for()
    result = page.evaluate("""() => Array.from({length:11}, (_, i) => {
      const row = document.querySelector(`[data-testid="usage-stats-model-row-claude-fixture-model-${i + 1}"]`);
      const track = document.querySelector(`[data-testid="usage-stats-model-row-claude-fixture-model-${i + 1}-track"]`);
      return {name:row?.textContent, color:track?.firstElementChild && getComputedStyle(track.firstElementChild).backgroundColor};
    })""")
    store[f"model-colors-{theme}"] = result
    if len({item["color"] for item in result}) != 11 or len({item["name"] for item in result}) != 11:
        failures.append(f"{theme}: 11개 모델 이름이나 색이 서로 다르지 않다")
    page.screenshot(path=str(out_dir / f"app-390-{theme}-model-colors.png"))
    context.close()


def discover_boundaries(browser, base: str, store: dict) -> list[int]:
    context = browser.new_context(viewport={"width": 320, "height": 900}, reduced_motion="reduce")
    page = context.new_page()
    install_routes(page, urllib.parse.urlsplit(base).netloc)
    page.clock.set_fixed_time(FIXED_NOW)
    open_usage_stats(page, base)
    cache = {}

    def state(width: int) -> tuple[bool, bool, bool]:
        if width not in cache:
            page.set_viewport_size({"width": width, "height": 900})
            page.wait_for_timeout(80)
            m = page.evaluate(MEASURE_SCRIPT)
            if m.get("missing") or len(m["filterButtons"]) != 2:
                raise RuntimeError(f"{width}px에서 조작부를 읽지 못했다")
            cache[width] = (same_line(m["picker"], m["measure"]), same_line(m["measure"], m["cache"]),
                            same_line(m["filterButtons"][0]["box"], m["filterButtons"][1]["box"]))
        return cache[width]

    found = set()
    widths = list(range(240, 901, 20))
    for left, right in zip(widths, widths[1:]):
        for axis in range(3):
            if state(left)[axis] == state(right)[axis]:
                continue
            lo, hi = left, right
            initial = state(lo)[axis]
            while hi - lo > 1:
                mid = (lo + hi) // 2
                if state(mid)[axis] == initial:
                    lo = mid
                else:
                    hi = mid
            found.add(hi)
    context.close()
    store["boundaries"] = sorted(found)
    return sorted(found)

def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", required=True, help="캡처와 측정값을 둘 폴더")
    args = parser.parse_args()
    out_dir = Path(args.output).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    for old_image in out_dir.glob("*.png"):
        old_image.unlink()
    if not (DIST_ROOT / "assets" / "ios-components" / "index.html").exists():
        print(f"검수 번들이 없습니다: {DIST_ROOT / 'assets' / 'ios-components'}"
              " — npm --prefix soul-app run export:components를 먼저 실행하십시오")
        return 2

    server, base = start_server()
    failures: list[str] = []
    measurements: dict[str, dict] = {}
    picker_widths: dict[str, list[float]] = {}
    one_line_seen = False
    wrapped_seen = False
    combos = 0
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch()
            try:
                try:
                    boundaries = discover_boundaries(browser, base, measurements)
                except Exception as error:
                    failures.append(f"경계 탐색 실패: {error}")
                    boundaries = []
                print(f"[usage-stats] 찾은 경계: {boundaries}")
                viewports = dict(VIEWPORTS)
                for boundary in boundaries:
                    for width in (boundary - 1, boundary):
                        viewports.setdefault(width, 900)
                for width, height in sorted(viewports.items()):
                    for theme in THEMES:
                        for picker_id, picker_label in PICKERS:
                            combos += 1
                            name = f"{width}-{theme}-{picker_id}"
                            context = browser.new_context(
                                viewport={"width": width, "height": height},
                                color_scheme=theme, reduced_motion="reduce",
                            )
                            page = context.new_page()
                            page.set_default_timeout(20000)
                            install_routes(page, urllib.parse.urlsplit(base).netloc)
                            # 공개 픽스처의 사용 기록은 2026-10-18까지 있다. 시계를 그 주에 두어
                            # 기본 주간 화면이 운영 형태의 큰 숫자로 그려지게 한다.
                            page.clock.set_fixed_time(FIXED_NOW)
                            try:
                                page.goto(build_url(base, theme))
                                page.get_by_test_id("native-settings-review").wait_for()
                                page.get_by_test_id("settings-category-usage-stats").click()
                                page.get_by_test_id("usage-stats-view-measure-row").wait_for()
                                page.get_by_test_id("usage-stats-total-tokens").wait_for()
                                choose_view(page, picker_label)
                                page.evaluate("() => document.fonts.ready")
                                measurement = capture(page, out_dir, name, measurements)
                                if width in (320, 390, 820, 1180):
                                    tracks = page.locator('[data-testid^="usage-stats-"][data-testid$="-bar-track"]')
                                    if tracks.count() == 0:
                                        failures.append(f"{name}: 막대 트랙 없음")
                                    else:
                                        radii = tracks.evaluate_all("els => els.map(el => parseFloat(getComputedStyle(el).borderTopLeftRadius))")
                                        if any(radius > 4 for radius in radii):
                                            failures.append(f"{name}: 막대 반경이 mark보다 큼: {radii}")
                                    if picker_id == "model" and (width == 1180 or (width == 390 and theme == "light")):
                                        chart = page.get_by_test_id("usage-stats-model-chart-chart")
                                        chart.scroll_into_view_if_needed()
                                        chart.screenshot(path=str(out_dir / f"app-bars-{width}-{theme}.png"))
                            except Exception as error:
                                failures.append(f"{name}: 캡처 실패: {error}")
                                context.close()
                                continue
                            if measurement.get("missing"):
                                failures.append(f"{name}: 제어 줄 요소를 찾지 못했다")
                                context.close()
                                continue
                            found, summary = judge(measurement)
                            failures.extend(f"{name}: {item}" for item in found)
                            if summary["oneLine"]:
                                one_line_seen = True
                            else:
                                wrapped_seen = True
                            # 폰/태블릿은 여백 토큰이 달라 같은 무리 안에서만 폭을 견준다.
                            device = "phone" if width < 600 else "tablet"
                            print(f"{name}: 줄 {summary['cardWidth']:.1f}, 자연 {summary['natural']:.1f}, "
                                  f"{'한 줄' if summary['oneLine'] else '묶음 다음 줄'}, 실패 {len(found)}")
                            context.close()

                compare_views(measurements, failures)
                print("[usage-stats] 조작 항목 7·8·14·15·18")
                actions = []
                for size in ((320, 700), (360, 800), (390, 844)):
                    actions.append((f"보기 전환 {size[0]}", lambda size=size: run_view_switch(browser, base, failures, measurements, (size,))))
                    actions.append((f"화면 이동 {size[0]}", lambda size=size: run_layout_shift(browser, base, failures, measurements, (size,))))
                actions.extend((
                    ("조작", lambda: run_interactions(browser, base, out_dir, failures, measurements)),
                    ("라이트 모델 색", lambda: run_model_colors(browser, base, out_dir, failures, measurements, "light")),
                    ("다크 모델 색", lambda: run_model_colors(browser, base, out_dir, failures, measurements, "dark")),
                ))
                for name, action in actions:
                    try:
                        action()
                    except Exception as error:
                        failures.append(f"{name} 검사 실패: {error}")
            finally:
                browser.close()
    finally:
        server.shutdown()

    # 5) 한 줄 경우와 넘어간 경우가 각각 한 번은 실제로 나온다.
    if not one_line_seen:
        failures.append("5) 어떤 뷰포트에서도 세 컨트롤이 한 줄이 되지 않았다")
    if not wrapped_seen:
        failures.append("5) 어떤 뷰포트에서도 묶음이 다음 줄로 가지 않았다")

    (out_dir / "measurements.json").write_text(
        json.dumps(measurements, ensure_ascii=False, indent=1), encoding="utf-8")
    summary_path = out_dir / "summary.txt"
    lines = [f"조합 {combos}개", f"실패 {len(failures)}건", *failures]
    summary_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("\n".join(lines))
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
