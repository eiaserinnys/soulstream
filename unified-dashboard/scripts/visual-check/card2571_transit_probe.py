"""Constellation 카드 전환과 r22를 같은 화면 크기에서 측정한다."""
import argparse
import json
from datetime import datetime, timezone
from pathlib import Path

from playwright.sync_api import sync_playwright

import card2571_perf_page as page_tools
from card2571_perf_probe import CARDS, LAUNCH_ARGS, PerfFake

INIT = """(() => {
  const stats = window.transit = {frames: [], urls: 0, invisible: 0, rects: 0};
  function pause() {
    const button = document.querySelector('[data-testid=ci-pause],#pause');
    if (!button || !stats.frames.length) requestAnimationFrame(pause);
    else if (button.getAttribute('aria-pressed') === 'false' || button.textContent === '정지') button.click();
  }
  requestAnimationFrame(pause);
  function wrap(proto, key, inspect) {
    const original = proto[key];
    proto[key] = function(...args) {
      inspect.apply(this, args);
      return original.apply(this, args);
    };
  }
  let draws = 0, lines = 0;
  const gl = WebGL2RenderingContext.prototype;
  for (const key of ['drawArrays','drawElements','drawArraysInstanced','drawElementsInstanced']) {
    wrap(gl, key, function(mode) {
      draws++;
      if (mode === this.LINE_STRIP) lines++;
    });
  }
  wrap(gl, 'fenceSync', () => {
    if (draws) stats.frames.push({draws, lines, progress: window.__perf?.engine?.camera.flight?.progress});
    draws = lines = 0;
  });
  wrap(HTMLCanvasElement.prototype, 'toDataURL', () => stats.urls++);
  wrap(Element.prototype, 'animate', function() {
    if (getComputedStyle(this).opacity === "0") stats.invisible++;
  });
  wrap(Element.prototype, 'getBoundingClientRect', () => stats.rects++);
})()"""

QUIET = """() => new Promise((resolve, reject) => {
  let prev = -1, quiet = 0, ticks = 0;
  function step() {
    const count = transit.frames.length;
    quiet = count === prev ? quiet + 1 : 0;
    prev = count;
    if (count && quiet >= 36) resolve();
    else if (++ticks > 360) reject(Error('화면 정착 실패'));
    else requestAnimationFrame(step);
  }
  step();
})"""


def measure(page, url, shape, args):
    ref = shape == "r22"
    if shape == "L":
        page.clock.install()
    page.add_init_script(INIT)
    cdp = page.context.new_cdp_session(page)
    if ref:
        number, _ = page_tools.r22_largest_card(args.r22)
        page_tools.open_r22(page, args.r22)
        page.wait_for_function("document.querySelector('#pause').textContent === '재생'")
        search, result, close = "#search", "#matches .result", "#detail .close"
    else:
        key, number = CARDS[shape]
        page_tools.open_app(page, {"base_url": url}, PerfFake(shape))
        page.wait_for_function("document.querySelector('[data-testid=ci-pause]').getAttribute('aria-pressed') === 'true'")
        search = "[data-testid=ci-search-input]"
        result = f"[data-testid=ci-search-result-card-{key}]"
        close = "[data-card-close]"
    page.locator(search).fill(str(number))
    page.locator(result).first.wait_for()
    page.evaluate(QUIET)
    page.evaluate("transit.frames = []; transit.rects = 0")
    if shape == "L":
        page.clock.pause_at(datetime.fromtimestamp(page.evaluate("Date.now()") / 1000 + 5, timezone.utc))
    start = page_tools.cdp_metrics(cdp)
    page.locator(result).first.evaluate("button => button.click()")
    if shape == "L":
        page.wait_for_selector('.ci-right [data-slot="frame-loading"]', state="attached")
        page.clock.fast_forward(240)
        page.screenshot(path=args.out / "shots/L-flight.png")
        page.clock.resume()
    page.locator(close).first.wait_for()
    page.evaluate(QUIET)
    entered = page_tools.cdp_metrics(cdp)
    stats = page.evaluate("transit")
    frame = stats["frames"][-1]
    if not frame["lines"]:
        raise ValueError(f"{shape} 궤도선 없음")
    if not ref:
        page.screenshot(path=args.out / f"shots/{shape}-detail.png")
    page.evaluate("transit.frames = []; transit.invisible = 0")
    before = page_tools.cdp_metrics(cdp)
    page.locator(close).first.evaluate("button => button.click()")
    page.evaluate(QUIET)
    end = page_tools.cdp_metrics(cdp)
    return dict(draws=frame["draws"], lines=frame["lines"], invisible=page.evaluate("transit.invisible"),
                urls=stats["urls"], styles=page_tools.delta(before, end, "RecalcStyleCount"),
                rects=stats["rects"], enter=round(page_tools.delta(start, entered, "TaskDuration") * 1000, 2),
                exit=round(page_tools.delta(before, end, "TaskDuration") * 1000, 2),
                progress=[f.get("progress") for f in stats["frames"]])


def report(data, args):
    old = json.loads(args.before.read_text()) if args.before else {}
    rows = ["| 항목 | L 전 | L 후 | R 전 | R 후 | r22 |", "|:--|--:|--:|--:|--:|--:|"]
    limits = {"draws": 30, "lines": 2, "invisible": 0, "urls": 0}
    labels = ["T1 전체 호출", "T1 선 호출", "T2 투명 퇴장", "T3 toDataURL",
              "닫기 RecalcStyleCount", "진입 getBoundingClientRect", "진입 TaskDuration (ms)", "닫기 TaskDuration (ms)"]
    passed = True
    for key, label in zip([*limits, "styles", "rects", "enter", "exit"], labels):
        cells = [label]
        for shape in ("L", "R"):
            value = data[shape][key]
            if key in limits:
                ok = value <= limits[key]
                passed &= ok
                value = f"{value} {'통과' if ok else '미달'}"
            cells.extend([str(old.get(shape, {}).get(key, "·")), str(value)])
        rows.append("| " + " | ".join(cells + [str(data["r22"][key])]) + " |")
    table = "\n".join(rows) + "\n"
    (args.out / "transit.md").write_text(table)
    print(table)
    return passed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--gate", action="store_true")
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--r22", type=Path, required=True)
    parser.add_argument("--before", type=Path)
    args = parser.parse_args()
    (args.out / "shots").mkdir(parents=True, exist_ok=True)
    data = {}
    server, url = page_tools.start_server()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(args=LAUNCH_ARGS)
            for shape in ("L", "R", "r22"):
                page = browser.new_page(viewport={"width": 1440, "height": 900})
                data[shape] = measure(page, url, shape, args)
                print(shape, data[shape], flush=True)
                page.close()
            browser.close()
        (args.out / "result.json").write_text(json.dumps(data, ensure_ascii=False, indent=2))
        return 0 if report(data, args) or not args.gate else 1
    except Exception as error:
        print("측정 무효", error)
        return 2
    finally:
        server.shutdown()


if __name__ == "__main__":
    raise SystemExit(main())
