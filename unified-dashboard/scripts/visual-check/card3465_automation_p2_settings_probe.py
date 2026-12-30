"""카드 #3465 자동화 Phase 2 설정 UI 시각 검수: 전역 ConfigModal과 폴더 ProjectDialog."""; from __future__ import annotations
import atexit, json, re, sys; from pathlib import Path; from urllib.parse import parse_qs, urlsplit; ROOT = Path(__file__).resolve().parents[3]
sys.path[:0] = [str(ROOT / "scripts" / "visual-check"), str(Path(__file__).parent)]; from playwright.sync_api import expect; import card3463_automation_settings_probe as c; from settings_i18n import start_vite
DENY_ACTION = {"type": "deny", "guidance": "검토가 필요해 차단합니다."}; LONG_RUN = "run-0199f0c7-5f4a-7c31-9b10-00000000c2a1"
P2_CATALOG = {**c.CATALOG,
    "events": [{"type": t, "lineage": l} for t, l in [("card.status_entered", "inherit"), ("card.work_failed", "inherit"), ("card.attempt_succeeded", "inherit"), ("card.completed", "inherit"), ("card.cancelled", "inherit"), ("card.reopened", "root"), ("card.manual_reset", "root"), ("automation.run_suppressed", "inherit"), ("card.review_requested", "inherit"), ("card.review_passed", "inherit"), ("card.review_rejected", "inherit"), ("card.advice_recorded", "inherit"), ("librarian.reply_recorded", "inherit"), ("card.transition_attempted", "inherit"), ("card.owner_override_recorded", "root"), ("publish.gate_evaluated", "inherit")]],
    "facts": ["card.linkedAs", "card.status", "card.folderId", "card.archived", "actor.kind", "actor.independentOfSource", "card.assigneeAgentId", "card.unitKey", "card.ownerAcceptedAsIs", "card.ownerReviewRequired", "card.hasStandingPublishApproval", "card.hasUnpassedCommits", "card.publishReviewVerdict", "card.hasUnpushedCommits", "review.consecutiveFailsSincePass", "event.headShaMatchesCardHead", "event.adviceVerdict", "event.overrideKind", "event.toStatus", "event.fromStatus", "capability.librarian.eligible", "librarian.has_pending_reply", "trigger.id"],
    "actions": [{"type": "create_linked_card", "terminal": False}, {"type": "intervene_session", "terminal": False}, {"type": "deny", "terminal": True}, {"type": "reassign_card", "terminal": False}, {"type": "ask_question", "terminal": True}],
    "roles": ["triage", "advisor", "implementer", "repoPusher"], "presets": ["three-failures@1", "librarian@1", "require-review-pass@1", "publish-gate@1", "spawn-publish-card@1"],
    "triggers": ["event", "threshold", "interval"], "modes": ["live", "shadow"], "planes": ["guard", "automation"],
    "processStages": ["failure_response", "review", "publish", "closing", "recurring_report", "session_assignment", "deploy"], "bindingRoles": ["triage", "advisor", "implementer", "repoPusher"], "capabilities": {**c.CATALOG["capabilities"], "shadowMode": True, "requireApproval": True, "folderMaxHop": False, "guardPlane": True, "processView": True, "simulation": True, "publishGate": True, "recurringFacade": True}}
PATCH_MARK = 'if (path === "/api/config/settings") {'; PATCH_JS = r'if (/^\/api\/folders\/[^/]+\/card-rules$/.test(path)) { value = {"settings":{"cardRules":{"version":1,"ruleSet":"independent-review@1"}},"version":3,"presetIds":["independent-review@1"]}; } else if (path === "/api/config/settings") {'
P2_MARK_JS = """(root, loading) => {
 const pick=s=>{const e=root.querySelector(s); if(!e)return null; const r=e.getBoundingClientRect(); return {x:r.left,y:r.top,w:r.width,h:r.height};};
 const rowSel=loading? '[data-testid=automation-loading] .automation-list-rows > div':'[data-rule-id] [data-settings-list-row]';
 const rowInnerSel=loading? '[data-testid=automation-loading] .automation-list-rows > div > div':'[data-rule-id] [data-settings-list-row]';
 return {kill:pick('[data-testid=automation-kill-switch]'),killTitle:pick('[data-testid=automation-kill-switch] h3'),killDesc:pick('[data-testid=automation-kill-switch] .automation-kill-switch-description'),killSwitch:pick('[data-testid=automation-kill-switch] [role=switch]'),listTitle:pick('.automation-list h3'),newRule:pick('[data-testid=automation-list-new-rule]'),search:pick('input[aria-label="규칙 검색"]'),filter:pick('.automation-filters > .automation-segment'),row:pick(rowSel),rowInner:pick(rowInnerSel),detailHeader:pick('[data-testid=automation-detail] header'),tabs:pick('.automation-rule-tabs'),panelRow:pick(loading?'.automation-rule-panel .automation-skeleton-detail-row':'.automation-rule-panel .automation-field')};
}"""
BASE_ALLOW = c.BASE_ALLOW; ERR_ALLOW = c.BASE_ALLOW + c.CONSOLE_ALLOW
FOLDER_ALLOW = (
    {"rule": "contrast", "selector": ".v3-succession-footer > button:nth-child(2)", "why": "대상 밖 기존 결함: 폴더 설정 하단 공용 저장 버튼 대비"},
    {"rule": "contrast", "selector": '#folder-settings-panel .v3-completed-periods button[aria-pressed="true"]', "why": "대상 밖 기존 결함: 카드 규칙 선택 프리셋 버튼 대비"},
    {"rule": "small-target", "selector": '#folder-settings-panel .v3-material-toggle [role="switch"]', "why": "대상 밖 기존 결함: 카드 규칙 켜기 스위치 30×18px"},
    {"rule": "row-mismatch", "selector": "#folder-settings-panel .v3-reference-rows > li > button:last-child", "why": "대상 밖 기존 결함: 참고 자료 행 편집 버튼과 아이콘 제거 버튼 높이 차이"},
)
def p2_def(plane="automation", stage="failure_response", mode="live", approval=False, action=None, when=None, cooldown=1800, trigger=None):
    return {"plane": plane, "mode": mode, "processStage": stage, "requireApproval": approval, "trigger": trigger or {"id": "failed", "type": "event", "event": "card.work_failed"},
            "when": when or {"fact": "card.linkedAs", "op": "in", "value": [None, "ci_fix"]}, "then": [action or c.ACT], "cooldownSeconds": cooldown, "maxPerDay": 5}
def p2_rule(rule_id, name, *, description="", scope="system", folder_id=None, inherit=False, enabled=True, version=4, plane="automation", stage="failure_response",
            mode="live", approval=False, action=None, pending=0, cooldown=1800, trigger=None, when=None, health="healthy", consecutive=0, tripped_at=None):
    definition = p2_def(plane, stage, mode, approval, action, when=when, cooldown=cooldown, trigger=trigger)
    rule = c.make_rule(rule_id, name, description=description, scope=scope, folder_id=folder_id, inherit=inherit, enabled=enabled, definition=definition, version=version, health=health, consecutive=consecutive, tripped_at=tripped_at)
    rule.update(plane=plane, processStage=stage, requireApproval=approval)
    if pending: rule["pendingProposalCount"] = pending
    return rule
def p2_rules():
    return [
        p2_rule("rule-guard", "Guard 보호 규칙", plane="guard", stage="review", approval=True, action=DENY_ACTION, version=5, description="동기 보호 규칙입니다."),
        p2_rule("rule-auto", "자동화 규칙", stage="publish", version=3, trigger={"id": "entered", "type": "event", "event": "card.status_entered"}),
        p2_rule("rule-sim", "시뮬레이션 규칙", stage="failure_response", version=6),
        p2_rule("rule-shadow", "Shadow 규칙", stage="review", mode="shadow", version=4, description="비교만 수행하는 규칙입니다."),
        p2_rule("rule-pending", "제안 대기 규칙", stage="closing", version=8, pending=2, cooldown=1200, description="승인 대기 제안이 있습니다."),
        p2_rule("rule-off", "비활성 규칙", stage="closing", enabled=False, version=2),
        p2_rule("rule-guard-off", "비활성 Guard 규칙", plane="guard", stage="review", enabled=False, action=DENY_ACTION, version=1),
        p2_rule("rule-shadow-guard", "Shadow Guard 규칙", plane="guard", stage="review", mode="shadow", action=DENY_ACTION, version=3),
        p2_rule("rule-folder", "폴더 알림 규칙", scope="folder", folder_id=c.FOLDER_ID, inherit=True, enabled=False, stage="session_assignment", version=2, trigger={"id": "entered", "type": "event", "event": "card.status_entered"}, when={"fact": "card.status", "op": "eq", "value": "review"}),
        p2_rule("rule-long", "긴 이름을 가진 Guard 규칙: 연결되지 않은 실패 카드의 재시도와 에스컬레이션을 정리합니다 2026-12-30", plane="guard", stage="session_assignment", action=DENY_ACTION, version=12, description="상세 설명 " * 12),
        p2_rule("rule-tripped", "실패 반복 규칙", stage="failure_response", version=7, health="tripped", consecutive=5, tripped_at="2026-12-29T08:45:00Z"),
    ]
DIFF_FIELDS = ["plane", "trigger", "additionalTriggers", "mode", "when", "onUnknown", "requireApproval", "processStage", "then", "cooldownSeconds", "maxPerDay"]
def p2_changes(before, after):
    return [{"field": f, "before": before.get(f), "after": after.get(f)} for f in DIFF_FIELDS if json.dumps(before.get(f), sort_keys=True) != json.dumps(after.get(f), sort_keys=True)]
def p2_same(a, b): return a == b and type(a) is type(b)
def p2_eval_leaf(node, facts):
    actual = facts.get(node["fact"]); op = node["op"]; expected = node.get("value")
    if node["fact"] not in facts: return "unknown"
    if op == "eq": return p2_same(actual, expected)
    if op == "neq": return not p2_same(actual, expected)
    if op in ("in", "not_in"): result = any(p2_same(x, actual) for x in (expected or [])); return result if op == "in" else not result
    if op == "gte": return type(actual) in (int, float) and actual >= expected
    if op == "lte": return type(actual) in (int, float) and actual <= expected
    if op == "exists": return (node["fact"] in facts) == bool(expected)
    return True
def p2_eval_when(node, facts):
    if "not" in node:
        value = p2_eval_when(node["not"], facts); return value if value == "unknown" else not value
    if "fact" in node: return p2_eval_leaf(node, facts)
    decisive = "or" in node; values = [p2_eval_when(child, facts) for child in node.get("or", node.get("and", []))]
    if any(value is decisive for value in values): return decisive
    return "unknown" if any(value == "unknown" for value in values) else not decisive
def p2_matched(when, facts, on_unknown):
    value = p2_eval_when(when, facts); return value == "unknown" and on_unknown == "deny" or value is True
def p2_trace_when(node, facts, trace):
    if "not" in node: return p2_trace_when(node["not"], facts, trace)
    if "fact" in node:
        outcome = p2_eval_leaf(node, facts); trace.append({"fact": node["fact"], "op": node["op"], "expected": node.get("value"), "actual": facts.get(node["fact"]), "result": "unknown" if outcome == "unknown" else "pass" if outcome else "fail"}); return
    for child in node.get("and", node.get("or", [])): p2_trace_when(child, facts, trace)
class P2Fake(c.AutomationFake):
    def __init__(self, *, global_stopped=False, hold_catalog=False, fail_catalog=False, hold_shadow=False, shadow_fail=False,
                 empty_shadow=False, hold_sim=False, sim_fail=False, hold_diff=False, reject_fail=False, side_effects=False):
        base = p2_rules(); super().__init__(rules=base, global_stopped=global_stopped, hold_catalog=hold_catalog, fail_catalog=1 if fail_catalog else 0)
        pending = next(rule for rule in base if rule["id"] == "rule-pending"); rev2 = pending["revision"]; rev1 = c.revision("rule-pending", 1, {**rev2["definition"], "cooldownSeconds": 1800}, "approved", "2026-12-10T08:00:00Z")
        rev3_def = p2_def("guard", "review", "shadow", True, DENY_ACTION, cooldown=900); rev3_def.update(trigger={"id": "entered", "type": "event", "event": "card.status_entered"}, additionalTriggers=[{"id": "failed-again", "type": "threshold", "event": "card.work_failed", "threshold": 2, "windowDays": 7, "distinctBy": "terminationKey"}, {"id": "sweep", "type": "event", "event": "card.cancelled", "cooldownSeconds": 300, "onSuppressed": "coalesce"}], when={"and": [{"fact": "card.status", "op": "eq", "value": "review"}, {"fact": "card.linkedAs", "op": "in", "value": [None, "ci_fix"]}]}, onUnknown="deny", maxPerDay=8)
        rev3 = c.revision("rule-pending", 3, rev3_def, "proposed", "2026-12-19T10:00:00Z"); rev3["baseRevisionId"] = "rule-pending-rev-2"; rev9_def = p2_def("automation", "publish", "live", False, c.ACT, when={"fact": "card.linkedAs", "op": "eq", "value": None}, cooldown=600)
        rev9 = c.revision("rule-pending", 9, rev9_def, "proposed", "2026-12-19T12:00:00Z"); rev9["baseRevisionId"] = "rule-pending-rev-2"; self.revisions["rule-pending"] = [rev9, rev3, rev2, rev1]; pending["latestProposal"] = rev9
        self.shadow_params, self.sim_bodies, self.approve_bodies, self.reject_bodies, self.diff_calls, self.rule_puts = [], [], [], [], {}, []; self.held_shadow, self.held_sim, self.held_diff = [], [], []
        self.hold_shadow, self.shadow_fail, self.empty_shadow, self.side_effects = hold_shadow, shadow_fail, empty_shadow, side_effects; self.hold_sim, self.sim_fail, self.hold_diff, self.reject_fail, self.conflict_done = hold_sim, sim_fail, hold_diff, reject_fail, False
    def kill_view(self, folder_id):
        out = super().kill_view(folder_id); visible = self.visible_rules(folder_id); guards = sum(1 for r in visible if r.get("enabled") and (r.get("plane") or "automation") == "guard")
        autos = sum(1 for r in visible if r.get("enabled") and (r.get("plane") or "automation") != "guard"); out.update(guardProtectedCount=guards, automationPausedCount=autos, guardUnaffected=True); return out
    def release_catalog(self):
        routes, self.held_catalog, self.hold_catalog = self.held_catalog, [], False
        for route in routes: route.fulfill(json=P2_CATALOG)
    def shadow_payload(self):
        if self.empty_shadow: return {"summary": {"total": 0, "matched": 0, "mismatched": 0, "uncompared": 0}, "comparisons": [], "nextCursor": None}
        side = self.side_effects; auto1 = {"triggerId": "regular", "wouldFire": True, "reason": "matched", "targetSessionId": "sess-1", "nextRunAt": "2026-12-30T09:00:00Z"}
        legacy1 = {"wouldFire": True, "triggerKind": "regular", "reason": "matched", "sessionId": "sess-1", "nextRunAt": "2026-12-30T09:00:00Z", "regularAt": "2026-12-30T09:00:00Z", "extraAt": None, "hasPendingReply": False}
        legacy2 = {"wouldFire": False, "triggerKind": "extra", "reason": "no_match", "sessionId": "sess-2", "nextRunAt": None, "regularAt": "2026-12-30T09:00:00Z", "extraAt": "2026-12-30T10:00:00Z", "hasPendingReply": True}
        rows = [
            {"runId": LONG_RUN, "ruleId": "rule-shadow", "ruleName": "Shadow 규칙", "matched": True, "mismatchFields": [], "sideEffectsExecuted": side, "automationDecision": auto1, "legacyDecision": legacy1, "createdAt": "2026-12-29T00:00:00Z", "finishedAt": "2026-12-29T00:00:01Z"},
            {"runId": f"{LONG_RUN[:-4]}c2a2", "ruleId": "rule-shadow", "ruleName": "Shadow 규칙", "matched": False, "mismatchFields": ["triggerId", "wouldFire", "reason", "targetSessionId", "nextRunAt"], "sideEffectsExecuted": False, "automationDecision": auto1, "legacyDecision": legacy2, "createdAt": "2026-12-29T00:01:00Z", "finishedAt": "2026-12-29T00:01:01Z"},
            {"runId": f"{LONG_RUN[:-4]}c2a3", "ruleId": "rule-shadow", "ruleName": "Shadow 규칙", "matched": None, "mismatchFields": [], "sideEffectsExecuted": False, "automationDecision": {"triggerId": "librarian", "wouldFire": False, "reason": None, "targetSessionId": None, "nextRunAt": None}, "legacyDecision": None, "createdAt": "2026-12-29T00:02:00Z", "finishedAt": None},
        ]
        return {"summary": {"total": 3, "matched": 1, "mismatched": 1, "uncompared": 1}, "comparisons": rows, "nextCursor": None}
    def sim_payload(self, body):
        event_type = body.get("eventType", ""); kill = bool(body.get("killSwitchActive")); hop = int(body.get("hop") or 0); max_hop = 5; base_facts = body.get("facts") or {}; targets = []
        if body.get("definition") is not None:
            definition = body["definition"]; targets = [("inline", body.get("name") or "Inline", definition.get("plane", "automation"), definition, True, "healthy", False)]
        elif body.get("ruleId"):
            rule = self.rules.get(body["ruleId"])
            if rule:
                definition = rule["revision"]["definition"]; targets = [(rule["id"], rule["name"], rule.get("plane") or definition.get("plane", "automation"), definition, bool(rule.get("enabled")), rule.get("healthState", "healthy"), False)]
        else:
            targets = [(r["id"], r["name"], r.get("plane") or r["revision"]["definition"].get("plane", "automation"), r["revision"]["definition"], bool(r.get("enabled")), r.get("healthState", "healthy"), True) for r in self.visible_rules(body.get("folderId"))]
        results = []
        for rid, name, plane, definition, enabled, health, require_match in targets:
            triggers = [definition.get("trigger")] + list(definition.get("additionalTriggers") or []); trigger = next((t for t in triggers if t and t.get("type") != "interval" and t.get("event") == event_type), None)
            if trigger is None and require_match: continue
            facts = {**base_facts}
            if trigger is not None: facts["trigger.id"] = trigger.get("id")
            when = definition.get("when") or {}; matched = trigger is not None and p2_matched(when, facts, definition.get("onUnknown")); trace = []; p2_trace_when(when, facts, trace); action = (definition.get("then") or [{}])[0]; guard = plane == "guard"; suppress = None
            if not enabled: decision = "disabled"
            elif health == "tripped": decision = "tripped"
            elif not matched: decision = "no_match"
            elif guard: decision = "deny" if action.get("type") == "deny" else "allow"
            elif kill: decision, suppress = "suppressed", "kill_switch"
            elif hop > max_hop: decision, suppress = "suppressed", "hop_limit"
            else: decision = "match"
            results.append({"ruleId": rid, "ruleName": name, "plane": plane, "enabled": enabled, "decision": decision, "matched": matched, "guardProtected": guard, "factsEvaluated": len(trace), "predicateTrace": trace, "safety": {"plane": plane, "killSwitchActive": kill, "guardProtected": guard, "hop": hop, "maxHop": max_hop, "withinHopLimit": hop <= max_hop, "suppressReason": suppress}, "plannedAction": action, "guidance": action.get("guidance") if action.get("type") == "deny" else None})
        return {"evaluatedAt": "2026-12-30T00:00:00Z", "eventType": event_type, "killSwitchActive": kill, "results": results}
    def _decide(self, rid, rev_id, status, reason):
        rule = self.rules[rid]; revs = self.revisions[rid]; target = next(item for item in revs if item["revisionId"] == rev_id); target["status"] = status; target["reason"] = reason or None
        if status == "approved":
            target["approvedAt"] = "2026-12-19T13:00:00Z"; target["approvedByUserId"] = "user-qa"; rule["activeRevisionId"] = rev_id; rule["revision"] = target; d = target["definition"]
            rule["plane"] = d.get("plane", "automation"); rule["processStage"] = d.get("processStage"); rule["requireApproval"] = bool(d.get("requireApproval"))
        rule["version"] = int(rule.get("version", 0)) + 1
        if rule.get("pendingProposalCount", 0) > 0: rule["pendingProposalCount"] -= 1
        remaining = [item for item in revs if item["status"] == "proposed"]; rule["latestProposal"] = remaining[0] if remaining else None
        return {"rule": rule, "revision": target}
    def _bump_active(self, rid, number, definition, created):
        rev = c.revision(rid, number, definition, "approved", created); rev["baseRevisionId"] = "rule-pending-rev-2"; self.revisions[rid].insert(0, rev); rule = self.rules[rid]
        rule["activeRevisionId"] = rev["revisionId"]; rule["revision"] = rev; rule["version"] = int(rule.get("version", 0)) + 1
        rule["plane"] = definition.get("plane", "automation"); rule["processStage"] = definition.get("processStage"); rule["requireApproval"] = bool(definition.get("requireApproval")); return rev
    def diff_payload(self, rid, rev_id):
        revs = self.revisions.get(rid, []); revision = next(item for item in revs if item["revisionId"] == rev_id); rule = self.rules[rid]; base_id = revision.get("baseRevisionId")
        base = next((item for item in revs if item["revisionId"] == base_id), None) if base_id else None
        return {"revision": revision, "baseRevision": base, "currentActiveRevision": rule.get("revision"), "baseConflict": base_id != rule.get("activeRevisionId"), "changes": p2_changes((base or {}).get("definition", {}), revision["definition"])}
    def automation(self, route, method, path, query):
        tail = path[len("/api/settings/automation"):]; body = route.request.post_data_json if route.request.post_data else None
        if method == "PUT" and re.fullmatch(r"/rules/[^/]+", tail): self.rule_puts.append((tail.split("/")[2], body or {}))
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
                if rid == "rule-pending" and rev_id == "rule-pending-rev-3":
                    rule = self.rules[rid]; active = rule["activeRevisionId"]
                    if not self.conflict_done:
                        self.conflict_done = True; newer = self._bump_active(rid, 4, p2_def("automation", "closing", "live", False, c.ACT, cooldown=2400), "2026-12-19T12:30:00Z")
                        return route.fulfill(status=409, json={"error": "BASE_REVISION_CONFLICT", "detail": "기준 리비전이 바뀌었습니다.",
                            "baseRevisionId": "rule-pending-rev-2", "currentActiveRevisionId": newer["revisionId"]})
                    expected = (body or {}).get("expectedBaseRevisionId")
                    if expected != active or (active == "rule-pending-rev-4" and not (body or {}).get("acknowledgeBaseConflict")):
                        return route.fulfill(status=409, json={"error": "BASE_REVISION_CONFLICT", "detail": "기준 리비전이 바뀌었습니다.",
                            "baseRevisionId": "rule-pending-rev-2", "currentActiveRevisionId": active})
                return route.fulfill(json=self._decide(rid, rev_id, "approved", (body or {}).get("reason")))
            if action == "reject" and method == "POST":
                self.reject_bodies.append(body or {})
                if self.reject_fail:
                    self.reject_fail = False; return route.fulfill(status=503, json={"detail": "거절하지 못했습니다."})
                return route.fulfill(json=self._decide(rid, rev_id, "rejected", (body or {}).get("reason")))
        return super().automation(route, method, path, query)
def tabs_one_row(workspace):
    boxes = workspace.evaluate("""root => { const tabs=[...root.querySelectorAll('.automation-rule-tabs [role=tab]')]; const bar=root.querySelector('.automation-rule-tabs .v3-folder-picker-tabs'); if(!tabs.length||!bar)return null; const b=bar.getBoundingClientRect(); return {bar:{left:b.left,right:b.right,width:b.width,height:b.height}, tabs:tabs.map(el=>{const r=el.getBoundingClientRect();return {top:r.top,height:r.height,left:r.left,right:r.right,width:r.width};})}; }""")
    if not boxes or boxes["tabs"][0]["width"] <= 0 or boxes["tabs"][0]["height"] <= 0: return
    tabs = boxes["tabs"]; assert len(tabs) == 4, len(tabs); bar = boxes["bar"]
    assert all(abs(b["top"] - tabs[0]["top"]) <= 1 for b in tabs), tabs; assert all(abs(b["height"] - tabs[0]["height"]) <= 1 for b in tabs), tabs; assert all(abs(b["width"] - tabs[0]["width"]) <= 1.5 for b in tabs), tabs; c.near(min(b["left"] for b in tabs), bar["left"], "탭 줄 왼쪽", 1); c.near(max(b["right"] for b in tabs), bar["right"], "탭 줄 오른쪽", 1)
c.assert_rule_tabs_one_row = tabs_one_row
def cap(page, ctx, name, target=None): path = Path(ctx["out"]) / f"extra-{name}-{ctx['width']}-{ctx['theme']}.png"; (target or page).screenshot(path=str(path)); return path
def open_p2_global(page, ctx, fake): c.prepare(page, ctx, fake); dialog = page.locator('[data-slot="dialog-popup"].config-dialog'); return dialog, c.goto_global(page, ctx, dialog)
def scroll_detail(ws, selector, offset=0): ws.evaluate("""(root, arg) => { const [selector, offset]=arg; const d=root.querySelector('[data-testid="automation-detail"]'); const t=root.querySelector(selector); if(!d||!t)return; const a=d.getBoundingClientRect(), b=t.getBoundingClientRect(); d.scrollTop = Math.max(0, d.scrollTop + b.top - a.top - offset); }""", [selector, offset])
def select_rule(ws, rid, name): row = ws.locator(f'[data-rule-id="{rid}"] [data-settings-list-row]'); expect(row).to_be_visible(timeout=10000); row.click(); expect(ws.get_by_test_id("automation-detail")).to_be_visible(timeout=10000); expect(ws.locator(".automation-rule-detail header h3")).to_have_text(name, timeout=10000); expect(ws.get_by_role("tab", name="편집", exact=True)).to_be_visible(timeout=10000)
def open_tab(ws, label): ws.get_by_role("tab", name=label, exact=True).click()
def open_revisions(ws): open_tab(ws, "리비전"); expect(ws.get_by_test_id("automation-revisions")).to_be_visible(timeout=10000); expect(ws.get_by_test_id("automation-revision-row")).to_have_count(4, timeout=10000)
def open_diff(ws, rev_id): row = ws.locator(f'[data-testid="automation-revision-row"][data-revision-id="{rev_id}"]'); expect(row).to_be_visible(timeout=10000); row.get_by_role("button", name="전후 비교", exact=True).click(); diff = ws.get_by_test_id("automation-proposal-diff"); expect(diff).to_be_visible(timeout=10000); return diff
def runs_view(page, ws, label): views = ws.get_by_test_id("automation-runs-views"); expect(views).to_be_visible(timeout=10000); views.get_by_role("button", name=label, exact=True).click()
def open_shadow(page, ctx, fake): dialog, ws = open_p2_global(page, ctx, fake); c.ready(ws); select_rule(ws, "rule-shadow", "Shadow 규칙"); open_tab(ws, "실행 이력"); expect(ws.get_by_test_id("automation-runs")).to_be_visible(timeout=10000); return dialog, ws
def focus_is(page, testid): c.wait_focus(page, f"""() => document.activeElement?.getAttribute('data-testid') === {testid!r}""")
def switch_align(ws, row_sel, ref_sel, label): d = ws.evaluate("""(root, [rowSel, refSel]) => { const B=e=>{const r=e.getBoundingClientRect();return {l:r.left,t:r.top,r:r.right,b:r.bottom,cy:r.top+r.height/2,w:r.width,h:r.height}}; const row=root.querySelector(rowSel), ref=root.querySelector(refSel); if(!row||!ref)return null; return {sw:B(row.querySelector('[role=switch]')), ctrl:B(row.querySelector('.automation-switch-control')), lab:B(row.querySelector('.automation-label')), ref:B(ref)}; }""", [row_sel, ref_sel]); assert d, (label, row_sel, ref_sel); c.near(d["ctrl"]["r"], d["ref"]["r"], f"{label} 스위치 오른쪽 끝", 1); c.near(d["sw"]["cy"], d["lab"]["cy"], f"{label} 첫 줄 중심", 2.5); assert d["lab"]["t"] - 1 <= d["sw"]["cy"] <= d["lab"]["b"] + 3, (label, d)
def check_sim(ws, decision, badge, label, trace_texts=(), safety=(), action=(), scenario=None):
    result = ws.get_by_test_id("automation-sim-result"); expect(result).to_have_count(1, timeout=10000); expect(result).to_have_attribute("data-decision", decision); assert result.locator(".automation-sim-stage").count() == 4
    if scenario: expect(result.get_by_test_id("automation-sim-result-scenario")).to_have_text(f"시나리오: {scenario}")
    head = result.locator(".automation-sim-result-head"); assert head.locator("[data-slot=badge]").count() == 0
    for text in trace_texts: expect(result.get_by_test_id("automation-sim-stage-facts")).to_contain_text(text)
    stage_d = result.get_by_test_id("automation-sim-stage-decision"); expect(stage_d).to_contain_text(badge); expect(stage_d).to_contain_text(label)
    for text in safety: expect(result.get_by_test_id("automation-sim-stage-safety")).to_contain_text(text)
    for text in action: expect(result.get_by_test_id("automation-sim-stage-action")).to_contain_text(text)
    return result
def sim_setup(page, ctx, ws, *, shrink=False):
    select_rule(ws, "rule-sim", "시뮬레이션 규칙"); badges = ws.get_by_test_id("automation-rule-badges")
    for text in ("Automation", "실패 대응"): expect(badges).to_contain_text(text)
    expect(ws.get_by_test_id("automation-process-stage-badge")).to_have_text("실패 대응"); link = ws.get_by_test_id("automation-process-link"); expect(link).to_have_attribute("href", "/process?ruleId=rule-sim"); expect(link).to_have_attribute("aria-label", "프로세스 관제에서 보기"); expect(link).to_contain_text("프로세스 관제에서 보기")
    page.evaluate("""() => { window.__p2Nav = null; window.history.pushState = (state, title, url) => { window.__p2Nav = String(url); }; const dispatch = window.dispatchEvent.bind(window); window.dispatchEvent = (ev) => ev instanceof PopStateEvent ? true : dispatch(ev); }"""); link.click(); assert page.evaluate("window.__p2Nav") == "/process?ruleId=rule-sim"
    open_tab(ws, "시뮬레이션"); panel = ws.get_by_test_id("automation-simulation"); expect(panel).to_be_visible(); expect(panel.get_by_text("시나리오를 고르고 실행을 누르면 판정 결과가 여기에 표시됩니다.")).to_be_visible()
    scenario = panel.get_by_role("combobox", name="시나리오", exact=True); scenario.click(); options = page.get_by_role("option"); expect(options).to_have_count(5, timeout=10000); labels = [options.nth(i).inner_text().strip() for i in range(5)]
    assert labels == ["현재 규칙", "30일 3회 실패", "검수 미통과 차단", "홉 상한 억제", "비상 정지 중 Guard 보호"], labels; page.keyboard.press("Escape"); expect(options).to_have_count(0)
    c.wait_focus(page, """() => document.activeElement?.getAttribute('aria-label') === '시나리오'"""); c.choose_option(page, scenario, "30일 3회 실패"); panel.locator('input[aria-label="홉"]').fill("2")
    assert panel.locator('input[aria-label="사실 값(JSON)"]').input_value() == '{"card.linkedAs": null, "card.status": "open"}'; switch_align(ws, '.automation-sim-toggles .automation-switch-row', '[data-testid="automation-simulation"] [aria-label="시나리오"]', "시뮬레이션 비상 정지")
    ctrl = panel.locator(".automation-sim-controls button"); rb = ctrl.bounding_box(); refb = panel.locator('form [aria-label="사실 값(JSON)"]').bounding_box(); c.near(rb["x"] + rb["width"], refb["x"] + refb["width"], "시뮬레이션 실행 버튼 오른쪽 끝", 1)
    if shrink:
        original = page.viewport_size; page.set_viewport_size({"width": 640, "height": original["height"]}); page.wait_for_timeout(100); switch_align(ws, '.automation-sim-toggles .automation-switch-row', '[data-testid="automation-simulation"] [aria-label="시나리오"]', "시뮬레이션 비상 정지 640")
        rb = ctrl.bounding_box(); refb = panel.locator('form [aria-label="사실 값(JSON)"]').bounding_box(); c.near(rb["x"] + rb["width"], refb["x"] + refb["width"], "시뮬레이션 실행 버튼 오른쪽 끝 640", 1); scroll_detail(ws, '[data-testid="automation-simulation"]', 8); cap(page, {**ctx, "width": 640}, "sim-form"); c.layout(page, ws)
        page.set_viewport_size(original); page.wait_for_timeout(100)
    scroll_detail(ws, '[data-testid="automation-simulation"]', 8); cap(page, ctx, "sim-form"); return panel, scenario, ctrl
def shadow_widths(ws, page, ctx, label): data = ws.evaluate("""root => { const h=root.querySelector('.automation-shadow-head'), b=h?.querySelector('[data-slot=badge]'); if(!h||!b)return null; const hr=h.getBoundingClientRect(), br=b.getBoundingClientRect(); return {head:hr.width, badge:br.width, text:b.textContent}; }"""); assert data, label; assert data["badge"] < data["head"] - 1, f"{label}: 배지 폭 {data['badge']} < 부모 {data['head']}"; assert data["badge"] <= 320, (label, data); c.assert_no_overflow(page, ws)
def p2_stopped_guard(page, ctx):
    fake = P2Fake(global_stopped=True); dialog, ws = open_p2_global(page, ctx, fake); c.ready(ws); section = ws.get_by_test_id("automation-kill-switch"); expect(section).to_have_attribute("data-stopped", "true")
    desc = ws.get_by_test_id("automation-kill-description"); expect(desc).to_have_text("모든 폴더에서 비동기 반응(Automation)만 중단하고 동기 Guard는 보호를 유지합니다."); expect(ws.locator('[data-testid="automation-kill-description"]')).to_have_count(1)
    dm = desc.evaluate("el => { const s=getComputedStyle(el), p=el.closest('.automation-kill-switch-main').getBoundingClientRect(), h=el.parentElement.querySelector('.automation-kill-switch-head').getBoundingClientRect(), r=el.getBoundingClientRect(); return {w:r.width,pw:p.width,top:r.top,headBottom:h.bottom,break:s.wordBreak,wrap:s.overflowWrap,text:el.innerText}; }"); assert dm["break"] == "keep-all" and dm["wrap"] == "anywhere", dm; assert dm["top"] >= dm["headBottom"] - 1, dm
    if ctx["width"] == 390: assert dm["w"] >= dm["pw"] - 2, dm
    state = ws.get_by_test_id("automation-kill-state-row")
    for text in ("Guard 보호 중", "Automation 일시 정지", "3개", "5개"): expect(state).to_contain_text(text)
    st = state.inner_text(); assert "보호를 유지합니다" not in st and "일시 정지됩니다" not in st, st; assert ws.locator('[data-rule-id="rule-guard"]').inner_text().count("보호 중") == 1; cap(page, ctx, "kill-stopped")
    expect(ws.locator('[data-rule-id="rule-guard"]')).to_contain_text("보호 중"); expect(ws.locator('[data-rule-id="rule-long"]')).to_contain_text("보호 중"); expect(ws.locator('[data-rule-id="rule-shadow-guard"]')).to_contain_text("보호 중")
    auto = ws.locator('[data-rule-id="rule-auto"]'); expect(auto).to_contain_text("Automation · 시스템"); expect(auto).to_contain_text("일시 정지"); expect(auto).not_to_contain_text("보호 중")
    pending = ws.locator('[data-rule-id="rule-pending"]'); expect(pending).to_contain_text("승인 대기"); expect(pending).to_contain_text("일시 정지")
    off = ws.locator('[data-rule-id="rule-off"]'); expect(off).to_contain_text("비활성"); expect(off).not_to_contain_text("일시 정지"); expect(off).not_to_contain_text("보호 중")
    shadow = ws.locator('[data-rule-id="rule-shadow"]'); expect(shadow).to_contain_text("일시 정지"); expect(shadow).not_to_contain_text("보호 중"); tripped = ws.locator('[data-rule-id="rule-tripped"]'); expect(tripped).to_contain_text("일시 정지"); expect(tripped).to_contain_text("고장 정지")
    off_guard = ws.locator('[data-rule-id="rule-guard-off"]'); expect(off_guard).to_contain_text("비활성"); expect(off_guard).not_to_contain_text("보호 중"); expect(off_guard).not_to_contain_text("일시 정지"); filters = ws.get_by_test_id("automation-rule-filters")
    for label, count in [("Guard", 4), ("Automation", 6), ("활성", 8), ("비활성", 2), ("승인 대기", 1), ("전체", 10)]:
        button = filters.get_by_role("button", name=label, exact=True); button.click(); expect(ws.locator("[data-rule-id]")).to_have_count(count); expect(button).to_have_attribute("aria-pressed", "true")
    narrow = ws.get_attribute("data-detail-open") == "false"
    if narrow:
        pending_row = ws.locator('[data-rule-id="rule-pending"] [data-settings-list-row]'); pending_row.scroll_into_view_if_needed(); expect(ws.locator('[data-rule-id="rule-pending"]')).to_contain_text("제안 대기 규칙"); cap(page, ctx, "stopped-pending-list")
        ws.locator('[data-rule-id="rule-guard"] [data-settings-list-row]').click(); expect(ws.get_by_test_id("automation-detail")).to_be_visible(); cap(page, ctx, "stopped-guard-detail"); badges = ws.get_by_test_id("automation-rule-badges")
        for text in ("Guard", "보호 중", "검수"): expect(badges).to_contain_text(text)
        back = ws.get_by_test_id("automation-back"); back.click(); expect(ws.get_by_test_id("automation-detail")).to_be_hidden(); expect(ws.locator(".automation-list-rows")).to_be_visible()
        c.wait_focus(page, """() => document.activeElement?.closest('[data-rule-id]')?.getAttribute('data-rule-id') === 'rule-guard'"""); pending_row = ws.locator('[data-rule-id="rule-pending"] [data-settings-list-row]'); pending_row.scroll_into_view_if_needed()
        for rid in ("rule-shadow-guard", "rule-shadow", "rule-tripped"):
            row = ws.locator(f'[data-rule-id="{rid}"]'); row.scroll_into_view_if_needed(); expect(row).to_be_visible()
        c.layout(page, ws); c.assert_no_small_text(page, ws); c.assert_no_overflow(page, ws); c.assert_mobile_inputs(page, ws)
    else:
        for rid, name, shot, expected in [("rule-guard-off", "비활성 Guard 규칙", "kill-disabled-guard", "비활성"), ("rule-shadow-guard", "Shadow Guard 규칙", "kill-shadow-guard", "보호 중"), ("rule-off", "비활성 규칙", "kill-disabled-auto", "비활성")]:
            select_rule(ws, rid, name); badges = ws.get_by_test_id("automation-rule-badges"); expect(badges).to_contain_text(expected)
            if rid == "rule-shadow-guard": expect(badges).not_to_contain_text("일시 정지"); expect(badges).not_to_contain_text("비활성")
            else: expect(badges).not_to_contain_text("보호 중"); expect(badges).not_to_contain_text("일시 정지")
            scroll_detail(ws, '[data-testid="automation-rule-badges"]', 8); cap(page, ctx, shot)
        select_rule(ws, "rule-guard", "Guard 보호 규칙"); badges = ws.get_by_test_id("automation-rule-badges"); expect(badges).to_contain_text("보호 중"); state = ws.get_by_test_id("automation-kill-state-row")
        sw = ws.locator(".automation-rule-switch [role=switch]"); sw.click(); expect(badges).to_contain_text("비활성", timeout=5000); expect(badges).not_to_contain_text("보호 중"); expect(state).to_contain_text("2개", timeout=5000); expect(state).to_contain_text("5개"); scroll_detail(ws, '[data-testid="automation-rule-badges"]', 8); cap(page, ctx, "kill-toggled-off-badge")
        sw.click(); expect(badges).to_contain_text("보호 중", timeout=5000); expect(badges).not_to_contain_text("비활성"); expect(state).to_contain_text("3개", timeout=5000)
        pending_row = ws.locator('[data-rule-id="rule-pending"] [data-settings-list-row]'); pending_row.scroll_into_view_if_needed(); expect(ws.locator('[data-rule-id="rule-pending"]')).to_contain_text("승인 대기"); expect(ws.locator('[data-rule-id="rule-pending"]')).to_contain_text("일시 정지"); c.layout(page, ws); cap(page, ctx, "stopped-pending-list")
        select_rule(ws, "rule-pending", "제안 대기 규칙"); badges = ws.get_by_test_id("automation-rule-badges")
        expect(badges).to_contain_text("승인 대기"); expect(badges).to_contain_text("일시 정지"); scroll_detail(ws, '[data-testid="automation-rule-badges"]', 8); cap(page, ctx, "stopped-pending-detail")
        select_rule(ws, "rule-guard", "Guard 보호 규칙"); scroll_detail(ws, 'section[data-field-path="definition.plane"]', 12)
    return dialog
def p2_detail_simulate(page, ctx):
    fake = P2Fake(); dialog, ws = open_p2_global(page, ctx, fake); c.ready(ws); cap(page, ctx, "kill-normal"); original = page.viewport_size; ws.get_by_test_id("automation-list-new-rule").click(); expect(ws.locator("form.automation-editor")).to_be_visible(timeout=10000); adv = ws.locator('[data-testid="automation-advanced"]'); adv.locator("summary").click(); expect(adv).to_have_attribute("open", "", timeout=5000); on_unknown = ws.get_by_role("combobox", name="판정 불가 시", exact=True); expect(on_unknown).to_contain_text("허용"); expect(ws.get_by_test_id("automation-json-preview")).not_to_contain_text("onUnknown")
    c.choose_option(page, ws.get_by_role("combobox", name="실행 평면", exact=True), "Guard(동기 보호)"); expect(on_unknown).to_contain_text("거부"); expect(ws.get_by_test_id("automation-json-preview")).to_contain_text('"onUnknown": "deny"'); assert ws.get_by_role("combobox", name="동작 종류", exact=True).inner_text().strip() == "거부"; ws.locator('input[aria-label="이름"]').fill("새 Guard 규칙"); ws.locator('input[aria-label="차단 안내 문구 (필수)"]').fill("검토가 필요해 차단합니다.")
    scroll_detail(ws, '[data-testid="automation-advanced"]', 12); c.layout(page, ws); cap(page, ctx, "editor-new-guard"); ws.locator("form.automation-editor").get_by_role("button", name="만들기", exact=True).click(); expect(ws.locator(".automation-rule-detail header h3")).to_have_text("새 Guard 규칙", timeout=10000)
    assert len(fake.created_rules) == 1 and fake.created_rules[0]["definition"].get("onUnknown") == "deny" and fake.created_rules[0]["definition"].get("plane") == "guard" and fake.created_rules[0]["definition"].get("then") == [DENY_ACTION], fake.created_rules; ws.get_by_test_id("automation-back").click(); expect(ws.locator(".automation-list-rows")).to_be_visible(timeout=10000)
    panel, scenario, ctrl = sim_setup(page, ctx, ws, shrink=True); ctrl.click()
    check_sim(ws, "match", "PASS", "실행 예정", ("연결된 카드 관계", "목록에 포함", "기대: null, ci_fix", "실제: null", "통과"), ("평면: Automation(비동기 반응)", "비상 정지 꺼짐", "홉 2/5"), ("연결 카드 만들기", "에스컬레이션 카드"), "30일 3회 실패")
    result = ws.get_by_test_id("automation-sim-result"); text = result.inner_text(); assert "create_linked_card" not in text and "escalation" not in text and "card.work_failed" not in text, text
    body = fake.sim_bodies[-1]; assert body.get("ruleId") == "rule-sim" and body.get("eventType") == "card.work_failed" and body.get("scenarioId") == "three_failures", body
    assert body.get("hop") == 2 and body.get("includeFolderRules") is False and body.get("killSwitchActive") is False, body; assert body.get("facts") == {"card.linkedAs": None, "card.status": "open"} and "folderId" not in body, body
    scroll_detail(ws, '[data-testid="automation-sim-result"]', 12); cap(page, ctx, "sim-result"); c.layout(page, ws)
    if ctx["width"] == 390: c.assert_mobile_inputs(page, ws)
    ws.get_by_test_id("automation-back").click(); expect(ws.get_by_test_id("automation-detail")).to_be_hidden(); select_rule(ws, "rule-guard", "Guard 보호 규칙"); open_tab(ws, "시뮬레이션"); panel = ws.get_by_test_id("automation-simulation"); scenario = panel.get_by_role("combobox", name="시나리오", exact=True); c.choose_option(page, scenario, "현재 규칙")
    assert panel.locator('input[aria-label="사실 값(JSON)"]').input_value() == ""; panel.locator('input[aria-label="사실 값(JSON)"]').fill('{"card.linkedAs": null}'); panel.get_by_role("button", name="실행", exact=True).click()
    check_sim(ws, "deny", "PASS", "거부", ("연결된 카드 관계", "통과"), ("평면: Guard(동기 보호)", "비상 정지 꺼짐", "Guard 평면(비상 정지 시 보호 대상)", "홉 0/5"), ("거부", "안내: 검토가 필요해 차단합니다."), "현재 규칙")
    body = fake.sim_bodies[-1]; assert body.get("ruleId") == "rule-guard" and body.get("scenarioId") == "current" and body.get("killSwitchActive") is False and body.get("facts") == {"card.linkedAs": None} and "folderId" not in body, body; scroll_detail(ws, '[data-testid="automation-sim-result"]', 12); c.layout(page, ws); cap(page, ctx, "sim-guard-idle")
    ws.get_by_test_id("automation-back").click(); expect(ws.get_by_test_id("automation-detail")).to_be_hidden(); select_rule(ws, "rule-tripped", "실패 반복 규칙"); open_tab(ws, "시뮬레이션"); panel = ws.get_by_test_id("automation-simulation"); panel.locator('input[aria-label="사실 값(JSON)"]').fill('{"card.linkedAs": null}'); panel.get_by_role("button", name="실행", exact=True).click()
    check_sim(ws, "tripped", "PASS", "오류 중단", ("연결된 카드 관계", "통과"), ("평면: Automation(비동기 반응)", "비상 정지 꺼짐", "홉 0/5"), ("연결 카드 만들기",), "현재 규칙")
    body = fake.sim_bodies[-1]; assert body.get("ruleId") == "rule-tripped" and body.get("scenarioId") == "current" and body.get("killSwitchActive") is False and body.get("facts") == {"card.linkedAs": None}, body; scroll_detail(ws, '[data-testid="automation-sim-result"]', 12); c.layout(page, ws); cap(page, ctx, "sim-tripped")
    ws.get_by_test_id("automation-back").click(); expect(ws.get_by_test_id("automation-detail")).to_be_hidden(); select_rule(ws, "rule-sim", "시뮬레이션 규칙"); open_tab(ws, "편집"); scroll_detail(ws, 'section[data-field-path="definition.then"]', 12); action_type = ws.get_by_role("combobox", name="동작 종류", exact=True); c.choose_option(page, action_type, "세션 개입"); expect(ws.get_by_role("combobox", name="대상 세션", exact=True)).to_contain_text("카드 담당 세션"); expect(ws.locator('input[aria-label="메시지 틀 (필수)"]')).to_be_visible(); expect(ws.locator('input[aria-label="카드당 실행 한도"]')).to_be_visible(); expect(ws.locator('[data-field-path="definition.then.0.deliveryIntent"]')).to_contain_text("다음 턴까지 유지해 전달"); assert not ws.evaluate("""(root, paths) => paths.filter(p => root.querySelector(`[data-field-path="${p}"]`))""", ["definition.then.0.linkType", "definition.then.0.assigneeBinding", "definition.then.0.handoffTemplate", "definition.then.0.keepWorktree", "definition.then.0.guidance", "definition.then.0.questionTitleTemplate", "definition.then.0.options"]); scroll_detail(ws, 'section[data-field-path="definition.then"]', 12); cap(page, ctx, "editor-intervene-action"); c.assert_mobile_inputs(page, ws); c.assert_no_overflow(page, ws); page.set_viewport_size({"width": 1440, "height": original["height"]}); page.wait_for_timeout(100); scroll_detail(ws, 'section[data-field-path="definition.then"]', 12); cap(page, {**ctx, "width": 1440}, "editor-intervene-action")
    c.choose_option(page, action_type, "카드 재배정"); expect(ws.get_by_role("combobox", name="담당 바인딩", exact=True)).to_be_visible(); expect(ws.locator('input[aria-label="인계 메시지 틀"]')).to_be_visible(); checks = ws.locator('[data-field-path="definition.then.0.keepWorktree"]'); expect(checks).to_contain_text("작업트리 유지"); expect(checks).to_contain_text("검수 횟수 유지"); assert checks.get_by_role("checkbox").count() == 2; assert not ws.evaluate("""(root, paths) => paths.filter(p => root.querySelector(`[data-field-path="${p}"]`))""", ["definition.then.0.linkType", "definition.then.0.targetBinding", "definition.then.0.messageTemplate", "definition.then.0.cardLimit", "definition.then.0.deliveryIntent", "definition.then.0.guidance", "definition.then.0.questionTitleTemplate", "definition.then.0.options"]); scroll_detail(ws, 'section[data-field-path="definition.then"]', 12); cap(page, {**ctx, "width": 1440}, "editor-reassign-action"); page.set_viewport_size({"width": 390, "height": original["height"]}); page.wait_for_timeout(100); scroll_detail(ws, 'section[data-field-path="definition.then"]', 12); cap(page, ctx, "editor-reassign-action"); c.assert_mobile_inputs(page, ws); c.assert_no_overflow(page, ws); return dialog
def p2_simulate_all(page, ctx):
    fake = P2Fake(); dialog, ws = open_p2_global(page, ctx, fake); c.ready(ws); cap(page, ctx, "kill-normal")
    panel, scenario, ctrl = sim_setup(page, ctx, ws); ctrl.click()
    check_sim(ws, "match", "PASS", "실행 예정", ("연결된 카드 관계", "목록에 포함", "기대: null, ci_fix", "실제: null", "통과"), ("평면: Automation(비동기 반응)", "비상 정지 꺼짐", "홉 2/5"), ("연결 카드 만들기", "에스컬레이션 카드"), "30일 3회 실패"); result = ws.get_by_test_id("automation-sim-result"); text = result.inner_text(); assert "create_linked_card" not in text and "escalation" not in text and "card.work_failed" not in text, text
    body = fake.sim_bodies[-1]; assert body.get("ruleId") == "rule-sim" and body.get("eventType") == "card.work_failed" and body.get("scenarioId") == "three_failures", body
    assert body.get("hop") == 2 and body.get("includeFolderRules") is False and body.get("killSwitchActive") is False, body; assert body.get("facts") == {"card.linkedAs": None, "card.status": "open"} and "folderId" not in body, body
    scroll_detail(ws, '[data-testid="automation-sim-result"]', 12); cap(page, ctx, "sim-result"); c.layout(page, ws)
    c.choose_option(page, scenario, "홉 상한 억제"); expect(ws.get_by_test_id("automation-sim-result")).to_have_count(0); expect(panel.get_by_text("시나리오를 고르고 실행을 누르면 판정 결과가 여기에 표시됩니다.")).to_be_visible(); scroll_detail(ws, '[data-testid="automation-simulation"]', 8); cap(page, ctx, "sim-cleared")
    ctrl.click(); check_sim(ws, "suppressed", "PASS", "억제(전파 상한)", ("연결된 카드 관계", "통과"), ("평면: Automation(비동기 반응)", "홉 6/5", "hop 상한을 넘어 억제됩니다.", "억제 사유: 홉 상한 초과"), ("연결 카드 만들기",), "홉 상한 억제"); assert fake.sim_bodies[-1].get("hop") == 6 and fake.sim_bodies[-1].get("scenarioId") == "hop_limit"; scroll_detail(ws, '[data-testid="automation-sim-result"]', 12); cap(page, ctx, "sim-hop-limit")
    c.choose_option(page, scenario, "30일 3회 실패"); facts = panel.locator('input[aria-label="사실 값(JSON)"]'); facts.fill("{not json"); count = len(fake.sim_bodies); ctrl.click()
    expect(panel.get_by_text("사실 값은 JSON 객체여야 합니다.")).to_be_visible(); expect(ws.get_by_test_id("automation-sim-result")).to_have_count(0); assert len(fake.sim_bodies) == count; cap(page, ctx, "sim-facts-error")
    facts.fill('{"card.linkedAs": "other"}'); ctrl.click(); check_sim(ws, "no_match", "FAIL", "조건 불일치", ("연결된 카드 관계", "기대: null, ci_fix", "실제: other", "불일치"), ("평면: Automation(비동기 반응)", "홉 0/5"), ("연결 카드 만들기",), "30일 3회 실패"); scroll_detail(ws, '[data-testid="automation-sim-result"]', 12); cap(page, ctx, "sim-no-match")
    c.choose_option(page, scenario, "30일 3회 실패"); panel.get_by_role("switch", name="비상 정지 상태", exact=True).click(); ctrl.click(); check_sim(ws, "suppressed", "PASS", "일시 정지(비상 정지)", ("연결된 카드 관계", "통과"), ("비상 정지 켜짐", "억제 사유: 비상 정지"), ("연결 카드 만들기",), "30일 3회 실패")
    scroll_detail(ws, '[data-testid="automation-sim-result"]', 12); c.layout(page, ws); cap(page, ctx, "sim-paused")
    select_rule(ws, "rule-guard", "Guard 보호 규칙"); open_tab(ws, "시뮬레이션"); panel = ws.get_by_test_id("automation-simulation"); expect(panel).to_be_visible(); scenario = panel.get_by_role("combobox", name="시나리오", exact=True); c.choose_option(page, scenario, "비상 정지 중 Guard 보호")
    assert panel.locator('input[aria-label="홉"]').input_value() == "0" and panel.locator('input[aria-label="사실 값(JSON)"]').input_value() == '{"card.linkedAs": null}'; expect(panel.get_by_role("switch", name="비상 정지 상태", exact=True)).to_have_attribute("aria-checked", "true")
    panel.get_by_role("button", name="실행", exact=True).click(); check_sim(ws, "deny", "PASS", "거부", ("연결된 카드 관계", "목록에 포함", "기대: null, ci_fix", "실제: null", "통과"), ("평면: Guard(동기 보호)", "비상 정지 켜짐", "비상 정지에도 Guard 보호 중", "홉 0/5"), ("거부", "안내: 검토가 필요해 차단합니다."), "비상 정지 중 Guard 보호")
    body = fake.sim_bodies[-1]; assert body.get("scenarioId") == "kill_switch_guard" and body.get("killSwitchActive") is True and body.get("eventType") == "card.work_failed" and body.get("hop") == 0, body
    assert body.get("facts") == {"card.linkedAs": None} and "folderId" not in body, body; scroll_detail(ws, '[data-testid="automation-sim-result"]', 12); c.layout(page, ws); cap(page, ctx, "sim-guard")
    select_rule(ws, "rule-sim", "시뮬레이션 규칙"); open_tab(ws, "편집"); fake.hold_sim = True; open_tab(ws, "시뮬레이션")
    panel = ws.get_by_test_id("automation-simulation"); expect(panel).to_be_visible(); scenario = panel.get_by_role("combobox", name="시나리오", exact=True); c.choose_option(page, scenario, "30일 3회 실패"); panel.get_by_role("button", name="실행", exact=True).click(); loading = ws.get_by_test_id("automation-sim-loading")
    expect(loading).to_be_visible(timeout=10000); expect(loading).to_contain_text("시뮬레이션을 실행하는 중…"); expect(panel.get_by_role("button", name="실행 중…", exact=True)).to_be_disabled(); scroll_detail(ws, '[data-testid="automation-sim-loading"]', 40); c.layout(page, ws); cap(page, ctx, "sim-loading"); return dialog
def p2_shadow(page, ctx):
    fake = P2Fake(); dialog, ws = open_shadow(page, ctx, fake); assert not fake.shadow_params, fake.shadow_params; runs_view(page, ws, "Shadow 비교")
    shadow = ws.get_by_test_id("automation-shadow"); expect(shadow).to_be_visible(timeout=10000); expect(shadow.get_by_test_id("automation-shadow-summary")).to_have_text("비교 3건 중 일치 1건, 불일치 1건, 미비교 1건입니다."); expect(shadow).to_contain_text("실제 부작용 없음")
    expect(shadow.get_by_test_id("automation-shadow-row")).to_have_count(3); assert shadow.get_by_test_id("automation-shadow-side-effects").count() == 1
    match = shadow.locator(f'[data-run-id="{LONG_RUN}"]'); expect(match).to_have_attribute("data-matched", "true"); expect(match).to_contain_text("일치")
    mismatch = shadow.locator(f'[data-run-id="{LONG_RUN[:-4]}c2a2"]'); expect(mismatch).to_have_attribute("data-matched", "false"); expect(mismatch).to_contain_text("불일치"); expect(mismatch.get_by_test_id("automation-shadow-fields")).to_have_text("불일치 필드: 트리거 기준, 실행 여부, 판단 사유, 대상 세션, 다음 예정 시각")
    for raw in ("decision","plannedAction","triggerId","wouldFire","reason","targetSessionId","nextRunAt","triggerKind","sessionId","regularAt","extraAt","hasPendingReply"): assert raw not in shadow.inner_text(), raw
    none = shadow.locator(f'[data-run-id="{LONG_RUN[:-4]}c2a3"]'); expect(none).to_have_attribute("data-matched", "null"); expect(none).to_contain_text("미비교"); assert fake.shadow_params and fake.shadow_params[0].get("ruleId") == ["rule-shadow"] and fake.shadow_params[0].get("limit") == ["50"], fake.shadow_params
    scroll_detail(ws, '[data-testid="automation-shadow"]', 8); c.layout(page, ws); original = page.viewport_size
    for width in (1440, 640, 390):
        if width != original["width"]:
            page.set_viewport_size({"width": width, "height": original["height"]}); page.wait_for_timeout(100)
        expect(shadow).to_be_visible(); shadow_widths(ws, page, ctx, f"shadow-{width}"); scroll_detail(ws, '[data-testid="automation-shadow"]', 8); cap(page, ctx, f"shadow-{width}"); c.layout(page, ws)
        if width == 390: c.assert_mobile_inputs(page, ws)
    page.set_viewport_size(original); page.wait_for_timeout(100)
    fake.side_effects = True; runs_view(page, ws, "실행 이력"); runs_view(page, ws, "Shadow 비교"); expect(ws.get_by_test_id("automation-shadow")).to_contain_text("부작용 실행 있음", timeout=10000); cap(page, ctx, "shadow-side-effects")
    fake.side_effects = False; runs_view(page, ws, "실행 이력"); runs_view(page, ws, "Shadow 비교"); expect(ws.get_by_test_id("automation-shadow")).to_contain_text("실제 부작용 없음", timeout=10000)
    scroll_detail(ws, '[data-testid="automation-shadow"]', 8); cap(page, ctx, "shadow-full"); ws.get_by_test_id("automation-detail").evaluate("el => { el.scrollTop = 0; }"); c.layout(page, ws)
    if ctx["theme"] == "dark":
        fake.shadow_fail = True; runs_view(page, ws, "실행 이력"); runs_view(page, ws, "Shadow 비교"); error = ws.get_by_test_id("automation-shadow-error"); expect(error).to_be_visible(timeout=10000); expect(error).to_contain_text("Shadow 비교를 불러오지 못했습니다. shadow down")
        before = len(fake.shadow_params); error.get_by_role("button", name="다시 시도", exact=True).click(); expect(ws.get_by_test_id("automation-shadow")).to_be_visible(timeout=10000); assert len(fake.shadow_params) > before, fake.shadow_params; assert all(p.get("ruleId") == ["rule-shadow"] and p.get("limit") == ["50"] for p in fake.shadow_params), fake.shadow_params
        fake.shadow_fail = True; runs_view(page, ws, "실행 이력"); runs_view(page, ws, "Shadow 비교"); error = ws.get_by_test_id("automation-shadow-error"); expect(error).to_be_visible(timeout=10000); scroll_detail(ws, '[data-testid="automation-shadow-error"]', 8); c.layout(page, ws); cap(page, ctx, "shadow-error")
        fake.shadow_fail = False; fake.empty_shadow = True; runs_view(page, ws, "실행 이력"); runs_view(page, ws, "Shadow 비교"); shadow = ws.get_by_test_id("automation-shadow"); expect(shadow).to_be_visible(timeout=10000)
        expect(shadow).to_have_text("Shadow 비교 기록이 없습니다."); assert shadow.locator("p").count() == 1; expect(shadow.get_by_test_id("automation-shadow-summary")).to_have_count(0); expect(shadow.get_by_test_id("automation-shadow-side-effects")).to_have_count(0); expect(shadow.get_by_test_id("automation-shadow-row")).to_have_count(0); scroll_detail(ws, '[data-testid="automation-shadow"]', 8); c.layout(page, ws); cap(page, ctx, "shadow-empty")
        page.set_viewport_size({"width": 390, "height": original["height"]}); page.wait_for_timeout(100); expect(shadow).to_have_text("Shadow 비교 기록이 없습니다."); assert shadow.locator("p").count() == 1; scroll_detail(ws, '[data-testid="automation-shadow"]', 8); cap(page, {**ctx, "width": 390}, "shadow-empty"); c.layout(page, ws); page.set_viewport_size(original); page.wait_for_timeout(100)
        fake.empty_shadow = False; fake.hold_shadow = True; runs_view(page, ws, "실행 이력"); runs_view(page, ws, "Shadow 비교"); loading = ws.get_by_test_id("automation-shadow-loading"); expect(loading).to_be_visible(timeout=10000); expect(loading).to_contain_text("Shadow 비교를 불러오는 중…"); scroll_detail(ws, '[data-testid="automation-shadow-loading"]', 40); c.layout(page, ws); cap(page, ctx, "shadow-loading")
    return dialog
def p2_proposal_diff(page, ctx):
    fake = P2Fake(); dialog, ws = open_p2_global(page, ctx, fake); c.ready(ws); original = page.viewport_size; select_rule(ws, "rule-pending", "제안 대기 규칙"); open_revisions(ws)
    rows = ws.get_by_test_id("automation-revision-row"); expect(rows.first).to_have_attribute("data-revision-id", "rule-pending-rev-9"); expect(rows.first).to_have_attribute("data-proposed", "true")
    row3 = ws.locator('[data-testid="automation-revision-row"][data-revision-id="rule-pending-rev-3"]'); expect(row3).to_have_attribute("data-proposed", "true"); expect(row3).to_contain_text("승인을 기다리는 제안입니다."); diff = open_diff(ws, "rule-pending-rev-3")
    expect(diff.get_by_test_id("automation-proposal-base")).to_have_text("기준 리비전 v2"); expect(diff.get_by_test_id("automation-proposal-current")).to_have_text("현재 v2"); expect(diff).to_contain_text("변경 내용"); changes = diff.locator(".automation-diff-change"); expect(changes).to_have_count(11)
    fields = ["실행 평면", "트리거", "추가 트리거", "실행 모드", "조건", "판정 불가 시", "승인 필요", "연결 업무 단계", "액션", "쿨다운(초)", "일일 최대 실행"]
    values = [("Automation(비동기 반응)", "Guard(동기 보호)"), ("카드 이벤트 · 카드 작업 실패 · 트리거 ID: failed", "카드 이벤트 · 카드 상태 진입 · 트리거 ID: entered"), ("없음", "임계값 · 카드 작업 실패 · 트리거 ID: failed-again · 임계값: 2 · 기간: 7일 · 중복 기준: terminationKey\n카드 이벤트 · 카드 취소 · 트리거 ID: sweep · 쿨다운: 300초 · 억제 시: 합치기"), ("실시간 실행", "Shadow(비교만)"), ("연결된 카드 관계 목록에 포함 null, ci_fix", "모두 일치: 카드 상태 같음 review, 연결된 카드 관계 목록에 포함 null, ci_fix"), ("허용 (기본값)", "거부"), ("거짓", "참"), ("마감", "검수"), ("연결 카드 만들기 · 링크 종류: 에스컬레이션 카드 · 완료로 볼 상태: 완료, 취소 · 담당 바인딩: 분류 에이전트 · 대상 폴더: 원본 폴더 · 종료 동작: 거짓", "거부 · 차단 안내 문구: 검토가 필요해 차단합니다."), ("1200초", "900초"), ("하루 5회", "하루 8회")]
    for i, label in enumerate(fields):
        expect(changes.nth(i).locator(".automation-diff-field")).to_have_text(label); expect(changes.nth(i).locator(".automation-diff-side-label").nth(0)).to_have_text("변경 전"); expect(changes.nth(i).locator(".automation-diff-side-label").nth(1)).to_have_text("변경 후"); pres = changes.nth(i).locator("pre"); expect(pres.nth(0)).to_have_text(values[i][0]); expect(pres.nth(1)).to_have_text(values[i][1]); expect(pres.nth(0)).to_have_attribute("data-v3-selectable-content", "true")
    text = diff.inner_text()
    for raw in ("scopeKind", "folderId", "card.work_failed", "card.status_entered", "closing", "requireApproval", "additionalTriggers", "onUnknown", "maxPerDay", "cooldownSeconds", '"automation"', '"guard"', '"live"', '"shadow"', "true", "false", "terminal"): assert raw not in text, (raw, text)
    expect(diff.locator("pre")).to_have_count(22); approve = diff.get_by_test_id("automation-proposal-approve"); reject = diff.get_by_test_id("automation-proposal-reject"); expect(approve).to_be_enabled(); expect(reject).to_be_enabled()
    assert reject.bounding_box()["x"] < approve.bounding_box()["x"]; c.near(approve.bounding_box()["x"] + approve.bounding_box()["width"], diff.locator(".automation-proposal-actions").bounding_box()["x"] + diff.locator(".automation-proposal-actions").bounding_box()["width"], "승인 버튼 오른쪽 끝", 1); assert c.user_select(diff.locator("pre").first) == "text"
    scroll_detail(ws, '[data-testid="automation-proposal-diff"]', 8); c.drag_selected(page, diff.locator("pre").first, "Automation(비동기 반응)", "전후 비교 값"); c.clear_selection(page); c.layout(page, ws); scroll_detail(ws, '.automation-diff-change[data-field="onUnknown"]', 12); cap(page, ctx, "proposal-onunknown")
    page.set_viewport_size({"width": 390, "height": original["height"]}); page.wait_for_timeout(100); expect(diff).to_be_visible(); assert diff.locator(".automation-diff-change").count() == 11 and "scopeKind" not in diff.inner_text()
    assert reject.bounding_box()["x"] < approve.bounding_box()["x"]; c.near(approve.bounding_box()["x"] + approve.bounding_box()["width"], diff.locator(".automation-proposal-actions").bounding_box()["x"] + diff.locator(".automation-proposal-actions").bounding_box()["width"], "승인 버튼 오른쪽 끝", 1)
    scroll_detail(ws, '[data-testid="automation-proposal-diff"]', 8); cap(page, {**ctx, "width": 390}, "proposal-diff"); c.assert_mobile_inputs(page, ws); c.layout(page, ws); scroll_detail(ws, '.automation-diff-change[data-field="onUnknown"]', 12); cap(page, {**ctx, "width": 390}, "proposal-onunknown")
    page.set_viewport_size(original); page.wait_for_timeout(100); fake.hold_diff = True; row9 = ws.locator('[data-testid="automation-revision-row"][data-revision-id="rule-pending-rev-9"]'); row9.get_by_role("button", name="전후 비교", exact=True).click()
    loading = ws.get_by_test_id("automation-proposal-diff-loading"); expect(loading).to_be_visible(timeout=10000); expect(loading).to_contain_text("리비전을 불러오는 중…"); scroll_detail(ws, '[data-testid="automation-proposal-diff-loading"]', 8); c.layout(page, ws); cap(page, ctx, "proposal-loading"); fake.hold_diff = False; diff = open_diff(ws, "rule-pending-rev-3"); expect(diff).to_contain_text("판정 불가 시"); expect(diff.locator("pre")).to_have_count(22); scroll_detail(ws, '[data-testid="automation-proposal-diff"]', 8); return None
def check_conflict_diff(diff):
    expect(diff.get_by_test_id("automation-proposal-compare-note")).to_have_text("현재 활성 판(v4)과 제안을 비교합니다."); changes = diff.locator(".automation-diff-change"); expect(changes).to_have_count(11)
    for i in range(11): expect(changes.nth(i).locator(".automation-diff-side-label").nth(0)).to_have_text("변경 전 · 현재 활성 판 v4"); expect(changes.nth(i).locator(".automation-diff-side-label").nth(1)).to_have_text("변경 후")
    by = {changes.nth(i).get_attribute("data-field"): changes.nth(i) for i in range(11)}; expect(by["cooldownSeconds"].locator("pre").nth(0)).to_have_text("2400초"); expect(by["cooldownSeconds"].locator("pre").nth(1)).to_have_text("900초"); expect(by["maxPerDay"].locator("pre").nth(0)).to_have_text("하루 5회"); expect(by["maxPerDay"].locator("pre").nth(1)).to_have_text("하루 8회"); assert "1200초" not in diff.inner_text()
def proposal_conflict_state(page, ctx, unique):
    fake = P2Fake(); dialog, ws = open_p2_global(page, ctx, fake); c.ready(ws); select_rule(ws, "rule-pending", "제안 대기 규칙"); open_revisions(ws); diff = open_diff(ws, "rule-pending-rev-3")
    approve = diff.get_by_test_id("automation-proposal-approve"); reject = diff.get_by_test_id("automation-proposal-reject"); scroll_detail(ws, '[data-testid="automation-proposal-diff"]', 8); scroll_detail(ws, '[data-testid="automation-proposal-actions"]', 120) if False else None
    approve.scroll_into_view_if_needed(); actions = diff.locator(".automation-proposal-actions"); c.near(approve.bounding_box()["x"] + approve.bounding_box()["width"], actions.bounding_box()["x"] + actions.bounding_box()["width"], "승인 버튼 오른쪽 끝", 1); cap(page, ctx, f"{unique}-proposal-actions")
    approve.click(); confirm = diff.get_by_test_id("automation-decision-confirm"); expect(confirm).to_be_visible(); expect(confirm).to_have_attribute("aria-label", "이 제안을 승인할까요?")
    reason = confirm.get_by_role("textbox", name="승인 사유"); expect(reason).to_be_focused(); reason.fill("확인"); cap(page, ctx, f"{unique}-proposal-confirm")
    confirm.get_by_test_id("automation-decision-confirm-submit").click(); conflict = diff.get_by_test_id("automation-proposal-conflict"); expect(conflict).to_be_visible(timeout=10000); focus_is(page, "automation-proposal-recheck"); assert page.evaluate("document.activeElement?.closest('[data-testid=automation-proposal-diff]') !== null")
    expect(conflict.locator("p")).to_have_text("기준 리비전이 바뀌어 승인할 수 없습니다. 최신 변경분을 다시 확인하세요."); expect(approve).to_be_disabled(); expect(reject).to_be_enabled(); expect(confirm).to_have_count(0); assert fake.approve_bodies[0] == {"expectedBaseRevisionId": "rule-pending-rev-2", "reason": "확인"}, fake.approve_bodies; check_conflict_diff(diff)
    expect(diff.get_by_test_id("automation-proposal-base")).to_have_text("기준 리비전 v2"); expect(diff.get_by_test_id("automation-proposal-current")).to_have_text("현재 v4")
    visible = ws.evaluate("""root => { const d=root.querySelector('[data-testid="automation-detail"]').getBoundingClientRect(), c=root.querySelector('[data-testid="automation-proposal-conflict"]').getBoundingClientRect(), r=root.querySelector('[data-testid="automation-proposal-recheck"]').getBoundingClientRect(); return {ct:c.top, cb:c.bottom, rt:r.top, rb:r.bottom, dt:d.top, db:d.bottom}; }"""); assert visible["ct"] >= visible["dt"] - 1 and visible["rb"] <= visible["db"] + 1, visible
    cap(page, ctx, f"{unique}-proposal-conflict-unscrolled"); scroll_detail(ws, ".automation-proposal-actions", 8); expect(approve).to_be_disabled(); cap(page, ctx, f"{unique}-proposal-locked-actions"); recheck = diff.get_by_test_id("automation-proposal-recheck"); recheck.click(); expect(diff.get_by_test_id("automation-proposal-notice")).to_have_text("현재 v4 기준으로 다시 확인했습니다.", timeout=10000)
    expect(conflict).to_have_count(0); expect(approve).to_be_enabled(); focus_is(page, "automation-proposal-notice"); assert page.evaluate("document.activeElement?.dataset.testid === 'automation-proposal-notice'"); check_conflict_diff(diff)
    expect(diff.get_by_test_id("automation-proposal-base")).to_have_text("기준 리비전 v2"); expect(diff.get_by_test_id("automation-proposal-current")).to_have_text("현재 v4"); assert diff.locator(".automation-diff-change").count() == 11; assert "scopeKind" not in diff.inner_text()
    scroll_detail(ws, '[data-testid="automation-proposal-diff"]', 8); cap(page, ctx, f"{unique}-proposal-rechecked-v4"); c.layout(page, ws); return fake, dialog, ws, diff
def p2_proposal_conflict(page, ctx):
    fake, dialog, ws, diff = proposal_conflict_state(page, ctx, "conflict"); assert fake.diff_calls.get("rule-pending-rev-3", 0) >= 2
    if ctx["width"] == 1440:
        approve = diff.get_by_test_id("automation-proposal-approve"); approve.click(); confirm = diff.get_by_test_id("automation-decision-confirm"); expect(confirm).to_be_visible(); reason = confirm.get_by_role("textbox", name="승인 사유"); expect(reason).to_be_focused(); reason.fill("임시")
        page.keyboard.press("Escape"); expect(confirm).to_have_count(0); expect(page.locator('[data-slot="dialog-popup"].config-dialog')).to_be_visible(); focus_is(page, "automation-proposal-approve")
        approve.click(); confirm = diff.get_by_test_id("automation-decision-confirm"); expect(confirm).to_be_visible(); reason = confirm.get_by_role("textbox", name="승인 사유"); expect(reason).to_be_focused(); assert reason.input_value() == ""; reason.fill("최신 기준으로 승인"); confirm.get_by_test_id("automation-decision-confirm-submit").click()
        notice = ws.get_by_test_id("automation-revision-notice"); expect(notice).to_have_text("제안을 승인했습니다.", timeout=10000); focus_is(page, "automation-revision-notice"); expect(ws.get_by_test_id("automation-proposal-diff")).to_have_count(0)
        row3 = ws.locator('[data-testid="automation-revision-row"][data-revision-id="rule-pending-rev-3"]'); expect(row3).to_contain_text("현재 활성"); expect(row3).to_contain_text("승인됨"); assert row3.get_attribute("data-proposed") is None; assert fake.approve_bodies[-1] == {"expectedBaseRevisionId": "rule-pending-rev-4", "acknowledgeBaseConflict": True, "reason": "최신 기준으로 승인"}, fake.approve_bodies
        assert fake.rules["rule-pending"]["activeRevisionId"] == "rule-pending-rev-3", fake.rules["rule-pending"]["activeRevisionId"]; badges = ws.get_by_test_id("automation-rule-badges"); expect(badges).to_contain_text("Guard"); expect(badges).to_contain_text("검수")
        scroll_detail(ws, '[data-testid="automation-revision-row"][data-revision-id="rule-pending-rev-3"]', 8); c.rows_layout(ws, '[data-testid="automation-revision-row"]', revision=True); c.layout(page, ws)
    return dialog
def p2_proposal_reject(page, ctx):
    fake = P2Fake(reject_fail=True); dialog, ws = open_p2_global(page, ctx, fake); c.ready(ws); select_rule(ws, "rule-pending", "제안 대기 규칙"); open_revisions(ws); diff = open_diff(ws, "rule-pending-rev-9")
    reject = diff.get_by_test_id("automation-proposal-reject"); reject.click(); confirm = diff.get_by_test_id("automation-decision-confirm"); expect(confirm).to_be_visible(); expect(confirm).to_have_attribute("aria-label", "이 제안을 거절할까요?")
    reason = confirm.get_by_role("textbox", name="거절 사유"); expect(reason).to_be_focused(); reason.fill("메모"); confirm.get_by_role("button", name="취소", exact=True).click(); expect(confirm).to_have_count(0); focus_is(page, "automation-proposal-reject")
    reject.click(); confirm = diff.get_by_test_id("automation-decision-confirm"); expect(confirm).to_be_visible(); reason = confirm.get_by_role("textbox", name="거절 사유"); expect(reason).to_be_focused(); reason.fill("불필요"); confirm.get_by_test_id("automation-decision-confirm-submit").click()
    error = diff.get_by_test_id("automation-proposal-error"); expect(error).to_be_visible(timeout=10000); expect(error).to_contain_text("제안을 거절하지 못했습니다. 거절하지 못했습니다."); focus_is(page, "automation-proposal-error"); expect(confirm).to_be_visible(); assert reason.input_value() == "불필요"
    cap(page, ctx, "proposal-reject-error")
    confirm.get_by_test_id("automation-decision-confirm-submit").click(); notice = ws.get_by_test_id("automation-revision-notice"); expect(notice).to_have_text("제안을 거절했습니다.", timeout=10000); focus_is(page, "automation-revision-notice"); expect(ws.get_by_test_id("automation-proposal-diff")).to_have_count(0)
    row9 = ws.locator('[data-testid="automation-revision-row"][data-revision-id="rule-pending-rev-9"]'); expect(row9).to_contain_text("반려됨"); assert row9.get_attribute("data-proposed") is None; expect(ws.locator('[data-testid="automation-revision-row"][data-revision-id="rule-pending-rev-3"]')).to_have_attribute("data-proposed", "true")
    assert fake.reject_bodies[-1] == {"reason": "불필요"}, fake.reject_bodies; assert fake.rules["rule-pending"]["pendingProposalCount"] == 1; ws.get_by_test_id("automation-detail").evaluate("el => el.scrollTop = 0"); c.layout(page, ws); return dialog
def p2_editor_all(page, ctx):
    fake = P2Fake(); dialog, ws = open_p2_global(page, ctx, fake); c.ready(ws); original = page.viewport_size
    def resize(width, height): page.set_viewport_size({"width": width, "height": height}); page.wait_for_timeout(100)
    select_rule(ws, "rule-guard", "Guard 보호 규칙"); expect(ws.get_by_test_id("automation-process-stage-badge")).to_have_text("검수")
    expect(ws.locator('div[data-field-path="definition.then.0.guidance"] .automation-label')).to_have_text("차단 안내 문구 (필수)"); guidance = ws.locator('input[aria-label="차단 안내 문구 (필수)"]'); expect(guidance).to_have_value("검토가 필요해 차단합니다.")
    assert ws.locator('.automation-check-row[data-field-path="definition.then.0.terminal"]').count() == 0; action_type = ws.get_by_role("combobox", name="동작 종류", exact=True); assert action_type.inner_text().strip() == "거부"; trigger_type = ws.get_by_role("combobox", name="트리거 종류", exact=True); assert trigger_type.inner_text().strip() == "카드 이벤트"
    guidance.fill(""); n_req = len(fake.requests); ws.locator("form.automation-editor").get_by_role("button", name="저장", exact=True).click()
    expect(ws.locator('[data-error-path="definition.then.0.guidance"]')).to_have_text("필수 항목을 입력해 주세요."); expect(ws.get_by_test_id("automation-form-errors")).to_contain_text("고칠 항목이 있습니다."); c.wait_focus(page, """() => document.activeElement?.getAttribute('data-field-path') === 'definition.then.0.guidance'""")
    assert len(fake.requests) == n_req and not fake.rule_puts; scroll_detail(ws, 'section[data-field-path="definition.then"]', 12); cap(page, ctx, "editor-deny-required")
    guidance.fill("검토가 필요해 차단합니다."); ws.locator("form.automation-editor").get_by_role("button", name="저장", exact=True).click(); expect(ws.get_by_test_id("automation-rule-badges")).to_contain_text("버전 6", timeout=10000); expect(ws.get_by_test_id("automation-form-errors")).to_have_count(0); assert len(fake.rule_puts) == 1
    rid, put = fake.rule_puts[0]; assert rid == "rule-guard" and put.get("expectedVersion") == 5 and put.get("name") == "Guard 보호 규칙" and put.get("description") == "동기 보호 규칙입니다." and put.get("definition") == p2_def("guard", "review", "live", True, DENY_ACTION, cooldown=1800), put
    assert put["definition"]["then"][0] == DENY_ACTION and "terminal" not in put["definition"]["then"][0], put["definition"]["then"][0]; assert "onUnknown" not in put["definition"]; ws.locator('[data-testid="automation-advanced"] summary').click(); expect(ws.locator('[data-testid="automation-advanced"]')).to_have_attribute("open", "", timeout=5000)
    for width in (1440, 640, 390):
        if width != original["width"]: resize(width, original["height"])
        section = ws.locator('section[data-field-path="definition.plane"]'); expect(section).to_be_visible(); expect(section.locator("h4")).to_have_text("실행 설정"); expect(section.locator(".automation-switch-row .automation-label")).to_have_text("승인 후 활성화"); assert section.locator("h4").inner_text() != section.locator(".automation-switch-row .automation-label").inner_text()
        assert ws.get_by_role("combobox", name="실행 평면", exact=True).inner_text().strip() == "Guard(동기 보호)"; assert ws.get_by_role("combobox", name="실행 모드", exact=True).inner_text().strip() == "실시간 실행"; assert ws.get_by_role("combobox", name="연결 업무 단계", exact=True).inner_text().strip() == "검수"
        expect(ws.get_by_role("switch", name="승인 후 활성화", exact=True)).to_have_attribute("aria-checked", "true"); switch_align(ws, 'section[data-field-path="definition.plane"] .automation-switch-row', 'section[data-field-path="definition.plane"] [role=combobox][aria-label="실행 평면"]', "승인 후 활성화")
        scroll_detail(ws, 'section[data-field-path="definition.plane"]', 12); cap(page, {**ctx, "width": width}, "editor-plane"); c.layout(page, ws)
        if width != 640:
            g = ws.locator('section[data-field-path="definition.then"]'); scroll_detail(ws, 'section[data-field-path="definition.then"]', 12); expect(g).to_be_visible(); assert ws.get_by_role("combobox", name="동작 종류", exact=True).inner_text().strip() == "거부"
            box = ws.locator('div[data-field-path="definition.then.0.guidance"]'); expect(box).to_be_visible(); expect(box.locator(".automation-label")).to_have_text("차단 안내 문구 (필수)"); expect(ws.locator('input[aria-label="차단 안내 문구 (필수)"]')).to_have_value("검토가 필요해 차단합니다.")
            for path in ("definition.then.0.linkType", "definition.then.0.assigneeBinding", "definition.then.0.folder", "definition.then.0.returnOn", "definition.then.0.terminal"): expect(ws.locator(f'[data-field-path="{path}"]')).to_have_count(0)
            cap(page, {**ctx, "width": width}, "editor-deny-section"); c.layout(page, ws); combo = ws.get_by_role("combobox", name="판정 불가 시", exact=True); expect(combo).to_contain_text("허용"); expect(ws.get_by_test_id("automation-json-preview")).not_to_contain_text("onUnknown")
            if width == 1440: scroll_detail(ws, '[data-testid="automation-advanced"]', 12); cap(page, {**ctx, "width": width}, "editor-onunknown")
        if width == 390: c.assert_mobile_inputs(page, ws)
    resize(original["width"], original["height"]); select_rule(ws, "rule-sim", "시뮬레이션 규칙")
    for width in (1440, 640, 390):
        if width != original["width"]: resize(width, original["height"])
        sctx = {**ctx, "width": width}; action = ws.locator('section[data-field-path="definition.then"]'); scroll_detail(ws, 'section[data-field-path="definition.then"]', 12)
        for path in ("definition.then.0.linkType", "definition.then.0.assigneeBinding", "definition.then.0.folder", "definition.then.0.returnOn"): expect(ws.locator(f'[data-field-path="{path}"]')).to_be_visible()
        expect(ws.locator('div[data-field-path="definition.then.0.guidance"]')).to_have_count(0); assert ws.get_by_role("combobox", name="링크 종류", exact=True).inner_text().strip() == "에스컬레이션 카드"; expect(ws.get_by_role("combobox", name="담당 바인딩", exact=True)).to_contain_text("분류 에이전트"); expect(ws.get_by_role("combobox", name="대상 폴더", exact=True)).to_contain_text("원본 폴더"); cap(page, sctx, "editor-create-action")
        trigger = ws.locator('section[data-field-path="definition.trigger"]'); scroll_detail(ws, 'section[data-field-path="definition.trigger"]', 12); c.choose_option(page, trigger.get_by_role("combobox", name="트리거 종류", exact=True), "간격")
        expect(trigger.locator(".automation-label").filter(has_text="반복 주기(일)")).to_be_visible(); assert trigger.get_by_label("반복 주기(일)").input_value() == "1"; expect(trigger.locator('input[aria-label="기간(일)"]')).to_have_count(0); cap(page, sctx, "editor-interval"); c.layout(page, ws)
        when = ws.locator('section[data-field-path="definition.when"]'); scroll_detail(ws, 'section[data-field-path="definition.when"]', 12); leaf = when.locator(".automation-predicate-leaf").first; c.choose_option(page, leaf.get_by_role("combobox", name="비교", exact=True), "존재함")
        expect(leaf.get_by_role("combobox", name="비교", exact=True)).to_contain_text("존재함"); expect(leaf.get_by_role("combobox", name="값", exact=True)).to_contain_text("참"); expect(leaf.locator('input[aria-label="값"]')).to_have_count(0)
        cap(page, sctx, "editor-exists"); scroll_detail(ws, 'section[data-field-path="definition.trigger"]', 12); c.layout(page, ws)
        if width == 390: c.assert_mobile_inputs(page, ws)
    resize(original["width"], original["height"]); scroll_detail(ws, 'section[data-field-path="definition.then"]', 12); action_type = ws.get_by_role("combobox", name="동작 종류", exact=True)
    c.choose_option(page, action_type, "질문하기"); expect(ws.get_by_role("combobox", name="받는 대상", exact=True)).to_contain_text("폴더 소유자"); expect(ws.locator('input[aria-label="질문 제목 틀 (필수)"]')).to_be_visible(); expect(ws.locator('input[aria-label="질문 본문 틀 (필수)"]')).to_be_visible()
    for path in ("definition.then.0.linkType", "definition.then.0.assigneeBinding", "definition.then.0.folder", "definition.then.0.returnOn", "definition.then.0.guidance"): expect(ws.locator(f'[data-field-path="{path}"]')).to_have_count(0)
    group = ws.locator(".automation-option-list"); expect(group).to_have_attribute("role", "group"); expect(group).to_have_attribute("aria-label", "선택지 (필수)"); expect(group.locator("h5")).to_have_text("선택지 (필수)"); opt_rows = ws.locator('.automation-option-list > .automation-field-row[data-field-path^="definition.then.0.options."]'); expect(opt_rows).to_have_count(1); add = ws.get_by_role("button", name="선택지 추가", exact=True); add.click(); expect(opt_rows).to_have_count(2); add.click(); expect(opt_rows).to_have_count(3); expect(add).to_be_disabled(); labels = ws.locator('input[aria-label="표시 이름 (필수)"]'); ids = ws.locator('input[aria-label="ID (필수)"]'); expect(labels).to_have_count(3); expect(ids).to_have_count(3); expect(ws.get_by_role("button", name="선택지 삭제", exact=True)).to_have_count(3); labels.nth(0).fill("승인"); labels.nth(1).fill("보류"); labels.nth(2).fill("기타")
    id0 = ids.nth(0); id0.click(); page.keyboard.press("Control+A"); typed = ""
    for ch in "custom-id": typed += ch; page.keyboard.type(ch, delay=20); state = id0.evaluate("el => ({v: el.value, f: document.activeElement === el, s: el.selectionStart})"); assert state == {"v": typed, "f": True, "s": len(typed)}, state
    scroll_detail(ws, 'section[data-field-path="definition.then"]', 12); cap(page, ctx, "editor-ask-action"); c.layout(page, ws); scroll_detail(ws, '.automation-option-list', 8); cap(page, ctx, "editor-ask-options-top"); scroll_detail(ws, 'div[data-field-path="definition.then.0.options.2"]', 12); cap(page, ctx, "editor-ask-options-bottom"); resize(390, original["height"]); scroll_detail(ws, '.automation-option-list', 8); cap(page, {**ctx, "width": 390}, "editor-ask-options-top"); scroll_detail(ws, 'div[data-field-path="definition.then.0.options.2"]', 12); cap(page, {**ctx, "width": 390}, "editor-ask-options-bottom"); c.assert_mobile_inputs(page, ws); c.assert_no_overflow(page, ws); resize(original["width"], original["height"])
    ws.get_by_role("button", name="선택지 삭제", exact=True).nth(1).click(); state = ws.evaluate("""root => ({rows: root.querySelectorAll('.automation-option-list > .automation-field-row[data-field-path^="definition.then.0.options."]').length, labels: [...root.querySelectorAll('input[aria-label="표시 이름 (필수)"]')].map(e => e.value), ids: [...root.querySelectorAll('input[aria-label="ID (필수)"]')].map(e => e.value), addDisabled: [...root.querySelectorAll('button')].some(b => b.textContent.trim() === '선택지 추가' && b.disabled)})"""); assert state == {"rows": 2, "labels": ["승인", "기타"], "ids": ["custom-id", "option-3"], "addDisabled": False}, state; return dialog
def p2_load_states(page, ctx):
    fake = P2Fake(fail_catalog=True); dialog, ws = open_p2_global(page, ctx, fake); error = ws.get_by_test_id("automation-load-error"); expect(error).to_be_visible(timeout=15000); expect(error).to_contain_text("자동화 카탈로그를 불러오지 못했습니다.")
    fake.fail_catalog = False; error.get_by_role("button", name="다시 시도", exact=True).click(); c.ready(ws); expect(ws.get_by_test_id("automation-load-error")).to_have_count(0)
    fake.fail_catalog = True; ws = c.reopen_global(page, ctx, dialog); expect(ws.get_by_test_id("automation-load-error")).to_be_visible(timeout=15000); c.assert_no_overflow(page, ws)
    fake.fail_catalog = False; fake.hold_catalog = True; ws = c.reopen_global(page, ctx, dialog); expect(ws.get_by_test_id("automation-loading")).to_be_visible(timeout=15000); expect(ws.locator(".automation-kill-switch-description")).to_have_text("모든 폴더에서 비동기 반응(Automation)만 중단하고 동기 Guard는 보호를 유지합니다.")
    narrow = ws.evaluate("el => el.getBoundingClientRect().width") < 640; assert ws.get_attribute("data-detail-open") == ("false" if narrow else "true"); before = ws.evaluate(P2_MARK_JS, True); fake.release_catalog(); c.ready(ws)
    if narrow: expect(ws.locator('[data-rule-id] [data-settings-list-row]').first).to_be_visible(timeout=10000)
    else: expect(ws.locator('[data-testid="automation-detail"] header h3')).to_be_visible(timeout=10000)
    after = ws.evaluate(P2_MARK_JS, False); keys = ["kill", "killTitle", "killDesc", "killSwitch", "listTitle", "newRule", "search", "filter", "row", "rowInner"] + ([] if narrow else ["detailHeader", "tabs", "panelRow"])
    for key in keys: assert before.get(key) and after.get(key), (key, before, after); c.rect_near(before[key], after[key], f"로딩 전후 {key}")
    fake.hold_catalog = True; ws = c.reopen_global(page, ctx, dialog); expect(ws.get_by_test_id("automation-loading")).to_be_visible(timeout=15000); return dialog
def p2_resize(page, ctx):
    fake = P2Fake(); dialog, ws = open_p2_global(page, ctx, fake); c.ready(ws); select_rule(ws, "rule-pending", "제안 대기 규칙"); open_tab(ws, "시뮬레이션")
    panel = ws.get_by_test_id("automation-simulation"); expect(panel).to_be_visible(); c.choose_option(page, panel.get_by_role("combobox", name="시나리오", exact=True), "30일 3회 실패"); panel.locator('input[aria-label="홉"]').fill("2")
    original = page.viewport_size; page.set_viewport_size({"width": 768, "height": original["height"]}); page.wait_for_function("() => document.querySelector('[data-testid=automation-workspace]')?.getBoundingClientRect().width < 640")
    expect(panel).to_be_visible(); assert panel.get_by_role("combobox", name="시나리오", exact=True).inner_text().strip() == "30일 3회 실패"; assert panel.locator('input[aria-label="홉"]').input_value() == "2"; c.layout(page, ws)
    page.set_viewport_size(original); page.wait_for_function("() => document.querySelector('[data-testid=automation-workspace]')?.getBoundingClientRect().width >= 640")
    expect(panel).to_be_visible(); assert panel.get_by_role("combobox", name="시나리오", exact=True).inner_text().strip() == "30일 3회 실패"; assert panel.locator('input[aria-label="홉"]').input_value() == "2"; c.layout(page, ws)
    select_rule(ws, "rule-sim", "시뮬레이션 규칙"); open_tab(ws, "시뮬레이션"); panel = ws.get_by_test_id("automation-simulation"); fake.sim_fail = True; c.choose_option(page, panel.get_by_role("combobox", name="시나리오", exact=True), "30일 3회 실패"); n = len(fake.sim_bodies); panel.get_by_role("button", name="실행", exact=True).click()
    error = ws.get_by_test_id("automation-sim-error"); expect(error).to_be_visible(timeout=10000); expect(error).to_contain_text("시뮬레이션을 실행하지 못했습니다. sim down"); error.get_by_role("button", name="다시 시도", exact=True).click(); expect(ws.get_by_test_id("automation-sim-result")).to_have_count(1, timeout=10000)
    assert len(fake.sim_bodies) == n + 2 and fake.sim_bodies[-2] == fake.sim_bodies[-1], fake.sim_bodies[-2:]; fake.sim_fail = True; open_tab(ws, "편집"); open_tab(ws, "시뮬레이션"); panel = ws.get_by_test_id("automation-simulation"); expect(panel).to_be_visible(); c.choose_option(page, panel.get_by_role("combobox", name="시나리오", exact=True), "30일 3회 실패"); panel.get_by_role("button", name="실행", exact=True).click()
    error = ws.get_by_test_id("automation-sim-error"); expect(error).to_be_visible(timeout=10000); scroll_detail(ws, '[data-testid="automation-rule-badges"]', 8); c.layout(page, ws); return dialog
def patch_dialogues_module(route): response = route.fetch(); text = response.text(); assert text.count(PATCH_MARK) == 1, text[:400]; route.fulfill(response=response, body=text.replace(PATCH_MARK, PATCH_JS))
def open_project_edit(page, ctx, fake):
    c.prepare(page, ctx, fake); page.route("**/client/v3/dialogues-api.ts*", patch_dialogues_module); page.goto(f"{ctx['base_url']}/dialogues?sample=project-edit", wait_until="domcontentloaded"); dialog = page.locator('[data-slot="dialog-popup"].v3-folder-settings'); expect(dialog).to_be_visible(timeout=30000); c.assert_skin(page, ctx); return dialog
def p2_folder_note(page, ctx):
    fake = P2Fake(); dialog = open_project_edit(page, ctx, fake); expect(dialog.get_by_test_id("v3-project-dialog-form")).to_be_visible(timeout=15000)
    note = dialog.get_by_test_id("automation-card-rules-note"); expect(note).to_be_visible(timeout=10000); expect(note).to_have_text("Guard 규칙은 이 폴더의 자동화 탭에서 통합 관리할 수 있습니다.")
    link = dialog.get_by_test_id("automation-card-rules-link"); expect(link).to_be_visible(); expect(link).to_have_text("자동화 탭에서 관리")
    rules_section = dialog.locator(".v3-folder-settings-section").filter(has_text="카드 규칙"); expect(rules_section).to_be_visible(); expect(rules_section).to_contain_text("independent-review@1"); expect(dialog.locator('label.v3-material-toggle [role="switch"]')).to_be_visible()
    link.scroll_into_view_if_needed(); c.assert_no_overflow(page, dialog); link.click(); ws = dialog.get_by_test_id("automation-workspace"); expect(ws).to_be_visible(timeout=15000); assert ws.get_attribute("data-mode") == "folder"; c.ready(ws)
    desc = ws.get_by_test_id("automation-kill-description"); expect(desc).to_have_text("이 폴더에서 비동기 반응(Automation)만 중단하고 동기 Guard는 보호를 유지합니다."); expect(ws.locator('[data-rule-id="rule-folder"]')).to_contain_text("폴더"); expect(ws.locator("[data-rule-id]")).to_have_count(11); expect(ws.get_by_test_id("automation-rule-filters")).to_be_visible()
    scroll_detail(ws, '[data-testid="automation-kill-switch"]', 8); c.layout(page, ws); cap(page, ctx, "folder-automation")
    if ctx["width"] == 1440:
        select_rule(ws, "rule-folder", "폴더 알림 규칙"); open_tab(ws, "시뮬레이션"); panel = ws.get_by_test_id("automation-simulation"); expect(panel).to_be_visible(); panel.locator('input[aria-label="사실 값(JSON)"]').fill('{"card.status": "review", "card.linkedAs": null}')
        check = panel.locator("label.automation-check").filter(has_text="폴더 전체 규칙 함께 평가"); expect(check).to_be_visible(); check.click(); panel.get_by_role("button", name="실행", exact=True).click(); results = ws.get_by_test_id("automation-sim-result"); expect(results).to_have_count(2, timeout=10000)
        r0 = results.nth(0); expect(r0).to_have_attribute("data-rule-id", "rule-auto"); expect(r0).to_have_attribute("data-decision", "match"); expect(r0).to_contain_text("자동화 규칙"); expect(r0.get_by_test_id("automation-sim-stage-decision")).to_contain_text("실행 예정"); expect(r0.get_by_test_id("automation-sim-stage-safety")).to_contain_text("평면: Automation(비동기 반응)"); expect(r0.get_by_test_id("automation-sim-stage-action")).to_contain_text("연결 카드 만들기")
        r1 = results.nth(1); expect(r1).to_have_attribute("data-rule-id", "rule-folder"); expect(r1).to_have_attribute("data-decision", "disabled"); expect(r1).to_contain_text("폴더 알림 규칙"); expect(r1.get_by_test_id("automation-sim-stage-decision")).to_contain_text("비활성")
        body = fake.sim_bodies[-1]; assert "ruleId" not in body and "definition" not in body and body.get("includeFolderRules") is True and body.get("folderId") == c.FOLDER_ID, body; assert body.get("eventType") == "card.status_entered" and body.get("facts") == {"card.status": "review", "card.linkedAs": None} and body.get("hop") == 0 and body.get("killSwitchActive") is False and body.get("scenarioId") == "current", body
        scroll_detail(ws, '[data-testid="automation-sim-result"]', 12); c.layout(page, ws); cap(page, ctx, "folder-sim-wide")
    sw = ws.get_by_role("switch", name="이 폴더 자동화 중지", exact=True); sw.click(); confirm = ws.get_by_test_id("automation-kill-confirm"); expect(confirm).to_be_visible(); confirm.get_by_label("정지 사유").fill("유지 보수"); confirm.get_by_role("button", name="정지", exact=True).click()
    expect(ws.get_by_test_id("automation-kill-switch")).to_have_attribute("data-stopped", "true", timeout=10000); expect(ws.get_by_test_id("automation-kill-state-row")).to_contain_text("Guard 보호 중"); expect(ws.get_by_test_id("automation-kill-state-row")).to_contain_text("Automation 일시 정지")
    expect(ws.get_by_test_id("automation-kill-state-row")).to_contain_text("3개"); expect(ws.get_by_test_id("automation-kill-state-row")).to_contain_text("5개"); scroll_detail(ws, '[data-testid="automation-kill-switch"]', 8); c.layout(page, ws); cap(page, ctx, "folder-stopped")
    dialog.get_by_role("tab", name="기본 설정", exact=True).click(); expect(dialog.get_by_test_id("v3-project-dialog-form")).to_be_visible(timeout=10000)
    expect(dialog.get_by_test_id("automation-card-rules-note")).to_be_visible(); link = dialog.get_by_test_id("automation-card-rules-link"); link.scroll_into_view_if_needed(); c.assert_no_overflow(page, dialog); return dialog
def scenario(probe):
    probe.use_button_shape("square"); process, base = start_vite(); atexit.register(lambda: (process.terminate(), process.wait(timeout=20))); probe.base_url = probe.base_url or base; probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce", service_workers="block")
    S = lambda name, fn, widths, themes=("dark",), allow=BASE_ALLOW: probe.state(name, fn, widths=widths, themes=list(themes), allow=allow, reuse_key="p2g"); F = lambda name, fn, widths, themes=("dark",): probe.state(name, fn, widths=widths, themes=list(themes), allow=BASE_ALLOW + FOLDER_ALLOW, reuse_key="p2f")
    S("p2-stopped-guard", p2_stopped_guard, [1440], ("dark", "light")); S("p2-stopped-guard-mobile", p2_stopped_guard, [390]); S("p2-detail-simulate", p2_detail_simulate, [390]); S("p2-simulate-all", p2_simulate_all, [1440], allow=ERR_ALLOW)
    S("p2-shadow", p2_shadow, [1440], ("dark", "light"), allow=ERR_ALLOW); S("p2-proposal-diff", p2_proposal_diff, [1440]); S("p2-proposal-conflict", p2_proposal_conflict, [1440, 390], ("light",), allow=ERR_ALLOW); S("p2-proposal-reject", p2_proposal_reject, [390], allow=ERR_ALLOW); S("p2-editor-all", p2_editor_all, [1440]); S("p2-load-states", p2_load_states, [1440], allow=ERR_ALLOW); S("p2-resize", p2_resize, [1440], allow=ERR_ALLOW)
    F("p2-folder-rules-note", p2_folder_note, [1440], ("light",)); F("p2-folder-rules-note-mobile", p2_folder_note, [390])
