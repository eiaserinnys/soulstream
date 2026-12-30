"""카드 #3463 자동화 설정 UI 시각 검수: 전역 ConfigModal과 폴더 ProjectDialog."""
from __future__ import annotations
import atexit, json, re, sys
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
ROOT = Path(__file__).resolve().parents[3]
sys.path[:0] = [str(ROOT / "scripts" / "visual-check"), str(Path(__file__).parent)]
from playwright.sync_api import expect
from card3463_automation_navigation import register
from settings_i18n import start_vite
from settings_toolbar_fakes import Fake
NO_SERVICE_WORKER = """Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { addEventListener() {}, removeEventListener() {}, register: async () => ({ update: async () => {}, addEventListener() {} }) } });"""
FOLDER_ID = "components-folder"; NOW = "2026-12-18T09:12:00Z"; ACT = {"type": "create_linked_card", "terminal": False, "linkType": "escalation", "returnOn": ["done", "cancelled"], "assigneeBinding": "triage", "folder": "source"}; CATALOG = {
    "schemaVersion": 1,
    "events": [{"type": t, "lineage": "automation" if t == "automation.run_suppressed" else "card"} for t in [
        "card.status_entered", "card.work_failed", "card.attempt_succeeded", "card.completed",
        "card.cancelled", "card.reopened", "card.manual_reset", "automation.run_suppressed"]],
    "facts": ["card.linkedAs", "card.status", "card.folderId", "card.archived", "actor.kind"],
    "actions": [{"type": "create_linked_card", "terminal": False}],
    "roles": ["triage"], "presets": ["three-failures@1"],
    "capabilities": {"presetParameters": True, "revisions": True, "replay": True, "killSwitch": True, "folderBindings": True,
                     "cardReset": True, "shadowMode": False, "requireApproval": False, "folderMaxHop": False},
}
PRESET_DEFINITION = {"plane": "automation",
    "trigger": {"id": "failures", "type": "threshold", "event": "card.work_failed", "distinctBy": "terminationKey", "threshold": 3, "windowDays": 30},
    "when": {"fact": "card.linkedAs", "op": "in", "value": [None, "ci_fix"]}, "then": [ACT], "cooldownSeconds": 3600, "maxPerDay": 10}; CUSTOM_DEFINITION = {"plane": "automation", "trigger": {"id": "failed", "type": "event", "event": "card.work_failed"},
    "when": {"fact": "card.linkedAs", "op": "in", "value": [None, "ci_fix"]}, "then": [ACT], "cooldownSeconds": 1800, "maxPerDay": 5}
FOLDER_DEFINITION = {"plane": "automation", "trigger": {"id": "entered", "type": "event", "event": "card.status_entered"},
    "when": {"fact": "card.status", "op": "eq", "value": "review"}, "then": [ACT], "cooldownSeconds": 300, "maxPerDay": 20}; CONDITION_DEFINITION = {"plane": "automation", "trigger": {"id": "failed", "type": "event", "event": "card.work_failed"},
    "when": {"and": [
        {"fact": "card.status", "op": "eq", "value": "review"},
        {"fact": "card.status", "op": "eq", "value": "queued"},
        {"fact": "card.linkedAs", "op": "in", "value": [None, "ci_fix"]},
        {"not": {"fact": "actor.kind", "op": "eq", "value": "session"}}]},
    "then": [ACT], "cooldownSeconds": 600, "maxPerDay": 8}
def revision(rule_id, number, definition, status="approved", created=NOW):
    return {"revisionId": f"{rule_id}-rev-{number}", "ruleId": rule_id, "revisionNo": number, "baseRevisionId": f"{rule_id}-rev-{number - 1}" if number > 1 else None,
        "schemaVersion": 1, "status": status, "definition": definition, "executionBinding": {}, "authoredByKind": "user", "authoredByUserId": "user-qa",
        "authoredBySessionId": None, "approvedByUserId": "user-qa", "approvedAt": created, "reason": None, "createdAt": created}
def make_rule(rule_id, name, *, description="", scope="system", folder_id=None, inherit=False, enabled=True, preset=None, version=4,
              health="healthy", consecutive=0, last_failed=None, tripped_at=None, definition=None):
    body = definition or CUSTOM_DEFINITION; rev = revision(rule_id, 2, body); return {"id": rule_id, "name": name, "description": description, "plane": "automation", "scopeKind": scope, "scopeTargetId": folder_id,
        "folderId": folder_id, "inheritToChildren": inherit, "ownerKind": "system" if scope == "system" else "user", "ownerId": None,
        "activeRevisionId": rev["revisionId"], "presetId": preset, "presetVersion": 1 if preset else None, "presetMode": "managed" if preset else None,
        "enabled": enabled, "healthState": health, "consecutiveFailures": consecutive, "lastError": last_failed.get("error") if last_failed else None,
        "trippedAt": tripped_at, "archived": False, "archivedAt": None, "version": version, "createdByUserId": "user-qa", "createdAt": NOW,
        "updatedAt": NOW, "revision": rev, "lastFailedRun": last_failed}
def make_revisions(rule):
    rid = rule["id"]; d = rule["revision"]["definition"]; return [revision(rid, 3, {**d, "cooldownSeconds": 900}, "superseded", "2026-12-17T08:00:00Z"),
            revision(rid, 2, d, "approved", "2026-12-18T09:00:00Z"),
            revision(rid, 1, {**d, "cooldownSeconds": 1800, "maxPerDay": 5}, "approved", "2026-12-10T08:00:00Z")]
def make_run(rule_id, run_id, state, *, created=NOW, suppress=None, error=None, card_id=None, attempts=1, hop=0, finished=NOW):
    return {"runId": run_id, "ruleId": rule_id, "revisionId": f"{rule_id}-rev-2", "triggerId": "failures", "eventId": f"evt-{run_id}",
        "dedupeKey": f"dedupe-{run_id}", "folderId": FOLDER_ID, "cardId": card_id, "unitKey": "card", "subjectKind": "card",
        "subjectId": card_id or "card-1", "subjectKey": card_id or "card-1", "generation": "1", "state": state, "suppressReason": suppress,
        "error": error, "attempts": attempts, "executeAfter": None, "completedStepIndex": 0, "inputSnapshot": {}, "resultRef": None,
        "replayOfRunId": None, "supersededByRunId": None, "executionPrincipal": {}, "rootEventId": f"evt-root-{run_id}", "hop": hop,
        "ruleLineage": "automation-rule", "createdAt": created, "startedAt": created, "finishedAt": finished, "updatedAt": finished or created}
class AutomationFake(Fake):
    def __init__(self, *, empty_folder=False, global_stopped=False, hold_catalog=False, fail_catalog=0, validation_errors=None,
                 replay_status=202, hold_runs=False, hold_replay=False, fail_runs=0, conflict_bindings=False, rules=None, global_first_rules=None):
        super().__init__(admin=True, user_prefs={"wallpaper": {"mode": "bokeh"}, "uploaded": False}); base = rules if rules is not None else self.default_rules(); self.rules = {r["id"]: r for r in base}; self.order = [r["id"] for r in base]; self.global_order = [r["id"] for r in (global_first_rules or base) if r["scopeKind"] == "system"]; self.empty_folder = empty_folder; self.hold_catalog = hold_catalog; self.fail_catalog = fail_catalog; self.validation_errors = list(validation_errors or []); self.replay_status = replay_status; self.hold_runs = hold_runs; self.hold_replay = hold_replay; self.fail_runs = fail_runs; self.conflict_bindings = conflict_bindings
        self.held_catalog = []; self.held_runs = []; self.held_replay = []; self.requests = []; self.kill_puts = []; self.binding_puts = []; self.kill = {"version": 3, "global": global_stopped, "folders": [], "entries": {}}; self.bindings = {"folderId": FOLDER_ID, "bindings": {"triage": None}, "version": 1}; self.created_rules = []; self.revisions = {r["id"]: make_revisions(r) for r in base}; self.runs = self.default_runs(); self.next_rule = 1
    @staticmethod
    def default_rules():
        preset = make_rule("rule-preset", "검토 요청 분류와 에스컬레이션", description="검토가 필요한 카드를 분류해 담당자에게 연결합니다.",
            preset="three-failures@1", definition=PRESET_DEFINITION, enabled=True, version=7); folder = make_rule("rule-folder", "검토 요청 알림", description="검토 상태로 들어온 카드를 담당자에게 알립니다.", scope="folder", folder_id=FOLDER_ID,
            inherit=True, definition=FOLDER_DEFINITION, enabled=False, version=2); tripped = make_rule("rule-tripped", "빌드 실패 반복 대응", description="같은 카드에서 빌드 실패가 반복되면 수정 카드를 만듭니다.",
            health="tripped", consecutive=5, version=9, tripped_at="2026-12-18T08:45:00Z",
            last_failed={"runId": "run-0199f0c7-5f4a-7c31-9b10-0000000000e1", "finishedAt": "2026-12-18T08:44:58Z",
                         "error": "에이전트 응답 시간이 초과되었습니다. 노드 연결 상태와 모델 한도를 확인해 주세요."})
        long_name = "긴 이름을 가진 자동화 규칙: 연결되지 않은 실패 카드의 재시도와 에스컬레이션을 정리합니다 2026-12-18"; long_rule = make_rule("rule-long", long_name, description="상세 설명 " * 14, definition=FOLDER_DEFINITION, version=12); return [preset, folder, tripped, long_rule]
    @staticmethod
    def default_runs():
        return {"rule-preset": {"page1": [
                    make_run("rule-preset", "run-0199f0c7-5f4a-7c31-9b10-000000000041", "suppressed", suppress="같은 카드의 쿨다운 시간이 아직 지나지 않았습니다", attempts=0),
                    make_run("rule-preset", "run-0199f0c7-5f4a-7c31-9b10-000000000042", "completed", attempts=2)],
                "page2": [make_run("rule-preset", "run-0199f0c7-5f4a-7c31-9b10-000000000043", "failed", error="에이전트가 실행을 거부했습니다.",
                    card_id="card-0199f0c7-5f4a-7c31-9b10-123456789abc", attempts=3, hop=1)]},
            "rule-tripped": {"page1": [make_run("rule-tripped", "run-0199f0c7-5f4a-7c31-9b10-0000000000e1", "failed",
                error="에이전트 응답 시간이 초과되었습니다.", card_id="card-0199f0c7-5f4a-7c31-9b10-123456789abc", attempts=3, hop=1)], "page2": []}}
    def kill_view(self, folder_id):
        out = {"version": self.kill["version"], "global": self.kill["global"], "folders": list(self.kill["folders"]),
               "folderEntries": {k: dict(v) for k, v in self.kill["entries"].items()}}
        if folder_id:
            entry = self.kill["entries"].get(folder_id); stopped = self.kill["global"] or folder_id in self.kill["folders"] or bool(entry and entry.get("stopped")); out.update(folderId=folder_id, folderEntry=dict(entry) if entry else None, stopped=stopped)
        return out
    def visible_rules(self, folder_id):
        ids = self.global_order + [rid for rid in self.order if rid not in self.global_order]
        if folder_id:
            if self.empty_folder: return []
            return [self.rules[rid] for rid in ids if self.rules[rid]["scopeKind"] == "system" or self.rules[rid]["folderId"] == folder_id]
        return [self.rules[rid] for rid in ids if self.rules[rid]["scopeKind"] == "system"]
    def runs_payload(self, url):
        q = parse_qs(urlsplit(url).query); rid = q.get("ruleId", [""])[0]; state = q.get("state", ["all"])[0]; cursor = q.get("cursor", [None])[0]; pages = self.runs.get(rid, {"page1": [], "page2": []})
        if state and state != "all":
            return {"runs": [r for r in pages["page1"] + pages["page2"] if r["state"] == state], "nextCursor": None}
        if cursor == "cursor-2": return {"runs": pages["page2"], "nextCursor": None}
        return {"runs": pages["page1"], "nextCursor": "cursor-2" if pages["page2"] else None}
    def release_catalog(self):
        routes, self.held_catalog, self.hold_catalog = self.held_catalog, [], False
        for route in routes: route.fulfill(json=CATALOG)
    def release_runs(self):
        routes, self.held_runs, self.hold_runs = self.held_runs, [], False
        for route in routes: route.fulfill(json=self.runs_payload(route.request.url))
    def handle(self, route):
        req = route.request; url = urlsplit(req.url); path = url.path; method = req.method; query = parse_qs(url.query)
        if path == "/api/agent-profiles":
            return route.fulfill(json={"profiles": [{"agent_id": "agent-triage", "name": "분류 담당"}, {"agent_id": "agent-review", "name": "검토 담당"}]})
        if path.startswith("/api/settings/automation"):
            self.requests.append((method, path)); return self.automation(route, method, path, query)
        return super().handle(route)
    def automation(self, route, method, path, query):
        tail = path[len("/api/settings/automation"):]; body = route.request.post_data_json if route.request.post_data else None
        if tail == "/catalog" and method == "GET":
            if self.hold_catalog: self.held_catalog.append(route); return
            if self.fail_catalog: return route.fulfill(status=503, json={"detail": "자동화 카탈로그를 불러오지 못했습니다."})
            return route.fulfill(json=CATALOG)
        if tail == "/rules/validate" and method == "POST":
            return route.fulfill(json={"valid": not self.validation_errors, "errors": self.validation_errors})
        if tail == "/rules" and method == "GET": return route.fulfill(json={"rules": self.visible_rules(query.get("folderId", [None])[0])})
        if tail == "/rules" and method == "POST":
            self.created_rules.append(body or {}); number = self.next_rule; self.next_rule += 1; rid = f"rule-created-{number}"; definition = (body or {}).get("definition") or PRESET_DEFINITION; rule = make_rule(rid, (body or {}).get("name", "새 규칙"), description=(body or {}).get("description", ""), scope=(body or {}).get("scopeKind", "system"),
                folder_id=(body or {}).get("folderId"), inherit=bool((body or {}).get("inheritToChildren")), enabled=bool((body or {}).get("enabled")),
                preset=(body or {}).get("preset"), definition=definition, version=1); rule["revision"] = revision(rid, 1, definition); rule["activeRevisionId"] = f"{rid}-rev-1"
            self.rules[rid] = rule; self.order.insert(0, rid); self.revisions[rid] = [revision(rid, 1, definition)]; return route.fulfill(json={"rule": rule})
        parts = tail.split("/")
        if len(parts) >= 3 and parts[1] == "rules":
            rid = parts[2]; rule = self.rules.get(rid)
            if rule is None: return route.fulfill(status=404, json={"detail": "규칙을 찾지 못했습니다."})
            rest = parts[3:]
            if rest == ["state"] and method == "POST":
                if (body or {}).get("resetHealth"):
                    rule.update(healthState="healthy", consecutiveFailures=0, lastFailedRun=None, trippedAt=None, lastError=None); rule["version"] += 1
                if "enabled" in (body or {}):
                    rule["enabled"] = bool(body["enabled"]); rule["version"] += 1
                return route.fulfill(json={"rule": rule})
            if rest == ["revisions"] and method == "GET":
                return route.fulfill(json={"activeRevisionId": rule["activeRevisionId"], "revisions": self.revisions.get(rid, [])})
            if len(rest) == 3 and rest[0] == "revisions" and rest[2] == "activate" and method == "POST":
                found = next((item for item in self.revisions.get(rid, []) if item["revisionId"] == rest[1]), None)
                if found is None: return route.fulfill(status=404, json={"detail": "리비전을 찾지 못했습니다."})
                rule["activeRevisionId"] = rest[1]; rule["revision"] = found; rule["version"] += 1
                for item in self.revisions[rid]:
                    if item["revisionId"] == rest[1]: item["status"] = "approved"
                return route.fulfill(json={"rule": rule})
            if rest == [] and method == "PUT":
                if body and "name" in body: rule["name"] = body["name"]
                if body and "description" in body: rule["description"] = body["description"]
                if body and "definition" in body:
                    rule["revision"] = revision(rid, rule["revision"]["revisionNo"] + 1, body["definition"]); rule["activeRevisionId"] = rule["revision"]["revisionId"]
                rule["version"] += 1; return route.fulfill(json={"rule": rule})
            if rest == [] and method == "DELETE":
                rule["archived"] = True; self.rules.pop(rid, None); return route.fulfill(json={"rule": rule})
        if tail == "/runs" and method == "GET":
            if self.hold_runs or (getattr(self, "hold_more", False) and "cursor=" in route.request.url): self.held_runs.append(route); return
            if self.fail_runs or (getattr(self, "fail_more", False) and "cursor=" in route.request.url): return route.fulfill(status=503, json={"detail": "실행 이력을 읽지 못했습니다."})
            return route.fulfill(json=self.runs_payload(route.request.url))
        if tail.startswith("/runs/") and tail.endswith("/replay") and method == "POST":
            if self.hold_replay: self.held_replay.append(route); return
            if self.replay_status != 202: return route.fulfill(status=self.replay_status, json={"detail": "같은 계보의 실행은 다시 실행할 수 없습니다."})
            run_id = tail.split("/")[2]; return route.fulfill(status=202, json={"runId": f"replay-{run_id[-4:]}", "replayOfRunId": run_id})
        if tail == "/kill-switch" and method == "GET":
            return route.fulfill(json=self.kill_view(query.get("folderId", [None])[0]))
        if tail == "/kill-switch" and method == "PUT":
            payload = body or {}; self.kill_puts.append(payload); self.kill["version"] = int(payload.get("expectedVersion", self.kill["version"])) + 1; stopped = bool(payload.get("stopped")); folder_id = payload.get("folderId")
            if folder_id:
                entry = {"stopped": stopped, "updatedBy": "qa@example.test", "updatedAt": NOW}
                if payload.get("reason"): entry["reason"] = payload["reason"]
                self.kill["entries"][folder_id] = entry
                if stopped and folder_id not in self.kill["folders"]: self.kill["folders"].append(folder_id)
                if not stopped and folder_id in self.kill["folders"]: self.kill["folders"].remove(folder_id)
            else: self.kill["global"] = stopped
            return route.fulfill(json=self.kill_view(folder_id))
        if tail.startswith("/folders/") and tail.endswith("/bindings"):
            folder_id = tail.split("/")[2]
            if method == "PUT":
                payload = body or {}; self.binding_puts.append(payload)
                if self.conflict_bindings:
                    self.conflict_bindings = False; self.bindings = {"folderId": folder_id, "bindings": self.bindings["bindings"], "version": self.bindings["version"] + 1}; return route.fulfill(status=409, json={"detail": "conflict"})
                self.bindings = {"folderId": folder_id, "bindings": {"triage": (payload.get("bindings") or {}).get("triage")},
                                 "version": int(payload.get("expectedVersion", self.bindings["version"])) + 1}
            return route.fulfill(json=self.bindings)
        return route.fulfill(status=404, json={"detail": f"알 수 없는 경로 {method} {path}"})
JS_LAYOUT = """root => {
 const B=e=>{if(!e)return null; const r=e.getBoundingClientRect(); return {l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height,cx:r.left+r.width/2,cy:r.top+r.height/2,vis:r.width>0&&r.height>0};};
 const q=s=>root.querySelector(s), qa=s=>[...root.querySelectorAll(s)];
 const kill=q('[data-testid=automation-kill-switch]'), main=q('.automation-kill-switch-main'), ctrl=q('.automation-kill-switch-control'), klabel=q('.automation-kill-switch-label'), ksw=q('[data-testid=automation-kill-switch] [role=switch]'), kh3=q('.automation-kill-switch-copy h3');
 const detail=q('[data-testid=automation-detail]'), header=q('.automation-rule-detail header'), title=header?header.querySelector('h3'):null, actions=header?header.children[header.children.length-1]:null, arch=q('[data-testid=automation-archive-button]'), asw=q('.automation-rule-switch [role=switch]'), alabel=q('.automation-rule-switch span');
 const field=qa('.automation-field').find(f=>f.querySelector('.automation-scope-static,.automation-static-value'));
 const scope=field?B(field.querySelector('.automation-scope-static,.automation-static-value')):null, slabel=field?B(field.querySelector('.automation-label')):null;
 return {ws:B(root),kill:B(kill),main:B(main),ctrl:B(ctrl),klabel:B(klabel),ksw:B(ksw),kh3:B(kh3),detail:B(detail),header:B(header),title:B(title),actions:B(actions),arch:B(arch),asw:B(asw),alabel:B(alabel),scope:scope,slabel:slabel,
  titleLh:title?parseFloat(getComputedStyle(title).lineHeight):null, klabelOverflow:klabel?klabel.scrollWidth-klabel.clientWidth:0};
}"""
ROWS_JS = """(root, sel) => [...root.querySelectorAll(sel)].map(row => {
 const B=e=>{if(!e)return null; const r=e.getBoundingClientRect(); return {l:r.left,t:r.top,r:r.right,b:r.bottom,cx:r.left+r.width/2,cy:r.top+r.height/2,w:r.width,h:r.height};};
 const head=row.querySelector('.automation-run-head,.automation-revision-head'), info=head.querySelector('.automation-row-info'), acts=head.querySelector('.automation-row-actions');
 const infoEl=e=>({cls:String(e.className||''),slot:e.getAttribute('data-slot')||'',tag:e.tagName,box:B(e),text:(e.textContent||'').trim()});
 return {row:B(row),head:B(head),info:B(info),acts:B(acts),kids:[...info.children].map(infoEl),actsKids:[...acts.children].map(B)};
})"""
MARK_JS = """(root, loading) => {
 const pick=s=>{const e=root.querySelector(s); if(!e)return null; const r=e.getBoundingClientRect(); return {x:r.left,y:r.top,w:r.width,h:r.height};};
 const rowSel=loading? '[data-testid=automation-loading] .automation-list-rows > div':'[data-rule-id] [data-settings-list-row]';
 const rowInnerSel=loading? '[data-testid=automation-loading] .automation-list-rows > div > div':'[data-rule-id] [data-settings-list-row]';
 return {kill:pick('[data-testid=automation-kill-switch]'),listTitle:pick('.automation-list h3'),newRule:pick('[data-testid=automation-list-new-rule]'),
  search:pick('input[aria-label="규칙 검색"]'),filter:pick('.automation-filter [role=combobox], .automation-filters [role=combobox]'),row:pick(rowSel),rowInner:pick(rowInnerSel),
  detailHeader:pick('[data-testid=automation-detail] header'),tabs:pick('.automation-rule-tabs'),
  panelRow:pick(loading?'.automation-rule-panel .automation-skeleton-detail-row':'.automation-rule-panel .automation-field')};
}"""
RUN_MARK_JS = """root => {
 const pick=s=>{const e=root.querySelector(s); if(!e)return null; const r=e.getBoundingClientRect(); return {x:r.left,y:r.top,w:r.width,h:r.height};};
 return {toolbar:pick('.automation-runs-toolbar'),row:pick('.automation-run-row'),head:pick('.automation-run-row .automation-run-head')};
}"""
def box(loc):
    b = loc.bounding_box(); assert b is not None, f"bounding box 없음: {loc}"; return b
def near(a, b, msg, tol=1.0):
    assert abs(a - b) <= tol, f"{msg}: {a:.1f} != {b:.1f} (diff {abs(a-b):.1f})"
def rect_near(a, b, msg, tol=1.0):
    for field in ("x", "y", "w", "h"): near(a[field], b[field], f"{msg}.{field}", tol)
def assert_no_small_text(page, workspace):
    sizes = workspace.evaluate("""root => { const bad=[]; for (const el of root.querySelectorAll('*')) {
        const style=getComputedStyle(el); if(style.display==='none'||style.visibility==='hidden')continue;
        const box=el.getBoundingClientRect(); if(box.width<=0||box.height<=0)continue;
        const own=[...el.childNodes].some(n=>n.nodeType===3&&n.textContent.trim().length>0); if(!own)continue;
        const size=parseFloat(style.fontSize); if(size<13)bad.push({tag:el.tagName,cls:String(el.className).slice(0,60),size,text:el.textContent.trim().slice(0,30)});
    } return bad; }""")
    assert not sizes, f"13px 미만 글자: {sizes[:8]}"
def assert_no_overflow(page, workspace):
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"); wide = workspace.evaluate("el => el.scrollWidth - el.clientWidth"); assert wide <= 1, f"작업 영역 가로 넘침 {wide}px"
def assert_rule_tabs_one_row(workspace):
    boxes = workspace.evaluate("""root => { const tabs=[...root.querySelectorAll('.automation-rule-tabs [role=tab]')]; const bar=root.querySelector('.automation-rule-tabs .v3-folder-picker-tabs'); if(!tabs.length||!bar)return null; const b=bar.getBoundingClientRect(); return {bar:{left:b.left,right:b.right,width:b.width,height:b.height}, tabs:tabs.map(el=>{const r=el.getBoundingClientRect();return {top:r.top,height:r.height,left:r.left,right:r.right,width:r.width};})}; }""")
    if not boxes or boxes["tabs"][0]["width"] <= 0 or boxes["tabs"][0]["height"] <= 0: return
    tabs = boxes["tabs"]; assert len(tabs) == 3, len(tabs); bar = boxes["bar"]
    assert all(abs(b["top"] - tabs[0]["top"]) <= 1 for b in tabs), tabs; assert all(abs(b["height"] - tabs[0]["height"]) <= 1 for b in tabs), tabs; assert all(abs(b["width"] - tabs[0]["width"]) <= 1.5 for b in tabs), tabs; near(min(b["left"] for b in tabs), bar["left"], "탭 줄 왼쪽", 1); near(max(b["right"] for b in tabs), bar["right"], "탭 줄 오른쪽", 1)
def assert_mobile_inputs(page, workspace):
    sizes = workspace.evaluate("""root => [...root.querySelectorAll('input:not([type=checkbox]):not([type=radio]), textarea, select, [role=combobox]')]
        .filter(el => { const r=el.getBoundingClientRect(); return r.width>0&&r.height>0; })
        .map(el => ({tag:el.tagName,size:parseFloat(getComputedStyle(el).fontSize),label:el.getAttribute('aria-label')||el.id}))""")
    small = [i for i in sizes if i["size"] < 16]; assert not small, f"모바일 입력 16px 미만: {small}"
def layout(page, workspace):
    assert_no_small_text(page, workspace); assert_no_overflow(page, workspace); assert_rule_tabs_one_row(workspace); d = workspace.evaluate(JS_LAYOUT); near(d["main"]["r"], d["ctrl"]["r"], "비상 정지 컨트롤 끝선"); near(d["ctrl"]["r"], d["ksw"]["r"], "비상 정지 스위치 끝선"); near(d["ksw"]["cy"], d["ctrl"]["cy"], "비상 정지 스위치 세로 중심", 1.5); near(d["ksw"]["cy"], d["kh3"]["cy"], "비상 정지 첫 줄 중심", 2.5); near(d["klabel"]["r"], d["ctrl"]["l"] + (d["ctrl"]["w"] - d["ksw"]["w"] - 8), "비상 정지 이름표 끝선", 3); assert d["klabelOverflow"] <= 1, d["klabelOverflow"]
    if d["detail"] and d["detail"]["vis"]: near(d["kill"]["r"], d["detail"]["r"], "비상 정지 상자·상세 끝선", 1.5)
    if d["title"] and d["title"]["vis"]:
        near(d["actions"]["r"], d["header"]["r"], "규칙 머리 동작 끝선"); near(d["asw"]["r"], d["actions"]["r"], "규칙 활성화 스위치 끝선"); near(d["arch"]["cy"], d["asw"]["cy"], "보관·활성화 세로 중심", 1.5); assert d["title"]["t"] - 2 <= d["asw"]["cy"] <= d["title"]["t"] + (d["titleLh"] or 24) + 1, (d["title"], d["titleLh"], d["asw"])
        if d["slabel"] and d["scope"] and d["slabel"]["vis"] and d["scope"]["vis"]:
            if d["slabel"]["r"] <= d["scope"]["l"] + 1: near(d["slabel"]["cy"], d["scope"]["cy"], "적용 범위 이름표·값 중심", 1.5)
            else: assert d["slabel"]["b"] <= d["scope"]["t"] + 2, (d["slabel"], d["scope"])
def rows_layout(workspace, selector, *, revision=False):
    rows = workspace.evaluate(ROWS_JS, selector); assert rows, f"행 없음: {selector}"
    for i, row in enumerate(rows):
        near(row["acts"]["r"], row["head"]["r"], f"행 {i} 동작 오른쪽 끝", 1.5); assert row["acts"]["b"] <= row["head"]["b"] + 1, row
        if row["actsKids"]: assert all(abs(k["t"] - row["actsKids"][0]["t"]) <= 1.5 for k in row["actsKids"]), f"행 {i} 동작 한 줄 아님: {row['actsKids']}"
        else: assert revision, row
        first = row["kids"][0]
        if revision:
            assert "automation-row-time" in first["cls"], first; assert any("automation-row-identity" in k["cls"] for k in row["kids"]), row["kids"]
        else:
            assert "automation-run-time" in first["cls"], first; assert len(row["kids"]) >= 3, row["kids"]; second = row["kids"][1]; assert "automation-run-state" in second["cls"] or second["slot"] == "badge", second; assert "automation-run-id" in row["kids"][-1]["cls"], row["kids"][-1]
    active = [row for row in rows if row["actsKids"]]
    for row in active[1:]:
        near(row["acts"]["l"], active[0]["acts"]["l"], "행 동작 왼쪽 열", 1.5); near(row["acts"]["r"], active[0]["acts"]["r"], "행 동작 오른쪽 열", 1.5)
def prepare(page, ctx, fake):
    page.route("**/api/**", fake.handle); page.route("**/cogito/**", fake.handle); theme = "dark" if ctx["theme"] == "dark" else "solarized-light"; page.add_init_script("localStorage.setItem('soul-language', 'ko'); localStorage.setItem('ls.webglGlass', '0');"); page.add_init_script(f"localStorage.setItem('soul-dashboard-theme', '{theme}');")
    page.add_init_script("""(() => { const apply=()=>{const h=document.documentElement;if(!h)return;h.setAttribute('data-design','index');h.setAttribute('data-look','obsidian');};
        if(document.documentElement)apply();else document.addEventListener('DOMContentLoaded',apply,{once:true}); })();""")
    page.add_init_script(NO_SERVICE_WORKER)
def assert_skin(page, ctx):
    dark = "true" if ctx["theme"] == "dark" else "false"
    page.wait_for_function(f"""() => {{ const h=document.documentElement; return h.dataset.design==='index'&&h.dataset.look==='obsidian'&&h.classList.contains('dark')==={dark}&&h.hasAttribute('data-solarized-light')==={str(ctx['theme'] != 'dark').lower()}; }}""")
def goto_global(page, ctx, dialog):
    page.goto(f"{ctx['base_url']}/dialogues?sample=settings", wait_until="domcontentloaded"); expect(dialog).to_be_visible(timeout=30000); dialog.get_by_test_id("config-category-nav").get_by_role("button", name="자동화", exact=True).click(); ws = dialog.get_by_test_id("automation-workspace"); expect(ws).to_be_visible(timeout=15000); assert_skin(page, ctx); return ws
def open_global(page, ctx, fake):
    prepare(page, ctx, fake); dialog = page.locator('[data-slot="dialog-popup"].config-dialog'); return dialog, goto_global(page, ctx, dialog)
def reopen_global(page, ctx, dialog):
    page.reload(wait_until="domcontentloaded"); expect(dialog).to_be_visible(timeout=30000); dialog.get_by_test_id("config-category-nav").get_by_role("button", name="자동화", exact=True).click(); ws = dialog.get_by_test_id("automation-workspace"); expect(ws).to_be_visible(timeout=15000); return ws
def open_folder(page, ctx, fake):
    prepare(page, ctx, fake); page.goto(f"{ctx['base_url']}/dialogues?sample=project-edit", wait_until="domcontentloaded"); dialog = page.locator('[data-slot="dialog-popup"].v3-folder-settings'); expect(dialog).to_be_visible(timeout=30000); dialog.get_by_role("tab", name="자동화", exact=True).click(); ws = dialog.get_by_test_id("automation-workspace"); expect(ws).to_be_visible(timeout=15000); assert_skin(page, ctx); return dialog, ws
def ready(workspace):
    expect(workspace.get_by_test_id("automation-kill-switch")).to_be_visible(timeout=15000); assert_rule_tabs_one_row(workspace)
def choose_option(page, trigger, label):
    trigger.click(); page.get_by_role("option", name=label, exact=True).click()
def wait_focus(page, js):
    page.wait_for_function(js, timeout=10000)
def focus_switch(page, label):
    wait_focus(page, f"""() => document.activeElement && document.activeElement.getAttribute('role')==='switch' && document.activeElement.getAttribute('aria-label')==={json.dumps(label)}""")
def close_popup(page):
    page.keyboard.press("Escape"); page.wait_for_timeout(150)
def clear_selection(page): page.evaluate("getSelection().removeAllRanges()")
def selection_text(page): return page.evaluate("getSelection().toString()")
def user_select(loc): return loc.evaluate("el => getComputedStyle(el).userSelect")
def dbl_no_select(page, loc, name):
    clear_selection(page); b = box(loc); page.mouse.dblclick(b["x"] + b["width"] / 2, b["y"] + b["height"] / 2); page.wait_for_timeout(80); text = selection_text(page).strip(); assert not text, f"{name} 더블클릭 선택됨: {text!r}"; assert user_select(loc) == "none", f"{name} user-select {user_select(loc)}"
def drag_selected(page, loc, expected, name):
    clear_selection(page); page.evaluate("document.activeElement instanceof HTMLElement && document.activeElement.blur()"); page.wait_for_timeout(60)
    target = loc.evaluate("""(el, expected) => { const walker=document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let node, all=[], full='', starts=[]; while((node=walker.nextNode())) { starts.push(full.length); all.push(node); full += node.data; }
      const idx=full.indexOf(expected); if(idx<0)return null; const locate=pos=>{ for(let i=all.length-1;i>=0;i--) if(starts[i]<=pos) return [all[i], Math.min(all[i].data.length, pos-starts[i])]; };
      const [sn,so]=locate(idx), [en,eo]=locate(idx+expected.length); const range=document.createRange(); range.setStart(sn,so); range.setEnd(en,eo); let r=range.getBoundingClientRect();
      for (let p=el.parentElement; p && p!==document.body; p=p.parentElement) { const ov=getComputedStyle(p).overflowY; if (ov==='auto'||ov==='scroll') { const b=p.getBoundingClientRect(); if (r.top < b.top+36 || r.bottom > b.bottom-36) { p.scrollTop += r.top - b.top - 60; r=range.getBoundingClientRect(); } break; } }
      return {x:r.left+1, y:r.top+r.height/2, w:Math.max(2, r.width-2)}; }""", expected)
    page.wait_for_timeout(60)
    assert target, f"{name} 선택할 글자 없음: {expected}"
    y = target["y"]; x1 = target["x"]; x2 = target["x"] + target["w"]
    page.mouse.move(x1, y); page.mouse.down(); page.mouse.move(x2, y, steps=12); page.mouse.up(); page.wait_for_timeout(80); text = selection_text(page); assert text.strip() and expected in text, f"{name} 드래그 선택 실패: {text!r}"; assert user_select(loc) == "text", f"{name} user-select {user_select(loc)}"; return text
def assert_human_labels(workspace, event="카드 작업 실패"):
    assert workspace.get_by_role("combobox", name="트리거 이벤트", exact=True).inner_text().strip() == event; assert workspace.get_by_role("combobox", name="동작 종류", exact=True).inner_text().strip() == "연결 카드 만들기"; assert workspace.get_by_role("combobox", name="담당 바인딩", exact=True).inner_text().strip() == "분류 에이전트"
def assert_list_basics(workspace, *, folder=False):
    text = workspace.inner_text(); assert "정상" not in text; assert not re.search(r"규칙 \d+개", text); assert "규칙 편집" not in text; assert "three-failures@1" not in text; assert "자동화 실행이 정지되어 있습니다." not in text; tripped = workspace.locator('[data-rule-id="rule-tripped"]'); expect(tripped).to_contain_text("고장 정지")
    if folder:
        row = workspace.locator('[data-rule-id="rule-folder"]'); expect(row).to_contain_text("비활성"); expect(row).to_contain_text("폴더"); expect(workspace.locator('[data-rule-id="rule-preset"]')).to_contain_text("시스템")
def global_overview(page, ctx):
    fake = AutomationFake(); dialog, ws = open_global(page, ctx, fake); ready(ws); assert ws.get_attribute("data-detail-open") == "true"; assert_list_basics(ws); assert_human_labels(ws); layout(page, ws); origin = ws.locator(".automation-rule-origin"); expect(origin.filter(has_text="프리셋")).to_contain_text("프리셋 3회 실패 시 에스컬레이션"); expect(origin.filter(has_text="버전")).to_contain_text("버전 7"); long_row = ws.locator('[data-rule-id="rule-long"] [data-settings-list-row]'); long_row.click(); title = ws.locator(".automation-rule-detail header h3"); expect(title).to_contain_text("긴 이름을 가진 자동화 규칙"); title_box = box(title); line_h = title.evaluate("el => parseFloat(getComputedStyle(el).lineHeight)")
    assert title_box["height"] > line_h * 1.4, (title_box, line_h); layout(page, ws); ws.locator('[data-rule-id="rule-preset"] [data-settings-list-row]').click(); expect(ws.locator(".automation-rule-detail header h3")).to_contain_text("검토 요청 분류와 에스컬레이션"); return dialog
def global_overview_768(page, ctx):
    fake = AutomationFake(); dialog, ws = open_global(page, ctx, fake); ready(ws); assert ws.evaluate("el => el.getBoundingClientRect().width") < 640, "768 첫 화면이 좁은 폭이 아님"; assert ws.get_attribute("data-detail-open") == "false"; expect(ws.locator(".automation-list-rows")).to_be_visible(); expect(ws.locator('[data-testid="automation-detail"]')).to_be_hidden(); assert ws.get_by_test_id("automation-back").count() == 0; assert_list_basics(ws); assert_no_small_text(page, ws); assert_no_overflow(page, ws); return dialog
def global_mobile(page, ctx):
    fake = AutomationFake(); dialog, ws = open_global(page, ctx, fake); ready(ws); assert ws.get_attribute("data-detail-open") == "false"; expect(ws.locator(".automation-list-rows")).to_be_visible(); assert_list_basics(ws); long_row = ws.locator('[data-rule-id="rule-long"] [data-settings-list-row]'); expect(long_row).to_contain_text("긴 이름을 가진 자동화 규칙"); long_row.click(); expect(ws.get_by_test_id("automation-detail")).to_be_visible(); assert ws.get_attribute("data-detail-open") == "true"; back = ws.get_by_test_id("automation-back"); expect(back).to_be_visible(); expect(back.locator("svg")).to_have_class(re.compile("arrow-left"))
    title = ws.locator(".automation-rule-detail header h3"); expect(title).to_contain_text("긴 이름을 가진 자동화 규칙"); assert ws.evaluate("el => el.getBoundingClientRect().width") < 640; layout(page, ws); assert_mobile_inputs(page, ws); back.click(); expect(ws.locator(".automation-list-rows")).to_be_visible(); assert ws.get_attribute("data-detail-open") == "false"
    expect(back).to_have_count(0); wait_focus(page, """() => document.activeElement?.closest('[data-rule-id]')?.getAttribute('data-rule-id') === 'rule-long'""")
    if ctx["theme"] == "light": ws.locator('[data-rule-id="rule-long"] [data-settings-list-row]').click(); expect(ws.get_by_test_id("automation-back")).to_be_visible(); layout(page, ws)
    assert_no_small_text(page, ws); assert_no_overflow(page, ws); return dialog
def global_keyboard(page, ctx):
    fake = AutomationFake(); dialog, ws = open_global(page, ctx, fake); ready(ws); trigger = ws.get_by_role("combobox", name="범위 필터", exact=True); trigger.focus(); page.keyboard.press("ArrowDown"); popup = page.locator('[data-slot="select-popup"]'); expect(popup).to_be_visible(); page.keyboard.press("Escape"); page.wait_for_timeout(250)
    still_open = popup.evaluate("""el => { if(!el.getClientRects().length)return false; const s=getComputedStyle(el); return s.display!=='none'&&s.visibility!=='hidden'&&Number(s.opacity)>0; }""")
    assert not still_open, popup.evaluate("el => el.outerHTML.slice(0,240)"); assert trigger.evaluate("el => el === document.activeElement"), page.evaluate("document.activeElement?.outerHTML?.slice(0,160)"); page.keyboard.press("Tab"); assert page.evaluate("document.querySelector('.config-dialog')?.contains(document.activeElement)"); return dialog
def global_resize(page, ctx):
    fake = AutomationFake(); dialog, ws = open_global(page, ctx, fake); ready(ws); original = page.viewport_size; search = ws.locator('input[aria-label="규칙 검색"]'); search.fill("검토"); page.set_viewport_size({"width": 768, "height": original["height"]}); page.wait_for_timeout(350); assert ws.evaluate("el => el.getBoundingClientRect().width") < 640; assert search.input_value() == "검토"; assert ws.get_attribute("data-detail-open") == "true"; expect(ws.locator(".automation-rule-detail header h3")).to_contain_text("검토 요청 분류와 에스컬레이션"); layout(page, ws); page.set_viewport_size(original); page.wait_for_timeout(350)
    assert search.is_visible() and search.input_value() == "검토"; assert ws.get_attribute("data-detail-open") == "true"; expect(ws.locator(".automation-rule-detail header h3")).to_contain_text("검토 요청 분류와 에스컬레이션"); search.fill(""); return dialog
def global_loading(page, ctx):
    fake = AutomationFake(hold_catalog=True); dialog, ws = open_global(page, ctx, fake); loading = ws.get_by_test_id("automation-loading"); expect(loading).to_be_visible(); narrow = ctx["width"] == 390; assert ws.get_attribute("data-detail-open") == ("false" if narrow else "true"); before = ws.evaluate(MARK_JS, True); fake.release_catalog(); ready(ws)
    if narrow: expect(ws.locator('[data-rule-id] [data-settings-list-row]').first).to_be_visible()
    else: expect(ws.locator('[data-testid="automation-detail"] header h3')).to_be_visible()
    after = ws.evaluate(MARK_JS, False); keys = ("kill", "listTitle", "newRule", "search", "filter", "row", "rowInner") if narrow else ("kill", "listTitle", "newRule", "search", "filter", "row", "rowInner", "detailHeader", "tabs", "panelRow")
    for key in keys:
        assert before.get(key) and after.get(key), (key, before.get(key), after.get(key)); rect_near(before[key], after[key], f"로딩 전후 {key}")
    fake.hold_catalog = True; ws = reopen_global(page, ctx, dialog); expect(ws.get_by_test_id("automation-loading")).to_be_visible(); return dialog
def global_load_error(page, ctx):
    fake = AutomationFake(fail_catalog=True); dialog, ws = open_global(page, ctx, fake); error = ws.get_by_test_id("automation-load-error"); expect(error).to_be_visible(timeout=15000); expect(error).to_contain_text("다시 시도"); assert_no_overflow(page, ws); fake.fail_catalog = False; error.get_by_role("button", name="다시 시도", exact=True).click(); ready(ws); expect(error).to_have_count(0); fake.fail_catalog = True; ws = reopen_global(page, ctx, dialog); expect(ws.get_by_test_id("automation-load-error")).to_be_visible(timeout=15000); assert_no_overflow(page, ws); return dialog
def global_edit_422(page, ctx):
    errors = [
        {"path": "definition.cooldownSeconds", "message": "쿨다운은 0 이상의 정수여야 합니다."},
        {"path": "trigger.id", "message": "트리거 ID가 필요합니다."},
        {"path": "then.0.linkType", "message": "링크 종류가 필요합니다."},
        {"path": "custom.unknown", "message": "알 수 없는 경로 오류입니다."},
    ]; fake = AutomationFake(validation_errors=errors); dialog, ws = open_global(page, ctx, fake); ready(ws); ws.locator("form.automation-editor").get_by_role("button", name="저장", exact=True).click(); summary = ws.get_by_test_id("automation-form-errors"); expect(summary).to_be_visible(); text = summary.inner_text()
    for path in ("definition.cooldownSeconds", "trigger.id", "then.0.linkType", "custom.unknown"): assert path in text, (path, text)
    for msg in ("쿨다운은 0 이상의 정수여야 합니다.", "트리거 ID가 필요합니다.", "링크 종류가 필요합니다.", "알 수 없는 경로 오류입니다."):
        assert msg in text, msg
    expect(ws.get_by_test_id("automation-advanced")).to_have_attribute("open", ""); assert page.evaluate("document.activeElement?.getAttribute('data-field-path')") == "definition.cooldownSeconds"
    for path in ("definition.trigger.id", "definition.then.0.linkType", "definition.cooldownSeconds"):
        expect(ws.locator(f'[data-error-path="{path}"]')).to_be_visible()
    drag_selected(page, summary.locator("li").first, "definition.cooldownSeconds", "오류 요약"); clear_selection(page); detail = ws.get_by_test_id("automation-detail"); detail.evaluate("el => el.scrollTop = 0"); layout(page, ws); return dialog
def reset_rules_fixture():
    rules = AutomationFake.default_rules(); return AutomationFake(rules=rules, global_first_rules=[rules[2], rules[0], rules[1]])
def global_tripped_revisions(page, ctx):
    fake = reset_rules_fixture(); dialog, ws = open_global(page, ctx, fake); ready(ws); health = ws.get_by_test_id("automation-health"); expect(health).to_be_visible(); expect(health).to_contain_text("연속 실패 5회"); expect(health).to_contain_text("run-0199f0c7-5f4a-7c31-9b10-0000000000e1"); health.get_by_role("button", name="서킷 리셋", exact=True).click(); expect(ws.get_by_test_id("automation-health")).to_have_count(0, timeout=10000); ws.get_by_role("tab", name="리비전", exact=True).click(); revs = ws.get_by_test_id("automation-revisions"); expect(revs).to_be_visible()
    rows = ws.get_by_test_id("automation-revision-row"); expect(rows).to_have_count(3); rows_layout(ws, '[data-testid="automation-revision-row"]', revision=True); row = ws.locator('[data-testid="automation-revision-row"][data-revision-id="rule-tripped-rev-1"]'); expect(row).to_be_visible(); row.locator("details summary").click(); expect(row.locator("details pre")).to_be_visible(); expect(row.locator("details pre")).to_contain_text('"cooldownSeconds": 1800'); row.get_by_role("button", name="복원", exact=True).click(); expect(row.get_by_text("현재 활성")).to_be_visible(timeout=10000); assert fake.rules["rule-tripped"]["activeRevisionId"] == "rule-tripped-rev-1"; layout(page, ws); return dialog
def global_editor_conditions(page, ctx):
    rule = make_rule("rule-conditions", "조건 그룹 편집", description="여러 조건과 그룹을 조합합니다.", definition=CONDITION_DEFINITION, version=3); fake = AutomationFake(rules=[rule], global_first_rules=[rule]); dialog, ws = open_global(page, ctx, fake); ready(ws)
    if ctx["width"] == 390: ws.locator('[data-rule-id="rule-conditions"] [data-settings-list-row]').click(); expect(ws.get_by_test_id("automation-detail")).to_be_visible(); assert_mobile_inputs(page, ws)
    conditions = ws.locator('section[data-field-path="definition.when"]'); expect(conditions).to_be_visible(); values = conditions.locator('input[aria-label="값"]'); expect(values).to_have_count(4); first_row = conditions.locator(".automation-predicate-row").first; remove = first_row.locator('button[aria-label="조건 삭제"]'); expect(remove).to_be_visible()
    remove_box = box(remove); row_box = box(first_row); near(remove_box["x"] + remove_box["width"], row_box["x"] + row_box["width"], "조건 삭제 단추 행 끝", 2); assert remove_box["x"] > row_box["x"] + row_box["width"] * 0.55; remove.click(); expect(values).to_have_count(3); assert values.first.input_value() == "queued"; preview = ws.get_by_test_id("automation-json-preview"); expect(preview).to_contain_text('"value": "queued"'); assert '"review"' not in preview.inner_text(); in_trigger = conditions.locator('.automation-predicate-leaf').filter(has_text="목록에 포함").get_by_role("combobox", name="비교", exact=True).first
    choose_option(page, in_trigger, "목록에 없음"); assert conditions.locator('.automation-predicate-leaf').filter(has_text="목록에 없음").count() >= 1; leaf_input = conditions.locator('.automation-predicate-leaf').filter(has=page.get_by_role("combobox", name="비교", exact=True).filter(has_text="목록에 없음")).locator('input[aria-label="값"]').first; leaf_input.fill("null, fix"); expect(preview).to_contain_text('"op": "not_in"'); expect(preview).to_contain_text('"fix"'); root = conditions.locator('.automation-predicate-group[data-depth="0"]').first; root_actions = root.locator(':scope > .automation-predicate-actions')
    expect(root_actions.get_by_role("button", name="조건 추가", exact=True)).to_be_visible(); expect(root_actions.get_by_role("button", name="그룹 추가", exact=True)).to_be_visible(); root_actions.get_by_role("button", name="그룹 추가", exact=True).click(); nested = conditions.locator('.automation-predicate-group[data-depth="1"][data-group-kind="or"]').last; expect(nested).to_be_visible(); rb, nb = box(root), box(nested); styles = nested.evaluate("el => { const s=getComputedStyle(el); return {ml:s.marginInlineStart,bw:s.borderInlineStartWidth,bl:s.borderInlineStartColor,bg:s.backgroundColor}; }"); styles_root = root.evaluate("el => getComputedStyle(el).backgroundColor")
    assert nb["x"] > rb["x"] + 4, (rb, nb); assert styles["bw"] == "2px" and styles["bl"] != "" and styles["bg"] != styles_root, styles; nested_actions = nested.locator(':scope > .automation-predicate-actions'); expect(nested_actions.get_by_role("button", name="조건 추가", exact=True)).to_be_visible(); expect(nested_actions.get_by_role("button", name="그룹 추가", exact=True)).to_be_visible(); nested_actions.get_by_role("button", name="그룹 추가", exact=True).click(); deep = nested.locator('.automation-predicate-group[data-depth="2"]').first; expect(deep).to_be_visible(); nb2, db = box(nested), box(deep); assert db["x"] > nb2["x"] + 4, (nb2, db)
    deep_actions = deep.locator(':scope > .automation-predicate-actions'); expect(deep_actions.get_by_role("button", name="조건 추가", exact=True)).to_be_visible(); expect(deep_actions.get_by_role("button", name="그룹 추가", exact=True)).to_have_count(0); expect(deep.locator(':scope > .automation-predicate-group-head').get_by_role("combobox", name="조건 결합", exact=True)).to_be_visible(); combo = nested.locator(':scope > .automation-predicate-group-head').get_by_role("combobox", name="조건 결합", exact=True); choose_option(page, combo, "일치하지 않음"); expect(preview).to_contain_text('"not"')
    return_on = ws.locator('[data-field-path="definition.then.0.returnOn"]'); terminal = ws.locator('[data-field-path="definition.then.0.terminal"]'); expect(return_on).to_be_visible(); expect(terminal).to_be_visible(); expect(return_on).to_contain_text("완료로 볼 상태"); expect(terminal).to_contain_text("종료 동작"); assert box(terminal)["y"] > box(return_on)["y"] + box(return_on)["height"] - 1; conditions.scroll_into_view_if_needed(); layout(page, ws); return dialog
def global_editor_top(page, ctx):
    fake = AutomationFake(); dialog, ws = open_global(page, ctx, fake); ready(ws)
    if ctx["width"] == 390:
        ws.locator('[data-rule-id="rule-preset"] [data-settings-list-row]').click(); expect(ws.get_by_test_id("automation-detail")).to_be_visible()
    detail = ws.get_by_test_id("automation-detail"); detail.evaluate("el => el.scrollTop = 0"); expect(ws.locator('[data-field-path="description"] textarea[aria-label="설명"]')).to_be_visible(); assert ws.locator(".automation-textarea").count() == 0; trigger = ws.locator('section[data-field-path="definition.trigger"]'); expect(trigger).to_be_visible()
    for label, value in (("트리거 종류", "임계값"), ("트리거 이벤트", "카드 작업 실패"), ("트리거 ID", "failures")):
        if label == "트리거 ID": assert trigger.get_by_label("트리거 ID").input_value() == value
        else: assert trigger.get_by_role("combobox", name=label, exact=True).inner_text().strip() == value
    for label, value in (("임계값", "3"), ("기간(일)", "30"), ("중복 기준", "terminationKey")): assert trigger.get_by_label(label).input_value() == value
    event_select = trigger.get_by_role("combobox", name="트리거 이벤트", exact=True); event_select.click()
    for name in ("카드 상태 진입", "카드 작업 실패", "카드 시도 성공", "카드 완료", "카드 취소", "카드 재개", "카드 수동 초기화", "자동화 실행 억제"):
        expect(page.get_by_role("option", name=name, exact=True)).to_be_visible()
    close_popup(page); expect(event_select).to_be_focused(); assert_human_labels(ws); trigger.scroll_into_view_if_needed(); layout(page, ws)
    if ctx["width"] == 390: assert_mobile_inputs(page, ws)
    return dialog
def global_action_top(page, ctx):
    fake = AutomationFake(); dialog, ws = open_global(page, ctx, fake); ready(ws)
    if ctx["width"] == 390:
        ws.locator('[data-rule-id="rule-preset"] [data-settings-list-row]').click(); expect(ws.get_by_test_id("automation-detail")).to_be_visible()
    actions = ws.locator('section[data-field-path="definition.then"]'); actions.evaluate("el => { const d = el.closest('.automation-detail'); d.scrollTop = el.getBoundingClientRect().top - d.getBoundingClientRect().top + d.scrollTop; }"); expect(actions).to_be_visible(); assert_human_labels(ws); expect(actions.get_by_label("링크 종류")).to_have_value("escalation"); expect(actions.get_by_role("combobox", name="대상 폴더", exact=True)).to_contain_text("원본 폴더"); expect(actions.locator('[data-field-path="definition.then.0.returnOn"]')).to_be_visible(); expect(actions.locator('[data-field-path="definition.then.0.terminal"]')).to_be_visible(); layout(page, ws)
    if ctx["width"] == 390: assert_mobile_inputs(page, ws)
    return dialog
def global_runs_open(page, ctx, fake):
    dialog, ws = open_global(page, ctx, fake); ready(ws)
    if ws.evaluate("el => el.getBoundingClientRect().width") < 640 and ws.get_attribute("data-detail-open") == "false":
        ws.locator('[data-rule-id="rule-preset"] [data-settings-list-row]').click(); expect(ws.get_by_test_id("automation-detail")).to_be_visible()
    ws.get_by_role("tab", name="실행 이력", exact=True).click(); return dialog, ws
def global_runs(page, ctx):
    fake = AutomationFake(); dialog, ws = global_runs_open(page, ctx, fake); runs = ws.get_by_test_id("automation-runs"); expect(runs).to_be_visible(); rows = ws.get_by_test_id("automation-run-row"); expect(rows).to_have_count(2, timeout=10000); rows_layout(ws, '[data-testid="automation-run-row"]'); detail = ws.get_by_test_id("automation-detail"); detail.evaluate("el => el.scrollTop = el.scrollHeight"); expect(rows).to_have_count(3, timeout=10000); assert "더 불러오기" not in runs.inner_text() and runs.get_by_role("button", name="더 불러오기", exact=True).count() == 0; choose_option(page, runs.get_by_role("combobox", name="실행 상태 필터", exact=True), "억제됨")
    expect(rows).to_have_count(1, timeout=10000); rows_layout(ws, '[data-testid="automation-run-row"]'); row = ws.locator('[data-testid="automation-run-row"][data-run-id="run-0199f0c7-5f4a-7c31-9b10-000000000041"]'); expect(row).to_be_visible(); row.get_by_role("button", name="자세히", exact=True).click(); details = row.get_by_test_id("automation-run-details"); expect(details).to_contain_text("억제 사유: 같은 카드의 쿨다운 시간이 아직 지나지 않았습니다"); row.get_by_role("button", name="리플레이", exact=True).click(); notice = ws.get_by_test_id("automation-replay-notice"); expect(notice).to_be_visible(timeout=10000); expect(notice).to_contain_text("다시 실행을 예약했습니다:")
    drag_selected(page, row.locator(".automation-run-id"), "run-0199", "실행 ID"); clear_selection(page); detail.evaluate("el => el.scrollTop = 0"); layout(page, ws); return dialog
def global_runs_768(page, ctx):
    fake = AutomationFake(); dialog, ws = global_runs_open(page, ctx, fake); runs = ws.get_by_test_id("automation-runs"); expect(runs).to_be_visible(); expect(ws.get_by_test_id("automation-run-row")).to_have_count(2, timeout=10000); rows_layout(ws, '[data-testid="automation-run-row"]'); layout(page, ws); return dialog
def global_runs_mobile(page, ctx):
    fake = AutomationFake(); dialog, ws = global_runs_open(page, ctx, fake); runs = ws.get_by_test_id("automation-runs"); expect(runs).to_be_visible(); expect(ws.get_by_test_id("automation-run-row")).to_have_count(2, timeout=10000); rows_layout(ws, '[data-testid="automation-run-row"]'); assert_mobile_inputs(page, ws); layout(page, ws); return dialog
def global_runs_403(page, ctx):
    fake = AutomationFake(replay_status=403); dialog, ws = global_runs_open(page, ctx, fake); runs = ws.get_by_test_id("automation-runs"); expect(runs).to_be_visible(); row = ws.locator('[data-testid="automation-run-row"]').first; expect(row).to_be_visible(timeout=10000); row.get_by_role("button", name="리플레이", exact=True).click(); error = ws.get_by_test_id("automation-replay-error"); expect(error).to_be_visible(timeout=10000); expect(error).to_contain_text("같은 계보의 실행은 다시 실행할 수 없습니다."); layout(page, ws); return dialog
def global_runs_error_retry(page, ctx):
    fake = AutomationFake(fail_runs=True); dialog, ws = global_runs_open(page, ctx, fake); error = ws.locator('[data-testid="automation-runs"]').get_by_role("alert"); expect(error).to_contain_text("실행 이력을 불러오지 못했습니다.", timeout=15000); fake.fail_runs = False; error.get_by_role("button", name="다시 시도", exact=True).click(); expect(ws.get_by_test_id("automation-run-row")).to_have_count(2, timeout=10000); layout(page, ws); return dialog
def global_runs_loading(page, ctx):
    fake = AutomationFake(hold_runs=True); dialog, ws = global_runs_open(page, ctx, fake); loading = ws.get_by_test_id("automation-runs-loading"); expect(loading).to_be_visible(timeout=10000); runs = ws.get_by_test_id("automation-runs"); before = runs.evaluate(RUN_MARK_JS); fake.release_runs(); expect(ws.get_by_test_id("automation-run-row")).to_have_count(2, timeout=10000); after = runs.evaluate(RUN_MARK_JS)
    for key in ("toolbar", "row", "head"): assert before.get(key) and after.get(key), (key, before, after); rect_near(before[key], after[key], f"실행 로딩 전후 {key}")
    filter_trigger = runs.get_by_role("combobox", name="실행 상태 필터", exact=True); fake.hold_runs = True; choose_option(page, filter_trigger, "권한 회수"); assert filter_trigger.inner_text().strip() == "권한 회수"; fake.release_runs(); expect(runs.get_by_text("실행 이력이 없습니다.")).to_be_visible(timeout=10000); assert filter_trigger.inner_text().strip() == "권한 회수"; fake.hold_runs = True; choose_option(page, filter_trigger, "대기"); expect(ws.get_by_test_id("automation-runs-loading")).to_be_visible(timeout=10000); assert filter_trigger.inner_text().strip() == "대기"; layout(page, ws); return dialog
def global_runs_replay_loading(page, ctx):
    fake = AutomationFake(hold_replay=True); dialog, ws = global_runs_open(page, ctx, fake); row = ws.locator('[data-testid="automation-run-row"]').first; expect(row).to_be_visible(timeout=10000); row.get_by_role("button", name="리플레이", exact=True).click(); expect(row.get_by_role("button", name="예약 중…", exact=True)).to_be_disabled(); rows_layout(ws, '[data-testid="automation-run-row"]'); layout(page, ws); return dialog
def kill_confirm_open(page, ws, label):
    ws.get_by_role("switch", name=label, exact=True).click(); confirm = ws.get_by_test_id("automation-kill-confirm"); expect(confirm).to_be_visible()
    wait_focus(page, """() => document.activeElement?.tagName === 'TEXTAREA' && document.activeElement?.getAttribute('aria-label') === '정지 사유'""")
    return confirm
def global_kill_confirm(page, ctx):
    fake = AutomationFake(); dialog, ws = open_global(page, ctx, fake); ready(ws); label = "전체 자동화 중지"; confirm = kill_confirm_open(page, ws, label); confirm.get_by_role("button", name="취소", exact=True).click(); expect(confirm).to_have_count(0); focus_switch(page, label); confirm = kill_confirm_open(page, ws, label); confirm.get_by_role("textbox", name="정지 사유").fill("배포 점검 때문에 잠시 멈춥니다."); expect(confirm).to_contain_text("자동화를 정지할까요?"); layout(page, ws); return dialog
def global_kill_stopped(page, ctx):
    fake = AutomationFake(); dialog, ws = open_global(page, ctx, fake); ready(ws); label = "전체 자동화 중지"; confirm = kill_confirm_open(page, ws, label); confirm.get_by_role("textbox", name="정지 사유").fill("배포 점검 때문에 잠시 멈춥니다."); confirm.get_by_role("button", name="정지", exact=True).click(); section = ws.get_by_test_id("automation-kill-switch"); expect(section).to_have_attribute("data-stopped", "true", timeout=10000); focus_switch(page, label); assert fake.kill_puts and fake.kill_puts[0].get("stopped") is True and fake.kill_puts[0].get("reason") == "배포 점검 때문에 잠시 멈춥니다."; assert fake.kill_puts[0].get("expectedVersion") == 3 and not fake.kill_puts[0].get("folderId")
    expect(ws.get_by_test_id("automation-kill-meta")).to_have_count(0); assert "자동화 실행이 정지되어 있습니다." not in ws.inner_text(); layout(page, ws); return dialog
def global_kill_resumed(page, ctx):
    fake = AutomationFake(global_stopped=True); dialog, ws = open_global(page, ctx, fake); ready(ws); label = "전체 자동화 중지"; expect(ws.get_by_test_id("automation-kill-switch")).to_have_attribute("data-stopped", "true"); confirm = kill_confirm_open(page, ws, label); expect(confirm).to_contain_text("자동화를 다시 시작할까요?"); confirm.get_by_role("textbox", name="정지 사유").fill("점검 끝"); confirm.get_by_role("button", name="다시 시작", exact=True).click(); expect(ws.get_by_test_id("automation-kill-switch")).to_have_attribute("data-stopped", "false", timeout=10000); focus_switch(page, label); assert fake.kill_puts and fake.kill_puts[0].get("stopped") is False and fake.kill_puts[0].get("reason") == "점검 끝"
    fake.kill["global"] = True; ws = reopen_global(page, ctx, dialog); ready(ws); confirm = kill_confirm_open(page, ws, label); confirm.get_by_role("textbox", name="정지 사유").fill("점검 끝"); expect(confirm).to_contain_text("다시 시작"); return dialog
def global_archive_confirm(page, ctx):
    fake = AutomationFake(); dialog, ws = open_global(page, ctx, fake); ready(ws)
    if ws.get_attribute("data-detail-open") == "false":
        ws.locator('[data-rule-id="rule-preset"] [data-settings-list-row]').click(); expect(ws.get_by_test_id("automation-detail")).to_be_visible()
    archive = ws.get_by_test_id("automation-archive-button").locator("button"); archive.click(); confirm = ws.get_by_test_id("automation-archive-confirm"); expect(confirm).to_be_visible()
    wait_focus(page, """() => document.activeElement?.textContent?.trim() === '취소'""")
    confirm.get_by_role("button", name="취소", exact=True).click(); expect(confirm).to_have_count(0); wait_focus(page, """() => !!document.activeElement?.closest('[data-testid="automation-archive-button"]')""")
    archive.click(); confirm = ws.get_by_test_id("automation-archive-confirm"); expect(confirm).to_be_visible(); confirm.get_by_role("button", name="보관", exact=True).click(); expect(ws.locator('[data-rule-id="rule-preset"]')).to_have_count(0, timeout=10000)
    wait_focus(page, """() => document.activeElement?.closest('[data-rule-id]')?.getAttribute('data-rule-id') === 'rule-tripped'""")
    if ws.get_attribute("data-detail-open") == "false":
        ws.locator('[data-rule-id="rule-tripped"] [data-settings-list-row]').click(); expect(ws.get_by_test_id("automation-detail")).to_be_visible()
    ws.get_by_test_id("automation-archive-button").locator("button").click(); confirm = ws.get_by_test_id("automation-archive-confirm"); expect(confirm).to_be_visible()
    wait_focus(page, """() => document.activeElement?.textContent?.trim() === '취소'"""); expect(confirm).to_contain_text("빌드 실패 반복 대응"); layout(page, ws); return dialog
def global_dirty_draft(page, ctx):
    fake = AutomationFake(); dialog, ws = open_global(page, ctx, fake); ready(ws); name = ws.locator('input[aria-label="이름"]'); name.fill("임시 이름"); value = ws.locator('input[aria-label="값"]'); value.fill("null, ci_fix, extra"); advanced = ws.get_by_test_id("automation-advanced"); advanced.locator("summary").click(); cooldown = ws.locator('input[aria-label="쿨다운(초)"]'); cooldown.fill("7200"); detail = ws.get_by_test_id("automation-detail"); detail.evaluate("el => el.scrollTop = 176"); ws.get_by_role("tab", name="리비전", exact=True).evaluate("el => el.click()"); expect(ws.get_by_test_id("automation-revision-row")).to_have_count(3, timeout=10000)
    ws.get_by_role("tab", name="실행 이력", exact=True).evaluate("el => el.click()"); expect(ws.get_by_test_id("automation-runs-loading")).to_have_count(0, timeout=10000); ws.get_by_role("tab", name="편집", exact=True).evaluate("el => el.click()"); expect(name).to_have_value("임시 이름"); assert value.input_value() == "null, ci_fix, extra"; expect(advanced).to_have_attribute("open", ""); assert cooldown.input_value() == "7200"; assert detail.evaluate("el => el.scrollTop") == 176; ws.locator('[data-rule-id="rule-tripped"] [data-settings-list-row]').click(); leave = dialog.locator('.agent-save-bar[role="alert"]'); expect(leave).to_contain_text("빌드 실패 반복 대응")
    wait_focus(page, """() => document.activeElement?.textContent?.trim() === '계속 편집'"""); leave.get_by_role("button", name="계속 편집", exact=True).click()
    expect(leave).to_have_count(0); assert name.input_value() == "임시 이름"; dialog.locator('button[aria-label="닫기"]').first.click(); discard = dialog.locator(".config-discard"); expect(discard).to_be_visible(); expect(discard).to_contain_text("저장하지 않은 변경이 있습니다"); discard.get_by_role("button", name="계속 편집", exact=True).click(); expect(discard).to_have_count(0); assert name.input_value() == "임시 이름"; ws.locator('[data-testid="automation-list-new-rule"]').click(); leave = dialog.locator('.agent-save-bar[role="alert"]'); expect(leave).to_contain_text("새 규칙"); leave.get_by_role("button", name="버리고 이동", exact=True).click(); expect(ws.locator(".automation-editor-head h3")).to_contain_text("새 규칙")
    assert ws.locator('input[aria-label="이름"]').input_value() == ""; ws.locator(".automation-editor").get_by_role("button", name="취소", exact=True).click(); expect(ws.locator('input[aria-label="이름"]')).to_have_value("검토 요청 분류와 에스컬레이션"); ws.locator('input[aria-label="이름"]').fill("저장할 이름"); expect(dialog.locator(".agent-save-bar")).to_be_visible(); layout(page, ws); return dialog
def global_new_rule_form(page, ctx):
    fake = AutomationFake(); dialog, ws = open_global(page, ctx, fake); ready(ws); ws.locator('[data-testid="automation-list-new-rule"]').click(); expect(ws.locator(".automation-editor-head h3")).to_contain_text("새 규칙"); assert ws.locator('input[aria-label="이름"]').input_value() == ""; expect(ws.locator(".automation-static-value")).to_have_text("시스템 전체"); assert ws.locator('[data-field-path="inheritToChildren"]').count() == 0; assert ws.get_by_role("combobox", name="트리거 이벤트", exact=True).inner_text().strip() == "카드 상태 진입"; assert_human_labels(ws, "카드 상태 진입"); layout(page, ws); return dialog
def global_selection(page, ctx):
    fake = AutomationFake(); dialog, ws = open_global(page, ctx, fake); ready(ws); expect(ws.get_by_test_id("automation-detail")).to_be_visible(timeout=15000); tab = ws.locator('.automation-rule-tabs [role="tab"]').first; expect(tab).to_be_visible(timeout=10000); dbl_no_select(page, tab, "탭"); label = ws.locator(".automation-kill-switch-label"); dbl_no_select(page, label, "스위치 이름표"); row = ws.locator('[data-rule-id="rule-preset"] [data-settings-list-row]'); dbl_no_select(page, row, "목록 행"); page.evaluate("() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))"); preview = ws.get_by_test_id("automation-json-preview"); preview.evaluate("el => { const d = el.closest('.automation-detail'); d.scrollTop = el.getBoundingClientRect().top - d.getBoundingClientRect().top + d.scrollTop - 16; }"); drag_selected(page, preview, '"automation"', "JSON 미리보기"); layout(page, ws); return dialog
def folder_new_rule_form(page, ctx):
    fake = AutomationFake(empty_folder=True); dialog, ws = open_folder(page, ctx, fake); ready(ws); ws.locator('[data-testid="automation-list-new-rule"]').click(); expect(ws.locator(".automation-editor-head h3")).to_contain_text("새 규칙"); assert ws.locator('input[aria-label="이름"]').input_value() == ""; scope = ws.get_by_role("combobox", name="적용 범위", exact=True); assert scope.inner_text().strip() == "선택한 폴더"; checkbox = ws.locator('[data-field-path="inheritToChildren"] [data-slot="checkbox"]'); expect(checkbox).to_be_visible()
    checked = checkbox.evaluate("el => el.getAttribute('aria-checked') === 'true' || el.hasAttribute('data-checked')"); assert checked, checkbox.evaluate("el => el.outerHTML"); assert ws.get_by_role("combobox", name="트리거 이벤트", exact=True).inner_text().strip() == "카드 상태 진입"; assert_human_labels(ws, "카드 상태 진입"); layout(page, ws); return dialog
def folder_empty_cta(page, ctx):
    fake = AutomationFake(empty_folder=True); dialog, ws = open_folder(page, ctx, fake); ready(ws); assert ws.get_attribute("data-detail-open") == "false"; empty = ws.get_by_test_id("automation-empty"); expect(empty).to_be_visible(); expect(empty).to_contain_text("등록된 규칙이 없습니다"); expect(empty).to_contain_text("3회 실패 시 에스컬레이션 카드를 만드는 기본 규칙으로 시작할 수 있습니다."); preset = empty.get_by_role("button", name="3회 실패 규칙으로 시작", exact=True); blank = empty.get_by_role("button", name="새 규칙", exact=True); expect(preset).to_be_visible(); expect(blank).to_be_visible(); assert "from-accent-blue" in preset.get_attribute("class") and "from-accent-blue" not in blank.get_attribute("class")
    aside_box = box(ws.locator('[data-testid="automation-list-detail"] > aside')); assert all(box(b)["y"] >= aside_box["y"] - 1 and box(b)["y"] + box(b)["height"] <= aside_box["y"] + aside_box["height"] + 1 for b in (preset, blank))
    bindings = ws.get_by_test_id("automation-bindings"); expect(bindings).to_be_visible(); assert ws.locator('[data-testid="automation-list-detail"] [data-testid="automation-bindings"]').count() == 0; assert not fake.created_rules and not any(m == "POST" and p.endswith("/rules") for m, p in fake.requests); layout(page, ws); return dialog
def folder_empty_preset_422(page, ctx):
    fake = AutomationFake(empty_folder=True, validation_errors=[{"path": "definition.cooldownSeconds", "message": "쿨다운은 0 이상의 정수여야 합니다."}]); dialog, ws = open_folder(page, ctx, fake); ready(ws); empty = ws.get_by_test_id("automation-empty"); expect(empty).to_be_visible(); empty.get_by_role("button", name="3회 실패 규칙으로 시작", exact=True).click(); preview = ws.get_by_test_id("automation-json-preview"); expect(preview).to_contain_text('"threshold": 3'); ws.locator("form.automation-editor").get_by_role("button", name="만들기", exact=True).click(); expect(ws.get_by_test_id("automation-form-errors")).to_be_visible()
    expect(ws.get_by_test_id("automation-advanced")).to_have_attribute("open", ""); assert page.evaluate("document.activeElement?.getAttribute('data-field-path')") == "definition.cooldownSeconds"; ws.get_by_test_id("automation-detail").evaluate("el => el.scrollTop = 0"); layout(page, ws); return dialog
def folder_empty_preset_saved(page, ctx):
    fake = AutomationFake(empty_folder=True); dialog, ws = open_folder(page, ctx, fake); ready(ws); ws.get_by_test_id("automation-empty").get_by_role("button", name="3회 실패 규칙으로 시작", exact=True).click(); expect(ws.get_by_test_id("automation-json-preview")).to_contain_text('"threshold": 3'); ws.locator("form.automation-editor").get_by_role("button", name="만들기", exact=True).click(); expect(ws.locator(".automation-rule-detail header h3")).to_contain_text("3회 실패 시 에스컬레이션", timeout=10000); assert len(fake.created_rules) == 1 and fake.created_rules[0].get("preset") == "three-failures@1", fake.created_rules
    assert ws.locator('[data-rule-id="rule-created-1"]').count() == 1; expect(ws.get_by_test_id("automation-detail")).to_be_visible(); assert_human_labels(ws); layout(page, ws); return dialog
def folder_bindings(page, ctx):
    fake = AutomationFake(conflict_bindings=True); dialog, ws = open_folder(page, ctx, fake); ready(ws); bindings = ws.get_by_test_id("automation-bindings"); expect(bindings).to_be_visible(); assert ws.locator('[data-testid="automation-list-detail"] [data-testid="automation-bindings"]').count() == 0; combo = bindings.get_by_role("combobox", name="분류 에이전트", exact=True); expect(combo).to_be_visible(); choose_option(page, combo, "분류 담당"); assert combo.inner_text().strip() == "분류 담당"; bindings.get_by_role("button", name="바인딩 저장", exact=True).click(); alert = bindings.get_by_role("alert"); expect(alert).to_contain_text("다른 곳에서 먼저 바뀌었습니다")
    assert combo.inner_text().strip() == "분류 담당"; assert fake.binding_puts and fake.binding_puts[0].get("expectedVersion") == 1; bindings.get_by_role("button", name="바인딩 저장", exact=True).click(); expect(bindings.get_by_role("status")).to_contain_text("바인딩을 저장했습니다.", timeout=10000); assert len(fake.binding_puts) == 2 and fake.binding_puts[1].get("expectedVersion") == 2; assert fake.bindings["bindings"]["triage"] == "agent-triage"; assert "바인딩 버전" not in bindings.inner_text(); assert bindings.get_by_test_id("automation-bindings-version").count() == 0; assert ws.get_by_role("combobox", name="분류 에이전트", exact=True).count() >= 1; layout(page, ws); return dialog
def folder_narrow_back(page, ctx):
    fake = AutomationFake(); dialog, ws = open_folder(page, ctx, fake); ready(ws); assert ws.evaluate("el => el.getBoundingClientRect().width") < 640, "좁은 폭 아님"; assert ws.get_attribute("data-detail-open") == "false"; expect(ws.locator(".automation-list-rows")).to_be_visible(); expect(ws.locator('[data-testid="automation-detail"]')).to_be_hidden(); assert ws.get_by_test_id("automation-back").count() == 0; assert_list_basics(ws, folder=True); ws.locator('[data-rule-id="rule-preset"] [data-settings-list-row]').click(); expect(ws.get_by_test_id("automation-detail")).to_be_visible()
    assert ws.get_attribute("data-detail-open") == "true"; back = ws.get_by_test_id("automation-back"); expect(back).to_be_visible(); expect(back.locator("svg")).to_have_class(re.compile("arrow-left")); layout(page, ws); back.click(); expect(ws.locator(".automation-list-rows")).to_be_visible(); expect(back).to_have_count(0); assert ws.get_attribute("data-detail-open") == "false"
    wait_focus(page, """() => document.activeElement?.closest('[data-rule-id]')?.getAttribute('data-rule-id') === 'rule-preset'""")
    assert_no_small_text(page, ws); assert_no_overflow(page, ws); return dialog
def folder_kill_confirm(page, ctx):
    fake = AutomationFake(); dialog, ws = open_folder(page, ctx, fake); ready(ws); assert ws.get_attribute("data-detail-open") == "false"; confirm = kill_confirm_open(page, ws, "이 폴더 자동화 중지"); confirm.get_by_role("textbox", name="정지 사유").fill("노드 점검 때문에 잠시 멈춥니다."); expect(confirm).to_contain_text("자동화를 정지할까요?"); layout(page, ws); return dialog
def folder_kill_switch(page, ctx):
    fake = AutomationFake(); dialog, ws = open_folder(page, ctx, fake); ready(ws); label = "이 폴더 자동화 중지"; confirm = kill_confirm_open(page, ws, label); confirm.get_by_role("textbox", name="정지 사유").fill("노드 점검 때문에 잠시 멈춥니다."); confirm.get_by_role("button", name="정지", exact=True).click(); section = ws.get_by_test_id("automation-kill-switch"); expect(section).to_have_attribute("data-stopped", "true", timeout=10000); focus_switch(page, label); meta = ws.get_by_test_id("automation-kill-meta"); expect(meta).to_contain_text("qa@example.test"); expect(meta).to_contain_text("노드 점검 때문에 잠시 멈춥니다.")
    assert fake.kill_puts and fake.kill_puts[0].get("folderId") == FOLDER_ID and fake.kill_puts[0].get("reason") == "노드 점검 때문에 잠시 멈춥니다."; assert "자동화 실행이 정지되어 있습니다." not in ws.inner_text(); layout(page, ws); return dialog
def folder_global_stopped(page, ctx):
    fake = AutomationFake(global_stopped=True); dialog, ws = open_folder(page, ctx, fake); ready(ws); assert ws.get_attribute("data-detail-open") == "false"; section = ws.get_by_test_id("automation-kill-switch"); switch = section.get_by_role("switch", name="이 폴더 자동화 중지", exact=True); expect(switch).to_have_attribute("aria-disabled", "true"); expect(section).to_contain_text("전체 비상 정지가 켜져 있습니다."); expect(section).to_have_attribute("data-stopped", "true"); assert ws.get_by_test_id("automation-kill-meta").count() == 0; layout(page, ws); return dialog
def folder_mobile(page, ctx):
    fake = AutomationFake(); dialog, ws = open_folder(page, ctx, fake); ready(ws); assert ws.get_attribute("data-detail-open") == "false"; expect(ws.get_by_test_id("automation-bindings")).to_be_visible(); assert_list_basics(ws, folder=True); assert_mobile_inputs(page, ws); ws.locator('[data-rule-id="rule-preset"] [data-settings-list-row]').click(); expect(ws.get_by_test_id("automation-detail")).to_be_visible(); assert_mobile_inputs(page, ws); layout(page, ws); back = ws.get_by_test_id("automation-back"); back.click()
    expect(ws.locator(".automation-list-rows")).to_be_visible(); wait_focus(page, """() => document.activeElement?.closest('[data-rule-id]')?.getAttribute('data-rule-id') === 'rule-preset'""")
    assert_no_small_text(page, ws); assert_no_overflow(page, ws); return dialog
def folder_dirty_close(page, ctx):
    fake = AutomationFake(); dialog, ws = open_folder(page, ctx, fake); ready(ws); ws.locator('[data-rule-id="rule-preset"] [data-settings-list-row]').click(); expect(ws.get_by_test_id("automation-detail")).to_be_visible(); name = ws.locator('input[aria-label="이름"]'); name.fill("임시 이름"); ws.get_by_test_id("automation-back").click(); leave = dialog.locator('.agent-save-bar[role="alert"]'); expect(leave).to_contain_text("자동화 규칙")
    wait_focus(page, """() => document.activeElement?.textContent?.trim() === '계속 편집'"""); leave.get_by_role("button", name="계속 편집", exact=True).click()
    expect(leave).to_have_count(0); assert name.input_value() == "임시 이름"; assert ws.get_attribute("data-detail-open") == "true"; footer = dialog.locator('[data-slot="dialog-footer"]'); footer.get_by_role("button", name="닫기", exact=True).click(); leave = footer.locator('.agent-save-bar[role="alert"]')
    expect(leave).to_contain_text("저장하지 않은 변경"); expect(leave).to_contain_text("닫기"); wait_focus(page, """() => document.activeElement?.textContent?.trim() === '계속 편집'""")
    assert name.input_value() == "임시 이름"; return dialog
SHELL_ALLOW = (
    {"rule": "contrast", "selector": ".config-detail-heading p", "why": "대상 밖 기존 결함: 설정 창 공용 설명 글의 대비(4.24:1)"},
    {"rule": "contrast", "selector": ".config-category-nav h3, .config-category-nav button span", "why": "대상 밖 기존 결함: 설정 창 공용 목차 흐린 글색(4.24:1)"},
    {"rule": "contrast", "selector": ".config-footer *", "why": "대상 밖 기존 결함: 설정 창 공용 바닥 줄 글의 대비(4.24:1)"},
    {"rule": "pill-shape", "selector": ".config-category-item", "why": "대상 밖 기존 결함: ConfigModal 공용 목차 단추의 둥근 사각형 모양"},
); BUTTON_ALLOW = (
    {"rule": "contrast", "selector": '[data-testid="automation-workspace"] button[data-slot="button"][class*="from-accent-blue"]', "why": "대상 밖 기존 결함: 공용 Button 기본 변형(파란 바탕 흰 글)의 대비"},
    {"rule": "contrast", "selector": ".v3-succession-footer .agent-save-actions button.border-destructive, .v3-succession-footer .agent-save-actions button.border-accent-blue", "why": "대상 밖 기존 결함: 폴더 설정 하단 공용 저장 바 Button 변형(파괴·파랑)의 대비"},
)
BASE_ALLOW = SHELL_ALLOW + BUTTON_ALLOW; CONSOLE_ALLOW = ({"rule": "console-error", "selector": "console", "why": "실패 장면을 만들려고 일부러 돌려준 503·403·409 응답의 브라우저 자원 오류"},)
def scenario(probe):
    probe.use_button_shape("square"); process, base = start_vite(); atexit.register(lambda: (process.terminate(), process.wait(timeout=20))); probe.base_url = probe.base_url or base; probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce", service_workers="block"); S = lambda name, fn, widths, themes=("dark",), allow=BASE_ALLOW: probe.state(name, fn, widths=widths, themes=list(themes), allow=allow, reuse_key=None); S("global-overview", global_overview, [1440], ("light", "dark")); S("global-overview-768", global_overview_768, [768]); S("global-mobile", global_mobile, [390], ("dark", "light")); S("global-keyboard", global_keyboard, [1440])
    S("global-resize", global_resize, [1440]); S("global-loading", global_loading, [1440, 390]); S("global-load-error", global_load_error, [1440], allow=BASE_ALLOW + CONSOLE_ALLOW); S("global-edit-422", global_edit_422, [1440], ("light", "dark")); S("global-tripped-revisions", global_tripped_revisions, [1440]); S("global-editor-conditions", global_editor_conditions, [1440, 390], ("light",)); S("global-editor-top", global_editor_top, [1440, 390]); S("global-action-top", global_action_top, [1440, 390]); S("global-runs", global_runs, [1440], ("light", "dark")); S("global-runs-768", global_runs_768, [768]); S("global-runs-mobile", global_runs_mobile, [390])
    S("global-runs-403", global_runs_403, [1440], allow=BASE_ALLOW + CONSOLE_ALLOW); S("global-runs-error-retry", global_runs_error_retry, [1440], allow=BASE_ALLOW + CONSOLE_ALLOW); S("global-runs-loading", global_runs_loading, [1440]); S("global-runs-replay-loading", global_runs_replay_loading, [1440]); S("global-kill-confirm", global_kill_confirm, [1440, 390]); S("global-kill-stopped", global_kill_stopped, [1440, 390]); S("global-kill-resumed", global_kill_resumed, [1440, 390]); S("global-archive-confirm", global_archive_confirm, [1440, 390]); S("global-dirty-draft", global_dirty_draft, [1440]); S("global-new-rule-form", global_new_rule_form, [1440])
    S("global-selection", global_selection, [1440]); S("folder-new-rule-form", folder_new_rule_form, [1440]); S("folder-empty-cta", folder_empty_cta, [640]); S("folder-empty-preset-422", folder_empty_preset_422, [640]); S("folder-empty-preset-saved", folder_empty_preset_saved, [1440]); S("folder-bindings", folder_bindings, [1440, 640], allow=BASE_ALLOW + CONSOLE_ALLOW); S("folder-narrow-back", folder_narrow_back, [640, 768]); S("folder-kill-confirm", folder_kill_confirm, [640, 1440], ("dark", "light")); S("folder-kill-switch", folder_kill_switch, [640, 1440]); S("folder-global-stopped", folder_global_stopped, [640]); S("folder-mobile", folder_mobile, [390]); S("folder-dirty-close", folder_dirty_close, [640])
    register(S, AutomationFake, open_global, open_folder, global_runs_open, ready, layout, choose_option, BASE_ALLOW + CONSOLE_ALLOW)
