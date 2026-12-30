"""카드 #3465 자동화 Phase 2 설정 UI 시각 검수: 전역 ConfigModal과 폴더 ProjectDialog."""
from __future__ import annotations
import atexit, re, sys
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
ROOT = Path(__file__).resolve().parents[3]
sys.path[:0] = [str(ROOT / "scripts" / "visual-check"), str(Path(__file__).parent)]
from playwright.sync_api import expect
import card3463_automation_settings_probe as c
from settings_i18n import start_vite
DENY_ACTION = {"type": "deny", "terminal": False, "guidance": "검토가 필요해 차단합니다."}
P2_CATALOG = {**c.CATALOG, "actions": [{"type": "create_linked_card", "terminal": False}, {"type": "deny", "terminal": False},
    {"type": "reassign_card", "terminal": False}, {"type": "ask_question", "terminal": False}],
    "processStages": ["failure_response", "review", "publish", "closing", "recurring_report", "session_assignment", "deploy"],
    "planes": ["guard", "automation"], "capabilities": {**c.CATALOG["capabilities"], "shadowMode": True, "requireApproval": True,
    "folderMaxHop": True, "guardPlane": True, "processView": True, "simulation": True, "publishGate": True, "recurringFacade": True}}
PATCH_MARK = 'if (path === "/api/config/settings") {'
PATCH_JS = r'if (/^\/api\/folders\/[^/]+\/card-rules$/.test(path)) { value = {"settings":{"cardRules":{"version":1,"ruleSet":"independent-review@1"}},"version":3,"presetIds":["independent-review@1"]}; } else if (path === "/api/config/settings") {'
P2_MARK_JS = """(root, loading) => {
 const pick=s=>{const e=root.querySelector(s); if(!e)return null; const r=e.getBoundingClientRect(); return {x:r.left,y:r.top,w:r.width,h:r.height};};
 const rowSel=loading? '[data-testid=automation-loading] .automation-list-rows > div':'[data-rule-id] [data-settings-list-row]';
 const rowInnerSel=loading? '[data-testid=automation-loading] .automation-list-rows > div > div':'[data-rule-id] [data-settings-list-row]';
 return {kill:pick('[data-testid=automation-kill-switch]'),listTitle:pick('.automation-list h3'),newRule:pick('[data-testid=automation-list-new-rule]'),search:pick('input[aria-label="규칙 검색"]'),filter:pick('.automation-filters > .automation-segment'),row:pick(rowSel),rowInner:pick(rowInnerSel),
  detailHeader:pick('[data-testid=automation-detail] header'),tabs:pick('.automation-rule-tabs'),panelRow:pick(loading?'.automation-rule-panel .automation-skeleton-detail-row':'.automation-rule-panel .automation-field')};
}"""
BASE_ALLOW = c.BASE_ALLOW
ERR_ALLOW = c.BASE_ALLOW + c.CONSOLE_ALLOW
FOLDER_ALLOW = (
    {"rule": "contrast", "selector": ".v3-succession-footer > button:nth-child(2)", "why": "대상 밖 기존 결함: 폴더 설정 하단 공용 저장 버튼 대비"},
    {"rule": "contrast", "selector": '#folder-settings-panel .v3-completed-periods button[aria-pressed="true"]', "why": "대상 밖 기존 결함: 카드 규칙 선택 프리셋 버튼 대비"},
    {"rule": "small-target", "selector": '#folder-settings-panel .v3-material-toggle [role="switch"]', "why": "대상 밖 기존 결함: 카드 규칙 켜기 스위치 30×18px"},
    {"rule": "row-mismatch", "selector": "#folder-settings-panel .v3-reference-rows > li > button:last-child", "why": "대상 밖 기존 결함: 참고 자료 행 편집 버튼과 아이콘 제거 버튼 높이 차이"},
)
def p2_def(plane="automation", stage="failure_response", mode="live", approval=False, action=None, when=None, cooldown=1800):
    return {"plane": plane, "mode": mode, "processStage": stage, "requireApproval": approval,
            "trigger": {"id": "failed", "type": "event", "event": "card.work_failed"},
            "when": when or {"fact": "card.linkedAs", "op": "in", "value": [None, "ci_fix"]},
            "then": [action or c.ACT], "cooldownSeconds": cooldown, "maxPerDay": 5}
def p2_rule(rule_id, name, *, description="", scope="system", folder_id=None, inherit=False, enabled=True, version=4,
            plane="automation", stage="failure_response", mode="live", approval=False, action=None, pending=0, cooldown=1800):
    definition = p2_def(plane, stage, mode, approval, action, cooldown=cooldown)
    rule = c.make_rule(rule_id, name, description=description, scope=scope, folder_id=folder_id, inherit=inherit,
                       enabled=enabled, definition=definition, version=version)
    rule.update(plane=plane, processStage=stage, requireApproval=approval)
    if pending: rule["pendingProposalCount"] = pending
    return rule
def p2_rules():
    return [
        p2_rule("rule-guard", "Guard 보호 규칙", plane="guard", stage="review", approval=True, action=DENY_ACTION, version=5, description="동기 보호 규칙입니다."),
        p2_rule("rule-auto", "자동화 규칙", stage="publish", version=3),
        p2_rule("rule-sim", "시뮬레이션 규칙", stage="failure_response", version=6),
        p2_rule("rule-shadow", "Shadow 규칙", stage="review", mode="shadow", version=4, description="비교만 수행하는 규칙입니다."),
        p2_rule("rule-pending", "제안 대기 규칙", stage="closing", version=8, pending=2, cooldown=1200, description="승인 대기 제안이 있습니다."),
        p2_rule("rule-off", "비활성 규칙", stage="closing", enabled=False, version=2),
        p2_rule("rule-folder", "폴더 알림 규칙", scope="folder", folder_id=c.FOLDER_ID, inherit=True, enabled=False, stage="session_assignment", version=2),
        p2_rule("rule-long", "긴 이름을 가진 Guard 규칙: 연결되지 않은 실패 카드의 재시도와 에스컬레이션을 정리합니다 2026-12-30",
                plane="guard", stage="session_assignment", action=DENY_ACTION, version=12, description="상세 설명 " * 12),
    ]
class P2Fake(c.AutomationFake):
    def __init__(self, *, global_stopped=False, hold_catalog=False, fail_catalog=False, hold_shadow=False, shadow_fail=False,
                 empty_shadow=False, hold_sim=False, sim_fail=False, hold_diff=False, conflict_approve=True):
        base = p2_rules()
        super().__init__(rules=base, global_stopped=global_stopped, hold_catalog=hold_catalog, fail_catalog=1 if fail_catalog else 0)
        pending = next(rule for rule in base if rule["id"] == "rule-pending"); rev2 = pending["revision"]
        rev1 = c.revision("rule-pending", 1, {**rev2["definition"], "cooldownSeconds": 1800}, "approved", "2026-12-10T08:00:00Z")
        rev3_def = p2_def("guard", "review", "live", True, DENY_ACTION, when={"fact": "card.status", "op": "eq", "value": "done"}, cooldown=900)
        rev3_def["trigger"] = {"id": "entered", "type": "event", "event": "card.status_entered"}
        rev3 = c.revision("rule-pending", 3, rev3_def, "proposed", "2026-12-19T10:00:00Z"); rev3["baseRevisionId"] = "rule-pending-rev-2"
        rev9_def = p2_def("automation", "publish", "live", False, c.ACT, when={"fact": "card.status", "op": "eq", "value": "open"}, cooldown=600)
        rev9 = c.revision("rule-pending", 9, rev9_def, "proposed", "2026-12-19T12:00:00Z"); rev9["baseRevisionId"] = "rule-pending-rev-2"
        self.revisions["rule-pending"] = [rev9, rev3, rev2, rev1]; pending["latestProposal"] = rev9
        self.shadow_params, self.sim_bodies, self.approve_bodies, self.reject_bodies, self.diff_calls = [], [], [], [], {}
        self.held_shadow, self.held_sim, self.held_diff = [], [], []
        self.hold_shadow, self.shadow_fail, self.empty_shadow = hold_shadow, shadow_fail, empty_shadow
        self.hold_sim, self.sim_fail, self.hold_diff, self.conflict_approve = hold_sim, sim_fail, hold_diff, conflict_approve
    def kill_view(self, folder_id):
        out = super().kill_view(folder_id); visible = self.visible_rules(folder_id)
        guards = sum(1 for rule in visible if rule.get("plane") == "guard")
        out.update(guardProtectedCount=guards, automationPausedCount=len(visible) - guards, guardUnaffected=True); return out
    def release_catalog(self):
        routes, self.held_catalog, self.hold_catalog = self.held_catalog, [], False
        for route in routes: route.fulfill(json=P2_CATALOG)
    def shadow_payload(self):
        if self.empty_shadow:
            return {"summary": {"total": 0, "matched": 0, "mismatched": 0, "uncompared": 0}, "comparisons": [], "nextCursor": None}
        rows = [
            {"runId": "run-match", "ruleId": "rule-shadow", "ruleName": "Shadow 규칙", "matched": True, "mismatchFields": [],
             "sideEffectsExecuted": False, "automationDecision": {"decision": "execute"}, "legacyDecision": {"decision": "execute"},
             "createdAt": "2026-12-29T00:00:00Z", "finishedAt": "2026-12-29T00:00:01Z"},
            {"runId": "run-mismatch", "ruleId": "rule-shadow", "ruleName": "Shadow 규칙", "matched": False,
             "mismatchFields": ["decision", "plannedAction"], "sideEffectsExecuted": False, "automationDecision": {"decision": "execute"},
             "legacyDecision": {"decision": "no_match"}, "createdAt": "2026-12-29T00:01:00Z", "finishedAt": "2026-12-29T00:01:01Z"},
            {"runId": "run-none", "ruleId": "rule-shadow", "ruleName": "Shadow 규칙", "matched": None, "mismatchFields": [],
             "sideEffectsExecuted": False, "automationDecision": None, "legacyDecision": None,
             "createdAt": "2026-12-29T00:02:00Z", "finishedAt": None},
        ]
        return {"summary": {"total": 3, "matched": 1, "mismatched": 1, "uncompared": 1}, "comparisons": rows, "nextCursor": None}
    def sim_payload(self, body):
        rid = body.get("ruleId"); rule = self.rules.get(rid)
        if not rule:
            return {"evaluatedAt": "2026-12-30T00:00:00Z", "eventType": body.get("eventType", ""), "killSwitchActive": bool(body.get("killSwitchActive")), "results": []}
        definition = rule["revision"]["definition"]; action = (definition.get("then") or [c.ACT])[0]
        plane = rule.get("plane") or definition.get("plane", "automation"); kill = bool(body.get("killSwitchActive"))
        guard = plane == "guard" and kill; deny = action.get("type") == "deny"
        decision = "deny" if deny else ("paused" if kill and plane == "automation" else "execute")
        guidance = action.get("guidance") if deny else "에스컬레이션 카드를 만들 예정입니다."
        if deny:
            trace = [{"fact": "card.status", "op": "eq", "expected": "done", "actual": "open", "result": "fail"}]; facts = 1
        else:
            trace = [{"fact": "card.linkedAs", "op": "in", "expected": [None, "ci_fix"], "actual": None, "result": "pass"},
                     {"fact": "card.status", "op": "eq", "expected": "done", "actual": "open", "result": "fail"}]; facts = 2
        hop = int(body.get("hop") or 0)
        result = {"ruleId": rid, "ruleName": rule["name"], "plane": plane, "enabled": True, "decision": decision, "matched": True,
                  "guardProtected": guard, "factsEvaluated": facts, "predicateTrace": trace,
                  "safety": {"plane": plane, "killSwitchActive": kill, "guardProtected": guard, "hop": hop, "maxHop": 5,
                             "withinHopLimit": hop <= 5, "suppressReason": None}, "plannedAction": action, "guidance": guidance}
        return {"evaluatedAt": "2026-12-30T00:00:00Z", "eventType": body.get("eventType", ""), "killSwitchActive": kill, "results": [result]}
    def _decide(self, rid, rev_id, status, reason):
        rule = self.rules[rid]; revs = self.revisions[rid]; target = next(item for item in revs if item["revisionId"] == rev_id)
        target["status"] = status; target["reason"] = reason or None
        if status == "approved":
            target["approvedAt"] = "2026-12-19T13:00:00Z"; target["approvedByUserId"] = "user-qa"
            rule["activeRevisionId"] = rev_id; rule["revision"] = target; d = target["definition"]
            rule["plane"] = d.get("plane", "automation"); rule["processStage"] = d.get("processStage"); rule["requireApproval"] = bool(d.get("requireApproval"))
        rule["version"] = int(rule.get("version", 0)) + 1
        if rule.get("pendingProposalCount", 0) > 0: rule["pendingProposalCount"] -= 1
        remaining = [item for item in revs if item["status"] == "proposed"]
        rule["latestProposal"] = remaining[0] if remaining else None
        return {"rule": rule, "revision": target}
    def _bump_active(self, rid, number, definition, created):
        rev = c.revision(rid, number, definition, "approved", created); rev["baseRevisionId"] = "rule-pending-rev-2"
        self.revisions[rid].insert(0, rev); rule = self.rules[rid]
        rule["activeRevisionId"] = rev["revisionId"]; rule["revision"] = rev; rule["version"] = int(rule.get("version", 0)) + 1
        rule["plane"] = definition.get("plane", "automation"); rule["processStage"] = definition.get("processStage"); rule["requireApproval"] = bool(definition.get("requireApproval"))
        return rev
    def diff_payload(self, rid, rev_id):
        revs = self.revisions.get(rid, []); revision = next(item for item in revs if item["revisionId"] == rev_id); rule = self.rules[rid]
        if rid == "rule-pending" and rev_id == "rule-pending-rev-3":
            rev2 = next(item for item in revs if item["revisionId"] == "rule-pending-rev-2")
            if self.diff_calls.get(rev_id, 0) >= 2:
                rev4 = next((item for item in revs if item["revisionId"] == "rule-pending-rev-4"), rule.get("revision") or rev2)
                changes = [
                    {"field": "definition.when", "before": rev4["definition"]["when"], "after": revision["definition"]["when"]},
                    {"field": "definition.then", "before": rev4["definition"]["then"], "after": revision["definition"]["then"]},
                    {"field": "definition.requireApproval", "before": bool(rev4["definition"].get("requireApproval")), "after": bool(revision["definition"].get("requireApproval"))},
                ]
                return {"revision": revision, "baseRevision": rev4, "currentActiveRevision": rev4, "baseConflict": False, "changes": changes}
            changes = [
                {"field": "scope", "before": {"scopeKind": "system", "folderId": None}, "after": {"scopeKind": "folder", "folderId": c.FOLDER_ID}},
                {"field": "definition.plane", "before": rev2["definition"].get("plane"), "after": revision["definition"].get("plane")},
                {"field": "definition.trigger.event", "before": rev2["definition"]["trigger"].get("event"), "after": revision["definition"]["trigger"].get("event")},
                {"field": "definition.when", "before": rev2["definition"]["when"], "after": revision["definition"]["when"]},
                {"field": "definition.then", "before": rev2["definition"]["then"], "after": revision["definition"]["then"]},
                {"field": "definition.requireApproval", "before": bool(rev2["definition"].get("requireApproval")), "after": bool(revision["definition"].get("requireApproval"))},
            ]
            return {"revision": revision, "baseRevision": rev2, "currentActiveRevision": rev2, "baseConflict": False, "changes": changes}
        if rid == "rule-pending" and rev_id == "rule-pending-rev-9":
            rev2 = next(item for item in revs if item["revisionId"] == "rule-pending-rev-2")
            changes = [
                {"field": "definition.processStage", "before": rev2["definition"].get("processStage"), "after": revision["definition"].get("processStage")},
                {"field": "definition.when", "before": rev2["definition"]["when"], "after": revision["definition"]["when"]},
            ]
            return {"revision": revision, "baseRevision": rev2, "currentActiveRevision": rev2, "baseConflict": False, "changes": changes}
        return {"revision": revision, "baseRevision": rule.get("revision"), "currentActiveRevision": rule.get("revision"), "baseConflict": False, "changes": []}
    def automation(self, route, method, path, query):
        tail = path[len("/api/settings/automation"):]; body = route.request.post_data_json if route.request.post_data else None
        if tail == "/catalog" and method == "GET":
            if self.hold_catalog: self.held_catalog.append(route); return
            if self.fail_catalog: return route.fulfill(status=503, json={"detail": "자동화 카탈로그를 불러오지 못했습니다."})
            return route.fulfill(json=P2_CATALOG)
        if tail == "/shadow/comparisons" and method == "GET":
            self.shadow_params.append(parse_qs(urlsplit(route.request.url).query))
            if self.hold_shadow: self.held_shadow.append(route); return
            if self.shadow_fail: self.shadow_fail = False; return route.fulfill(status=503, json={"detail": "shadow down"})
            return route.fulfill(json=self.shadow_payload())
        if tail == "/simulate" and method == "POST":
            self.sim_bodies.append(body or {})
            if self.hold_sim: self.held_sim.append(route); return
            if self.sim_fail: self.sim_fail = False; return route.fulfill(status=500, json={"detail": "sim down"})
            return route.fulfill(json=self.sim_payload(body or {}))
        match = re.match(r"^/rules/([^/]+)/revisions/([^/]+)/(diff|approve|reject)$", tail)
        if match and method in ("GET", "POST"):
            rid, rev_id, action = match.groups()
            if action == "diff" and method == "GET":
                self.diff_calls[rev_id] = self.diff_calls.get(rev_id, 0) + 1
                if self.hold_diff: self.held_diff.append(route); return
                return route.fulfill(json=self.diff_payload(rid, rev_id))
            if action == "approve" and method == "POST":
                self.approve_bodies.append(body or {})
                if rid == "rule-pending" and rev_id == "rule-pending-rev-3" and self.conflict_approve:
                    self.conflict_approve = False
                    new = self._bump_active(rid, 4, p2_def("automation", "closing", "live", False, c.ACT, cooldown=2400), "2026-12-19T12:30:00Z")
                    return route.fulfill(status=409, json={"error": "BASE_REVISION_CONFLICT", "detail": "기준 리비전이 바뀌었습니다.",
                        "baseRevisionId": "rule-pending-rev-2", "currentActiveRevisionId": new["revisionId"]})
                return route.fulfill(json=self._decide(rid, rev_id, "approved", (body or {}).get("reason")))
            if action == "reject" and method == "POST":
                self.reject_bodies.append(body or {})
                return route.fulfill(json=self._decide(rid, rev_id, "rejected", (body or {}).get("reason")))
        return super().automation(route, method, path, query)
def tabs_one_row(workspace):
    boxes = workspace.evaluate("""root => { const tabs=[...root.querySelectorAll('.automation-rule-tabs [role=tab]')]; const bar=root.querySelector('.automation-rule-tabs .v3-folder-picker-tabs'); if(!tabs.length||!bar)return null; const b=bar.getBoundingClientRect(); return {bar:{left:b.left,right:b.right,width:b.width,height:b.height}, tabs:tabs.map(el=>{const r=el.getBoundingClientRect();return {top:r.top,height:r.height,left:r.left,right:r.right,width:r.width};})}; }""")
    if not boxes or boxes["tabs"][0]["width"] <= 0 or boxes["tabs"][0]["height"] <= 0: return
    tabs = boxes["tabs"]; assert len(tabs) == 4, len(tabs); bar = boxes["bar"]
    assert all(abs(b["top"] - tabs[0]["top"]) <= 1 for b in tabs), tabs; assert all(abs(b["height"] - tabs[0]["height"]) <= 1 for b in tabs), tabs; assert all(abs(b["width"] - tabs[0]["width"]) <= 1.5 for b in tabs), tabs; c.near(min(b["left"] for b in tabs), bar["left"], "탭 줄 왼쪽", 1); c.near(max(b["right"] for b in tabs), bar["right"], "탭 줄 오른쪽", 1)
c.assert_rule_tabs_one_row = tabs_one_row
def open_p2_global(page, ctx, fake):
    c.prepare(page, ctx, fake); dialog = page.locator('[data-slot="dialog-popup"].config-dialog')
    return dialog, c.goto_global(page, ctx, dialog)
def scroll_detail(ws, selector, offset=0):
    ws.evaluate("""(root, arg) => { const [selector, offset]=arg; const d=root.querySelector('[data-testid="automation-detail"]'); const t=root.querySelector(selector); if(!d||!t)return; const a=d.getBoundingClientRect(), b=t.getBoundingClientRect(); d.scrollTop = Math.max(0, d.scrollTop + b.top - a.top - offset); }""", [selector, offset])
def select_rule(ws, rid, name):
    ws.locator(f'[data-rule-id="{rid}"] [data-settings-list-row]').click()
    expect(ws.get_by_test_id("automation-detail")).to_be_visible(timeout=10000)
    expect(ws.locator(".automation-rule-detail header h3")).to_have_text(name, timeout=10000)
    expect(ws.get_by_role("tab", name="편집", exact=True)).to_be_visible(timeout=10000)
def open_tab(ws, label):
    ws.get_by_role("tab", name=label, exact=True).click()
def open_revisions(ws):
    open_tab(ws, "리비전"); expect(ws.get_by_test_id("automation-revisions")).to_be_visible(timeout=10000)
    expect(ws.get_by_test_id("automation-revision-row")).to_have_count(4, timeout=10000)
def open_diff(ws, rev_id):
    row = ws.locator(f'[data-testid="automation-revision-row"][data-revision-id="{rev_id}"]'); expect(row).to_be_visible(timeout=10000)
    row.get_by_role("button", name="전후 비교", exact=True).click()
    diff = ws.get_by_test_id("automation-proposal-diff"); expect(diff).to_be_visible(timeout=10000); return diff
def runs_view(page, ws, label):
    views = ws.get_by_test_id("automation-runs-views"); expect(views).to_be_visible(timeout=10000)
    views.get_by_role("button", name=label, exact=True).click()
def open_shadow(page, ctx, fake):
    dialog, ws = open_p2_global(page, ctx, fake); c.ready(ws); select_rule(ws, "rule-shadow", "Shadow 규칙"); open_tab(ws, "실행 이력")
    expect(ws.get_by_test_id("automation-runs")).to_be_visible(timeout=10000); return dialog, ws
def check_sim_result(ws, decision, facts_count, trace_facts, safety, guidance, badge):
    result = ws.get_by_test_id("automation-sim-result"); expect(result).to_have_count(1, timeout=10000)
    expect(result).to_have_attribute("data-decision", decision)
    facts = result.get_by_test_id("automation-sim-stage-facts"); expect(facts).to_contain_text(f"평가한 사실 {facts_count}개")
    for fact in trace_facts: expect(facts).to_contain_text(fact)
    stage_decision = result.get_by_test_id("automation-sim-stage-decision"); expect(stage_decision).to_contain_text("PASS"); expect(stage_decision).to_contain_text(badge)
    stage_safety = result.get_by_test_id("automation-sim-stage-safety")
    for text in safety: expect(stage_safety).to_contain_text(text)
    expect(result.get_by_test_id("automation-sim-stage-action")).to_contain_text(guidance); return result
def p2_stopped_guard(page, ctx):
    fake = P2Fake(global_stopped=True); dialog, ws = open_p2_global(page, ctx, fake); c.ready(ws)
    section = ws.get_by_test_id("automation-kill-switch"); expect(section).to_have_attribute("data-stopped", "true")
    expect(ws.get_by_test_id("automation-kill-guard-note")).to_have_text("비동기 반응(Automation)만 중단하고 동기 Guard는 보호를 유지합니다.")
    state = ws.get_by_test_id("automation-kill-state-row")
    for text in ("Guard 보호 중", "Guard 규칙 2개가 보호를 유지합니다.", "Automation 일시 정지", "Automation 규칙 5개가 일시 정지됩니다."): expect(state).to_contain_text(text)
    guard_row = ws.locator('[data-rule-id="rule-guard"]'); expect(guard_row).to_contain_text("Guard · 시스템"); expect(guard_row).to_contain_text("보호 중")
    auto_row = ws.locator('[data-rule-id="rule-auto"]'); expect(auto_row).to_contain_text("Automation · 시스템"); expect(auto_row).to_contain_text("일시 정지"); expect(auto_row).not_to_contain_text("보호 중")
    expect(ws.locator('[data-rule-id="rule-pending"]')).to_contain_text("승인 대기"); expect(ws.locator('[data-rule-id="rule-off"]')).to_contain_text("비활성")
    filters = ws.get_by_test_id("automation-rule-filters")
    for label, count in [("Guard", 2), ("Automation", 5), ("활성", 6), ("비활성", 1), ("승인 대기", 1), ("전체", 7)]:
        button = filters.get_by_role("button", name=label, exact=True); button.click(); expect(ws.locator("[data-rule-id]")).to_have_count(count); expect(button).to_have_attribute("aria-pressed", "true")
    narrow = ws.get_attribute("data-detail-open") == "false"
    if narrow: ws.locator('[data-rule-id="rule-guard"] [data-settings-list-row]').click()
    expect(ws.get_by_test_id("automation-detail")).to_be_visible()
    badges = ws.get_by_test_id("automation-rule-badges")
    for text in ("Guard", "보호 중", "검수"): expect(badges).to_contain_text(text)
    expect(ws.get_by_test_id("automation-process-stage-badge")).to_have_text("검수")
    if narrow:
        back = ws.get_by_test_id("automation-back"); back.click(); expect(ws.get_by_test_id("automation-detail")).to_be_hidden(); expect(ws.locator(".automation-list-rows")).to_be_visible()
        c.wait_focus(page, """() => document.activeElement?.closest('[data-rule-id]')?.getAttribute('data-rule-id') === 'rule-guard'""")
        c.layout(page, ws); c.assert_no_small_text(page, ws); c.assert_no_overflow(page, ws)
    else:
        scroll_detail(ws, '[data-testid="automation-rule-badges"]', 8); c.layout(page, ws)
    return dialog
def p2_detail_simulate(page, ctx):
    fake = P2Fake(); dialog, ws = open_p2_global(page, ctx, fake); c.ready(ws); select_rule(ws, "rule-sim", "시뮬레이션 규칙")
    badges = ws.get_by_test_id("automation-rule-badges")
    for text in ("Automation", "실패 대응"): expect(badges).to_contain_text(text)
    expect(ws.get_by_test_id("automation-process-stage-badge")).to_have_text("실패 대응")
    link = ws.get_by_test_id("automation-process-link"); expect(link).to_have_attribute("href", "/process?ruleId=rule-sim"); expect(link).to_have_attribute("aria-label", "프로세스 관제 화면으로 이동"); expect(link).to_contain_text("프로세스 관제에서 보기")
    page.evaluate("""() => { window.__p2Nav = null; window.history.pushState = (state, title, url) => { window.__p2Nav = String(url); }; const dispatch = window.dispatchEvent.bind(window); window.dispatchEvent = (ev) => ev instanceof PopStateEvent ? true : dispatch(ev); }""")
    link.click(); assert page.evaluate("window.__p2Nav") == "/process?ruleId=rule-sim"
    open_tab(ws, "시뮬레이션"); panel = ws.get_by_test_id("automation-simulation"); expect(panel).to_be_visible()
    expect(panel.get_by_text("시나리오를 고르고 실행을 누르면 판정 결과가 여기에 표시됩니다.")).to_be_visible()
    scenario = panel.get_by_role("combobox", name="시나리오", exact=True); scenario.click(); options = page.get_by_role("option"); expect(options).to_have_count(5, timeout=10000)
    labels = [options.nth(i).inner_text().strip() for i in range(5)]
    assert labels == ["현재 규칙", "30일 3회 실패", "검수 미통과 차단", "hop 상한 억제", "비상 정지 중 Guard 보호"], labels
    page.keyboard.press("Escape"); expect(options).to_have_count(0)
    c.wait_focus(page, """() => document.activeElement?.getAttribute('aria-label') === '시나리오'""")
    c.choose_option(page, scenario, "30일 3회 실패"); panel.locator('input[aria-label="홉"]').fill("2")
    assert panel.locator('input[aria-label="사실 값(JSON)"]').input_value() == '{"card.linkedAs": null, "card.status": "open"}'
    panel.get_by_role("button", name="실행", exact=True).click()
    check_sim_result(ws, "execute", 2, ("card.linkedAs", "card.status"), ("평면: automation", "비상 정지 꺼짐", "홉 2/5"), "안내: 에스컬레이션 카드를 만들 예정입니다.", "실행")
    body = fake.sim_bodies[-1]
    assert body.get("ruleId") == "rule-sim" and body.get("eventType") == "card.work_failed" and body.get("scenarioId") == "three_failures", body
    assert body.get("hop") == 2 and body.get("includeFolderRules") is False and body.get("killSwitchActive") is False, body
    assert body.get("facts") == {"card.linkedAs": None, "card.status": "open"} and "folderId" not in body, body
    scroll_detail(ws, '[data-testid="automation-sim-result"]', 12); c.layout(page, ws)
    if ctx["width"] == 390: c.assert_mobile_inputs(page, ws)
    return dialog
def p2_simulate_guard(page, ctx):
    fake = P2Fake(); dialog, ws = open_p2_global(page, ctx, fake); c.ready(ws); select_rule(ws, "rule-guard", "Guard 보호 규칙"); open_tab(ws, "시뮬레이션")
    panel = ws.get_by_test_id("automation-simulation"); expect(panel).to_be_visible()
    c.choose_option(page, panel.get_by_role("combobox", name="시나리오", exact=True), "비상 정지 중 Guard 보호")
    assert panel.locator('input[aria-label="홉"]').input_value() == "0" and panel.locator('input[aria-label="사실 값(JSON)"]').input_value() == '{"card.linkedAs": null}'
    expect(panel.get_by_role("switch", name="비상 정지 상태", exact=True)).to_have_attribute("aria-checked", "true")
    panel.get_by_role("button", name="실행", exact=True).click()
    check_sim_result(ws, "deny", 1, ("card.status",), ("평면: guard", "비상 정지 켜짐", "Guard 보호 중", "홉 0/5"), "안내: 검토가 필요해 차단합니다.", "거부")
    body = fake.sim_bodies[-1]
    assert body.get("scenarioId") == "kill_switch_guard" and body.get("killSwitchActive") is True and body.get("eventType") == "card.work_failed" and body.get("hop") == 0, body
    assert body.get("facts") == {"card.linkedAs": None} and "folderId" not in body, body
    scroll_detail(ws, '[data-testid="automation-sim-result"]', 12); c.layout(page, ws); return dialog
def p2_simulate_error(page, ctx):
    fake = P2Fake(sim_fail=True); dialog, ws = open_p2_global(page, ctx, fake); c.ready(ws); select_rule(ws, "rule-sim", "시뮬레이션 규칙"); open_tab(ws, "시뮬레이션")
    panel = ws.get_by_test_id("automation-simulation"); c.choose_option(page, panel.get_by_role("combobox", name="시나리오", exact=True), "30일 3회 실패")
    panel.get_by_role("button", name="실행", exact=True).click(); error = ws.get_by_test_id("automation-sim-error")
    expect(error).to_be_visible(timeout=10000); expect(error).to_contain_text("시뮬레이션을 실행하지 못했습니다. sim down")
    error.get_by_role("button", name="다시 시도", exact=True).click(); expect(ws.get_by_test_id("automation-sim-result")).to_have_count(1, timeout=10000)
    assert len(fake.sim_bodies) == 2 and fake.sim_bodies[0] == fake.sim_bodies[1], fake.sim_bodies
    fake.sim_fail = True; open_tab(ws, "편집"); open_tab(ws, "시뮬레이션")
    panel = ws.get_by_test_id("automation-simulation"); expect(panel).to_be_visible()
    c.choose_option(page, panel.get_by_role("combobox", name="시나리오", exact=True), "30일 3회 실패")
    panel.get_by_role("button", name="실행", exact=True).click(); error = ws.get_by_test_id("automation-sim-error"); expect(error).to_be_visible(timeout=10000)
    scroll_detail(ws, '[data-testid="automation-rule-badges"]', 8); c.layout(page, ws)
    if ctx["width"] == 390: c.assert_mobile_inputs(page, ws)
    return dialog
def p2_simulate_loading(page, ctx):
    fake = P2Fake(hold_sim=True); dialog, ws = open_p2_global(page, ctx, fake); c.ready(ws); select_rule(ws, "rule-sim", "시뮬레이션 규칙"); open_tab(ws, "시뮬레이션")
    panel = ws.get_by_test_id("automation-simulation"); c.choose_option(page, panel.get_by_role("combobox", name="시나리오", exact=True), "30일 3회 실패")
    panel.get_by_role("button", name="실행", exact=True).click(); loading = ws.get_by_test_id("automation-sim-loading")
    expect(loading).to_be_visible(timeout=10000); expect(loading).to_contain_text("시뮬레이션을 실행하는 중…")
    expect(panel.get_by_role("button", name="실행 중…", exact=True)).to_be_disabled()
    scroll_detail(ws, '[data-testid="automation-sim-loading"]', 40); c.layout(page, ws); return dialog
def p2_shadow(page, ctx):
    fake = P2Fake(); dialog, ws = open_shadow(page, ctx, fake); assert not fake.shadow_params, fake.shadow_params; runs_view(page, ws, "Shadow 비교")
    shadow = ws.get_by_test_id("automation-shadow"); expect(shadow).to_be_visible(timeout=10000)
    expect(shadow.get_by_test_id("automation-shadow-summary")).to_have_text("비교 3건 중 일치 1건, 불일치 1건, 미비교 1건입니다."); expect(shadow).to_contain_text("실제 부작용 없음")
    expect(shadow.get_by_test_id("automation-shadow-row")).to_have_count(3)
    match = shadow.locator('[data-run-id="run-match"]'); expect(match).to_have_attribute("data-matched", "true"); expect(match).to_contain_text("일치")
    mismatch = shadow.locator('[data-run-id="run-mismatch"]'); expect(mismatch).to_have_attribute("data-matched", "false"); expect(mismatch).to_contain_text("불일치"); expect(mismatch.get_by_test_id("automation-shadow-fields")).to_have_text("불일치 필드: decision, plannedAction")
    none = shadow.locator('[data-run-id="run-none"]'); expect(none).to_have_attribute("data-matched", "null"); expect(none).to_contain_text("미비교")
    assert fake.shadow_params and fake.shadow_params[0].get("ruleId") == ["rule-shadow"] and fake.shadow_params[0].get("limit") == ["50"], fake.shadow_params
    scroll_detail(ws, '[data-testid="automation-shadow"]', 8); c.layout(page, ws)
    if ctx["width"] == 390: c.assert_mobile_inputs(page, ws)
    return dialog
def p2_shadow_error(page, ctx):
    fake = P2Fake(shadow_fail=True); dialog, ws = open_shadow(page, ctx, fake); runs_view(page, ws, "Shadow 비교")
    error = ws.get_by_test_id("automation-shadow-error"); expect(error).to_be_visible(timeout=10000); expect(error).to_contain_text("Shadow 비교를 불러오지 못했습니다. shadow down")
    before = len(fake.shadow_params)
    error.get_by_role("button", name="다시 시도", exact=True).click(); expect(ws.get_by_test_id("automation-shadow")).to_be_visible(timeout=10000)
    assert len(fake.shadow_params) > before, fake.shadow_params
    assert all(p.get("ruleId") == ["rule-shadow"] and p.get("limit") == ["50"] for p in fake.shadow_params), fake.shadow_params
    fake.shadow_fail = True; runs_view(page, ws, "실행 이력"); runs_view(page, ws, "Shadow 비교")
    error = ws.get_by_test_id("automation-shadow-error"); expect(error).to_be_visible(timeout=10000)
    scroll_detail(ws, '[data-testid="automation-shadow-error"]', 8); c.layout(page, ws); return dialog
def p2_shadow_empty(page, ctx):
    fake = P2Fake(empty_shadow=True); dialog, ws = open_shadow(page, ctx, fake); runs_view(page, ws, "Shadow 비교")
    shadow = ws.get_by_test_id("automation-shadow"); expect(shadow).to_be_visible(timeout=10000)
    expect(shadow.get_by_test_id("automation-shadow-summary")).to_have_text("비교 0건 중 일치 0건, 불일치 0건, 미비교 0건입니다.")
    expect(shadow).to_contain_text("Shadow 비교 기록이 없습니다."); expect(shadow).to_contain_text("실제 부작용 없음"); expect(shadow.get_by_test_id("automation-shadow-row")).to_have_count(0)
    scroll_detail(ws, '[data-testid="automation-shadow"]', 8); c.layout(page, ws); return dialog
def p2_shadow_loading(page, ctx):
    fake = P2Fake(hold_shadow=True); dialog, ws = open_shadow(page, ctx, fake); runs_view(page, ws, "Shadow 비교")
    loading = ws.get_by_test_id("automation-shadow-loading"); expect(loading).to_be_visible(timeout=10000); expect(loading).to_contain_text("Shadow 비교를 불러오는 중…"); scroll_detail(ws, '[data-testid="automation-shadow-loading"]', 40); c.layout(page, ws); return dialog
def p2_proposal_diff(page, ctx):
    fake = P2Fake(); dialog, ws = open_p2_global(page, ctx, fake); c.ready(ws); select_rule(ws, "rule-pending", "제안 대기 규칙"); open_revisions(ws)
    rows = ws.get_by_test_id("automation-revision-row"); expect(rows.first).to_have_attribute("data-revision-id", "rule-pending-rev-9"); expect(rows.first).to_have_attribute("data-proposed", "true")
    row3 = ws.locator('[data-testid="automation-revision-row"][data-revision-id="rule-pending-rev-3"]'); expect(row3).to_have_attribute("data-proposed", "true"); expect(row3).to_contain_text("승인을 기다리는 제안입니다.")
    diff = open_diff(ws, "rule-pending-rev-3")
    expect(diff.get_by_test_id("automation-proposal-base")).to_have_text("기준 리비전 v2"); expect(diff.get_by_test_id("automation-proposal-current")).to_have_text("현재 v2"); expect(diff).to_contain_text("변경 내용")
    changes = diff.locator(".automation-diff-change"); expect(changes).to_have_count(6)
    for i, label in enumerate(["적용 범위", "실행 평면", "이벤트", "조건", "액션", "승인 필요"]):
        expect(changes.nth(i).locator(".automation-diff-field")).to_have_text(label)
        expect(changes.nth(i).locator(".automation-diff-side-label").nth(0)).to_have_text("변경 전"); expect(changes.nth(i).locator(".automation-diff-side-label").nth(1)).to_have_text("변경 후")
    expect(diff.locator("pre")).to_have_count(12)
    expect(diff.get_by_test_id("automation-proposal-approve")).to_be_enabled(); expect(diff.get_by_test_id("automation-proposal-reject")).to_be_enabled()
    scroll_detail(ws, '[data-testid="automation-proposal-diff"]', 8); c.layout(page, ws); return dialog
def p2_proposal_conflict(page, ctx):
    fake = P2Fake(); dialog, ws = open_p2_global(page, ctx, fake); c.ready(ws); select_rule(ws, "rule-pending", "제안 대기 규칙"); open_revisions(ws); diff = open_diff(ws, "rule-pending-rev-3")
    approve = diff.get_by_test_id("automation-proposal-approve"); approve.click(); confirm = diff.get_by_test_id("automation-decision-confirm")
    expect(confirm).to_be_visible(); expect(confirm).to_have_attribute("aria-label", "이 제안을 승인할까요?")
    reason = confirm.get_by_role("textbox", name="승인 사유"); expect(reason).to_be_focused(); reason.fill("확인")
    confirm.get_by_test_id("automation-decision-confirm-submit").click(); conflict = diff.get_by_test_id("automation-proposal-conflict")
    expect(conflict).to_be_visible(timeout=10000); expect(conflict).to_contain_text("기준 리비전이 바뀌었습니다.")
    expect(approve).to_be_disabled(); expect(confirm).to_have_count(0); expect(conflict.get_by_role("button", name="최신 변경분 재확인", exact=True)).to_be_visible()
    assert fake.approve_bodies[0] == {"expectedBaseRevisionId": "rule-pending-rev-2", "reason": "확인"}, fake.approve_bodies
    expect(diff.get_by_test_id("automation-proposal-base")).to_have_text("기준 리비전 v2"); expect(diff.get_by_test_id("automation-proposal-current")).to_have_text("현재 v2")
    scroll_detail(ws, '[data-testid="automation-proposal-diff"]', 8); c.layout(page, ws); return dialog
def p2_proposal_approve(page, ctx):
    fake = P2Fake(); dialog, ws = open_p2_global(page, ctx, fake); c.ready(ws); select_rule(ws, "rule-pending", "제안 대기 규칙"); open_revisions(ws); diff = open_diff(ws, "rule-pending-rev-3")
    approve = diff.get_by_test_id("automation-proposal-approve"); approve.click(); confirm = diff.get_by_test_id("automation-decision-confirm")
    reason = confirm.get_by_role("textbox", name="승인 사유"); expect(reason).to_be_focused(); reason.fill("확인"); confirm.get_by_test_id("automation-decision-confirm-submit").click()
    conflict = diff.get_by_test_id("automation-proposal-conflict"); expect(conflict).to_be_visible(timeout=10000); expect(approve).to_be_disabled()
    conflict.get_by_role("button", name="최신 변경분 재확인", exact=True).click(); expect(conflict).to_have_count(0, timeout=10000)
    expect(diff.get_by_test_id("automation-proposal-base")).to_have_text("기준 리비전 v4"); expect(diff.get_by_test_id("automation-proposal-current")).to_have_text("현재 v4"); expect(approve).to_be_enabled()
    approve.click(); confirm = diff.get_by_test_id("automation-decision-confirm"); expect(confirm).to_be_visible()
    reason = confirm.get_by_role("textbox", name="승인 사유"); expect(reason).to_be_focused(); reason.fill("최신 기준으로 승인"); confirm.get_by_test_id("automation-decision-confirm-submit").click()
    notice = ws.get_by_test_id("automation-revision-notice"); expect(notice).to_have_text("제안을 승인했습니다.", timeout=10000); expect(ws.get_by_test_id("automation-proposal-diff")).to_have_count(0)
    row3 = ws.locator('[data-testid="automation-revision-row"][data-revision-id="rule-pending-rev-3"]'); expect(row3).to_contain_text("현재 활성"); expect(row3).to_contain_text("승인됨"); assert row3.get_attribute("data-proposed") is None
    assert fake.approve_bodies[-1] == {"expectedBaseRevisionId": "rule-pending-rev-4", "reason": "최신 기준으로 승인"}, fake.approve_bodies
    assert fake.diff_calls.get("rule-pending-rev-3") == 2 and fake.rules["rule-pending"]["activeRevisionId"] == "rule-pending-rev-3", fake.diff_calls
    badges = ws.get_by_test_id("automation-rule-badges"); expect(badges).to_contain_text("Guard"); expect(badges).to_contain_text("검수")
    scroll_detail(ws, '[data-testid="automation-revision-row"][data-revision-id="rule-pending-rev-3"]', 8); c.rows_layout(ws, '[data-testid="automation-revision-row"]', revision=True); c.layout(page, ws); return dialog
def p2_proposal_reject(page, ctx):
    fake = P2Fake(); dialog, ws = open_p2_global(page, ctx, fake); c.ready(ws); select_rule(ws, "rule-pending", "제안 대기 규칙"); open_revisions(ws); diff = open_diff(ws, "rule-pending-rev-9")
    reject = diff.get_by_test_id("automation-proposal-reject"); reject.click(); confirm = diff.get_by_test_id("automation-decision-confirm")
    expect(confirm).to_be_visible(); expect(confirm).to_have_attribute("aria-label", "이 제안을 거절할까요?")
    reason = confirm.get_by_role("textbox", name="거절 사유"); expect(reason).to_be_focused(); reason.fill("메모")
    confirm.get_by_role("button", name="취소", exact=True).click(); expect(confirm).to_have_count(0); expect(reject).to_be_focused()
    reject.click(); confirm = diff.get_by_test_id("automation-decision-confirm"); expect(confirm).to_be_visible()
    reason = confirm.get_by_role("textbox", name="거절 사유"); expect(reason).to_be_focused(); reason.fill("불필요")
    assert page.locator('[data-slot="dialog-popup"].config-dialog').count() == 1
    confirm.get_by_test_id("automation-decision-confirm-submit").click()
    notice = ws.get_by_test_id("automation-revision-notice"); expect(notice).to_have_text("제안을 거절했습니다.", timeout=10000); expect(ws.get_by_test_id("automation-proposal-diff")).to_have_count(0)
    row9 = ws.locator('[data-testid="automation-revision-row"][data-revision-id="rule-pending-rev-9"]'); expect(row9).to_contain_text("반려됨"); assert row9.get_attribute("data-proposed") is None
    expect(ws.locator('[data-testid="automation-revision-row"][data-revision-id="rule-pending-rev-3"]')).to_have_attribute("data-proposed", "true")
    assert fake.reject_bodies[-1] == {"reason": "불필요"}, fake.reject_bodies; assert fake.rules["rule-pending"]["pendingProposalCount"] == 1
    ws.get_by_test_id("automation-detail").evaluate("el => el.scrollTop = 0"); c.layout(page, ws); return dialog
def p2_proposal_loading(page, ctx):
    fake = P2Fake(hold_diff=True); dialog, ws = open_p2_global(page, ctx, fake); c.ready(ws); select_rule(ws, "rule-pending", "제안 대기 규칙"); open_revisions(ws)
    ws.locator('[data-testid="automation-revision-row"][data-revision-id="rule-pending-rev-3"]').get_by_role("button", name="전후 비교", exact=True).click()
    loading = ws.get_by_test_id("automation-proposal-diff-loading"); expect(loading).to_be_visible(timeout=10000); expect(loading).to_contain_text("리비전을 불러오는 중…"); scroll_detail(ws, '[data-testid="automation-proposal-diff-loading"]', 8); c.layout(page, ws); return dialog
def p2_editor_plane(page, ctx):
    fake = P2Fake(); dialog, ws = open_p2_global(page, ctx, fake); c.ready(ws); select_rule(ws, "rule-guard", "Guard 보호 규칙")
    expect(ws.get_by_test_id("automation-process-stage-badge")).to_have_text("검수")
    expect(ws.locator('section[data-field-path="definition.plane"]')).to_be_visible()
    assert ws.get_by_role("combobox", name="실행 평면", exact=True).inner_text().strip() == "Guard(동기 보호)"
    assert ws.get_by_role("combobox", name="실행 모드", exact=True).inner_text().strip() == "실시간 실행"
    assert ws.get_by_role("combobox", name="연결 업무 단계", exact=True).inner_text().strip() == "검수"
    expect(ws.get_by_role("switch", name="승인 후 활성화", exact=True)).to_have_attribute("aria-checked", "true")
    expect(ws.locator('input[aria-label="차단 안내 문구"]')).to_have_value("검토가 필요해 차단합니다.")
    scroll_detail(ws, 'section[data-field-path="definition.plane"]', 16); c.layout(page, ws)
    if ctx["width"] == 390: c.assert_mobile_inputs(page, ws)
    return dialog
def p2_editor_guidance(page, ctx):
    fake = P2Fake(); dialog, ws = open_p2_global(page, ctx, fake); c.ready(ws); select_rule(ws, "rule-guard", "Guard 보호 규칙")
    assert ws.get_by_role("combobox", name="동작 종류", exact=True).inner_text().strip() == "거부"
    box = ws.locator('div[data-field-path="definition.then.0.guidance"]'); expect(box).to_be_visible(); expect(box.locator(".automation-label")).to_have_text("차단 안내 문구")
    expect(ws.locator('input[aria-label="차단 안내 문구"]')).to_have_value("검토가 필요해 차단합니다.")
    scroll_detail(ws, 'div[data-field-path="definition.then.0.guidance"]', 160); c.layout(page, ws); return dialog
def p2_loading(page, ctx):
    fake = P2Fake(hold_catalog=True); dialog, ws = open_p2_global(page, ctx, fake); expect(ws.get_by_test_id("automation-loading")).to_be_visible(timeout=15000)
    narrow = ws.evaluate("el => el.getBoundingClientRect().width") < 640; assert ws.get_attribute("data-detail-open") == ("false" if narrow else "true")
    before = ws.evaluate(P2_MARK_JS, True); fake.release_catalog(); c.ready(ws)
    if narrow: expect(ws.locator('[data-rule-id] [data-settings-list-row]').first).to_be_visible(timeout=10000)
    else: expect(ws.locator('[data-testid="automation-detail"] header h3')).to_be_visible(timeout=10000)
    after = ws.evaluate(P2_MARK_JS, False)
    keys = ["kill", "listTitle", "newRule", "search", "filter", "row", "rowInner"] + ([] if narrow else ["detailHeader", "tabs", "panelRow"])
    for key in keys:
        assert before.get(key) and after.get(key), (key, before, after); c.rect_near(before[key], after[key], f"로딩 전후 {key}")
    fake.hold_catalog = True; ws = c.reopen_global(page, ctx, dialog); expect(ws.get_by_test_id("automation-loading")).to_be_visible(timeout=15000); return dialog
def p2_load_error(page, ctx):
    fake = P2Fake(fail_catalog=True); dialog, ws = open_p2_global(page, ctx, fake)
    error = ws.get_by_test_id("automation-load-error"); expect(error).to_be_visible(timeout=15000); expect(error).to_contain_text("자동화 카탈로그를 불러오지 못했습니다.")
    fake.fail_catalog = False; error.get_by_role("button", name="다시 시도", exact=True).click(); c.ready(ws); expect(ws.get_by_test_id("automation-load-error")).to_have_count(0)
    fake.fail_catalog = True; ws = c.reopen_global(page, ctx, dialog); expect(ws.get_by_test_id("automation-load-error")).to_be_visible(timeout=15000); c.assert_no_overflow(page, ws)
    return dialog
def p2_resize(page, ctx):
    fake = P2Fake(); dialog, ws = open_p2_global(page, ctx, fake); c.ready(ws); select_rule(ws, "rule-pending", "제안 대기 규칙"); open_tab(ws, "시뮬레이션")
    panel = ws.get_by_test_id("automation-simulation"); expect(panel).to_be_visible()
    c.choose_option(page, panel.get_by_role("combobox", name="시나리오", exact=True), "30일 3회 실패"); panel.locator('input[aria-label="홉"]').fill("2")
    original = page.viewport_size; page.set_viewport_size({"width": 768, "height": original["height"]})
    page.wait_for_function("() => document.querySelector('[data-testid=automation-workspace]')?.getBoundingClientRect().width < 640")
    expect(panel).to_be_visible(); assert panel.get_by_role("combobox", name="시나리오", exact=True).inner_text().strip() == "30일 3회 실패"; assert panel.locator('input[aria-label="홉"]').input_value() == "2"; c.layout(page, ws)
    page.set_viewport_size(original); page.wait_for_function("() => document.querySelector('[data-testid=automation-workspace]')?.getBoundingClientRect().width >= 640")
    expect(panel).to_be_visible(); assert panel.get_by_role("combobox", name="시나리오", exact=True).inner_text().strip() == "30일 3회 실패"; assert panel.locator('input[aria-label="홉"]').input_value() == "2"; c.layout(page, ws)
    return dialog
def patch_dialogues_module(route):
    response = route.fetch(); text = response.text(); assert text.count(PATCH_MARK) == 1, text[:400]
    route.fulfill(response=response, body=text.replace(PATCH_MARK, PATCH_JS))
def open_project_edit(page, ctx, fake):
    c.prepare(page, ctx, fake); page.route("**/client/v3/dialogues-api.ts*", patch_dialogues_module)
    page.goto(f"{ctx['base_url']}/dialogues?sample=project-edit", wait_until="domcontentloaded")
    dialog = page.locator('[data-slot="dialog-popup"].v3-folder-settings'); expect(dialog).to_be_visible(timeout=30000); c.assert_skin(page, ctx); return dialog
def p2_folder_note(page, ctx):
    fake = P2Fake(); dialog = open_project_edit(page, ctx, fake); expect(dialog.get_by_test_id("v3-project-dialog-form")).to_be_visible(timeout=15000)
    note = dialog.get_by_test_id("automation-card-rules-note"); expect(note).to_be_visible(timeout=10000); expect(note).to_have_text("Guard 규칙은 이 폴더의 자동화 탭에서 통합 관리할 수 있습니다.")
    link = dialog.get_by_test_id("automation-card-rules-link"); expect(link).to_be_visible(); expect(link).to_have_text("자동화 탭에서 관리")
    rules_section = dialog.locator(".v3-folder-settings-section").filter(has_text="카드 규칙"); expect(rules_section).to_be_visible(); expect(rules_section).to_contain_text("independent-review@1")
    expect(dialog.locator('label.v3-material-toggle [role="switch"]')).to_be_visible()
    link.scroll_into_view_if_needed(); c.assert_no_overflow(page, dialog); link.click()
    ws = dialog.get_by_test_id("automation-workspace"); expect(ws).to_be_visible(timeout=15000); assert ws.get_attribute("data-mode") == "folder"; c.ready(ws)
    expect(ws.get_by_test_id("automation-kill-guard-note")).to_have_text("비동기 반응(Automation)만 중단하고 동기 Guard는 보호를 유지합니다.")
    expect(ws.locator('[data-rule-id="rule-folder"]')).to_contain_text("폴더"); expect(ws.locator("[data-rule-id]")).to_have_count(8); expect(ws.get_by_test_id("automation-rule-filters")).to_be_visible()
    c.layout(page, ws); dialog.get_by_role("tab", name="기본 설정", exact=True).click(); expect(dialog.get_by_test_id("v3-project-dialog-form")).to_be_visible(timeout=10000)
    expect(dialog.get_by_test_id("automation-card-rules-note")).to_be_visible(); link = dialog.get_by_test_id("automation-card-rules-link"); link.scroll_into_view_if_needed(); c.assert_no_overflow(page, dialog); return dialog
def scenario(probe):
    probe.use_button_shape("square"); process, base = start_vite(); atexit.register(lambda: (process.terminate(), process.wait(timeout=20))); probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce", service_workers="block")
    S = lambda name, fn, widths, themes=("dark",), allow=BASE_ALLOW: probe.state(name, fn, widths=widths, themes=list(themes), allow=allow, reuse_key=None)
    S("p2-stopped-guard", p2_stopped_guard, [1440], ("dark", "light")); S("p2-stopped-guard-mobile", p2_stopped_guard, [390])
    S("p2-detail-simulate", p2_detail_simulate, [1440, 390])
    S("p2-simulate-guard", p2_simulate_guard, [1440])
    S("p2-simulate-error", p2_simulate_error, [1440], allow=ERR_ALLOW)
    S("p2-simulate-loading", p2_simulate_loading, [1440])
    S("p2-shadow", p2_shadow, [1440], ("dark", "light")); S("p2-shadow-mobile", p2_shadow, [390])
    S("p2-shadow-error", p2_shadow_error, [1440], allow=ERR_ALLOW)
    S("p2-shadow-empty", p2_shadow_empty, [1440])
    S("p2-shadow-loading", p2_shadow_loading, [1440])
    S("p2-proposal-diff", p2_proposal_diff, [1440, 390])
    S("p2-proposal-conflict", p2_proposal_conflict, [1440], ("light",), allow=ERR_ALLOW)
    S("p2-proposal-approve", p2_proposal_approve, [1440], allow=ERR_ALLOW)
    S("p2-proposal-reject", p2_proposal_reject, [390])
    S("p2-proposal-loading", p2_proposal_loading, [1440])
    S("p2-editor-plane", p2_editor_plane, [1440, 390])
    S("p2-editor-guidance", p2_editor_guidance, [1440])
    S("p2-loading", p2_loading, [1440])
    S("p2-load-error", p2_load_error, [1440], allow=ERR_ALLOW)
    S("p2-resize", p2_resize, [1440])
    S("p2-folder-rules-note", p2_folder_note, [1440], ("light",), allow=BASE_ALLOW + FOLDER_ALLOW); S("p2-folder-rules-note-mobile", p2_folder_note, [390], allow=BASE_ALLOW + FOLDER_ALLOW)
