#!/usr/bin/env python3
"""카드 #2292 화면 프로브: PAS 설정 「표시와 모션」의 「노드 연결 상태 알림」 스위치 행.

python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run scripts/visual-check/card2292_pas_node_notify_probe.py --out <폴더>
"""
from __future__ import annotations

import atexit
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import expect
from card2120_desk_fixtures import desk_cards
from card2120_desk_page import note, prepare, resize
from card2194_file_fixture import start_vite, stop_vite

THEMES = ["light", "dark"]
WIDTHS = [1440, 390, 360]
SWITCH = "노드 연결 상태 알림"
HELP = "노드가 연결되거나 5분 넘게 끊기면 이 세션에 알립니다."
SWITCHES = ["캐릭터 표시", "캐릭터 움직임", "세대 구분선 표시", "Jev 후보 표시", "작업 세부 표시", SWITCH]
SAVE_ERROR = "저장하지 못했습니다. 다시 눌러 주세요."
LONG_NAME = "영구 에이전트 관제와 야간 회고를 함께 맡는 새마음 세션 (node-k-wsl 이관 시험) 1234567890"
SETTINGS = {
    "default_model": {"model_preset": "sample-sol", "reasoning_effort": None}, "fallback_models": [],
    "show_generation_separator": True, "show_character": True, "animate_character": True, "show_jev_candidates": True,
    "show_work_details": False, "turn_usage_mode": "collapsed", "show_turn_usage": True,
}

MEASURE = """element => {
  const edges = r => ({left: r.left, right: r.right, top: r.top, bottom: r.bottom});
  const scroller = element.closest('.config-detail');
  return {
    overflow: Math.max(scroller.scrollWidth - scroller.clientWidth, document.documentElement.scrollWidth - innerWidth),
    switches: [...element.querySelectorAll('[data-testid="config-field-row"] [role="switch"]')].map(control => {
      const row = control.closest('[data-testid="config-field-row"]');
      const label = row.querySelector(':scope > div > div > :first-child');
      const range = document.createRange();
      range.selectNodeContents(label);
      return {name: control.getAttribute('aria-label'), checked: control.getAttribute('aria-checked'),
        switchBox: edges(control.getBoundingClientRect()), labelBox: edges(label.getBoundingClientRect()),
        firstLine: edges(range.getClientRects()[0]),
        rowRight: row.getBoundingClientRect().right - parseFloat(getComputedStyle(row).paddingRight)};
    }),
  };
}"""


class Pas:
    """e2e/pas-model-effort.e2e.ts와 같은 모양의 영구 세션 한 건. 저장은 이 객체 안에서만 일어난다."""

    def __init__(self, name="새마음", failures=0, stored=None):
        self.name = name
        self.failures = failures
        self.settings = {**SETTINGS, **(stored or {})}
        self.writes: list[dict] = []

    def session(self):
        return {
            "session_id": "pas-1", "display_name": self.name, "node_id": "node-m", "folder_id": None, "agent_id": "agent-q",
            "agent_name": "라온빈", "persistent": True, "settings": self.settings,
            "runtime": {"current_model": {"model_preset": "sample-sol", "reasoning_effort": None, "model": "sample-sol-model"}, "pending": None},
        }

    def listed(self, route):
        route.fulfill(json={"sessions": [self.session()], "total": 1, "create_defaults": {
            "node_id": "node-m", "preferred_agent_id": "agent-q", "settings": SETTINGS,
            "initial_instruction": "검수용 영구 세션", "unavailable_reason": None}})

    def item(self, route):
        if route.request.method != "PUT":
            return route.fulfill(json={"session": self.session()})
        body = route.request.post_data_json
        self.writes.append(body)
        if self.failures:
            self.failures -= 1
            return route.fulfill(status=503, json={"error": {"code": "NODE_UNAVAILABLE", "message": "예시 저장 실패"}})
        self.settings = {**self.settings, **body["settings"]}
        route.fulfill(json={"session": self.session(), "model_change": "none"})


def open_display(page, ctx, pas, width=None):
    width = width or ctx["width"]
    prepare(page, ctx, desk_cards(), (), width)
    page.route("**/api/persistent-sessions", pas.listed)
    page.route("**/api/persistent-sessions/pas-1", pas.item)
    page.route("**/api/persistent-sessions/pas-1/instructions", lambda route: route.fulfill(json={"instructions": []}))
    page.goto(f"{ctx['base_url']}/", wait_until="domcontentloaded")
    trigger = page.get_by_role("button", name="설정", exact=True)
    expect(trigger).to_be_visible(timeout=120000)
    trigger.click()
    dialog = page.locator(".config-dialog:visible").first
    dialog.wait_for()
    index = dialog.get_by_role("button", name="모든 설정")
    tab = dialog.get_by_role("button", name="영구 에이전트 세션", exact=True)
    expect(tab.or_(index).first).to_be_visible()
    if index.is_visible():
        index.click()
    tab.click()
    dialog.locator("[data-settings-list-row]").first.click()
    section = dialog.locator('section[aria-label="표시와 모션"]')
    expect(section.get_by_role("switch")).to_have_count(len(SWITCHES), timeout=30000)
    section.evaluate("element => element.scrollIntoView({block: 'center'})")
    page.evaluate("() => document.fonts.ready")
    page.wait_for_timeout(300)
    return trigger, dialog, section


def notify(section):
    return section.get_by_role("switch", name=SWITCH, exact=True)


def assert_layout(page, section):
    page.wait_for_timeout(200)
    seen = section.evaluate(MEASURE)
    rows = seen["switches"]
    assert [row["name"] for row in rows] == SWITCHES, seen
    assert seen["overflow"] <= 1, ("가로 넘침", seen)
    for row in rows:
        control, line = row["switchBox"], row["firstLine"]
        assert abs(control["right"] - row["rowRight"]) <= 1, ("행 오른쪽 끝", row)
        assert abs((control["top"] + control["bottom"]) / 2 - (line["top"] + line["bottom"]) / 2) <= 2, ("이름표 첫 줄", row)
        assert control["left"] >= row["labelBox"]["right"] - 1, ("이름표와 겹침", row)
    assert max(row["switchBox"]["right"] for row in rows) - min(row["switchBox"]["right"] for row in rows) <= 1, ("끝선", rows)
    return seen


def default_on(page, ctx):
    pas = Pas()
    _, _, section = open_display(page, ctx, pas)
    expect(notify(section)).to_have_attribute("aria-checked", "true")
    expect(section.get_by_text(HELP, exact=True)).to_be_visible()
    note(ctx, layout=assert_layout(page, section), writes=pas.writes)
    return section


def stored_off(page, ctx):
    pas = Pas(stored={"notify_node_connected": False})
    _, _, section = open_display(page, ctx, pas)
    expect(notify(section)).to_have_attribute("aria-checked", "false")
    note(ctx, layout=assert_layout(page, section))
    return section


def turned_off(page, ctx):
    pas = Pas()
    _, _, section = open_display(page, ctx, pas)
    notify(section).click()
    expect(notify(section)).to_have_attribute("aria-checked", "false")
    assert pas.writes == [{"settings": {"notify_node_connected": False}}], pas.writes
    expect(notify(section)).to_be_focused()
    note(ctx, layout=assert_layout(page, section), writes=pas.writes, focus=SWITCH)
    return section


def narrow_long_name(page, ctx):
    pas = Pas(name=LONG_NAME)
    _, _, section = open_display(page, ctx, pas)
    note(ctx, layout=assert_layout(page, section))
    return section


def save_failure(page, ctx):
    pas = Pas(failures=1)
    _, dialog, section = open_display(page, ctx, pas)
    notify(section).click()
    alert = section.get_by_text(SAVE_ERROR, exact=True)
    expect(alert).to_be_visible()
    expect(notify(section)).to_have_attribute("aria-checked", "true")
    expect(notify(section)).to_be_focused()
    page.wait_for_timeout(300)
    dialog.screenshot(path=str(ctx["out"] / f"op17-error-{ctx['width']}-{ctx['theme']}.png"), animations="disabled")
    notify(section).click()
    expect(notify(section)).to_have_attribute("aria-checked", "false")
    expect(alert).to_have_count(0)
    assert pas.writes == [{"settings": {"notify_node_connected": False}}] * 2, pas.writes
    note(ctx, writes=pas.writes, retry="같은 스위치를 다시 눌러 저장")
    notify(section).click()
    expect(notify(section)).to_have_attribute("aria-checked", "true")
    pas.failures = 1
    notify(section).click()
    expect(alert).to_be_visible()
    page.wait_for_timeout(300)


def window_resize(page, ctx):
    pas = Pas()
    _, dialog, section = open_display(page, ctx, pas)
    name = dialog.get_by_role("textbox", name="세션 이름")
    name.fill("입력 중인 이름")
    notify(section).focus()
    seen = [assert_layout(page, section)]
    scrolled = []
    for width in (360, 1440):
        resize(page, width)
        page.wait_for_timeout(500)
        expect(notify(section)).to_be_focused()
        expect(name).to_have_value("입력 중인 이름")
        seen.append(assert_layout(page, section))
        scrolled.append(dialog.locator(".config-detail").evaluate("element => element.scrollTop"))
    assert all(value > 0 for value in scrolled), ("스크롤 위치가 처음으로 돌아감", scrolled)
    expect(notify(section)).to_be_in_viewport()
    note(ctx, widths=seen, scrollTop=scrolled)
    return section


def focus_and_tab(page, ctx):
    pas = Pas()
    trigger, dialog, section = open_display(page, ctx, pas)
    previous = section.get_by_role("switch", name="작업 세부 표시", exact=True)
    previous.focus()
    page.keyboard.press("Tab")
    expect(notify(section)).to_be_focused()
    page.keyboard.press("Space")
    expect(notify(section)).to_have_attribute("aria-checked", "false")
    expect(notify(section)).to_be_focused()
    page.keyboard.press("Enter")
    expect(notify(section)).to_have_attribute("aria-checked", "true")
    expect(notify(section)).to_be_focused()
    page.wait_for_timeout(300)
    page.screenshot(path=str(ctx["out"] / f"op14-focus-{ctx['width']}-{ctx['theme']}.png"), animations="disabled")
    page.keyboard.press("Tab")
    expect(section.get_by_role("button", name="접어서", exact=True)).to_be_focused()
    page.keyboard.press("Shift+Tab")
    expect(notify(section)).to_be_focused()
    page.keyboard.press("Shift+Tab")
    expect(previous).to_be_focused()
    page.keyboard.press("Escape")
    expect(page.locator(".config-dialog:visible")).to_have_count(0)
    page.wait_for_timeout(300)
    returned = page.evaluate("() => document.activeElement.getAttribute('aria-label') || document.activeElement.textContent.trim().slice(0, 40)")
    expect(trigger).to_be_focused()
    note(ctx, writes=pas.writes, tab=["작업 세부 표시", SWITCH, "접어서"], returned=returned)


def scenario(probe):
    process, base = start_vite("http://127.0.0.1:9")
    atexit.register(stop_vite, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce", service_workers="block")

    shared = tuple({"rule": "contrast", "selector": selector, "why": f"대상 밖 기존 결함: {why}"} for selector, why in (
        ('.config-dialog [data-testid="config-field-row"] p',
         "공용 설정 행 도움말 글자색(이웃 「작업 세부 표시」 도움말과 같은 부품, 새 CSS 없음)"),
        ('.config-dialog section[aria-label="계정과 모델"] button', "공용 주 단추 「변경 저장」의 밝은 테마 글자색"),
        ('.config-dialog button[aria-pressed="true"]', "턴 끝 사용량 고르기의 밝은 테마 글자색"),
        ('.config-dialog section[aria-label="기록"] p', "기록 절 빈 상태 글자색"),
        (".config-dialog > div > div > p", "설정창 아래 안내 글자색"),
    ))
    closed = tuple({"rule": rule, "selector": "#root, #root *", "why": "대상 밖 기존 결함: 설정창을 닫은 뒤 보이는 바탕 보드 화면"}
                   for rule in ("overlap", "contrast", "clipped-text"))
    refused = ({"rule": "console-error", "selector": "console", "why": "의도한 저장 실패 응답의 브라우저 기록"},)

    def state(name, fn, widths=WIDTHS, allow=()):
        probe.state(name, fn, widths=widths, themes=THEMES, allow=shared + allow)

    state("default-on", default_on)
    state("stored-off", stored_off, [1440])
    state("turned-off", turned_off)
    state("op14-15-focus-tab-esc", focus_and_tab, [1440, 360], closed)
    state("op16-narrow-long-name", narrow_long_name, [360])
    state("op17-save-failure", save_failure, allow=refused)
    state("op18-resize", window_resize, [1440])
