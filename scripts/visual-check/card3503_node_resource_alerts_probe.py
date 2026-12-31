#!/usr/bin/env python3
"""카드 #3503 화면 프로브: 설정 창 노드 탭 「노드 자원 경고」 카드.

python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run scripts/visual-check/card3503_node_resource_alerts_probe.py --out <폴더>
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
GENERAL = "기본 설정"
CPU = "CPU"
MEMORY = "RAM"
DISK = "DISK"
ENABLED = "전체 활성화"
COOLDOWN = "재알림 쿨다운(분)"
RECOVERY_NOTICE = "자원 회복 알림 활성화"
LOW_LOAD = "저부하 자동 재개 트리거"
LOW_LOAD_ENABLED = "트리거 활성화"
LOW_CPU = "CPU 저부하 기준(%)"
LOW_MEMORY = "RAM 저부하 기준(%)"
LOW_DISK = "DISK 저부하 기준(%)"
LOW_SUSTAINED = "연속 지속 시간(초)"
LOW_COOLDOWN = "쿨다운(분)"
LOW_FIELDS = (LOW_CPU, LOW_MEMORY, LOW_DISK, LOW_SUSTAINED, LOW_COOLDOWN)
USAGE = "사용률 임계치(%)"
LOAD = "코어당 1분 부하"
MIN_AVAILABLE = "최소 가용 용량(GiB)"
SUSTAINED = "연속 지속 시간(초)"
RECOVERY = "회복 여유(%p)"
RESTORE = "기본값 복원"
RELOAD = "다시 불러오기"
SAVE = "저장"
SAVED = "저장했습니다."
LOADING = "불러오는 중…"
CONFLICT = "다른 곳에서 먼저 바뀌었습니다. 다시 불러와 주세요."
LOAD_ERROR = "노드 자원 경고 설정을 불러오지 못했습니다 (503)."
SERVER_ZOD_MESSAGE = "cpu.usagePercentThreshold: Invalid input: expected number, received null"
VALIDATION_TRANSLATION = "CPU의 사용률 임계치(%) 값은 1~100 사이로 입력해 주세요."
LOWLOAD_ZOD_MESSAGE = "lowLoad.cpuMaxUsagePercent: Invalid input: expected number, received null"
LOWLOAD_VALIDATION_TRANSLATION = "저부하 자동 재개 트리거의 CPU 저부하 기준(%) 값은 1~100 사이로 입력해 주세요."
DEFAULTS = {
    "enabled": True,
    "cooldownSeconds": 1800,
    "recovery": {"enabled": True},
    "cpu": {"enabled": True, "usagePercentThreshold": 90, "loadPerCoreThreshold": 2,
            "sustainedSeconds": 180, "recoveryMarginPercent": 5},
    "memory": {"enabled": True, "usagePercentThreshold": 90, "minAvailableGib": 1,
               "sustainedSeconds": 120, "recoveryMarginPercent": 5},
    "disk": {"enabled": True, "usagePercentThreshold": 90, "minAvailableGib": 5,
             "sustainedSeconds": 60, "recoveryMarginPercent": 5},
    "lowLoad": {"enabled": True, "cpuMaxUsagePercent": 35, "memoryMaxUsagePercent": 70,
                "diskMaxUsagePercent": 80, "sustainedSeconds": 300, "cooldownSeconds": 1800},
}
EXTREMES = {
    "enabled": True,
    "cooldownSeconds": 1440 * 60,
    "recovery": {"enabled": True},
    "cpu": {"enabled": True, "usagePercentThreshold": 100, "loadPerCoreThreshold": 12.5,
            "sustainedSeconds": 3600, "recoveryMarginPercent": 50},
    "memory": {"enabled": True, "usagePercentThreshold": 100, "minAvailableGib": 1024,
               "sustainedSeconds": 3600, "recoveryMarginPercent": 50},
    "disk": {"enabled": True, "usagePercentThreshold": 100, "minAvailableGib": 2048.25,
             "sustainedSeconds": 3600, "recoveryMarginPercent": 50},
    "lowLoad": {"enabled": True, "cpuMaxUsagePercent": 100, "memoryMaxUsagePercent": 100,
                "diskMaxUsagePercent": 100, "sustainedSeconds": 3600, "cooldownSeconds": 1440 * 60},
}

ACTIVE = """() => {
  const element = document.activeElement;
  const label = element
    ? (element.getAttribute('aria-label') || element.getAttribute('placeholder') ||
      (element.tagName === 'BODY' ? 'body' : element.textContent.trim().slice(0, 40) || element.tagName))
    : 'none';
  return {
    label,
    tag: element ? element.tagName : null,
    inCard: !!(element && element.closest('[data-testid="node-resource-alerts-card"]')),
    inDialog: !!(element && element.closest('.config-dialog')),
  };
}"""

MEASURE = """card => {
  const round = value => Math.round(value * 100) / 100;
  const edges = r => ({left: round(r.left), right: round(r.right), top: round(r.top), bottom: round(r.bottom),
    width: round(r.width), height: round(r.height)});
  const detail = card.closest('.config-detail');
  const rows = [...card.querySelectorAll('[data-testid="config-field-row"]')];
  const switches = [];
  const inputs = [];
  const rowInfo = [];
  for (const row of rows) {
    const style = getComputedStyle(row);
    const rect = row.getBoundingClientRect();
    const rowLeft = rect.left + parseFloat(style.paddingLeft);
    const rowRight = rect.right - parseFloat(style.paddingRight);
    const label = row.querySelector(':scope > div > div > :is(label, span)');
    const labelBox = edges(label.getBoundingClientRect());
    const range = document.createRange();
    range.selectNodeContents(label);
    const line = range.getClientRects()[0];
    const control = row.querySelector(':scope > button[role="switch"], :scope > [data-slot="input-control"]');
    const box = edges(control.getBoundingClientRect());
    const kind = control.getAttribute('role') === 'switch' ? 'switch' : 'input';
    const name = ((kind === 'switch' ? control : control.querySelector('input'))?.getAttribute('aria-label') || '').trim();
    rowInfo.push({name, kind, section: row.closest('section')?.getAttribute('aria-label') ?? '',
      labelText: label.textContent.trim(),
      labelOpacity: round(Number(getComputedStyle(label.parentElement.parentElement).opacity)),
      rowLeft: round(rowLeft), rowRight: round(rowRight), rowHeight: round(rect.height),
      labelLeft: labelBox.left, labelRight: labelBox.right,
      lineTop: round(line.top), lineBottom: round(line.bottom), control: box});
    if (kind === 'switch') {
      switches.push({name, checked: control.getAttribute('aria-checked'), rowLeft: round(rowLeft), rowRight: round(rowRight),
        control: box, labelLeft: labelBox.left, labelRight: labelBox.right,
        line: {top: round(line.top), bottom: round(line.bottom)}});
    } else {
      inputs.push({name, disabled: control.querySelector('input')?.disabled ?? null, rowLeft: round(rowLeft),
        rowRight: round(rowRight), control: box, labelLeft: labelBox.left, labelRight: labelBox.right});
    }
  }
  const form = card.querySelector('form');
  const formBox = form ? edges(form.getBoundingClientRect()) : null;
  const actions = card.querySelector('[data-testid="node-resource-alerts-actions"]');
  const buttons = actions ? [...actions.querySelectorAll('button')].map(b => ({
    text: b.textContent.trim(), disabled: b.disabled, box: edges(b.getBoundingClientRect())})) : [];
  const actionsBox = actions ? edges(actions.getBoundingClientRect()) : null;
  const alert = card.querySelector('[role="alert"]');
  const alertInfo = alert ? {...edges(alert.getBoundingClientRect()), scrollWidth: alert.scrollWidth,
    clientWidth: alert.clientWidth, selectable: alert.getAttribute('data-v3-selectable-content'),
    innerSelectable: alert.querySelector('[data-v3-selectable-content]')?.getAttribute('data-v3-selectable-content') ?? null} : null;
  const loading = card.querySelector('[data-slot="frame-loading"]');
  return {
    detail: detail ? {overflow: detail.scrollWidth - detail.clientWidth} : null,
    pageOverflow: document.documentElement.scrollWidth - innerWidth,
    rows: rowInfo, switches, inputs, buttons, actionsBox, formBox, alert: alertInfo,
    loading: loading ? {visible: loading.getBoundingClientRect().height > 0, text: loading.textContent.trim()} : null,
    statuses: [...card.querySelectorAll('[role="status"]')].map(s => s.textContent.trim()),
  };
}"""


class Alerts:
    """노드 자원 경고 설정 API. GET/PUT 상태를 이 객체 안에서만 흉내 낸다."""

    def __init__(self, stored=None, version=3, reads_fail=0, put_status=None, put_message=None, hold_reads=0):
        self.value = json.loads(json.dumps(stored or DEFAULTS))
        self.version = version
        self.reads = 0
        self.writes: list[dict] = []
        self.reads_fail = reads_fail
        self.put_status = put_status
        self.put_message = put_message
        self.hold_reads = hold_reads
        self.held: list = []

    def payload(self):
        return {"value": self.value, "version": self.version, "source": "settings",
                "updatedAt": "2026-12-30T00:00:00+00:00", "updatedBy": "admin"}

    def handle(self, route):
        method = route.request.method
        if method == "GET":
            self.reads += 1
            if self.hold_reads:
                self.hold_reads -= 1
                self.held.append(route)
                return
            if self.reads_fail:
                self.reads_fail -= 1
                return route.fulfill(status=503, json={"detail": {"error": {"code": "unavailable"}}})
            return route.fulfill(json=self.payload())
        if method == "PUT":
            body = route.request.post_data_json
            self.writes.append(body)
            if self.put_status:
                message = self.put_message or (SERVER_ZOD_MESSAGE if self.put_status == 422 else "입력값을 확인해 주세요.")
                code = "NODE_RESOURCE_ALERTS_CONFLICT" if self.put_status == 409 else "NODE_RESOURCE_ALERTS_INVALID"
                return route.fulfill(status=self.put_status, json={"detail": {"error": {"code": code, "message": message}}})
            if body.get("expectedVersion") != self.version:
                return route.fulfill(status=409, json={"detail": {"error": {"code": "NODE_RESOURCE_ALERTS_CONFLICT", "message": "version conflict"}}})
            self.value = body["value"]
            self.version += 1
            return route.fulfill(json=self.payload())
        return route.continue_()


def preferences_route(ctx):
    appearance = "dark" if ctx["theme"] == "dark" else "solarized-light"

    def handle(route):
        if route.request.method == "PUT":
            preferences = route.request.post_data_json or {}
        else:
            preferences = {"appearance": appearance, "wallpaper": {"mode": "bokeh"}, "language": "ko"}
        return route.fulfill(json={"email": "qa@example.test", "preferences": preferences, "hasBackground": False,
                                   "backgroundUrl": None, "updatedAt": None})

    return handle


def open_card(page, ctx, alerts, expand=False, width=None):
    width = width or ctx["width"]
    prepare(page, ctx, desk_cards(), (), width)
    if ctx["theme"] != "dark":
        page.add_init_script("localStorage.setItem('soul-dashboard-theme', 'solarized-light');")
    page.route("**/api/user/preferences", preferences_route(ctx))
    page.route("**/api/admin/settings/node-resource-alerts", alerts.handle)
    page.route("**/api/backend-setup", lambda route: route.fulfill(json={"show": False, "pending": False, "nodes": []}))
    page.route("**/api/admin/multi-user", lambda route: route.fulfill(json={"enabled": False}))
    page.goto(f"{ctx['base_url']}/", wait_until="domcontentloaded")
    trigger = page.get_by_role("button", name="설정", exact=True)
    expect(trigger).to_be_visible(timeout=120000)
    trigger.click()
    dialog = page.locator(".config-dialog:visible").first
    dialog.wait_for()
    index = dialog.get_by_role("button", name="모든 설정")
    tab = dialog.get_by_role("button", name="노드", exact=True)
    expect(tab.or_(index).first).to_be_visible(timeout=30000)
    if index.is_visible():
        index.click()
    tab.click()
    card = dialog.locator('[data-testid="node-resource-alerts-card"]')
    expect(card).to_be_visible(timeout=30000)
    if expand:
        card.locator('[data-testid="node-resource-alerts-header"]').click()
    page.evaluate("() => document.fonts.ready")
    page.wait_for_timeout(300)
    return trigger, dialog, card


def section(card, name):
    return card.locator(f'section[aria-label="{name}"]')


def toggle(card, name):
    return card.locator(f'button[role="switch"][aria-label="{name}"]')


def metric_toggle(card, metric):
    return toggle(card, f"{metric} 경고 활성화")


def field_input(scope, name):
    return scope.locator(f'input[aria-label="{name}"]')


def scroll_card_start(page, card):
    card.locator('[data-testid="node-resource-alerts-header"]').evaluate("element => element.scrollIntoView({block: 'start'})")
    page.wait_for_timeout(150)


def scroll_actions_end(page, card):
    card.locator('[data-testid="node-resource-alerts-actions"]').evaluate("element => element.scrollIntoView({block: 'end'})")
    page.wait_for_timeout(150)


def assert_skin(page, ctx):
    dark = "true" if ctx["theme"] == "dark" else "false"
    light = "true" if ctx["theme"] != "dark" else "false"
    bright = "avg >= 180" if ctx["theme"] != "dark" else "avg <= 60"
    page.wait_for_function(f"""() => {{
      const h = document.documentElement;
      const d = document.querySelector('.config-dialog');
      if (!d) return false;
      const rgb = getComputedStyle(d).backgroundColor.match(/\\d+/g);
      if (!rgb || rgb.length < 3) return false;
      const avg = (Number(rgb[0]) + Number(rgb[1]) + Number(rgb[2])) / 3;
      return h.dataset.design === 'index' && h.dataset.look === 'obsidian'
        && h.classList.contains('dark') === {dark}
        && h.hasAttribute('data-solarized-light') === {light}
        && {bright};
    }}""")


def shot(page, dialog, ctx, name, width=None):
    assert_skin(page, ctx)
    target_width = width or ctx["width"]
    dialog.screenshot(path=str(ctx["out"] / f"{name}-{target_width}-{ctx['theme']}.png"), animations="disabled")


def scroll_low_load(page, card):
    section(card, LOW_LOAD).evaluate("element => element.scrollIntoView({block: 'center'})")
    page.wait_for_timeout(150)


def assert_low_load_in_view(card):
    box = section(card, LOW_LOAD).bounding_box()
    detail = card.locator("xpath=ancestor::*[contains(@class, 'config-detail')]").bounding_box()
    assert box and detail, ("저부하 묶음 좌표 없음", box, detail)
    assert box["y"] >= detail["y"] - 1 and box["y"] + box["height"] <= detail["y"] + detail["height"] + 1, (
        "저부하 묶음이 화면 안", box, detail)
    return {"section": box, "detail": detail}


def reveal_low_load_top(page, card):
    section(card, LOW_LOAD).evaluate("element => element.scrollIntoView({block: 'start'})")
    page.wait_for_timeout(150)


def reveal_low_load_and_alert(page, card):
    card.evaluate("""(card, name) => {
      const detail = card.closest('.config-detail');
      const sec = card.querySelector(`section[aria-label="${name}"]`);
      const alert = card.querySelector('[role="alert"]');
      if (!detail || !sec) return;
      const dr = detail.getBoundingClientRect();
      const sr = sec.getBoundingClientRect();
      let target = sr.top - dr.top + detail.scrollTop - 8;
      if (alert) {
        const ar = alert.getBoundingClientRect();
        const alertBottom = ar.bottom - dr.top + detail.scrollTop;
        if (alertBottom - target > detail.clientHeight - 8) target = alertBottom - detail.clientHeight + 8;
      }
      detail.scrollTop = Math.max(0, Math.min(target, detail.scrollHeight - detail.clientHeight));
    }""", LOW_LOAD)
    page.wait_for_timeout(150)


def low_load_rows(seen):
    return [
        (row["name"], row["kind"], row["rowHeight"], row["control"]["left"], row["control"]["right"],
         row["control"]["width"], row["control"]["height"], row["labelLeft"], row["labelRight"], row["labelText"])
        for row in seen["rows"] if row["section"] == LOW_LOAD
    ]


def low_load_opacity(seen):
    return {row["name"]: row["labelOpacity"] for row in seen["rows"] if row["section"] == LOW_LOAD}


def metric_input(card, metric, name):
    return field_input(section(card, metric), name)


def low_load_input(card, name):
    return field_input(section(card, LOW_LOAD), name)


def assert_alert_and_reload_in_detail(page, dialog, card):
    page.wait_for_timeout(200)
    detail = dialog.locator(".config-detail").bounding_box()
    alert = card.get_by_role("alert").bounding_box()
    reload_button = card.get_by_role("button", name=RELOAD, exact=True).bounding_box()
    assert detail and alert and reload_button, ("좌표 없음", detail, alert, reload_button)
    for name, box in (("alert", alert), ("reload", reload_button)):
        assert box["x"] >= detail["x"] - 1 and box["x"] + box["width"] <= detail["x"] + detail["width"] + 1, (name, "가로", box, detail)
        assert box["y"] >= detail["y"] - 1 and box["y"] + box["height"] <= detail["y"] + detail["height"] + 1, (name, "세로", box, detail)
    return {"detail": detail, "alert": alert, "reload": reload_button}


def assert_layout(page, card, expect_alert=False):
    page.wait_for_timeout(200)
    seen = card.evaluate(MEASURE)
    assert seen["pageOverflow"] <= 1, ("페이지 가로 넘침", seen["pageOverflow"])
    if seen["detail"] is not None:
        assert seen["detail"]["overflow"] <= 1, ("상세 영역 가로 넘침", seen["detail"])
    for row in seen["rows"]:
        control = row["control"]
        assert row["labelText"] == row["name"], ("이름표와 aria-label", row)
        assert control["width"] >= (24 if row["kind"] == "switch" else 48), ("컨트롤 최소 폭", row)
        assert abs(row["labelLeft"] - row["rowLeft"]) <= 1, ("이름표 왼쪽", row)
        assert control["left"] >= row["labelLeft"] - 1 or row["lineBottom"] <= control["top"], ("이름표 겹침", row)
    switches = seen["switches"]
    for row in switches:
        control, line = row["control"], row["line"]
        assert abs(control["right"] - row["rowRight"]) <= 1, ("스위치 오른쪽 끝", row)
        assert abs((control["top"] + control["bottom"]) / 2 - (line["top"] + line["bottom"]) / 2) <= 2, (
            "스위치와 이름표 첫 줄 세로 중심", row)
        assert control["left"] >= row["labelRight"] - 1, ("이름표와 스위치 겹침", row)
    if switches:
        rights = [row["control"]["right"] for row in switches]
        assert max(rights) - min(rights) <= 1, ("스위치 끝선", rights)
    inputs = seen["inputs"]
    for row in inputs:
        control = row["control"]
        assert abs(control["right"] - row["rowRight"]) <= 1, ("입력 오른쪽 끝", row)
    if inputs:
        rights = [row["control"]["right"] for row in inputs]
        widths = [row["control"]["width"] for row in inputs]
        assert max(rights) - min(rights) <= 1, ("입력 끝선", rights)
        assert max(widths) - min(widths) <= 1, ("입력 폭", widths)
    buttons = seen["buttons"]
    if buttons:
        heights = [button["box"]["height"] for button in buttons]
        assert max(heights) - min(heights) <= 1, ("단추 높이", buttons)
        assert abs(max(button["box"]["right"] for button in buttons) - seen["actionsBox"]["right"]) <= 1, (
            "바닥 단추 줄 끝선", seen["actionsBox"], buttons)
        for button in buttons:
            assert button["box"]["width"] >= 24 and button["box"]["height"] >= 24, ("단추 최소 크기", button)
    alert = seen["alert"]
    if expect_alert:
        assert alert is not None, ("알림 없음", seen)
    if alert is not None:
        assert alert["scrollWidth"] <= alert["clientWidth"] + 1, ("알림 가로 넘침", alert)
        assert abs(alert["right"] - seen["formBox"]["right"]) <= 1 and abs(alert["left"] - seen["formBox"]["left"]) <= 1, (
            "알림 폭", alert, seen["formBox"])
    return seen


def flow1_expand_load_save(page, ctx):
    alerts = Alerts()
    _, dialog, card = open_card(page, ctx, alerts, expand=True)
    general = section(card, GENERAL)
    expect(field_input(general, COOLDOWN)).to_have_value("30")
    expect(toggle(general, ENABLED)).to_have_attribute("aria-checked", "true")
    expect(toggle(general, RECOVERY_NOTICE)).to_have_attribute("aria-checked", "true")
    low = section(card, LOW_LOAD)
    expect(toggle(low, LOW_LOAD_ENABLED)).to_have_attribute("aria-checked", "true")
    expect(field_input(low, LOW_CPU)).to_have_value("35")
    expect(field_input(low, LOW_MEMORY)).to_have_value("70")
    expect(field_input(low, LOW_DISK)).to_have_value("80")
    expect(field_input(low, LOW_SUSTAINED)).to_have_value("300")
    expect(field_input(low, LOW_COOLDOWN)).to_have_value("30")
    expect(metric_input(card, CPU, USAGE)).to_have_value("90")
    expect(metric_input(card, CPU, LOAD)).to_have_value("2")
    expect(metric_input(card, CPU, SUSTAINED)).to_have_value("180")
    expect(metric_input(card, CPU, RECOVERY)).to_have_value("5")
    expect(metric_input(card, MEMORY, USAGE)).to_have_value("90")
    expect(metric_input(card, MEMORY, MIN_AVAILABLE)).to_have_value("1")
    expect(metric_input(card, MEMORY, SUSTAINED)).to_have_value("120")
    expect(metric_input(card, DISK, USAGE)).to_have_value("90")
    expect(metric_input(card, DISK, MIN_AVAILABLE)).to_have_value("5")
    expect(metric_input(card, DISK, SUSTAINED)).to_have_value("60")
    save = card.get_by_role("button", name=SAVE, exact=True)
    expect(save).to_have_attribute("aria-disabled", "true")
    before = assert_layout(page, card)
    scroll_low_load(page, card)
    assert_low_load_in_view(card)
    shot(page, dialog, ctx, "flow1-lowload-default")

    field_input(general, COOLDOWN).fill("45")
    metric_input(card, CPU, LOAD).fill("")
    metric_toggle(card, DISK).click()
    expect(metric_toggle(card, DISK)).to_have_attribute("aria-checked", "false")
    for label in (USAGE, MIN_AVAILABLE, SUSTAINED, RECOVERY):
        expect(metric_input(card, DISK, label)).to_be_disabled()
    toggle(general, RECOVERY_NOTICE).click()
    expect(toggle(general, RECOVERY_NOTICE)).to_have_attribute("aria-checked", "false")
    low_load_input(card, LOW_CPU).fill("40")
    low_load_input(card, LOW_COOLDOWN).fill("20")
    expect(save).not_to_have_attribute("aria-disabled", "true")
    scroll_low_load(page, card)
    assert_low_load_in_view(card)
    shot(page, dialog, ctx, "flow1-lowload-focus")
    after = assert_layout(page, card)
    def stable_rows(seen):
        return [
            (row["name"], row["kind"], row["rowHeight"], row["control"]["left"], row["control"]["right"],
             row["control"]["width"], row["control"]["height"], row["labelLeft"], row["labelRight"])
            for row in seen["rows"]
        ]
    assert stable_rows(after) == stable_rows(before), ("스위치를 끄기 전후 컨트롤 자리", before["rows"], after["rows"])
    scroll_actions_end(page, card)
    shot(page, dialog, ctx, "flow1-edited")

    save.click()
    expect(card.get_by_role("status")).to_have_text(SAVED)
    expect(card.get_by_role("alert")).to_have_count(0)
    expect(save).to_have_attribute("aria-disabled", "true")
    expect(field_input(general, COOLDOWN)).to_have_value("45")
    expect(metric_input(card, CPU, LOAD)).to_have_value("")
    expect(metric_toggle(card, DISK)).to_have_attribute("aria-checked", "false")
    expect(toggle(general, RECOVERY_NOTICE)).to_have_attribute("aria-checked", "false")
    expect(low_load_input(card, LOW_CPU)).to_have_value("40")
    expect(low_load_input(card, LOW_COOLDOWN)).to_have_value("20")
    assert alerts.writes == [{
        "expectedVersion": 3,
        "value": {
            **DEFAULTS,
            "cooldownSeconds": 2700,
            "recovery": {"enabled": False},
            "cpu": {**DEFAULTS["cpu"], "loadPerCoreThreshold": None},
            "disk": {**DEFAULTS["disk"], "enabled": False},
            "lowLoad": {**DEFAULTS["lowLoad"], "cpuMaxUsagePercent": 40, "cooldownSeconds": 1200},
        },
    }], alerts.writes
    scroll_actions_end(page, card)
    shot(page, dialog, ctx, "flow1-saved")
    note(ctx, writes=alerts.writes, layout=assert_layout(page, card), readCount=alerts.reads)
    scroll_card_start(page, card)
    return dialog


def flow2_loading_delayed(page, ctx):
    alerts = Alerts(hold_reads=1)
    _, dialog, card = open_card(page, ctx, alerts)
    assert alerts.reads == 0, alerts.reads
    card.locator('[data-testid="node-resource-alerts-header"]').click()
    loading = card.locator('[data-slot="frame-loading"]')
    expect(loading).to_be_visible()
    expect(loading).to_contain_text(LOADING)
    expect(card.locator('input[type="number"]')).to_have_count(0)
    expect(card.locator('button[role="switch"]')).to_have_count(0)
    expect(card.locator('[data-testid="node-resource-alerts-actions"]')).to_have_count(0)
    expect(card.get_by_role("alert")).to_have_count(0)
    assert alerts.reads == 1 and len(alerts.held) == 1, (alerts.reads, len(alerts.held))
    loading_seen = assert_layout(page, card)
    page.wait_for_timeout(200)
    shot(page, dialog, ctx, "flow2-loading")
    alerts.held[0].fulfill(json=alerts.payload())
    expect(field_input(section(card, GENERAL), COOLDOWN)).to_have_value("30")
    expect(loading).to_have_count(0)
    expect(card.locator('[data-testid="node-resource-alerts-actions"]')).to_be_visible()
    expect(card.get_by_role("button", name=SAVE, exact=True)).to_have_attribute("aria-disabled", "true")
    note(ctx, reads=alerts.reads, loading=loading_seen["loading"], layout=assert_layout(page, card))
    return dialog


def op17_error_retry(page, ctx):
    alerts = Alerts(version=2, reads_fail=1, put_status=422, put_message=SERVER_ZOD_MESSAGE)
    _, dialog, card = open_card(page, ctx, alerts, expand=True)
    alert = card.get_by_role("alert")
    expect(alert).to_be_visible()
    expect(alert).to_contain_text(LOAD_ERROR)
    assert alert.get_attribute("data-v3-selectable-content") == "true", alert.get_attribute("data-v3-selectable-content")
    expect(card.locator('input[type="number"]')).to_have_count(0)
    expect(card.locator('button[role="switch"]')).to_have_count(0)
    save = card.get_by_role("button", name=SAVE, exact=True)
    expect(save).to_have_attribute("aria-disabled", "true")
    expect(card.get_by_role("button", name=RESTORE, exact=True)).to_have_attribute("aria-disabled", "true")
    assert_layout(page, card, expect_alert=True)
    page.wait_for_timeout(200)
    shot(page, dialog, ctx, "op17-load-error")

    card.get_by_role("button", name=RELOAD, exact=True).click()
    expect(field_input(section(card, GENERAL), COOLDOWN)).to_have_value("30")
    expect(card.get_by_role("alert")).to_have_count(0)
    assert alerts.reads == 2, alerts.reads
    field_input(section(card, GENERAL), COOLDOWN).fill("45")
    expect(save).not_to_have_attribute("aria-disabled", "true")
    save.click()
    alert = card.get_by_role("alert")
    expect(alert).to_be_visible()
    expect(alert).to_contain_text(VALIDATION_TRANSLATION)
    assert "Invalid input" not in alert.inner_text(), alert.inner_text()
    assert "cpu.usagePercentThreshold" not in alert.inner_text(), alert.inner_text()
    assert alert.get_attribute("data-v3-selectable-content") == "true", alert.get_attribute("data-v3-selectable-content")
    expect(field_input(section(card, GENERAL), COOLDOWN)).to_have_value("45")
    expect(save).not_to_have_attribute("aria-disabled", "true")
    save_error_layout = assert_layout(page, card, expect_alert=True)
    page.wait_for_timeout(200)
    shot(page, dialog, ctx, "op17-save-error")

    alerts.put_status = None
    save.click()
    expect(card.get_by_role("status")).to_have_text(SAVED)
    expect(card.get_by_role("alert")).to_have_count(0)
    expect(save).to_have_attribute("aria-disabled", "true")
    expect(field_input(section(card, GENERAL), COOLDOWN)).to_have_value("45")
    assert len(alerts.writes) == 2, alerts.writes
    assert alerts.writes[0]["expectedVersion"] == 2 and alerts.writes[1]["expectedVersion"] == 2, alerts.writes
    assert alerts.writes[1]["value"]["cooldownSeconds"] == 2700, alerts.writes
    note(ctx, writes=alerts.writes, reads=alerts.reads, saveErrorLayout=save_error_layout, layout=assert_layout(page, card))
    return dialog


def flow3_conflict_reload(page, ctx):
    alerts = Alerts(version=1, put_status=409)
    _, dialog, card = open_card(page, ctx, alerts, expand=True)
    cooldown = field_input(section(card, GENERAL), COOLDOWN)
    expect(cooldown).to_have_value("30")
    cooldown.fill("60")
    save = card.get_by_role("button", name=SAVE, exact=True)
    reload_button = card.get_by_role("button", name=RELOAD, exact=True)
    expect(save).not_to_have_attribute("aria-disabled", "true")
    save.click()
    alert = card.get_by_role("alert")
    expect(alert).to_be_visible()
    expect(alert).to_contain_text(CONFLICT)
    assert alert.get_attribute("data-v3-selectable-content") == "true", alert.get_attribute("data-v3-selectable-content")
    expect(cooldown).to_have_value("60")
    expect(save).to_have_attribute("aria-disabled", "true")
    assert alerts.writes == [{"expectedVersion": 1, "value": {**DEFAULTS, "cooldownSeconds": 3600}}], alerts.writes
    assert_layout(page, card, expect_alert=True)
    page.wait_for_timeout(200)
    shot(page, dialog, ctx, "flow3-conflict")

    alerts.value = {**DEFAULTS, "cooldownSeconds": 900}
    alerts.version = 2
    alerts.put_status = None
    alerts.reads_fail = 1
    reload_button.click()
    alert = card.get_by_role("alert")
    expect(alert).to_be_visible()
    expect(alert).to_contain_text(LOAD_ERROR)
    expect(alert).not_to_contain_text(CONFLICT)
    expect(card.get_by_role("alert")).to_have_count(1)
    assert alert.get_attribute("data-v3-selectable-content") == "true", alert.get_attribute("data-v3-selectable-content")
    assert "Invalid input" not in alert.inner_text(), alert.inner_text()
    expect(cooldown).to_have_value("60")
    reload_error_layout = assert_layout(page, card, expect_alert=True)
    reload_error_box = assert_alert_and_reload_in_detail(page, dialog, card)
    shot(page, dialog, ctx, "flow3-reload-error")

    reload_button.click()
    expect(cooldown).to_have_value("15")
    expect(card.get_by_role("alert")).to_have_count(0)
    expect(save).to_have_attribute("aria-disabled", "true")
    assert alerts.reads == 3, alerts.reads
    assert_layout(page, card)
    shot(page, dialog, ctx, "flow3-reload-success")
    note(ctx, writes=alerts.writes, reads=alerts.reads, reloadAlertBox=reload_error_box, layout=reload_error_layout)
    scroll_card_start(page, card)
    return dialog


def flow4_validation(page, ctx):
    alerts = Alerts()
    _, dialog, card = open_card(page, ctx, alerts, expand=True)
    load_input = metric_input(card, CPU, LOAD)
    expect(load_input).to_have_attribute("placeholder", "사용 안 함")
    load_input.fill("")
    load_input.scroll_into_view_if_needed()
    page.wait_for_timeout(150)
    shot(page, dialog, ctx, "flow4-placeholder")
    load_input.fill("2")
    scroll_card_start(page, card)
    general = section(card, GENERAL)
    cooldown = field_input(general, COOLDOWN)
    save = card.get_by_role("button", name=SAVE, exact=True)
    cooldown.fill("")
    expect(save).not_to_have_attribute("aria-disabled", "true")
    save.click()
    alert = card.get_by_role("alert")
    expect(alert).to_be_visible()
    expect(alert).to_have_text(f"{GENERAL}의 {COOLDOWN} 값은 1~1440 사이로 입력해 주세요.")
    assert alert.get_attribute("data-v3-selectable-content") == "true", alert.get_attribute("data-v3-selectable-content")
    assert alerts.writes == [], alerts.writes
    card_text = card.inner_text()
    assert "Invalid input" not in card_text and "cooldownSeconds" not in card_text, card_text
    expect(cooldown).to_have_value("")
    empty_layout = assert_layout(page, card, expect_alert=True)
    page.wait_for_timeout(200)
    shot(page, dialog, ctx, "flow4-empty")

    cooldown.fill("45")
    metric_input(card, CPU, USAGE).fill("101")
    metric_input(card, CPU, SUSTAINED).fill("1.5")
    expect(save).not_to_have_attribute("aria-disabled", "true")
    save.click()
    alert = card.get_by_role("alert")
    expect(alert).to_contain_text(f"{CPU}의 {USAGE} 값은 1~100 사이로 입력해 주세요.")
    expect(alert).to_contain_text(f"{CPU}의 {SUSTAINED} 값은 0~3600 사이의 정수로 입력해 주세요.")
    alert_text = alert.inner_text()
    assert "Invalid input" not in alert_text and "expected number" not in alert_text, alert_text
    assert "usagePercentThreshold" not in alert_text and "sustainedSeconds" not in alert_text, alert_text
    assert alerts.writes == [], alerts.writes
    expect(metric_input(card, CPU, USAGE)).to_have_value("101")
    expect(metric_input(card, CPU, SUSTAINED)).to_have_value("1.5")
    range_layout = assert_layout(page, card, expect_alert=True)
    page.wait_for_timeout(200)
    shot(page, dialog, ctx, "flow4-range")

    metric_input(card, CPU, USAGE).fill("90")
    metric_input(card, CPU, SUSTAINED).fill("180")
    low_load_input(card, LOW_CPU).fill("101")
    low_load_input(card, LOW_SUSTAINED).fill("1.5")
    low_load_input(card, LOW_COOLDOWN).fill("0")
    save.click()
    alert = card.get_by_role("alert")
    expect(alert).to_contain_text(f"{LOW_LOAD}의 {LOW_CPU} 값은 1~100 사이로 입력해 주세요.")
    expect(alert).to_contain_text(f"{LOW_LOAD}의 {LOW_SUSTAINED} 값은 0~3600 사이의 정수로 입력해 주세요.")
    expect(alert).to_contain_text(f"{LOW_LOAD}의 {LOW_COOLDOWN} 값은 1~1440 사이로 입력해 주세요.")
    low_text = alert.inner_text()
    assert "Invalid input" not in low_text and "expected number" not in low_text, low_text
    assert "cpuMaxUsagePercent" not in low_text and "lowLoad.cooldownSeconds" not in low_text, low_text
    assert alerts.writes == [], alerts.writes
    expect(low_load_input(card, LOW_CPU)).to_have_value("101")
    expect(low_load_input(card, LOW_SUSTAINED)).to_have_value("1.5")
    expect(low_load_input(card, LOW_COOLDOWN)).to_have_value("0")
    low_layout = assert_layout(page, card, expect_alert=True)
    reveal_low_load_and_alert(page, card)
    page.wait_for_timeout(200)
    shot(page, dialog, ctx, "flow4-lowload-range")
    reveal_low_load_top(page, card)
    shot(page, dialog, ctx, "flow4-lowload-range-top")

    low_load_input(card, LOW_CPU).fill("40")
    low_load_input(card, LOW_SUSTAINED).fill("300")
    low_load_input(card, LOW_COOLDOWN).fill("30")
    alerts.put_status = 422
    alerts.put_message = LOWLOAD_ZOD_MESSAGE
    save.click()
    alert = card.get_by_role("alert")
    expect(alert).to_have_text(LOWLOAD_VALIDATION_TRANSLATION)
    expect(low_load_input(card, LOW_CPU)).to_have_value("40")
    assert alerts.writes[-1]["value"]["lowLoad"]["cpuMaxUsagePercent"] == 40, alerts.writes
    reveal_low_load_and_alert(page, card)
    page.wait_for_timeout(200)
    shot(page, dialog, ctx, "flow4-lowload-422")
    alerts.put_status = None
    alerts.put_message = None
    save.click()
    expect(card.get_by_role("status")).to_have_text(SAVED)
    expect(card.get_by_role("alert")).to_have_count(0)
    assert len(alerts.writes) == 2, alerts.writes
    assert alerts.writes[-1]["value"]["lowLoad"]["cpuMaxUsagePercent"] == 40, alerts.writes
    note(ctx, writes=alerts.writes, emptyLayout=empty_layout, rangeLayout=range_layout, lowLoadLayout=low_layout,
         layout=assert_layout(page, card))
    return dialog


def flow6_global_disabled(page, ctx):
    alerts = Alerts()
    _, dialog, card = open_card(page, ctx, alerts, expand=True)
    general = section(card, GENERAL)
    global_toggle = toggle(general, ENABLED)
    low = section(card, LOW_LOAD)
    expect(global_toggle).to_have_attribute("aria-checked", "true")
    for metric in (CPU, MEMORY, DISK):
        expect(metric_toggle(card, metric)).to_have_attribute("aria-checked", "true")
    expect(toggle(general, RECOVERY_NOTICE)).to_have_attribute("aria-checked", "true")
    expect(toggle(low, LOW_LOAD_ENABLED)).to_have_attribute("aria-checked", "true")
    before = assert_layout(page, card)
    assert all(value >= 0.99 for value in low_load_opacity(before).values()), low_load_opacity(before)
    global_toggle.click()
    expect(global_toggle).to_have_attribute("aria-checked", "false")
    expect(field_input(general, COOLDOWN)).to_be_disabled()
    expect(toggle(general, RECOVERY_NOTICE)).to_be_disabled()
    expect(toggle(general, RECOVERY_NOTICE)).to_have_attribute("aria-disabled", "true")
    expect(toggle(general, RECOVERY_NOTICE)).to_have_attribute("aria-checked", "true")
    expect(toggle(low, LOW_LOAD_ENABLED)).to_be_disabled()
    expect(toggle(low, LOW_LOAD_ENABLED)).to_have_attribute("aria-disabled", "true")
    expect(toggle(low, LOW_LOAD_ENABLED)).to_have_attribute("aria-checked", "true")
    for label in LOW_FIELDS:
        expect(field_input(low, label)).to_be_disabled()
    for metric in (CPU, MEMORY, DISK):
        expect(metric_toggle(card, metric)).to_be_disabled()
        expect(metric_toggle(card, metric)).to_have_attribute("aria-disabled", "true")
        expect(metric_toggle(card, metric)).to_have_attribute("aria-checked", "true")
        expect(metric_input(card, metric, USAGE)).to_be_disabled()
    save = card.get_by_role("button", name=SAVE, exact=True)
    expect(save).not_to_have_attribute("aria-disabled", "true")
    scroll_low_load(page, card)
    assert_low_load_in_view(card)
    off_layout = assert_layout(page, card)
    assert low_load_rows(off_layout) == low_load_rows(before), (
        "전체 활성화를 끄기 전후 저부하 행 자리", low_load_rows(before), low_load_rows(off_layout))
    assert len(low_load_opacity(off_layout)) == 6, low_load_opacity(off_layout)
    assert all(value < 0.8 for value in low_load_opacity(off_layout).values()), low_load_opacity(off_layout)
    shot(page, dialog, ctx, "flow6-global-off")
    save.click()
    expect(card.get_by_role("status")).to_have_text(SAVED)
    expect(card.get_by_role("alert")).to_have_count(0)
    expect(save).to_have_attribute("aria-disabled", "true")
    assert alerts.writes == [{"expectedVersion": 3, "value": {**DEFAULTS, "enabled": False}}], alerts.writes
    expect(global_toggle).to_have_attribute("aria-checked", "false")
    expect(field_input(general, COOLDOWN)).to_be_disabled()
    expect(toggle(general, RECOVERY_NOTICE)).to_be_disabled()
    expect(toggle(low, LOW_LOAD_ENABLED)).to_be_disabled()
    for label in LOW_FIELDS:
        expect(field_input(low, label)).to_be_disabled()
    for metric in (CPU, MEMORY, DISK):
        expect(metric_toggle(card, metric)).to_be_disabled()
        expect(metric_toggle(card, metric)).to_have_attribute("aria-checked", "true")
        expect(metric_input(card, metric, USAGE)).to_be_disabled()
    scroll_low_load(page, card)
    assert_low_load_in_view(card)
    saved_layout = assert_layout(page, card)
    assert low_load_rows(saved_layout) == low_load_rows(before), (
        "저장 뒤 저부하 행 자리", low_load_rows(before), low_load_rows(saved_layout))
    assert all(value < 0.8 for value in low_load_opacity(saved_layout).values()), low_load_opacity(saved_layout)
    shot(page, dialog, ctx, "flow6-global-off-saved")
    global_toggle.click()
    expect(global_toggle).to_have_attribute("aria-checked", "true")
    expect(field_input(general, COOLDOWN)).to_be_enabled()
    expect(toggle(general, RECOVERY_NOTICE)).to_be_enabled()
    expect(toggle(general, RECOVERY_NOTICE)).not_to_have_attribute("aria-disabled", "true")
    expect(toggle(low, LOW_LOAD_ENABLED)).to_be_enabled()
    expect(toggle(low, LOW_LOAD_ENABLED)).not_to_have_attribute("aria-disabled", "true")
    for label in LOW_FIELDS:
        expect(field_input(low, label)).to_be_enabled()
    for metric in (CPU, MEMORY, DISK):
        expect(metric_toggle(card, metric)).to_be_enabled()
        expect(metric_toggle(card, metric)).not_to_have_attribute("aria-disabled", "true")
        expect(metric_toggle(card, metric)).to_have_attribute("aria-checked", "true")
        expect(metric_input(card, metric, USAGE)).to_be_enabled()
    final_layout = assert_layout(page, card)
    assert low_load_rows(final_layout) == low_load_rows(before), (
        "다시 켠 뒤 저부하 행 자리", low_load_rows(before), low_load_rows(final_layout))
    assert all(value >= 0.99 for value in low_load_opacity(final_layout).values()), low_load_opacity(final_layout)
    note(ctx, writes=alerts.writes, offLayout=off_layout, savedLayout=saved_layout, layout=final_layout)
    return dialog


def flow7_lowload_disabled(page, ctx):
    alerts = Alerts()
    _, dialog, card = open_card(page, ctx, alerts, expand=True)
    low = section(card, LOW_LOAD)
    low_toggle = toggle(low, LOW_LOAD_ENABLED)
    expect(low_toggle).to_have_attribute("aria-checked", "true")
    for label in LOW_FIELDS:
        expect(field_input(low, label)).to_be_enabled()
    before = assert_layout(page, card)
    assert all(value >= 0.99 for value in low_load_opacity(before).values()), low_load_opacity(before)
    low_toggle.click()
    expect(low_toggle).to_have_attribute("aria-checked", "false")
    for label in LOW_FIELDS:
        expect(field_input(low, label)).to_be_disabled()
    save = card.get_by_role("button", name=SAVE, exact=True)
    expect(save).not_to_have_attribute("aria-disabled", "true")
    scroll_low_load(page, card)
    assert_low_load_in_view(card)
    off_layout = assert_layout(page, card)
    assert low_load_rows(off_layout) == low_load_rows(before), (
        "저부하 트리거를 끄기 전후 저부하 행 자리", low_load_rows(before), low_load_rows(off_layout))
    opacity = low_load_opacity(off_layout)
    assert len(opacity) == 6, opacity
    assert opacity[LOW_LOAD_ENABLED] >= 0.99, opacity
    assert all(opacity[label] < 0.8 for label in LOW_FIELDS), opacity
    shot(page, dialog, ctx, "flow7-lowload-off")
    save.click()
    expect(card.get_by_role("status")).to_have_text(SAVED)
    expect(card.get_by_role("alert")).to_have_count(0)
    expect(save).to_have_attribute("aria-disabled", "true")
    assert alerts.writes == [{
        "expectedVersion": 3,
        "value": {**DEFAULTS, "lowLoad": {**DEFAULTS["lowLoad"], "enabled": False}},
    }], alerts.writes
    expect(low_toggle).to_have_attribute("aria-checked", "false")
    for label in LOW_FIELDS:
        expect(field_input(low, label)).to_be_disabled()
    low_toggle.click()
    expect(low_toggle).to_have_attribute("aria-checked", "true")
    for label in LOW_FIELDS:
        expect(field_input(low, label)).to_be_enabled()
    expect(save).not_to_have_attribute("aria-disabled", "true")
    scroll_low_load(page, card)
    assert_low_load_in_view(card)
    saved_layout = assert_layout(page, card)
    assert low_load_rows(saved_layout) == low_load_rows(before), (
        "다시 켠 뒤 저부하 행 자리", low_load_rows(before), low_load_rows(saved_layout))
    assert all(value >= 0.99 for value in low_load_opacity(saved_layout).values()), low_load_opacity(saved_layout)
    shot(page, dialog, ctx, "flow7-lowload-on")
    note(ctx, writes=alerts.writes, offLayout=off_layout, savedLayout=saved_layout, layout=saved_layout)
    return dialog


def op14_focus(page, ctx):
    alerts = Alerts()
    _, dialog, card = open_card(page, ctx, alerts)
    expand = card.get_by_role("button", name="펼치기", exact=True)
    expand.focus()
    expect(expand).to_be_focused()
    page.keyboard.press("Enter")
    general = section(card, GENERAL)
    low = section(card, LOW_LOAD)
    recovery = toggle(general, RECOVERY_NOTICE)
    low_toggle = toggle(low, LOW_LOAD_ENABLED)
    cooldown = field_input(general, COOLDOWN)
    expect(cooldown).to_have_value("30")
    expect(card.get_by_role("button", name="접기", exact=True)).to_be_focused()

    steps = []
    page.keyboard.press("Tab")
    expect(toggle(general, ENABLED)).to_be_focused()
    page.keyboard.press("Space")
    expect(toggle(general, ENABLED)).to_have_attribute("aria-checked", "false")
    expect(toggle(general, ENABLED)).to_be_focused()
    expect(cooldown).to_be_disabled()
    expect(recovery).to_be_disabled()
    expect(recovery).to_have_attribute("aria-disabled", "true")
    expect(low_toggle).to_be_disabled()
    for label in LOW_FIELDS:
        expect(field_input(low, label)).to_be_disabled()
    for metric in (CPU, MEMORY, DISK):
        expect(metric_toggle(card, metric)).to_be_disabled()
        expect(metric_toggle(card, metric)).to_have_attribute("aria-disabled", "true")
    page.keyboard.press("Tab")
    expect(card.get_by_role("button", name=RESTORE, exact=True)).to_be_focused()
    steps.append(page.evaluate(ACTIVE))

    page.keyboard.press("Shift+Tab")
    expect(toggle(general, ENABLED)).to_be_focused()
    page.keyboard.press("Space")
    expect(toggle(general, ENABLED)).to_have_attribute("aria-checked", "true")
    expect(recovery).to_be_enabled()
    expect(low_toggle).to_be_enabled()
    for label in LOW_FIELDS:
        expect(field_input(low, label)).to_be_enabled()
    for metric in (CPU, MEMORY, DISK):
        expect(metric_toggle(card, metric)).to_be_enabled()
    expect(cooldown).to_be_enabled()
    page.keyboard.press("Tab")
    expect(cooldown).to_be_focused()
    steps.append(page.evaluate(ACTIVE))

    page.keyboard.press("Tab")
    expect(recovery).to_be_focused()
    page.keyboard.press("Space")
    expect(recovery).to_have_attribute("aria-checked", "false")
    expect(recovery).to_be_focused()
    page.keyboard.press("Tab")
    expect(metric_toggle(card, CPU)).to_be_focused()
    page.keyboard.press("Space")
    expect(metric_toggle(card, CPU)).to_have_attribute("aria-checked", "false")
    expect(metric_input(card, CPU, USAGE)).to_be_disabled()
    page.keyboard.press("Tab")
    expect(metric_toggle(card, MEMORY)).to_be_focused()
    steps.append(page.evaluate(ACTIVE))

    page.keyboard.press("Shift+Tab")
    expect(metric_toggle(card, CPU)).to_be_focused()
    page.keyboard.press("Space")
    expect(metric_toggle(card, CPU)).to_have_attribute("aria-checked", "true")
    page.keyboard.press("Tab")
    expect(metric_input(card, CPU, USAGE)).to_be_focused()
    steps.append(page.evaluate(ACTIVE))

    assert all(step["inCard"] for step in steps), steps

    cooldown.fill("45")
    save = card.get_by_role("button", name=SAVE, exact=True)
    expect(save).not_to_have_attribute("aria-disabled", "true")
    save.focus()
    expect(save).to_be_focused()
    page.keyboard.press("Enter")
    expect(card.get_by_role("status")).to_have_text(SAVED)
    expect(card.get_by_role("alert")).to_have_count(0)
    expect(cooldown).to_have_value("45")
    saved = page.evaluate(ACTIVE)
    assert saved["inCard"] and saved["tag"] != "BODY" and saved["label"] == SAVE, ("저장 성공 뒤 초점", saved)

    alerts.put_status = 422
    alerts.put_message = SERVER_ZOD_MESSAGE
    cooldown.fill("60")
    expect(save).not_to_have_attribute("aria-disabled", "true")
    save.focus()
    page.keyboard.press("Enter")
    alert = card.get_by_role("alert")
    expect(alert).to_have_text(VALIDATION_TRANSLATION)
    expect(cooldown).to_have_value("60")
    failed = page.evaluate(ACTIVE)
    assert failed["inCard"] and failed["tag"] != "BODY" and failed["label"] == SAVE, ("저장 실패 뒤 초점", failed)

    alerts.put_status = None
    reload_button = card.get_by_role("button", name=RELOAD, exact=True)
    reload_button.focus()
    expect(reload_button).to_be_focused()
    page.keyboard.press("Enter")
    expect(card.get_by_role("alert")).to_have_count(0)
    expect(cooldown).to_have_value("45")
    expect(reload_button).to_be_focused()
    reloaded = page.evaluate(ACTIVE)
    assert reloaded["inCard"] and reloaded["tag"] != "BODY" and reloaded["label"] == RELOAD, ("다시 불러오기 성공 뒤 초점", reloaded)

    note(ctx, steps=steps, saved=saved, failed=failed, reloaded=reloaded, writes=alerts.writes, layout=assert_layout(page, card))
    return dialog


def op15_tab_esc(page, ctx):
    alerts = Alerts()
    trigger, dialog, card = open_card(page, ctx, alerts)
    expect(card.get_by_role("button", name="펼치기", exact=True)).to_be_visible()
    assert card.locator('button[role="switch"]').count() == 0
    assert card.locator('input[type="number"]').count() == 0
    expand = card.get_by_role("button", name="펼치기", exact=True)
    expand.focus()
    page.keyboard.press("Enter")
    expect(field_input(section(card, GENERAL), COOLDOWN)).to_have_value("30")

    expected = [
        ENABLED, COOLDOWN, RECOVERY_NOTICE,
        "CPU 경고 활성화", USAGE, LOAD, SUSTAINED, RECOVERY,
        "RAM 경고 활성화", USAGE, MIN_AVAILABLE, SUSTAINED, RECOVERY,
        "DISK 경고 활성화", USAGE, MIN_AVAILABLE, SUSTAINED, RECOVERY,
        LOW_LOAD_ENABLED, LOW_CPU, LOW_MEMORY, LOW_DISK, LOW_SUSTAINED, LOW_COOLDOWN,
        RESTORE, RELOAD, SAVE,
    ]
    seen = []
    for _ in expected:
        page.keyboard.press("Tab")
        seen.append(page.evaluate(ACTIVE)["label"])
    assert seen == expected, seen
    page.keyboard.press("Tab")
    outside = page.evaluate(ACTIVE)
    assert not outside["inCard"], outside
    page.wait_for_timeout(200)
    shot(page, dialog, ctx, "op15-tab")

    page.keyboard.press("Escape")
    expect(page.locator(".config-dialog:visible")).to_have_count(0)
    page.wait_for_timeout(300)
    expect(trigger).to_be_focused()
    returned = page.evaluate(ACTIVE)
    note(ctx, tab=seen, outside=outside, returned=returned, layout=None)
    return None


def op16_narrow_extremes(page, ctx):
    alerts = Alerts(stored=EXTREMES, version=4)
    _, dialog, card = open_card(page, ctx, alerts, expand=True)
    general = section(card, GENERAL)
    expect(field_input(general, COOLDOWN)).to_have_value("1440")
    expect(toggle(general, RECOVERY_NOTICE)).to_have_attribute("aria-checked", "true")
    low = section(card, LOW_LOAD)
    expect(toggle(low, LOW_LOAD_ENABLED)).to_have_attribute("aria-checked", "true")
    expect(field_input(low, LOW_CPU)).to_have_value("100")
    expect(field_input(low, LOW_MEMORY)).to_have_value("100")
    expect(field_input(low, LOW_DISK)).to_have_value("100")
    expect(field_input(low, LOW_SUSTAINED)).to_have_value("3600")
    expect(field_input(low, LOW_COOLDOWN)).to_have_value("1440")
    expect(metric_input(card, CPU, USAGE)).to_have_value("100")
    expect(metric_input(card, CPU, LOAD)).to_have_value("12.5")
    expect(metric_input(card, CPU, SUSTAINED)).to_have_value("3600")
    expect(metric_input(card, CPU, RECOVERY)).to_have_value("50")
    expect(metric_input(card, MEMORY, MIN_AVAILABLE)).to_have_value("1024")
    expect(metric_input(card, DISK, MIN_AVAILABLE)).to_have_value("2048.25")
    expect(card.get_by_role("button", name=SAVE, exact=True)).to_have_attribute("aria-disabled", "true")
    note(ctx, layout=assert_layout(page, card))
    scroll_card_start(page, card)
    return dialog


def op18_resize(page, ctx):
    alerts = Alerts()
    _, dialog, card = open_card(page, ctx, alerts, expand=True)
    target = metric_input(card, CPU, SUSTAINED)
    expect(target).to_have_value("180")
    target.fill("200")
    target.focus()
    expect(target).to_be_focused()
    target.scroll_into_view_if_needed()
    detail = dialog.locator(".config-detail")
    detail.evaluate("element => { element.scrollTop = Math.min(element.scrollTop, element.scrollHeight - element.clientHeight); }")
    page.wait_for_timeout(200)
    before = detail.evaluate("element => element.scrollTop")
    assert before > 0, ("스크롤 위치", before)
    seen = [assert_layout(page, card)]
    scroll = [before]
    for width in (360, 1440):
        resize(page, width)
        page.wait_for_timeout(500)
        expect(target).to_be_focused()
        expect(target).to_have_value("200")
        scroll.append(detail.evaluate("element => element.scrollTop"))
        seen.append(assert_layout(page, card))
        shot(page, dialog, ctx, "op18-resize", width)
    assert all(value > 0 for value in scroll), ("스크롤 위치가 처음으로 돌아감", scroll)
    assert abs(scroll[-1] - before) <= 8, ("되돌린 뒤 스크롤 위치", scroll)
    note(ctx, widths=seen, scrollTop=scroll, focus=page.evaluate(ACTIVE))
    return dialog


def scenario(probe):
    process, base = start_vite("http://127.0.0.1:9")
    atexit.register(stop_vite, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce", service_workers="block")
    probe.use_button_shape("square")

    shared = tuple({"rule": "contrast", "selector": selector, "why": f"대상 밖 기존 결함: {why}"} for selector, why in (
        ('.config-dialog [data-testid="config-field-row"] p',
         "공용 설정 행 도움말 글자색(새 CSS 없음)"),
        ('[data-testid="node-resource-alerts-actions"] button[type="submit"]',
         "공용 Button 기본 변형의 기존 대비"),
        (".config-dialog > div > div > p", "설정창 아래 안내 글자색"),
        (".config-save-state", "설정창 아래 상태 안내 글자색(밝은 테마)"),
        (".config-detail-heading p", "설정창 항목 설명 글자색(밝은 테마)"),
        ('[data-testid="node-resource-alerts-header"] button[aria-expanded] span',
         "기존 공용 NodeCardHeader 펼침 글리프의 대비(밝은 테마)"),
        ('[data-testid="node-card"] .w-5.h-5.rounded-full', "기존 노드 목록 아바타 글자색(밝은 테마)"),
        ('[data-testid="claude-central-pool-card"] button[aria-expanded] span', "기존 중앙 풀 카드 머리 펼침 글리프의 대비"),
        ('[data-testid="node-card"] button[aria-expanded] span', "기존 노드 카드 머리 펼침 글리프의 대비"),
    )) + (
        {"rule": "small-target", "selector": '[data-testid="node-panel-body"] button[aria-expanded]',
         "why": "대상 밖 기존 공용 NodeCardHeader 펼침 단추의 13×17px 누름 자리(설정창 뒤 보드 단추와의 겹침 판정)"},
        {"rule": "small-target", "selector": '[data-testid="node-resource-alerts-card"] button[role="switch"]',
         "why": "공용 SettingFieldWidget 스위치 재사용에 따른 36×20px 누름 자리(설정창 뒤 보드 단추와의 겹침 판정)"},
    )
    closed = tuple({"rule": rule, "selector": "#root, #root *", "why": "대상 밖 기존 결함: 설정창을 닫은 뒤 보이는 바탕 보드 화면"}
                   for rule in ("overlap", "contrast", "clipped-text", "row-mismatch"))
    refused = ({"rule": "console-error", "selector": "console", "why": "의도한 실패 응답(503, 422, 409)의 브라우저 기록"},)

    def state(name, fn, widths=WIDTHS, allow=()):
        probe.state(name, fn, widths=widths, themes=THEMES, allow=shared + allow)

    state("flow1-expand-load-save", flow1_expand_load_save)
    state("flow2-loading-delayed", flow2_loading_delayed, [1440, 360])
    state("op17-error-retry", op17_error_retry, [1440, 360], refused)
    state("flow3-conflict-reload", flow3_conflict_reload, [1440, 360], refused)
    state("flow4-validation", flow4_validation, [1440, 360], refused)
    state("flow6-global-disabled", flow6_global_disabled, [1440, 360])
    state("flow7-lowload-disabled", flow7_lowload_disabled, [1440, 360])
    state("op14-focus", op14_focus, [1440, 360], refused)
    state("op15-tab-esc", op15_tab_esc, [1440, 360], closed)
    state("op16-narrow-extremes", op16_narrow_extremes)
    state("op18-resize", op18_resize, [1440])
