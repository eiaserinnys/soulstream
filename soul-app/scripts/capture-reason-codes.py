#!/usr/bin/env python3
"""Capture app model reasons, a refused card start, and weekly headroom rows in the component-review bundle."""

import argparse
import re
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright

PREFIX = "/assets/ios-components/"
HANGUL = re.compile(r"[가-힣]")
EXPECTED = {
    "session-model": ["7-day Fable used up"],
    "model-reasons": ["7-day limit used up", "Rejected by 5-hour limit", "Rejected by 7-day limit", "Key not set"],
    "start-refused": ["Couldn’t start the card. Run it again in the same assignee session."],
    "headroom": ["Fable has 12.5% left", "7 days has 12.5% left"],
}
SCENES = {
    "session-model": "sample=session-create&reasonSample=model",
    "model-reasons": "sample=execution-picker",
    "start-refused": "sample=card-status&reasonSample=startRefused",
}
# 폰 375는 모든 장면, 고친 두 화면(주간 여유, 카드 상태)은 ui-design의 세 폭도 찍는다.
FRAMES = ((375, 812, tuple(SCENES)), (390, 844, ("start-refused",)), (834, 1210, ("start-refused",)),
          (1210, 834, ("start-refused",)))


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


def reason_lines(page, texts):
    lines = []
    for text in texts:
        found = page.get_by_text(text, exact=False).first
        expect(found).to_be_visible(timeout=30000)
        lines.append(found.inner_text())
    return lines


def capture_headroom(page, base, output, shots, width):
    page.goto(f"{base}{PREFIX}index.html?section=nativeSettings&entry=modal&state=pas-headroom-name&theme=light&lang=en",
              wait_until="domcontentloaded")
    page.get_by_test_id("settings-category-persistent").click(timeout=30000)
    page.get_by_test_id("persistent-session-review-pas-2").click(timeout=30000)
    account = page.get_by_test_id("persistent-editor-area-account")
    expect(account).to_be_visible(timeout=30000)
    for expected in EXPECTED["headroom"]:
        row = account.get_by_text(expected, exact=True).first
        expect(row).to_be_visible(timeout=30000)
    account.get_by_text(EXPECTED["headroom"][0], exact=True).evaluate("element => element.scrollIntoView({block: 'center'})")
    page.wait_for_timeout(700)
    overflow = page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
    assert overflow <= 0, f"headroom: horizontal overflow {overflow}px"
    file = f"en-app-headroom-{width}.png"
    page.screenshot(path=str(output / file), animations="disabled")
    shots.append(file)


def capture(page, base, output, shots, width, scenes):
    for name in scenes:
        page.goto(f"{base}{PREFIX}index.html?section=dialogues&{SCENES[name]}&theme=light&lang=en", wait_until="domcontentloaded")
        if name == "session-model":
            page.get_by_test_id("succession-execution-disclosure").click(timeout=30000)
            row = page.get_by_test_id("succession-selection-model")
            expect(row).to_contain_text(EXPECTED[name][0], timeout=30000)
            row.scroll_into_view_if_needed()
            hidden = row.evaluate("""element => [...element.querySelectorAll('div')]
              .filter(node => getComputedStyle(node).webkitLineClamp !== 'none' && node.scrollHeight > node.clientHeight + 1)
              .map(node => node.textContent)""")
            assert not hidden, f"{name}: model reason cut off {hidden!r}"
        lines = reason_lines(page, EXPECTED[name])
        if name == "start-refused":
            expect(page.get_by_text(EXPECTED[name][0])).to_have_count(1)
        for line, expected in zip(lines, EXPECTED[name]):
            # 검수 픽스처의 에이전트와 모델 이름은 한국어라 사유가 시작하는 곳부터 본다.
            reason = line[line.index(expected):]
            assert not HANGUL.search(reason), f"{name}: Korean text in reason {line!r}"
        if name == "model-reasons":
            page.get_by_text("Key not set").first.evaluate("element => element.scrollIntoView({block: 'center'})")
        page.wait_for_timeout(700)
        overflow = page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
        assert overflow <= 0, f"{name}: horizontal overflow {overflow}px"
        file = f"en-app-{name}-{width}.png"
        page.screenshot(path=str(output / file), animations="disabled")
        shots.append(file)
        print(name, lines)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", type=Path, required=True, help="Directory containing the component-review index.html")
    parser.add_argument("--output", type=Path, required=True, help="Directory for PNG captures")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    shots = []
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(ReviewHandler, directory=args.bundle.resolve())) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as playwright:
                browser = playwright.chromium.launch()
                base = f"http://127.0.0.1:{server.server_port}"
                for width, height, scenes in FRAMES:
                    context = browser.new_context(locale="en-US", timezone_id="Asia/Seoul", viewport={"width": width, "height": height})
                    context.route("**/*", lambda route: route.continue_() if route.request.url.startswith(base + "/") else route.abort())
                    capture(context.new_page(), base, args.output.resolve(), shots, width, scenes)
                    capture_headroom(context.new_page(), base, args.output.resolve(), shots, width)
                    context.close()
                browser.close()
        finally:
            server.shutdown()
    print("\n".join(shots))


if __name__ == "__main__":
    main()
