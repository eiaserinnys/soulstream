#!/usr/bin/env python3
"""카드 #2571 Constellation 카드 상세 구도 프로브.

screen_probe 시나리오와 --record/--gate 단독 실행을 겸한다.

    python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
        unified-dashboard/scripts/visual-check/card2571_framing_probe.py \
        --out <out> --widths 1440,1280,1024 --themes dark

    CARD2571_FRAMING_BASELINE=<baseline> python3 unified-dashboard/scripts/visual-check/card2571_framing_probe.py --record \
        --out <out>

    CARD2571_FRAMING_BASELINE=<baseline> python3 unified-dashboard/scripts/visual-check/card2571_framing_probe.py --gate \
        --out <out>

기준선 폴더는 --baseline 인자로 받고, 없으면 환경 변수 CARD2571_FRAMING_BASELINE으로 받는다.
둘 다 없으면 측정 무효(종료 2)다.

종료 코드: 0 통과, 1 미달, 2 측정 무효.
"""
from __future__ import annotations

import argparse
import atexit
import io
import json
import math
import os
import sys
import traceback
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(ROOT / "scripts" / "visual-check"))

import numpy as np
from PIL import Image
from playwright.sync_api import sync_playwright

import card2571_index_probe as I
import card2571_lens_probe as L
import card2571_perf_page as P
import card2571_perf_shots as S

BASELINE: Path | None = None
WIDTHS = (1440, 1280, 1024)
MEAN_LIMIT = 2.0
RUN_CARD = ("c76e4a02-6f47-43c1-afc9-c510730dea05", 2571)
EMPTY_CARD = ("desk-3001", 3001)
MANY_CARD = ("desk-3018", 3018)
OPPOSITE_PAIR = (("desk-3003", 3003), ("desk-3017", 3017))
ROTATION_ANGLES = (0, 90, 135, 180)
JITTER_LENS_MIN_DEG = 3.0
LENS_STAR_MIN_PX = 10.0
CENTER_LIMIT_PX = 2.0
REENTER_LIMIT_PX = 2.0
TAU = 2 * math.pi


def hash_text(text):
    value = 0x811C9DC5
    for code in (ord(ch) for ch in text):
        value = ((value ^ code) * 0x01000193) & 0xFFFFFFFF
    return value


def jitter_for(card_id):
    def sample(axis, sigma, limit):
        u1 = (hash_text(f"{card_id}|jitter-{axis}-1") + 0.5) / 4294967296
        u2 = (hash_text(f"{card_id}|jitter-{axis}-2") + 0.5) / 4294967296
        z = math.sqrt(-2 * math.log(u1)) * math.cos(TAU * u2)
        return max(-limit, min(limit, z * sigma))

    return {
        "yaw": sample("yaw", math.radians(5), math.radians(10)),
        "pitch": sample("pitch", math.radians(8), math.radians(16)),
        "roll": sample("roll", math.radians(8), math.radians(16)),
    }


def jitter_angle_deg(card_id):
    if not card_id:
        return 0.0
    jitter = jitter_for(card_id)
    return math.degrees(math.hypot(jitter["yaw"], jitter["pitch"], jitter["roll"]))

MODE = "gate"
ALLOW = [
    {"rule": "pill-shape", "selector": ".constellation-hud .lbl.pas",
     "why": "HUD의 PAS 칩 곡률은 기존 HUD/스킨 CSS 값이고 이 단위는 카메라 구도만 바꾼다. 대상 밖 기존 결함."},
    {"rule": "pill-shape", "selector": "[data-testid=ci-toolstrip] button",
     "why": "상단 도구 띠의 아이콘 단추는 공용 DashboardIconCap의 둥근 사각 스타일이다. 대상 밖 기존 결함."},
    {"rule": "pill-shape", "selector": ".v3-card-stream-chip",
     "why": "오른쪽 카드 상세의 상태 칩 곡률은 공용 v3-card-stream-chip 스타일이다. 대상 밖 기존 결함."},
    {"rule": "pill-shape", "selector": "[data-testid=ci-inspector] button",
     "why": "오른쪽 카드 상세의 동작 단추는 공용 v3 버튼 스타일의 곡률이다. 대상 밖 기존 결함."},
    {"rule": "control-selectable", "selector": "[data-testid=ci-inspector] [role=button]",
     "why": "오른쪽 카드 상세 대화 말풍선(role=button)의 user-select auto는 공용 v3 채팅 부품 스타일이다. 대상 밖 기존 결함."},
    {"rule": "control-selectable", "selector": ".v3-run-open",
     "why": "왼쪽 실행 목록 행(v3-run-open) 글자의 user-select는 공용 v3 목록 부품 스타일이다. 대상 밖 기존 결함."},
]

SCREEN_PROBE = False
SERVER = None
URL = None

STATE_JS = """() => {
  const e = window.__lensEngine;
  if (!e || !e.frame) return null;
  const lens = e.frame.lens, eye = e.frame.eye;
  const selected = e.selected;
  const star = selected >= 0 && e.frame.points ? e.frame.points[selected] : null;
  const model = selected >= 0 && e.models && e.models[selected] ? e.models[selected] : null;
  return {
    time: e.time,
    paused: e.paused,
    selected,
    pas: e.pasSelected,
    flight: e.camera.flight ? {progress: e.camera.flight.progress} : null,
    cameraBusy: e.camera.busy(),
    lens: {x: lens.x, y: lens.y, z: lens.z, unit: lens.unit},
    eye: [eye[0], eye[1], eye[2]],
    centerOffsetX: e.frame.centerOffsetX,
    originY: e.frame.originY,
    star: star ? [star[0], star[1], star[2]] : null,
    cardId: model ? model.system.cardId : null,
  };
}"""

TRACE_JS = """() => {
  const e = window.__lensEngine;
  if (!e || !e.camera) return null;
  const c = e.camera;
  const back = c.basis && c.basis[2] ? c.basis[2] : null;
  return {
    q: c.q ? [...c.q] : null,
    forward: back ? [-back[0], -back[1], -back[2]] : null,
    flight: c.flight ? { progress: c.flight.progress } : null,
    selected: e.selected,
    pas: e.pasSelected,
    center: c.center ? [...c.center] : null,
    distance: c.distance,
  };
}"""

SET_ENTRY_JS = """([cardId, degrees]) => {
  const e = window.__lensEngine;
  const c = e.camera;
  const index = e.models.findIndex(m => m.system.cardId === cardId);
  if (index < 0 || !e.world[index]) return null;
  const p = e.world[index];
  const radius = Math.hypot(p[0], p[1], p[2]);
  const yaw = Math.atan2(p[0], p[2]);
  const pitch = -Math.asin(Math.max(-1, Math.min(1, p[1] / radius)));
  const axis = (i, a) => { const v = [0, 0, 0]; v[i] = Math.sin(a / 2); return [...v, Math.cos(a / 2)]; };
  const prod = (p, q) => {
    const [x, y, z, s] = p; const [a, b, c, d] = q;
    return [s*a + x*d + y*c - z*b, s*b + y*d + z*a - x*c, s*c + z*d + x*b - y*a, s*d - x*a - y*b - z*c];
  };
  const goal = prod(prod(axis(1, yaw), axis(0, pitch)), [0, 0, 0, 1]);
  c.q = prod(axis(1, degrees * Math.PI / 180), goal);
  c.dirty = true;
  e.dirty = true;
  return c.q;
}"""

CHIP_JS = """() => {
  const shown = el => !!el && !el.hidden && (!el.checkVisibility || el.checkVisibility({visibilityProperty: true}));
  const chip = document.querySelector('.constellation-hud .lbl.pas');
  return {visible: shown(chip)};
}"""

LABELS_JS = """() => {
  const shown = el => !!el && !el.hidden && (!el.checkVisibility || el.checkVisibility({visibilityProperty: true}));
  const box = el => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; };
  const hit = (a, b) => a[0] < b[2] - 1 && b[0] < a[2] - 1 && a[1] < b[3] - 1 && b[1] < a[3] - 1;
  const labels = [...document.querySelectorAll('.constellation-hud .lbl.orb')].filter(shown)
    .map(el => {
      const r = el.getBoundingClientRect();
      return {box: box(el), width: Math.round(r.width * 10) / 10, text: (el.textContent || '').trim().slice(0, 24)};
    });
  const bracketPath = document.querySelector('.constellation-hud svg .frame.locked[data-kind="star"] .brackets');
  const bracket = bracketPath && shown(bracketPath) ? box(bracketPath) : null;
  const overlaps = [];
  for (let i = 0; i < labels.length; i++) {
    if (labels[i].width < 104) overlaps.push('width:' + labels[i].text + ':' + labels[i].width.toFixed(1));
    for (let j = i + 1; j < labels.length; j++) {
      if (hit(labels[i].box, labels[j].box)) overlaps.push('label:' + labels[i].text + '|' + labels[j].text);
    }
    if (bracket && hit(labels[i].box, bracket)) overlaps.push('bracket:' + labels[i].text);
  }
  return {count: labels.length, overlaps, bracket};
}"""


class Invalid(Exception):
    pass


class FramingLensFake(L.LensFake):
    def handle(self, route):
        url = urlsplit(route.request.url)
        query = parse_qs(url.query)
        if url.path == "/api/sessions" and query.get("session_id") == ["lens-pas-1"]:
            row = I.raw_session("lens-pas-1", "영구 세션 1", persistent=True)
            return route.fulfill(json={"sessions": [row], "total": 1})
        return super().handle(route)


def invalid(message):
    if SCREEN_PROBE:
        print(f"측정 무효: {message}", flush=True)
        raise SystemExit(2)
    raise Invalid(message)


def resolve_baseline(value=None):
    raw = value or os.environ.get("CARD2571_FRAMING_BASELINE")
    return Path(raw) if raw else None


def baseline_path(name, width):
    if BASELINE is None:
        invalid("기준선 폴더가 없다")
    return BASELINE / f"{name}-{width}.png"


def pixels(png):
    return np.asarray(Image.open(io.BytesIO(png)).convert("RGB"), dtype=np.int16)


def read_state(page):
    return page.evaluate(STATE_JS)


def open_app(page, ctx, fake, engine_time=0.0):
    page.clock.install(time=L.BASE_TIME)
    page.clock.pause_at(L.BASE_TIME)
    width = ctx["width"]
    page.set_viewport_size({"width": width, "height": 900})
    I.prepare_page(page, {"base_url": ctx["base_url"], "theme": ctx["theme"]}, fake, width)
    page.set_viewport_size({"width": width, "height": 900})
    page.emulate_media(color_scheme="dark", reduced_motion="no-preference")
    page.goto(f"{ctx['base_url']}/constellation", wait_until="domcontentloaded", timeout=120000)
    for _ in range(300):
        if page.evaluate(L.MOUNT_JS) and page.evaluate(L.ENGINE_JS) and page.evaluate(
                "() => Boolean(window.__lensEngine && window.__lensEngine.models && window.__lensEngine.models.length > 0)"):
            break
        page.clock.run_for(16)
    else:
        invalid("Constellation이 제 시간에 뜨지 않았다")
    page.clock.run_for(16)
    if not page.evaluate(L.WEBGL_JS):
        invalid("WebGL을 만들지 못했다")
    page.evaluate("() => document.fonts.ready")
    L.pause_engine(page)
    page.mouse.move(4, 4)
    page.evaluate("(t) => { const e = window.__lensEngine; e.time = t; e.dirty = true; }", engine_time)
    page.clock.run_for(600)


def finish(page):
    page.evaluate("() => { const e = window.__lensEngine; if (e && e.raf) cancelAnimationFrame(e.raf); }")
    page.clock.resume()


FORCE_FRAME_JS = """() => {
  const e = window.__lensEngine;
  if (e && e.frame) e.updateFrame(performance.now());
}"""


def sync_clock(page):
    for _ in range(4):
        page.evaluate("() => { const e = window.__lensEngine; if (e) e.dirty = true; }")
        page.clock.run_for(16)
        page.evaluate(FORCE_FRAME_JS)


def settle_detail(page):
    for _ in range(8):
        page.clock.fast_forward(1000)
        if page.evaluate("() => Boolean(window.__lensEngine) && window.__lensEngine.camera.flight === null "
                         "&& !window.__lensEngine.camera.busy()"):
            return
    invalid("카드 상세 비행이 제 시간에 끝나지 않았다")


def set_time(page, value):
    page.evaluate("(t) => { const e = window.__lensEngine; e.time = t; e.dirty = true; }", value)
    page.clock.run_for(600)


def select_detail(page, card):
    sync_clock(page)
    L.select_card(page, card[0], card[1])
    settle_detail(page)


def assert_baseline(page, name, width):
    path = baseline_path(name, width)
    if not path.is_file():
        invalid(f"기준선 파일이 없다: {path.name}")
    saved = pixels(path.read_bytes())
    current = pixels(page.screenshot())
    if saved.shape != current.shape:
        invalid(f"기준선 그림 크기가 다르다: {path.name} {saved.shape} != {current.shape}")
    diff = np.abs(saved - current)
    mean = float(diff.mean())
    if mean > MEAN_LIMIT:
        raise AssertionError(f"기준선과 다르다 {path.name}: 평균 차 {mean:.3f} > {MEAN_LIMIT}")


def assert_chip(page, name):
    info = page.evaluate(CHIP_JS)
    if info["visible"]:
        raise AssertionError(f"{name}: 카드 상세에서 PAS 칩이 그려졌다 {info}")
    return info


def assert_labels(page, name):
    info = page.evaluate(LABELS_JS)
    if info["overlaps"]:
        raise AssertionError(f"{name}: 위성 레이블 검사 실패 {info['overlaps'][:4]}")
    return info


def measure_detail(page, ctx, name, *, centered=True):
    assert_chip(page, name)
    assert_labels(page, name)
    state = read_state(page)
    if state is None:
        invalid(f"{name}: 엔진 상태를 읽지 못했다")
    if state["selected"] < 0 or state["pas"]:
        raise AssertionError(f"{name}: 카드 상세 상태가 아니다 {state}")
    star = state["star"]
    if star is None:
        raise AssertionError(f"{name}: 고른 별의 화면 위치를 읽지 못했다")
    center_distance = math.hypot(star[0] - state["centerOffsetX"], star[1] - state["originY"])
    lens_distance = math.hypot(star[0] - state["lens"]["x"], star[1] - state["lens"]["y"])
    jitter = jitter_angle_deg(state["cardId"])
    if centered:
        if center_distance > CENTER_LIMIT_PX:
            raise AssertionError(f"{name}: 고른 별이 투영 가운데에서 {center_distance:.2f}px > {CENTER_LIMIT_PX}px")
        if jitter >= JITTER_LENS_MIN_DEG and lens_distance <= LENS_STAR_MIN_PX:
            raise AssertionError(
                f"{name}: 흔들림 {jitter:.2f}도 카드 {state['cardId']}의 블랙홀 투영 위치가 고른 별에서 {lens_distance:.2f}px <= {LENS_STAR_MIN_PX}px")
    S.measure(page, ctx)
    return state


def angle_deg(a, b):
    na = math.hypot(*a)
    nb = math.hypot(*b)
    if na <= 0 or nb <= 0:
        raise Invalid("시선 각도를 잴 수 없다")
    dot = sum(x * y for x, y in zip(a, b)) / (na * nb)
    return math.degrees(math.acos(max(-1.0, min(1.0, dot))))


def read_camera(page):
    state = page.evaluate(TRACE_JS)
    if state is None or state["forward"] is None:
        invalid("카메라 상태를 읽지 못했다")
    return state


def wait_flight(page, card_id):
    page.wait_for_function("""(id) => {
      const e = window.__lensEngine;
      if (!e || !e.camera) return false;
      const index = e.models.findIndex(m => m.system.cardId === id);
      return index >= 0 && e.selected === index && e.camera.flight !== null;
    }""", arg=card_id, timeout=60000)


def trace_rotation(page, label, limit=90):
    previous = read_camera(page)
    if previous["flight"] is None:
        raise AssertionError(f"{label}: 비행이 시작되지 않았다")
    worst = 0.0
    for k in range(1, limit):
        page.clock.run_for(16)
        page.evaluate(FORCE_FRAME_JS)
        current = read_camera(page)
        worst = max(worst, angle_deg(previous["forward"], current["forward"]))
        previous = current
        if current["flight"] is None and k > 2:
            break
    else:
        raise AssertionError(f"{label}: 비행이 끝나지 않았다")
    if worst > 8:
        raise AssertionError(f"{label}: 16ms 프레임당 시선 변화 {worst:.3f}도 > 8")
    return worst


def overview(page, ctx):
    open_app(page, ctx, L.RecordFake())
    finish(page)
    if MODE == "gate":
        assert_baseline(page, "overview", ctx["width"])


def pas(page, ctx):
    open_app(page, ctx, L.RecordFake())
    L.open_pas(page)
    page.clock.run_for(600)
    finish(page)
    if MODE == "gate":
        assert_baseline(page, "pas", ctx["width"])


def detail_orbit(seconds):
    def state(page, ctx):
        open_app(page, ctx, FramingLensFake())
        select_detail(page, RUN_CARD)
        set_time(page, seconds)
        measure_detail(page, ctx, f"{ctx['name']}-{ctx['width']}")
        finish(page)
    return state


def flight_mid(page, ctx):
    open_app(page, ctx, FramingLensFake())
    sync_clock(page)
    L.select_card(page, RUN_CARD[0], RUN_CARD[1])
    page.clock.run_for(260)
    state = None
    for _ in range(20):
        state = read_state(page)
        if state is None:
            invalid("비행 중간: 엔진 상태를 읽지 못했다")
        if state["flight"] is None or state["flight"]["progress"] >= 0.45:
            break
        page.clock.run_for(16)
    if state["flight"] is None:
        raise AssertionError(f"비행 중간: 비행이 이미 끝났다 {state}")
    if not 0.35 <= state["flight"]["progress"] <= 0.9:
        raise AssertionError(f"비행 중간 진행률 {state['flight']['progress']}이 가운데가 아니다")
    assert_chip(page, f"{ctx['name']}-{ctx['width']}")
    finish(page)


def detail_drag(page, ctx):
    open_app(page, ctx, FramingLensFake())
    select_detail(page, RUN_CARD)
    set_time(page, 0)
    before = read_state(page)
    if before is None:
        invalid("끌기 전 엔진 상태를 읽지 못했다")
    point = P.free_point(page, P.CANVAS)
    if point is None:
        invalid("끌 지점을 찾지 못했다")
    page.mouse.move(point["x"], point["y"])
    page.mouse.down()
    for step in range(1, 9):
        page.mouse.move(point["x"] + step * 2, point["y"])
        page.wait_for_timeout(16)
    page.mouse.up()
    page.evaluate("() => { const c = window.__lensEngine.camera; c.velocity = [0, 0]; c.cancelInput(); }")
    page.clock.run_for(600)
    state = measure_detail(page, ctx, f"{ctx['name']}-{ctx['width']}", centered=False)
    moved = math.hypot(state["lens"]["x"] - before["lens"]["x"], state["lens"]["y"] - before["lens"]["y"])
    if moved <= 2:
        raise AssertionError(f"끌어 돌린 뒤에도 블랙홀 투영 위치가 움직이지 않았다: {moved:.2f}px")
    finish(page)


def detail_card(card, seconds, label):
    def state(page, ctx):
        open_app(page, ctx, L.RecordFake())
        select_detail(page, card)
        set_time(page, seconds)
        measure_detail(page, ctx, f"{ctx['name']}-{ctx['width']}")
        finish(page)
    return state


def detail_many(page, ctx):
    open_app(page, ctx, L.RecordFake())
    select_detail(page, MANY_CARD)
    set_time(page, 0)
    measure_detail(page, ctx, f"{ctx['name']}-{ctx['width']}")
    finish(page)


def entry_rotation(degrees):
    def state(page, ctx):
        open_app(page, ctx, FramingLensFake())
        sync_clock(page)
        if page.evaluate(SET_ENTRY_JS, [RUN_CARD[0], degrees]) is None:
            invalid("진입 상대 방위를 걸 별의 세계 좌표를 찾지 못했다")
        sync_clock(page)
        page.evaluate(FORCE_FRAME_JS)
        L.select_card(page, RUN_CARD[0], RUN_CARD[1])
        wait_flight(page, RUN_CARD[0])
        worst = trace_rotation(page, f"entry-{degrees}-{ctx['width']}")
        measure_detail(page, ctx, f"entry-{degrees}-{ctx['width']}")
        print(f"회전 연속 entry-{degrees} {ctx['width']} 최대 {worst:.3f}도", flush=True)
        finish(page)
    return state


def switch_opposite(page, ctx):
    open_app(page, ctx, L.RecordFake())
    select_detail(page, OPPOSITE_PAIR[0])
    sync_clock(page)
    page.evaluate(FORCE_FRAME_JS)
    L.select_card(page, OPPOSITE_PAIR[1][0], OPPOSITE_PAIR[1][1])
    wait_flight(page, OPPOSITE_PAIR[1][0])
    worst = trace_rotation(page, f"switch-opposite-{ctx['width']}")
    measure_detail(page, ctx, f"switch-opposite-{ctx['width']}")
    print(f"회전 연속 switch-opposite {ctx['width']} 최대 {worst:.3f}도", flush=True)
    finish(page)


def flight_opposite_mid(page, ctx):
    open_app(page, ctx, FramingLensFake())
    sync_clock(page)
    if page.evaluate(SET_ENTRY_JS, [RUN_CARD[0], 180]) is None:
        invalid("반대편 진입 상대 방위를 걸 별의 세계 좌표를 찾지 못했다")
    sync_clock(page)
    L.select_card(page, RUN_CARD[0], RUN_CARD[1])
    wait_flight(page, RUN_CARD[0])
    state = read_camera(page)
    for _ in range(60):
        page.clock.run_for(16)
        page.evaluate(FORCE_FRAME_JS)
        state = read_camera(page)
        if state["flight"] is None or state["flight"]["progress"] >= 0.45:
            break
    if state["flight"] is None:
        raise AssertionError(f"반대편 진입 비행 중간: 비행이 이미 끝났다 {state}")
    if not 0.3 <= state["flight"]["progress"] <= 0.9:
        raise AssertionError(f"반대편 진입 비행 중간 진행률 {state['flight']['progress']}이 가운데가 아니다")
    assert_chip(page, f"{ctx['name']}-{ctx['width']}")
    finish(page)


def escape_detail(page, ctx):
    open_app(page, ctx, FramingLensFake())
    select_detail(page, RUN_CARD)
    set_time(page, 0)
    for _ in range(3):
        page.keyboard.press("Escape")
        page.clock.run_for(120)
        state = read_state(page)
        if state is not None and state["selected"] < 0 and not state["pas"]:
            break
    else:
        raise AssertionError("Esc를 눌러도 카드 상세 선택이 풀리지 않았다")
    page.clock.fast_forward(1000)
    page.clock.fast_forward(1000)
    page.clock.run_for(600)
    state = read_state(page)
    if state is None or state["selected"] >= 0 or state["pas"]:
        raise AssertionError(f"나온 뒤 선택이 남아 있다 {state}")
    finish(page)


def detail_reenter(page, ctx):
    open_app(page, ctx, FramingLensFake())
    select_detail(page, RUN_CARD)
    set_time(page, 0)
    first = measure_detail(page, ctx, f"{ctx['name']}-first")
    for _ in range(3):
        page.keyboard.press("Escape")
        page.clock.run_for(120)
        state = read_state(page)
        if state is not None and state["selected"] < 0 and not state["pas"]:
            break
    else:
        raise AssertionError("Esc를 눌러도 카드 상세 선택이 풀리지 않았다")
    page.clock.fast_forward(1000)
    page.clock.fast_forward(1000)
    page.clock.run_for(600)
    page.get_by_test_id("ci-search-input").fill("")
    select_detail(page, RUN_CARD)
    set_time(page, 0)
    second = measure_detail(page, ctx, f"{ctx['name']}-second")
    moved = math.hypot(second["lens"]["x"] - first["lens"]["x"], second["lens"]["y"] - first["lens"]["y"])
    if moved > REENTER_LIMIT_PX:
        raise AssertionError(f"{ctx['name']}-{ctx['width']}: 다시 들어온 블랙홀 투영 위치 {moved:.2f}px > {REENTER_LIMIT_PX}px")
    finish(page)


def resize_detail(page, ctx):
    open_app(page, ctx, FramingLensFake())
    select_detail(page, RUN_CARD)
    set_time(page, 0)
    measure_detail(page, {**ctx, "name": f"{ctx['name']}-wide"}, f"{ctx['name']}-wide")
    page.set_viewport_size({"width": 1024, "height": 900})
    page.clock.run_for(600)
    measure_detail(page, {**ctx, "width": 1024, "name": f"{ctx['name']}-narrow"}, f"{ctx['name']}-narrow")
    page.set_viewport_size({"width": ctx["width"], "height": 900})
    page.clock.run_for(600)
    state = measure_detail(page, ctx, f"{ctx['name']}-back")
    if state["selected"] < 0:
        raise AssertionError("창 크기를 바꾼 뒤 카드 상세 선택이 풀렸다")
    finish(page)


def record_baseline(browser, url, widths, out):
    if BASELINE is None:
        invalid("기준선 폴더가 없다")
    shots = {}
    for width in widths:
        for name, fn in (("overview", overview), ("pas", pas)):
            context, page = new_page(browser, width)
            ctx = {"name": name, "base_url": url, "width": width, "theme": "dark", "out": out}
            try:
                fn(page, ctx)
                png = page.screenshot()
            finally:
                context.close()
            out.mkdir(parents=True, exist_ok=True)
            (out / f"{name}-{width}-dark.png").write_bytes(png)
            BASELINE.mkdir(parents=True, exist_ok=True)
            (BASELINE / f"{name}-{width}.png").write_bytes(png)
            if width == 1440:
                (BASELINE / f"{name}.png").write_bytes(png)
            shots[f"{name}-{width}"] = True
            print(f"기준선 기록 {name} {width}", flush=True)
    return shots


def new_page(browser, width):
    context = browser.new_context(viewport={"width": width, "height": 900}, color_scheme="dark",
                                  device_scale_factor=1, locale="ko-KR", timezone_id="Asia/Seoul",
                                  reduced_motion="no-preference")
    return context, context.new_page()


def gate_all(browser, url, widths, out):
    report = {"kind": "card2571_framing_probe", "states": [], "invalid": [], "failures": []}
    out.mkdir(parents=True, exist_ok=True)
    missing = [baseline_path(name, width).name for width in widths for name in ("overview", "pas")
               if not baseline_path(name, width).is_file()]
    if missing:
        report["invalid"].append(f"기준선이 없다: {', '.join(missing)}")
        (out / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"측정 무효: 기준선이 없다: {', '.join(missing)}")
        return 2
    states = [
        ("overview", overview, widths),
        ("pas", pas, widths),
        ("detail-run-43-0s", detail_orbit(0), widths),
        ("detail-run-43-40s", detail_orbit(40), widths),
        ("detail-run-43-80s", detail_orbit(80), widths),
        ("detail-run-43-120s", detail_orbit(120), widths),
        ("entry-0", entry_rotation(0), widths),
        ("entry-90", entry_rotation(90), widths),
        ("entry-135", entry_rotation(135), widths),
        ("entry-180", entry_rotation(180), widths),
        ("switch-opposite", switch_opposite, widths),
        ("flight-260ms", flight_mid, widths),
        ("flight-opposite-mid", flight_opposite_mid, [1440]),
        ("detail-dragged", detail_drag, widths),
        ("detail-3001-0s", detail_card(EMPTY_CARD, 0, "detail-3001-0s"), widths),
        ("detail-3001-59.5s", detail_card(EMPTY_CARD, 59.5, "detail-3001-59.5s"), widths),
        ("detail-99", detail_many, widths),
        ("detail-99-40s", detail_card(MANY_CARD, 40, "detail-99-40s"), widths),
        ("detail-99-80s", detail_card(MANY_CARD, 80, "detail-99-80s"), widths),
        ("escape-detail", escape_detail, [1440]),
        ("detail-reenter", detail_reenter, [1440]),
        ("resize-detail", resize_detail, [1440]),
    ]
    for name, fn, state_widths in states:
        for width in state_widths:
            context, page = new_page(browser, width)
            ctx = {"name": name, "base_url": url, "width": width, "theme": "dark", "out": out}
            item = {"name": name, "width": width, "ok": False, "error": None, "shot": None}
            try:
                fn(page, ctx)
                item["ok"] = True
            except Invalid as error:
                report["invalid"].append(f"{name}-{width}: {error}")
                item["error"] = f"Invalid: {error}"
            except AssertionError as error:
                report["failures"].append(f"{name}-{width}: {error}")
                item["error"] = f"AssertionError: {error}"
            finally:
                path = out / f"{name}-{width}-dark.png"
                try:
                    page.screenshot(path=str(path))
                    item["shot"] = str(path)
                except Exception:
                    traceback.print_exc()
                context.close()
            report["states"].append(item)
            print(f"{'PASS' if item['ok'] else 'FAIL'} {name} {width} {item['error'] or ''}", flush=True)
    (out / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    if report["invalid"]:
        for reason in report["invalid"]:
            print(f"측정 무효: {reason}")
        return 2
    if report["failures"]:
        print("미달: " + "; ".join(report["failures"]))
        return 1
    print("통과")
    return 0


def scenario(probe):
    global BASELINE, SCREEN_PROBE, SERVER, URL
    SCREEN_PROBE = True
    baseline = resolve_baseline()
    if baseline is None:
        invalid("기준선 폴더가 없다. --baseline 또는 CARD2571_FRAMING_BASELINE을 넘겨라")
    BASELINE = baseline
    SERVER, URL = P.start_server()
    atexit.register(lambda: (SERVER.shutdown(), SERVER.server_close()))
    probe.base_url = probe.base_url or URL
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="no-preference")
    allow = ALLOW
    full = [1440, 1280, 1024]
    probe.state("overview", overview, widths=full, themes=["dark"], allow=allow)
    probe.state("pas", pas, widths=full, themes=["dark"], allow=allow)
    probe.state("detail-run-43-0s", detail_orbit(0), widths=full, themes=["dark"], allow=allow)
    probe.state("detail-run-43-40s", detail_orbit(40), widths=full, themes=["dark"], allow=allow)
    probe.state("detail-run-43-80s", detail_orbit(80), widths=full, themes=["dark"], allow=allow)
    probe.state("detail-run-43-120s", detail_orbit(120), widths=full, themes=["dark"], allow=allow)
    for degrees in ROTATION_ANGLES:
        probe.state(f"entry-{degrees}", entry_rotation(degrees), widths=full, themes=["dark"], allow=allow)
    probe.state("switch-opposite", switch_opposite, widths=full, themes=["dark"], allow=allow)
    probe.state("flight-260ms", flight_mid, widths=full, themes=["dark"], allow=allow)
    probe.state("flight-opposite-mid", flight_opposite_mid, widths=[1440], themes=["dark"], allow=allow)
    probe.state("detail-dragged", detail_drag, widths=full, themes=["dark"], allow=allow)
    probe.state("detail-3001-0s", detail_card(EMPTY_CARD, 0, "detail-3001-0s"), widths=full, themes=["dark"], allow=allow)
    probe.state("detail-3001-59.5s", detail_card(EMPTY_CARD, 59.5, "detail-3001-59.5s"), widths=full, themes=["dark"], allow=allow)
    probe.state("detail-99", detail_many, widths=full, themes=["dark"], allow=allow)
    probe.state("detail-99-40s", detail_card(MANY_CARD, 40, "detail-99-40s"), widths=full, themes=["dark"], allow=allow)
    probe.state("detail-99-80s", detail_card(MANY_CARD, 80, "detail-99-80s"), widths=full, themes=["dark"], allow=allow)
    probe.state("escape-detail", escape_detail, widths=[1440], themes=["dark"], allow=allow)
    probe.state("detail-reenter", detail_reenter, widths=[1440], themes=["dark"], allow=allow)
    probe.state("resize-detail", resize_detail, widths=[1440], themes=["dark"], allow=allow)


def main(argv=None):
    parser = argparse.ArgumentParser(description="카드 #2571 Constellation 카드 상세 구도 프로브")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--record", action="store_true", help="전체 보기와 PAS 기준선을 기록한다")
    mode.add_argument("--gate", action="store_true", help="기준선과 카드 상세 구도를 검증한다")
    parser.add_argument("--baseline", default=None, help="기준선 폴더(없으면 CARD2571_FRAMING_BASELINE)")
    parser.add_argument("--out", required=True)
    parser.add_argument("--widths", default=",".join(str(width) for width in WIDTHS))
    args = parser.parse_args(argv)

    global BASELINE, MODE, SCREEN_PROBE
    baseline = resolve_baseline(args.baseline)
    if baseline is None:
        print("측정 무효: 기준선 폴더가 없다. --baseline 또는 CARD2571_FRAMING_BASELINE을 넘겨라")
        return 2
    BASELINE = baseline
    MODE = "record" if args.record else "gate"
    SCREEN_PROBE = False
    widths = [int(value) for value in args.widths.split(",") if value.strip()]
    if not widths or any(width <= 0 for width in widths):
        print("측정 무효: 폭 목록이 잘못됐다")
        return 2
    if not (ROOT / "unified-dashboard" / "dist").is_dir():
        print("측정 무효: unified-dashboard/dist 가 없다")
        return 2
    out = Path(args.out)
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        server, url = P.start_server()
        try:
            if args.record:
                record_baseline(browser, url, widths, out)
                print(f"기준선 기록: {BASELINE}")
                return 0
            return gate_all(browser, url, widths, out)
        finally:
            browser.close()
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    raise SystemExit(main())
