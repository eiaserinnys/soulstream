#!/usr/bin/env python3
"""Chat answer display parts visual check (RN web component review bundle) — card #1964.

Launch method
-------------
1. Export the review bundle once from the repo root:
       npm --prefix soul-app run export:components
2. Run with only the output directory:
       python3 -P soul-app/scripts/visual-check/review_chat_ui_display.py --out <folder>

The script serves unified-dashboard/dist itself on an ephemeral local port, answers
/api/attachments/<id>/content with generated PNGs (landscape, portrait) and never
contacts a node. It opens ?section=chatUiRenderer&sample=display&doc=<key> — the shared
documents in packages/chat-ui/fixtures/display-documents.ts drawn by the real phone
ChatScreen, tablet ChatPane and PAS manuscript — on these surfaces:

  phone 390 and 360, tablet 1366, PAS manuscript 390; each in light and dark.

Assertions, per surface and theme:
  - no element of the answer sticks out of the answer frame horizontally
    (scrollWidth plus every descendant rectangle; the table's own horizontal
    scroller and invisible measuring copies are excluded)
  - after scrolling the 8-column table to its right end, its first column is still
    the topmost element at its own position
  - on 360 and 390 the 4-column flow is transposed; on the wide surface the 3-column
    comparison sits side by side and the flow is not transposed
  - no text sized by a measured width (bar values and labels, table cells) is
    ellipsized beyond 0.05px or, in a non-wrap table cell, broken onto a second line,
    unless it reached its cap (bar label 40%, first column 48%, wrap column 224)
  - the top tick of the percent line that reaches 120 reads 120 or more
  - badge glyphs measured in screenshot pixels match the light or dark tone token
    (warn → warningText, bad → errorText, good → success)
  - the image part's picture loads from /api/attachments/... (naturalWidth > 0)

Any failed check exits non-zero and writes checks.json next to the captures.
"""
from __future__ import annotations

import argparse
import functools
import http.server
import io
import json
import re
import struct
import threading
import urllib.parse
import zlib
from pathlib import Path

from PIL import Image
from playwright.sync_api import Page, sync_playwright

REPO_ROOT = Path(__file__).resolve().parents[3]
DIST_ROOT = REPO_ROOT / "unified-dashboard" / "dist"
DOCS = ["qResources", "qDiagrams", "qLists", "media", "qOverflow", "qMixed"]
SURFACES = [
    {"name": "phone", "width": 390, "height": 2400, "manuscript": False, "narrow": True},
    {"name": "phone", "width": 360, "height": 2400, "manuscript": False, "narrow": True},
    {"name": "tablet", "width": 1366, "height": 2000, "manuscript": False, "narrow": False},
    {"name": "pas", "width": 390, "height": 2400, "manuscript": True, "narrow": True},
]
TONES = {
    "light": {"warn": "#8a4f00", "bad": "#c01e1e", "good": "#34c759"},
    "dark": {"warn": "#FFCA66", "bad": "#FF6B6B", "good": "#4CAF50"},
}
BADGES = [("qDiagrams", "검수 대기", "warn"), ("qOverflow", "초과", "bad"), ("qOverflow", "정상", "good")]
RICH = '[data-testid="chat-ui-rich"]'
TABLE_WRAP_WIDTH = 224
TABLE_FIRST_COLUMN_SHARE = 0.48
MEASURED_CUT_TOLERANCE = 0.05


def png(width: int, height: int, colors: tuple[tuple[int, int, int], tuple[int, int, int]]) -> bytes:
    rows = b"".join(
        b"\x00" + b"".join(bytes(colors[(x // 40 + y // 40) % 2]) for x in range(width)) for y in range(height))
    chunk = lambda kind, data: struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b""))


PICTURES = {
    "landscape": png(640, 360, ((74, 158, 255), (220, 232, 248))),
    "portrait": png(360, 640, ((52, 199, 89), (226, 246, 231))),
}


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format: str, *args: object) -> None:  # noqa: A002
        pass

    def do_GET(self) -> None:  # noqa: N802
        match = re.fullmatch(r"/api/attachments/([^/]+)/content", urllib.parse.urlsplit(self.path).path)
        if match:
            body = PICTURES.get(urllib.parse.unquote(match.group(1)))
            if body is None:
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_GET()


def start_server() -> tuple[http.server.ThreadingHTTPServer, str]:
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=str(DIST_ROOT)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"http://127.0.0.1:{server.server_address[1]}/assets/ios-components/index.html"


def page_url(base: str, surface: dict, theme: str, doc: str) -> str:
    query = {"section": "chatUiRenderer", "sample": "display", "doc": doc, "theme": theme}
    if surface["manuscript"]:
        query["presentation"] = "manuscript"
    return f"{base}?{urllib.parse.urlencode(query)}"


def record(result: dict, check: str, scene: str, passed: bool, detail: object) -> None:
    result["checks"].append({"check": check, "scene": scene, "passed": passed, "detail": detail})
    if not passed:
        result["failures"].append({"check": check, "scene": scene, "detail": detail})


OVERFLOW_JS = """sel => {
  const root = [...document.querySelectorAll(sel)].pop();
  if (!root) return { found: false };
  const frame = root.getBoundingClientRect();
  const hidden = el => { for (let node = el; node && node !== root; node = node.parentElement) {
    if (getComputedStyle(node).opacity === '0') return true; } return false; };
  const offenders = [];
  for (const el of root.querySelectorAll('*')) {
    if (el.closest('[data-testid^="chat-ui-table-scroll-"]') || el.closest('svg') && el.tagName !== 'svg' || hidden(el)) continue;
    const rect = el.getBoundingClientRect();
    if (!rect.width && !rect.height) continue;
    if (rect.left < frame.left - 1 || rect.right > frame.right + 1)
      offenders.push({ tag: el.tagName, testid: el.getAttribute('data-testid'), text: (el.textContent || '').slice(0, 40),
        left: Math.round(rect.left - frame.left), right: Math.round(rect.right - frame.right) });
  }
  const clipped = [];
  for (const el of root.querySelectorAll('*')) {
    if (hidden(el) || el.closest('svg') || ![...el.childNodes].some(node => node.nodeType === 3 && node.textContent.trim())) continue;
    const style = getComputedStyle(el);
    if (style.textOverflow === 'ellipsis' || style.webkitLineClamp !== 'none' && style.webkitLineClamp) continue;
    const rect = el.getBoundingClientRect();
    const parent = el.parentElement.getBoundingClientRect();
    if (!el.closest('[data-testid^="chat-ui-table-scroll-"]') && (rect.right > parent.right + 1 || rect.left < parent.left - 1)) {
      clipped.push({ text: (el.textContent || '').slice(0, 40), outOfParentBy: Math.round(Math.max(rect.right - parent.right, parent.left - rect.left)) }); continue; }
    if (el.scrollWidth > el.clientWidth + 1) { clipped.push({ text: (el.textContent || '').slice(0, 40), overBy: el.scrollWidth - el.clientWidth }); continue; }
    for (let box = el.parentElement; box && box !== root.parentElement; box = box.parentElement) {
      const overflow = getComputedStyle(box).overflowX;
      if (overflow === 'visible') continue;
      if (overflow === 'auto' || overflow === 'scroll') break;
      const edge = box.getBoundingClientRect();
      if (rect.right > edge.right + 1 || rect.left < edge.left - 1)
        clipped.push({ text: (el.textContent || '').slice(0, 40), overBy: Math.round(Math.max(rect.right - edge.right, edge.left - rect.left)) });
      break;
    }
  }
  return { found: true, clipped: clipped.slice(0, 8), scrollWidth: root.scrollWidth, clientWidth: root.clientWidth, width: Math.round(frame.width), offenders: offenders.slice(0, 8) };
}"""


MEASURED_CUT_JS = """([sel, wrapWidth, firstShare, tolerance]) => {
  const root = [...document.querySelectorAll(sel)].pop();
  const answer = root.getBoundingClientRect().width;
  const hidden = el => { for (let node = el; node && node !== root; node = node.parentElement) {
    if (getComputedStyle(node).opacity === '0') return true; } return false; };
  const sizedBox = el => { for (let node = el, depth = 0; node && node !== root && depth < 4; node = node.parentElement, depth++)
    if (/px$/.test(node.style.width)) return node; return null; };
  const natural = el => {
    const clone = el.cloneNode(true);
    Object.assign(clone.style, { width: 'auto', maxWidth: 'none', minWidth: '0', position: 'absolute', visibility: 'hidden',
      whiteSpace: 'nowrap', webkitLineClamp: 'none', display: 'inline-block' });
    document.body.appendChild(clone); const width = clone.getBoundingClientRect().width; clone.remove(); return width;
  };
  const lines = el => { const range = document.createRange(); range.selectNodeContents(el);
    return new Set([...range.getClientRects()].filter(rect => rect.width > 0).map(rect => Math.round(rect.bottom))).size; };
  const atCap = (el, box) => {
    const width = box.getBoundingClientRect().width;
    if (box.closest('[data-testid^="chat-ui-table-fixed-"]')) return width >= answer * firstShare - 1;
    if (box.style.width === `${wrapWidth}px`) return true;
    if (el.style.maxWidth.endsWith('%')) return el.getBoundingClientRect().width >= parseFloat(el.style.maxWidth) / 100 * el.parentElement.getBoundingClientRect().width - 1;
    return false;
  };
  const cut = [];
  for (const el of root.querySelectorAll('*')) {
    if (el.closest('svg') || ![...el.childNodes].some(node => node.nodeType === 3 && node.textContent.trim()) || hidden(el)) continue;
    const style = getComputedStyle(el);
    if (style.webkitLineClamp && style.webkitLineClamp !== 'none') continue;
    const box = sizedBox(el);
    if (!box || atCap(el, box)) continue;
    const text = (el.textContent || '').slice(0, 40);
    const width = el.getBoundingClientRect().width;
    if (style.textOverflow === 'ellipsis') {
      const full = natural(el);
      if (full > width + tolerance) cut.push({ kind: 'ellipsis', text, box: +width.toFixed(2), natural: +full.toFixed(2) });
    } else if (box.closest('[data-testid^="chat-ui-table-"]') && lines(el) > 1) {
      cut.push({ kind: 'wrapped', text, box: +width.toFixed(2), natural: +natural(el).toFixed(2), lines: lines(el) });
    }
  }
  return cut.slice(0, 8);
}"""


def open_doc(page: Page, base: str, surface: dict, theme: str, doc: str) -> bool:
    page.goto(page_url(base, surface, theme, doc))
    try:
        page.locator(RICH).last.wait_for(state="visible", timeout=30_000)
    except Exception:  # noqa: BLE001
        return False
    page.evaluate("document.fonts.ready")
    page.wait_for_timeout(900)
    return True


def capture(page: Page, out: Path, name: str) -> str:
    rect = page.locator(RICH).last.bounding_box()
    path = out / f"{name}.png"
    pad = 12
    page.screenshot(path=str(path), animations="disabled", full_page=True, clip={
        "x": max(0, rect["x"] - pad), "y": max(0, rect["y"] - pad), "width": rect["width"] + pad * 2, "height": rect["height"] + pad * 2})
    return str(path)


def badge_pixels(page: Page, label: str, expected: str) -> dict:
    chip = page.locator(RICH).last.get_by_text(re.compile(r"^\S?\s?" + re.escape(label) + r"$")).first
    chip.scroll_into_view_if_needed()
    chip.evaluate("""el => {
      const scroller = el.closest('[data-testid^="chat-ui-table-scroll-"]');
      if (!scroller) return;
      const fixed = scroller.parentElement.previousElementSibling.getBoundingClientRect();
      scroller.scrollLeft += el.getBoundingClientRect().left - fixed.right - 8;
    }""")
    page.wait_for_timeout(200)
    shot = Image.open(io.BytesIO(chip.screenshot(animations="disabled"))).convert("RGB")
    target = tuple(int(expected[i:i + 2], 16) for i in (1, 3, 5))
    close = sum(1 for pixel in shot.get_flattened_data() if sum((a - b) ** 2 for a, b in zip(pixel, target)) ** 0.5 <= 24)
    return {"label": label, "expected": expected, "matchingPixels": close}


def run_scene(page: Page, base: str, surface: dict, theme: str, out: Path, result: dict) -> None:
    scene = f"{surface['name']}-{surface['width']}-{theme}"
    page.set_viewport_size({"width": surface["width"], "height": surface["height"]})
    for doc in DOCS:
        opened = open_doc(page, base, surface, theme, doc)
        record(result, "답변이 부품으로 그려짐", f"{scene}/{doc}", opened, {"doc": doc})
        if not opened:
            continue
        try:
            check_doc(page, surface, theme, doc, scene, out, result)
        except Exception as error:  # noqa: BLE001
            record(result, "검사 실행", f"{scene}/{doc}", False, {"error": str(error)[:300]})


def check_doc(page: Page, surface: dict, theme: str, doc: str, scene: str, out: Path, result: dict) -> None:
    overflow = page.evaluate(OVERFLOW_JS, RICH)
    record(result, "답변 틀 밖 가로 넘침 없음", f"{scene}/{doc}",
           overflow["scrollWidth"] <= overflow["clientWidth"] + 1 and not overflow["offenders"], overflow)
    record(result, "말줄임 없이 잘린 글 없음", f"{scene}/{doc}", not overflow["clipped"], overflow["clipped"])
    cut = page.evaluate(MEASURED_CUT_JS, [RICH, TABLE_WRAP_WIDTH, TABLE_FIRST_COLUMN_SHARE, MEASURED_CUT_TOLERANCE])
    record(result, "측정 폭 때문에 잘린 글 없음", f"{scene}/{doc}", not cut, cut)
    result["captures"].append(capture(page, out, f"{scene}-{doc}"))

    if doc == "qOverflow":
        ticks = [float(re.sub(r"[^0-9.\-]", "", text) or "nan") for text in page.locator('[data-testid="chat-ui-line-tick"]').all_inner_texts()]
        record(result, "% 꺾은선 맨 위 눈금이 120 이상", f"{scene}/{doc}", bool(ticks) and max(ticks) >= 120, {"ticks": ticks})
        flow = page.locator('[data-testid="chat-ui-flow-w_flow"]').get_attribute("aria-valuetext")
        expected = "transposed" if surface["narrow"] else "wide"
        record(result, "4열 흐름 전치", f"{scene}/{doc}", flow == expected, {"value": flow, "expected": expected})
        scroller = page.locator('[data-testid="chat-ui-table-scroll-w_table"]')
        scroller.evaluate("el => { el.scrollLeft = el.scrollWidth; el.dispatchEvent(new Event('scroll')); }")
        page.wait_for_timeout(300)
        first = page.evaluate("""() => {
          const fixed = document.querySelector('[data-testid="chat-ui-table-fixed-w_table"]');
          const scroller = document.querySelector('[data-testid="chat-ui-table-scroll-w_table"]');
          const cell = fixed.querySelector('div');
          const rect = cell.getBoundingClientRect();
          const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
          return { scrollLeft: scroller.scrollLeft, overflowing: scroller.scrollWidth > scroller.clientWidth + 1,
            firstColumnOnTop: fixed.contains(hit), text: (cell.textContent || '').slice(0, 20) };
        }""")
        record(result, "표를 민 뒤에도 첫 열이 보임", f"{scene}/{doc}",
               first["firstColumnOnTop"] and (first["scrollLeft"] > 0 or not first["overflowing"]), first)
        result["captures"].append(capture(page, out, f"{scene}-{doc}-table-scrolled"))
    if doc == "qDiagrams" and not surface["narrow"]:
        direction = page.locator('[data-testid="chat-ui-compare-q_compare3"]').evaluate("el => getComputedStyle(el).flexDirection")
        record(result, "넓은 폭에서 비교가 나란히", f"{scene}/{doc}", direction == "row", {"flexDirection": direction})
    if doc == "media":
        page.wait_for_timeout(1200)
        pictures = page.evaluate("""() => ['landscape', 'portrait'].map(id => {
          const root = document.querySelector(`[data-testid="chat-ui-image-${id}"]`);
          const imgs = root ? [...root.querySelectorAll('img')] : [];
          return { id, images: imgs.map(img => ({ src: img.currentSrc || img.src, naturalWidth: img.naturalWidth })) };
        })""")
        loaded = all(any("/api/attachments/" in image["src"] and image["naturalWidth"] > 0 for image in entry["images"]) for entry in pictures)
        record(result, "그림 부품의 그림이 실제로 그려짐", f"{scene}/{doc}", loaded, pictures)
        capture(page, out, f"{scene}-{doc}")
        if scene == "phone-390-light":
            check_image_states(page, surface, theme, out, scene, result)
    for badge_doc, label, tone in BADGES:
        if badge_doc != doc:
            continue
        measured = badge_pixels(page, label, TONES[theme][tone])
        record(result, f"배지 {tone} 색이 {theme} 토큰과 맞음", f"{scene}/{doc}", measured["matchingPixels"] >= 6, measured)


def check_image_states(page: Page, surface: dict, theme: str, out: Path, scene: str, result: dict) -> None:
    """Loading (response held) and failure (500) of the landscape picture, each on its own page so no route outlives it."""
    base = page.url.split("?")[0]
    for state, handler in (("loading", lambda route: None), ("failed", lambda route: route.fulfill(status=500, body="fail"))):
        probe = page.context.browser.new_page(locale="ko-KR", timezone_id="Asia/Seoul")
        try:
            probe.set_viewport_size({"width": surface["width"], "height": surface["height"]})
            probe.route("**/api/auth/status", lambda route: route.fulfill(status=200, content_type="application/json", body='{"authenticated":true}'))
            probe.route("**/api/attachments/landscape/content**", handler)
            probe.goto(page_url(base, surface, theme, "media"))
            probe.locator(RICH).last.wait_for(state="visible", timeout=30_000)
            probe.wait_for_timeout(1500)
            root = probe.locator('[data-testid="chat-ui-image-landscape"]')
            if state == "loading":
                shown = root.locator('[data-testid="chat-image-loading"]').count() > 0
                record(result, "그림을 기다리는 동안 틀 안에 진행 표시", f"{scene}/media", shown, {"spinner": shown})
            else:
                text = root.inner_text()
                record(result, "그림을 못 받으면 틀 안에 실패 안내", f"{scene}/media", "불러오지 못함" in text, {"text": text[:80]})
            capture(probe, out, f"{scene}-media-image-{state}")
        finally:
            probe.close()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", required=True, help="capture output directory")
    parser.add_argument("--scene", action="append", help="only run scenes like phone-390-light (repeatable)")
    args = parser.parse_args()
    out = Path(args.out).resolve()
    out.mkdir(parents=True, exist_ok=True)
    result: dict = {"checks": [], "failures": [], "captures": []}
    server, base = start_server()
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
