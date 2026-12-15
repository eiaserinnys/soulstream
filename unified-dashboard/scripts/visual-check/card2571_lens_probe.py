#!/usr/bin/env python3
"""카드 #2571 Constellation 블랙홀 렌즈 세기 프로브.
--record로 기준선을 기록하고 --gate로 검증한다. 종료 코드: 0 통과, 1 미달, 2 측정 무효.
"""
from __future__ import annotations

import argparse
import io
import json
import math
import sys
import traceback
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(ROOT / "scripts" / "visual-check"))

import numpy as np
from PIL import Image
from playwright.sync_api import sync_playwright

import card2120_desk_fixtures as F
import card2571_index_probe as I
import card2571_perf_fixtures as PF
import card2571_perf_page as P

BASE_TIME = datetime(2025, 1, 1, tzinfo=timezone.utc)

def fixed_ago(hours):
    return (BASE_TIME - timedelta(hours=hours)).isoformat()

F.ago = fixed_ago
I.ago = fixed_ago
PF.ago = fixed_ago

LENS_CARD_ID = "c76e4a02-6f47-43c1-afc9-c510730dea05"
LENS_CARD_NUMBER = 2571
FRONTAL_CARD_ID = "desk-3015"
FRONTAL_CARD_NUMBER = 3015

THRESHOLD = 0.25
PIXEL_DELTA = 60
SWEEP_STEPS = 166
BASELINE_MEAN_LIMIT = 2.0
BASELINE_NAMES = ("overview.png", "detail-frontal.png", "pas.png")

LAUNCH_ARGS = ["--disable-background-timer-throttling", "--disable-renderer-backgrounding",
               "--disable-backgrounding-occluded-windows", "--enable-unsafe-swiftshader"]

MOUNT_JS = """() => {
  const index = document.querySelector('[data-testid="constellation-index"]');
  if (!index || document.querySelector('[data-testid="ci-loading"]')) return false;
  return document.querySelectorAll('.constellation-hud .lbl').length >= 2;
}"""

ENGINE_JS = """() => {
  if (window.__lensEngine) return true;
  const canvas = document.querySelector('[data-testid="constellation-canvas"]');
  if (!canvas) return false;
  const key = Object.keys(canvas).find(name => name.startsWith("__reactFiber$"));
  for (let fiber = key ? canvas[key] : null; fiber; fiber = fiber.return) {
    for (let hook = fiber.memoizedState; hook; hook = hook.next) {
      const state = hook.memoizedState;
      if (state && state.current && typeof state.current.update === "function" && typeof state.current.select === "function") {
        window.__lensEngine = state.current;
        return true;
      }
    }
  }
  return false;
}"""

WEBGL_JS = """() => {
  const failure = document.querySelector('.constellation-failure');
  if (failure && failure.checkVisibility && failure.checkVisibility()) return false;
  const canvas = document.querySelector('[data-testid="constellation-canvas"]');
  return Boolean(canvas && canvas.getContext("webgl2"));
}"""

STATE_JS = """() => {
  const e = window.__lensEngine;
  if (!e || !e.frame) return null;
  const lens = e.frame.lens, eye = e.frame.eye;
  return { time: e.time, paused: e.paused, zoom: e.camera.zoom, flight: e.camera.flight !== null,
    lens: { x: lens.x, y: lens.y, z: lens.z, unit: lens.unit },
    ratio: eye ? lens.z / Math.hypot(eye[0], eye[1], eye[2]) : null };
}"""

CLIP_JS = """() => {
  const box = (selector) => {
    const element = document.querySelector(selector);
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
  };
  const ledger = box('[data-testid="ci-ledger"]'), inspector = box('[data-testid="ci-inspector"]');
  const strip = box('[data-testid="ci-toolstrip"]'), search = box('[data-testid="ci-search"]');
  const height = window.innerHeight;
  const left = Math.ceil(Math.max(ledger ? ledger.right : 0, 0));
  const right = Math.floor(inspector ? inspector.left : window.innerWidth);
  const top = Math.ceil(Math.max(strip ? strip.bottom : 0, search ? search.bottom : 0));
  return { x: left, y: Math.max(top, 0), width: Math.max(right - left, 0), height: Math.max(height - Math.max(top, 0), 0) };
}"""

class Invalid(Exception):
    pass

def session_list_body(rows):
    return f"event: session_list\ndata: {json.dumps({'type': 'session_list', 'sessions': rows, 'total': len(rows)})}\n\n"

class LensFake(I.IndexFake):
    def __init__(self):
        super().__init__()
        card = F.desk_card(LENS_CARD_NUMBER, "running", 0.3, "소울스트림 웹 Constellation 모드 통합", "카드 상세를 확인합니다")
        card["id"] = LENS_CARD_ID
        card["assigneeSessionId"] = "lens-2571-owner"
        rows = [I.raw_session("lens-2571-owner", "카드 담당", card=LENS_CARD_ID, status="running")]
        for index in range(1, 43):
            rows.append(I.raw_session(f"lens-2571-{index:02d}", f"위성 세션 {index:02d}", card=LENS_CARD_ID))
        self.rows = [card]
        self.cards = {card["id"]: card}
        self.session_rows = rows
        self.pas_sessions = [I.pas_session("lens-pas-1", "영구 세션 1")]

    def first_stream_body(self):
        return session_list_body(self.session_rows)

    def detail(self, card):
        base = I.detail_of(card)
        linked = [{"sessionId": row["agent_session_id"], "cardId": LENS_CARD_ID, "displayName": row["display_name"],
                   "nodeId": row["node_id"], "agentId": row["agent_id"], "agentName": row["agent_name"],
                   "modelPreset": None, "modelLabel": row["model_label"], "status": row["status"],
                   "createdAt": row["created_at"], "updatedAt": row["updated_at"], "callerSessionId": row["caller_session_id"]}
                  for row in self.session_rows]
        base["sessions"], base["descendantSessions"] = linked[:20], linked[20:]
        return base

class RecordFake(PF.PerfFake):
    def __init__(self):
        super().__init__("R")

    def first_stream_body(self):
        return session_list_body(self.session_rows)

def pixels(png):
    return np.asarray(Image.open(io.BytesIO(png)).convert("RGB"), dtype=np.int16)

def changed_ratio(before, after):
    return float((np.abs(after - before).sum(axis=2) >= PIXEL_DELTA).mean())

def open_page(browser, url, fake, width, height):
    page = browser.new_page()
    page.clock.install(time=BASE_TIME)
    page.clock.pause_at(BASE_TIME)
    I.prepare_page(page, {"base_url": url, "theme": "dark"}, fake, width)
    page.set_viewport_size({"width": width, "height": height})
    page.emulate_media(color_scheme="dark", reduced_motion="no-preference")
    page.goto(f"{url}/constellation", wait_until="domcontentloaded", timeout=120000)
    try:
        page.wait_for_load_state("networkidle", timeout=30000)
    except Exception:
        pass
    for _ in range(240):
        if page.evaluate(MOUNT_JS) and page.evaluate(ENGINE_JS) and page.evaluate(
                "() => Boolean(window.__lensEngine && window.__lensEngine.models && window.__lensEngine.models.length > 0)"):
            break
        page.clock.run_for(16)
    else:
        return page, "Constellation이 제 시간에 뜨지 않았다"
    page.clock.run_for(16)
    if not page.evaluate(WEBGL_JS): return page, "WebGL을 만들지 못했다"
    pause_engine(page)
    page.evaluate("() => { const e = window.__lensEngine; e.time = 0; e.dirty = true; }")
    page.clock.run_for(16)
    return page, None

def read_state(page): return page.evaluate(STATE_JS)

def is_paused(page): return bool(page.evaluate("() => Boolean(window.__lensEngine && window.__lensEngine.paused)"))

def pause_engine(page):
    if not is_paused(page):
        page.get_by_test_id("ci-pause").click()
    page.wait_for_function("() => Boolean(window.__lensEngine && window.__lensEngine.paused === true)", timeout=30000)

def resume_engine(page):
    if is_paused(page):
        page.get_by_test_id("ci-pause").click()
    page.wait_for_function("() => Boolean(window.__lensEngine && window.__lensEngine.paused === false)", timeout=30000)

def settle(page):
    page.clock.fast_forward(1000)
    page.clock.fast_forward(1000)

def select_card(page, card_id, number):
    page.get_by_test_id("ci-search-input").click()
    page.get_by_test_id("ci-search-input").fill(str(number))
    result = page.get_by_test_id(f"ci-search-result-card-{card_id}")
    result.wait_for(state="visible", timeout=60000)
    result.click()
    page.wait_for_selector(I.CARD_DETAIL, state="visible", timeout=60000)

def open_pas(page):
    point = None
    for _ in range(30):
        point = page.evaluate("""() => {
          const e = window.__lensEngine;
          const p = e && e.points ? e.points[e.models.length] : null;
          return p ? { x: p[0], y: p[1] } : null;
        }""")
        if point is not None:
            break
        page.clock.run_for(16)
    if point is None:
        raise Invalid("PAS 지점을 찾지 못했다")
    page.mouse.click(point["x"], point["y"])
    page.wait_for_selector(I.PAS_DETAIL, state="visible", timeout=60000)

def read_clip(page):
    clip = page.evaluate(CLIP_JS)
    if clip["width"] < 100 or clip["height"] < 100:
        raise Invalid(f"가운데 은하 영역이 너무 작다: {clip}")
    return clip

def edge_candidate(state, clip, width):
    lens = state.get("lens") if state else None
    if not lens or lens["unit"] <= 0:
        return None
    radius = 34.0 * lens["unit"]
    half = radius * radius - lens["y"] * lens["y"]
    if half <= 0:
        return None
    root = math.sqrt(half)
    center = clip["x"] + clip["width"] / 2
    inside = [x for x in (lens["x"] - root, lens["x"] + root)
              if clip["x"] + 40 <= x <= clip["x"] + clip["width"] - 40]
    if not inside:
        return None
    x = min(inside, key=lambda value: abs(value - center))
    return {"x": x, "score": abs(x - center), "lens_y": lens["y"], "radius": radius}

def zoom_to(page, target):
    point = P.free_point(page, P.CANVAS)
    if point is None:
        raise Invalid("줌을 걸 캔버스 지점을 찾지 못했다")
    page.mouse.move(point["x"], point["y"])
    page.mouse.wheel(0, -math.log(target / read_state(page)["zoom"]) * 1000)
    for _ in range(60):
        page.clock.fast_forward(50)
        if not page.evaluate("() => Boolean(window.__lensEngine.camera.busy())"):
            break
    return read_state(page)

def sweep(page, clip, steps=SWEEP_STEPS):
    state = read_state(page)
    if state is None or state["lens"] is None:
        raise Invalid("궤도 시작 시점의 렌즈 상태를 읽지 못했다")
    first = page.screenshot(clip=clip)
    previous = pixels(first)
    records = [{"step": 0, "engine_time": round(state["time"], 4), "lens_ratio": state["ratio"], "zoom": state["zoom"], "changed_ratio": None}]
    best = {"changed_ratio": -1.0, "step": 0, "png": first}
    closest = {"abs_ratio": abs(state["ratio"]) if state["ratio"] is not None else float("inf"), "step": 0,
               "ratio": state["ratio"], "png": first}
    edge = None
    strip_clip = {"x": clip["x"], "y": 0, "width": clip["width"], "height": 28}
    resume_engine(page)
    for step in range(1, steps + 1):
        page.clock.fast_forward(1000)
        state = read_state(page)
        current_png = page.screenshot(clip=clip)
        current = pixels(current_png)
        ratio = changed_ratio(previous, current)
        records.append({"step": step, "engine_time": round(state["time"], 4), "lens_ratio": state["ratio"],
                        "zoom": state["zoom"], "changed_ratio": ratio})
        if ratio > best["changed_ratio"]:
            best = {"changed_ratio": ratio, "step": step, "png": current_png}
        if state["ratio"] is not None and abs(state["ratio"]) < closest["abs_ratio"]:
            closest = {"abs_ratio": abs(state["ratio"]), "step": step, "ratio": state["ratio"], "png": current_png}
        candidate = edge_candidate(state, clip, clip["width"])
        if candidate and (edge is None or candidate["score"] < edge["score"]):
            strip = page.screenshot(clip=strip_clip)
            edge = {**candidate, "step": step, "strip": strip}
        previous = current
    pause_engine(page)
    return records, best, closest, edge

def save_edge_closeup(edge, clip, path):
    image = Image.open(io.BytesIO(edge["strip"])).convert("RGB")
    center = int(round(edge["x"] - clip["x"]))
    left = max(0, center - 70)
    right = min(image.width, center + 70)
    crop = image.crop((left, 0, right, image.height))
    crop.resize((crop.width * 4, crop.height * 4), Image.NEAREST).save(path)

def measure_scene(records, best, threshold=THRESHOLD):
    values = [record["changed_ratio"] for record in records[1:]]
    maximum = max(values) if values else 0.0
    return {"steps": records, "max_changed_ratio": maximum, "max_step": best["step"], "threshold": threshold,
            "pass": maximum <= threshold}

def baseline_shots(browser, url):
    shots, info = {}, {}

    def opened(label):
        page, error = open_page(browser, url, RecordFake(), 1440, 900)
        if error:
            page.close()
            raise Invalid(f"{label}: {error}")
        pause_engine(page)
        return page

    page = opened("기준선 전체 보기")
    state = read_state(page)
    info["overview"] = {"lens_ratio": state["ratio"] if state else None}
    shots["overview.png"] = page.screenshot()
    page.close()

    page = opened("기준선 정면 카드 상세")
    select_card(page, FRONTAL_CARD_ID, FRONTAL_CARD_NUMBER)
    settle(page)
    state = read_state(page)
    if state is None or state["ratio"] is None or state["ratio"] < 0.8:
        page.close()
        raise Invalid(f"기준선 정면 카드 상세의 깊이 비율이 정면이 아니다: {None if state is None else state['ratio']}")
    info["detail-frontal"] = {"lens_ratio": state["ratio"], "lens": state["lens"]}
    shots["detail-frontal.png"] = page.screenshot()
    page.close()

    page = opened("기준선 PAS")
    open_pas(page)
    settle(page)
    state = read_state(page)
    info["pas"] = {"lens_ratio": state["ratio"] if state else None}
    shots["pas.png"] = page.screenshot()
    page.close()
    return shots, info

def run_scene_a(browser, url, out):
    page, error = open_page(browser, url, LensFake(), 1440, 900)
    if error:
        page.close()
        raise Invalid(f"장면 ㄱ: {error}")
    try:
        pause_engine(page)
        select_card(page, LENS_CARD_ID, LENS_CARD_NUMBER)
        settle(page)
        clip = read_clip(page)
        state = read_state(page)
        if state is None or state["lens"] is None:
            raise Invalid("장면 ㄱ: 선택 뒤 렌즈 상태가 없다")
        records, best, closest, edge = sweep(page, clip)
        print("장면 ㄱ 궤도 측정 완료", flush=True)
        summary = measure_scene(records, best)
        (out / "split-moment.png").write_bytes(closest["png"])
        edge_info = None
        if edge:
            save_edge_closeup(edge, clip, out / "edge-closeup.png")
            edge_info = {"step": edge["step"], "x": edge["x"], "lens_y": edge["lens_y"], "radius": edge["radius"]}
        return {"viewport": [1440, 900], "zoom": state["zoom"], "clip": clip, "start_lens_ratio": state["ratio"],
                "edge": edge_info, "split_moment": {"step": closest["step"], "lens_ratio": closest["ratio"],
                                                      "file": "split-moment.png"},
                "edge_closeup": "edge-closeup.png" if edge else None, **summary}
    finally:
        page.close()

def run_scene_b(browser, url):
    page, error = open_page(browser, url, LensFake(), 1720, 987)
    if error:
        page.close()
        raise Invalid(f"장면 ㄴ: {error}")
    try:
        pause_engine(page)
        select_card(page, LENS_CARD_ID, LENS_CARD_NUMBER)
        settle(page)
        clip = read_clip(page)
        zooms = []
        for target in (0.85, 1.2):
            state = zoom_to(page, target)
            records, best, _, _ = sweep(page, clip)
            print(f"장면 ㄴ zoom {target} 궤도 측정 완료", flush=True)
            zooms.append({"target_zoom": target, "zoom": state["zoom"], **measure_scene(records, best)})
        return {"viewport": [1720, 987], "clip": clip, "zooms": zooms, "pass": all(entry["pass"] for entry in zooms)}
    finally:
        page.close()

def compare_baseline(shots, baseline):
    rows = []
    failures = []
    for name in BASELINE_NAMES:
        saved_path = baseline / name
        if not saved_path.is_file():
            raise Invalid(f"기준선 파일이 없다: {name}")
        saved = pixels(saved_path.read_bytes())
        current = pixels(shots[name])
        if saved.shape != current.shape:
            raise Invalid(f"기준선 그림 크기가 다르다: {name} {saved.shape} != {current.shape}")
        diff = np.abs(saved - current)
        mean = float(diff.mean())
        passed = mean <= BASELINE_MEAN_LIMIT
        rows.append({"image": name, "mean_diff": mean, "max_diff": int(diff.max()), "pass": passed})
        if not passed:
            failures.append(f"기준선과 다르다 {name}: 평균 차 {mean:.3f} > {BASELINE_MEAN_LIMIT}")
    return rows, failures

def write_report(out, report):
    out.mkdir(parents=True, exist_ok=True)
    (out / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")

def main(argv=None):
    parser = argparse.ArgumentParser(description="카드 #2571 Constellation 블랙홀 렌즈 프로브")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--record", action="store_true", help="기준선을 기록한다")
    mode.add_argument("--gate", action="store_true", help="기준선과 장면 단계를 검증한다")
    parser.add_argument("--baseline", required=True)
    parser.add_argument("--out", required=True)
    args = parser.parse_args(argv)

    baseline = Path(args.baseline)
    out = Path(args.out)
    report = {"kind": "card2571_lens_probe", "mode": "record" if args.record else "gate",
              "threshold": THRESHOLD, "pixel_delta": PIXEL_DELTA, "baseline": {}, "scenes": {},
              "invalid": [], "failures": []}

    if args.gate:
        missing = [name for name in BASELINE_NAMES if not (baseline / name).is_file()]
        if missing:
            report["invalid"].append(f"기준선이 없다: {', '.join(missing)}")
            write_report(out, report)
            print(f"측정 무효: 기준선이 없다: {', '.join(missing)}")
            return 2

    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(args=LAUNCH_ARGS)
            server, url = P.start_server()
            try:
                shots, info = baseline_shots(browser, url)
                print("기준선 장면 캡처 완료", flush=True)
                (out).mkdir(parents=True, exist_ok=True)
                (out / "overview.png").write_bytes(shots["overview.png"])
                report["baseline"] = {"scenes": info}
                if args.record:
                    baseline.mkdir(parents=True, exist_ok=True)
                    for name, data in shots.items():
                        (baseline / name).write_bytes(data)
                    report["baseline"]["recorded"] = list(BASELINE_NAMES)
                else:
                    rows, failures = compare_baseline(shots, baseline)
                    report["baseline"]["compare"] = rows
                    report["failures"].extend(failures)
                report["scenes"]["a"] = run_scene_a(browser, url, out)
                report["scenes"]["b"] = run_scene_b(browser, url)
            finally:
                browser.close()
                server.shutdown()
                server.server_close()
    except Invalid as error:
        report["invalid"].append(str(error))
    except Exception as error:
        traceback.print_exc()
        report["invalid"].append(f"프로브 실행 오류: {error}")

    scene_a = report["scenes"].get("a")
    if scene_a and not scene_a["pass"]:
        report["failures"].append(f"장면 ㄱ 최대 변화 비율 {scene_a['max_changed_ratio']:.4f} > {THRESHOLD}")
    scene_b = report["scenes"].get("b")
    if scene_b:
        for entry in scene_b["zooms"]:
            if not entry["pass"]:
                report["failures"].append(
                    f"장면 ㄴ zoom {entry['target_zoom']} 최대 변화 비율 {entry['max_changed_ratio']:.4f} > {THRESHOLD}")

    write_report(out, report)

    if report["invalid"]:
        for reason in report["invalid"]:
            print(f"측정 무효: {reason}")
        return 2

    print(f"장면 ㄱ: 최대 변화 비율 {scene_a['max_changed_ratio']:.4f} (step {scene_a['max_step']}) {'통과' if scene_a['pass'] else '미달'}")
    if scene_b:
        for entry in scene_b["zooms"]:
            print(f"장면 ㄴ zoom {entry['zoom']:.4f}: 최대 변화 비율 {entry['max_changed_ratio']:.4f} "
                  f"(step {entry['max_step']}) {'통과' if entry['pass'] else '미달'}")
    if "compare" in report["baseline"]:
        for row in report["baseline"]["compare"]:
            print(f"기준선 {row['image']}: 평균 차 {row['mean_diff']:.4f} {'통과' if row['pass'] else '미달'}")
    if args.record:
        print(f"기준선 기록: {baseline}")
        return 0
    if report["failures"]:
        print("미달: " + "; ".join(report["failures"]))
        return 1
    print("통과")
    return 0

if __name__ == "__main__":
    sys.exit(main())
