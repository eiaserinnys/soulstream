#!/usr/bin/env python3
"""카드 #3503 화면 프로브: 설정 창 노드 탭 정리와 자동화 node_resource 트리거 편집기.

python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run scripts/visual-check/card3503_automation_node_resource_probe.py --out <폴더>
"""
from __future__ import annotations

import atexit
import json
import re
import sys
import time
from pathlib import Path
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import expect
from card2120_desk_fixtures import desk_cards
from card2120_desk_page import note, prepare, resize
from card2194_file_fixture import start_vite, stop_vite

THEMES = ["light", "dark"]
WIDTHS = [1440, 390, 360]
CPU_RULE = "rule-node-cpu"
MEMORY_RULE = "rule-node-memory"
DISK_RULE = "rule-node-disk"
RECOVERED_RULE = "rule-node-recovered"
LOW_LOAD_RULE = "rule-node-low-load"
NODE_RULE_NAMES = [
    "노드 CPU 임계치 경고",
    "노드 RAM 임계치 경고",
    "노드 DISK 임계치 경고",
    "노드 자원 회복 알림",
    "노드 저부하 재개 검토",
]
NAME = "이름"
TRIGGER_TYPE = "트리거 종류"
TRIGGER_NODE_RESOURCE = "노드 자원"
TRIGGER_EVENT = "트리거 이벤트"
CONDITION = "발동 조건"
CONDITION_THRESHOLD = "임계치 초과"
CONDITION_RECOVERED = "정상 회복"
CONDITION_LOW_LOAD = "저부하 지속"
METRIC = "지표"
METRIC_ANY = "전체"
METRIC_CPU = "CPU"
METRIC_MEMORY = "RAM"
METRIC_DISK = "DISK"
USAGE = "사용률 임계치(%)"
LOAD = "코어당 1분 부하"
MIN_AVAILABLE = "최소 가용 용량(GiB)"
SUSTAINED = "연속 지속 시간(초)"
RECOVERY = "회복 여유(%p)"
CPU_MAX = "CPU 최대 사용률(%)"
MEMORY_MAX = "RAM 최대 사용률(%)"
DISK_MAX = "DISK 최대 사용률(%)"
UNUSED = "사용 안 함"
ACTION_TYPE = "동작 종류"
ACTION_INTERVENE = "세션 개입"
TARGET_BINDING = "대상 세션"
TARGET_NODE_ALERTS = "노드 알림 PAS"
MESSAGE_TEMPLATE = "메시지 틀 (필수)"
COOLDOWN = "쿨다운(초)"
MAX_PER_DAY = "일일 최대 실행"
CREATE = "만들기"
SAVE = "저장"
SETTINGS_BUTTON = "설정"
PRESET_PREFIX = "프리셋 "
SIM_SCENARIO = "시나리오"
SIM_EVENT = "평가 이벤트"
SIM_FACTS = "사실 값(JSON)"
SIM_RUN = "실행"
SIM_SCENARIO_CURRENT = "현재 규칙"
SIM_TAB = "시뮬레이션"
NODE_RESOURCE_EVENTS = {
    "threshold_exceeded": "node.resource_threshold_exceeded",
    "recovered": "node.resource_recovered",
    "low_load": "node.resource_low_load",
}

NODE_CATALOG = {
    "schemaVersion": 1,
    "events": [
        {"type": "card.status_entered", "lineage": "inherit"},
        {"type": "card.work_failed", "lineage": "inherit"},
        {"type": "card.attempt_succeeded", "lineage": "inherit"},
        {"type": "card.completed", "lineage": "inherit"},
        {"type": "card.cancelled", "lineage": "inherit"},
        {"type": "card.reopened", "lineage": "root"},
        {"type": "card.manual_reset", "lineage": "root"},
        {"type": "automation.run_suppressed", "lineage": "inherit"},
        {"type": "card.review_requested", "lineage": "inherit"},
        {"type": "card.review_passed", "lineage": "inherit"},
        {"type": "card.review_rejected", "lineage": "inherit"},
        {"type": "card.advice_recorded", "lineage": "inherit"},
        {"type": "librarian.reply_recorded", "lineage": "inherit"},
        {"type": "card.transition_attempted", "lineage": "inherit"},
        {"type": "card.owner_override_recorded", "lineage": "root"},
        {"type": "publish.gate_evaluated", "lineage": "inherit"},
        {"type": "node.resource_threshold_exceeded", "lineage": "root"},
        {"type": "node.resource_recovered", "lineage": "root"},
        {"type": "node.resource_low_load", "lineage": "root"},
    ],
    "facts": [
        "card.linkedAs", "card.status", "card.folderId", "card.archived", "actor.kind",
        "actor.independentOfSource", "card.assigneeAgentId", "card.unitKey", "card.ownerAcceptedAsIs",
        "card.ownerReviewRequired", "card.hasStandingPublishApproval", "card.hasUnpassedCommits",
        "card.publishReviewVerdict", "card.hasUnpushedCommits", "review.consecutiveFailsSincePass",
        "event.headShaMatchesCardHead", "event.adviceVerdict", "event.overrideKind", "event.toStatus",
        "event.fromStatus", "capability.librarian.eligible", "librarian.has_pending_reply", "trigger.id",
        "node.id", "node.metric", "node.triggerReason",
    ],
    "actions": [
        {"type": "create_linked_card", "terminal": False},
        {"type": "intervene_session", "terminal": False},
        {"type": "deny", "terminal": True},
        {"type": "reassign_card", "terminal": False},
        {"type": "ask_question", "terminal": True},
    ],
    "roles": ["triage", "advisor", "implementer", "repoPusher"],
    "presets": [
        "three-failures@1", "librarian@1", "require-review-pass@1", "publish-gate@1", "spawn-publish-card@1",
        "node-resource-cpu-alert@1", "node-resource-memory-alert@1", "node-resource-disk-alert@1",
        "node-resource-recovered@1", "node-resource-low-load@1",
    ],
    "planes": ["guard", "automation"],
    "processStages": ["failure_response", "review", "publish", "closing", "recurring_report", "session_assignment", "deploy"],
    "capabilities": {
        "presetParameters": True, "revisions": True, "replay": True, "killSwitch": True, "folderBindings": True,
        "cardReset": True, "shadowMode": True, "requireApproval": True, "folderMaxHop": False,
        "guardPlane": True, "processView": True, "simulation": True, "publishGate": True, "recurringFacade": True,
    },
}

ACTIVE = """() => {
  const element = document.activeElement;
  const label = element
    ? (element.getAttribute('aria-label') || element.getAttribute('placeholder') ||
      (element.tagName === 'BODY' ? 'body' : element.textContent.trim().slice(0, 60) || element.tagName))
    : 'none';
  return {
    label,
    tag: element ? element.tagName : null,
    inDialog: !!(element && element.closest('.config-dialog')),
    inDetail: !!(element && element.closest('.config-detail')),
    inEditor: !!(element && element.closest('.automation-editor')),
  };
}"""

MEASURE = """dialog => {
  const round = value => Math.round(value * 100) / 100;
  const box = element => {
    if (!element) return null;
    const r = element.getBoundingClientRect();
    return {left: round(r.left), right: round(r.right), top: round(r.top), bottom: round(r.bottom),
            width: round(r.width), height: round(r.height)};
  };
  const visible = element => {
    const style = getComputedStyle(element);
    const r = element.getBoundingClientRect();
    return style.display !== 'none' && style.visibility !== 'hidden' && r.width > 0 && r.height > 0;
  };
  const detail = dialog.querySelector('.config-detail');
  const automation = dialog.querySelector('[data-testid="automation-detail"]');
  const listDetail = dialog.querySelector('[data-testid="automation-list-detail"]');
  const nodeBodyElement = dialog.querySelector('[data-testid="node-panel-body"]');
  const controlSelector = 'input, textarea, button, [role="combobox"]';
  const fields = [...dialog.querySelectorAll('.automation-editor [data-field-path]')].filter(element =>
    visible(element) && (element.matches(controlSelector) || element.classList.contains('automation-field'))
  ).map(element => {
    const control = element.matches(controlSelector) ? element : element.querySelector(controlSelector);
    return {path: element.getAttribute('data-field-path'), tag: element.tagName.toLowerCase(),
            box: box(element), control: box(control),
            label: control ? (control.getAttribute('aria-label') || '') : ''};
  });
  const sections = [...dialog.querySelectorAll('.automation-editor-section')].filter(visible)
    .map(element => ({path: element.getAttribute('data-field-path'), box: box(element)}));
  const errors = [...dialog.querySelectorAll('.automation-field-error')].filter(visible).map(element => {
    const parent = element.parentElement;
    const control = parent ? parent.querySelector('input, textarea, button, [role="combobox"]') : null;
    return {path: element.getAttribute('data-error-path'), text: element.textContent.trim(),
            box: box(element), field: box(parent), control: box(control)};
  });
  const detailBox = box(detail);
  const automationBox = box(automation);
  return {
    pageOverflow: document.documentElement.scrollWidth - innerWidth,
    detail: detail ? {box: detailBox, overflow: detail.scrollWidth - detail.clientWidth} : null,
    automation: automation ? {box: automationBox, overflow: automation.scrollWidth - automation.clientWidth} : null,
    listDetail: listDetail ? {box: box(listDetail), overflow: listDetail.scrollWidth - listDetail.clientWidth} : null,
    fields, sections, errors,
    nodeBody: nodeBodyElement ? {box: box(nodeBodyElement),
      children: [...nodeBodyElement.children].map(child => child.getAttribute('data-testid'))} : null,
    central: box(dialog.querySelector('[data-testid="claude-central-pool-card"]')),
    nodeCards: [...dialog.querySelectorAll('[data-testid="node-card"]')].filter(visible).map(box),
  };
}"""


def node_definition(trigger, message, cooldown=1800, max_per_day=4):
    return {
        "plane": "automation",
        "trigger": trigger,
        "when": {"fact": "node.id", "op": "exists", "value": True},
        "then": [{"type": "intervene_session", "terminal": False, "targetBinding": "pas.node_alerts", "messageTemplate": message}],
        "cooldownSeconds": cooldown,
        "maxPerDay": max_per_day,
    }


def make_rule(rule_id, name, preset_id, definition, description="", version=2, enabled=True):
    revision_id = f"rev-{rule_id}"
    return {
        "id": rule_id, "name": name, "description": description, "plane": "automation", "scopeKind": "system",
        "scopeTargetId": None, "folderId": None, "inheritToChildren": False, "ownerKind": "system", "ownerId": None,
        "activeRevisionId": revision_id, "presetId": preset_id, "presetVersion": 1 if preset_id else None,
        "presetMode": "managed" if preset_id else None, "enabled": enabled, "healthState": "healthy",
        "consecutiveFailures": 0, "lastError": None, "trippedAt": None, "archived": False, "archivedAt": None,
        "version": version, "createdByUserId": "admin", "createdAt": "2026-12-30T00:00:00Z",
        "updatedAt": "2026-12-30T00:00:00Z",
        "revision": {
            "revisionId": revision_id, "ruleId": rule_id, "revisionNo": 1, "baseRevisionId": None, "schemaVersion": 1,
            "status": "approved", "definition": definition, "executionBinding": None, "authoredByKind": "system",
            "authoredByUserId": None, "authoredBySessionId": None, "approvedByUserId": "admin",
            "approvedAt": "2026-12-30T00:00:00Z", "reason": None, "createdAt": "2026-12-30T00:00:00Z",
        },
        "lastFailedRun": None,
    }


def default_rules():
    return [
        make_rule(CPU_RULE, "노드 CPU 임계치 경고", "node-resource-cpu-alert@1", node_definition(
            {"id": "cpu", "type": "node_resource", "condition": "threshold_exceeded", "metric": "cpu",
             "usagePercentThreshold": 90, "loadPerCoreThreshold": 2, "sustainedSeconds": 180, "recoveryMarginPercent": 5},
            "노드 CPU 사용률이 임계치를 넘었습니다."), "노드 CPU 사용률이 임계치를 넘으면 노드 알림 PAS에 알립니다."),
        make_rule(MEMORY_RULE, "노드 RAM 임계치 경고", "node-resource-memory-alert@1", node_definition(
            {"id": "memory", "type": "node_resource", "condition": "threshold_exceeded", "metric": "memory",
             "usagePercentThreshold": 90, "minAvailableGib": 2, "sustainedSeconds": 180, "recoveryMarginPercent": 5},
            "노드 RAM 사용률이 임계치를 넘었습니다."), "노드 RAM 사용률이 임계치를 넘으면 노드 알림 PAS에 알립니다."),
        make_rule(DISK_RULE, "노드 DISK 임계치 경고", "node-resource-disk-alert@1", node_definition(
            {"id": "disk", "type": "node_resource", "condition": "threshold_exceeded", "metric": "disk",
             "usagePercentThreshold": 90, "minAvailableGib": 10, "sustainedSeconds": 300, "recoveryMarginPercent": 5},
            "노드 DISK 사용률이 임계치를 넘었습니다."), "노드 DISK 사용률이 임계치를 넘으면 노드 알림 PAS에 알립니다."),
        make_rule(RECOVERED_RULE, "노드 자원 회복 알림", "node-resource-recovered@1", node_definition(
            {"id": "recovered", "type": "node_resource", "condition": "recovered", "metric": "any", "sustainedSeconds": 0},
            "노드 자원 상태가 정상으로 돌아왔습니다.", cooldown=0),
            "노드 자원 상태가 정상으로 회복되면 노드 알림 PAS에 알립니다."),
        make_rule(LOW_LOAD_RULE, "노드 저부하 재개 검토", "node-resource-low-load@1", node_definition(
            {"id": "low_load", "type": "node_resource", "condition": "low_load", "cpuMaxUsagePercent": 35,
             "memoryMaxUsagePercent": 70, "diskMaxUsagePercent": 80, "sustainedSeconds": 300},
            "노드 부하가 낮게 유지되고 있습니다.", cooldown=1800), "노드 부하가 낮게 유지되면 노드 알림 PAS에 알립니다."),
    ]


def extreme_rules():
    rules = default_rules()
    for rule in rules:
        if rule["id"] == MEMORY_RULE:
            rule["revision"]["definition"] = node_definition(
                {"id": "memory", "type": "node_resource", "condition": "threshold_exceeded", "metric": "memory",
                 "usagePercentThreshold": 100, "minAvailableGib": 1024, "sustainedSeconds": 3600,
                 "recoveryMarginPercent": 50},
                "노드 RAM 사용률이 임계치를 넘었습니다.", cooldown=86400, max_per_day=24)
        if rule["id"] == LOW_LOAD_RULE:
            rule["revision"]["definition"] = node_definition(
                {"id": "low_load", "type": "node_resource", "condition": "low_load", "cpuMaxUsagePercent": 100,
                 "memoryMaxUsagePercent": 100, "diskMaxUsagePercent": 100, "sustainedSeconds": 3600},
                "노드 부하가 낮게 유지되고 있습니다.")
    return rules


def node_resource_simulation_contract(definition):
    trigger = definition["trigger"]
    condition = trigger["condition"]
    metric = "low_load" if condition == "low_load" else (
        trigger["metric"] if trigger.get("metric") not in (None, "any") else "cpu")
    reason = "usage_percent" if condition == "threshold_exceeded" else condition
    return NODE_RESOURCE_EVENTS[condition], {
        "node.id": "node-1", "node.metric": metric, "node.triggerReason": reason,
    }


class Automation:
    """자동화 설정 API. 규칙 목록과 저장 응답을 이 객체 안에서만 흉내 낸다."""

    def __init__(self, rules=None, put_status=None, put_errors=None):
        self.rules = json.loads(json.dumps(default_rules() if rules is None else rules))
        self.put_status = put_status
        self.put_errors = put_errors
        self.puts: list[dict] = []
        self.posts: list[dict] = []
        self.validations: list[dict] = []
        self.simulations: list[dict] = []
        self.simulate_errors: list[str] = []
        self.seq = 0

    def simulate_response(self, rule, body, definition):
        facts = body.get("facts") or {}
        predicate = definition.get("when") or {}
        fact = predicate.get("fact", "node.id")
        actual = facts.get(fact)
        trace_result = "pass" if actual is not None else "fail"
        matched = trace_result == "pass"
        return {
            "evaluatedAt": "2026-12-31T00:00:00Z",
            "eventType": body["eventType"],
            "killSwitchActive": bool(body.get("killSwitchActive")),
            "results": [{
                "ruleId": rule["id"], "ruleName": rule["name"], "plane": definition.get("plane", "automation"),
                "enabled": bool(rule.get("enabled", True)), "decision": "match" if matched else "no_match",
                "matched": matched, "guardProtected": False, "factsEvaluated": 1,
                "predicateTrace": [{
                    "fact": fact, "op": predicate.get("op", "exists"), "expected": predicate.get("value", True),
                    "actual": actual, "result": trace_result,
                }],
                "safety": {"plane": definition.get("plane", "automation"), "killSwitchActive": False,
                           "guardProtected": False, "hop": int(body.get("hop", 0)), "maxHop": 5,
                           "withinHopLimit": True, "suppressReason": None},
                "plannedAction": (definition.get("then") or [None])[0],
                "guidance": None,
            }],
        }

    def handle_simulate(self, route, body):
        self.simulations.append(body)
        rule = next((item for item in self.rules if item["id"] == body.get("ruleId")), None)
        if rule is None:
            self.simulate_errors.append(f"unknown rule: {body.get('ruleId')}")
            return route.fulfill(status=400, json={"detail": "unknown rule"})
        definition = rule["revision"]["definition"]
        if definition["trigger"].get("type") == "node_resource":
            event, facts = node_resource_simulation_contract(definition)
            if body.get("eventType") != event:
                self.simulate_errors.append(f"eventType {body.get('eventType')} != {event}")
                return route.fulfill(status=400, json={"detail": f"unexpected eventType {body.get('eventType')}"})
            actual_facts = body.get("facts") or {}
            for key, value in facts.items():
                if actual_facts.get(key) != value:
                    self.simulate_errors.append(f"facts[{key}] {actual_facts.get(key)} != {value}")
                    return route.fulfill(status=400, json={"detail": f"unexpected facts {key}"})
        return route.fulfill(json=self.simulate_response(rule, body, definition))

    def handle(self, route):
        request = route.request
        method = request.method
        path = urlsplit(request.url).path
        if not path.startswith("/api/settings/automation/"):
            return route.continue_()
        tail = path[len("/api/settings/automation/"):]
        if tail == "catalog" and method == "GET":
            return route.fulfill(json=NODE_CATALOG)
        if tail == "kill-switch" and method == "GET":
            return route.fulfill(json={"version": 2, "global": False, "folders": [], "folderEntries": {}})
        if tail == "rules" and method == "GET":
            return route.fulfill(json={"rules": self.rules})
        if tail == "simulate" and method == "POST":
            return self.handle_simulate(route, request.post_data_json)
        if tail == "rules" and method == "POST":
            body = request.post_data_json
            self.posts.append(body)
            self.seq += 1
            rule_id = f"rule-created-{self.seq}"
            created = make_rule(rule_id, body["name"], None, body["definition"], description=body.get("description", ""),
                                version=1, enabled=body.get("enabled", False))
            self.rules = [created] + self.rules
            return route.fulfill(status=201, json={"rule": created})
        if tail == "rules/validate" and method == "POST":
            body = request.post_data_json
            self.validations.append(body)
            return route.fulfill(json={"valid": True, "errors": []})
        match = re.match(r"^rules/([^/]+)$", tail)
        if match and method == "PUT":
            rule_id = match.group(1)
            body = request.post_data_json
            self.puts.append({"id": rule_id, "body": body})
            if self.put_status == 422:
                return route.fulfill(status=422, json={"detail": "Invalid rule definition", "errors": self.put_errors or []})
            current = next(rule for rule in self.rules if rule["id"] == rule_id)
            updated = {
                **current, "name": body["name"], "description": body.get("description", current["description"]),
                "version": body["expectedVersion"] + 1, "updatedAt": "2026-12-31T00:00:00Z",
                "revision": {**current["revision"], "definition": body["definition"]},
            }
            self.rules = [updated if rule["id"] == rule_id else rule for rule in self.rules]
            return route.fulfill(json={"rule": updated})
        if match and method == "GET":
            rule = next((item for item in self.rules if item["id"] == match.group(1)), None)
            if rule is None:
                return route.fulfill(status=404, json={"detail": "Rule not found"})
            return route.fulfill(json={"rule": rule})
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


def open_settings(page, ctx, tab_name, automation=None, width=None):
    width = width or ctx["width"]
    prepare(page, ctx, desk_cards(), (), width)
    if ctx["theme"] != "dark":
        page.add_init_script("localStorage.setItem('soul-dashboard-theme', 'solarized-light');")
    page.route("**/api/user/preferences", preferences_route(ctx))
    if automation is not None:
        page.route("**/api/settings/automation/**", automation.handle)
    page.route("**/api/backend-setup", lambda route: route.fulfill(json={"show": False, "pending": False, "nodes": []}))
    page.route("**/api/admin/multi-user", lambda route: route.fulfill(json={"enabled": False}))
    page.goto(f"{ctx['base_url']}/", wait_until="domcontentloaded")
    trigger = page.get_by_role("button", name=SETTINGS_BUTTON, exact=True)
    expect(trigger).to_be_visible(timeout=120000)
    trigger.click()
    dialog = page.locator(".config-dialog:visible").first
    dialog.wait_for()
    first_focus = page.evaluate(ACTIVE)
    index = dialog.get_by_role("button", name="모든 설정")
    tab = dialog.get_by_role("button", name=tab_name, exact=True)
    expect(tab.or_(index).first).to_be_visible(timeout=30000)
    if index.is_visible():
        index.click()
    tab.click()
    page.evaluate("() => document.fonts.ready")
    page.wait_for_timeout(300)
    return trigger, dialog, first_focus


def open_automation(page, ctx, automation, width=None):
    trigger, dialog, first_focus = open_settings(page, ctx, "자동화", automation, width)
    expect(dialog.locator('[data-testid="automation-workspace"]')).to_be_visible(timeout=30000)
    expect(dialog.locator("[data-rule-id]").first).to_be_visible(timeout=30000)
    page.wait_for_timeout(250)
    return trigger, dialog, first_focus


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


def wait_for(check, page, timeout=15000):
    deadline = time.time() + timeout / 1000
    while time.time() < deadline:
        if check():
            return
        page.wait_for_timeout(100)
    raise AssertionError("대기 시간 초과")


def combobox(dialog, label):
    return dialog.get_by_role("combobox", name=label, exact=True)


def field_input(scope, label):
    return scope.locator(f'input[aria-label="{label}"]')


def pick_select(page, dialog, label, option):
    trigger = combobox(dialog, label)
    trigger.click()
    item = page.get_by_role("option", name=option, exact=True)
    expect(item).to_be_visible()
    item.click()
    expect(trigger).to_contain_text(option)
    page.wait_for_timeout(150)


def open_advanced(page, dialog):
    details = dialog.locator('[data-testid="automation-advanced"]')
    if details.evaluate("element => element.open"):
        return
    details.locator("summary").scroll_into_view_if_needed()
    details.locator("summary").click()
    expect(details).to_have_js_property("open", True)
    page.wait_for_timeout(150)


def preview_definition(dialog):
    return json.loads(dialog.locator('[data-testid="automation-json-preview"]').inner_text())


def select_rule(page, dialog, rule_id, name):
    row = dialog.locator(f'[data-rule-id="{rule_id}"] [data-settings-list-row]')
    back = dialog.get_by_test_id("automation-back")
    if not row.is_visible():
        expect(back).to_be_visible(timeout=15000)
        back.click()
        expect(row).to_be_visible(timeout=15000)
    row.scroll_into_view_if_needed()
    row.click()
    expect(dialog.locator(".automation-rule-detail header h3")).to_have_text(name, timeout=15000)
    page.wait_for_timeout(250)


def assert_layout(page, dialog, expect_errors=False):
    page.wait_for_timeout(200)
    seen = dialog.evaluate(MEASURE)
    assert seen["pageOverflow"] <= 1, ("페이지 가로 넘침", seen["pageOverflow"])
    if seen["detail"]:
        assert seen["detail"]["overflow"] <= 1, ("설정 상세 가로 넘침", seen["detail"])
        bounds = seen["detail"]["box"]
        for field in seen["fields"]:
            assert field["box"] and field["control"], ("필드 상자 없음", field)
            assert field["box"]["left"] >= bounds["left"] - 1 and field["box"]["right"] <= bounds["right"] + 1, (
                "필드 가로 위치", field, bounds)
            assert field["control"]["width"] >= 24 and field["control"]["height"] >= 24, ("컨트롤 최소 크기", field)
        for section in seen["sections"]:
            assert section["box"]["left"] >= bounds["left"] - 1 and section["box"]["right"] <= bounds["right"] + 1, (
                "구역 가로 위치", section, bounds)
    if seen["automation"]:
        assert seen["automation"]["overflow"] <= 1, ("자동화 상세 가로 넘침", seen["automation"])
    if seen["listDetail"]:
        assert seen["listDetail"]["overflow"] <= 1, ("자동화 목록·상세 가로 넘침", seen["listDetail"])
    if expect_errors:
        assert seen["errors"], "검증 오류 표시 없음"
    for error in seen["errors"]:
        field = error["field"]
        control = error["control"]
        assert field and error["box"], ("오류 상자 없음", error)
        assert error["box"]["left"] >= field["left"] - 1 and error["box"]["right"] <= field["right"] + 1, (
            "오류 가로 위치", error)
        if control:
            assert control["bottom"] <= error["box"]["top"] + 1, ("오류가 컨트롤 아래에 있지 않음", error)
    return seen


def node_tab(page, ctx):
    _, dialog, first_focus = open_settings(page, ctx, "노드")
    body = dialog.locator('[data-testid="node-panel-body"]')
    expect(body).to_be_visible(timeout=30000)
    expect(dialog.locator('[data-testid="claude-central-pool-card"]')).to_be_visible(timeout=30000)
    expect(dialog.locator('[data-testid="node-card"]').first).to_be_visible(timeout=30000)
    assert dialog.locator('[data-testid="node-resource-alerts-card"]').count() == 0
    assert dialog.locator('[data-testid="node-resource-alerts-header"]').count() == 0
    assert "노드 자원 경고" not in dialog.inner_text()
    seen = dialog.evaluate(MEASURE)
    assert seen["nodeBody"]["children"] == ["claude-central-pool-card", "node-card-list"], seen["nodeBody"]
    assert seen["central"] and seen["nodeCards"], (seen["central"], seen["nodeCards"])
    bounds = seen["detail"]["box"]
    for name, box in [("central", seen["central"])] + [(f"node{index}", box) for index, box in enumerate(seen["nodeCards"])]:
        assert box and box["width"] > 0, (name, box)
        assert box["left"] >= bounds["left"] - 1 and box["right"] <= bounds["right"] + 1, (name, box, bounds)
    assert seen["pageOverflow"] <= 1 and seen["detail"]["overflow"] <= 1, seen
    page.wait_for_timeout(200)
    shot(page, dialog, ctx, "node-tab")
    dialog.locator('[data-testid="node-card-list"]').scroll_into_view_if_needed()
    page.wait_for_timeout(200)
    shot(page, dialog, ctx, "node-tab-nodes")
    note(ctx, firstFocus=first_focus, children=seen["nodeBody"]["children"], nodeCards=len(seen["nodeCards"]),
         central=seen["central"], detail=bounds, pageOverflow=seen["pageOverflow"])
    return dialog


def automation_presets(page, ctx):
    automation = Automation()
    _, dialog, first_focus = open_automation(page, ctx, automation)
    rows = dialog.locator("[data-rule-id] [data-settings-list-row]")
    expect(rows).to_have_count(5)
    list_text = dialog.locator(".automation-list").inner_text()
    for name in NODE_RULE_NAMES:
        assert name in list_text, (name, list_text)
    assert "시스템" in rows.first.inner_text(), rows.first.inner_text()
    page.wait_for_timeout(200)
    shot(page, dialog, ctx, "presets-list")

    select_rule(page, dialog, LOW_LOAD_RULE, "노드 저부하 재개 검토")
    badges = dialog.locator('[data-testid="automation-rule-badges"]').inner_text()
    assert f"{PRESET_PREFIX}노드 저부하 재개 검토" in badges, badges
    assert "시스템" in badges, badges
    expect(combobox(dialog, CONDITION)).to_contain_text(CONDITION_LOW_LOAD)
    assert dialog.get_by_role("combobox", name=METRIC, exact=True).count() == 0
    editor = dialog.locator("form.automation-editor")
    expect(field_input(editor, CPU_MAX)).to_have_value("35")
    expect(field_input(editor, MEMORY_MAX)).to_have_value("70")
    expect(field_input(editor, DISK_MAX)).to_have_value("80")
    expect(field_input(editor, SUSTAINED)).to_have_value("300")
    expect(combobox(dialog, ACTION_TYPE)).to_contain_text(ACTION_INTERVENE)
    expect(combobox(dialog, TARGET_BINDING)).to_contain_text(TARGET_NODE_ALERTS)
    assert preview_definition(dialog)["cooldownSeconds"] == 1800, preview_definition(dialog)
    assert_layout(page, dialog)
    shot(page, dialog, ctx, "presets-low-load")

    select_rule(page, dialog, CPU_RULE, "노드 CPU 임계치 경고")
    badges = dialog.locator('[data-testid="automation-rule-badges"]').inner_text()
    assert f"{PRESET_PREFIX}노드 CPU 임계치 경고" in badges, badges
    expect(combobox(dialog, CONDITION)).to_contain_text(CONDITION_THRESHOLD)
    expect(combobox(dialog, METRIC)).to_contain_text(METRIC_CPU)
    editor = dialog.locator("form.automation-editor")
    expect(field_input(editor, USAGE)).to_have_value("90")
    expect(field_input(editor, LOAD)).to_have_value("2")
    expect(field_input(editor, SUSTAINED)).to_have_value("180")
    expect(field_input(editor, RECOVERY)).to_have_value("5")
    expect(combobox(dialog, TARGET_BINDING)).to_contain_text(TARGET_NODE_ALERTS)
    expect(field_input(editor, MESSAGE_TEMPLATE)).to_have_value("노드 CPU 사용률이 임계치를 넘었습니다.")
    open_advanced(page, dialog)
    expect(field_input(editor, COOLDOWN)).to_have_value("1800")
    expect(field_input(editor, MAX_PER_DAY)).to_have_value("4")
    assert_layout(page, dialog)
    dialog.locator('[data-testid="automation-advanced"]').scroll_into_view_if_needed()
    page.wait_for_timeout(200)
    shot(page, dialog, ctx, "presets-cpu-advanced")

    select_rule(page, dialog, RECOVERED_RULE, "노드 자원 회복 알림")
    expect(combobox(dialog, CONDITION)).to_contain_text(CONDITION_RECOVERED)
    expect(combobox(dialog, METRIC)).to_contain_text(METRIC_ANY)
    editor = dialog.locator("form.automation-editor")
    expect(field_input(editor, SUSTAINED)).to_have_value("0")
    assert field_input(editor, USAGE).count() == 0
    assert field_input(editor, LOAD).count() == 0
    assert field_input(editor, RECOVERY).count() == 0
    open_advanced(page, dialog)
    expect(field_input(editor, COOLDOWN)).to_have_value("0")
    note(ctx, firstFocus=first_focus, rules=len(automation.rules), badges=badges,
         layout=assert_layout(page, dialog))
    return dialog


def automation_recovered_switch(page, ctx):
    automation = Automation()
    _, dialog, first_focus = open_automation(page, ctx, automation)
    select_rule(page, dialog, CPU_RULE, "노드 CPU 임계치 경고")
    pick_select(page, dialog, CONDITION, CONDITION_RECOVERED)
    expect(combobox(dialog, CONDITION)).to_contain_text(CONDITION_RECOVERED)
    expect(combobox(dialog, METRIC)).to_contain_text(METRIC_ANY)
    editor = dialog.locator("form.automation-editor")
    expect(field_input(editor, SUSTAINED)).to_have_value("0")
    assert field_input(editor, USAGE).count() == 0
    assert field_input(editor, LOAD).count() == 0
    assert field_input(editor, RECOVERY).count() == 0
    assert preview_definition(dialog)["trigger"] == {
        "id": "cpu", "type": "node_resource", "condition": "recovered", "metric": "any", "sustainedSeconds": 0,
    }, preview_definition(dialog)["trigger"]
    assert preview_definition(dialog)["cooldownSeconds"] == 0, preview_definition(dialog)
    open_advanced(page, dialog)
    expect(field_input(editor, COOLDOWN)).to_have_value("0")
    assert_layout(page, dialog)
    field_input(editor, SUSTAINED).scroll_into_view_if_needed()
    page.wait_for_timeout(150)
    shot(page, dialog, ctx, "recovered-any")

    pick_select(page, dialog, METRIC, METRIC_CPU)
    expect(field_input(editor, USAGE)).to_have_value("90")
    expect(field_input(editor, LOAD)).to_have_value("2")
    expect(field_input(editor, RECOVERY)).to_have_value("5")
    expect(field_input(editor, SUSTAINED)).to_have_value("0")
    expect(field_input(editor, COOLDOWN)).to_have_value("0")
    assert preview_definition(dialog)["trigger"] == {
        "id": "cpu", "type": "node_resource", "condition": "recovered", "metric": "cpu",
        "usagePercentThreshold": 90, "loadPerCoreThreshold": 2, "sustainedSeconds": 0, "recoveryMarginPercent": 5,
    }, preview_definition(dialog)["trigger"]
    assert_layout(page, dialog)
    field_input(editor, USAGE).scroll_into_view_if_needed()
    page.wait_for_timeout(150)
    shot(page, dialog, ctx, "recovered-cpu")
    field_input(editor, RECOVERY).scroll_into_view_if_needed()
    page.wait_for_timeout(150)
    shot(page, dialog, ctx, "recovered-fields")
    note(ctx, firstFocus=first_focus, layout=assert_layout(page, dialog))
    return dialog


def automation_threshold_create(page, ctx):
    automation = Automation()
    _, dialog, first_focus = open_automation(page, ctx, automation)
    dialog.get_by_test_id("automation-list-new-rule").click()
    expect(dialog.locator(".automation-editor-head h3")).to_have_text("새 규칙")
    editor = dialog.locator("form.automation-editor")
    expect(field_input(editor, NAME)).to_be_visible()
    field_input(editor, NAME).fill("노드 RAM 임계치 경고")
    pick_select(page, dialog, TRIGGER_TYPE, TRIGGER_NODE_RESOURCE)
    expect(dialog.locator('[data-testid="automation-advanced"]')).to_have_js_property("open", True)
    expect(field_input(editor, COOLDOWN)).to_have_value("1800")
    expect(combobox(dialog, CONDITION)).to_contain_text(CONDITION_THRESHOLD)
    assert dialog.get_by_role("combobox", name=TRIGGER_EVENT, exact=True).count() == 0
    expect(combobox(dialog, METRIC)).to_contain_text(METRIC_CPU)
    expect(field_input(editor, USAGE)).to_have_value("90")
    expect(field_input(editor, LOAD)).to_have_value("2")
    expect(field_input(editor, SUSTAINED)).to_have_value("180")
    expect(field_input(editor, RECOVERY)).to_have_value("5")
    initial = preview_definition(dialog)
    assert initial["cooldownSeconds"] == 1800, initial
    assert initial["when"] == {"fact": "node.id", "op": "exists", "value": True}, initial
    assert initial["trigger"] == {
        "id": "event", "type": "node_resource", "condition": "threshold_exceeded", "metric": "cpu",
        "usagePercentThreshold": 90, "loadPerCoreThreshold": 2, "sustainedSeconds": 180, "recoveryMarginPercent": 5,
    }, initial["trigger"]

    pick_select(page, dialog, METRIC, METRIC_MEMORY)
    min_input = field_input(editor, MIN_AVAILABLE)
    expect(min_input).to_be_visible()
    assert field_input(editor, LOAD).count() == 0
    expect(min_input).to_have_value("")
    expect(min_input).to_have_attribute("max", "1024")
    expect(min_input).to_have_attribute("placeholder", UNUSED)
    assert preview_definition(dialog)["trigger"] == {
        "id": "event", "type": "node_resource", "condition": "threshold_exceeded", "metric": "memory",
        "usagePercentThreshold": 90, "minAvailableGib": None, "sustainedSeconds": 180, "recoveryMarginPercent": 5,
    }, preview_definition(dialog)["trigger"]
    min_input.scroll_into_view_if_needed()
    page.wait_for_timeout(150)
    shot(page, dialog, ctx, "threshold-ram-empty")

    pick_select(page, dialog, METRIC, METRIC_DISK)
    expect(field_input(editor, MIN_AVAILABLE)).to_have_attribute("max", "10240")
    expect(field_input(editor, MIN_AVAILABLE)).to_have_value("")
    pick_select(page, dialog, METRIC, METRIC_MEMORY)
    expect(field_input(editor, MIN_AVAILABLE)).to_have_value("")
    field_input(editor, MIN_AVAILABLE).fill("4")

    pick_select(page, dialog, ACTION_TYPE, ACTION_INTERVENE)
    expect(combobox(dialog, TARGET_BINDING)).to_be_visible()
    pick_select(page, dialog, TARGET_BINDING, TARGET_NODE_ALERTS)
    field_input(editor, MESSAGE_TEMPLATE).fill("노드 RAM 사용률이 임계치를 넘었습니다")

    open_advanced(page, dialog)
    expect(field_input(editor, COOLDOWN)).to_have_value("1800")
    expect(field_input(editor, MAX_PER_DAY)).to_have_value("10")
    assert_layout(page, dialog)
    dialog.locator('[data-testid="automation-advanced"]').scroll_into_view_if_needed()
    page.wait_for_timeout(200)
    shot(page, dialog, ctx, "threshold-advanced")

    editor.get_by_role("button", name=CREATE, exact=True).click()
    wait_for(lambda: len(automation.posts) == 1, page)
    expect(dialog.locator(".automation-rule-detail header h3")).to_have_text("노드 RAM 임계치 경고", timeout=15000)
    body = automation.posts[0]
    assert automation.validations and automation.validations[0]["definition"] == body["definition"], automation.validations
    assert body["name"] == "노드 RAM 임계치 경고", body
    definition = body["definition"]
    assert definition["trigger"] == {
        "id": "event", "type": "node_resource", "condition": "threshold_exceeded", "metric": "memory",
        "usagePercentThreshold": 90, "minAvailableGib": 4, "sustainedSeconds": 180, "recoveryMarginPercent": 5,
    }, definition["trigger"]
    assert definition["cooldownSeconds"] == 1800, definition
    assert definition["when"] == {"fact": "node.id", "op": "exists", "value": True}, definition
    assert definition["then"] == [{
        "type": "intervene_session", "terminal": False, "targetBinding": "pas.node_alerts",
        "messageTemplate": "노드 RAM 사용률이 임계치를 넘었습니다",
    }], definition["then"]
    page.wait_for_timeout(250)
    assert_layout(page, dialog)
    dialog.locator('[data-testid="automation-detail"]').evaluate("element => { element.scrollTop = 0; }")
    page.wait_for_timeout(150)
    shot(page, dialog, ctx, "threshold-saved")
    note(ctx, firstFocus=first_focus, validations=len(automation.validations), posts=automation.posts,
         layout=assert_layout(page, dialog))
    return dialog


def automation_lowload_save(page, ctx):
    automation = Automation()
    _, dialog, first_focus = open_automation(page, ctx, automation)
    select_rule(page, dialog, CPU_RULE, "노드 CPU 임계치 경고")
    pick_select(page, dialog, CONDITION, CONDITION_LOW_LOAD)
    expect(combobox(dialog, CONDITION)).to_contain_text(CONDITION_LOW_LOAD)
    assert dialog.get_by_role("combobox", name=METRIC, exact=True).count() == 0
    editor = dialog.locator("form.automation-editor")
    expect(field_input(editor, CPU_MAX)).to_have_value("35")
    expect(field_input(editor, MEMORY_MAX)).to_have_value("70")
    expect(field_input(editor, DISK_MAX)).to_have_value("80")
    expect(field_input(editor, SUSTAINED)).to_have_value("300")
    assert field_input(editor, USAGE).count() == 0
    assert preview_definition(dialog)["trigger"] == {
        "id": "cpu", "type": "node_resource", "condition": "low_load",
        "cpuMaxUsagePercent": 35, "memoryMaxUsagePercent": 70, "diskMaxUsagePercent": 80, "sustainedSeconds": 300,
    }, preview_definition(dialog)["trigger"]
    assert preview_definition(dialog)["cooldownSeconds"] == 1800, preview_definition(dialog)
    open_advanced(page, dialog)
    expect(field_input(editor, COOLDOWN)).to_have_value("1800")
    field_input(editor, CPU_MAX).fill("35")
    field_input(editor, SUSTAINED).fill("900")
    assert_layout(page, dialog)
    field_input(editor, CPU_MAX).scroll_into_view_if_needed()
    page.wait_for_timeout(150)
    shot(page, dialog, ctx, "lowload-edited")
    editor.get_by_role("button", name=SAVE, exact=True).click()
    wait_for(lambda: len(automation.puts) == 1, page)
    wait_for(lambda: any(rule["version"] == 3 for rule in automation.rules if rule["id"] == CPU_RULE), page)
    expect(dialog.locator('[data-testid="automation-rule-badges"]')).to_contain_text("버전 3")
    put = automation.puts[0]
    assert put["id"] == CPU_RULE and put["body"]["expectedVersion"] == 2, put
    definition = put["body"]["definition"]
    assert definition["trigger"] == {
        "id": "cpu", "type": "node_resource", "condition": "low_load",
        "cpuMaxUsagePercent": 35, "memoryMaxUsagePercent": 70, "diskMaxUsagePercent": 80, "sustainedSeconds": 900,
    }, definition["trigger"]
    assert definition["cooldownSeconds"] == 1800, definition
    assert definition["when"] == {"fact": "node.id", "op": "exists", "value": True}, definition
    expect(field_input(editor, CPU_MAX)).to_have_value("35")
    expect(field_input(editor, SUSTAINED)).to_have_value("900")
    page.wait_for_timeout(250)
    dialog.locator('[data-testid="automation-detail"]').evaluate("element => { element.scrollTop = 0; }")
    page.wait_for_timeout(150)
    assert_layout(page, dialog)
    shot(page, dialog, ctx, "lowload-saved")
    note(ctx, firstFocus=first_focus, puts=automation.puts, layout=assert_layout(page, dialog))
    return dialog


def automation_validation_422(page, ctx):
    errors = [
        {"path": "trigger.usagePercentThreshold", "message": "임계치는 1에서 100 사이여야 합니다"},
        {"path": "definition.trigger.sustainedSeconds", "message": "연속 지속 시간은 0 이상이어야 합니다"},
    ]
    automation = Automation(put_status=422, put_errors=errors)
    _, dialog, first_focus = open_automation(page, ctx, automation)
    select_rule(page, dialog, CPU_RULE, "노드 CPU 임계치 경고")
    editor = dialog.locator("form.automation-editor")
    usage = field_input(editor, USAGE)
    usage.fill("150")
    editor.get_by_role("button", name=SAVE, exact=True).click()
    wait_for(lambda: len(automation.puts) == 1, page)
    first_error = dialog.locator('[data-error-path="definition.trigger.usagePercentThreshold"]')
    second_error = dialog.locator('[data-error-path="definition.trigger.sustainedSeconds"]')
    expect(first_error).to_be_visible(timeout=15000)
    expect(second_error).to_be_visible()
    expect(first_error).to_have_text("임계치는 1에서 100 사이여야 합니다")
    expect(second_error).to_have_text("연속 지속 시간은 0 이상이어야 합니다")
    expect(usage).to_have_value("150")
    details = dialog.locator('[data-testid="automation-advanced"]')
    expect(details).to_have_js_property("open", True)
    form_errors = dialog.locator('[data-testid="automation-form-errors"]')
    expect(form_errors).to_be_visible()
    expect(form_errors).to_contain_text("고칠 항목이 있습니다.")
    assert "Invalid input" not in dialog.inner_text()
    page.wait_for_timeout(200)
    active = page.evaluate(ACTIVE)
    assert active["label"] == USAGE, active
    seen = assert_layout(page, dialog, expect_errors=True)
    usage.scroll_into_view_if_needed()
    page.wait_for_timeout(200)
    shot(page, dialog, ctx, "validation-422")
    note(ctx, firstFocus=first_focus, puts=automation.puts, active=active, errors=seen["errors"],
         formErrors=form_errors.inner_text())
    return dialog


def automation_simulation(page, ctx):
    automation = Automation()
    _, dialog, first_focus = open_automation(page, ctx, automation)
    panel = dialog.locator('[data-testid="automation-simulation"]')
    cases = [
        (CPU_RULE, "노드 CPU 임계치 경고", "노드 자원 임계치 초과",
         {"node.id": "node-1", "node.metric": "cpu", "node.triggerReason": "usage_percent"}, "threshold"),
        (RECOVERED_RULE, "노드 자원 회복 알림", "노드 자원 정상 회복",
         {"node.id": "node-1", "node.metric": "cpu", "node.triggerReason": "recovered"}, "recovered"),
        (LOW_LOAD_RULE, "노드 저부하 재개 검토", "노드 저부하 지속",
         {"node.id": "node-1", "node.metric": "low_load", "node.triggerReason": "low_load"}, "lowload"),
    ]
    for rule_id, name, event_label, facts, slug in cases:
        select_rule(page, dialog, rule_id, name)
        dialog.get_by_role("tab", name=SIM_TAB, exact=True).click()
        expect(panel).to_be_visible(timeout=15000)
        expect(combobox(panel, SIM_SCENARIO)).to_contain_text(SIM_SCENARIO_CURRENT)
        expect(combobox(panel, SIM_EVENT)).to_contain_text(event_label)
        expect(field_input(panel, SIM_FACTS)).to_have_value(json.dumps(facts, ensure_ascii=False, separators=(",", ":")))
        panel.evaluate("element => element.scrollIntoView({block: 'start'})")
        page.wait_for_timeout(150)
        assert_layout(page, dialog)
        shot(page, dialog, ctx, f"simulation-{slug}-default")

        panel.get_by_role("button", name=SIM_RUN, exact=True).click()
        result = panel.locator('[data-testid="automation-sim-result"]').first
        expect(result).to_be_visible(timeout=15000)
        expect(result).to_have_attribute("data-rule-id", rule_id)
        expect(result).to_have_attribute("data-decision", "match")
        expect(result.locator('[data-testid="automation-sim-result-scenario"]')).to_contain_text(SIM_SCENARIO_CURRENT)
        expect(result.locator('[data-testid="automation-sim-stage-facts"]')).to_contain_text("통과")
        assert not automation.simulate_errors, automation.simulate_errors
        last = automation.simulations[-1]
        assert last["ruleId"] == rule_id and last["scenarioId"] == "current", last
        result.scroll_into_view_if_needed()
        page.wait_for_timeout(150)
        assert_layout(page, dialog)
        shot(page, dialog, ctx, f"simulation-{slug}-result")
    note(ctx, firstFocus=first_focus, simulations=automation.simulations, layout=assert_layout(page, dialog))
    return dialog


def automation_advanced_open(page, ctx):
    automation = Automation()
    _, dialog, first_focus = open_automation(page, ctx, automation)
    select_rule(page, dialog, CPU_RULE, "노드 CPU 임계치 경고")
    editor = dialog.locator("form.automation-editor")
    details = dialog.locator('[data-testid="automation-advanced"]')
    expect(details).to_have_js_property("open", True)
    expect(field_input(editor, COOLDOWN)).to_have_value("1800")
    field_input(editor, COOLDOWN).scroll_into_view_if_needed()
    page.wait_for_timeout(150)
    assert_layout(page, dialog)
    shot(page, dialog, ctx, "advanced-open-threshold")

    pick_select(page, dialog, CONDITION, CONDITION_RECOVERED)
    expect(details).to_have_js_property("open", True)
    expect(field_input(editor, COOLDOWN)).to_have_value("0")
    field_input(editor, COOLDOWN).scroll_into_view_if_needed()
    page.wait_for_timeout(150)
    assert_layout(page, dialog)
    shot(page, dialog, ctx, "advanced-open-recovered")

    field_input(editor, COOLDOWN).fill("600")
    pick_select(page, dialog, CONDITION, CONDITION_LOW_LOAD)
    expect(details).to_have_js_property("open", True)
    expect(field_input(editor, COOLDOWN)).to_have_value("600")
    expect(field_input(editor, CPU_MAX)).to_have_value("35")
    assert preview_definition(dialog)["cooldownSeconds"] == 600, preview_definition(dialog)
    field_input(editor, COOLDOWN).scroll_into_view_if_needed()
    page.wait_for_timeout(150)
    assert_layout(page, dialog)
    shot(page, dialog, ctx, "advanced-open-kept-600")
    note(ctx, firstFocus=first_focus, cooldown=field_input(editor, COOLDOWN).input_value(),
         condition=combobox(dialog, CONDITION).inner_text(), preview=preview_definition(dialog)["cooldownSeconds"],
         layout=assert_layout(page, dialog))
    return dialog


def op14_focus_tab(page, ctx):
    automation = Automation()
    _, dialog, first_focus = open_automation(page, ctx, automation)
    select_rule(page, dialog, CPU_RULE, "노드 CPU 임계치 경고")
    editor = dialog.locator("form.automation-editor")
    name_input = field_input(editor, NAME)
    name_input.focus()
    expect(name_input).to_be_focused()
    steps = []
    for _ in range(12):
        page.keyboard.press("Tab")
        steps.append(page.evaluate(ACTIVE))
    assert all(step["inDialog"] and step["inDetail"] for step in steps), steps
    labels = [step["label"] for step in steps]

    usage = field_input(editor, USAGE)
    usage.focus()
    expect(usage).to_be_focused()
    usage.fill("95")
    page.keyboard.press("Enter")
    wait_for(lambda: len(automation.puts) == 1, page)
    expect(dialog.locator(".automation-rule-detail header h3")).to_have_text("노드 CPU 임계치 경고")
    put = automation.puts[0]
    assert put["body"]["definition"]["trigger"]["usagePercentThreshold"] == 95, put
    page.wait_for_timeout(250)
    saved_focus = page.evaluate(ACTIVE)
    shot(page, dialog, ctx, "op14-focus")

    page.keyboard.press("Escape")
    page.wait_for_timeout(400)
    expect(page.locator(".config-dialog:visible")).to_have_count(0)
    returned = page.evaluate(ACTIVE)
    assert returned["label"] == SETTINGS_BUTTON, returned
    note(ctx, firstFocus=first_focus, tab=labels, savedFocus=saved_focus, returned=returned,
         puts=automation.puts, layout=None)
    return None


def narrow_extremes(page, ctx):
    automation = Automation(rules=extreme_rules())
    _, dialog, first_focus = open_automation(page, ctx, automation)
    select_rule(page, dialog, MEMORY_RULE, "노드 RAM 임계치 경고")
    editor = dialog.locator("form.automation-editor")
    expect(field_input(editor, USAGE)).to_have_value("100")
    expect(field_input(editor, MIN_AVAILABLE)).to_have_value("1024")
    expect(field_input(editor, SUSTAINED)).to_have_value("3600")
    expect(field_input(editor, RECOVERY)).to_have_value("50")
    open_advanced(page, dialog)
    expect(field_input(editor, COOLDOWN)).to_have_value("86400")
    expect(field_input(editor, MAX_PER_DAY)).to_have_value("24")
    seen = assert_layout(page, dialog)
    field_input(editor, MIN_AVAILABLE).scroll_into_view_if_needed()
    page.wait_for_timeout(150)
    shot(page, dialog, ctx, "narrow-extremes-memory")

    select_rule(page, dialog, LOW_LOAD_RULE, "노드 저부하 재개 검토")
    editor = dialog.locator("form.automation-editor")
    expect(field_input(editor, CPU_MAX)).to_have_value("100")
    expect(field_input(editor, MEMORY_MAX)).to_have_value("100")
    expect(field_input(editor, DISK_MAX)).to_have_value("100")
    expect(field_input(editor, SUSTAINED)).to_have_value("3600")
    assert_layout(page, dialog)
    field_input(editor, CPU_MAX).scroll_into_view_if_needed()
    page.wait_for_timeout(150)
    shot(page, dialog, ctx, "narrow-extremes-lowload")
    note(ctx, firstFocus=first_focus, memory=seen, layout=assert_layout(page, dialog))
    return dialog


def op18_resize(page, ctx):
    automation = Automation()
    _, dialog, first_focus = open_automation(page, ctx, automation, width=1440)
    select_rule(page, dialog, CPU_RULE, "노드 CPU 임계치 경고")
    editor = dialog.locator("form.automation-editor")
    sustained = field_input(editor, SUSTAINED)
    expect(sustained).to_have_value("180")
    sustained.fill("240")
    sustained.focus()
    expect(sustained).to_be_focused()
    sustained.scroll_into_view_if_needed()
    detail = dialog.locator('[data-testid="automation-detail"]')
    detail.evaluate("element => { element.scrollTop = Math.min(element.scrollTop, element.scrollHeight - element.clientHeight); }")
    page.wait_for_timeout(200)
    before = detail.evaluate("element => element.scrollTop")
    assert before > 0, ("스크롤 위치", before)
    seen = [assert_layout(page, dialog)]
    scroll = [before]
    for width in (360, 1440):
        resize(page, width)
        page.wait_for_timeout(500)
        expect(sustained).to_be_focused()
        expect(sustained).to_have_value("240")
        scroll.append(detail.evaluate("element => element.scrollTop"))
        seen.append(assert_layout(page, dialog))
        shot(page, dialog, ctx, "op18-resize", width)
    samples = []
    for _ in range(5):
        samples.append(detail.evaluate("element => element.scrollTop"))
        page.wait_for_timeout(200)
    max_scroll = detail.evaluate("element => element.scrollHeight - element.clientHeight")
    assert all(value > 0 for value in scroll + samples), ("스크롤이 맨 위로 돌아감", scroll, samples)
    assert max_scroll > 0, ("상세 영역 스크롤 길이", max_scroll)
    note(ctx, firstFocus=first_focus, widths=seen, scrollTop=scroll, samples=samples, maxScroll=max_scroll,
         focus=page.evaluate(ACTIVE))
    return dialog


def scenario(probe):
    process, base = start_vite("http://127.0.0.1:9")
    atexit.register(stop_vite, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce", service_workers="block")
    probe.use_button_shape("square")

    shared = (
        {"rule": "contrast", "selector": ".config-dialog > div > div > p",
         "why": "대상 밖 기존 설정창 아래 안내 글자색"},
        {"rule": "contrast", "selector": ".config-save-state",
         "why": "대상 밖 기존 설정창 아래 상태 안내 글자색(밝은 테마)"},
        {"rule": "contrast", "selector": ".config-detail-heading p",
         "why": "대상 밖 기존 설정창 항목 설명 글자색(밝은 테마)"},
        {"rule": "contrast", "selector": '[data-testid="claude-central-pool-card"] button[aria-expanded] span',
         "why": "대상 밖 기존 중앙 풀 카드 머리 펼침 글리프의 대비"},
        {"rule": "contrast", "selector": '[data-testid="node-card"] button[aria-expanded] span',
         "why": "대상 밖 기존 노드 카드 머리 펼침 글리프의 대비"},
        {"rule": "contrast", "selector": '[data-testid="node-card"] .w-5.h-5.rounded-full',
         "why": "대상 밖 기존 노드 목록 아바타 글자색(밝은 테마)"},
        {"rule": "small-target", "selector": '[data-testid="node-panel-body"] button[aria-expanded]',
         "why": "대상 밖 기존 공용 NodeCardHeader 펼침 단추의 13x17px 누름 자리"},
        {"rule": "contrast", "selector": '[data-testid="automation-list-new-rule"]',
         "why": "대상 밖 기존 자동화 목록 새 규칙 단추의 밝은 테마 대비"},
        {"rule": "contrast", "selector": '.agent-save-summary [data-slot="badge"]',
         "why": "대상 밖 기존 공용 저장 막대 변경 배지의 밝은 테마 대비"},
        {"rule": "contrast", "selector": '[data-testid="agent-save-button"]',
         "why": "대상 밖 기존 공용 저장 막대 저장 단추의 밝은 테마 대비"},
        {"rule": "contrast", "selector": 'form.automation-sim-form button[type="submit"]',
         "why": "대상 밖 기존 자동화 시뮬레이션 실행 단추의 밝은 테마 대비"},
    )
    closed = tuple({"rule": rule, "selector": "#root, #root *", "why": "대상 밖 기존 결함: 설정창을 닫은 뒤 보이는 바탕 보드 화면"}
                   for rule in ("overlap", "contrast", "clipped-text", "row-mismatch"))
    refused = ({"rule": "console-error", "selector": "console", "why": "의도한 422 실패 응답의 브라우저 기록"},)

    def state(name, fn, widths=WIDTHS, allow=()):
        probe.state(name, fn, widths=widths, themes=THEMES, allow=shared + tuple(allow))

    state("node-tab", node_tab)
    state("automation-presets", automation_presets)
    state("automation-recovered-switch", automation_recovered_switch)
    state("automation-threshold-create", automation_threshold_create)
    state("automation-lowload-save", automation_lowload_save)
    state("automation-validation-422", automation_validation_422, allow=refused)
    state("automation-simulation", automation_simulation, [1440, 360])
    state("automation-advanced-open", automation_advanced_open, [1440, 360])
    state("op14-focus-tab", op14_focus_tab, [1440, 360], closed)
    state("narrow-extremes", narrow_extremes)
    state("op18-resize", op18_resize, [1440])
