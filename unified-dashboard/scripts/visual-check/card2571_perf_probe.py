#!/usr/bin/env python3
"""카드 #2571 Constellation 은하 성능 프로브 (G1~G7).

기준선:
  python3 unified-dashboard/scripts/visual-check/card2571_perf_probe.py --record \
    --r22 /home/eias/haniel-root/workspace/.local/tmp/card2571/research-visual/source/r22-index.html \
    --baseline /home/eias/haniel-root/workspace/.local/tmp/card2571/card2571-perf/perf/baseline.json \
    --out /home/eias/haniel-root/workspace/.local/tmp/card2571/card2571-perf/perf/baseline-run
검증:
  python3 unified-dashboard/scripts/visual-check/card2571_perf_probe.py --gate --r22 <r22-index.html> \
    --baseline <baseline.json> --out <run 폴더>
"""
from __future__ import annotations

import argparse
import json
import statistics
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import Error as PlaywrightError, sync_playwright  # noqa: E402
import card2571_perf_page as P  # noqa: E402
from card2571_perf_fixtures import PerfFake, message_of  # noqa: E402

UPDATES = 50
LAUNCH_ARGS = [
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
    "--enable-unsafe-swiftshader",
]
CARDS = {"R": ("desk-3018", 3018), "L": ("desk-3100", 3100)}


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def event_for(session_id: str, ordinal: int, preview: str, event_id: int) -> dict:
    return {
        "type": "session_updated", "agent_session_id": session_id, "last_event_id": event_id,
        "updated_at": now_iso(),
        "last_message": {"type": "assistant_message", "preview": preview, "timestamp": now_iso()},
    }


def emit(page, session_id: str, ordinal: int, prefix: str = "성능 갱신", event_id: int | None = None):
    page.evaluate("([sid, event]) => window.__perf.emitCatalog('session_updated', event, event.id)",
                  [session_id, event_for(session_id, ordinal, f"{prefix} {ordinal:03d} — 위성 메시지가 바뀌었습니다", event_id or 1000 + ordinal)])


def reset(page):
    page.evaluate("""() => {
      const perf = window.__perf;
      perf.fences = 0; perf.rects = 0; perf.qsa = 0; perf.obstacleQsa = 0; perf.engineUpdates = 0;
      perf.resetHud();
    }""")


def hud_snapshot(page) -> dict:
    return page.evaluate("() => window.__perf.snapshotHud()")


def counters(page) -> dict:
    return page.evaluate("""() => ({
      fences: window.__perf.fences, rects: window.__perf.rects, qsa: window.__perf.qsa,
      obstacleQsa: window.__perf.obstacleQsa, engineUpdates: window.__perf.engineUpdates,
      updateMs: window.__perf.updateMs, updateMax: window.__perf.updateMax,
      engineAttached: window.__perf.engineAttached,
    })""")


def camera(page):
    return page.evaluate("() => window.__perf.camera()")


def choose_target(page, fake: PerfFake, card_id: str | None = None) -> dict | None:
    items = P.visible_label_sids(page)
    if card_id:
        items.sort(key=lambda item: fake.by_id.get(item.get("sid") or "", {}).get("card_id") != card_id)
    for item in items:
        sid = item.get("sid")
        if sid and sid in fake.by_id:
            return fake.by_id[sid]
        name = (item.get("name") or "").strip()
        if name in fake.by_name:
            return fake.by_name[name]
    return None


def measure_idle(page, cdp, ms: int) -> dict:
    reset(page)
    before = P.cdp_metrics(cdp)
    started = time.monotonic()
    page.wait_for_timeout(ms)
    elapsed = time.monotonic() - started
    after = P.cdp_metrics(cdp)
    seen = counters(page)
    seen["hud"] = hud_snapshot(page)
    seen["task"] = P.delta(before, after, "TaskDuration")
    seen["elapsed"] = elapsed
    return seen


def measure_updates(page, cdp, fake: PerfFake, card_id: str | None = None) -> dict:
    target = choose_target(page, fake, card_id)
    if not target:
        return {"valid": False, "error": "보이는 위성 레이블을 찾지 못했다"}
    sid = target["agent_session_id"]
    idle = measure_idle(page, cdp, 2000)
    reset(page)
    found = page.evaluate("([sid, name]) => window.__perf.watchLabel(sid, name)", [sid, target["display_name"]])
    before = P.cdp_metrics(cdp)
    started = time.monotonic()
    emit_total = 0.0
    for index in range(1, UPDATES + 1):
        sent = time.monotonic()
        emit(page, sid, index, event_id=2000 + index)
        emit_total += time.monotonic() - sent
        page.wait_for_timeout(200)
    page.wait_for_timeout(350)
    elapsed = time.monotonic() - started
    after = P.cdp_metrics(cdp)
    seen = counters(page)
    hud = hud_snapshot(page)
    expected = [f"성능 갱신 {index:03d} — 위성 메시지가 바뀌었습니다" for index in range(1, UPDATES + 1)]
    matched = 0
    for text in hud["texts"]:
        if matched < len(expected) and text == expected[matched]:
            matched += 1
    task = P.delta(before, after, "TaskDuration")
    idle_rate = idle["task"] / idle["elapsed"] if idle["elapsed"] else 0
    net = max(0.0, task - idle_rate * elapsed)
    return {
        "valid": True, "sid": sid, "iris": target["display_name"], "elapsed": elapsed,
        "task": task, "idle_task": idle["task"], "idle_rate": idle_rate,
        "net_task": net, "net_per_update": net / UPDATES,
        "raw_per_update": task / UPDATES,
        "script": P.delta(before, after, "ScriptDuration"), "style": P.delta(before, after, "RecalcStyleDuration"),
        "layout": P.delta(before, after, "LayoutDuration"),
        "hud": hud, "fences": seen["fences"], "engineUpdates": seen["engineUpdates"],
        "update_ms": seen["updateMs"], "update_max": seen["updateMax"],
        "emit_ms": emit_total / UPDATES,
        "long_frames": page.evaluate("() => window.__perf.longFrames"),
        "long_tasks": page.evaluate("() => window.__perf.longTasks"),
        "label_found": found, "texts_matched": matched, "texts_expected": len(expected),
        "hud_texts": hud["texts"][:6],
    }


def settle_g2(page) -> dict:
    return page.evaluate("""() => new Promise(resolve => {
      const perf = window.__perf;
      const start = performance.now();
      let quiet;
      const finish = settled => {
        clearTimeout(quiet);
        clearTimeout(deadline);
        perf.hudObserver?.disconnect();
        resolve({settled, elapsedMs: performance.now() - start, hud: perf.snapshotHud()});
      };
      const deadline = setTimeout(() => finish(false), 20000);
      const restart = () => {
        clearTimeout(quiet);
        quiet = setTimeout(() => finish(true), 1000);
      };
      if (perf.resetHud(restart)) restart();
      else finish(false);
    })""")


def measure_g2(page, fake: PerfFake) -> dict:
    result = {"settling": {"cardless": settle_g2(page)}}
    if not result["settling"]["cardless"]["settled"]:
        return result
    reset(page)
    for index in range(UPDATES):
        emit(page, f"perf-plain-{index:04d}", index + 1, prefix="카드 없는 갱신", event_id=3000 + index)
        page.wait_for_timeout(10)
    page.wait_for_timeout(500)
    result["cardless"] = {"hud": hud_snapshot(page), **counters(page)}
    holders = [row for row in fake.by_id.values() if row["card_id"] == "desk-3101"]
    result["settling"]["other_card"] = settle_g2(page)
    if not result["settling"]["other_card"]["settled"]:
        return result
    reset(page)
    for index in range(UPDATES):
        emit(page, holders[index % len(holders)]["agent_session_id"], index + 1, prefix="다른 카드 갱신", event_id=4000 + index)
        page.wait_for_timeout(10)
    page.wait_for_timeout(500)
    result["other_card"] = {"hud": hud_snapshot(page), **counters(page)}
    return result


def measure_g4(page, cdp, card_id: str, number: int) -> dict:
    P.select_card(page, card_id, number)
    P.pause(page)
    page.wait_for_timeout(2500)
    idle = measure_idle(page, cdp, 3000)
    reset(page)
    before_camera = camera(page)
    point = P.canvas_point(page)
    page.mouse.move(point["x"], point["y"])
    page.mouse.down()
    for index in range(1, 13):
        page.mouse.move(point["x"] + index * 7, point["y"] + index * 2)
        page.wait_for_timeout(20)
    during = {**counters(page), "camera": camera(page)}
    page.mouse.up()
    page.wait_for_timeout(250)
    after = {**counters(page), "camera": camera(page)}
    return {"idle": idle, "drag": {"before": before_camera, "during": during, "after": after,
                                   "during_fences": during["fences"], "after_fences": after["fences"]}}


def measure_rotation(page, cdp, r22: bool) -> dict:
    before = P.cdp_metrics(cdp)
    counter = "window.__r22.fences" if r22 else "window.__perf.fences"
    fences_before = page.evaluate(f"() => {counter}")
    started = time.monotonic()
    P.drag_r22(page) if r22 else P.drag(page)
    elapsed = time.monotonic() - started
    after = P.cdp_metrics(cdp)
    fences = page.evaluate(f"() => {counter}") - fences_before
    return {
        "task": P.delta(before, after, "TaskDuration"), "fences": fences, "elapsed": elapsed,
        "per_submission": P.delta(before, after, "TaskDuration") / fences if fences else None,
        "script": P.delta(before, after, "ScriptDuration"), "style": P.delta(before, after, "RecalcStyleDuration"),
        "layout": P.delta(before, after, "LayoutDuration"),
        "style_count": P.delta(before, after, "RecalcStyleCount"),
    }


def median(values):
    values = [value for value in values if value is not None]
    return statistics.median(values) if values else None


def pairs(app_page, app_cdp, r22_page, r22_cdp, rounds) -> list[dict]:
    result = []
    for _ in range(rounds):
        r22_page.bring_to_front()
        ref = measure_rotation(r22_page, r22_cdp, True)
        app_page.bring_to_front()
        app = measure_rotation(app_page, app_cdp, False)
        result.append({"app": app, "r22": ref})
    return result


def pair_summary(sample: list[dict]) -> dict:
    styles = []
    ratios = []
    counts = []
    for pair in sample:
        app, ref = pair["app"], pair["r22"]
        if not app["fences"] or not ref["fences"]:
            continue
        ratios.append((app["task"] / app["fences"]) / (ref["task"] / ref["fences"]))
        if ref["style"]:
            styles.append(app["style"] * ref["fences"] / ref["style"] / app["fences"])
        counts.append(app["fences"] / ref["fences"])
    return {
        "style_ratio": median(styles) if len(styles) == len(sample) else None,
        "task_ratio": median(ratios), "submission_ratio": median(counts),
        "app_per_submission": median([pair["app"]["per_submission"] for pair in sample]),
        "r22_per_submission": median([pair["r22"]["per_submission"] for pair in sample]),
        "app_fences": median([pair["app"]["fences"] for pair in sample]),
        "r22_fences": median([pair["r22"]["fences"] for pair in sample]),
        "pairs": sample,
    }


def measure_pas(page, fake: PerfFake) -> dict:
    pas_id = fake.pas_sessions[0]["session_id"]
    deadline = time.time() + 20
    while time.time() < deadline:
        if pas_id in page.evaluate("() => window.__perf.detailIds()"):
            break
        page.wait_for_timeout(250)
    connected = pas_id in page.evaluate("() => window.__perf.detailIds()")
    reset(page)
    page.evaluate("([sid]) => window.__perf.emitDetail(sid, 'history_sync', {type: 'history_sync', last_event_id: 50, is_live: true}, 50)", [pas_id])
    page.wait_for_timeout(500)
    reset(page)
    page.wait_for_timeout(700)
    reset(page)
    page.evaluate("([sid]) => window.__perf.emitDetail(sid, 'text_start', {type: 'text_start', timestamp: 1, streamIdentity: 'perf-stream', liveSeq: 1, liveTextMode: 'append'}, 51)", [pas_id])
    for index in range(1, 101):
        page.evaluate("""([sid, seq, text]) => window.__perf.emitDetail(sid, 'text_delta',
          {type: 'text_delta', timestamp: seq, text, streamIdentity: 'perf-stream', liveSeq: seq + 1, liveTextMode: 'append'}, seq + 51)""",
                      [pas_id, index, f"조각 {index:03d} "])
        page.wait_for_timeout(100)
    page.wait_for_timeout(300)
    seen = counters(page)
    seen["hud"] = hud_snapshot(page)
    seen["connected"] = connected
    seen["text_seen"] = page.evaluate("() => (document.querySelector('[data-testid=\"ci-pas-dock\"]')?.textContent || '').includes('조각 100')")
    return seen


def open_pages(browser, r22_path: Path, shapes):
    server, url = P.start_server()
    pages, fakes = {}, {}
    for shape in shapes:
        pages[shape] = browser.new_page()
        fakes[shape] = PerfFake(shape)
        P.open_app(pages[shape], {"base_url": url, "theme": "dark"}, fakes[shape])
    r22 = browser.new_page()
    P.open_r22(r22, r22_path)
    return server, pages, fakes, r22


def webgl_ok(page) -> bool:
    return page.evaluate("""() => {
      const failure = document.querySelector('.constellation-failure');
      return Boolean(window.__perf && window.__perf.webgl) && !(failure && failure.checkVisibility());
    }""")


def stage(text: str):
    print(f"[probe] {time.strftime('%H:%M:%S')} {text}", flush=True)


def measure_outside(app_l, fake_l):
    stage("G9")
    cdp = app_l.context.new_cdp_session(app_l)
    plain = [sid for sid in fake_l.by_id if sid.startswith("perf-plain-")]
    other = [sid for sid, row in fake_l.by_id.items() if row["card_id"] and row["card_id"] != CARDS["L"][0]]
    samples = []
    for i in range(50):
        before = P.cdp_metrics(cdp)
        emit(app_l, (plain if i % 2 == 0 else other)[i // 2], i, event_id=500+i)
        app_l.wait_for_timeout(200)
        samples.append(P.delta(before, P.cdp_metrics(cdp), "ScriptDuration"))
    return {"samples": samples, "median": median(samples)}


def run(browser, r22_path: Path, keep: bool, stage_name, sides, rounds) -> dict:
    result = {}
    if stage_name in ("outside", "all", "record-detail"):
        server, url = P.start_server()
        try:
            page = browser.new_page()
            fake = PerfFake("L")
            P.open_app(page, {"base_url": url, "theme": "dark"}, fake)
            P.select_card(page, *CARDS["L"])
            P.pause(page)
            page.wait_for_timeout(2500)
            result["outside"] = measure_outside(page, fake)
            page.close()
            if stage_name == "outside":
                return result
        finally:
            server.shutdown()
            server.server_close()
    if stage_name == "diagnose":
        server, url = P.start_server()
        try:
            rows = {}
            for shape in CARDS:
                stage(f"진단 {shape}")
                page = browser.new_page()
                P.open_app(page, {"base_url": url, "theme": "dark"}, PerfFake(shape))
                P.select_card(page, *CARDS[shape])
                page.wait_for_timeout(2500)
                cdp = page.context.new_cdp_session(page)
                rows[shape] = P.diagnose(page, lambda: measure_rotation(page, cdp, False))
                page.close()
            return {"shapes": rows}
        finally:
            server.shutdown()
            server.server_close()
    if stage_name == "style":
        return result
    shapes = CARDS if stage_name in ("updates", "all", "record-detail") else ("L",) if stage_name == "g2" else sides
    stage("open pages")
    server, pages, fakes, r22 = open_pages(browser, r22_path, shapes)
    try:
        stage("check webgl")
        r22_no, r22_count = P.r22_largest_card(r22_path)
        for page in pages.values():
            page.bring_to_front()
            if not webgl_ok(page):
                return {"invalid": "WebGL을 만들지 못했다", "r22_card": r22_no}
        if not r22.evaluate("() => Boolean(window.__r22 && window.__r22.webgl)"):
            return {"invalid": "r22 WebGL을 만들지 못했다", "r22_card": r22_no}
        result.update(r22_card=r22_no, r22_sessions=r22_count, shapes={}, r22={})
        for shape, page in pages.items():
            stage(f"select {shape} and pause")
            page.bring_to_front()
            P.select_card(page, *CARDS[shape])
            P.pause(page)
            page.wait_for_timeout(2500)
        if stage_name == "record-detail":
            for page in pages.values():
                P.resume(page)
            r22.bring_to_front()
            P.r22_select_card(r22, r22_no)
            result["rotation"] = {"detail": {}}
            for shape, page in pages.items():
                sample = pairs(page, page.context.new_cdp_session(page), r22, r22.context.new_cdp_session(r22), rounds)
                result["rotation"]["detail"][shape] = pair_summary(sample)
            return result
        if stage_name in ("all", "updates"):
            for shape, page in pages.items():
                fake = fakes[shape]
                cdp = page.context.new_cdp_session(page)
                stage(f"{shape} updates")
                page.bring_to_front()
                result["shapes"][shape] = {"updates": measure_updates(page, cdp, fake, CARDS[shape][0])}
                stage(f"{shape} g7")
                page.bring_to_front()
                result["shapes"][shape]["g7"] = measure_pas(page, fake) if shape == "L" else None
        if stage_name in ("all", "g2"):
            stage("L g2")
            pages["L"].bring_to_front()
            result["shapes"].setdefault("L", {})["g2"] = measure_g2(pages["L"], fakes["L"])
        selected = {shape: pages[shape] for shape in sides if shape in pages}
        if stage_name in ("all", "rotation", "g4"):
            for shape, page in selected.items():
                stage(f"{shape} g4")
                result["shapes"].setdefault(shape, {})["g4"] = measure_g4(
                    page, page.context.new_cdp_session(page), *CARDS[shape])
        if stage_name in ("all", "rotation", "overview", "detail"):
            stage("reset overview")
            for page in selected.values():
                page.bring_to_front()
                P.resume(page)
                page.get_by_test_id("ci-reset").click()
                page.wait_for_timeout(1200)
            r22.bring_to_front()
            result["rotation"] = {}
            for scene in ("overview", "detail"):
                if stage_name not in ("all", "rotation", scene):
                    continue
                if scene == "detail":
                    stage("select detail")
                    for shape, page in selected.items():
                        P.select_card(page, *CARDS[shape])
                    r22.bring_to_front()
                    P.r22_select_card(r22, r22_no)
                summaries = {}
                for shape, page in selected.items():
                    stage(f"{scene} rotation {shape}")
                    page.bring_to_front()
                    sample = pairs(page, page.context.new_cdp_session(page), r22, r22.context.new_cdp_session(r22), rounds)
                    summaries[shape] = pair_summary(sample)
                result["rotation"][scene] = summaries
        return result
    finally:
        if not keep:
            server.shutdown()
            server.server_close()


def evaluate_gates(measured: dict, baseline: dict | None, detail_baseline=None, stage_name="all", sides=CARDS) -> tuple[dict, list[str], list[str]]:
    gates, failures, invalid = {}, [], []
    shapes = measured.get("shapes", {})
    if measured.get("invalid"):
        return gates, failures, [measured["invalid"]]

    def skip(stage, *names, shape=None):
        if (stage_name in ("all", stage) or (
            stage_name == "rotation" and stage in ("g4", "overview", "detail")
        )) and (shape is None or shape in sides):
            return False
        for name in names:
            gates[name] = {"status": "돌리지 않음"}
        return True

    def add(name, ok, rows):
        gates[name] = {"pass": bool(ok), "rows": rows}
        failures.extend(f"{name}: {row}" for row in rows if not row["pass"])

    if not skip("updates", "G1"):
        updates = shapes.get("L", {}).get("updates") or {}
        if not updates.get("valid"):
            invalid.append(updates.get("error", "G1 측정 없음"))
        else:
            hud = updates["hud"]
            rows = [
                {"label": "추가+삭제 노드", "value": hud["added"] + hud["removed"], "limit": 0,
                 "pass": hud["added"] + hud["removed"] == 0},
                {"label": "글자 변경/갱신", "value": round(hud["chars"] / UPDATES, 2), "limit": 8, "pass": hud["chars"] / UPDATES <= 8},
                {"label": "속성 변경/갱신", "value": round(hud["attrs"] / UPDATES, 2), "limit": 8, "pass": hud["attrs"] / UPDATES <= 8},
                {"label": "숨김 왕복", "value": hud["hiddenFlips"], "limit": 0, "pass": hud["hiddenFlips"] == 0},
                {"label": "서로 다른 글 순서", "value": updates["texts_matched"], "limit": updates["texts_expected"],
                 "pass": updates["texts_matched"] == updates["texts_expected"]},
                {"label": "대상 레이블 유지", "value": 1 if updates.get("label_found") else 0, "limit": 1,
                 "pass": bool(updates.get("label_found"))},
            ]
            add("G1", all(row["pass"] for row in rows), rows)

    if not skip("g2", "G2"):
        g2 = shapes.get("L", {}).get("g2")
        unsettled = [name for name, wait in (g2 or {}).get("settling", {}).items() if not wait["settled"]]
        if unsettled:
            add("G2", False, [{"label": f"{name} 갱신 전 HUD 정착 안 됨", "pass": False} for name in unsettled])
        elif g2:
            cardless, other = g2["cardless"], g2["other_card"]
            mutations = sum(cardless["hud"][key] for key in ("added", "removed", "chars", "attrs", "hiddenFlips"))
            rows = [
                {"label": "카드 없는 갱신 HUD 변경", "value": mutations, "limit": 0, "pass": mutations == 0},
                {"label": "카드 없는 갱신 제출", "value": cardless["fences"], "limit": 0, "pass": cardless["fences"] == 0},
                {"label": "다른 카드 갱신 위성 변경", "value": sum(other["hud"][key] for key in ("added", "removed", "chars", "attrs", "hiddenFlips")),
                 "limit": 0, "pass": sum(other["hud"][key] for key in ("added", "removed", "chars", "attrs", "hiddenFlips")) == 0},
            ]
            add("G2", all(row["pass"] for row in rows), rows)

    if not skip("updates", "G3"):
        baseline_measured = (baseline or {}).get("measured", baseline) or {}
        baseline_updates = (baseline_measured.get("shapes", {}).get("L", {}) or {}).get("updates", {})
        if not baseline:
            invalid.append("기준선 없음")
        elif not baseline_updates.get("valid"):
            invalid.append("기준선의 G1 측정 없음")
        elif updates.get("valid"):
            base = baseline_updates["net_per_update"]
            ratio = updates["net_per_update"] / base if base else None
            ok = ratio is not None and ratio <= 0.1
            add("G3", ok, [{"label": "갱신 1건당 TaskDuration 비율", "value": ratio, "limit": 0.1, "pass": ok}])

    for shape in ("R", "L"):
        if skip("g4", f"G4-{shape}", shape=shape):
            continue
        g4 = shapes.get(shape, {}).get("g4")
        if not g4:
            invalid.append(f"G4 {shape} 측정 없음")
            continue
        idle = g4["idle"]
        hud_mutations = sum(idle["hud"][key] for key in ("added", "removed", "chars", "attrs", "hiddenFlips"))
        drag = g4["drag"]
        moved = drag["before"] and drag["after"]["camera"] and drag["before"]["q"] != drag["after"]["camera"]["q"]
        rows = [
            {"label": f"{shape} 정지 제출", "value": idle["fences"], "limit": 0, "pass": idle["fences"] == 0},
            {"label": f"{shape} 정지 HUD 변경", "value": hud_mutations, "limit": 0, "pass": hud_mutations == 0},
            {"label": f"{shape} 정지 getBoundingClientRect", "value": idle["rects"], "limit": 0, "pass": idle["rects"] == 0},
            {"label": f"{shape} 정지 중 끌기 제출", "value": drag["during_fences"], "limit": 1, "pass": drag["during_fences"] >= 1 and moved},
        ]
        if not moved:
            invalid.append(f"G4 {shape} 끌기 시점 변화 없음")
        add(f"G4-{shape}", all(row["pass"] for row in rows), rows)

    rotation = measured.get("rotation", {}).get("overview", {})
    for shape, threshold in (("R", 1.3), ("L", 1.5)):
        if skip("overview", f"G5-{shape}", shape=shape):
            continue
        summary = rotation.get(shape)
        if not summary or not summary.get("app_fences") or not summary.get("r22_fences"):
            invalid.append(f"G5 {shape} 제출 없음")
            continue
        rows = [
            {"label": f"G5 {shape} 제출당 시간 비율", "value": summary["task_ratio"], "limit": threshold,
             "pass": summary["task_ratio"] is not None and summary["task_ratio"] <= threshold},
            {"label": f"G5 {shape} 제출 수 비율", "value": summary["submission_ratio"], "limit": 0.8,
             "pass": summary["submission_ratio"] is not None and summary["submission_ratio"] >= 0.8},
        ]
        add(f"G5-{shape}", all(row["pass"] for row in rows), rows)

    detail = measured.get("rotation", {}).get("detail", {})
    for shape, threshold in (("R", 1.3), ("L", 1.5)):
        if skip("detail", f"G6-{shape}", f"G8-{shape}", shape=shape):
            continue
        summary = detail.get(shape)
        if not summary or not summary.get("app_fences") or not summary.get("r22_fences"):
            invalid.append(f"G6 {shape} 제출 없음")
            continue
        rows = [
            {"label": f"G6 {shape} 제출당 시간 비율", "value": summary["task_ratio"], "limit": threshold,
             "pass": summary["task_ratio"] is not None and summary["task_ratio"] <= threshold},
            {"label": f"G6 {shape} 제출 수 비율", "value": summary["submission_ratio"], "limit": 0.8,
             "pass": summary["submission_ratio"] is not None and summary["submission_ratio"] >= 0.8},
        ]
        add(f"G6-{shape}", all(row["pass"] for row in rows), rows)

        ratio = summary["style_ratio"]
        limit = 1.25 if shape == "R" else 1.5
        if ratio is None:
            invalid.append(f"G8 {shape} 유효한 상세 회전 {len(summary['pairs'])}쌍 없음")
        else:
            ok = ratio <= limit
            add(f"G8-{shape}", ok, [{"label": "제출당 스타일 재계산 시간 비율", "value": ratio, "limit": limit, "pass": ok}])

    for shape in CARDS:
        if skip("style", f"G10-{shape}", shape=shape):
            continue
        trace = measured.get("g10", {}).get(shape)
        if not trace:
            invalid.append(f"G10 {shape} 추적 없음")
            continue
        count = trace["matches"]
        add(f"G10-{shape}", count == 0, [{"label": "button/img 태그 무효화", "value": count, "limit": 0, "pass": count == 0}])

    if not skip("updates", "G7"):
        g7 = shapes.get("L", {}).get("g7")
        if not g7:
            invalid.append("G7 측정 없음")
        else:
            mutations = sum(g7["hud"][key] for key in ("added", "removed", "chars", "attrs", "hiddenFlips"))
            rows = [
                {"label": "PAS 글자 조각 HUD 변경", "value": mutations, "limit": 0, "pass": mutations == 0},
                {"label": "PAS 글자 조각 engine.update", "value": g7["engineUpdates"], "limit": 0, "pass": g7["engineUpdates"] == 0 and g7["engineAttached"]},
                {"label": "PAS 글자 조각 장애물 querySelectorAll", "value": g7["obstacleQsa"], "limit": 0, "pass": g7["obstacleQsa"] == 0},
            ]
            if not g7.get("connected"):
                invalid.append("G7 PAS 상세 스트림 연결 없음")
            add("G7", all(row["pass"] for row in rows), rows)
    if not skip("outside", "G9"):
        base = (detail_baseline or {}).get("measured", {}).get("outside", {}).get("median")
        current = measured.get("outside", {}).get("median")
        if not base or not current:
            invalid.append("G9 기준선 또는 측정 없음")
        else:
            ratio = current / base
            add("G9", ratio <= 1.0, [{"value": ratio, "limit": 1.0, "pass": ratio <= 1.0}])
    return gates, failures, invalid


def trace_summary(path):
    from collections import Counter
    from bisect import bisect_right

    raw = json.loads(path.read_text())
    if raw["status"].get("dataLossOccurred"):
        raise ValueError(f"{path.name} 추적 데이터 손실")
    events = raw["traceEvents"]
    updates = [e for e in events if e["name"] == "UpdateLayoutTree" and "dur" in e]
    frames = sorted(e["ts"] for e in events if e["name"] == "DrawFrame")
    buckets = [{"count": 0, "ms": 0, "elements": 0} for _ in frames]
    calls, times, changes = Counter(), Counter(), Counter()

    def source(data):
        stack = data.get("stackTrace")
        if not stack:
            return ""
        top = stack[0]
        return f"{top.get('functionName') or '익명'} {top.get('url')}:{top.get('lineNumber')}:{top.get('columnNumber')}"

    for event in updates:
        args = event["args"]
        ms = event["dur"] / 1000
        index = bisect_right(frames, event["ts"])
        if 0 < index < len(frames):
            bucket = buckets[index]
            bucket["count"] += 1
            bucket["ms"] += ms
            bucket["elements"] += args["elementCount"]
        key = source(args["beginData"])
        if key:
            calls[key] += 1
            times[key] += ms

    reasons = {}
    writers = Counter()
    for event in events:
        if event["name"] not in ("StyleRecalcInvalidationTracking", "StyleInvalidatorInvalidationTracking",
                                 "ScheduleStyleInvalidationTracking"):
            continue
        data = event["args"]["data"]
        reason = {k: v for k, v in data.items() if v and (
            k.startswith("changed") or k in ("reason", "extraData", "selector", "selectorPart", "invalidatedSelectorId")
        )}
        if data.get("selectors"):
            reason["selectors"] = sorted({s["selector"] for s in data["selectors"]})
        key = (event["name"], data.get("nodeName"), json.dumps(reason, sort_keys=True, ensure_ascii=False))
        changes[key] += 1
        reasons[key] = reason
        if source(data):
            writers[key, source(data)] += 1

    invalidations = [
        dict(event=key[0], node=key[1], reason=reasons[key], count=count,
             writers={fn: n for (group, fn), n in writers.items() if group == key})
        for key, count in changes.most_common()
    ]
    buckets = buckets[1:]
    active = [b for b in buckets if b["count"]]
    if not active or not changes:
        raise ValueError(f"{path.name} 재계산 또는 무효화 표본 없음")
    return dict(frames=buckets, active=len(active),
                active_mean={k: statistics.mean(b[k] for b in active) for k in buckets[0]},
                mean={k: statistics.mean(b[k] for b in buckets) for k in buckets[0]},
                forced=[dict(source=k, count=calls[k], ms=v) for k, v in times.most_common(10)],
                invalidations=invalidations)


def save_style(out, sides):
    folder = out / "trace"
    results = {}
    for shape in (*sides, "r22"):
        row = trace_summary(folder / f"{shape}.json")
        row["rotation"] = json.loads((folder / f"{shape}-metrics.json").read_text())
        if shape in CARDS:
            row["conditions"] = json.loads((folder / f"{shape}-conditions.json").read_text())
        results[shape] = row
    (out / "style-diagnose.json").write_text(json.dumps(results, ensure_ascii=False, indent=2))


def style_trace(browser, path, out, *, sides, gate=False):
    summaries = {}
    folder = out / "trace"
    folder.mkdir(exist_ok=True)
    server, url = P.start_server()
    try:
        for shape in (sides if gate else (*sides, "r22")):
            stage(f"스타일 추적 {shape}")
            page = browser.new_page(viewport={"width": 1440, "height": 900})
            demo = shape == "r22"
            if demo:
                P.open_r22(page, path)
                number, sessions = P.r22_largest_card(path)
                P.r22_select_card(page, number)
            else:
                P.open_app(page, {"base_url": url, "theme": "dark"}, PerfFake(shape))
                P.select_card(page, *CARDS[shape])
            page.wait_for_timeout(2500)
            cdp = page.context.new_cdp_session(page)
            row = P.style_rotation(page, cdp, demo, folder / f"{shape}.json")
            if gate:
                summary = trace_summary(folder / f"{shape}.json")
                changes = summary["invalidations"]
                matches = sum(change["count"] for change in changes
                              if change["reason"].get("reason") == "Invalidation set matched tagName"
                              and change["reason"].get("selectorPart") in ("button", "img"))
                summaries[shape] = dict(matches=matches, rotation=row, forced=summary["forced"][:5],
                                        invalidations=changes[:5])
            elif demo:
                row.update(number=number, sessions=sessions)
            else:
                conditions = P.diagnose(page, lambda: P.style_rotation(page, cdp, False))
                (folder / f"{shape}-conditions.json").write_text(json.dumps(conditions, ensure_ascii=False))
            (folder / f"{shape}-metrics.json").write_text(json.dumps(row, ensure_ascii=False))
            page.close()
        return summaries
    finally:
        server.shutdown()
        server.server_close()


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="카드 #2571 Constellation 성능 프로브")
    parser.add_argument("--record", action="store_true")
    parser.add_argument("--gate", action="store_true")
    parser.add_argument("--r22", required=True)
    parser.add_argument("--baseline", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--stage", default="all", choices=["outside", "all", "updates", "g2", "g4", "overview", "detail", "rotation", "style"])
    parser.add_argument("--side", choices=CARDS)
    parser.add_argument("--rounds", type=int, default=3)
    parser.add_argument("--keep-open", action="store_true")
    parser.add_argument("--style-trace", action="store_true")
    parser.add_argument("--diagnose", action="store_true")
    parser.add_argument("--record-detail", action="store_true")
    parser.add_argument("--detail-baseline", type=Path)
    args = parser.parse_args(argv)
    if args.rounds < 1:
        parser.error("--rounds는 1 이상이어야 합니다")
    sides = (args.side,) if args.side else tuple(CARDS)
    detail = None
    if args.record_detail or args.gate:
        if not args.detail_baseline or args.detail_baseline.resolve() == Path(args.baseline).resolve() or args.record:
            print("별도 상세 기준선 경로가 필요합니다")
            return 2
    if args.record_detail and args.stage != "outside":
        args.stage = "record-detail"
    if args.diagnose:
        args.stage = "diagnose"
    if not P.DIST.joinpath("index.html").exists():
        print(f"프로덕션 빌드 없음: {P.DIST}")
        return 2
    r22_path = Path(args.r22)
    if not r22_path.exists():
        print(f"r22 없음: {r22_path}")
        return 2
    baseline = None
    if args.gate:
        try:
            detail = json.loads(args.detail_baseline.read_text())
            baseline = json.loads(Path(args.baseline).read_text(encoding="utf-8"))
        except (OSError, ValueError) as error:
            print(f"기준선을 읽지 못했다: {error}")
            return 2
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(args=LAUNCH_ARGS)
        try:
            if args.style_trace:
                style_trace(browser, r22_path, out, sides=sides)
                save_style(out, sides)
                return 0
            measured = run(browser, r22_path, args.keep_open, args.stage, sides, args.rounds)
            if (args.stage == "style" or (args.gate and args.stage == "all")) and not measured.get("invalid"):
                for context in browser.contexts:
                    context.close()
                measured["g10"] = style_trace(browser, r22_path, out, sides=sides, gate=True)
        except (PlaywrightError, ValueError) as error:
            if args.style_trace:
                raise
            measured = {"invalid": str(error)}
        finally:
            browser.close()
    if args.diagnose:
        if measured.get("invalid"):
            return 2
        P.save_diagnosis(out.parent, measured["shapes"])
        return 0
    if args.record or args.record_detail:
        gates, failures, invalid = {}, [], [measured["invalid"]] if measured.get("invalid") else []
    else:
        gates, failures, invalid = evaluate_gates(measured, baseline, detail, args.stage, sides)
    report = {
        "schema": 1, "mode": "record" if args.record or args.record_detail else "gate", "generated_at": now_iso(),
        "invalid": invalid, "failures": failures, "gates": gates, "measured": measured,
    }
    if (args.record or args.record_detail) and not invalid:
        baseline_path = args.detail_baseline if args.record_detail else Path(args.baseline)
        baseline_path.parent.mkdir(parents=True, exist_ok=True)
        baseline_path.write_text(json.dumps({**report, "mode": "baseline"}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    (out / "run.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    for name, gate in gates.items():
        if "status" in gate:
            print(f"{gate['status']} {name}")
            continue
        print(f"{'PASS' if gate['pass'] else 'FAIL'} {name}")
    for line in failures:
        print(f"  {line}")
    for line in invalid:
        print(f"  측정 무효: {line}")
    if invalid:
        return 2
    if args.record:
        return 0
    return 0 if not failures else 1


if __name__ == "__main__":
    sys.exit(main())
