import argparse
import gzip
import json
from collections import Counter
from pathlib import Path

from playwright.sync_api import sync_playwright
from card2571_perf_probe import LAUNCH_ARGS, P, PerfFake


TRACKING = {"StyleRecalcInvalidationTracking", "StyleInvalidatorInvalidationTracking"}
TIMELINE_ACTIONS = {"FunctionCall", "Layout", "EventDispatch", "ParseAuthorStyleSheet",
                    "UpdateLayoutTree", "ScheduleStyleRecalculation", "EvaluateScript"}


def describe_peak(events, peak, mark):
    thread = [e for e in events if (e["pid"], e["tid"]) == (peak["pid"], peak["tid"])]
    start = thread.index(peak)
    before = thread[:start]
    previous = next((e for e in reversed(before) if e["name"] == "UpdateLayoutTree"), None)
    since = previous["ts"] + previous["dur"] if previous else mark
    counts = Counter()
    reasons = Counter()
    kinds = Counter()
    for event in thread:
        if event["name"] not in TRACKING or not since <= event["ts"] < peak["ts"] + peak["dur"]:
            continue
        data = event["args"]["data"]
        reason = data.get("reason", "")
        node = data.get("nodeName", "")
        kinds[event["name"]] += 1
        reasons[reason] += 1
        counts[event["name"], reason, node, data.get("selectorPart", "")] += 1
    return {
        "ms": (peak["ts"] - mark) / 1000, "elementCount": peak["args"]["elementCount"],
        "previous": before[-1]["name"] if before else None,
        "previousAction": next((e["name"] for e in reversed(before) if e["name"] in TIMELINE_ACTIONS), None),
        "invalidationStartMs": (since - mark) / 1000,
        "invalidationEndMs": (peak["ts"] + peak["dur"] - mark) / 1000,
        "byType": kinds, "byReason": reasons,
        "targets": [dict(type=kind, reason=reason, nodeName=node, selectorPart=part, count=n)
                    for (kind, reason, node, part), n in counts.most_common(20)],
    }


def toggle_peaks(events, marks, condition, diag):
    if diag:
        with gzip.open(diag / f"{condition}.trace.json.gz", "wt", encoding="utf-8") as file:
            json.dump({"traceEvents": events}, file, ensure_ascii=False)
    events.sort(key=lambda e: e["ts"])
    updates = [e for e in events if e["name"] == "UpdateLayoutTree"]
    peaks = []
    windows = []
    for i, mark in enumerate(sorted(marks), 1):
        hits = [e for e in updates if 0 <= e["ts"] - mark < 1000000]
        peak = max(hits, key=lambda e: e["args"]["elementCount"], default=None)
        peaks.append(peak["args"]["elementCount"] if peak else None)
        if diag:
            windows.append(dict(toggle=i, markUs=mark,
                                updates=[dict(ms=(e["ts"] - mark) / 1000, elementCount=e["args"]["elementCount"])
                                         for e in hits],
                                peak=describe_peak(events, peak, mark) if peak else None))
    if diag:
        (diag / f"{condition}.json").write_text(json.dumps(windows, ensure_ascii=False, indent=2), encoding="utf-8")
    return peaks


def measure(page, condition, diag):
    session = page.context.new_cdp_session(page)
    events = []
    done = []
    session.on("Tracing.dataCollected", lambda data: events.extend(data["value"]))
    session.on("Tracing.tracingComplete", lambda _: done.append(True))
    categories = "devtools.timeline,blink.user_timing"
    if diag:
        categories += ",disabled-by-default-devtools.timeline.invalidationTracking"
    session.send("Tracing.start", {"categories": categories})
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
    return toggle_peaks(events, marks, condition, diag)


def sample(page, url, out, diag, number):
    page.add_init_script("requestAnimationFrame(function stop(){const b=document.querySelector('[data-testid=ci-pause]');if(!b) requestAnimationFrame(stop);else if(b.ariaPressed!=='true')b.click()})")
    P.open_app(page, {"base_url": url, "theme": "dark"}, PerfFake("L"))
    P.pause(page)
    P.select_card(page, "desk-3100", 3100)
    page.wait_for_function("document.querySelector('.lbl.orb:not([hidden])') && !__perf.engine.camera.flight", timeout=30000)
    page.wait_for_timeout(1200)
    page.screenshot(path=out / ("detail.png" if number == 1 else f"detail-{number}.png"))
    hud = page.locator(".constellation-hud")
    row = dict(sample=number, total=page.locator("*").count(), hud=hud.locator("*").count(),
               labels=hud.locator(".lbl.orb").count(), visible=hud.locator(".lbl.orb:not([hidden])").count())
    row["normalToggles"] = measure(page, "normal", diag)
    hud.evaluate("h => h.style.display = 'none'")
    page.wait_for_timeout(500)
    row["hiddenToggles"] = measure(page, "hidden", diag)
    row["normal"] = max(n for n in row["normalToggles"] if n is not None)
    row["hidden"] = max(n for n in row["hiddenToggles"] if n is not None)
    row["delta"] = row["normal"] - row["hidden"]
    row["G-A"] = row["hud"] <= 1600 and 0 < row["labels"] == row["visible"] <= 10
    return row


def run(browser, url, out, diagnostics):
    rows = []
    for number in range(1, 4):
        diag = out / "diag" / str(number) if diagnostics else None
        if diag:
            diag.mkdir(parents=True, exist_ok=True)
        page = browser.new_page()
        try:
            row = sample(page, url, out, diag, number)
        finally:
            page.close()
        if not rows:
            print(*row, sep="\t")
        print(*row.values(), sep="\t", flush=True)
        rows.append(row)
    middle = sorted(rows, key=lambda r: r["delta"])[1]
    limit = middle["hud"] * .1
    result = dict(samples=rows, medianDelta=middle["delta"], medianSample=middle["sample"], limit=limit)
    result["G-A"] = all(r["G-A"] for r in rows)
    result["G-B"] = middle["delta"] <= limit
    print("중앙값", middle["delta"], "문턱", limit, "G-A", result["G-A"], "G-B", result["G-B"])
    (out / "run.json").write_text(json.dumps(result, indent=2))
    return result["G-A"] and result["G-B"]


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--diag", action="store_true", help="무효화 진단과 원본 추적을 --out 아래 diag에 저장")
    args = parser.parse_args()
    out = args.out
    out.mkdir(parents=True, exist_ok=True)
    server, url = P.start_server()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(args=LAUNCH_ARGS)
            passed = run(browser, url, out, args.diag)
            browser.close()
    finally:
        server.shutdown()
    raise SystemExit(int(not passed))
