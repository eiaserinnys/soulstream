"""Constellation 선택과 해제 입력부터 첫 비행 프레임 제출까지 측정한다."""
import argparse
import json
import subprocess
from pathlib import Path
from statistics import median

from playwright.sync_api import sync_playwright

import card2571_perf_page as scene
from card2571_perf_probe import LAUNCH_ARGS, PerfFake


INIT = """() => {
  const gl = WebGL2RenderingContext.prototype, fence = gl.fenceSync;
  gl.fenceSync = function(...args) {
    const result = fence.apply(this, args);
    if (window.measuring && __perf.engine.camera.flight?.progress > 0) {
      performance.mark("hitch-motion");
      window.measuring = false;
    }
    const sample = window.openFrames;
    if (sample?.active) {
      const now = performance.now();
      sample.max = Math.max(sample.max, now - sample.last);
      sample.last = now;
      sample.active = !!__perf.engine.camera.flight;
    }
    return result;
  };
}"""

PRESS = """([route, id]) => {
  const engine = __perf.engine;
  const row = document.querySelector('.v3-card-rail-row[data-card-id="'+id+'"]');
  const close = document.querySelector('[data-card-close]');
  const canvas = document.querySelector('[data-testid=constellation-canvas]');
  const point = engine.points[engine.models.findIndex(m => m.system.cardId === id)];
  window.measuring = true;
  const input = performance.mark("hitch-input");
  if (route !== "Esc" && route !== "닫기")
    window.openFrames = {active: true, last: input.startTime, max: 0};
  if (route === "별") {
    const [clientX, clientY] = point;
    for (const type of ["pointerdown","pointerup"])
      canvas.dispatchEvent(new PointerEvent(type,{clientX,clientY,pointerId:1,pointerType:"mouse",bubbles:true}));
  } else if (route === "Esc") {
    document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",code:"Escape",bubbles:true}));
  } else if (route === "닫기") close.click();
  else row.click();
}"""


def metrics(events):
    start = next(e for e in events if e["name"] == "hitch-input")
    thread = [e for e in events if (e["pid"], e["tid"]) == (start["pid"], start["tid"])]
    begin = start["ts"]
    motion = next((e["ts"] for e in thread if e["name"] == "hitch-motion"), None)
    end = min(motion or begin + 1000000, begin + 1000000)
    window = [e for e in thread if begin <= e["ts"] < end and "dur" in e]
    styles = [e for e in window if e["name"] == "UpdateLayoutTree"]
    layouts = [e for e in window if e["name"] == "Layout"]
    tasks = [e["dur"] for e in thread if e["name"] == "RunTask" and "dur" in e and
             e["ts"] < end and e["ts"] + e.get("dur", 0) > begin]
    return dict(styles=len(styles), styleMs=sum(e["dur"] for e in styles)/1000,
                layouts=len(layouts), taskMs=max(tasks)/1000, motionMs=(end-begin)/1000,
                submitted=motion is not None and motion <= end,
                largest=max(layouts, key=lambda e: e["dur"], default=None))


def measure(page, cdp, route, key):
    events = []
    done = []
    cdp.on("Tracing.dataCollected", collect := lambda data: events.extend(data["value"]))
    cdp.once("Tracing.tracingComplete", lambda _: done.append(True))
    cdp.send("Tracing.start", {"categories": "-*,blink.user_timing,devtools.timeline,"
              "disabled-by-default-devtools.timeline,disabled-by-default-devtools.timeline.stack"})
    print("측정",key,route,flush=True)
    page.evaluate(PRESS, [route, key])
    opening = route not in ("닫기", "Esc")
    page.wait_for_function("""([id,open]) => {
      const e = __perf.engine;
      return (open ? e.models[e.selected]?.system.cardId === id : e.selected < 0)
        && !!document.querySelector('[data-card-close]') === open && !e.camera.flight;
    }""", arg=[key, opening], timeout=120000)
    page.wait_for_timeout(300)
    cdp.send("Tracing.end")
    for _ in range(100):
        if done:
            break
        page.wait_for_timeout(50)
    cdp.remove_listener("Tracing.dataCollected", collect)
    if not done:
        raise TimeoutError("추적 종료 실패")
    sample = metrics(events)
    if opening:
        sample["maxFrameMs"] = page.evaluate("openFrames.max")
    print(key, route, {k:v for k,v in sample.items() if k != "largest"}, flush=True)
    return sample


def run(browser, url, shape, key):
    page = browser.new_page(viewport={"width": 1440, "height": 900})
    scene.open_app(page, {"base_url": url}, PerfFake(shape))
    page.evaluate(INIT)
    page.wait_for_function("() => __perf.engine.points.length && !__perf.engine.camera.flight")
    page.wait_for_timeout(750)
    cdp = page.context.new_cdp_session(page)
    samples = {}
    for route in ["첫 열기", "Esc"] + ["행", "Esc", "별", "닫기"] * 3:
        sample = measure(page, cdp, route, key)
        if route == "Esc" and "행" not in samples:
            continue
        samples.setdefault(route, []).append(sample)
    page.close()
    return samples


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--gate", action="store_true")
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    sha = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
    server, url = scene.start_server()
    data = {}
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(args=LAUNCH_ARGS)
            for shape, key in [("R", "desk-3016"), ("L", "desk-3100")]:
                data[shape] = run(browser, url, shape, key)
                (args.out / "run.json").write_text(json.dumps(data, ensure_ascii=False, indent=2))
            browser.close()
    finally:
        server.shutdown()
    lines = [f"# {sha}", "", "첫 움직임 미관측 시 1000ms로 집계", "",
             "|장면|입력|스타일 횟수|스타일 ms|레이아웃 횟수|최장 작업 ms|첫 움직임 ms|비행 중 최장 프레임 간격 ms|",
             "|:--|:--|--:|--:|--:|--:|--:|--:|"]
    failures = []
    for shape, routes in data.items():
        for route, rows in routes.items():
            values = [median(r[k] for r in rows) for k in
                      ("styles", "styleMs", "layouts", "taskMs", "motionMs")]
            gap = f"{median(r['maxFrameMs'] for r in rows):.1f}" if "maxFrameMs" in rows[0] else "—"
            lines.append(f"|{shape}|{route}|" + "|".join(f"{v:.1f}" for v in values) + f"|{gap}|")
            if route in ("Esc", "닫기") and values[0] > 16:
                failures.append(f"{shape} {route} {values[0]}")
    result = "H1 실패 " + ", ".join(failures) if failures else "H1 통과"
    (args.out / "summary.md").write_text("\n".join([*lines, "", result, ""]))
    print(result)
    return int(args.gate and bool(failures))


if __name__ == "__main__":
    raise SystemExit(main())
