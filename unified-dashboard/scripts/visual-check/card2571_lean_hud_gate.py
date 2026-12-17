import argparse
import json
from pathlib import Path

from playwright.sync_api import sync_playwright
from card2571_perf_probe import LAUNCH_ARGS, P, PerfFake


def measure(page):
    session = page.context.new_cdp_session(page)
    events = []
    done = []
    session.on("Tracing.dataCollected", lambda data: events.extend(data["value"]))
    session.on("Tracing.tracingComplete", lambda _: done.append(True))
    session.send("Tracing.start", {"categories": "devtools.timeline,blink.user_timing"})
    for _ in range(4):
        page.get_by_test_id("ci-inspector-toggle").evaluate("b => {performance.mark('toggleHUD'); b.click()}")
        page.wait_for_timeout(1000)
    session.send("Tracing.end")
    for _ in range(100):
        if done:
            break
        page.wait_for_timeout(50)
    session.detach()
    marks = [e["ts"] for e in events if e["name"] == "toggleHUD"]
    assert done and len(marks) == 4
    return max(e["args"]["elementCount"] for e in events if e["name"] == "UpdateLayoutTree"
               and any(0 <= e["ts"] - t < 1000000 for t in marks))


def run(page, url, out):
    page.add_init_script("requestAnimationFrame(function stop(){const b=document.querySelector('[data-testid=ci-pause]');if(!b) requestAnimationFrame(stop);else if(b.ariaPressed!=='true')b.click()})")
    P.open_app(page, {"base_url": url, "theme": "dark"}, PerfFake("L"))
    P.pause(page)
    P.select_card(page, "desk-3100", 3100)
    page.wait_for_function("document.querySelector('.lbl.orb:not([hidden])') && !__perf.engine.camera.flight", timeout=30000)
    page.wait_for_timeout(1200)
    page.screenshot(path=out / "detail.png")
    hud = page.locator(".constellation-hud")
    row = dict(total=page.locator("*").count(), hud=hud.locator("*").count(),
               labels=hud.locator(".lbl.orb").count(), visible=hud.locator(".lbl.orb:not([hidden])").count())
    row["normal"] = measure(page)
    hud.evaluate("h => h.style.display = 'none'")
    page.wait_for_timeout(500)
    row["hidden"] = measure(page)
    row["delta"] = row["normal"] - row["hidden"]
    row["G-A"] = row["hud"] <= 1600 and 0 < row["labels"] == row["visible"] <= 10
    row["G-B"] = row["delta"] <= row["hud"] * .1
    print(*row, sep="\t")
    print(*row.values(), sep="\t")
    (out / "run.json").write_text(json.dumps(row, indent=2))
    return row["G-A"] and row["G-B"]


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, required=True)
    out = parser.parse_args().out
    out.mkdir(parents=True, exist_ok=True)
    server, url = P.start_server()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(args=LAUNCH_ARGS)
            passed = run(browser.new_page(), url, out)
            browser.close()
    finally:
        server.shutdown()
    raise SystemExit(int(not passed))
