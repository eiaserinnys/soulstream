"""Constellation 첫 진입부터 첫 완성 프레임 제출까지 측정한다."""
import argparse
from pathlib import Path

from playwright.sync_api import sync_playwright

from card2571_perf_fixtures import PerfFake
from card2571_perf_page import open_app, start_server

ENTRY = """(() => {
  const entry = window.entry = {tasks: []};
  new PerformanceObserver(list => {
    for (const task of list.getEntries()) {
      if (!entry.first || task.startTime < entry.first) entry.tasks.push(task.duration);
    }
  }).observe({type: 'longtask', buffered: true});
  const gl = WebGL2RenderingContext.prototype;
  const fence = gl.fenceSync;
  gl.fenceSync = function(...args) {
    const result = fence.apply(this, args);
    if (!entry.first && this.canvas.matches('[data-testid="constellation-canvas"]')) {
      entry.first = performance.now();
      entry.ready = performance.getEntriesByName('constellation-ready').at(-1)?.startTime;
      const pixels = new Uint8Array(128 * 128 * 4);
      this.readPixels(this.drawingBufferWidth / 2 - 64, this.drawingBufferHeight / 2 - 64,
        128, 128, this.RGBA, this.UNSIGNED_BYTE, pixels);
      entry.colors = new Set(new Uint32Array(pixels.buffer)).size;
    }
    return result;
  };
})();"""


def measure(browser, url, out):
    errors = []
    page = browser.new_page()
    page.on("console", lambda msg: errors.append(msg.text) if msg.type == "error" else None)
    page.add_init_script(ENTRY)
    open_app(page, {"base_url": url}, PerfFake("R"))
    page.wait_for_function("() => window.entry.first")
    page.screenshot(path=out / "galaxy.png")
    result = page.evaluate("() => ({...window.entry, errors: window.__perf.errors})")
    errors.extend(result["errors"])
    if errors or page.locator(".constellation-failure:visible").count() or result["colors"] <= 1:
        raise RuntimeError((errors, result))
    tasks = result["tasks"]
    summary = (
        "# Constellation 첫 진입\n\n"
        f"엔진 준비 {result['ready']:.1f}ms, 첫 그림 제출 {result['first']:.1f}ms\n\n"
        f"첫 그림 전 긴 작업 {len(tasks)}개, 최장 {max(tasks, default=0):.1f}ms\n\n"
        f"캔버스 중앙 128×128 영역에서 색상 {result['colors']}개 확인\n"
    )
    (out / "summary.md").write_text(summary, encoding="utf-8")
    print(summary)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    server, base_url = start_server()
    try:
        with sync_playwright() as playwright:
            chromium = playwright.chromium.launch(args=["--enable-unsafe-swiftshader"])
            measure(chromium, base_url, args.out)
            chromium.close()
    finally:
        server.shutdown()
        server.server_close()
