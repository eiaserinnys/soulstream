#!/usr/bin/env python3
"""Capture the translated app shell with the public component-review bundle."""

import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
from threading import Thread

from playwright.sync_api import expect, sync_playwright

PREFIX = "/assets/ios-components/"
SETTINGS = {"ko": "화면과 배경", "en": "Display and background", "ja": "画面と背景", "zh-Hans": "显示与背景"}
LANGUAGE = {"ko": "언어", "en": "Language", "ja": "言語", "zh-Hans": "语言"}
LOGIN = {"en": "Sign in with Google", "ja": "Google でログイン"}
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
                page.screenshot(path=output / "en-language-error-375.png")
                page.keyboard.press("Escape")
                expect(alert_harness).to_be_hidden()
                expect(language_row.get_by_test_id("settings-segment-language-en")).to_have_attribute("aria-pressed", "true")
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
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(ReviewHandler, directory=args.bundle.resolve())) as server:
        worker = Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            with sync_playwright() as playwright:
                browser = playwright.chromium.launch()
                results = capture(browser, f"http://127.0.0.1:{server.server_port}", args.output)
                browser.close()
        finally:
            server.shutdown()
            worker.join()
    (args.output / "app-languages.json").write_text(json.dumps(results, ensure_ascii=False, indent=2) + "\n")
    print(f"Captured {len(results)} app language checks.")


if __name__ == "__main__":
    main()
