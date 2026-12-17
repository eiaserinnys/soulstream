#!/usr/bin/env python3
"""카드 #2571 panels 단위 시각 검수: 왼쪽 카드 목록, 오른쪽 카드 상세, 칸 폭 한도, 숨김 정지.

python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
    unified-dashboard/scripts/visual-check/card2571_panels_probe.py \
    --out <out> \
    --widths 1920,1440,1280,1024 --themes dark
"""
from __future__ import annotations

import atexit
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "scripts" / "visual-check"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from playwright.sync_api import expect  # noqa: E402
import card2571_perf_page as P  # noqa: E402
from card2571_index_probe import (  # noqa: E402
    CARD_DETAIL, CARD_SESSION, COMMON, INSPECTOR, MANY_CARD, MANY_SESSION, SQUARE, TARGET_CARD, TARGET_TITLE,
    IndexFake, card_row, expand_group, geometry, open_index, overlap, prepare_page, raw_session, set_hidden,
)

STARLESS_CARD = "desk-2090"
STARLESS_TITLE = "카드 커멘트 알림이 두 번 오는 문제"
RAF_SCRIPT = """(() => {
  window.__rafCalls = 0;
  const native = window.requestAnimationFrame;
  window.requestAnimationFrame = function (callback) {
    window.__rafCalls += 1;
    return native.call(window, callback);
  };
})();"""
PANELS_ALLOW = COMMON + (
    {"rule": "pill-shape", "selector": '[data-testid="ci-usage-toggle"]',
     "why": "index 스킨 도구 띠의 주간 사용량 아이콘 단추 각짐(기존 공용 DashboardIconCap, r10 시안 정본)"},
)
CARD_LIST_NOTE_ALLOW = PANELS_ALLOW + (
    {"rule": "pill-shape", "selector": ".ci-canvas-note > button", "why": SQUARE},
    {"rule": "pill-shape", "selector": '.ci-canvas-note[role="alert"] > button', "why": SQUARE},
)
CARD_LIST_ERROR_ALLOW = CARD_LIST_NOTE_ALLOW + (
    {"rule": "console-error", "selector": "console",
     "why": "카드 목록 실패 상태를 만들려고 낸 503 응답"},
)

SERVER = None
URL = None


class PanelsFake(IndexFake):
    def __init__(self):
        super().__init__()
        existing = [row for row in self.session_rows if row["card_id"] == MANY_CARD and row["agent_session_id"] != MANY_SESSION]
        for index in range(len(existing), 99):
            self.session_rows.append(raw_session(
                f"{MANY_SESSION}-extra-{index:02d}", f"자식 세션 {index + 1:02d}",
                card=MANY_CARD, caller=MANY_SESSION,
            ))
        self.by_id = {item["agent_session_id"]: item for item in self.session_rows}


def index_ctx(ctx):
    return {"base_url": URL, "theme": ctx["theme"], "width": ctx["width"], "name": ctx["name"], "out": ctx["out"]}


def finish_pas(page, fake):
    session_id = fake.pas_sessions[0]["session_id"]
    for _ in range(60):
        if session_id in page.evaluate("() => window.__perf.detailIds()"):
            break
        page.wait_for_timeout(100)
    assert session_id in page.evaluate("() => window.__perf.detailIds()"), ("PAS 스트림 없음", session_id)
    page.evaluate("([sid]) => window.__perf.emitDetail(sid, 'history_sync', {type: 'history_sync', last_event_id: 50, is_live: true}, 50)", [session_id])
    page.wait_for_function("() => !document.querySelector('.ci-pas-dock .v3-frame-loading-label')", timeout=30000)


def open_panels(page, ctx, fake=None):
    fake = fake or PanelsFake()
    P.open_app(page, {"base_url": URL, "theme": ctx["theme"]}, fake,
               width=ctx["width"], height=900, pas_native=True)
    finish_pas(page, fake)
    page.wait_for_selector('[data-testid=ci-ledger] .v3-card-rail-row', timeout=60000)
    page.wait_for_timeout(400)
    search = page.get_by_test_id("ci-search").bounding_box()
    page.mouse.move(search["x"] + search["width"] / 2, search["y"] + search["height"] / 2)
    page.wait_for_timeout(1000)
    return fake


def freeze_scene(page):
    page.evaluate("""() => {
      const perf = window.__perf;
      const engine = perf?.engine || perf?.findEngine?.();
      if (engine) engine.setPaused(true);
    }""")
    previous = None
    stable = 0
    for _ in range(40):
        page.wait_for_timeout(100)
        current = page.evaluate("""() => [...document.querySelectorAll('.constellation-hud .lbl.orb')]
          .filter(element => !element.hidden)
          .map(element => {
            const r = element.getBoundingClientRect();
            return [element.dataset.j, r.left, r.top, r.width, r.height];
          })""")
        if current == previous:
            stable += 1
            if stable >= 3:
                return
        else:
            stable = 0
            previous = current


def obstacle_boxes(page):
    return page.evaluate("""() => [...document.querySelectorAll('[data-obstacle]')]
      .filter(element => element.checkVisibility({visibilityProperty: true}))
      .map(element => { const r = element.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; })
      .filter(box => box[2] - box[0] > 0 && box[3] - box[1] > 0)""")


def assert_panel_layout(page, ctx):
    seen = geometry(page)
    where = f"{ctx['name']}-{ctx['width']}-{ctx['theme']}"
    assert seen["scroll"] <= seen["width"] + 1, (where, "가로 넘침", seen["scroll"], seen["width"])
    for name, rect in seen["panes"].items():
        if rect is None:
            continue
        assert rect[0] >= -1 and rect[2] <= seen["width"] + 1, (where, f"{name} 화면 밖", rect)
        assert rect[1] >= -1 and rect[3] <= seen["height"] + 1, (where, f"{name} 세로 밖", rect)
    obstacles = obstacle_boxes(page)
    assert obstacles, (where, "장애물 표본 없음")
    for entry in seen["labels"]:
        for rect in obstacles:
            assert not overlap(entry["box"], rect), (where, "레이블과 칸 겹침", entry, rect)
    for entry in seen["calls"]:
        for rect in obstacles:
            assert not overlap(entry["box"], rect), (where, "인출선과 칸 겹침", entry, rect)
    assert seen["fonts"], (where, "칸 글자 표본 없음", seen)
    assert min(item["size"] for item in seen["fonts"]) >= 13, (where, "칸 글자 13px 미만", seen["fonts"])
    if seen["labels"]:
        assert seen["hudFonts"], (where, "HUD 글자 표본 없음", seen)
        assert min(item["size"] for item in seen["hudFonts"]) >= 13, (where, "HUD 글자 13px 미만", seen["hudFonts"])
    assert seen["design"] == "index" and seen["look"] == "obsidian" and seen["dark"], (where, "표면 표식", seen)
    return seen, obstacles


def panel(page, selector):
    return page.evaluate("""selector => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const r = element.getBoundingClientRect();
      return {left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height};
    }""", selector)


def drag_handle(page, testid, dx, steps=16):
    handle = page.get_by_test_id(testid)
    box = handle.bounding_box()
    x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    page.mouse.move(x, y)
    page.mouse.down()
    for index in range(1, steps + 1):
        page.mouse.move(x + dx * index / steps, y)
        page.wait_for_timeout(16)
    page.mouse.up()
    page.wait_for_timeout(200)


def double_click_handle(page, testid):
    box = page.get_by_test_id(testid).bounding_box()
    page.mouse.dblclick(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
    page.wait_for_timeout(220)


def handles(page):
    return page.evaluate("""() => {
      const read = id => {
        const element = document.querySelector(`[data-testid="${id}"]`);
        if (!element) return null;
        return {now: Number(element.getAttribute('aria-valuenow')), max: Number(element.getAttribute('aria-valuemax')),
                min: Number(element.getAttribute('aria-valuemin'))};
      };
      return {left: read('ci-resizer-left'), right: read('ci-resizer-right')};
    }""")


def header_report(page):
    return page.evaluate("""() => {
      const head = document.querySelector('[data-testid=ci-ledger] .ci-left-head');
      if (!head) return null;
      const box = element => {
        const r = element.getBoundingClientRect();
        return {left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height};
      };
      const toggle = head.querySelector('.ci-left-toggle');
      const title = head.querySelector('h2');
      const count = head.querySelector('.ci-left-count');
      const mark = head.querySelector('button[aria-label="모두 읽음"]');
      return {
        box: box(head),
        children: [...head.children].filter(element => element.checkVisibility()).map(element => ({cls: String(element.className), box: box(element)})),
        title: title?.textContent?.trim() ?? null,
        count: count?.textContent?.trim() ?? null,
        toggle: toggle ? {label: toggle.getAttribute('aria-label'), expanded: toggle.getAttribute('aria-expanded'),
                          text: toggle.textContent.trim(), box: box(toggle)} : null,
        markAll: mark ? {label: mark.getAttribute('aria-label'), box: box(mark)} : null,
        railHead: !!document.querySelector('[data-testid=ci-ledger] .v3-card-rail-head'),
        scrollWidth: head.scrollWidth, clientWidth: head.clientWidth,
      };
    }""")


def assert_header(page, where, collapsed=False):
    report = header_report(page)
    assert report, (where, "왼쪽 머리 없음")
    if collapsed:
        assert report["title"] is None, (where, "접힌 머리에 제목이 남음", report)
        assert len(report["children"]) == 1 and "ci-left-toggle" in report["children"][0]["cls"], (where, "접힌 머리 자식", report)
        assert report["toggle"]["label"] == "카드 목록 열기" and report["toggle"]["expanded"] == "false", (where, "펼치기 단추", report)
        return report
    assert "카드 목록" in (report["title"] or ""), (where, "머리 제목", report)
    assert report["count"] and report["count"].isdigit(), (where, "머리 카드 수", report)
    assert report["toggle"]["label"] == "목록 접기" and report["toggle"]["expanded"] == "true", (where, "접기 단추", report)
    assert "목록 접기" in report["toggle"]["text"], (where, "접기 단추 글", report)
    assert not report["railHead"], (where, "CardRail 자체 머리가 남음")
    assert report["scrollWidth"] <= report["clientWidth"] + 1, (where, "머리 가로 넘침", report)
    kids = report["children"]
    for child in kids:
        assert child["box"]["left"] >= report["box"]["left"] - 1 and child["box"]["right"] <= report["box"]["right"] + 1, (where, "머리 자식 밖", child, report)
        assert child["box"]["top"] >= report["box"]["top"] - 1 and child["box"]["bottom"] <= report["box"]["bottom"] + 1, (where, "머리 자식 세로 밖", child, report)
    for left, right in zip(kids, kids[1:]):
        assert left["box"]["right"] <= right["box"]["left"] + 1, (where, "머리 자식 겹침", left, right)
    assert report["markAll"] and report["markAll"]["label"] == "모두 읽음", (where, "모두 읽음 단추", report)
    return report


def groups_report(page):
    return page.evaluate("""() => [...document.querySelectorAll('[data-testid=ci-ledger] .v3-card-rail-group')].map(group => {
      const head = group.querySelector('.v3-card-rail-group-head');
      const r = group.getBoundingClientRect();
      const hr = head?.getBoundingClientRect();
      return {
        key: group.dataset.railGroup,
        expanded: head?.getAttribute('aria-expanded') === 'true',
        count: (group.querySelector('.v3-card-rail-group-count')?.textContent ?? '').replace(/[^0-9]/g, ''),
        rows: group.querySelectorAll('.v3-card-rail-row').length,
        width: r.width,
        head: hr ? {left: hr.left, top: hr.top, right: hr.right, bottom: hr.bottom, scrollWidth: head.scrollWidth, clientWidth: head.clientWidth} : null,
      };
    })""")


def assert_groups(page, where):
    groups = groups_report(page)
    assert groups, (where, "카드 묶음 없음")
    by_key = {group["key"]: group for group in groups}
    for key in ("todo", "archived"):
        assert key in by_key and not by_key[key]["expanded"] and by_key[key]["rows"] == 0, (where, "기본 접힌 묶음", key, by_key.get(key))
    for group in groups:
        assert group["count"] and int(group["count"]) >= 1, (where, "빈 묶음 머리", group)
        if group["expanded"]:
            assert group["rows"] == int(group["count"]), (where, "펼친 묶음 행 수", group)
        else:
            assert group["rows"] == 0, (where, "접힌 묶음 행", group)
        assert group["head"] and group["head"]["scrollWidth"] <= group["head"]["clientWidth"] + 1, (where, "묶음 머리 넘침", group)
    return groups


ROWS_JS = """() => {
  const list = document.querySelector('[data-testid=ci-ledger] .ci-left-list');
  if (!list) return [];
  const clip = list.getBoundingClientRect();
  const box = element => {
    const r = element.getBoundingClientRect();
    return {left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height};
  };
  const info = element => {
    if (!element) return null;
    const style = getComputedStyle(element);
    const r = element.getBoundingClientRect();
    return {text: (element.textContent || '').trim(), box: box(element), height: element.getBoundingClientRect().height,
            font: parseFloat(style.fontSize), line: parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.5,
            overflow: style.textOverflow, whiteSpace: style.whiteSpace, overflowX: style.overflowX,
            sw: element.scrollWidth, cw: element.clientWidth, aria: element.getAttribute('aria-label'),
            title: element.getAttribute('title'), cls: String(element.className),
            background: style.backgroundColor, borderColor: style.borderColor, transform: style.transform};
  };
  return [...document.querySelectorAll('[data-testid=ci-ledger] .v3-card-rail-row')].filter(row => {
    if (!row.checkVisibility({visibilityProperty: true})) return false;
    const r = row.getBoundingClientRect();
    return r.bottom > clip.top && r.top < clip.bottom && r.right > clip.left && r.left < clip.right;
  }).map(row => {
    const avatar = row.querySelector('.v3-card-rail-avatar');
    const shape = avatar?.firstElementChild;
    const text = row.querySelector('.v3-card-rail-text');
    return {
      id: row.dataset.cardId ?? null,
      row: box(row), scrollWidth: row.scrollWidth, clientWidth: row.clientWidth,
      avatar: avatar ? {shown: avatar.checkVisibility({visibilityProperty: true}), display: getComputedStyle(avatar).display,
                        box: box(avatar), shape: shape ? box(shape) : null} : null,
      text: text ? box(text) : null,
      number: info(row.querySelector('.v3-card-rail-number')),
      status: info(row.querySelector('.v3-card-rail-heading .mark')),
      title: info(row.querySelector('.v3-card-rail-title')),
      now: info(row.querySelector('.v3-card-rail-now')),
    };
  });
}"""


def row_info(page, card_id):
    row = card_row(page, card_id)
    return row.evaluate("""row => {
      const box = element => {
        const r = element.getBoundingClientRect();
        return {left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height};
      };
      const info = element => {
        if (!element) return null;
        const style = getComputedStyle(element);
        const r = element.getBoundingClientRect();
        return {text: (element.textContent || '').trim(), box: box(element), height: element.getBoundingClientRect().height,
                font: parseFloat(style.fontSize), line: parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.5,
                overflow: style.textOverflow, whiteSpace: style.whiteSpace, overflowX: style.overflowX,
                sw: element.scrollWidth, cw: element.clientWidth, aria: element.getAttribute('aria-label'),
                title: element.getAttribute('title'), cls: String(element.className),
                background: style.backgroundColor, borderColor: style.borderColor, transform: style.transform};
      };
      const avatar = row.querySelector('.v3-card-rail-avatar');
      const shape = avatar?.firstElementChild;
      const text = row.querySelector('.v3-card-rail-text');
      return {
        id: row.dataset.cardId ?? null,
        row: box(row), scrollWidth: row.scrollWidth, clientWidth: row.clientWidth,
        avatar: avatar ? {shown: avatar.checkVisibility({visibilityProperty: true}), display: getComputedStyle(avatar).display,
                          box: box(avatar), shape: shape ? box(shape) : null} : null,
        text: text ? box(text) : null,
        number: info(row.querySelector('.v3-card-rail-number')),
        status: info(row.querySelector('.v3-card-rail-heading .mark')),
        title: info(row.querySelector('.v3-card-rail-title')),
        now: info(row.querySelector('.v3-card-rail-now')),
      };
    }""")


def assert_inside(inner, outer, where, tag, tolerance=1.5):
    assert inner, (where, f"{tag} 없음")
    assert inner["left"] >= outer["left"] - tolerance and inner["right"] <= outer["right"] + tolerance, (where, f"{tag} 가로 밖", inner, outer)
    assert inner["top"] >= outer["top"] - tolerance and inner["bottom"] <= outer["bottom"] + tolerance, (where, f"{tag} 세로 밖", inner, outer)


def assert_row(row, where):
    assert row["id"], (where, "행 id 없음", row)
    assert row["scrollWidth"] <= row["clientWidth"] + 1, (where, "행 가로 넘침", row)
    avatar = row["avatar"]
    assert avatar and avatar["shown"] and avatar["display"] != "none", (where, "초상 없음", row)
    assert_inside(avatar["box"], row["row"], where, "초상")
    assert avatar["shape"], (where, "초상 그림 없음", row)
    assert avatar["shape"]["width"] >= 16 and avatar["shape"]["height"] >= 16, (where, "초상 크기", row)
    assert_inside(avatar["shape"], avatar["box"], where, "초상 그림", tolerance=2)
    assert row["text"], (where, "글 칸 없음", row)
    assert_inside(row["text"], row["row"], where, "글 칸")
    assert avatar["box"]["right"] <= row["text"]["left"] + 1.5, (where, "초상과 글 겹침", row)
    for key in ("number", "status", "title", "now"):
        part = row[key]
        assert part, (where, f"{key} 없음", row)
        assert_inside(part["box"], row["row"], where, key)
        assert part["font"] >= 13, (where, f"{key} 13px 미만", part)
    for key in ("number", "title", "now"):
        assert row[key]["text"], (where, f"{key} 빈 글", row)
    status = row["status"]
    assert status["text"] == "", (where, "상태 표지가 글자를 보여 줌", status)
    assert status["aria"] and status["title"] == status["aria"], (where, "상태 표지 접근 이름", status)
    classes = status["cls"].split()
    assert "mark" in classes and any(name.startswith("is-") for name in classes), (where, "상태 표지 클래스", status)
    assert status["box"]["width"] > 0 and status["box"]["height"] > 0, (where, "상태 표지 크기", status)
    assert status["background"] != "rgb(18, 23, 21)" and status["borderColor"] != "rgb(39, 48, 41)", (where, "상태 표지가 회색 칩", status)
    centers = [(row[key]["box"]["top"] + row[key]["box"]["bottom"]) / 2 for key in ("number", "status", "title")]
    assert max(centers) - min(centers) <= 1.5, (where, "번호·표지·제목 세로 가운데", centers, row)
    assert row["number"]["text"].startswith("#") and row["number"]["text"][1:].isdigit(), (where, "번호", row)
    for key in ("title", "now"):
        part = row[key]
        assert part["overflow"] == "ellipsis" and part["whiteSpace"] == "nowrap" and part["overflowX"] == "hidden", (where, f"{key} 말줄임 아님", part)
        assert part["height"] <= part["line"] * 1.6, (where, f"{key} 두 줄", part)
    assert row["number"]["box"]["right"] <= row["status"]["box"]["left"] + 1, (where, "번호와 상태 겹침", row)
    assert row["status"]["box"]["right"] <= row["title"]["box"]["left"] + 1, (where, "상태와 제목 겹침", row)
    assert row["title"]["box"]["width"] > 0 and row["now"]["box"]["width"] > 0, (where, "글 폭 0", row)


def assert_visible_rows(page, where):
    rows = page.evaluate(ROWS_JS)
    assert rows, (where, "보이는 카드 행 없음")
    for row in rows:
        assert_row(row, where)
    return rows


def assert_no_right(page, where):
    assert page.locator(INSPECTOR).count() == 0, (where, "아무것도 고르지 않았는데 오른쪽 칸이 있음")
    assert page.get_by_test_id("ci-inspector-toggle").is_disabled(), (where, "오른쪽 칸 단추가 살아 있음")
    assert page.locator('[data-testid="ci-task-list"]').count() == 0, (where, "할 일 목록이 남음")
    assert page.locator('[data-testid="ci-ledger"] [data-testid="ci-session-panel"]').count() == 0, (where, "세션 목록이 남음")


def assert_detail_no_list(page, where):
    detail = page.locator(INSPECTOR)
    expect(detail).to_be_visible(timeout=30000)
    assert detail.locator('[data-testid="v3-card-rail"]').count() == 0, (where, "오른쪽 칸 안 카드 목록")
    assert detail.locator('.v3-card-rail').count() == 0, (where, "오른쪽 칸 안 카드 목록 클래스")
    assert detail.locator('[data-card-list-toggle]').count() == 0, (where, "오른쪽 칸 안 목록 단추")
    assert detail.locator('.v3-card-rail-drawer-layer, .v3-card-rail-drawer').count() == 0, (where, "오른쪽 칸 안 목록 서랍")
    assert detail.locator('[data-testid="ci-task-list"]').count() == 0, (where, "오른쪽 칸 안 할 일 목록")
    assert page.locator('[data-testid="ci-ledger"] [data-testid="ci-session-panel"]').count() == 0, (where, "왼쪽 세션 목록")


def assert_selected_row(page, where, card_id):
    selected = page.locator('[data-testid="ci-ledger"] .v3-card-rail-row[aria-current="true"]')
    assert selected.count() == 1, (where, "고른 카드 행 수", selected.count())
    assert selected.first.get_attribute("data-card-id") == card_id, (where, "고른 카드 행 id")
    assert page.locator('[data-testid="ci-ledger"] .v3-card-rail-row').count() >= 1, (where, "왼쪽 카드 목록 없음")


def card_list(page, ctx):
    where = f"{ctx['name']}-{ctx['width']}-{ctx['theme']}"
    open_panels(page, ctx)
    assert_visible_rows(page, where)
    assert page.locator('[data-testid="ci-ledger"] [data-testid="v3-card-rail"]').count() == 1, (where, "CardRail 없음")
    assert page.locator('[data-testid="ci-ledger"] [data-testid^="v3-session-row-"]').count() == 0, (where, "세션 행 있음")
    assert page.locator('[data-testid="ci-ledger"] .v3-run-row').count() == 0, (where, "run 행 있음")
    assert_no_right(page, where)
    assert_header(page, where)
    assert_groups(page, where)
    assert_panel_layout(page, ctx)

    if ctx["width"] >= 1100:
        assert page.get_by_test_id("ci-resizer-left").is_visible(), (where, "왼쪽 손잡이 숨김")
        drag_handle(page, "ci-resizer-left", -600)
        assert round(panel(page, '[data-testid="ci-ledger"]')["width"]) == 250, (where, "왼쪽 최소 폭")
        assert handles(page)["left"]["now"] == 250, (where, "왼쪽 최소 aria")
        assert_header(page, f"{where} 최소", )
        assert_visible_rows(page, f"{where} 최소")
        long_row = row_info(page, "desk-2111")
        assert_row(long_row, f"{where} 최소 긴 행")
        assert long_row["title"]["sw"] > long_row["title"]["cw"], (where, "긴 제목이 잘리지 않음", long_row)
        assert long_row["now"]["sw"] > long_row["now"]["cw"], (where, "긴 한 줄이 잘리지 않음", long_row)
        double_click_handle(page, "ci-resizer-left")
        assert round(panel(page, '[data-testid="ci-ledger"]')["width"]) == 300, (where, "왼쪽 기본 복귀")
    else:
        assert not page.get_by_test_id("ci-resizer-left").is_visible(), (where, "좁은 갈래 손잡이가 보임")

    page.evaluate("""() => {
      const scroll = document.querySelector('[data-testid=ci-ledger] .v3-card-rail-scroll');
      if (scroll) scroll.scrollTop = 0;
    }""")
    page.locator(".ci-left-toggle").focus()
    focused = None
    for _ in range(40):
        page.keyboard.press("Tab")
        focused = page.evaluate("""() => document.activeElement?.classList?.contains('v3-card-rail-row')
          ? document.activeElement.dataset.cardId : null""")
        if focused:
            break
    assert focused, (where, "Tab으로 카드 행에 닿지 못함")
    page.keyboard.press("Enter")
    expect(page.locator(CARD_DETAIL)).to_be_visible(timeout=60000)
    if ctx["width"] >= 1100:
        assert_selected_row(page, f"{where} 키보드", focused)
    else:
        expect(page.locator(".ci-left.is-collapsed")).to_be_visible(timeout=30000)
    page.keyboard.press("Escape")
    expect(page.locator(CARD_DETAIL)).to_have_count(0, timeout=30000)
    page.wait_for_timeout(250)
    after_esc = page.evaluate("""() => {
      const active = document.activeElement;
      return {
        row: active?.classList?.contains('v3-card-rail-row') ? active.dataset.cardId ?? '' : null,
        toggle: Boolean(active?.classList?.contains('ci-left-toggle')),
        collapsed: Boolean(document.querySelector('.ci-left.is-collapsed')),
        canvas: Boolean(active?.matches?.('canvas')),
      };
    }""")
    assert not after_esc["canvas"], (where, "Esc 닫기 뒤 초점이 캔버스", after_esc)
    if after_esc["collapsed"]:
        assert after_esc["toggle"], (where, "Esc 닫기 뒤 초점이 접힌 탭 단추가 아님", after_esc)
    else:
        assert after_esc["row"] == focused, (where, "Esc 닫기 뒤 초점이 카드 행이 아님", focused, after_esc)
    assert_no_right(page, f"{where} 키보드 닫기")
    if ctx["width"] <= 1099 and page.locator(".ci-left.is-collapsed").count():
        page.locator(".ci-left-toggle").click()
        page.wait_for_timeout(300)
    assert_selected_rows = page.locator('[data-testid="ci-ledger"] .v3-card-rail-row')
    expect(assert_selected_rows.first).to_be_visible(timeout=30000)
    page.wait_for_timeout(600)
    assert_panel_layout(page, ctx)
    freeze_scene(page)
    return None


def card_open(page, ctx):
    where = f"{ctx['name']}-{ctx['width']}-{ctx['theme']}"
    open_panels(page, ctx)
    card_row(page, TARGET_CARD).click()
    detail = page.locator(CARD_DETAIL)
    expect(detail).to_be_visible(timeout=60000)
    assert detail.get_attribute("data-card") == TARGET_CARD, (where, "고른 카드", detail.get_attribute("data-card"))
    assert_selected_row(page, where, TARGET_CARD)
    expect(page.locator('[data-testid="ci-ledger"] .ci-left-list')).to_be_visible()
    assert page.locator('[data-testid="ci-ledger"] .v3-card-rail-row').count() >= 1, (where, "왼쪽 목록 사라짐")
    assert page.get_by_test_id("ci-inspector-toggle").is_enabled(), (where, "오른쪽 칸 단추 막힘")
    assert_detail_no_list(page, where)
    page.wait_for_timeout(900)
    assert detail.get_attribute("data-card") == TARGET_CARD, (where, "상세 카드 바뀜")
    assert_selected_row(page, f"{where} 유지", TARGET_CARD)
    assert page.locator(".constellation-hud .lbl.is-sel").count() == 1, (where, "고른 별 없음")
    assert_panel_layout(page, ctx)
    freeze_scene(page)
    return None


def narrow_branch(page, ctx):
    where = f"{ctx['name']}-{ctx['width']}-{ctx['theme']}"
    open_panels(page, ctx)
    card_row(page, TARGET_CARD).click()
    expect(page.locator(CARD_DETAIL)).to_be_visible(timeout=60000)
    expect(page.locator(".ci-left.is-collapsed")).to_be_visible(timeout=30000)
    toggle = page.locator(".ci-left-toggle")
    assert toggle.get_attribute("aria-label") == "카드 목록 열기", toggle.get_attribute("aria-label")
    assert page.locator('[data-testid="ci-ledger"] .v3-card-rail-row').count() == 0, (where, "접힌 왼쪽에 목록 남음")
    assert_detail_no_list(page, where)
    toggle.click()
    expect(page.locator(".ci-left.is-collapsed")).to_have_count(0, timeout=30000)
    expect(page.locator(CARD_DETAIL)).to_have_count(0, timeout=30000)
    assert_no_right(page, where)
    assert page.locator('[data-testid="ci-ledger"] .v3-card-rail-row').count() >= 1, (where, "펼친 왼쪽 목록 없음")
    page.wait_for_timeout(700)
    assert_panel_layout(page, ctx)
    freeze_scene(page)
    return None


def starless_card(page, ctx):
    where = f"{ctx['name']}-{ctx['width']}-{ctx['theme']}"
    open_panels(page, ctx)
    expand_group(page, "archived")
    row = card_row(page, STARLESS_CARD)
    expect(row).to_be_visible(timeout=30000)
    assert STARLESS_TITLE in row.inner_text(), (where, "보관 카드 행 글", row.inner_text())
    stars_before = page.locator('.constellation-hud .lbl:not([data-pas])[aria-label^="#"]').count()
    assert page.locator(".constellation-hud .lbl.is-sel").count() == 0, (where, "처음부터 고른 별")
    page.evaluate("() => window.__perf.resetHud()")
    row.click()
    detail = page.locator(CARD_DETAIL)
    expect(detail).to_be_visible(timeout=60000)
    assert detail.get_attribute("data-card") == STARLESS_CARD, (where, "별 없는 카드 상세", detail.get_attribute("data-card"))
    assert_selected_row(page, where, STARLESS_CARD)
    expect(page.locator('[data-testid="ci-ledger"] .ci-left-list')).to_be_visible()
    assert_detail_no_list(page, where)
    assert page.get_by_test_id("ci-inspector-toggle").is_enabled(), (where, "오른쪽 칸 단추")
    page.wait_for_timeout(800)
    assert page.locator('.constellation-hud .lbl:not([data-pas])[aria-label^="#"]').count() == stars_before, (where, "별 수 바뀜")
    assert page.locator(".constellation-hud .lbl.is-sel").count() == 0, (where, "별 없는 카드인데 별 선택")
    assert page.locator('[role="alert"]').count() == 0, (where, "오류 알림")
    assert page.locator(".constellation-failure").count() == 0, (where, "실패 화면")
    assert_panel_layout(page, ctx)
    freeze_scene(page)
    return None


def left_collapsed(page, ctx):
    where = f"{ctx['name']}-{ctx['width']}-{ctx['theme']}"
    open_panels(page, ctx)
    toggle = page.locator(".ci-left-toggle")
    assert toggle.get_attribute("aria-label") == "목록 접기" and toggle.get_attribute("aria-expanded") == "true"
    toggle.focus()
    page.keyboard.press("Enter")
    expect(page.locator(".ci-left.is-collapsed")).to_be_visible(timeout=30000)
    assert toggle.get_attribute("aria-label") == "카드 목록 열기", toggle.get_attribute("aria-label")
    assert toggle.get_attribute("aria-expanded") == "false", toggle.get_attribute("aria-expanded")
    collapsed = panel(page, '[data-testid="ci-ledger"]')
    assert collapsed["width"] <= 60, (where, "접힌 폭", collapsed)
    assert page.locator('[data-testid="ci-ledger"] .v3-card-rail-row').count() == 0, (where, "접힘 목록")
    assert_header(page, where, collapsed=True)
    assert page.evaluate("() => document.activeElement?.classList?.contains('ci-left-toggle')"), (where, "접은 뒤 초점")
    page.wait_for_timeout(500)
    assert_panel_layout(page, ctx)
    page.keyboard.press("Enter")
    expect(page.locator(".ci-left.is-collapsed")).to_have_count(0, timeout=30000)
    assert toggle.get_attribute("aria-label") == "목록 접기"
    expect(page.locator('[data-testid="ci-ledger"] .v3-card-rail-row').first).to_be_visible(timeout=30000)
    toggle.focus()
    page.keyboard.press("Enter")
    expect(page.locator(".ci-left.is-collapsed")).to_be_visible(timeout=30000)
    page.wait_for_timeout(800)
    assert_panel_layout(page, ctx)
    freeze_scene(page)
    return None


LABEL_METRICS = """() => {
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
    orbits: window.__perf.engine.hud.orbits.length,
    attached: labels.length,
    retained: labels.every(label => window.seenOrbits.has(label)) && window.seenOrbits.size === labels.length,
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


def assert_orbits(page, ctx, where, expect_orbits=99):
    seen, obstacles = assert_panel_layout(page, ctx)
    metrics = page.evaluate(LABEL_METRICS)
    for entry in seen["calls"]:
        box = entry["box"]
        for rect in obstacles:
            inside = rect[0] <= box[0] and box[2] <= rect[2] and rect[1] <= box[1] and box[3] <= rect[3]
            deep = (box[0] < rect[2] - 2 and rect[0] < box[2] - 2
                    and box[1] < rect[3] - 2 and rect[1] < box[3] - 2)
            if not inside:
                assert not deep, (where, "인출선과 장애물 겹침", entry, rect)
    assert metrics["labels"], (where, "보이는 위성 레이블 없음")
    for item in metrics["labels"]:
        for rect in obstacles:
            assert not overlap(item["box"], rect), (where, "위성 레이블과 장애물 겹침", item, rect)
        assert item["width"] >= 104, (where, "위성 레이블 폭 104px 미만", item)
        assert item["overflow"] <= 0.5, (where, "레이블 내용 넘침", item)
        assert item["lastLines"] is not None and item["lastLines"] <= 1, (where, "메시지 두 줄", item)
    if expect_orbits is not None:
        assert metrics["retained"], (where, "보인 적 있는 이름표와 문서 불일치", metrics["attached"])
        assert metrics["orbits"] == expect_orbits, (where, "위성 레이블 수", metrics["orbits"], expect_orbits)
    assert not metrics["legendOverlaps"], (where, "범례와 위성 레이블 겹침", metrics["legendOverlaps"])
    return seen, metrics


def center_gap(seen, float_width):
    ledger = seen["panes"]["ledger"]
    inspector = seen["panes"]["inspector"]
    left = ledger[2] - ledger[0]
    right = inspector[2] - inspector[0]
    return seen["width"] - 2 * float_width - left - right


def wait_visible_orbits(page):
    for _ in range(40):
        count = page.evaluate("""() => [...document.querySelectorAll('.constellation-hud .lbl.orb')]
          .filter(label => !label.hidden && label.checkVisibility({visibilityProperty: true})).length""")
        if count > 0:
            return count
        page.wait_for_timeout(150)
    return 0


def assert_tool_fold_buttons(page, where):
    report = page.evaluate("""() => ['ci-pause', 'ci-zoom-out', 'ci-zoom-in', 'ci-reset'].map(id => {
      const element = document.querySelector(`[data-testid="${id}"]`);
      if (!element) return {id, missing: true};
      const box = element.getBoundingClientRect();
      const strip = element.closest('.ci-toolstrip')?.getBoundingClientRect() ?? null;
      const style = getComputedStyle(element);
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      const hit = document.elementFromPoint(x, y);
      return {
        id,
        box: [box.left, box.top, box.right, box.bottom].map(value => Math.round(value * 10) / 10),
        width: box.width, height: box.height,
        visible: element.checkVisibility({visibilityProperty: true, opacityProperty: true}),
        display: style.display, disabled: element.disabled,
        insideStrip: Boolean(strip && box.left >= strip.left - 0.5 && box.right <= strip.right + 0.5 && box.top >= strip.top - 0.5 && box.bottom <= strip.bottom + 0.5),
        onScreen: box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight,
        hitSelf: Boolean(hit && (hit === element || element.contains(hit))),
      };
    })""")
    for item in report:
        assert not item.get("missing"), (where, "도구 띠 단추 없음", item)
        assert item["display"] != "none" and item["visible"], (where, "도구 띠 단추 숨김", item)
        assert item["width"] > 0 and item["height"] > 0, (where, "도구 띠 단추 폭 0", item)
        assert item["onScreen"], (where, "도구 띠 단추 화면 밖", item)
        assert not item["disabled"] and item["hitSelf"], (where, "도구 띠 단추를 누를 수 없음", item)
    return report


def both_max_99(page, ctx):
    where = f"{ctx['name']}-{ctx['width']}-{ctx['theme']}"
    open_panels(page, ctx)
    P.select_card(page, MANY_CARD, 2170)
    detail = page.locator(CARD_DETAIL)
    expect(detail).to_be_visible(timeout=60000)
    assert detail.get_attribute("data-card") == MANY_CARD, (where, "99 위성 카드")
    page.wait_for_timeout(600)
    P.pause(page)
    assert wait_visible_orbits(page) > 0, (where, "위성 레이블 없음")
    page.wait_for_timeout(1200)
    page.evaluate("""() => {
      const root = document.querySelector('.constellation-hud');
      const visible = () => root.querySelectorAll('.lbl.orb:not([hidden])');
      window.seenOrbits = new Set(visible());
      new MutationObserver(() => visible().forEach(b => seenOrbits.add(b)))
        .observe(root, {attributes:true, attributeFilter:['hidden'], subtree:true, childList:true});
    }""")
    metrics = page.evaluate(LABEL_METRICS)
    assert metrics["attached"] == len(metrics["labels"]), (where, "숨은 위성 이름표", metrics["attached"])
    width = ctx["width"]
    float_width = 16 if width <= 1350 else 28
    budget = width - float_width * 2 - 436

    drag_handle(page, "ci-resizer-left", 800)
    left_max = min(720, budget - 420)
    h = handles(page)
    assert h["left"]["now"] == left_max and h["left"]["max"] == left_max, (where, "왼쪽 최대", h, left_max)
    drag_handle(page, "ci-resizer-right", -800)
    h = handles(page)
    right_expected = max(420, min(960, budget - left_max))
    assert h["right"]["now"] == right_expected, (where, "오른쪽 1단계", h, right_expected)
    assert h["right"]["max"] == min(960, budget - h["left"]["now"]), (where, "오른쪽 최대", h)
    assert h["left"]["max"] == budget - h["right"]["now"], (where, "왼쪽 최대 1단계", h)
    page.wait_for_timeout(1200)
    wait_visible_orbits(page)
    seen, metrics = assert_orbits(page, ctx, f"{where} 1단계")
    gap = center_gap(seen, float_width)
    assert abs(gap - 436) <= 1, (where, "1단계 가운데 폭", gap, h)
    print(f"MEASURE both-max-99 {where} phase1 left={h['left']['now']} right={h['right']['now']} center={gap:.1f} orbits={metrics['orbits']} labels={len(metrics['labels'])}")
    assert_tool_fold_buttons(page, f"{where} 1단계")

    double_click_handle(page, "ci-resizer-left")
    double_click_handle(page, "ci-resizer-right")
    h = handles(page)
    assert h["left"]["now"] == 300 and h["right"]["now"] == 420, (where, "기본 복귀", h)
    drag_handle(page, "ci-resizer-right", -800)
    right_max = min(960, budget - 300)
    h = handles(page)
    assert h["right"]["now"] == right_max and h["right"]["max"] == right_max, (where, "오른쪽 최대 2단계", h, right_max)
    drag_handle(page, "ci-resizer-left", 800)
    left_max2 = max(250, min(720, budget - right_max))
    h = handles(page)
    assert h["left"]["now"] == left_max2 and h["left"]["max"] == left_max2, (where, "왼쪽 최대 2단계", h, left_max2)
    assert h["right"]["max"] == budget - h["left"]["now"], (where, "오른쪽 최대 2단계", h)

    if width == 1440:
        right = page.get_by_test_id("ci-resizer-right")
        right.focus()
        for _ in range(3):
            page.keyboard.press("ArrowLeft")
        h = handles(page)
        assert h["right"]["now"] == right_max, (where, "키보드 최대 넘김", h)
        page.keyboard.press("ArrowRight")
        page.keyboard.press("ArrowRight")
        h = handles(page)
        assert h["right"]["now"] == right_max - 32 and h["right"]["max"] == right_max, (where, "키보드 줄임", h)
        page.keyboard.press("ArrowLeft")
        page.keyboard.press("ArrowLeft")
        h = handles(page)
        assert h["right"]["now"] == right_max, (where, "키보드 최대 복귀", h)

    page.wait_for_timeout(1200)
    wait_visible_orbits(page)
    seen, metrics = assert_orbits(page, ctx, f"{where} 2단계")
    gap = center_gap(seen, float_width)
    assert abs(gap - 436) <= 1, (where, "2단계 가운데 폭", gap, h)
    print(f"MEASURE both-max-99 {where} phase2 left={h['left']['now']} right={h['right']['now']} center={gap:.1f} orbits={metrics['orbits']} labels={len(metrics['labels'])}")
    assert_tool_fold_buttons(page, f"{where} 2단계")
    freeze_scene(page)
    return None


def emit_session_update(page, sid, ordinal, preview, event_id):
    timestamp = datetime.now(timezone.utc).isoformat()
    event = {
        "type": "session_updated", "agent_session_id": sid, "last_event_id": event_id,
        "updated_at": timestamp,
        "last_message": {"type": "assistant_message", "preview": preview, "timestamp": timestamp},
    }
    page.evaluate("event => window.__perf.emitCatalog('session_updated', event, event.last_event_id)", event)


def hidden_return(page, ctx):
    where = f"{ctx['name']}-{ctx['width']}-{ctx['theme']}"
    fake = open_panels(page, ctx)
    P.select_card(page, TARGET_CARD, 2120)
    expect(page.locator(CARD_DETAIL)).to_be_visible(timeout=60000)
    page.wait_for_timeout(900)
    assert wait_visible_orbits(page) > 0, (where, "고른 카드 위성 레이블 없음")
    page.wait_for_timeout(400)
    assert page.evaluate("() => window.__perf.fences > 0"), (where, "숨기기 전 제출 없음")
    target = None
    for item in P.visible_label_sids(page):
        row = fake.by_id.get(item.get("sid") or "")
        if row:
            target = (row["agent_session_id"], row["display_name"])
            break
    assert target, (where, "보이는 위성 레이블에 맞는 세션 없음")
    sid, name = target

    set_hidden(page, True)
    page.evaluate("""() => {
      const perf = window.__perf;
      perf.fences = 0;
      window.__rafCalls = 0;
      perf.engineUpdates = 0;
      perf.resetHud();
    }""")
    assert page.evaluate("([sid, name]) => window.__perf.watchLabel(sid, name)", [sid, name]), (where, "레이블 관찰 실패")
    last_preview = ""
    for index in range(1, 11):
        last_preview = f"숨은 갱신 {index:02d} — 위성 메시지가 바뀌었습니다"
        emit_session_update(page, sid, index, last_preview, 5000 + index)
        page.wait_for_timeout(500)
    hidden = page.evaluate("""sid => {
      const label = [...document.querySelectorAll('.constellation-hud .lbl.orb')].find(item => item.dataset.sid === sid);
      return {fences: window.__perf.fences, raf: window.__rafCalls, updates: window.__perf.engineUpdates,
              hud: window.__perf.snapshotHud(), labelText: label?.querySelector('.last')?.textContent ?? null};
    }""", sid)
    assert hidden["fences"] == 0, (where, "숨은 동안 제출", hidden["fences"])
    assert hidden["raf"] == 0, (where, "숨은 동안 rAF", hidden["raf"])
    assert hidden["updates"] == 0, (where, "숨은 동안 engine.update", hidden["updates"])
    assert hidden["hud"]["added"] == 0 and hidden["hud"]["removed"] == 0 and hidden["hud"]["chars"] == 0, (where, "숨은 동안 HUD 변경", hidden["hud"])
    assert hidden["labelText"] != last_preview, (where, "숨은 동안 레이블이 먼저 바뀜", hidden["labelText"])

    started = time.monotonic()
    set_hidden(page, False)
    visible = None
    while time.monotonic() - started <= 1.0:
        visible = page.evaluate("""sid => {
          const label = [...document.querySelectorAll('.constellation-hud .lbl.orb')].find(item => item.dataset.sid === sid);
          return {fences: window.__perf.fences, updates: window.__perf.engineUpdates,
                  text: label?.querySelector('.last')?.textContent ?? null};
        }""", sid)
        if visible["fences"] >= 1 and visible["text"] == last_preview:
            break
        page.wait_for_timeout(50)
    elapsed = time.monotonic() - started
    assert visible["fences"] >= 1, (where, "복귀 1초 안 제출 없음", elapsed, visible)
    assert visible["updates"] == 1, (where, "복귀 engine.update 횟수", visible["updates"])
    assert visible["text"] == last_preview, (where, "마지막 메시지가 레이블에 없음", visible["text"], last_preview)
    assert elapsed <= 1.0, (where, "복귀 반영 1초 초과", elapsed)
    print(f"MEASURE hidden-return {where} hidden=fences0 raf0 updates0 hud0 return_ms={elapsed * 1000:.0f} updates={visible['updates']} last={last_preview!r}")
    page.wait_for_timeout(700)
    freeze_scene(page)
    return None


GALAXY_PICK_JS = """(id) => {
  const row = document.querySelector(`[data-testid=ci-ledger] .v3-card-rail-row[data-card-id="${id}"]`);
  if (!row) return null;
  const r = row.getBoundingClientRect();
  const title = row.querySelector('.v3-card-rail-title').getBoundingClientRect();
  const x = title.left + title.width / 2;
  const y = title.top + title.height / 2;
  const hit = document.elementFromPoint(x, y);
  const heads = [...document.querySelectorAll('[data-testid=ci-ledger] .v3-card-rail-group > h3')]
    .map(head => head.getBoundingClientRect()).filter(head => head.top < r.bottom && head.bottom > r.top);
  return {row: [r.top, r.bottom], title: [title.top, title.bottom], titleCenter: [x, y],
          overlappingHeads: heads.map(head => [head.top, head.bottom]),
          hitIsRow: Boolean(hit && row.contains(hit)), current: row.getAttribute('aria-current')};
}"""


def galaxy_pick_up(page, ctx):
    where = f"{ctx['name']}-{ctx['width']}-{ctx['theme']}"
    open_panels(page, ctx)
    scroll = """() => {
      const area = document.querySelector('[data-testid=ci-ledger] .v3-card-rail-scroll [data-slot=scroll-area-viewport]')
        || document.querySelector('[data-testid=ci-ledger] .v3-card-rail-scroll');
      if (area) area.scrollTop = area.scrollHeight;
    }"""
    page.evaluate(scroll)
    page.wait_for_timeout(400)
    P.select_card(page, "desk-2111", 2111)
    expect(page.locator(CARD_DETAIL)).to_be_visible(timeout=60000)
    page.wait_for_timeout(900)
    seen = page.evaluate(GALAXY_PICK_JS, "desk-2111")
    assert seen, (where, "고른 카드 행 없음")
    assert seen["current"] == "true", (where, "고른 카드 행 선택 표시", seen)
    assert seen["hitIsRow"], (where, "고른 행 제목 줄 가운데가 행 밖에 가림", seen)
    print(f"MEASURE galaxy-pick-up {where} row={seen['row']} title={seen['title']} heads={seen['overlappingHeads']} hitIsRow={seen['hitIsRow']}")
    freeze_scene(page)
    return None


TOOL_STRIP_JS = """() => {
  const strip = document.querySelector('.ci-toolstrip');
  const slot = document.querySelector('.ci-toolstrip-slot');
  if (!strip || !slot) return null;
  const sr = strip.getBoundingClientRect();
  const slr = slot.getBoundingClientRect();
  const buttons = [...strip.querySelectorAll('button')].filter(button => {
    const r = button.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(button).display !== 'none';
  }).map(button => {
    const r = button.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return {testid: button.dataset.testid || button.className, left: r.left, right: r.right, top: r.top, bottom: r.bottom,
            inView: r.left >= -1 && r.right <= innerWidth + 1 && r.top >= -1 && r.bottom <= innerHeight + 1,
            hit: Boolean(hit && (hit === button || button.contains(hit)))};
  });
  const reset = strip.querySelector('[data-testid="ci-reset"]');
  const resetBox = reset ? reset.getBoundingClientRect() : null;
  const search = document.querySelector('[data-testid="ci-search"]');
  const ledger = document.querySelector('[data-testid="ci-ledger"]');
  const root = document.querySelector('.constellation-index');
  const srch = search ? search.getBoundingClientRect() : null;
  const led = ledger ? ledger.getBoundingClientRect() : null;
  const sameRow = Boolean(srch && sr.top < srch.bottom && srch.top < sr.bottom);
  return {slotWidth: slr.width, slotLeft: slr.left, stripLeft: sr.left, stripRight: sr.right, slotRight: slr.right,
          firstGap: buttons.length ? buttons[0].left - sr.left : null,
          lastGap: buttons.length ? sr.right - buttons[buttons.length - 1].right : null,
          resetRight: resetBox && resetBox.width > 0 && resetBox.height > 0 ? resetBox.right : null,
          sameRow, leftExpanded: Boolean(root && root.getAttribute('data-left') !== 'false' && led),
          paneToSearch: sameRow && led ? srch.left - led.right : null,
          searchToStrip: sameRow && srch ? sr.left - srch.right : null,
          nameCount: document.querySelectorAll('.ci-toolstrip-name').length, buttons};
}"""


def assert_tool_strip(page, where):
    seen = page.evaluate(TOOL_STRIP_JS)
    assert seen, (where, "도구 띠 없음")
    assert seen["nameCount"] == 0, (where, "도구 띠 PAS 이름 남음", seen)
    assert abs(seen["stripRight"] - seen["slotRight"]) <= 1, (where, "도구 띠 오른쪽 끝", seen)
    assert seen["firstGap"] is not None and seen["lastGap"] is not None, (where, "도구 띠 단추 없음", seen)
    assert abs(seen["firstGap"] - seen["lastGap"]) <= 1, (where, "도구 띠 좌우 여백", seen)
    assert seen["buttons"], (where, "보이는 도구 띠 단추 없음", seen)
    for button in seen["buttons"]:
        assert button["inView"], (where, "도구 띠 단추 화면 밖", button)
        assert button["hit"], (where, "도구 띠 단추 가운데 가림", button)
    return seen


def assert_tool_align(page, where):
    seen = page.evaluate(TOOL_STRIP_JS)
    assert seen, (where, "도구 띠 없음")
    assert abs(seen["stripLeft"] - seen["slotLeft"]) <= 1, (where, "도구 띠 왼쪽 끝-띠 자리 왼쪽 끝", seen)
    if seen["sameRow"] and seen["leftExpanded"]:
        assert seen["paneToSearch"] is not None and seen["searchToStrip"] is not None, (where, "검색 칸 여백 없음", seen)
        assert abs(seen["paneToSearch"] - seen["searchToStrip"]) <= 1, (where, "검색 칸 좌우 여백", seen)
    print(f"MEASURE tools-align {where} slot={seen['slotWidth']:.1f} ghost={seen['stripLeft'] - seen['slotLeft']:.1f} sameRow={seen['sameRow']} paneToSearch={seen['paneToSearch']} searchToStrip={seen['searchToStrip']}")
    return seen


def tool_align_steps(page, where):
    assert_tool_align(page, f"{where} 기본")
    drag_handle(page, "ci-resizer-left", 800)
    page.wait_for_timeout(400)
    assert_tool_align(page, f"{where} 왼쪽 최대")
    double_click_handle(page, "ci-resizer-left")
    page.wait_for_timeout(300)
    card_row(page, TARGET_CARD).click()
    expect(page.locator(CARD_DETAIL)).to_be_visible(timeout=60000)
    page.wait_for_timeout(800)
    assert_tool_align(page, f"{where} 카드 열기")


def tools_align(page, ctx):
    where = f"{ctx['name']}-{ctx['width']}-{ctx['theme']}"
    open_panels(page, ctx)
    if ctx["width"] != 1440:
        tool_align_steps(page, where)
        freeze_scene(page)
        return None
    assert_tool_align(page, f"{where} 기본")
    drag_handle(page, "ci-resizer-left", 800)
    page.wait_for_timeout(400)
    assert_tool_align(page, f"{where} 왼쪽 최대")
    double_click_handle(page, "ci-resizer-left")
    page.wait_for_timeout(300)
    page.set_viewport_size({"width": 1220, "height": 900})
    page.wait_for_timeout(700)
    narrow = f"{ctx['name']}-1220-{ctx['theme']}"
    assert_tool_align(page, f"{narrow} 기본")
    drag_handle(page, "ci-resizer-left", 800)
    page.wait_for_timeout(400)
    assert_tool_align(page, f"{narrow} 왼쪽 최대")
    double_click_handle(page, "ci-resizer-left")
    page.wait_for_timeout(300)
    card_row(page, TARGET_CARD).click()
    expect(page.locator(CARD_DETAIL)).to_be_visible(timeout=60000)
    page.wait_for_timeout(800)
    assert_tool_align(page, f"{narrow} 카드 열기")
    page.set_viewport_size({"width": 1440, "height": 900})
    page.wait_for_timeout(700)
    assert_tool_align(page, f"{where} 카드 열기")
    freeze_scene(page)
    return None


def tools_strip(page, ctx):
    where = f"{ctx['name']}-{ctx['width']}-{ctx['theme']}"
    open_panels(page, ctx)
    card_row(page, TARGET_CARD).click()
    expect(page.locator(CARD_DETAIL)).to_be_visible(timeout=60000)
    page.wait_for_timeout(700)
    if ctx["width"] == 1220:
        seen = assert_tool_strip(page, f"{where} 1220 기본")
        assert seen["resetRight"] is not None, (where, "원점 단추 없음", seen)
        gap = seen["stripRight"] - seen["resetRight"]
        print(f"MEASURE tools-strip {where} slot={seen['slotWidth']:.1f} name={seen['nameCount']} stripRight={seen['stripRight']:.1f} resetGap={gap:.1f}")
        freeze_scene(page)
        return None
    samples = {}

    def measure(tag):
        seen = assert_tool_strip(page, f"{where} {tag}")
        assert seen["resetRight"] is not None, (where, tag, "원점 단추 없음", seen)
        gap = seen["stripRight"] - seen["resetRight"]
        assert abs(gap - seen["lastGap"]) <= 0.5, (where, tag, "원점 단추가 마지막 단추가 아님", seen)
        samples[tag] = (seen["slotWidth"], gap)
        print(f"MEASURE tools-strip {where} {tag} slot={seen['slotWidth']:.1f} name={seen['nameCount']} stripRight={seen['stripRight']:.1f} firstGap={seen['firstGap']:.1f} lastGap={seen['lastGap']:.1f} resetGap={gap:.1f}")
        return seen

    measure("1440 기본")
    drag_handle(page, "ci-resizer-left", 800)
    page.wait_for_timeout(400)
    measure("1440 왼쪽 최대")
    double_click_handle(page, "ci-resizer-left")
    page.wait_for_timeout(300)
    page.set_viewport_size({"width": 1220, "height": 900})
    page.wait_for_timeout(700)
    measure("1220 기본")
    page.set_viewport_size({"width": 768, "height": 900})
    page.wait_for_timeout(700)
    folded = assert_tool_strip(page, f"{where} 768")
    assert folded["resetRight"] is None, (where, "768 원점 단추 접힘 아님", folded)
    samples["768"] = (folded["slotWidth"], folded["lastGap"])
    print(f"MEASURE tools-strip {where} 768 slot={folded['slotWidth']:.1f} name={folded['nameCount']} stripRight={folded['stripRight']:.1f} firstGap={folded['firstGap']:.1f} lastGap={folded['lastGap']:.1f}")
    distinct = {round(width) for width, _ in samples.values()}
    assert len(distinct) >= 2, (where, "띠 자리 폭 표본 둘 미만", samples)
    gaps = [gap for _, gap in samples.values()]
    assert max(gaps) - min(gaps) <= 1, (where, "띠 오른쪽 끝-원점 단추 거리", samples)
    freeze_scene(page)
    return None


def card_list_loading(page, ctx):
    where = f"{ctx['name']}-{ctx['width']}-{ctx['theme']}"
    fake = IndexFake()
    ictx = index_ctx(ctx)
    prepare_page(page, ictx, fake)
    held = []
    page.route("**/api/cards?includeCompleted=false*", lambda route: held.append(route))
    page.goto(f"{URL}/constellation", wait_until="domcontentloaded", timeout=120000)
    expect(page.get_by_test_id("ci-loading")).to_be_visible(timeout=60000)
    loading_head = header_report(page)
    assert loading_head and loading_head["title"] and "카드 목록" in loading_head["title"], (where, "불러오는 중 머리", loading_head)
    assert loading_head["count"] is None, (where, "불러오는 중 머리 카드 수", loading_head)
    skeleton = page.locator('[data-testid="ci-ledger"] .ci-left-skeleton')
    expect(skeleton).to_be_visible(timeout=30000)
    assert skeleton.locator(".ci-left-skeleton-row").count() >= 1, (where, "왼쪽 뼈대 행 없음")
    assert page.locator('[data-testid="ci-ledger"] .ci-left-state').count() == 0, (where, "왼쪽에 안내 되풀이")
    left_text = page.locator('[data-testid="ci-ledger"] .ci-left-list').inner_text()
    assert "불러오는 중" not in left_text, (where, "왼쪽 칸에 가운데 안내 글", left_text)
    expect(page.get_by_test_id("ci-loading")).to_be_visible(timeout=30000)
    assert "불러오는 중" in page.get_by_test_id("ci-loading").inner_text(), (where, "가운데 불러오는 안내")
    assert page.locator(INSPECTOR).count() == 0
    assert page.get_by_test_id("ci-inspector-toggle").is_disabled()
    return None


def card_list_error(page, ctx):
    where = f"{ctx['name']}-{ctx['width']}-{ctx['theme']}"
    fake = IndexFake()
    fake.list_fails = True
    ictx = index_ctx(ctx)
    open_index(page, ictx, fake, labels=False)
    error_head = header_report(page)
    assert error_head and error_head["title"] and "카드 목록" in error_head["title"], (where, "실패 머리", error_head)
    assert error_head["count"] is None, (where, "실패 머리 카드 수", error_head)
    assert page.locator('[data-testid="ci-ledger"] .ci-left-state').count() == 0, (where, "왼쪽에 실패 안내 되풀이")
    assert page.locator('[data-testid="ci-ledger"] .v3-persistent-task-list-error').count() == 0, (where, "왼쪽에 실패 목록 안내")
    assert page.locator('[data-testid="ci-ledger"] button:visible', has_text="다시 시도").count() == 0, (where, "왼쪽에 다시 시도 단추 되풀이")
    note_error = page.locator('.ci-canvas-note[role="alert"]')
    expect(note_error).to_be_visible(timeout=60000)
    expect(note_error).to_contain_text("카드 목록을 불러오지 못했습니다.")
    retry = note_error.get_by_role("button", name="다시 시도")
    expect(retry).to_be_visible()
    visible_retries = page.locator('button:visible', has_text="다시 시도").count()
    assert visible_retries == 1, (where, "실패 상태 다시 시도 단추 수", visible_retries)
    assert page.locator(INSPECTOR).count() == 0
    assert page.get_by_test_id("ci-inspector-toggle").is_disabled()
    fake.list_fails = False
    retry.click()
    expect(page.locator('[data-testid="ci-ledger"] .v3-card-rail-row').first).to_be_visible(timeout=60000)
    fake.list_fails = True
    page.reload(wait_until="domcontentloaded", timeout=120000)
    expect(page.locator('.ci-canvas-note[role="alert"]')).to_be_visible(timeout=60000)
    expect(page.locator('.ci-canvas-note[role="alert"]').get_by_role("button", name="다시 시도")).to_be_visible()
    return None


def card_list_empty(page, ctx):
    where = f"{ctx['name']}-{ctx['width']}-{ctx['theme']}"
    fake = IndexFake()
    fake.list_mode = "empty"
    ictx = index_ctx(ctx)
    open_index(page, ictx, fake, labels=False)
    assert page.locator('[data-testid="ci-ledger"] .ci-left-state').count() == 0, (where, "왼쪽에 빈 목록 안내 되풀이")
    assert page.locator('[data-testid="ci-ledger"] .v3-card-rail-group').count() == 0
    assert header_report(page)["count"] == "0", header_report(page)
    note = page.locator('.ci-canvas-note')
    expect(note).to_be_visible(timeout=30000)
    expect(note).to_contain_text("보드에 열린 카드가 없습니다.")
    retry = note.get_by_role("button", name="다시 시도")
    expect(retry).to_be_visible()
    visible_retries = page.locator('button:visible', has_text="다시 시도").count()
    assert visible_retries == 1, (where, "빈 목록 다시 시도 단추 수", visible_retries)
    assert page.locator('[data-testid="ci-ledger"] button:visible', has_text="다시 시도").count() == 0, (where, "왼쪽에 다시 시도 단추")
    assert_no_right(page, where)
    page.wait_for_timeout(500)
    assert_panel_layout(page, ictx)
    return None


def scenario(probe):
    global SERVER, URL
    SERVER, URL = P.start_server()
    atexit.register(lambda: (SERVER.shutdown(), SERVER.server_close()))
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul")
    probe.before_page(lambda context, ctx: context.add_init_script(RAF_SCRIPT))
    desktop = [1920, 1440, 1280, 1024]
    probe.state("card-list", card_list, widths=desktop, themes=["dark"], allow=PANELS_ALLOW)
    probe.state("card-open", card_open, widths=[1920, 1440, 1280], themes=["dark"], allow=PANELS_ALLOW)
    probe.state("narrow-branch", narrow_branch, widths=[1024], themes=["dark"], allow=PANELS_ALLOW)
    probe.state("starless-card", starless_card, widths=[1920, 1440, 1280], themes=["dark"], allow=PANELS_ALLOW)
    probe.state("left-collapsed", left_collapsed, widths=[1440, 1024], themes=["dark"], allow=PANELS_ALLOW)
    probe.state("both-max-99", both_max_99, widths=[1920, 1440, 1280], themes=["dark"], allow=PANELS_ALLOW)
    probe.state("hidden-return", hidden_return, widths=[1440], themes=["dark"], allow=PANELS_ALLOW)
    probe.state("galaxy-pick-up", galaxy_pick_up, widths=[1440], themes=["dark"], allow=PANELS_ALLOW)
    probe.state("tools-strip", tools_strip, widths=[1440, 1220], themes=["dark"], allow=PANELS_ALLOW)
    probe.state("tools-align", tools_align, widths=[1920, 1440, 1280], themes=["dark"], allow=PANELS_ALLOW)
    probe.state("card-list-loading", card_list_loading, widths=[1440], themes=["dark"], allow=PANELS_ALLOW)
    probe.state("card-list-error", card_list_error, widths=[1440], themes=["dark"], allow=CARD_LIST_ERROR_ALLOW)
    probe.state("card-list-empty", card_list_empty, widths=[1440], themes=["dark"], allow=CARD_LIST_NOTE_ALLOW)
