#!/usr/bin/env python3
"""Capture the translated app shell with the public component-review bundle."""

import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
from runpy import run_path
from threading import Thread

from playwright.sync_api import expect, sync_playwright

PREFIX = "/assets/ios-components/"
SETTINGS = {"ko": "화면과 읽기", "en": "Appearance", "ja": "画面と文字", "zh-Hans": "外观与阅读"}
LANGUAGE = {"ko": "언어", "en": "Language", "ja": "言語", "zh-Hans": "语言"}
LOGIN = {"en": "Sign in with Google", "ja": "Google でログイン"}
TABLET_MENU = {"ko": "메뉴", "en": "Menu", "ja": "メニュー", "zh-Hans": "菜单"}
SEARCH_PLACEHOLDER = {"ko": "세션 검색", "en": "Session search", "ja": "セッション検索", "zh-Hans": "会话搜索"}
search_checks = run_path(str(Path(__file__).with_name("app_language_tablet_search.py")))
card_checks = run_path(str(Path(__file__).with_name("app_language_cards.py")))
folder_checks = run_path(str(Path(__file__).with_name("app_language_planner.py")))
chat_checks = run_path(str(Path(__file__).with_name("app_language_chat.py")))
session_checks = run_path(str(Path(__file__).with_name("app_language_sessions.py")))
MEASURE = """element => {
  const clipping = [];
  const overlaps = [];
  const measured = [];
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent.trim();
    if (!text || node.parentElement.closest('[aria-hidden="true"]')) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const rects = [...range.getClientRects()];
    if (!rects.some(rect => rect.height)) continue;
    const outer = element.getBoundingClientRect();
    const visible = rects.filter(rect => rect.bottom > outer.top && rect.top < outer.bottom);
    if (!visible.length) continue;
    const outside = visible.some(rect => rect.left < -1 || rect.right > window.innerWidth + 1);
    let clipped = false;
    for (let owner = node.parentElement; owner && owner !== element; owner = owner.parentElement) {
      if (!['hidden', 'clip'].includes(getComputedStyle(owner).overflowX)) continue;
      const box = owner.getBoundingClientRect();
      clipped = visible.some(rect => rect.left < box.left - 1 || rect.right > box.right + 1);
      if (clipped) break;
    }
    if (outside || clipped || visible.some(rect => rect.width === 0)) clipping.push(text);
    for (const { text: previous, rects: other } of measured) {
      if (visible.some(rect => other.some(candidate =>
        Math.min(rect.right, candidate.right) - Math.max(rect.left, candidate.left) > 1 &&
        Math.min(rect.bottom, candidate.bottom) - Math.max(rect.top, candidate.top) > 1
      ))) overlaps.push([previous, text]);
    }
    measured.push({ text, rects: visible });
  }
  return { clipping, overlaps, documentWidth: document.documentElement.scrollWidth, viewport: innerWidth };
}"""


class ReviewHandler(SimpleHTTPRequestHandler):
    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/api/auth/status":
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"authenticated":true}')
        elif path.startswith(PREFIX):
            self.path = "/" + path[len(PREFIX):]
            super().do_GET()
        else:
            self.send_error(404)

    def log_message(self, *_args):
        pass


def audit(locator, label):
    layout = locator.evaluate(MEASURE)
    assert layout["documentWidth"] <= layout["viewport"], (label, layout)
    assert not layout["clipping"], (label, layout)
    assert not layout["overlaps"], (label, layout)
    return layout


def chip_spacing(row):
    return row.evaluate("""row => [...row.querySelectorAll('[data-testid$="-visual"]')].map(chip => {
      const label = chip.querySelector('[data-testid$="-label"]');
      const range = document.createRange();
      range.selectNodeContents(label);
      const text = range.getBoundingClientRect();
      const box = chip.getBoundingClientRect();
      return { label: label.textContent, left: text.left - box.left, right: box.right - text.right, y: box.top,
        start: box.left, end: box.right, background: getComputedStyle(chip).backgroundColor,
        pressed: chip.parentElement.getAttribute('aria-pressed') === 'true' };
    })""")


def assert_chip_spacing(chips):
    assert len(chips) == 4 and all(chip["left"] >= 20 and chip["right"] >= 20 for chip in chips), chips


def open_settings(page, base, lang, theme="dark"):
    page.goto(f"{base}{PREFIX}index.html?section=nativeSettings&entry=modal&theme={theme}&lang={lang}")
    sidebar = page.get_by_test_id("settings-category-sidebar")
    expect(sidebar.get_by_text(SETTINGS[lang], exact=True)).to_be_visible(timeout=20000)
    return sidebar


def verify_language_rows(page, base, output, results):
    for lang in SETTINGS:
        for width, height in ((320, 812), (375, 812), (390, 812), (430, 812), (834, 1210), (1210, 834)):
            page.set_viewport_size({"width": width, "height": height})
            for theme in ("dark", "light") if width == 375 else ("dark",):
                sidebar = open_settings(page, base, lang, theme)
                sidebar.get_by_test_id("settings-category-display").click()
                row = page.get_by_test_id("settings-language-row")
                selected = row.get_by_test_id(f"settings-segment-language-{lang}")
                expect(selected).to_have_css("flex-basis", "50%" if width < 500 else "25%")
                chips = chip_spacing(row)
                assert_chip_spacing(chips)
                assert len({chip["y"] for chip in chips}) == (2 if width < 500 else 1), chips
                if width < 500:
                    appearance = page.get_by_test_id("settings-segment-appearance-track").evaluate("""track => {
                      const boxes = [...track.querySelectorAll('[data-testid$="-visual"]')].map(chip => chip.getBoundingClientRect());
                      return { left: boxes[0].left, right: boxes.at(-1).right };
                    }""")
                    for y in {chip["y"] for chip in chips}:
                        line = [chip for chip in chips if chip["y"] == y]
                        assert len(line) == 2 and abs(line[0]["start"] - appearance["left"]) <= 1, (line, appearance)
                        assert abs(line[-1]["end"] - appearance["right"]) <= 1, (line, appearance)
                active = [chip for chip in chips if chip["pressed"]]
                assert len(active) == 1 and all(active[0]["background"] != chip["background"] for chip in chips if not chip["pressed"]), chips
                label = f"r1-{lang}-{width}-{theme}"
                results[label] = chips
                if width in (375, 834, 1210):
                    page.screenshot(path=output / f"{label}.png")


def verify_quota(page, base, output, results):
    for lang in SETTINGS:
        for width in (320, 375, 1210):
            page.set_viewport_size({"width": width, "height": 834 if width == 1210 else 812})
            for scene in ("claudePool", "settings"):
                if scene == "settings":
                    open_settings(page, base, lang).get_by_test_id("settings-category-backends").click()
                    area = page.get_by_test_id("settings-detail-backends")
                else:
                    page.goto(f"{base}{PREFIX}index.html?section=claudePool&theme=dark&lang={lang}")
                    area = page.get_by_test_id("claude-pool-review-safe-area")
                expect(area.get_by_test_id("provider-row-claude").first).to_be_visible(timeout=20000)
                selector = '[data-testid*="-reset-"]' if width < 500 else '[data-testid*="-label-row-"]'
                expect(area.locator(selector).first).to_be_visible(timeout=20000)
                measurements = area.evaluate("""area => [...area.querySelectorAll('[data-testid$="-grid"]')].flatMap(grid => {
                  const resets = [...grid.querySelectorAll('[data-testid*="-reset-"]')];
                  const columns = [...grid.children].map(column => column.getBoundingClientRect());
                  const y = [...grid.querySelectorAll('[data-testid*="-bar-"]')].map(bar => bar.getBoundingClientRect().top);
                  return y.length ? [{ resets: resets.map(el => ({ text: el.innerText, scroll: el.scrollWidth, width: el.clientWidth,
                    truncated: getComputedStyle(el).textOverflow === 'ellipsis' || getComputedStyle(el).webkitLineClamp !== 'none' })),
                    barSpread: Math.max(...y) - Math.min(...y),
                    overlap: columns.slice(1).some((column, index) => columns[index].right > column.left + 1) }] : [];
                })""")
                assert measurements and all(not row["overlap"] and row["barSpread"] <= 1 for row in measurements), measurements
                if width < 500:
                    resets = [reset for row in measurements for reset in row["resets"]]
                    assert resets and all(not reset["truncated"] and reset["scroll"] <= reset["width"] for reset in resets), resets
                copy = area.inner_text()
                assert "Clear" not in copy and "清除" not in copy, copy
                if scene == "claudePool" and width == 375:
                    if lang == "en":
                        assert re.search(r"Refreshed \d{2}:\d{2}", copy) and re.search(r"Resets \d{2}:\d{2}", copy), copy
                    if lang == "ja":
                        assert re.search(r"\d{2}:\d{2} に更新", copy), copy
                    if lang == "zh-Hans":
                        assert re.search(r"周[日一二三四五六] \d{2}:\d{2}", copy), copy
                label = f"r2-{lang}-{width}-{scene}"
                results[label] = measurements
                if width == 375 or (width == 1210 and lang == "en"):
                    page.screenshot(path=output / f"{label}.png")


def no_hangul(locator):
    expect(locator).to_be_visible(timeout=20000)
    copy = locator.evaluate("""element => [element.innerText, element.getAttribute('aria-label') || '',
      ...Array.from(element.querySelectorAll('[aria-label]'), child => child.getAttribute('aria-label'))]""")
    assert not any(re.search("[가-힣]", value) for value in copy), copy


def verify_usage_stats_model_picker(page, base, output, results):
    labels = {
        "en": ("Model", "All models", "Unknown provider"),
        "ja": ("モデル", "すべてのモデル", "プロバイダー未確認"),
        "zh-Hans": ("模型", "所有模型", "提供方未知"),
        "ko": ("모델", "모든 모델", "공급자 미확인"),
    }
    page.clock.set_fixed_time("2026-10-18T12:00:00+09:00")
    for lang, (model, all_models, unknown) in labels.items():
        for width, height in ((375, 812), (834, 1210)):
            page.set_viewport_size({"width": width, "height": height})
            page.goto(f"{base}{PREFIX}index.html?section=nativeSettings&entry=modal&theme=dark&lang={lang}&usageStats=fixture")
            page.get_by_test_id("settings-category-usage-stats").click()
            page.get_by_test_id("usage-stats-total-tokens").wait_for()
            filters = page.get_by_test_id("usage-stats-filters")
            trigger = filters.get_by_role("button", name=re.compile(rf"^{re.escape(model)}: "))
            expect(trigger).to_have_attribute("aria-label", f"{model}: {all_models}")
            trigger.click()
            picker = page.get_by_role("dialog").filter(has=page.get_by_role("textbox"))
            if lang != "ko":
                no_hangul(picker)
            picker.get_by_role("button", name=unknown, exact=True).click()
            expect(picker).to_be_hidden()
            expect(trigger).to_have_attribute("aria-label", f"{model}: {unknown}")
            after_pick = trigger.get_attribute("aria-label")
            if lang == "en" and width == 375:
                filters.scroll_into_view_if_needed()
                page.screenshot(path=output / "r8-en-usage-stats-model-375.png")
                page.set_viewport_size({"width": 320, "height": 700})
                expect(trigger).to_have_attribute("aria-label", f"{model}: {unknown}")
                label = trigger.get_by_text(unknown, exact=True)
                measure = label.evaluate("""label => {
                  const button = label.closest('[role="button"]');
                  const arrow = [...button.querySelectorAll('[aria-hidden="true"]')]
                    .find(element => element.textContent === '⌄').getBoundingClientRect();
                  const area = button.getBoundingClientRect();
                  const bounds = label.getBoundingClientRect();
                  const range = document.createRange();
                  range.selectNodeContents(label);
                  const lines = [...range.getClientRects()];
                  const style = getComputedStyle(label);
                  return { labelWidth: bounds.width, textWidth: range.getBoundingClientRect().width,
                    oneLine: lines.every(line => Math.abs(line.top - lines[0].top) < 1) &&
                      (style.webkitLineClamp === '1' || style.whiteSpace === 'nowrap'),
                    ellipsis: style.textOverflow === 'ellipsis' && style.overflowX === 'hidden',
                    arrowInside: arrow.left >= bounds.right && arrow.right <= area.right &&
                      arrow.top >= area.top && arrow.bottom <= area.bottom,
                    documentWidth: document.documentElement.scrollWidth };
                }""")
                assert 0 < measure["labelWidth"] < measure["textWidth"], measure
                assert measure["oneLine"] and measure["ellipsis"] and measure["arrowInside"], measure
                assert measure["documentWidth"] <= 320, measure
                filters.scroll_into_view_if_needed()
                page.screenshot(path=output / "r8-en-usage-stats-model-320.png")
                results["r8-en-320"] = measure
                page.set_viewport_size({"width": width, "height": height})
            trigger.click()
            picker.get_by_role("button", name=all_models, exact=True).click()
            expect(picker).to_be_hidden()
            row = page.get_by_test_id("usage-stats-model-row-unknown-provider")
            expect(row.get_by_text(unknown, exact=True)).to_be_visible()
            row.click()
            expect(trigger).to_have_attribute("aria-label", f"{model}: {unknown}")
            if lang == "en" and width == 834:
                filters.scroll_into_view_if_needed()
                page.screenshot(path=output / "r8-en-usage-stats-model-834.png")
            results[f"r8-{lang}-{width}"] = {"afterPick": after_pick, "afterRow": trigger.get_attribute("aria-label")}


def verify_tablet_search(page, base, output, results):
    url = f"{base}{PREFIX}index.html?section=entryShell&safeArea=fixture&theme=dark"
    search_checks["verify_tablet_search"](page, url, output, results, TABLET_MENU, SEARCH_PLACEHOLDER, no_hangul)


def verify_shell(page, base, output, results):
    empty = {"en": "No starred cards.", "ja": "スター付きのカードはありません。", "zh-Hans": "没有加星的卡片。"}
    card = {"en": "Cards", "ja": "カード", "zh-Hans": "卡片"}
    settings = {"en": "Settings", "ja": "設定", "zh-Hans": "设置"}
    search = {"en": "Search sessions and conversations", "ja": "セッションと会話を検索", "zh-Hans": "搜索会话和对话"}
    close_search = {"en": "Close search", "ja": "検索を閉じる", "zh-Hans": "关闭搜索"}
    for lang in empty:
        page.set_viewport_size({"width": 375, "height": 812})
        page.goto(f"{base}{PREFIX}index.html?section=entryShell&theme=dark&lang={lang}")
        page.get_by_test_id("phone-tab-FolderTab").click(timeout=20000)
        no_hangul(page.get_by_text(empty[lang], exact=True))
        page.screenshot(path=output / f"r5-{lang}-phone-folders.png")
        search_checks["verify_phone_search_filter"](page, SEARCH_PLACEHOLDER[lang], search[lang], no_hangul)
        open_settings(page, base, lang).get_by_test_id("settings-category-diagnostics").click()
        no_hangul(page.get_by_test_id("settings-widget-bridge-title"))
        widget = page.get_by_test_id("settings-widget-bridge")
        no_hangul(widget)
        widget.scroll_into_view_if_needed()
        page.screenshot(path=output / f"r5-{lang}-phone-diagnostics.png")
        for width, height in ((834, 1210), (1210, 834)):
            page.set_viewport_size({"width": width, "height": height})
            page.goto(f"{base}{PREFIX}index.html?section=entryShell&safeArea=fixture&theme=dark&lang={lang}")
            title = page.get_by_test_id("tablet-main-title")
            expect(title.get_by_role("heading", name=card[lang], exact=True)).to_be_visible(timeout=20000)
            label = f"r5-{lang}-ipad-{width}"
            sidebar = page.get_by_test_id("sidebar-main-list")
            menu = page.get_by_test_id("tablet-main-header").get_by_role("button", name=TABLET_MENU[lang], exact=True)
            if width == 834:
                page.screenshot(path=output / f"{label}-main.png")
                menu.click()
            expect(sidebar).to_be_in_viewport(ratio=0.97)
            daily = page.get_by_test_id("sidebar-daily-row")
            no_hangul(daily)
            no_hangul(page.get_by_test_id("sidebar-section-project"))
            no_hangul(page.get_by_test_id("sidebar-section-starred"))
            no_hangul(sidebar.get_by_text(empty[lang], exact=True))
            create = page.get_by_test_id("sidebar-new-root-folder").get_attribute("aria-label")
            assert create and not re.search("[가-힣]", create), create
            page.screenshot(path=output / f"{label}.png")
            field = page.get_by_test_id("session-search-input")
            if width == 834:
                daily.click()
                field = page.get_by_test_id("session-search-input").filter(visible=True).first
            expect(field).to_be_visible()
            expect(field).to_have_attribute("aria-label", search[lang])
            expect(field).to_have_attribute("placeholder", SEARCH_PLACEHOLDER[lang])
            no_hangul(field)
            field.click()
            desk_field = page.get_by_test_id("session-search-input").filter(visible=True).first
            expect(desk_field).to_have_attribute("aria-label", search[lang])
            close = page.get_by_test_id("search-desk-close")
            no_hangul(page.get_by_test_id("search-list-header"))
            if lang == "en" and width == 834:
                search_checks["capture_feed_search"](page, page.get_by_test_id("search-list-header"), desk_field, output / "r7-10b-en-ipad-834-feed-search-header.png")
            results[label] = {"title": card[lang], "newFolder": create, "search": search[lang], "close": close_search[lang]}
            if width == 834:
                desk_field.screenshot(path=output / f"{label}-search.png")
            close.click()
            if lang == "en":
                if width == 834:
                    menu.click()
                page.get_by_test_id("sidebar-settings-footer").get_by_text(settings[lang], exact=True).click()
                page.get_by_test_id("settings-category-display").click()
                page.get_by_test_id("settings-segment-language-zh-Hans").click()
                expect(page.get_by_test_id("settings-language-row").get_by_text("语言", exact=True)).to_be_visible()
                expect(title.get_by_text(card["zh-Hans"], exact=True)).to_have_count(1)
                expect(daily.get_by_text(card["zh-Hans"], exact=True)).to_have_count(1)
                expect(sidebar.get_by_text(empty["zh-Hans"], exact=True)).to_have_count(1)
                if width == 834:
                    page.get_by_test_id("settings-modal-close").click()
                    daily.click()
                    page.get_by_test_id("session-search-input").filter(visible=True).first.click()
                    field = page.get_by_test_id("session-search-input").filter(visible=True).first
                expect(field).to_have_attribute("aria-label", search["zh-Hans"])
                results[f"r5-ipad-live-{width}"] = True


def one_line(locator):
    expect(locator).to_be_visible(timeout=20000)
    return locator.evaluate("""element => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getClientRects().length;
    }""") == 1


def verify_tablet_card_view(page, base, output, results):
    copy = {
        "ko": ("메뉴", "기존 보기", "카드 보드", "보드 메뉴 닫기"),
        "en": ("Menu", "Classic view", "Card board", "Close board menu"),
        "ja": ("メニュー", "従来の表示", "カードボード", "ボードメニューを閉じる"),
        "zh-Hans": ("菜单", "原有视图", "卡片看板", "关闭看板菜单"),
    }
    for lang, (menu, existing, board, close) in copy.items():
        for width, height in ((680, 920), (834, 1210)):
            page.set_viewport_size({"width": width, "height": height})
            page.goto(f"{base}{PREFIX}index.html?section=entryShell&safeArea=fixture&theme=dark&lang={lang}")
            header = page.get_by_test_id("tablet-main-header")
            header.get_by_role("button", name=menu, exact=True).click(timeout=20000)
            sidebar = page.get_by_test_id("sidebar-main-list")
            expect(sidebar).to_be_in_viewport(ratio=0.97)
            sidebar.get_by_text("공개 예시 폴더 01", exact=True).click(timeout=20000)
            track = page.get_by_test_id("settings-segment-tablet-card-view-track")
            existing_button = track.get_by_role("button", name=existing, exact=True)
            board_button = track.get_by_role("button", name=board, exact=True)
            label = f"{lang}-tablet-card-view-{width}"
            results[label] = {}
            for selected, button in (("existing", existing_button), ("board", board_button)):
                button.click()
                expect(button).to_have_attribute("aria-pressed", "true")
                for option in ("existing", "board"):
                    assert one_line(track.get_by_test_id(f"settings-segment-tablet-card-view-{option}-label"))
                chips = chip_spacing(track)
                assert len(chips) == 2 and all(chip["left"] > 0 and chip["right"] > 0 for chip in chips), chips
                results[label][selected] = {**audit(track, label), "chips": chips}
                page.screenshot(path=output / f"{label}-{selected}.png")
            if width == 680:
                header.get_by_role("button", name=menu, exact=True).click()
                sidebar.get_by_test_id("sidebar-daily-row").click()
                header.get_by_test_id("board-header-overflow-button").click()
                expect(page.get_by_role("button", name=close, exact=True)).to_be_visible()


def verify_policy_and_persistent(page, base, output, results):
    page.set_viewport_size({"width": 375, "height": 812})
    open_settings(page, base, "ko").get_by_test_id("settings-category-review-policy").click()
    paragraph = page.get_by_text("이 목록에 추가한 출처에서 시작된 신규 세션은", exact=False)
    expect(paragraph).to_be_visible(timeout=20000)
    assert "\n" not in paragraph.text_content(), paragraph.text_content()
    paragraph.scroll_into_view_if_needed()
    page.screenshot(path=output / "r4-ko-review-policy-375.png")
    for width, height in ((375, 812), (390, 812), (834, 1210), (1210, 834)):
        page.set_viewport_size({"width": width, "height": height})
        row = open_settings(page, base, "ja").get_by_test_id("settings-category-persistent")
        assert one_line(row.get_by_text("常駐セッション", exact=True))
        row.click()
        heading = page.get_by_test_id("settings-modal-header").get_by_text("常駐セッション", exact=True)
        registered = page.get_by_test_id("persistent-sessions-list").get_by_text("登録済み", exact=True)
        assert one_line(heading) and one_line(registered)
        label = f"r6-ja-persistent-{width}"
        results[label] = True
        page.screenshot(path=output / f"{label}.png")


def planner_columns(page, base):
    results = {}
    for width in (320, 375):
        page.set_viewport_size({"width": width, "height": 812})
        page.goto(f"{base}{PREFIX}index.html?section=autoRefresh&manyCompleted=1")
        done = page.get_by_test_id("card-board-column-done").first
        expect(done).to_be_visible(timeout=20000)
        done.scroll_into_view_if_needed()
        roots = [done.get_by_test_id("settings-segment-completed-period-track")]
        for track in roots:
            expect(track.locator('[aria-pressed]').first).to_be_visible()
            track_id = track.get_attribute("data-testid")
            results[f"{width}-{track_id}"] = track.evaluate("""track => {
              const boxes = [...track.querySelectorAll('[aria-pressed]')].map(item => item.getBoundingClientRect());
              return Math.max(...boxes.map(box => boxes.filter(other => Math.abs(box.top - other.top) < 1).length));
            }""")
        page.goto(f"{base}{PREFIX}index.html?section=dialogues&folderSheet=settings")
        page.get_by_test_id("settings-segment-review-dialogue-folder-create").click(timeout=20000)
        page.get_by_label("선택한 다이얼로그 열기", exact=True).click()
        for field in ("folder-guidance", "folder-defaults"):
            track = page.get_by_test_id(f"settings-segment-{field}-track")
            expect(track.locator('[aria-pressed]').first).to_be_visible()
            results[f"{width}-{field}"] = track.evaluate("""track => {
              const boxes = [...track.querySelectorAll('[aria-pressed]')].map(item => item.getBoundingClientRect());
              return boxes.filter(box => Math.abs(box.top - boxes[0].top) < 1).length;
            }""")
    return results


def capture_round_two(browser, base, output, planner_baseline):
    context = browser.new_context(timezone_id="Asia/Seoul")
    context.route("**/*", lambda route: route.continue_() if route.request.url.startswith(base + "/") else route.abort())
    page = context.new_page()
    results = {}
    verify_language_rows(page, base, output, results)
    verify_quota(page, base, output, results)
    verify_tablet_search(page, base, output, results)
    verify_shell(page, base, output, results)
    verify_policy_and_persistent(page, base, output, results)
    verify_tablet_card_view(page, base, output, results)
    verify_usage_stats_model_picker(page, base, output, results)
    results["planner"] = planner_columns(page, base)
    assert results["planner"] == json.loads(planner_baseline.read_text()), results["planner"]
    context.close()
    return results


def capture(browser, base, output):
    results = {}
    for lang in SETTINGS:
        widths = (375, 320) if lang in LOGIN else (375,)
        for width in widths:
            context = browser.new_context(viewport={"width": width, "height": 812}, timezone_id="Asia/Seoul")
            context.route("**/*", lambda route: route.continue_() if route.request.url.startswith(base + "/") else route.abort())
            page = context.new_page()
            params = f"&theme=dark&lang={lang}"
            page.goto(f"{base}{PREFIX}index.html?section=nativeSettings&entry=modal{params}")
            sidebar = page.get_by_test_id("settings-category-sidebar")
            expect(sidebar.get_by_text(SETTINGS[lang], exact=True)).to_be_visible(timeout=20000)
            if lang != "ko":
                assert not re.search("[가-힣]", sidebar.inner_text()), sidebar.inner_text()
            name = f"{lang}-settings-{width}"
            results[name] = audit(sidebar, name)
            page.screenshot(path=output / f"{name}.png")
            sidebar.get_by_test_id("settings-category-display").click()
            language_row = page.get_by_test_id("settings-language-row")
            expect(language_row.get_by_text(LANGUAGE[lang], exact=True)).to_be_visible()
            expect(language_row.get_by_test_id(f"settings-segment-language-{lang}")).to_have_attribute("aria-pressed", "true")
            name = f"{lang}-language-{width}"
            results[name] = audit(page.get_by_test_id("settings-detail-display"), name)
            assert_chip_spacing(chip_spacing(language_row))
            page.screenshot(path=output / f"{name}.png")

            if lang == "en" and width == 375:
                option = language_row.get_by_test_id("settings-segment-language-ja")
                option.focus()
                page.keyboard.press("Enter")
                expect(language_row.get_by_text(LANGUAGE["ja"], exact=True)).to_be_visible()
                expect(option).to_be_focused()
                expect(option).to_have_attribute("aria-pressed", "true")
                page.keyboard.press("Tab")
                expect(language_row.get_by_test_id("settings-segment-language-zh-Hans")).to_be_focused()
                page.set_viewport_size({"width": 320, "height": 812})
                expect(option).to_have_attribute("aria-pressed", "true")
                results["language-keyboard-and-resize"] = audit(language_row, "language keyboard and resize")
                page.keyboard.press("Escape")
                expect(language_row).to_be_hidden()

                page.set_viewport_size({"width": 375, "height": 812})
                page.goto(f"{base}{PREFIX}index.html?section=nativeSettings&entry=modal&state=language-error{params}")
                page.get_by_test_id("settings-category-display").click(timeout=20000)
                language_row.get_by_test_id("settings-segment-language-ja").click()
                alert_harness = page.get_by_test_id("entry-shell-os-alert-harness")
                expect(alert_harness.get_by_text("Couldn’t save the language. Try again.")).to_be_visible()
                expect(language_row.get_by_test_id("settings-segment-language-en")).to_have_attribute("aria-pressed", "true")
                page.screenshot(path=output / "en-language-error-375.png")
                results["language-error"] = {"rolledBack": True, "alert": True}

            if lang in LOGIN:
                page.goto(f"{base}{PREFIX}index.html?section=login{params}")
                sign_in = page.get_by_test_id("login-safe-area")
                expect(sign_in.get_by_text(LOGIN[lang], exact=True)).to_be_visible(timeout=20000)
                assert not re.search("[가-힣]", sign_in.inner_text()), sign_in.inner_text()
                name = f"{lang}-login-{width}"
                results[name] = audit(sign_in, name)
                page.screenshot(path=output / f"{name}.png")

            if lang == "ja" and width == 375:
                page.goto(f"{base}{PREFIX}index.html?section=entryShell{params}")
                expect(page.get_by_test_id("phone-tab-SettingsTab")).to_be_visible(timeout=20000)
                expect(page.get_by_test_id("phone-tab-SettingsTab")).to_have_attribute("aria-label", "設定")
                page.get_by_test_id("phone-tab-DailyTab").click()
                expect(page.get_by_test_id("root-header-title-DailyTab")).to_have_text("カード")
                page.screenshot(path=output / "ja-sections-375.png")
                results["ja-sections-375"] = {"settingsTab": "設定", "cardHeader": "カード"}

            if lang == "zh-Hans":
                page.goto(f"{base}{PREFIX}index.html?section=claudePool{params}")
                account = page.get_by_test_id("claude-pool-review-safe-area")
                expect(account).to_be_visible(timeout=20000)
                expect(account.get_by_text(re.compile(r"\b\d{2}:\d{2}\b")).first).to_be_visible(timeout=20000)
                results["zh-Hans-accounts-375"] = {"clock": account.get_by_text(re.compile(r"\b\d{2}:\d{2}\b")).first.inner_text()}
                page.screenshot(path=output / "zh-Hans-accounts-375.png")
            context.close()
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", type=Path, required=True, help="Directory containing the component-review index.html")
    parser.add_argument("--output", type=Path, required=True, help="Directory for PNG captures and measurements")
    parser.add_argument("--planner-only", action="store_true", help="Measure the other evenRows callers on the baseline bundle")
    parser.add_argument("--tablet-search-only", action="store_true", help="Check tablet search placeholders")
    parser.add_argument("--usage-stats-only", action="store_true", help="Check usage statistics model selection")
    parser.add_argument("--planner-baseline", type=Path, help="Run round-two checks and compare planner columns to this JSON")
    parser.add_argument("--cards-only", action="store_true", help="Check card screens and the PAS report window")
    parser.add_argument("--cards-ko-only", action="store_true", help="Capture Korean card screens for pixel comparison")
    parser.add_argument("--cards-group", choices=("pas", "detail", "board"), help="Limit card checks to one group")
    parser.add_argument("--folders-only", action="store_true", help="Check folder and planner screens")
    parser.add_argument("--folders-review-only", action="store_true", help="Check card row names, context labels, diagnostic times and active folders")
    parser.add_argument("--folders-ko-only", action="store_true", help="Capture Korean folder screens for pixel comparison")
    parser.add_argument("--folders-operations", action="store_true", help="Measure focus, Tab, Esc and resize of folder dialogs")
    parser.add_argument("--folders-languages", default="ko", help="Comma-separated languages for --folders-operations (the base bundle has ko only)")
    parser.add_argument("--chat-only", action="store_true", help="Check chat, event, attachment and chat-ui screens")
    parser.add_argument("--chat-ko-only", action="store_true", help="Capture Korean chat screens for pixel comparison")
    parser.add_argument("--chat-compare", type=Path, help="Directory of earlier Korean chat captures to count differing pixels against")
    parser.add_argument("--chat-operations", action="store_true", help="Measure focus, Tab, Esc and resize of chat dialogs")
    parser.add_argument("--chat-languages", default="ko", help="Comma-separated languages for --chat-operations (the base bundle has ko only)")
    parser.add_argument("--chat-group", choices=("chat", "attachments", "controls", "runtime", "live-meta"), help="Limit chat checks to one group")
    parser.add_argument("--sessions-only", action="store_true", help="Check persistent session, search, new session and session card screens")
    parser.add_argument("--sessions-ko-only", action="store_true", help="Capture Korean session screens for pixel comparison")
    parser.add_argument("--sessions-compare", type=Path, help="Directory of earlier Korean session captures to count differing pixels against")
    parser.add_argument("--sessions-operations", action="store_true", help="Measure focus, Tab, Esc and resize of session dialogs")
    parser.add_argument("--sessions-languages", default="ko", help="Comma-separated languages for --sessions-operations (the base bundle has ko only)")
    parser.add_argument("--sessions-group", choices=("report", "usage", "sheet", "search", "cards", "misc"), help="Limit session checks to one group")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    failures = []
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(ReviewHandler, directory=args.bundle.resolve())) as server:
        worker = Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            with sync_playwright() as playwright:
                browser = playwright.chromium.launch()
                base = f"http://127.0.0.1:{server.server_port}"
                if args.sessions_only or args.sessions_ko_only or args.sessions_operations:
                    results = {}
                    site = f"{base}{PREFIX}index.html"
                    if args.sessions_ko_only:
                        session_checks["capture_korean"](browser, site, args.output, results, args.sessions_group, args.sessions_compare)
                    elif args.sessions_operations:
                        session_checks["operations"](browser, site, results, tuple(args.sessions_languages.split(",")))
                    else:
                        failures = session_checks["verify_sessions"](browser, site, args.output, results, args.sessions_group)
                elif args.chat_only or args.chat_ko_only or args.chat_operations:
                    results = {}
                    site = f"{base}{PREFIX}index.html"
                    if args.chat_ko_only:
                        chat_checks["capture_korean"](browser, site, args.output, results, args.chat_group, args.chat_compare)
                    elif args.chat_operations:
                        chat_checks["operations"](browser, site, results, tuple(args.chat_languages.split(",")))
                    else:
                        failures = chat_checks["verify_chat"](browser, site, args.output, results, args.chat_group)
                elif args.folders_only or args.folders_ko_only or args.folders_operations or args.folders_review_only:
                    results = {}
                    site = f"{base}{PREFIX}index.html"
                    if args.folders_ko_only:
                        folder_checks["capture_korean"](browser, site, args.output, results)
                    elif args.folders_review_only:
                        failures = folder_checks["verify_review"](browser, site, args.output, results)
                    elif args.folders_operations:
                        folder_checks["operations"](browser, site, results, tuple(args.folders_languages.split(",")))
                    else:
                        failures = folder_checks["verify_planner"](browser, site, args.output, results)
                elif args.cards_only or args.cards_ko_only:
                    results = {}
                    site = f"{base}{PREFIX}index.html"
                    if args.cards_ko_only:
                        card_checks["capture_korean"](browser, site, args.output, results, args.cards_group)
                    else:
                        failures = card_checks["verify_cards"](browser, site, args.output, results, args.cards_group)
                elif args.planner_only:
                    page = browser.new_page()
                    page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(base + "/") else route.abort())
                    results = planner_columns(page, base)
                elif args.tablet_search_only:
                    results = {}
                    verify_tablet_search(browser.new_page(), base, args.output, results)
                elif args.usage_stats_only:
                    context = browser.new_context(timezone_id="Asia/Seoul")
                    context.route("**/*", lambda route: route.continue_() if route.request.url.startswith(base + "/") else route.abort())
                    results = {}
                    verify_usage_stats_model_picker(context.new_page(), base, args.output, results)
                    context.close()
                elif args.planner_baseline:
                    results = capture_round_two(browser, base, args.output, args.planner_baseline)
                else:
                    results = capture(browser, base, args.output)
                browser.close()
        finally:
            server.shutdown()
            worker.join()
    report = "planner-before.json" if args.planner_only else "app-languages-r2.json" if args.planner_baseline else "app-languages.json"
    if args.usage_stats_only:
        report = "app-languages-r8.json"
    if args.cards_only or args.cards_ko_only:
        report = f"card-languages{'-ko' if args.cards_ko_only else ''}-{args.cards_group or 'all'}.json"
    if args.folders_only or args.folders_ko_only or args.folders_operations or args.folders_review_only:
        suffix = "-ko" if args.folders_ko_only else "-operations" if args.folders_operations else "-review" if args.folders_review_only else ""
        report = f"folder-languages{suffix}.json"
    if args.chat_only or args.chat_ko_only or args.chat_operations:
        suffix = "-ko" if args.chat_ko_only else "-operations" if args.chat_operations else ""
        report = f"chat-languages{suffix}-{args.chat_group or 'all'}.json"
    if args.sessions_only or args.sessions_ko_only or args.sessions_operations:
        suffix = "-ko" if args.sessions_ko_only else "-operations" if args.sessions_operations else ""
        report = f"session-languages{suffix}-{args.sessions_group or 'all'}.json"
    (args.output / report).write_text(json.dumps(results, ensure_ascii=False, indent=2) + "\n")
    print(f"Captured {len(results)} app language checks.")
    assert not failures, json.dumps(failures, ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main()
