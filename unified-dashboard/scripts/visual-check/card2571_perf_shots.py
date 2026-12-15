#!/usr/bin/env python3
"""카드 #2571 성능 단위(Constellation 레이블·갱신) 화면 프로브.

python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
    unified-dashboard/scripts/visual-check/card2571_perf_shots.py \
    --out .local/tmp/card2571/card2571-perf/shots/probe-a \
    --widths 1440,1280,1024 --themes dark --only overview,detail99,detail400

python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
    unified-dashboard/scripts/visual-check/card2571_perf_shots.py \
    --out .local/tmp/card2571/card2571-perf/shots/probe-b \
    --widths 1440,1280,1024 --themes dark --only detail99-max,detail400-updated,detail400-outside,paused-card
"""
from __future__ import annotations

import atexit
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "scripts" / "visual-check"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import card2571_perf_page as P  # noqa: E402
from card2571_index_probe import COMMON, geometry, overlap  # noqa: E402
from card2571_perf_fixtures import PerfFake  # noqa: E402
from card2571_perf_probe import emit  # noqa: E402

CARDS = {"R": ("desk-3018", 3018), "L": ("desk-3100", 3100)}
UPDATES = 50
UPDATED_SESSION = "perf-l-3100-run-3"
OUTSIDE_SESSION = "perf-l-3100-old"

ALLOW = COMMON + (
    {"rule": "contrast", "selector": ".constellation-hud .lbl .lines",
     "why": "r22 정본: 은하 위 반투명 라벨(뒤 별·성운 화소에 따라 잰 대비가 흔들림)."},
    {"rule": "contrast", "selector": ".constellation-hud .lbl .num",
     "why": "r22 정본: 은하 위 반투명 라벨의 번호 줄(뒤 별·성운 화소에 따라 잰 대비가 흔들림)."},
    {"rule": "contrast", "selector": '[data-testid="ci-ledger"] [data-rail-group="queued"] .v3-card-rail-group-head > span:first-child',
     "why": "왼쪽 목록 스크롤 경계(780px)에 3px만 걸친 대기 묶음 머리 이름이 잘린 조각으로 잡힌 대비 오탐(묶음 머리는 스크롤 컨테이너 밖으로 잘려 보이지 않음)."},
    {"rule": "contrast", "selector": '[data-testid="ci-ledger"] [data-rail-group="queued"] .v3-card-rail-group-head > .v3-card-rail-group-count',
     "why": "왼쪽 목록 스크롤 경계(780px)에 3px만 걸친 대기 묶음 머리 수가 잘린 조각으로 잡힌 대비 오탐(묶음 머리는 스크롤 컨테이너 밖으로 잘려 보이지 않음)."},
)

SERVER = None
URL = None

METRICS = """() => {
  const shown = element => !!element && !element.hidden && element.checkVisibility({visibilityProperty: true});
  const box = element => {
    const r = element.getBoundingClientRect();
    return [r.left, r.top, r.right, r.bottom];
  };
  const hit = (a, b) => a[0] < b[2] - 1 && b[0] < a[2] - 1 && a[1] < b[3] - 1 && b[1] < a[3] - 1;
  const labels = [...document.querySelectorAll('.constellation-hud .lbl.orb')];
  const visible = labels.filter(shown);
  const legend = document.querySelector('[data-testid=ci-legend]');
  const legendBox = legend && shown(legend) ? box(legend) : null;
  return {
    orbits: labels.length,
    obstacles: [...document.querySelectorAll('[data-obstacle]')]
      .filter(element => element.checkVisibility({visibilityProperty: true}))
      .map(box),
    shown: visible.map(label => label.dataset.sid).filter(Boolean),
    legendOverlaps: legendBox ? visible.filter(label => hit(box(label), legendBox)).map(label => label.dataset.sid) : [],
    labels: visible.map(label => {
      const rect = label.getBoundingClientRect();
      const content = label.querySelector('.readout') || label;
      const last = label.querySelector('.last');
      const lineHeight = last ? parseFloat(getComputedStyle(last).lineHeight) : 0;
      const lastBox = last ? last.getBoundingClientRect() : null;
      return {
        sid: label.dataset.sid || null,
        box: box(label),
        width: Math.round(rect.width * 10) / 10,
        overflow: Math.round((content.getBoundingClientRect().bottom - rect.bottom) * 10) / 10,
        lastLines: lastBox && lineHeight ? Math.round((lastBox.height / lineHeight) * 10) / 10 : null,
      };
    }),
  };
}"""


def scenario(probe):
    global SERVER, URL
    SERVER, URL = P.start_server()
    atexit.register(lambda: (SERVER.shutdown(), SERVER.server_close()))

    probe.state("overview", overview, widths=[1440, 1024], themes=["dark"], allow=ALLOW)
    probe.state("detail99", detail99, widths=[1440, 1024], themes=["dark"], allow=ALLOW)
    probe.state("detail99-max", detail99_max, widths=[1280], themes=["dark"], allow=ALLOW)
    probe.state("detail400", detail400, widths=[1440, 1024], themes=["dark"], allow=ALLOW)
    probe.state("detail400-updated", detail400_updated, widths=[1440, 1024], themes=["dark"], allow=ALLOW)
    probe.state("detail400-outside", detail400_outside, widths=[1440, 1024], themes=["dark"], allow=ALLOW)
    probe.state("paused-card", paused_card, widths=[1440, 1024], themes=["dark"], allow=ALLOW)


def open_shape(page, ctx, shape, *, pause=False):
    fake = PerfFake(shape)
    page.set_viewport_size({"width": ctx["width"], "height": 900})
    P.open_app(page, {"base_url": URL, "theme": ctx["theme"]}, fake, width=ctx["width"], height=900, pas_native=True)
    page.wait_for_timeout(2500)
    if pause:
        P.pause(page)
        page.wait_for_timeout(600)
    return fake


def measure(page, ctx, *, orbits=None, selected=None):
    where = f"{ctx['name']}-{ctx['width']}-{ctx['theme']}"
    seen = geometry(page)
    assert seen["scroll"] <= seen["width"] + 1, (where, "가로 넘침", seen["scroll"], seen["width"])
    for name, rect in seen["panes"].items():
        if rect is None:
            continue
        assert rect[0] >= -1 and rect[2] <= seen["width"] + 1, (where, f"{name} 화면 밖", rect)
        assert rect[1] >= -1 and rect[3] <= seen["height"] + 1, (where, f"{name} 세로 밖", rect)
    assert seen["fonts"], (where, "칸 글자 표본 없음", seen)
    assert min(item["size"] for item in seen["fonts"]) >= 13, (where, "칸 글자 13px 미만", seen["fonts"])
    if seen["labels"]:
        assert seen["hudFonts"], (where, "HUD 글자 표본 없음", seen)
        assert min(item["size"] for item in seen["hudFonts"]) >= 13, (where, "HUD 글자 13px 미만", seen["hudFonts"])
    assert seen["design"] == "index" and seen["look"] == "obsidian" and seen["dark"], (where, "표면 표식", seen)

    metrics = page.evaluate(METRICS)
    obstacles = metrics["obstacles"]
    for entry in seen["calls"]:
        box = entry["box"]
        for rect in obstacles:
            inside = rect[0] <= box[0] and box[2] <= rect[2] and rect[1] <= box[1] and box[3] <= rect[3]
            deep = box[0] < rect[2] - 2 and rect[0] < box[2] - 2 and box[1] < rect[3] - 2 and rect[1] < box[3] - 2
            if not inside:
                assert not deep, (where, "인출선과 장애물 겹침", entry, rect)

    for item in metrics["labels"]:
        for rect in obstacles:
            assert not overlap(item["box"], rect), (where, "위성 레이블과 칸 겹침", item, rect)
        assert item["width"] >= 104, (where, "위성 레이블 폭 104px 미만", item)
        assert item["overflow"] <= 0.5, (where, "레이블 내용이 상자 아래로 넘침", item)
        assert item["lastLines"] is not None and item["lastLines"] <= 1, (where, "메시지 줄이 한 줄이 아님", item)
    if orbits is not None:
        assert metrics["orbits"] <= orbits, (where, "위성 레이블 수 초과", metrics["orbits"], orbits)
    if selected is not None:
        assert selected in metrics["shown"], (where, "고른 세션 레이블이 보이지 않음", selected, metrics["shown"][:6])
    assert not metrics["legendOverlaps"], (where, "범례와 위성 레이블이 겹침", metrics["legendOverlaps"])
    return seen


def overview(page, ctx):
    open_shape(page, ctx, "R")
    page.wait_for_timeout(1500)
    measure(page, ctx)


def detail99(page, ctx):
    open_shape(page, ctx, "R", pause=True)
    P.select_card(page, *CARDS["R"])
    page.wait_for_timeout(1000)
    measure(page, ctx)


def drag_handle(page, testid, dx):
    handle = page.get_by_test_id(testid)
    box = handle.bounding_box()
    x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    page.mouse.move(x, y)
    page.mouse.down()
    for index in range(1, 13):
        page.mouse.move(x + dx * index / 12, y)
        page.wait_for_timeout(16)
    page.mouse.up()


def detail99_max(page, ctx):
    open_shape(page, ctx, "R", pause=True)
    P.select_card(page, *CARDS["R"])
    page.wait_for_timeout(1500)
    drag_handle(page, "ci-resizer-left", 100)
    drag_handle(page, "ci-resizer-right", -300)
    page.mouse.move(4, 4)
    page.wait_for_timeout(1500)
    left = page.get_by_test_id("ci-resizer-left")
    right = page.get_by_test_id("ci-resizer-right")
    assert left.get_attribute("aria-valuenow") == "392", left.get_attribute("aria-valuenow")
    assert right.get_attribute("aria-valuenow") == "420", right.get_attribute("aria-valuenow")
    assert left.get_attribute("aria-valuemax") == "392", left.get_attribute("aria-valuemax")
    assert right.get_attribute("aria-valuemax") == "420", right.get_attribute("aria-valuemax")
    seen = measure(page, ctx)
    ledger, inspector = seen["panes"]["ledger"], seen["panes"]["inspector"]
    gap = seen["width"] - 16 * 2 - (ledger[2] - ledger[0]) - (inspector[2] - inspector[0])
    assert abs(gap - 436) <= 1, ("은하 가운데 폭", gap)
    print(f"MEASURE detail99-max {ctx['width']} left=392 right=420 center={gap:.1f}")


def detail400(page, ctx):
    open_shape(page, ctx, "L", pause=True)
    P.select_card(page, *CARDS["L"])
    page.wait_for_timeout(1000)
    measure(page, ctx, orbits=99)


def detail400_updated(page, ctx):
    open_shape(page, ctx, "L", pause=True)
    P.select_card(page, *CARDS["L"])
    page.wait_for_timeout(700)
    for index in range(1, UPDATES + 1):
        emit(page, UPDATED_SESSION, index, prefix="화면 갱신", event_id=8000 + index)
        page.wait_for_timeout(200)
    page.wait_for_timeout(700)
    measure(page, ctx, orbits=99)


def open_outside_session(page):
    detail = page.get_by_test_id("ci-card-detail")
    more = detail.locator("button", has_text="외 ")
    assert more.count(), "카드 상세에서 세션 펼치기 버튼을 찾지 못했습니다"
    more.first.click()
    page.wait_for_timeout(1200)
    button = page.locator(f'button.v3-chronicle-open[data-chronicle-session="{OUTSIDE_SESSION}"]')
    assert button.count(), ("카드 상세 세션 기록에서 옛 세션을 찾지 못했습니다", OUTSIDE_SESSION)
    button.first.click()


def detail400_outside(page, ctx):
    open_shape(page, ctx, "L", pause=True)
    P.select_card(page, *CARDS["L"])
    page.wait_for_timeout(700)
    open_outside_session(page)
    page.wait_for_timeout(1100)
    measure(page, ctx, orbits=99, selected=OUTSIDE_SESSION)


def paused_card(page, ctx):
    open_shape(page, ctx, "R")
    P.pause(page)
    page.wait_for_timeout(700)
    P.select_card(page, *CARDS["R"])
    page.wait_for_timeout(1000)
    measure(page, ctx)
