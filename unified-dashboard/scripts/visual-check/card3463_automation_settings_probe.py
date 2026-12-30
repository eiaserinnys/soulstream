#!/usr/bin/env python3
"""카드 #3463 자동화 설정 UI 시각 검수: 전역 ConfigModal과 폴더 ProjectDialog."""
from __future__ import annotations

import atexit
import json
import sys
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "scripts" / "visual-check"))

from playwright.sync_api import expect  # noqa: E402

from settings_i18n import start_vite  # noqa: E402
from settings_toolbar_fakes import Fake  # noqa: E402

NO_SERVICE_WORKER = """Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: {
  addEventListener() {}, removeEventListener() {}, register: async () => ({ update: async () => {}, addEventListener() {} })
}});"""

FOLDER_ID = "components-folder"
NOW = "2026-12-18T09:12:00Z"

CATALOG = {
    "schemaVersion": 1,
    "events": [
        {"type": "card.status_entered", "lineage": "card"},
        {"type": "card.work_failed", "lineage": "card"},
        {"type": "card.attempt_succeeded", "lineage": "card"},
        {"type": "card.completed", "lineage": "card"},
        {"type": "card.cancelled", "lineage": "card"},
        {"type": "card.reopened", "lineage": "card"},
        {"type": "card.manual_reset", "lineage": "card"},
        {"type": "automation.run_suppressed", "lineage": "automation"},
    ],
    "facts": ["card.status", "card.work_failed", "card.linkedAs", "card.attempt", "card.priority"],
    "actions": [{"type": "create_linked_card", "terminal": False}, {"type": "notify", "terminal": True}],
    "roles": ["triage", "reviewer"],
    "presets": ["three-failures@1"],
    "capabilities": {
        "presetParameters": True,
        "revisions": True,
        "replay": True,
        "killSwitch": True,
        "folderBindings": True,
        "cardReset": True,
        "shadowMode": False,
        "requireApproval": False,
        "folderMaxHop": False,
    },
}

PRESET_DEFINITION = {
    "plane": "automation",
    "trigger": {"id": "failures", "type": "threshold", "event": "card.work_failed", "distinctBy": "terminationKey", "threshold": 3, "windowDays": 30},
    "when": {"fact": "card.linkedAs", "op": "in", "value": [None, "ci_fix"]},
    "then": [{"type": "create_linked_card", "terminal": False, "linkType": "escalation", "returnOn": ["done", "cancelled"], "assigneeBinding": "triage", "folder": "source"}],
    "cooldownSeconds": 3600,
    "maxPerDay": 10,
}

CUSTOM_DEFINITION = {
    "plane": "automation",
    "trigger": {"id": "failed", "type": "event", "event": "card.work_failed"},
    "when": {"fact": "card.linkedAs", "op": "in", "value": [None, "ci_fix"]},
    "then": [{"type": "create_linked_card", "terminal": False, "linkType": "escalation", "returnOn": ["done", "cancelled"], "assigneeBinding": "triage", "folder": "source"}],
    "cooldownSeconds": 1800,
    "maxPerDay": 5,
}

FOLDER_RULE_DEFINITION = {
    "plane": "automation",
    "trigger": {"id": "entered", "type": "event", "event": "card.status_entered"},
    "when": {"fact": "card.status", "op": "eq", "value": "review"},
    "then": [{"type": "notify", "terminal": True}],
    "cooldownSeconds": 300,
    "maxPerDay": 20,
}

CONDITION_DEFINITION = {
    "plane": "automation",
    "trigger": {"id": "failed", "type": "event", "event": "card.work_failed"},
    "when": {
        "and": [
            {"fact": "card.status", "op": "eq", "value": "review"},
            {"fact": "card.linkedAs", "op": "neq", "value": "ci_fix"},
            {"fact": "card.status", "op": "in", "value": ["review", "queued"]},
            {"not": {"fact": "card.status", "op": "eq", "value": "done"}},
        ]
    },
    "then": [{"type": "create_linked_card", "terminal": False, "linkType": "escalation", "returnOn": ["done", "cancelled"], "assigneeBinding": "triage", "folder": "source"}],
    "cooldownSeconds": 600,
    "maxPerDay": 8,
}


def revision(rule_id: str, number: int, definition: dict, status: str = "approved", created: str = NOW) -> dict:
    return {
        "revisionId": f"{rule_id}-rev-{number}",
        "ruleId": rule_id,
        "revisionNo": number,
        "baseRevisionId": f"{rule_id}-rev-{number - 1}" if number > 1 else None,
        "schemaVersion": 1,
        "status": status,
        "definition": definition,
        "executionBinding": {},
        "authoredByKind": "user",
        "authoredByUserId": "user-qa",
        "authoredBySessionId": None,
        "approvedByUserId": "user-qa",
        "approvedAt": created,
        "reason": None,
        "createdAt": created,
    }


def make_rule(rule_id: str, name: str, *, description: str = "", scope: str = "system", folder_id: str | None = None,
              inherit: bool = False, enabled: bool = True, preset: str | None = None, version: int = 4,
              health: str = "healthy", consecutive: int = 0, last_failed: dict | None = None,
              tripped_at: str | None = None, definition: dict | None = None) -> dict:
    body = definition or CUSTOM_DEFINITION
    return {
        "id": rule_id,
        "name": name,
        "description": description,
        "plane": "automation",
        "scopeKind": scope,
        "scopeTargetId": folder_id,
        "folderId": folder_id,
        "inheritToChildren": inherit,
        "ownerKind": "system" if scope == "system" else "user",
        "ownerId": None,
        "activeRevisionId": f"{rule_id}-rev-2",
        "presetId": preset,
        "presetVersion": 1 if preset else None,
        "presetMode": "managed" if preset else None,
        "enabled": enabled,
        "healthState": health,
        "consecutiveFailures": consecutive,
        "lastError": last_failed.get("error") if last_failed else None,
        "trippedAt": tripped_at,
        "archived": False,
        "archivedAt": None,
        "version": version,
        "createdByUserId": "user-qa",
        "createdAt": NOW,
        "updatedAt": NOW,
        "revision": revision(rule_id, 2, body),
        "lastFailedRun": last_failed,
    }


def make_revisions(rule: dict) -> list[dict]:
    rid = rule["id"]
    definition = rule["revision"]["definition"] if rule.get("revision") else CUSTOM_DEFINITION
    older = {**definition, "cooldownSeconds": 1800, "maxPerDay": 5}
    superseded = {**definition, "cooldownSeconds": 900}
    return [
        revision(rid, 3, superseded, "superseded", "2026-12-17T08:00:00Z"),
        revision(rid, 2, definition, "approved", "2026-12-18T09:00:00Z"),
        revision(rid, 1, older, "approved", "2026-12-10T08:00:00Z"),
    ]


def make_run(rule_id: str, run_id: str, state: str, *, created: str = NOW, suppress: str | None = None,
             error: str | None = None, card_id: str | None = None, attempts: int = 1, hop: int = 0,
             finished: str | None = NOW) -> dict:
    return {
        "runId": run_id,
        "ruleId": rule_id,
        "revisionId": f"{rule_id}-rev-2",
        "triggerId": "failures",
        "eventId": f"evt-{run_id}",
        "dedupeKey": f"dedupe-{run_id}",
        "folderId": FOLDER_ID,
        "cardId": card_id,
        "unitKey": "card",
        "subjectKind": "card",
        "subjectId": card_id or "card-1",
        "subjectKey": card_id or "card-1",
        "generation": "1",
        "state": state,
        "suppressReason": suppress,
        "error": error,
        "attempts": attempts,
        "executeAfter": None,
        "completedStepIndex": 0,
        "inputSnapshot": {},
        "resultRef": None,
        "replayOfRunId": None,
        "supersededByRunId": None,
        "executionPrincipal": {},
        "rootEventId": f"evt-root-{run_id}",
        "hop": hop,
        "ruleLineage": "automation-rule",
        "createdAt": created,
        "startedAt": created,
        "finishedAt": finished,
        "updatedAt": finished or created,
    }


class AutomationFake(Fake):
    def __init__(self, *, empty_folder: bool = False, global_stopped: bool = False, hold_catalog: bool = False,
                 fail_catalog: int = 0, validation_errors: list[dict] | None = None, replay_status: int = 202,
                 hold_runs: bool = False, hold_replay: bool = False, fail_runs: int = 0,
                 rules: list[dict] | None = None, global_first_rules: list[dict] | None = None):
        super().__init__(admin=True, user_prefs={"wallpaper": {"mode": "bokeh"}, "uploaded": False})
        base_rules = rules if rules is not None else self.default_rules(global_stopped)
        self.rules: dict[str, dict] = {rule["id"]: rule for rule in base_rules}
        self.order: list[str] = [rule["id"] for rule in base_rules]
        self.global_order: list[str] = [rule["id"] for rule in (global_first_rules or base_rules) if rule["scopeKind"] == "system"]
        self.empty_folder = empty_folder
        self.hold_catalog = hold_catalog
        self.fail_catalog = fail_catalog > 0
        self.validation_errors = list(validation_errors or [])
        self.replay_status = replay_status
        self.hold_runs = hold_runs
        self.hold_replay = hold_replay
        self.fail_runs = fail_runs > 0
        self.held_catalog: list = []
        self.held_runs: list = []
        self.held_replay: list = []
        self.requests: list[tuple[str, str]] = []
        self.kill = {"version": 3, "global": global_stopped, "folders": [], "folderEntries": {}}
        self.bindings = {"folderId": FOLDER_ID, "bindings": {"triage": None}, "version": 1}
        self.created_rules: list[dict] = []
        self.revisions = {rule["id"]: make_revisions(rule) for rule in base_rules}
        self.runs = self.default_runs()
        self.next_rule = 1

    @staticmethod
    def default_rules(global_stopped: bool = False) -> list[dict]:
        preset = make_rule(
            "rule-preset", "검토 요청 분류와 에스컬레이션", description="검토가 필요한 카드를 분류해 담당자에게 연결합니다.",
            preset="three-failures@1", definition=PRESET_DEFINITION, enabled=True, version=7,
        )
        folder = make_rule(
            "rule-folder", "검토 요청 알림", description="검토 상태로 들어온 카드를 담당자에게 알립니다.",
            scope="folder", folder_id=FOLDER_ID, inherit=True, definition=FOLDER_RULE_DEFINITION, enabled=False, version=2,
        )
        tripped = make_rule(
            "rule-tripped", "빌드 실패 반복 대응", description="같은 카드에서 빌드 실패가 반복되면 수정 카드를 만듭니다.",
            health="tripped", consecutive=5, version=9, tripped_at="2026-12-18T08:45:00Z",
            last_failed={
                "runId": "run-0199f0c7-5f4a-7c31-9b10-0000000000e1",
                "finishedAt": "2026-12-18T08:44:58Z",
                "error": "에이전트 응답 시간이 초과되었습니다. 노드 연결 상태와 모델 한도를 확인해 주세요.",
            },
        )
        long_name = "긴 이름을 가진 자동화 규칙: 연결되지 않은 실패 카드의 재시도와 에스컬레이션을 정리합니다 2026-12-18"
        long_rule = make_rule("rule-long", long_name, description="상세 설명 " * 14, definition=FOLDER_RULE_DEFINITION, version=12)
        return [preset, folder, tripped, long_rule]

    @staticmethod
    def default_runs() -> dict[str, dict[str, list[dict]]]:
        return {
            "rule-preset": {
                "page1": [
                    make_run("rule-preset", "run-0199f0c7-5f4a-7c31-9b10-000000000041", "suppressed",
                             suppress="같은 카드의 쿨다운 시간이 아직 지나지 않았습니다", attempts=0, hop=0),
                    make_run("rule-preset", "run-0199f0c7-5f4a-7c31-9b10-000000000042", "completed", attempts=2, hop=0),
                ],
                "page2": [
                    make_run("rule-preset", "run-0199f0c7-5f4a-7c31-9b10-000000000043", "failed",
                             error="에이전트가 실행을 거부했습니다.", card_id="card-0199f0c7-5f4a-7c31-9b10-123456789abc",
                             attempts=3, hop=1),
                ],
            },
            "rule-tripped": {
                "page1": [
                    make_run("rule-tripped", "run-0199f0c7-5f4a-7c31-9b10-0000000000e1", "failed",
                             error="에이전트 응답 시간이 초과되었습니다.", card_id="card-0199f0c7-5f4a-7c31-9b10-123456789abc",
                             attempts=3, hop=1),
                ],
                "page2": [],
            },
        }

    def kill_view(self, folder_id: str | None) -> dict:
        if not folder_id:
            return {
                "version": self.kill["version"],
                "global": self.kill["global"],
                "folders": list(self.kill["folders"]),
                "folderEntries": dict(self.kill["folderEntries"]),
            }
        entry = self.kill["folderEntries"].get(folder_id)
        stopped = self.kill["global"] or folder_id in self.kill["folders"] or (entry or {}).get("stopped") is True
        return {
            "version": self.kill["version"],
            "global": self.kill["global"],
            "folders": list(self.kill["folders"]),
            "folderEntries": dict(self.kill["folderEntries"]),
            "folderId": folder_id,
            "folderEntry": entry,
            "stopped": stopped,
        }

    def visible_rules(self, folder_id: str | None) -> list[dict]:
        ids = self.global_order + [rid for rid in self.order if rid not in self.global_order]
        if folder_id:
            if self.empty_folder:
                return []
            return [
                self.rules[rid] for rid in ids
                if self.rules[rid]["scopeKind"] == "system" or self.rules[rid]["folderId"] == folder_id
            ]
        return [self.rules[rid] for rid in ids if self.rules[rid]["scopeKind"] == "system"]

    def handle(self, route):
        request = route.request
        url = urlsplit(request.url)
        path = url.path
        method = request.method
        query = parse_qs(url.query)
        if path == "/api/agent-profiles":
            return route.fulfill(json={"profiles": [
                {"agent_id": "agent-triage", "name": "분류 담당"},
                {"agent_id": "agent-review", "name": "검토 담당"},
            ]})
        if path.startswith("/api/settings/automation"):
            self.requests.append((method, path))
            return self.automation(route, method, path, query)
        return super().handle(route)

    def automation(self, route, method: str, path: str, query: dict):
        tail = path[len("/api/settings/automation"):]
        body = route.request.post_data_json if route.request.post_data else None
        if tail == "/catalog" and method == "GET":
            if self.hold_catalog:
                self.held_catalog.append(route)
                return
            if self.fail_catalog:
                return route.fulfill(status=503, json={"detail": "자동화 카탈로그를 불러오지 못했습니다."})
            return route.fulfill(json=CATALOG)
        if tail == "/rules/validate" and method == "POST":
            if self.validation_errors:
                return route.fulfill(json={"valid": False, "errors": self.validation_errors})
            return route.fulfill(json={"valid": True, "errors": []})
        if tail == "/rules" and method == "GET":
            folder_id = query.get("folderId", [None])[0]
            return route.fulfill(json={"rules": self.visible_rules(folder_id)})
        if tail == "/rules" and method == "POST":
            self.created_rules.append(body or {})
            number = self.next_rule
            self.next_rule += 1
            rule_id = f"rule-created-{number}"
            definition = (body or {}).get("definition") or PRESET_DEFINITION
            rule = make_rule(
                rule_id, (body or {}).get("name", "새 규칙"), description=(body or {}).get("description", ""),
                scope=(body or {}).get("scopeKind", "system"), folder_id=(body or {}).get("folderId"),
                inherit=bool((body or {}).get("inheritToChildren")), enabled=bool((body or {}).get("enabled")),
                definition=definition, version=1,
            )
            rule["revision"]["revisionId"] = f"{rule_id}-rev-1"
            rule["revision"]["revisionNo"] = 1
            rule["activeRevisionId"] = f"{rule_id}-rev-1"
            self.rules[rule_id] = rule
            self.order.insert(0, rule_id)
            self.revisions[rule_id] = [revision(rule_id, 1, definition)]
            return route.fulfill(json={"rule": rule})
        parts = tail.split("/")
        if len(parts) >= 3 and parts[1] == "rules":
            rule_id = parts[2]
            rule = self.rules.get(rule_id)
            if rule is None:
                return route.fulfill(status=404, json={"detail": "규칙을 찾지 못했습니다."})
            rest = parts[3:]
            if rest == ["state"] and method == "POST":
                if (body or {}).get("resetHealth"):
                    rule.update(healthState="healthy", consecutiveFailures=0, lastFailedRun=None, trippedAt=None, lastError=None)
                    rule["version"] += 1
                if "enabled" in (body or {}):
                    rule["enabled"] = bool(body["enabled"])
                    rule["version"] += 1
                return route.fulfill(json={"rule": rule})
            if rest == ["revisions"] and method == "GET":
                return route.fulfill(json={"activeRevisionId": rule["activeRevisionId"], "revisions": self.revisions.get(rule_id, [])})
            if len(rest) == 3 and rest[0] == "revisions" and rest[2] == "activate" and method == "POST":
                rev_id = rest[1]
                found = next((item for item in self.revisions.get(rule_id, []) if item["revisionId"] == rev_id), None)
                if found is None:
                    return route.fulfill(status=404, json={"detail": "리비전을 찾지 못했습니다."})
                rule["activeRevisionId"] = rev_id
                rule["revision"] = found
                rule["version"] += 1
                for item in self.revisions[rule_id]:
                    if item["revisionId"] == rev_id:
                        item["status"] = "approved"
                return route.fulfill(json={"rule": rule})
            if rest == [] and method == "PUT":
                if body and "name" in body:
                    rule["name"] = body["name"]
                if body and "description" in body:
                    rule["description"] = body["description"]
                if body and "definition" in body:
                    rule["revision"] = revision(rule_id, rule["revision"]["revisionNo"] + 1, body["definition"])
                    rule["activeRevisionId"] = rule["revision"]["revisionId"]
                rule["version"] += 1
                return route.fulfill(json={"rule": rule})
            if rest == [] and method == "DELETE":
                rule["archived"] = True
                self.rules.pop(rule_id, None)
                return route.fulfill(json={"rule": rule})
        if tail == "/runs" and method == "GET":
            if self.hold_runs:
                self.held_runs.append(route)
                return
            if self.fail_runs:
                return route.fulfill(status=503, json={"detail": "실행 이력을 읽지 못했습니다."})
            rule_id = query.get("ruleId", [""])[0]
            state = query.get("state", ["all"])[0]
            cursor = query.get("cursor", [None])[0]
            pages = self.runs.get(rule_id, {"page1": [], "page2": []})
            if state and state != "all":
                rows = [row for row in pages["page1"] + pages["page2"] if row["state"] == state]
                return route.fulfill(json={"runs": rows, "nextCursor": None})
            if cursor == "cursor-2":
                return route.fulfill(json={"runs": pages["page2"], "nextCursor": None})
            next_cursor = "cursor-2" if pages["page2"] else None
            return route.fulfill(json={"runs": pages["page1"], "nextCursor": next_cursor})
        if tail.startswith("/runs/") and tail.endswith("/replay") and method == "POST":
            if self.hold_replay:
                self.held_replay.append(route)
                return
            if self.replay_status != 202:
                return route.fulfill(status=self.replay_status, json={"detail": "같은 계보의 실행은 다시 실행할 수 없습니다."})
            run_id = tail.split("/")[2]
            return route.fulfill(status=202, json={"runId": f"replay-{run_id[-4:]}", "replayOfRunId": run_id})
        if tail == "/kill-switch" and method == "GET":
            folder_id = query.get("folderId", [None])[0]
            return route.fulfill(json=self.kill_view(folder_id))
        if tail == "/kill-switch" and method == "PUT":
            payload = body or {}
            self.kill["version"] = int(payload.get("expectedVersion", self.kill["version"])) + 1
            stopped = bool(payload.get("stopped"))
            folder_id = payload.get("folderId")
            if folder_id:
                entry = {"stopped": stopped, "updatedBy": "qa@example.test", "updatedAt": NOW}
                if payload.get("reason"):
                    entry["reason"] = payload["reason"]
                self.kill["folderEntries"][folder_id] = entry
                if stopped and folder_id not in self.kill["folders"]:
                    self.kill["folders"].append(folder_id)
                if not stopped and folder_id in self.kill["folders"]:
                    self.kill["folders"].remove(folder_id)
            else:
                self.kill["global"] = stopped
            return route.fulfill(json=self.kill_view(folder_id))
        if tail.startswith("/folders/") and tail.endswith("/bindings"):
            folder_id = tail.split("/")[2]
            if method == "PUT":
                payload = body or {}
                triage = (payload.get("bindings") or {}).get("triage")
                self.bindings = {
                    "folderId": folder_id,
                    "bindings": {"triage": triage},
                    "version": int(payload.get("expectedVersion", self.bindings["version"])) + 1,
                }
            return route.fulfill(json=self.bindings)
        return route.fulfill(status=404, json={"detail": f"알 수 없는 경로 {method} {path}"})


def prepare(page, ctx, fake: AutomationFake):
    page.route("**/api/**", fake.handle)
    page.route("**/cogito/**", fake.handle)
    theme = "dark" if ctx["theme"] == "dark" else "solarized-light"
    page.add_init_script("localStorage.setItem('soul-language', 'ko'); localStorage.setItem('ls.webglGlass', '0');")
    page.add_init_script(f"localStorage.setItem('soul-dashboard-theme', '{theme}');")
    page.add_init_script("""(() => {
        const apply = () => {
            const html = document.documentElement;
            if (!html) return;
            html.setAttribute('data-design', 'index');
            html.setAttribute('data-look', 'obsidian');
        };
        if (document.documentElement) apply();
        else document.addEventListener('DOMContentLoaded', apply, {once: true});
    })();""")
    page.add_init_script(NO_SERVICE_WORKER)


def assert_skin(page, ctx):
    if ctx["theme"] == "dark":
        page.wait_for_function("""() => {
            const html = document.documentElement;
            return html.dataset.design === 'index' && html.dataset.look === 'obsidian'
                && html.classList.contains('dark') && !html.hasAttribute('data-solarized-light');
        }""")
    else:
        page.wait_for_function("""() => {
            const html = document.documentElement;
            return html.dataset.design === 'index' && html.dataset.look === 'obsidian'
                && !html.classList.contains('dark') && html.hasAttribute('data-solarized-light');
        }""")


def open_global(page, ctx, fake: AutomationFake):
    prepare(page, ctx, fake)
    page.goto(f"{ctx['base_url']}/dialogues?sample=settings", wait_until="domcontentloaded")
    dialog = page.locator('[data-slot="dialog-popup"].config-dialog')
    expect(dialog).to_be_visible(timeout=30000)
    dialog.get_by_test_id("config-category-nav").get_by_role("button", name="자동화", exact=True).click()
    workspace = dialog.get_by_test_id("automation-workspace")
    expect(workspace).to_be_visible(timeout=15000)
    assert_skin(page, ctx)
    return dialog, workspace


def open_folder(page, ctx, fake: AutomationFake):
    prepare(page, ctx, fake)
    page.goto(f"{ctx['base_url']}/dialogues?sample=project-edit", wait_until="domcontentloaded")
    dialog = page.locator('[data-slot="dialog-popup"].v3-folder-settings')
    expect(dialog).to_be_visible(timeout=30000)
    dialog.get_by_role("tab", name="자동화", exact=True).click()
    workspace = dialog.get_by_test_id("automation-workspace")
    expect(workspace).to_be_visible(timeout=15000)
    assert_skin(page, ctx)
    return dialog, workspace


def assert_rule_tabs_one_row(workspace):
    tabs = workspace.locator(".automation-rule-tabs [role=tab]")
    if tabs.count() == 0:
        return
    assert tabs.count() == 3, tabs.count()
    boxes = tabs.evaluate_all("""els => els.map(el => {
        const r = el.getBoundingClientRect();
        return {top: r.top, height: r.height, left: r.left, right: r.right, width: r.width};
    })""")
    if boxes[0]["width"] <= 0 or boxes[0]["height"] <= 0:
        return
    assert all(abs(box["top"] - boxes[0]["top"]) <= 1 for box in boxes), boxes
    assert all(abs(box["height"] - boxes[0]["height"]) <= 1 for box in boxes), boxes
    assert all(abs(box["width"] - boxes[0]["width"]) <= 1.5 for box in boxes), boxes
    bar = workspace.locator(".automation-rule-tabs .v3-folder-picker-tabs").bounding_box()
    assert bar is not None
    assert abs(min(box["left"] for box in boxes) - bar["x"]) <= 1, (boxes, bar)
    assert abs(max(box["right"] for box in boxes) - (bar["x"] + bar["width"])) <= 1, (boxes, bar)


def ready(workspace):
    expect(workspace.get_by_test_id("automation-kill-switch")).to_be_visible(timeout=15000)
    assert_rule_tabs_one_row(workspace)


def assert_no_small_text(page, workspace):
    sizes = workspace.evaluate("""root => {
        const bad = [];
        for (const el of root.querySelectorAll('*')) {
            const style = getComputedStyle(el);
            if (style.display === 'none' || style.visibility === 'hidden') continue;
            const box = el.getBoundingClientRect();
            if (box.width <= 0 || box.height <= 0) continue;
            const own = [...el.childNodes].some(node => node.nodeType === 3 && node.textContent.trim().length > 0);
            if (!own) continue;
            const size = parseFloat(style.fontSize);
            if (size < 13) bad.push({tag: el.tagName, cls: String(el.className).slice(0, 60), size, text: el.textContent.trim().slice(0, 30)});
        }
        return bad;
    }""")
    assert not sizes, f"13px 미만 글자: {sizes[:8]}"


def assert_no_overflow(page, workspace):
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    wide = workspace.evaluate("el => el.scrollWidth - el.clientWidth")
    assert wide <= 1, f"작업 영역 가로 넘침 {wide}px"


def mobile_inputs(page, workspace):
    sizes = workspace.evaluate("""root => [...root.querySelectorAll('input:not([type=checkbox]):not([type=radio]), textarea, select, [role=combobox]')]
        .filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; })
        .map(el => ({tag: el.tagName, size: parseFloat(getComputedStyle(el).fontSize), label: el.getAttribute('aria-label') || el.id}))""")
    small = [item for item in sizes if item["size"] < 16]
    assert not small, f"모바일 입력 16px 미만: {small}"


def choose_option(page, trigger, label: str):
    trigger.click()
    page.get_by_role("option", name=label, exact=True).click()


def global_overview(page, ctx):
    fake = AutomationFake()
    dialog, workspace = open_global(page, ctx, fake)
    ready(workspace)
    assert workspace.get_attribute("data-mode") == "global"
    narrow = workspace.evaluate("el => el.getBoundingClientRect().width < 640")
    back_display = workspace.get_by_test_id("automation-back").evaluate("el => getComputedStyle(el).display")
    assert (back_display != "none") == narrow, (narrow, back_display)
    assert "정상" not in workspace.inner_text()
    assert workspace.locator(".lucide-sparkles").count() == 0
    assert workspace.locator('[style*="z-index"], [style*="zIndex"]').count() == 0
    assert_no_small_text(page, workspace)
    assert_no_overflow(page, workspace)
    return dialog


def global_mobile(page, ctx):
    fake = AutomationFake()
    dialog, workspace = open_global(page, ctx, fake)
    ready(workspace)
    if ctx["width"] <= 480:
        back = workspace.get_by_test_id("automation-back")
        assert back.evaluate("el => getComputedStyle(el).display") != "none", "모바일에서 목록으로 돌아가기 불가"
        back.click()
        assert workspace.get_attribute("data-detail-open") == "false"
        expect(workspace.locator(".automation-list-rows")).to_be_visible()
        workspace.locator(".automation-list-rows button").filter(has_text="검토 요청 분류와 에스컬레이션").first.click()
        expect(workspace.get_by_test_id("automation-back")).to_be_visible()
        assert workspace.get_attribute("data-detail-open") == "true"
    assert_no_small_text(page, workspace)
    assert_no_overflow(page, workspace)
    return dialog


def global_keyboard(page, ctx):
    fake = AutomationFake()
    dialog, workspace = open_global(page, ctx, fake)
    ready(workspace)
    trigger = workspace.get_by_role("combobox", name="범위 필터", exact=True)
    trigger.focus()
    page.keyboard.press("ArrowDown")
    popup = page.locator('[data-slot="select-popup"]')
    expect(popup).to_be_visible()
    page.keyboard.press("Escape")
    page.wait_for_timeout(250)
    still_open = popup.evaluate("""el => {
        if (!el.getClientRects().length) return false;
        const s = getComputedStyle(el);
        return s.display !== "none" && s.visibility !== "hidden" && Number(s.opacity) > 0;
    }""")
    assert not still_open, popup.evaluate("el => el.outerHTML.slice(0, 240)")
    assert trigger.evaluate("el => el === document.activeElement"), page.evaluate("document.activeElement?.outerHTML?.slice(0, 160)")
    page.keyboard.press("Tab")
    assert page.evaluate("document.querySelector('.config-dialog')?.contains(document.activeElement)")
    return dialog


def global_resize(page, ctx):
    fake = AutomationFake()
    dialog, workspace = open_global(page, ctx, fake)
    ready(workspace)
    original = page.viewport_size
    search = workspace.locator('input[aria-label="규칙 검색"]')
    search.fill("검토")
    assert workspace.get_attribute("data-detail-open") == "true"
    page.set_viewport_size({"width": 768, "height": original["height"]})
    narrow = workspace.evaluate("el => el.getBoundingClientRect().width < 640")
    back_display = workspace.get_by_test_id("automation-back").evaluate("el => getComputedStyle(el).display")
    assert (back_display != "none") == narrow
    assert search.evaluate("el => el.value") == "검토"
    page.set_viewport_size(original)
    narrow_back = workspace.evaluate("el => el.getBoundingClientRect().width < 640")
    back_display_back = workspace.get_by_test_id("automation-back").evaluate("el => getComputedStyle(el).display")
    assert (back_display_back != "none") == narrow_back
    expect(search).to_be_visible()
    assert search.input_value() == "검토"
    assert workspace.get_attribute("data-detail-open") == "true"
    search.fill("")
    return dialog


def global_loading(page, ctx):
    fake = AutomationFake(hold_catalog=True)
    dialog, workspace = open_global(page, ctx, fake)
    loading = workspace.get_by_test_id("automation-loading")
    expect(loading).to_be_visible()
    expect(loading.locator(".automation-skeleton-bar")).to_have_count(4)
    return dialog


def global_load_error(page, ctx):
    fake = AutomationFake(fail_catalog=1)
    dialog, workspace = open_global(page, ctx, fake)
    expect(workspace.get_by_test_id("automation-load-error")).to_be_visible(timeout=15000)
    expect(workspace.get_by_test_id("automation-load-error")).to_contain_text("다시 시도")
    assert_no_overflow(page, workspace)
    return dialog


def global_load_retry(page, ctx):
    fake = AutomationFake(fail_catalog=1)
    dialog, workspace = open_global(page, ctx, fake)
    error = workspace.get_by_test_id("automation-load-error")
    expect(error).to_be_visible(timeout=15000)
    fake.fail_catalog = False
    error.get_by_role("button", name="다시 시도", exact=True).click()
    ready(workspace)
    expect(workspace.get_by_test_id("automation-load-error")).to_have_count(0)
    assert_no_overflow(page, workspace)
    return dialog


def global_edit_422(page, ctx):
    fake = AutomationFake(validation_errors=[{"path": "definition.cooldownSeconds", "message": "쿨다운은 0 이상의 정수여야 합니다."}])
    dialog, workspace = open_global(page, ctx, fake)
    ready(workspace)
    form = workspace.locator("form.automation-editor")
    expect(form).to_be_visible()
    form.get_by_role("button", name="저장", exact=True).click()
    errors = workspace.get_by_test_id("automation-form-errors")
    expect(errors).to_be_visible()
    advanced = workspace.get_by_test_id("automation-advanced")
    expect(advanced).to_have_attribute("open", "")
    focused = page.evaluate("document.activeElement?.getAttribute('data-field-path')")
    assert focused == "definition.cooldownSeconds", focused
    assert_no_small_text(page, workspace)
    assert_no_overflow(page, workspace)
    return dialog


def global_tripped_health(page, ctx):
    rules = AutomationFake.default_rules()
    fake = AutomationFake(rules=rules, global_first_rules=[rules[2], rules[0], rules[1]])
    dialog, workspace = open_global(page, ctx, fake)
    ready(workspace)
    health = workspace.get_by_test_id("automation-health")
    expect(health).to_be_visible()
    expect(health).to_contain_text("연속 실패 5회")
    expect(health).to_contain_text("run-0199f0c7-5f4a-7c31-9b10-0000000000e1")
    expect(health).to_contain_text("에이전트 응답 시간이 초과되었습니다.")
    expect(health.get_by_role("button", name="서킷 리셋", exact=True)).to_be_visible()
    assert_no_small_text(page, workspace)
    assert_no_overflow(page, workspace)
    return dialog


def global_editor_conditions(page, ctx):
    rule = make_rule("rule-conditions", "조건 그룹 편집", description="여러 조건과 그룹을 조합합니다.",
                     definition=CONDITION_DEFINITION, version=3)
    fake = AutomationFake(rules=[rule], global_first_rules=[rule])
    dialog, workspace = open_global(page, ctx, fake)
    ready(workspace)
    form = workspace.locator("form.automation-editor")
    expect(form).to_be_visible()
    conditions = form.locator('section[data-field-path="definition.when"]')
    expect(conditions).to_be_visible()
    assert conditions.locator('[data-group-kind="and"]').count() == 1
    assert conditions.locator('[data-group-kind="not"]').count() == 1
    root = conditions.locator('.automation-predicate-group[data-group-kind="and"]').first
    root.get_by_role("button", name="그룹 추가", exact=True).click()
    nested_or = conditions.locator('.automation-predicate-group[data-group-kind="or"]').first
    expect(nested_or).to_be_visible()
    choose_option(page, nested_or.get_by_role("combobox", name="비교", exact=True), "목록에 없음")
    nested_or.locator('input[aria-label="값"]').fill("ci_fix, review")
    preview = workspace.get_by_test_id("automation-json-preview")
    expect(preview).to_contain_text('"op": "not_in"')
    expect(preview).to_contain_text('"ci_fix"')
    text = conditions.inner_text()
    for label in ["모두 일치", "하나라도 일치", "일치하지 않음", "같음", "다름", "목록에 포함", "목록에 없음"]:
        assert label in text, (label, text)
    assert "automation.editor." not in workspace.inner_text()
    assert_rule_tabs_one_row(workspace)
    assert_no_small_text(page, workspace)
    assert_no_overflow(page, workspace)
    return dialog


def global_tripped_revisions(page, ctx):
    rules = AutomationFake.default_rules()
    fake = AutomationFake(rules=rules, global_first_rules=[rules[2], rules[0], rules[1]])
    dialog, workspace = open_global(page, ctx, fake)
    ready(workspace)
    health = workspace.get_by_test_id("automation-health")
    expect(health).to_be_visible()
    expect(health).to_contain_text("연속 실패 5회")
    health.get_by_role("button", name="서킷 리셋", exact=True).click()
    expect(workspace.get_by_test_id("automation-health")).to_have_count(0, timeout=10000)
    workspace.get_by_role("tab", name="리비전", exact=True).click()
    revisions = workspace.get_by_test_id("automation-revisions")
    expect(revisions).to_be_visible()
    row = revisions.locator('[data-testid="automation-revision-row"][data-revision-id="rule-tripped-rev-1"]')
    expect(row).to_be_visible()
    row.get_by_role("button", name="복원", exact=True).click()
    expect(row.get_by_text("현재 활성")).to_be_visible(timeout=10000)
    assert fake.rules["rule-tripped"]["activeRevisionId"] == "rule-tripped-rev-1"
    assert_no_small_text(page, workspace)
    assert_no_overflow(page, workspace)
    return dialog


def open_runs(page, ctx, fake: AutomationFake):
    dialog, workspace = open_global(page, ctx, fake)
    ready(workspace)
    workspace.get_by_role("tab", name="실행 이력", exact=True).click()
    return dialog, workspace


def global_runs(page, ctx):
    fake = AutomationFake()
    dialog, workspace = open_runs(page, ctx, fake)
    runs = workspace.get_by_test_id("automation-runs")
    expect(runs).to_be_visible()
    expect(workspace.get_by_test_id("automation-run-row")).to_have_count(2, timeout=10000)
    runs.get_by_role("button", name="더 불러오기", exact=True).click()
    expect(workspace.get_by_test_id("automation-run-row")).to_have_count(3, timeout=10000)
    suppressed = workspace.locator('[data-testid="automation-run-row"][data-run-id="run-0199f0c7-5f4a-7c31-9b10-000000000041"]')
    suppressed.get_by_role("button", name="자세히", exact=True).click()
    details = suppressed.get_by_test_id("automation-run-details")
    expect(details).to_be_visible()
    expect(details).to_contain_text("억제 사유: 같은 카드의 쿨다운 시간이 아직 지나지 않았습니다")
    suppressed.get_by_role("button", name="리플레이", exact=True).click()
    expect(workspace.get_by_test_id("automation-replay-notice")).to_be_visible(timeout=10000)
    choose_option(page, runs.get_by_role("combobox", name="실행 상태 필터"), "억제됨")
    expect(workspace.get_by_test_id("automation-run-row")).to_have_count(1, timeout=10000)
    assert_no_small_text(page, workspace)
    assert_no_overflow(page, workspace)
    return dialog


def global_runs_403(page, ctx):
    fake = AutomationFake(replay_status=403)
    dialog, workspace = open_runs(page, ctx, fake)
    runs = workspace.get_by_test_id("automation-runs")
    expect(runs).to_be_visible()
    row = workspace.locator('[data-testid="automation-run-row"]').first
    expect(row).to_be_visible(timeout=10000)
    row.get_by_role("button", name="리플레이", exact=True).click()
    error = workspace.get_by_test_id("automation-replay-error")
    expect(error).to_be_visible(timeout=10000)
    expect(error).to_contain_text("같은 계보의 실행은 다시 실행할 수 없습니다.")
    return dialog


def global_runs_error_retry(page, ctx):
    fake = AutomationFake(fail_runs=1)
    dialog, workspace = open_runs(page, ctx, fake)
    expect(workspace.get_by_text("실행 이력을 불러오지 못했습니다.")).to_be_visible(timeout=15000)
    fake.fail_runs = False
    workspace.get_by_role("button", name="다시 시도", exact=True).click()
    expect(workspace.get_by_test_id("automation-run-row")).to_have_count(2, timeout=10000)
    return dialog


def global_runs_loading(page, ctx):
    fake = AutomationFake(hold_runs=True)
    dialog, workspace = open_runs(page, ctx, fake)
    loading = workspace.get_by_test_id("automation-runs-loading")
    expect(loading).to_be_visible(timeout=10000)
    expect(loading.locator(".automation-skeleton-bar")).to_have_count(3)
    return dialog


def global_runs_replay_loading(page, ctx):
    fake = AutomationFake(hold_replay=True)
    dialog, workspace = open_runs(page, ctx, fake)
    row = workspace.get_by_test_id("automation-run-row").first
    expect(row).to_be_visible(timeout=10000)
    row.get_by_role("button", name="리플레이", exact=True).click()
    expect(row.get_by_role("button", name="예약 중…", exact=True)).to_be_visible()
    return dialog


def folder_empty_cta(page, ctx):
    fake = AutomationFake(empty_folder=True)
    dialog, workspace = open_folder(page, ctx, fake)
    ready(workspace)
    empty = workspace.get_by_test_id("automation-empty")
    expect(empty).to_be_visible()
    expect(empty).to_contain_text("3회 실패 시 에스컬레이션 카드를 만드는 기본 규칙으로 시작할 수 있습니다.")
    expect(empty.get_by_role("button", name="3회 실패 규칙으로 시작", exact=True)).to_be_visible()
    assert not fake.created_rules
    assert not any(method == "POST" and path.endswith("/rules") for method, path in fake.requests)
    assert_no_small_text(page, workspace)
    assert_no_overflow(page, workspace)
    return dialog


def folder_empty_preset_422(page, ctx):
    fake = AutomationFake(empty_folder=True, validation_errors=[{"path": "definition.cooldownSeconds", "message": "쿨다운은 0 이상의 정수여야 합니다."}])
    dialog, workspace = open_folder(page, ctx, fake)
    ready(workspace)
    empty = workspace.get_by_test_id("automation-empty")
    expect(empty).to_be_visible()
    empty.get_by_role("button", name="3회 실패 규칙으로 시작", exact=True).click()
    preview = workspace.get_by_test_id("automation-json-preview")
    expect(preview).to_be_visible()
    expect(preview).to_contain_text('"threshold": 3')
    workspace.locator("form.automation-editor").get_by_role("button", name="만들기", exact=True).click()
    expect(workspace.get_by_test_id("automation-form-errors")).to_be_visible()
    expect(workspace.get_by_test_id("automation-advanced")).to_have_attribute("open", "")
    assert page.evaluate("document.activeElement?.getAttribute('data-field-path')") == "definition.cooldownSeconds"
    assert_no_small_text(page, workspace)
    assert_no_overflow(page, workspace)
    return dialog


def folder_empty_preset_saved(page, ctx):
    fake = AutomationFake(empty_folder=True)
    dialog, workspace = open_folder(page, ctx, fake)
    ready(workspace)
    workspace.get_by_test_id("automation-empty").get_by_role("button", name="3회 실패 규칙으로 시작", exact=True).click()
    preview = workspace.get_by_test_id("automation-json-preview")
    expect(preview).to_be_visible()
    workspace.locator("form.automation-editor").get_by_role("button", name="만들기", exact=True).click()
    expect(workspace.get_by_test_id("automation-form-errors")).to_have_count(0, timeout=10000)
    expect(workspace.locator(".automation-rule-heading h3")).to_contain_text("3회 실패 시 에스컬레이션", timeout=10000)
    assert len(fake.created_rules) == 1
    assert fake.created_rules[0].get("preset") == "three-failures@1", fake.created_rules[0]
    assert_no_small_text(page, workspace)
    assert_no_overflow(page, workspace)
    return dialog


def folder_kill_confirm(page, ctx):
    fake = AutomationFake()
    dialog, workspace = open_folder(page, ctx, fake)
    ready(workspace)
    workspace.get_by_role("switch", name="이 폴더 자동화 중지", exact=True).click()
    confirm = workspace.get_by_test_id("automation-kill-confirm")
    expect(confirm).to_be_visible()
    confirm.get_by_role("textbox", name="정지 사유").fill("노드 점검 때문에 잠시 멈춥니다.")
    assert page.evaluate("document.activeElement?.id") == "automation-kill-reason"
    assert_no_small_text(page, workspace)
    assert_no_overflow(page, workspace)
    return workspace


def folder_kill_switch(page, ctx):
    fake = AutomationFake()
    dialog, workspace = open_folder(page, ctx, fake)
    ready(workspace)
    workspace.get_by_role("switch", name="이 폴더 자동화 중지", exact=True).click()
    confirm = workspace.get_by_test_id("automation-kill-confirm")
    expect(confirm).to_be_visible()
    confirm.get_by_role("textbox", name="정지 사유").fill("노드 점검 때문에 잠시 멈춥니다.")
    confirm.get_by_role("button", name="정지", exact=True).click()
    section = workspace.get_by_test_id("automation-kill-switch")
    expect(section).to_have_attribute("data-stopped", "true", timeout=10000)
    expect(section.get_by_text("자동화 실행이 정지되어 있습니다.")).to_be_visible()
    meta = workspace.get_by_test_id("automation-kill-meta")
    expect(meta).to_be_visible()
    expect(meta).to_contain_text("qa@example.test")
    expect(meta).to_contain_text("노드 점검 때문에 잠시 멈춥니다.")
    assert_no_small_text(page, workspace)
    assert_no_overflow(page, workspace)
    return workspace


def folder_global_stopped(page, ctx):
    fake = AutomationFake(global_stopped=True)
    dialog, workspace = open_folder(page, ctx, fake)
    ready(workspace)
    section = workspace.get_by_test_id("automation-kill-switch")
    switch = section.get_by_role("switch", name="이 폴더 자동화 중지", exact=True)
    expect(switch).to_have_attribute("aria-disabled", "true")
    expect(section).to_contain_text("전체 비상 정지가 켜져 있습니다.")
    assert_no_overflow(page, workspace)
    return workspace


def folder_bindings(page, ctx):
    fake = AutomationFake()
    dialog, workspace = open_folder(page, ctx, fake)
    ready(workspace)
    bindings = workspace.get_by_test_id("automation-bindings")
    bindings.scroll_into_view_if_needed()
    expect(bindings).to_be_visible()
    choose_option(page, bindings.get_by_role("combobox", name="분류 에이전트"), "분류 담당")
    bindings.get_by_role("button", name="바인딩 저장", exact=True).click()
    expect(bindings.get_by_text("바인딩을 저장했습니다.")).to_be_visible(timeout=10000)
    expect(bindings.get_by_test_id("automation-bindings-version")).to_contain_text("2")
    assert fake.bindings["bindings"]["triage"] == "agent-triage"
    assert_no_small_text(page, workspace)
    assert_no_overflow(page, workspace)
    return bindings


def folder_narrow_back(page, ctx):
    fake = AutomationFake()
    dialog, workspace = open_folder(page, ctx, fake)
    ready(workspace)
    back = workspace.get_by_test_id("automation-back")
    expect(back).to_be_visible()
    expect(workspace.locator(".automation-list-rows")).to_be_hidden()
    back.click()
    expect(workspace.locator(".automation-list-rows")).to_be_visible()
    expect(back).to_be_hidden()
    assert workspace.get_attribute("data-detail-open") == "false"
    assert_no_small_text(page, workspace)
    assert_no_overflow(page, workspace)
    return workspace


def folder_mobile(page, ctx):
    fake = AutomationFake()
    dialog, workspace = open_folder(page, ctx, fake)
    ready(workspace)
    mobile_inputs(page, workspace)
    assert_no_small_text(page, workspace)
    assert_no_overflow(page, workspace)
    return dialog


SHELL_ALLOW = (
    {"rule": "contrast", "selector": ".config-detail-heading p", "why": "대상 밖 기존 결함: 설정 창 공용 설명 글의 대비(4.24:1)"},
    {"rule": "contrast", "selector": ".config-category-nav h3, .config-category-nav button span", "why": "대상 밖 기존 결함: 설정 창 공용 목차 흐린 글색(4.24:1)"},
    {"rule": "contrast", "selector": ".config-footer *", "why": "대상 밖 기존 결함: 설정 창 공용 바닥 줄 글의 대비(4.24:1)"},
    {"rule": "pill-shape", "selector": ".config-category-item", "why": "대상 밖 기존 결함: ConfigModal 공용 목차 단추의 둥근 사각형 모양"},
)
BUTTON_ALLOW = (
    {"rule": "contrast", "selector": '[data-testid="automation-workspace"] button[data-slot="button"][class*="from-accent-blue"]',
     "why": "대상 밖 기존 결함: 공용 Button 기본 변형(파란 바탕 흰 글)의 대비"},
)
BASE_ALLOW = SHELL_ALLOW + BUTTON_ALLOW
CONSOLE_ALLOW = (
    {"rule": "console-error", "selector": "console",
     "why": "실패 장면을 만들려고 일부러 돌려준 503·403 응답의 브라우저 자원 오류"},
)
def scenario(probe):
    probe.use_button_shape("square")
    process, base = start_vite()
    atexit.register(lambda: (process.terminate(), process.wait(timeout=20)))
    probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce", service_workers="block")
    probe.state("global-overview", global_overview, widths=[1440], themes=["light", "dark"], allow=BASE_ALLOW, reuse_key=None)
    probe.state("global-overview-768", global_overview, widths=[768], themes=["dark"], allow=BASE_ALLOW, reuse_key=None)
    probe.state("global-mobile", global_mobile, widths=[390], themes=["light", "dark"], allow=BASE_ALLOW, reuse_key=None)
    probe.state("global-keyboard", global_keyboard, widths=[1440], themes=["dark"], allow=BASE_ALLOW, reuse_key=None)
    probe.state("global-resize", global_resize, widths=[1440], themes=["dark"], allow=BASE_ALLOW, reuse_key=None)
    probe.state("global-loading", global_loading, widths=[1440], themes=["dark"], allow=BASE_ALLOW, reuse_key=None)
    probe.state("global-load-error", global_load_error, widths=[1440], themes=["dark"], allow=BASE_ALLOW + CONSOLE_ALLOW, reuse_key=None)
    probe.state("global-load-retry", global_load_retry, widths=[1440], themes=["dark"], allow=BASE_ALLOW + CONSOLE_ALLOW, reuse_key=None)
    probe.state("global-edit-422", global_edit_422, widths=[1440], themes=["light", "dark"], allow=BASE_ALLOW, reuse_key=None)
    probe.state("global-tripped-health", global_tripped_health, widths=[1440], themes=["light", "dark"], allow=BASE_ALLOW, reuse_key=None)
    probe.state("global-tripped-revisions", global_tripped_revisions, widths=[1440, 768], themes=["dark"], allow=BASE_ALLOW, reuse_key=None)
    probe.state("global-editor-conditions", global_editor_conditions, widths=[1440], themes=["light", "dark"], allow=BASE_ALLOW, reuse_key=None)
    probe.state("global-runs", global_runs, widths=[1440], themes=["light", "dark"], allow=BASE_ALLOW, reuse_key=None)
    probe.state("global-runs-768", global_runs, widths=[768], themes=["dark"], allow=BASE_ALLOW, reuse_key=None)
    probe.state("global-runs-mobile", global_runs, widths=[390], themes=["light", "dark"], allow=BASE_ALLOW, reuse_key=None)
    probe.state("global-runs-403", global_runs_403, widths=[1440], themes=["dark"], allow=BASE_ALLOW + CONSOLE_ALLOW, reuse_key=None)
    probe.state("global-runs-error-retry", global_runs_error_retry, widths=[1440], themes=["dark"], allow=BASE_ALLOW + CONSOLE_ALLOW, reuse_key=None)
    probe.state("global-runs-loading", global_runs_loading, widths=[1440], themes=["dark"], allow=BASE_ALLOW, reuse_key=None)
    probe.state("global-runs-replay-loading", global_runs_replay_loading, widths=[1440], themes=["dark"], allow=BASE_ALLOW, reuse_key=None)
    probe.state("folder-kill-confirm", folder_kill_confirm, widths=[640], themes=["dark"], allow=BASE_ALLOW, reuse_key=None)
    probe.state("folder-kill-switch", folder_kill_switch, widths=[640], themes=["light", "dark"], allow=BASE_ALLOW, reuse_key=None)
    probe.state("folder-kill-switch-wide", folder_kill_switch, widths=[1440], themes=["dark"], allow=BASE_ALLOW, reuse_key=None)
    probe.state("folder-global-stopped", folder_global_stopped, widths=[640], themes=["dark"], allow=BASE_ALLOW, reuse_key=None)
    probe.state("folder-empty-cta", folder_empty_cta, widths=[1440], themes=["dark"], allow=BASE_ALLOW, reuse_key=None)
    probe.state("folder-empty-preset-422", folder_empty_preset_422, widths=[640], themes=["dark"], allow=BASE_ALLOW, reuse_key=None)
    probe.state("folder-empty-preset-saved", folder_empty_preset_saved, widths=[1440], themes=["dark"], allow=BASE_ALLOW, reuse_key=None)
    probe.state("folder-bindings", folder_bindings, widths=[1440, 640], themes=["dark"], allow=BASE_ALLOW, reuse_key=None)
    probe.state("folder-narrow-back", folder_narrow_back, widths=[640], themes=["light", "dark"], allow=BASE_ALLOW, reuse_key=None)
    probe.state("folder-narrow-wide", folder_narrow_back, widths=[768], themes=["dark"], allow=BASE_ALLOW, reuse_key=None)
    probe.state("folder-mobile", folder_mobile, widths=[390], themes=["light", "dark"], allow=BASE_ALLOW, reuse_key=None)
