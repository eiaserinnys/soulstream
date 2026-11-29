#!/usr/bin/env python3
"""Capture shared library copy (chat captions, card board states, weekly usage) in the app component-review bundle."""

import argparse
import re
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright

PREFIX = "/assets/ios-components/"
SCENES = (
    ("chat", "section=chat", {"en": ["Turn complete"]}, ["턴 완료"], 'text=Turn complete'),
    ("board", "section=board", {"en": ["Awaiting review", "On hold"]}, ["드래프트", "실행 중", "검수 대기"], None),
    ("weekly-usage", "section=claudePoolPas", {"en": []}, ["갱신 대기 중"], '[data-testid^="persistent-session-weekly-usage-row-"]'),
)
HANGUL = re.compile(r"[가-힣]")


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


def capture(page, base, lang, width, output, shots):
    for name, query, expected, korean, focus in SCENES:
        page.set_viewport_size({"width": width, "height": 812})
        page.goto(f"{base}{PREFIX}index.html?{query}&theme=light&lang={lang}", wait_until="domcontentloaded")
        body = page.locator("body")
        for text in expected[lang]:
            expect(body).to_contain_text(text, timeout=30000)
        if focus:
            target = page.locator(focus).first
            expect(target).to_be_visible(timeout=30000)
            target.scroll_into_view_if_needed()
            assert not HANGUL.search(target.inner_text()), f"{lang} {width} {name}: Korean text in {target.inner_text()!r}"
        page.wait_for_timeout(500)
        visible = body.inner_text()
        leftovers = [text for text in korean if text in visible]
        assert not leftovers, f"{lang} {width} {name}: Korean shared copy {leftovers}"
        overflow = page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
        assert overflow <= 0, f"{lang} {width} {name}: horizontal overflow {overflow}px"
        file = f"{lang}-app-{name}-{width}.png"
        page.screenshot(path=str(output / file), animations="disabled")
        shots.append(file)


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
                context = browser.new_context(locale="en-US", timezone_id="Asia/Seoul")
                context.route("**/*", lambda route: route.continue_() if route.request.url.startswith(base + "/") else route.abort())
                capture(context.new_page(), base, "en", 375, args.output.resolve(), shots)
                context.close()
                browser.close()
        finally:
            server.shutdown()
    print("\n".join(shots))


if __name__ == "__main__":
    main()
