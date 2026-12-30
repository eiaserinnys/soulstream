"""카드 #3465 프로세스 관제 화면 시각 검수: 7단계 흐름, 4상태 복구, 비상 정지, 정기 작업, 탐색 조작."""
from __future__ import annotations
import atexit, re, sys, time
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit
ROOT = Path(__file__).resolve().parents[3]
sys.path[:0] = [str(ROOT / "scripts" / "visual-check"), str(Path(__file__).parent)]
from playwright.sync_api import expect
from settings_i18n import start_vite
from settings_toolbar_fakes import Fake
NO_SERVICE_WORKER = """Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { addEventListener() {}, removeEventListener() {}, register: async () => ({ update: async () => {}, addEventListener() {} }) } });"""
NOW = "2026-12-30T09:12:00Z"; FOLDER_OPS = "folder-ops"; FOLDER_EMPTY = "folder-new"
FOLDERS = {"folders": [{"id": FOLDER_OPS, "name": "운영 자동화"}, {"id": FOLDER_EMPTY, "name": "신규 프로젝트"}], "homeFolderId": None,
           "folderLevels": {FOLDER_OPS: "level-2", FOLDER_EMPTY: "level-2"}, "folderRootLevel": "level-1"}
CATALOG = {"schemaVersion": 1, "events": [{"type": t, "lineage": "automation" if t == "automation.run_suppressed" else "card"} for t in [
    "card.status_entered", "card.work_failed", "card.attempt_succeeded", "card.completed", "card.cancelled", "card.reopened", "card.manual_reset", "automation.run_suppressed"]],
    "facts": ["card.linkedAs", "card.status", "card.folderId", "card.archived", "actor.kind"], "actions": [{"type": "create_linked_card", "terminal": False}],
    "roles": ["triage"], "presets": ["three-failures@1"], "capabilities": {"presetParameters": True, "revisions": True, "replay": True, "killSwitch": True, "folderBindings": True, "cardReset": True, "shadowMode": False, "requireApproval": False, "folderMaxHop": False}}
STAGE_SPECS = [
    {"id": "failure_response", "label": "실패 대응", "lane": "automation", "description": "반복 실패와 작업 실패에 대응합니다.", "gateNote": None, "order": 1},
    {"id": "review", "label": "검수", "lane": "guard", "description": "검수 통과 전 상태 전환을 막습니다.", "gateNote": "검수 통과 또는 담당자 승인이 필요합니다.", "order": 2},
    {"id": "publish", "label": "게시", "lane": "guard", "description": "외부 게시 전 게이트를 평가합니다.", "gateNote": "게시 검수 통과, 상시 승인 또는 담당자 승인이 필요합니다.", "order": 3},
    {"id": "closing", "label": "카드 마감", "lane": "automation", "description": "카드 완료와 종료 처리를 자동화합니다.", "gateNote": None, "order": 4},
    {"id": "recurring_report", "label": "정기 보고", "lane": "automation", "description": "정기 보고와 반복 작업을 실행합니다.", "gateNote": None, "order": 5},
    {"id": "session_assignment", "label": "세션 배정", "lane": "automation", "description": "카드 담당 세션을 배정합니다.", "gateNote": None, "order": 6},
    {"id": "deploy", "label": "배포", "lane": "guard", "description": "배포 전 확인을 수행합니다.", "gateNote": None, "order": 7},
]
STAGE_IDS = [spec["id"] for spec in STAGE_SPECS]
CARD_IDS = [f"{0x1000a001 + i:08x}-4d5e-4f60-8a7b-000000000000" for i in range(23)]
LONG_CARD_TITLE = "결제 실패 알림과 노드 연결 복구 상태를 함께 확인하는 아주 긴 카드 제목"
CARD_FIXTURES = {
    CARD_IDS[0]: {"number": 3465, "title": LONG_CARD_TITLE},
    CARD_IDS[1]: {"number": 3102, "title": "결제 실패 알림 정리"},
    CARD_IDS[2]: {"status": 404, "detail": "Card not found"},
    CARD_IDS[3]: {"number": None, "title": "보관된 카드"},
    CARD_IDS[4]: {"status": 403, "detail": "Forbidden"},
}
PREV_ERROR = "노드 응답이 일시적으로 지연되어 검수 확인에 실패했습니다."
NEEDS_ERROR = "마감 승인 검토가 필요해 자동 마감을 보류했습니다."
TRIPPED_ERROR = "빌드 실패가 연속 5회 이어져 회로가 차단되었습니다. 노드 연결과 빌드 환경을 확인해 주세요."
RESET_CONFIRM = "회로 차단을 해제하고 연속 실패 횟수를 초기화할까요? 이전 실패 실행 기록은 참고용으로 남습니다."
def make_rule(rule_id, name, plane, stage, **kw):
    rule = {"ruleId": rule_id, "name": name, "plane": plane, "enabled": True, "healthState": "healthy", "consecutiveFailures": 0, "lastError": None,
            "lastErrorAt": None, "lastFailedRunId": None, "trippedAt": None, "processStage": stage, "protectedUnderKillSwitch": plane == "guard",
            "pausedUnderKillSwitch": plane == "automation", "pendingProposalCount": 0, "affectedCards": []}
    rule.update(kw); return rule
def base_rules():
    return [
        make_rule("auto-failure", "실패 대응 자동 분류", "automation", "failure_response"),
        make_rule("guard-review", "검수 통과 가드", "guard", "review", lastError=PREV_ERROR, lastErrorAt="2026-12-29T15:20:00Z", lastFailedRunId="run-prev-0c91a2"),
        make_rule("guard-tripped", "빌드 실패 반복 차단 가드", "guard", "review", healthState="tripped", consecutiveFailures=5, lastError=TRIPPED_ERROR,
                  lastErrorAt="2026-12-30T08:44:58Z", trippedAt="2026-12-30T08:45:10Z", lastFailedRunId="run-8f3a21", pendingProposalCount=2, affectedCards=list(CARD_IDS)),
        make_rule("guard-setup", "게시 전 에이전트 바인딩", "guard", "publish", healthState="setup_required"),
        make_rule("auto-needs", "카드 마감 승인 검토", "automation", "closing", healthState="needs_review", consecutiveFailures=1, lastError=NEEDS_ERROR,
                  lastErrorAt="2026-12-30T07:55:00Z", lastFailedRunId="run-needs-77aa", pendingProposalCount=1),
        make_rule("guard-deploy", "배포 전 확인 가드", "guard", "deploy"),
        make_rule("auto-orphan", "주말 정리 알림", "automation", None),
    ]
def kill_rules():
    return base_rules() + [make_rule("guard-off", "수동 검증 가드", "guard", "review", enabled=False),
                           make_rule("auto-off", "오래된 알림 규칙", "automation", "closing", enabled=False)]
def make_job(job_id, title, kind, summary, *, enabled=True, health="healthy", last_run=None, last_error=None, version=1, folder_id=None):
    return {"jobId": job_id, "title": title, "folderId": folder_id, "scheduleKind": kind, "scheduleSummary": summary, "enabled": enabled,
            "healthState": health, "lastRunAt": last_run, "lastError": last_error, "ownerEmail": "qa@example.test", "version": version,
            "pausedByKillSwitch": False, "source": "recurring_jobs"}
def default_jobs():
    return [make_job("job-morning", "아침 카드 정리", "cron", "0 9 * * * (Asia/Seoul)", last_run="2026-12-30T09:00:00Z", version=3),
            make_job("job-weekly", "주간 회고 보고", "once", "2026-12-31T09:00:00Z", enabled=False, health="error", last_error="노드 연결이 끊겨 실행하지 못했습니다.", version=1),
            make_job("job-event", "카드 완료 후 정리", "event", "node_connected (node-a)", last_run="2026-12-29T22:10:00Z", version=5),
            make_job("job-event-always", "노드 연결 후 동기화", "event", "node_connected (node-b)", last_run="2026-12-30T08:10:00Z", version=2),
            make_job("job-ops", "운영 폴더 아침 정리", "cron", "30 8 * * 1-5 (Asia/Seoul)", last_run="2026-12-30T08:30:00Z", version=2, folder_id=FOLDER_OPS)]
def build_view(folder_id, rules, kill_active):
    stage_by_id = {spec["id"]: {**spec, "rules": []} for spec in STAGE_SPECS}; unassigned = []
    for rule in rules:
        target = stage_by_id.get(rule["processStage"]) if rule["processStage"] else None
        (target["rules"] if target is not None else unassigned).append(rule)
    stages = []
    for spec in STAGE_SPECS:
        entry = stage_by_id[spec["id"]]; states = [rule["healthState"] for rule in entry["rules"]]
        health = "empty" if not states else ("unhealthy" if any(state != "healthy" for state in states) else "healthy")
        stages.append({**spec, "health": health, "rules": entry["rules"]})
    healthy = sum(1 for rule in rules if rule["healthState"] == "healthy"); cards = {card for rule in rules for card in rule["affectedCards"]}
    enabled = [rule for rule in rules if rule["enabled"]]
    summary = {"totalRules": len(rules), "guardRules": sum(1 for r in rules if r["plane"] == "guard"), "automationRules": sum(1 for r in rules if r["plane"] == "automation"),
               "healthyRules": healthy, "unhealthyRules": len(rules) - healthy, "trippedRules": sum(1 for r in rules if r["healthState"] == "tripped"),
               "pendingProposals": sum(r["pendingProposalCount"] for r in rules), "affectedCardCount": len(cards)}
    kill = {"global": kill_active, "folderStopped": False, "active": kill_active,
            "guardProtectedCount": sum(1 for r in enabled if r["plane"] == "guard"),
            "automationPausedCount": sum(1 for r in enabled if r["plane"] == "automation")}
    return {"folderId": folder_id, "generatedAt": NOW, "killSwitch": kill, "summary": summary, "stages": stages, "unassignedRules": unassigned}
class ProcessControlFake(Fake):
    def __init__(self, *, kill=False, forbidden=False, admin=True, hold_view=False, fail_view=False, fail_facade=False):
        super().__init__(admin=admin, user_prefs={"wallpaper": {"mode": "bokeh"}, "uploaded": False})
        self.kill_active = kill; self.kill_version = 1; self.forbidden = forbidden; self.hold_view = hold_view
        self.fail_view = fail_view; self.fail_facade = fail_facade; self.fail_toggle = False; self.fail_reset = False; self.fail_replay = False
        self.global_rules = kill_rules() if kill else base_rules()
        self.folder_rules = {FOLDER_OPS: [make_rule("folder-guard", "운영 폴더 접수 가드", "guard", "review")], FOLDER_EMPTY: []}
        self.rule_versions = {rule["ruleId"]: 0 for rule in self.all_rules()}
        self.rule_versions.update({"guard-tripped": 9, "auto-needs": 4, "folder-guard": 2})
        self.jobs = {job["jobId"]: job for job in default_jobs()}
        self.cards = {cid: dict(fixture) for cid, fixture in CARD_FIXTURES.items()}
        self.event_repeats = {"job-event": False, "job-event-always": True}
        self.fail_recurring_jobs = False
        self.requests = []; self.held_view = []
    def all_rules(self):
        yield from self.global_rules
        for rules in self.folder_rules.values(): yield from rules
    def find_rule(self, rule_id):
        return next((rule for rule in self.all_rules() if rule["ruleId"] == rule_id), None)
    def view_payload(self, folder_id):
        if folder_id == FOLDER_OPS: return build_view(FOLDER_OPS, self.folder_rules[FOLDER_OPS], False)
        if folder_id == FOLDER_EMPTY: return build_view(FOLDER_EMPTY, self.folder_rules[FOLDER_EMPTY], False)
        return build_view(None, self.global_rules, self.kill_active)
    def kill_view(self):
        return {"version": self.kill_version, "global": self.kill_active, "folders": [], "folderEntries": {}}
    def item_view(self, job): return {**job, "pausedByKillSwitch": self.kill_active}
    def facade_items(self, folder_id):
        if folder_id == FOLDER_OPS: return [self.item_view(self.jobs["job-ops"])]
        if folder_id == FOLDER_EMPTY: return []
        return [self.item_view(self.jobs[job_id]) for job_id in ("job-morning", "job-weekly", "job-event", "job-event-always")]
    def handle(self, route):
        request = route.request; url = urlsplit(request.url); path = url.path; method = request.method; query = parse_qs(url.query)
        if path == "/api/ui-events/config" and method == "GET": return route.fulfill(json={"enabled": False})
        if path == "/api/admin/multi-user" and method == "GET": return route.fulfill(json={"enabled": False})
        if path == "/api/folders" and method == "GET":
            self.requests.append({"method": method, "path": path, "query": query, "body": None}); return route.fulfill(json=FOLDERS)
        if path.startswith("/api/cards/") and method == "GET":
            self.requests.append({"method": method, "path": path, "query": query, "body": None})
            card_id = unquote(path[len("/api/cards/"):]); fixture = self.cards.get(card_id)
            if fixture is None or fixture.get("status"):
                status = fixture.get("status", 404) if fixture else 404
                return route.fulfill(status=status, json={"detail": fixture.get("detail", "Card not found") if fixture else "Card not found"})
            return route.fulfill(json={"card": {"id": card_id, "number": fixture.get("number"), "title": fixture["title"]}})
        if path == "/api/recurring-jobs" and method == "GET":
            self.requests.append({"method": method, "path": path, "query": query, "body": None})
            if self.fail_recurring_jobs: return route.fulfill(status=503, json={"detail": "Recurring jobs unavailable"})
            jobs = []
            for job in self.jobs.values():
                if job["scheduleKind"] != "event": continue
                match = re.match(r"^node_connected\s*\((.+)\)$", job["scheduleSummary"].strip())
                trigger = {"type": "node_connected", "node_id": match.group(1).strip() if match else "unknown", "settle_seconds": 0, "cooldown_seconds": 0}
                if job["jobId"] in self.event_repeats: trigger["repeat"] = self.event_repeats[job["jobId"]]
                jobs.append({"job_id": job["jobId"], "schedule_kind": job["scheduleKind"], "event_trigger": trigger})
            return route.fulfill(json={"jobs": jobs})
        if path.startswith("/api/settings/automation"):
            body = request.post_data_json if request.post_data else None
            self.requests.append({"method": method, "path": path, "query": query, "body": body}); return self.automation(route, method, path, query, body)
        return super().handle(route)
    def automation(self, route, method, path, query, body):
        tail = path[len("/api/settings/automation"):]
        if tail == "/process-view" and method == "GET":
            if self.hold_view: self.held_view.append(route); return
            if self.forbidden: return route.fulfill(status=403, json={"detail": "Forbidden"})
            if self.fail_view: return route.fulfill(status=503, json={"detail": "HTTP 503"})
            return route.fulfill(json=self.view_payload(query.get("folderId", [None])[0]))
        if tail == "/recurring-facade" and method == "GET":
            if self.forbidden: return route.fulfill(status=403, json={"detail": "Forbidden"})
            if self.fail_facade: return route.fulfill(status=503, json={"detail": "Facade service unavailable"})
            return route.fulfill(json={"items": self.facade_items(query.get("folderId", [None])[0])})
        if tail == "/catalog" and method == "GET": return route.fulfill(json=CATALOG)
        if tail == "/kill-switch":
            if method == "GET": return route.fulfill(json=self.kill_view())
            if method == "PUT":
                p = body if isinstance(body, dict) else {}; version = p.get("expectedVersion")
                if not set(p) <= {"expectedVersion", "stopped", "folderId", "reason"} or not isinstance(p.get("stopped"), bool) or not isinstance(version, int) or isinstance(version, bool):
                    return route.fulfill(status=422, json={"detail": "Validation failed"})
                if version != self.kill_version: return route.fulfill(status=409, json={"detail": "Kill switch version conflict"})
                self.kill_active = p["stopped"]; self.kill_version += 1; return route.fulfill(json=self.kill_view())
        if tail == "/rules/validate" and method == "POST": return route.fulfill(json={"valid": True, "errors": []})
        if tail == "/rules" and method == "GET": return route.fulfill(json={"rules": []})
        if tail.startswith("/recurring-facade/") and tail.endswith("/enabled") and method == "PUT": return self.toggle(route, tail, body)
        if tail.startswith("/runs/") and tail.endswith("/replay") and method == "POST":
            if not isinstance(body, dict) or body: return route.fulfill(status=422, json={"detail": "Validation failed"})
            run_id = tail.split("/")[2]
            if self.fail_replay or next((r for r in self.all_rules() if r["lastFailedRunId"] == run_id), None) is None:
                return route.fulfill(status=404, json={"detail": "Run not found"})
            return route.fulfill(status=202, json={"runId": f"run-replay-{run_id.split('-')[-1]}", "replayOfRunId": run_id})
        parts = tail.split("/")
        if len(parts) >= 3 and parts[1] == "rules":
            rule_id = parts[2]; rest = parts[3:]; rule = self.find_rule(rule_id)
            if rule is None: return route.fulfill(status=404, json={"detail": "Rule not found"})
            if method == "GET" and not rest: return route.fulfill(json={"rule": {**rule, "version": self.rule_versions.get(rule_id, 0)}})
            if method == "POST" and rest == ["state"]:
                p = body if isinstance(body, dict) else {}; version = p.get("expectedVersion")
                if set(p) != {"expectedVersion", "resetHealth"} or p.get("resetHealth") is not True or not isinstance(version, int) or isinstance(version, bool):
                    return route.fulfill(status=422, json={"detail": "Validation failed"})
                if self.fail_reset: return route.fulfill(status=409, json={"detail": "Rule version conflict"})
                if version != self.rule_versions.get(rule_id, 0): return route.fulfill(status=409, json={"detail": "Rule version conflict"})
                rule.update(healthState="healthy", consecutiveFailures=0, trippedAt=None)
                self.rule_versions[rule_id] = version + 1
                return route.fulfill(json={"rule": {**rule, "version": self.rule_versions[rule_id]}})
        return route.fulfill(status=404, json={"detail": "Not found"})
    def toggle(self, route, tail, body):
        job_id = tail.split("/")[2]; job = self.jobs.get(job_id); p = body if isinstance(body, dict) else {}; version = p.get("expectedVersion")
        valid = (set(p) <= {"ownerEmail", "reason", "expectedVersion", "enabled"} and isinstance(p.get("ownerEmail"), str) and bool(p.get("ownerEmail"))
                 and isinstance(p.get("enabled"), bool) and isinstance(version, int) and not isinstance(version, bool))
        if not valid: return route.fulfill(status=422, json={"detail": "Validation failed"})
        if job is None: return route.fulfill(status=404, json={"detail": "Job not found"})
        if self.fail_toggle: self.fail_toggle = False; return route.fulfill(status=409, json={"detail": "Job version conflict"})
        if version != job["version"]: return route.fulfill(status=409, json={"detail": "Job version conflict"})
        job["enabled"] = p["enabled"]; job["version"] = version + 1
        return route.fulfill(json={"item": self.item_view(job)})
def box(loc):
    bounds = loc.bounding_box(); assert bounds is not None, f"bounding box 없음: {loc}"; return bounds
def near(a, b, msg, tol=1.5): assert abs(a - b) <= tol, f"{msg}: {a:.1f} != {b:.1f}"
def fmt_date(page, iso): return page.evaluate("iso => new Intl.DateTimeFormat('ko', {dateStyle: 'medium', timeStyle: 'short'}).format(new Date(iso))", iso)
def once_time(page, iso): return page.evaluate("iso => new Date(iso).toLocaleString('ko', {year:'numeric',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23',second:'2-digit'})", iso)
def prepare(page, ctx, fake):
    page.route("**/api/**", fake.handle); page.route("**/cogito/**", fake.handle)
    theme = "dark" if ctx["theme"] == "dark" else "solarized-light"
    page.add_init_script("localStorage.setItem('soul-language', 'ko'); localStorage.setItem('ls.webglGlass', '0');")
    page.add_init_script(f"localStorage.setItem('soul-dashboard-theme', '{theme}');")
    page.add_init_script("""(() => { const apply=()=>{const h=document.documentElement;if(!h)return;h.setAttribute('data-design','index');h.setAttribute('data-look','obsidian');};
        if(document.documentElement)apply();else document.addEventListener('DOMContentLoaded',apply,{once:true}); })();""")
    page.add_init_script(NO_SERVICE_WORKER)
def assert_skin(page, ctx):
    dark = "true" if ctx["theme"] == "dark" else "false"
    page.wait_for_function(f"""() => {{ const h=document.documentElement; return h.dataset.design==='index'&&h.dataset.look==='obsidian'&&h.classList.contains('dark')==={dark}&&h.hasAttribute('data-solarized-light')==={str(ctx['theme'] != 'dark').lower()}; }}""")
def open_process(page, ctx, fake, wait_testid="process-summary-meta"):
    prepare(page, ctx, fake); page.goto(f"{ctx['base_url']}/process", wait_until="domcontentloaded")
    view = page.get_by_test_id("process-control-view"); expect(view).to_be_visible(timeout=45000); assert_skin(page, ctx)
    if wait_testid: expect(view.get_by_test_id(wait_testid)).to_be_visible(timeout=20000)
    return view
def wait_focus(page, condition): page.wait_for_function(f"() => {condition}", timeout=10000)
def wait_visible(page, testid):
    page.wait_for_function("""id => { const el=document.querySelector(`[data-testid="${id}"]`); if(!el) return false; const r=el.getBoundingClientRect(); const m=document.querySelector('[data-testid=process-control-main]'); const mr=m?m.getBoundingClientRect():{top:0,bottom:innerHeight}; return r.width>0&&r.height>0&&r.top>=mr.top-1&&r.bottom<=innerHeight+1&&r.bottom>mr.top; }""", arg=testid, timeout=5000)
def shot(page, ctx, name):
    page.screenshot(path=str(ctx["out"] / f"{name}-{ctx['width']}-{ctx['theme']}.png"), animations="disabled")
def full_capture(page, ctx, name):
    page.evaluate("""() => { const shell=document.querySelector('.v3-shell.process-control'); const main=document.querySelector('.process-control-main');
      window.__fullRestore={shellH:shell.style.height,shellO:shell.style.overflow,mainO:main.style.overflow,mainH:main.style.height,mainF:main.style.flex,mainMax:main.style.maxHeight,docH:document.documentElement.style.height,docO:document.documentElement.style.overflow,bodyH:document.body.style.height,bodyO:document.body.style.overflow,scroll:main.scrollTop};
      shell.style.height='auto'; shell.style.overflow='visible'; main.style.overflow='visible'; main.style.maxHeight='none'; main.style.flex='none'; main.style.height='auto'; document.documentElement.style.height='auto'; document.documentElement.style.overflow='visible'; document.body.style.height='auto'; document.body.style.overflow='visible'; main.scrollTop=0; }""")
    page.screenshot(path=str(ctx["out"] / f"{name}-{ctx['width']}-{ctx['theme']}.png"), full_page=True, animations="disabled")
    page.evaluate("""() => { const shell=document.querySelector('.v3-shell.process-control'); const main=document.querySelector('.process-control-main'); const r=window.__fullRestore;
      shell.style.height=r.shellH; shell.style.overflow=r.shellO; main.style.overflow=r.mainO; main.style.maxHeight=r.mainMax; main.style.flex=r.mainF; main.style.height=r.mainH; document.documentElement.style.height=r.docH; document.documentElement.style.overflow=r.docO; document.body.style.height=r.bodyH; document.body.style.overflow=r.bodyO; main.scrollTop=r.scroll; delete window.__fullRestore; }""")
def choose_scope(page, ws, label):
    ws.get_by_role("combobox", name="범위", exact=True).click(); page.get_by_role("option", name=label, exact=True).wait_for(timeout=10000); page.get_by_role("option", name=label, exact=True).click()
def assert_no_small_text(page, ws):
    sizes = ws.evaluate("""root => { const bad=[]; for (const el of root.querySelectorAll('*')) { const style=getComputedStyle(el); if(style.display==='none'||style.visibility==='hidden')continue;
        const box=el.getBoundingClientRect(); if(box.width<=0||box.height<=0)continue; const own=[...el.childNodes].some(n=>n.nodeType===3&&n.textContent.trim().length>0); if(!own)continue;
        const size=parseFloat(style.fontSize); if(size<13)bad.push({tag:el.tagName,cls:String(el.className).slice(0,50),size,text:el.textContent.trim().slice(0,30)}); } return bad; }""")
    assert not sizes, f"13px 미만 글자: {sizes[:8]}"
def assert_no_overflow(page, ws):
    doc = page.evaluate("({w: document.documentElement.scrollWidth, i: innerWidth})"); assert doc["w"] <= doc["i"] + 1, f"문서 가로 넘침: {doc}"
    wide = ws.evaluate("el => el.scrollWidth - el.clientWidth"); assert wide <= 1, f"화면 가로 넘침 {wide}px"
def assert_keep_all(ws):
    bad = ws.evaluate("""root => { const bad=[]; for (const el of root.querySelectorAll('*')) { const style=getComputedStyle(el); if(style.display==='none'||style.visibility==='hidden')continue;
        const own=[...el.childNodes].some(n=>n.nodeType===3&&n.textContent.trim().length>0); if(!own)continue;
        if(style.wordBreak!=='keep-all'||style.overflowWrap!=='anywhere') bad.push({tag:el.tagName,cls:String(el.className).slice(0,40),wb:style.wordBreak,ow:style.overflowWrap,text:el.textContent.trim().slice(0,24)}); } return bad; }""")
    assert not bad, f"keep-all/anywhere 아님: {bad[:6]}"
RAW_ENUM = re.compile(r"(?<![A-Za-z])(guard|automation|healthy|degraded|tripped|setup_required|needs_review|cron|once|event|empty|unhealthy|node_connected)(?![A-Za-z])")
def assert_no_raw_enum(ws):
    text = ws.inner_text(); match = RAW_ENUM.search(text); assert not match, f"원시 코드값 노출: {match.group(0)!r} in {text[:160]!r}"
    assert '{"' not in text, "원시 JSON 노출"
def assert_selectable(page, loc, name):
    assert loc.get_attribute("data-v3-selectable-content") == "true", f"{name} 선택 속성 없음"
    assert loc.evaluate("el => getComputedStyle(el).userSelect") == "text", f"{name} userSelect text 아님"
def assert_unselectable(loc, name):
    assert loc.evaluate("el => getComputedStyle(el).userSelect") == "none", f"{name} 선택 가능"
def assert_no_kpi(ws):
    data = ws.evaluate("""root => { const head=root.querySelector('.process-control-head'); const row=head.querySelector('.process-control-head-row');
        const kids=[...row.children]; const title=kids.filter(e=>String(e.className).includes('process-control-title')); const select=kids.filter(e=>String(e.className).includes('process-scope-select'));
        const others=kids.filter(e=>!title.includes(e)&&!select.includes(e)).map(e=>({cls:String(e.className),text:(e.textContent||'').trim()}));
        return {headKids:[...head.children].map(e=>String(e.className)), title:title.length, select:select.length, others, tiles:root.querySelectorAll('[class*=kpi],[class*=stat-tile],[class*=metric]').length}; }""")
    assert data["headKids"] == ["process-control-head-row", "process-control-meta"] and data["title"] == 1 and data["select"] == 1, data
    assert data["others"] == [] or all(item["text"] == "" for item in data["others"]), data
    assert data["tiles"] == 0, data
def assert_toolbar(ws, width):
    header = ws.get_by_test_id("v3-global-toolbar"); expect(header).to_be_visible(); entry = ws.get_by_test_id("process-control-entry"); expect(entry).to_be_visible()
    assert entry.get_attribute("aria-label") == "프로세스 관제" and entry.get_attribute("title") == "자동화와 가드 규칙의 처리 흐름을 봅니다"
    expect(ws.get_by_test_id("atom-dashboard-button")).to_be_visible(timeout=10000)
    order = ws.evaluate("""root => [...root.querySelectorAll('.dashboard-toolbar-actions > *')].map(el => el.getAttribute('data-testid') || el.getAttribute('aria-label') || el.tagName)""")
    expected = ["홈"] + (["constellation-entry"] if width >= 768 else []) + ["process-control-entry", "atom-dashboard-button", "config-button"]
    assert order == expected, (width, order)
    if width >= 768:
        constellation = box(ws.get_by_test_id("constellation-entry")); process = box(entry); assert constellation["x"] + constellation["width"] <= process["x"] + 1, (constellation, process)
    brand_text = header.locator(".persistent-session-brand").text_content() or ""; assert "소울스트림" in brand_text and "프로세스 관제" in brand_text, brand_text
def rule_badges(ws, testid): return [text.strip() for text in ws.get_by_test_id(testid).locator('[data-slot="badge"]').all_inner_texts()]
def stage_badges(ws, stage_id): return [text.strip() for text in ws.get_by_test_id(f"process-stage-{stage_id}").locator('.process-stage-head [data-slot="badge"]').all_inner_texts()]
def detail_badges(detail): return [text.strip() for text in detail.locator('.process-detail-badges [data-slot="badge"]').all_inner_texts()]
def row_text(ws, job_id): return ws.get_by_test_id(f"process-facade-row-{job_id}").inner_text()
def count_req(fake, method, path, pred=None): return sum(1 for r in fake.requests if r["method"] == method and r["path"] == path and (pred is None or pred(r)))
def poll(fn, msg, timeout=12):
    end = time.time() + timeout
    while time.time() < end:
        value = fn()
        if value: return value
        time.sleep(0.05)
    raise AssertionError(msg)
def assert_switches_right(ws):
    rows = ws.locator(".process-facade-row"); count = rows.count(); assert count > 0
    for index in range(count):
        data = rows.nth(index).evaluate("""el => { const sw=el.querySelector('.process-facade-toggle [role=switch]'); const toggle=el.querySelector('.process-facade-toggle'); const main=el.querySelector('.process-facade-main');
            const r=el.getBoundingClientRect(), s=sw?sw.getBoundingClientRect():null, t=toggle?toggle.getBoundingClientRect():null, m=main?main.getBoundingClientRect():null;
            return {rowR:r.right, pad:parseFloat(getComputedStyle(el).paddingRight), sw:s?{l:s.left,r:s.right}:null, tg:t?{r:t.right}:null, mainR:m?m.right:null, last:toggle===el.lastElementChild}; }""")
        assert data["sw"] and data["tg"] and data["last"], data
        near(data["sw"]["r"], data["rowR"] - data["pad"], f"{index}행 스위치 오른쪽 끝", 2.0); near(data["tg"]["r"], data["rowR"] - data["pad"], f"{index}행 토글 영역 오른쪽 끝", 2.0)
        assert data["sw"]["l"] > data["mainR"] - 1, data
def wait_switch(page, label, checked):
    page.wait_for_function("""([label, checked]) => { const el = document.querySelector(`[role="switch"][aria-label="${label}"]`);
        return !!el && el.getAttribute('aria-checked') === checked && !el.hasAttribute('data-disabled') && el.getAttribute('aria-disabled') !== 'true'; }""", arg=[label, checked], timeout=10000)
def await_dialog(page, trigger):
    assert page.locator('[data-slot="dialog-popup"]').count() == 0, "설정 창이 미리 열려 있음"
    trigger.click(); dialog = page.locator('[data-slot="dialog-popup"].config-dialog'); expect(dialog).to_be_visible(timeout=15000)
    expect(page.get_by_test_id("automation-workspace")).to_be_visible(timeout=15000); expect(dialog.locator('section.config-detail[aria-label="자동화"]')).to_be_visible()
    dialog.locator('button[aria-label="닫기"]').first.click(); expect(dialog).to_have_count(0, timeout=10000)
def select_rule(ws, rule_id, title):
    ws.get_by_test_id(f"process-rule-{rule_id}").click()
    expect(ws.get_by_test_id("process-detail-title")).to_have_text(title)
    return ws.get_by_test_id("process-detail")
def flow_cols(ws):
    return ws.get_by_test_id("process-flow").evaluate("el => getComputedStyle(el).gridTemplateColumns.split(' ').length")
def assert_flow_geometry(ws, width):
    expected = 4 if width > 1100 else 3 if width > 820 else 2 if width > 640 else 1
    cols = flow_cols(ws); assert cols == (4 if width > 1100 else 3 if width > 820 else 2 if width > 640 else 1), (width, cols)
    for index, sid in enumerate(STAGE_IDS, 1): expect(ws.get_by_test_id(f"process-stage-order-{sid}")).to_have_text(str(index))
    boxes = [box(ws.get_by_test_id(f"process-stage-{sid}")) for sid in STAGE_IDS]
    assert all(b["width"] >= 219.5 for b in boxes), [round(b["width"], 1) for b in boxes]
    if expected == 1:
        assert all(boxes[i]["y"] + boxes[i]["height"] <= boxes[i + 1]["y"] + 1 for i in range(6)), [(round(b["y"]), round(b["height"])) for b in boxes]
        assert max(b["x"] for b in boxes) - min(b["x"] for b in boxes) < 2, boxes
    else:
        for start in range(0, 7, expected):
            row = boxes[start:start + expected]; assert max(b["y"] for b in row) - min(b["y"] for b in row) < 2, row
        first = boxes[:expected]; assert all(first[i]["x"] + first[i]["width"] <= first[i + 1]["x"] + 1 for i in range(len(first) - 1)), first
        assert boxes[expected]["y"] > first[0]["y"] + first[0]["height"] - 1, boxes
    connectors = ws.locator(".process-flow-connector"); assert connectors.count() == 6
    disp = connectors.first.evaluate("el => getComputedStyle(el).display"); assert (disp == "flex") == (width <= 640), (width, disp)
    links = ws.locator(".process-stage-link"); assert links.count() == 6
    link_disp = links.first.evaluate("el => getComputedStyle(el).display"); assert (link_disp == "none") == (width <= 640), (width, link_disp)
    if width <= 640:
        matrix = connectors.first.evaluate("el => { const m=getComputedStyle(el).transform.match(/matrix\\(([^)]+)\\)/); return m ? m[1].split(',').map(Number) : null; }")
        assert matrix and abs(matrix[0]) < 0.01 and abs(matrix[1]) > 0.99, matrix
    return cols
def assert_common(page, ws):
    assert_no_raw_enum(ws); assert_keep_all(ws); assert_no_small_text(page, ws); assert_no_overflow(page, ws)
def assert_rule_absent_badges(ws, testid):
    assert ws.get_by_test_id(testid).locator(".process-rule-badges").count() == 0, f"{testid} 빈 배지 영역 렌더"
def flow_detail(page, ctx):
    fake = ProcessControlFake(); ws = open_process(page, ctx, fake); w = ctx["width"]
    assert_toolbar(ws, w); assert_no_kpi(ws)
    expect(ws.get_by_test_id("process-summary-meta")).to_have_text("전체 규칙 7개, 가드 4개, 자동화 3개, 정상 4개, 장애 3개, 회로 차단 1개, 영향 카드 23개")
    assert_flow_geometry(ws, w)
    stage_badges_expected = {"failure_response": ["자동화", "정상"], "review": ["가드", "장애"], "publish": ["가드", "장애"], "closing": ["자동화", "장애"],
                             "recurring_report": ["자동화", "규칙 없음"], "session_assignment": ["자동화", "규칙 없음"], "deploy": ["가드", "정상"]}
    for spec in STAGE_SPECS:
        stage = ws.get_by_test_id(f"process-stage-{spec['id']}")
        expect(stage.locator(".process-stage-title")).to_have_text(spec["label"]); expect(stage.locator(".process-stage-desc")).to_have_text(spec["description"])
        assert stage_badges(ws, spec["id"]) == stage_badges_expected[spec["id"]], (spec["id"], stage_badges(ws, spec["id"]))
        if spec["gateNote"]: expect(stage.locator(".process-stage-gate")).to_have_text(f"게이트: {spec['gateNote']}")
        else: assert stage.locator(".process-stage-gate").count() == 0
        if not stage_badges_expected[spec["id"]][1] == "규칙 없음": continue
        assert "배정된 규칙이 없습니다" not in stage.inner_text(); assert stage.locator(".process-stage-rules").count() == 0
    badges_expected = {"auto-failure": [], "guard-review": [], "guard-tripped": ["회로 차단"], "guard-setup": ["설정 필요"], "auto-needs": ["검토 필요"], "guard-deploy": []}
    for rid, exp in badges_expected.items():
        assert rule_badges(ws, f"process-rule-{rid}") == exp, (rid, rule_badges(ws, f"process-rule-{rid}"))
        if not exp: assert_rule_absent_badges(ws, f"process-rule-{rid}")
    assert rule_badges(ws, "process-unassigned-rule-auto-orphan") == [] and ws.get_by_test_id("process-unassigned-rule-auto-orphan").locator(".process-rule-badges").count() == 0
    problems = ws.get_by_test_id("process-problems")
    assert [el.get_attribute("data-problem-rule-id") for el in problems.locator("[data-problem-rule-id]").all()] == ["guard-tripped", "guard-setup", "auto-needs"]
    for name in ["빌드 실패 반복 차단 가드", "게시 전 에이전트 바인딩", "카드 마감 승인 검토"]: expect(problems).to_contain_text(name)
    assert ws.get_by_test_id("process-unassigned").locator("[data-rule-id]").count() == 1
    expect(ws.get_by_test_id("process-detail")).to_contain_text("규칙을 선택하면 상세와 복구 방법을 볼 수 있습니다.")
    main = ws.get_by_test_id("process-control-main")
    before_scroll = main.evaluate("el => el.scrollTop")
    detail = select_rule(ws, "guard-review", "검수 통과 가드")
    if w == 1440: assert abs(main.evaluate("el => el.scrollTop") - before_scroll) <= 1, "1440 규칙 클릭에 화면이 튐"
    assert detail.get_attribute("data-health") == "healthy" and detail_badges(detail) == ["가드", "정상"]
    expect(detail.get_by_test_id("process-health-guidance")).to_have_text("추가 조치가 필요하지 않습니다.")
    assert "건강 상태" not in detail.inner_text()
    facts = detail.locator(".process-detail-facts").inner_text(); assert f"마지막 실패 실행 {fmt_date(page, '2026-12-29T15:20:00Z')}" in facts, facts
    assert "연속 실패" not in facts and "대기 제안" not in facts and "회로 차단 시각" not in facts
    block = detail.locator(".process-detail-block").nth(0); expect(block.locator(".process-detail-label")).to_have_text("이전 실패 참고 기록")
    prev = detail.get_by_test_id("process-last-error"); expect(prev).to_have_text(PREV_ERROR)
    assert "process-muted" in (prev.get_attribute("class") or "") and "process-error-text" not in (prev.get_attribute("class") or "")
    assert_selectable(page, prev, "이전 실패 참고 기록")
    assert detail.locator(".process-recovery-row").count() == 2 and detail.get_by_test_id("process-reset-open").count() == 0 and detail.get_by_test_id("process-pas").count() == 0
    assert detail.get_by_test_id("process-replay-open").is_enabled()
    detail = select_rule(ws, "guard-setup", "게시 전 에이전트 바인딩")
    assert detail.get_attribute("data-health") == "setup_required" and detail_badges(detail) == ["가드", "설정 필요"]
    expect(detail.get_by_test_id("process-health-guidance")).to_have_text("설정에서 규칙 설정을 보완한 뒤 아래에서 정상 상태로 되돌려 주세요.")
    assert detail.locator(".process-detail-facts").count() == 0; expect(detail.get_by_test_id("process-last-error")).to_have_text("기록된 오류가 없습니다.")
    expect(detail).to_contain_text("영향 카드가 없습니다."); assert detail.locator(".process-recovery-row").count() == 3
    assert detail.get_by_test_id("process-reset-open").is_enabled() and detail.get_by_test_id("process-replay-open").count() == 0 and detail.get_by_test_id("process-pas").count() == 1
    detail = select_rule(ws, "auto-needs", "카드 마감 승인 검토")
    assert detail.get_attribute("data-health") == "needs_review" and detail_badges(detail) == ["자동화", "검토 필요"]
    expect(detail.get_by_test_id("process-health-guidance")).to_have_text("설정에서 규칙을 검토한 뒤 아래에서 정상 상태로 되돌려 주세요.")
    facts = detail.locator(".process-detail-facts").inner_text()
    for token in ["연속 실패 1회", "대기 제안 1건", f"마지막 실패 실행 {fmt_date(page, '2026-12-30T07:55:00Z')}"]: assert token in facts, (token, facts)
    err = detail.get_by_test_id("process-last-error"); expect(err).to_have_text(NEEDS_ERROR); assert "process-error-text" in (err.get_attribute("class") or "") and "process-muted" not in (err.get_attribute("class") or "")
    assert_selectable(page, err, "마지막 오류")
    assert detail.locator(".process-recovery-row").count() == 4 and detail.get_by_test_id("process-reset-open").is_enabled() and detail.get_by_test_id("process-pas").count() == 1
    expect(detail.get_by_test_id("process-replay-open")).to_be_disabled(); expect(detail.get_by_test_id("process-replay-blocked")).to_have_text("건강 상태가 정상으로 돌아온 뒤 다시 실행할 수 있습니다.")
    detail = select_rule(ws, "guard-deploy", "배포 전 확인 가드")
    assert detail.get_attribute("data-health") == "healthy" and detail_badges(detail) == ["가드", "정상"]
    expect(detail.get_by_test_id("process-health-guidance")).to_have_text("추가 조치가 필요하지 않습니다.")
    assert detail.locator(".process-detail-facts").count() == 0 and detail.locator(".process-recovery-row").count() == 1
    assert all(detail.get_by_test_id(tid).count() == 0 for tid in ["process-reset-open", "process-replay-open", "process-pas"])
    text = detail.inner_text(); assert "연속 실패" not in text and "대기 제안" not in text and "건강 상태" not in text and "기록된 오류가 없습니다." in text
    detail = select_rule(ws, "guard-tripped", "빌드 실패 반복 차단 가드")
    assert detail.get_attribute("data-health") == "tripped" and detail_badges(detail) == ["가드", "회로 차단"]
    expect(detail.get_by_test_id("process-health-guidance")).to_have_text("회로 차단을 해제한 뒤 다시 실행할 수 있습니다.")
    facts = detail.locator(".process-detail-facts").inner_text()
    for token in ["연속 실패 5회", "대기 제안 2건", f"마지막 실패 실행 {fmt_date(page, '2026-12-30T08:44:58Z')}", f"회로 차단 시각 {fmt_date(page, '2026-12-30T08:45:10Z')}"]: assert token in facts, (token, facts)
    assert "건강 상태" not in detail.inner_text()
    err = detail.get_by_test_id("process-last-error"); expect(err).to_have_text(TRIPPED_ERROR); assert "process-error-text" in (err.get_attribute("class") or "")
    assert_selectable(page, err, "마지막 오류")
    links = detail.locator(".process-affected-cards a"); assert links.count() == 5, links.count()
    expected_cards = [(CARD_IDS[0], f"#3465 {LONG_CARD_TITLE}"), (CARD_IDS[1], "#3102 결제 실패 알림 정리"),
                      (CARD_IDS[2], "카드 상세 보기"), (CARD_IDS[3], "카드 상세 보기"), (CARD_IDS[4], "카드 상세 보기")]
    for cid, label in expected_cards:
        link = detail.get_by_test_id(f"process-affected-card-{cid}")
        expect(link).to_have_text(label, timeout=10000); assert link.get_attribute("href") == f"/?card={cid}", link.get_attribute("href")
        if label.startswith("#"): assert link.get_attribute("title") == label, link.get_attribute("title")
    card_reqs = [r for r in fake.requests if r["method"] == "GET" and r["path"].startswith("/api/cards/")]
    assert len(card_reqs) == 5 and {unquote(r["path"].rsplit("/", 1)[-1]) for r in card_reqs} == set(CARD_IDS[:5]), card_reqs
    expect(detail.get_by_test_id("process-affected-more")).to_have_text("외 18건")
    assert detail.get_by_test_id(f"process-affected-card-{CARD_IDS[5]}").count() == 0
    dtext = detail.inner_text(); assert CARD_IDS[0] not in dtext and CARD_IDS[-1] not in dtext and "run-8f3a21" not in dtext
    assert not re.search(r"#[0-9a-f]{8}", dtext) and "카드 정보를 불러오는 중" not in dtext, dtext
    assert detail.locator(".process-recovery-row").count() == 4
    assert detail.get_by_test_id("process-reset-open").is_enabled() and detail.get_by_test_id("process-pas").is_visible() and detail.get_by_test_id("process-edit-rule").is_visible()
    expect(detail.get_by_test_id("process-replay-open")).to_be_disabled(); expect(detail.get_by_test_id("process-replay-blocked")).to_have_text("회로 차단을 먼저 해제해야 다시 실행할 수 있습니다.")
    if w == 1440 and ctx["theme"] == "dark": full_capture(page, ctx, "flow-detail-full")
    facade = ws.get_by_test_id("process-facade"); expect(facade).to_contain_text("정기 작업")
    for token in ["예약 반복", "매일 09:00", "정상", f"최근 실행 {fmt_date(page, '2026-12-30T09:00:00Z')}"]: assert token in row_text(ws, "job-morning"), token
    once = once_time(page, "2026-12-31T09:00:00Z")
    for token in ["한 번 실행", f"1회 · {once}", "오류", "실행 기록 없음", "최근 오류: 노드 연결이 끊겨 실행하지 못했습니다."]: assert token in row_text(ws, "job-weekly"), (token, row_text(ws, "job-weekly"))
    assert_selectable(page, ws.get_by_test_id("process-facade-last-error-job-weekly"), "정기 작업 최근 오류")
    expect(ws.get_by_test_id("process-facade-row-job-event")).to_contain_text("node-a가 붙으면 · 1회", timeout=10000)
    expect(ws.get_by_test_id("process-facade-row-job-event-always")).to_contain_text("node-b가 붙으면 · 매번", timeout=10000)
    for token in ["이벤트", "node-a가 붙으면 · 1회", "정상", f"최근 실행 {fmt_date(page, '2026-12-29T22:10:00Z')}"]: assert token in row_text(ws, "job-event"), token
    for token in ["이벤트", "node-b가 붙으면 · 매번", "정상", f"최근 실행 {fmt_date(page, '2026-12-30T08:10:00Z')}"]: assert token in row_text(ws, "job-event-always"), token
    assert count_req(fake, "GET", "/api/recurring-jobs") == 1
    ftext = facade.inner_text()
    for raw in ["0 9 * * *", "(Asia/Seoul)", "2026-12-31T09:00:00Z", "node_connected"]: assert raw not in ftext, raw
    assert "비상 정지로 일시 정지" not in ftext
    for title, checked in [("아침 카드 정리 활성", "true"), ("주간 회고 보고 활성", "false"), ("카드 완료 후 정리 활성", "true"), ("노드 연결 후 동기화 활성", "true")]:
        assert ws.get_by_role("switch", name=title, exact=True).get_attribute("aria-checked") == checked, title
    assert_switches_right(ws); assert_common(page, ws)
def kill_switch(page, ctx):
    fake = ProcessControlFake(kill=True); ws = open_process(page, ctx, fake); w = ctx["width"]
    assert_no_kpi(ws); assert_flow_geometry(ws, w)
    expect(ws.get_by_test_id("process-summary-meta")).to_have_text("전체 규칙 9개, 가드 5개, 자동화 4개, 정상 6개, 장애 3개, 회로 차단 1개, 영향 카드 23개")
    banner = ws.get_by_test_id("process-kill-banner"); expect(banner).to_be_visible()
    assert banner.locator('[data-slot="badge"]').count() == 0, "비상 정지 배너 배지"
    expect(banner.locator(".process-kill-title")).to_have_text("비상 정지가 켜져 있습니다")
    expect(banner.locator(".process-kill-summary")).to_have_text("가드 규칙 4개가 보호 중이고 자동화 규칙 3개가 일시 정지되었습니다.")
    exp = {"auto-failure": ["일시 정지"], "guard-review": ["보호 중"], "guard-tripped": ["회로 차단", "보호 중"], "guard-setup": ["설정 필요", "보호 중"],
           "auto-needs": ["검토 필요", "일시 정지"], "guard-deploy": ["보호 중"], "guard-off": ["비활성"], "auto-off": ["비활성"]}
    for rid, badges in exp.items(): assert rule_badges(ws, f"process-rule-{rid}") == badges, (rid, rule_badges(ws, f"process-rule-{rid}"))
    assert rule_badges(ws, "process-unassigned-rule-auto-orphan") == ["일시 정지"]
    assert rule_badges(ws, "process-problem-guard-tripped") == ["회로 차단", "보호 중"] and rule_badges(ws, "process-problem-guard-setup") == ["설정 필요", "보호 중"]
    assert rule_badges(ws, "process-problem-auto-needs") == ["검토 필요", "일시 정지"]
    counts = ws.get_by_test_id("process-flow").evaluate("""root => { const out={}; for (const b of root.querySelectorAll('[data-slot=badge]')) { const t=b.textContent.trim(); out[t]=(out[t]||0)+1; } return out; }""")
    assert counts.get("보호 중") == 4 and counts.get("일시 정지") == 2 and counts.get("비활성") == 2, counts
    stage_expected = {"failure_response": ["자동화", "정상"], "review": ["가드", "장애"], "publish": ["가드", "장애"], "closing": ["자동화", "장애"],
                      "recurring_report": ["자동화", "규칙 없음"], "session_assignment": ["자동화", "규칙 없음"], "deploy": ["가드", "정상"]}
    for sid, badges in stage_expected.items(): assert stage_badges(ws, sid) == badges, (sid, stage_badges(ws, sid))
    facade = ws.get_by_test_id("process-facade")
    assert "비상 정지로 일시 정지" in row_text(ws, "job-morning") and "비상 정지로 일시 정지" in row_text(ws, "job-event") and "비상 정지로 일시 정지" in row_text(ws, "job-event-always")
    assert "비상 정지로 일시 정지" not in row_text(ws, "job-weekly") and "실행 기록 없음" in row_text(ws, "job-weekly")
    paused_count = facade.evaluate("root => [...root.querySelectorAll('[data-slot=badge]')].filter(b => b.textContent.trim() === '비상 정지로 일시 정지').length")
    assert paused_count == 3, paused_count
    if w >= 768:
        for rid in ["guard-tripped", "guard-setup", "auto-needs"]:
            m = ws.get_by_test_id(f"process-rule-{rid}").evaluate("""btn => { const n=btn.querySelector('.process-rule-name').getBoundingClientRect(); const b=btn.querySelector('.process-rule-badges').getBoundingClientRect(); const r=btn.getBoundingClientRect(); return {btnH:r.height,nameR:n.right,nameMid:(n.top+n.bottom)/2,badgesL:b.left,badgesMid:(b.top+b.bottom)/2,badgeCount:btn.querySelectorAll('.process-rule-badges [data-slot=badge]').length}; }""")
            assert m["badgeCount"] == 2 and m["nameR"] <= m["badgesL"] + 1 and abs(m["nameMid"] - m["badgesMid"]) <= 2.0 and m["btnH"] <= 60, (rid, m)
    assert_switches_right(ws)
    if w == 1440 and ctx["theme"] == "light": full_capture(page, ctx, "kill-switch-full")
    assert_common(page, ws)
def empty_state(page, ctx):
    fake = ProcessControlFake(); ws = open_process(page, ctx, fake); w = ctx["width"]
    choose_scope(page, ws, "신규 프로젝트")
    expect(ws.get_by_test_id("process-summary-meta")).to_have_text("전체 규칙 0개, 가드 0개, 자동화 0개, 정상 0개, 장애 0개, 회로 차단 0개, 영향 카드 0개", timeout=15000)
    empty = ws.get_by_test_id("process-empty"); expect(empty).to_be_visible()
    expect(empty).to_contain_text("표시할 규칙이 없습니다"); expect(empty).to_contain_text("이 범위에 자동화 규칙이나 가드 규칙이 없습니다. 설정에서 규칙을 만들 수 있습니다.")
    for testid in ["process-flow", "process-problems", "process-unassigned", "process-detail"]: assert ws.get_by_test_id(testid).count() == 0, testid
    expect(ws.get_by_test_id("process-facade")).to_contain_text("이 범위에 정기 작업이 없습니다.")
    payload = fake.view_payload(FOLDER_EMPTY)
    assert len(payload["stages"]) == 7 and all(not s["rules"] and s["health"] == "empty" for s in payload["stages"]), payload["stages"]
    views = [r for r in fake.requests if r["method"] == "GET" and r["path"] == "/api/settings/automation/process-view"]; assert views[-1]["query"].get("folderId") == [FOLDER_EMPTY], views[-1]
    assert_no_kpi(ws)
    if w in (1440, 390):
        await_dialog(page, ws.get_by_test_id("process-empty-settings"))
        expect(ws.get_by_test_id("process-empty")).to_be_visible()
    else: expect(ws.get_by_test_id("process-empty-settings")).to_be_visible()
    assert_common(page, ws)
def scroll_state(page, ctx):
    fake = ProcessControlFake(); ws = open_process(page, ctx, fake); w = ctx["width"]
    main = ws.get_by_test_id("process-control-main")
    expect(ws.get_by_test_id("process-facade-row-job-event-always")).to_contain_text("node-b가 붙으면 · 매번", timeout=10000)
    initial = main.evaluate("el => ({height: el.scrollHeight, client: el.clientHeight, top: el.scrollTop})")
    assert initial["height"] > initial["client"] + 20 and initial["top"] == 0, initial
    toolbar0 = box(ws.get_by_test_id("v3-global-toolbar"))
    shot(page, ctx, "scroll-top")
    max_scroll = initial["height"] - initial["client"]
    page.mouse.move(w // 2, 600); page.mouse.wheel(0, max(120, max_scroll // 2))
    page.wait_for_function("() => document.querySelector('[data-testid=process-control-main]').scrollTop > 0", timeout=5000)
    page.wait_for_timeout(220)
    mid = main.evaluate("el => el.scrollTop"); assert mid > 0
    t1 = box(ws.get_by_test_id("v3-global-toolbar")); near(t1["y"], toolbar0["y"], "중간 스크롤 머리 바 y", 1.0); near(t1["height"], toolbar0["height"], "중간 스크롤 머리 바 높이", 1.0)
    shot(page, ctx, "scroll-mid")
    page.evaluate("() => window.getSelection()?.removeAllRanges()")
    client = page.context.new_cdp_session(page); client.send("Emulation.setTouchEmulationEnabled", {"enabled": True, "maxTouchPoints": 5})
    def touch_swipe():
        client.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": w // 2, "y": 760}]})
        for step in range(1, 13):
            client.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [{"x": w // 2, "y": 760 - step * 40}]}); page.wait_for_timeout(12)
        client.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []}); page.wait_for_timeout(120)
    main.evaluate("el => el.scrollTop = 0"); before = 0; touch_swipe()
    page.wait_for_function("t => document.querySelector('[data-testid=process-control-main]').scrollTop > t", arg=before, timeout=5000)
    assert main.evaluate("el => el.scrollTop") > before, f"{w} 터치 스크롤 반응 없음"
    if w <= 390:
        for _ in range(14):
            value = main.evaluate("el => ({top: el.scrollTop, max: el.scrollHeight - el.clientHeight})")
            if value["max"] - value["top"] <= 2: break
            touch_swipe()
    client.send("Emulation.setTouchEmulationEnabled", {"enabled": False}); client.detach()
    if w > 390:
        page.mouse.move(w // 2, 600); page.mouse.wheel(0, 30000)
    page.wait_for_function("() => { const m=document.querySelector('[data-testid=process-control-main]'); return m.scrollHeight - m.clientHeight - m.scrollTop <= 2; }", timeout=8000)
    page.wait_for_timeout(200)
    shot(page, ctx, "scroll-bottom")
    geom = page.evaluate("""() => { const m=document.querySelector('[data-testid=process-control-main]'); const r=document.querySelector('[data-testid=process-facade-row-job-event-always]').getBoundingClientRect(); const mr=m.getBoundingClientRect(); const h=document.querySelector('[data-testid=v3-global-toolbar]').getBoundingClientRect(); const shell=document.querySelector('.v3-shell.process-control');
        return {scrollTop:m.scrollTop,max:m.scrollHeight-m.clientHeight,rowTop:r.top,rowBottom:r.bottom,rowLeft:r.left,rowRight:r.right,mainTop:mr.top,mainBottom:mr.bottom,padBottom:parseFloat(getComputedStyle(m).paddingBottom),shellPad:parseFloat(getComputedStyle(shell).paddingBottom),headTop:h.top,headBottom:h.bottom,innerH:innerHeight,innerW:innerWidth}; }""")
    assert abs(geom["scrollTop"] - geom["max"]) <= 2, geom
    assert geom["rowTop"] >= geom["headBottom"] - 1 and geom["rowBottom"] <= geom["innerH"] - 12, geom
    assert abs((geom["mainBottom"] - geom["padBottom"]) - geom["rowBottom"]) <= 3, geom
    assert abs(geom["mainBottom"] - geom["innerH"]) <= 1, geom
    assert geom["shellPad"] == 0, geom
    assert geom["rowLeft"] >= 0 and geom["rowRight"] <= geom["innerW"] + 1, geom
    plain_pad = page.evaluate("""() => { const el=document.createElement('div'); el.className='v3-shell'; el.style.cssText='position:absolute;visibility:hidden'; document.body.appendChild(el); const pad=parseFloat(getComputedStyle(el).paddingBottom); el.remove(); return pad; }""")
    if w <= 760: assert abs(plain_pad - 58) <= 0.5, plain_pad
    t2 = box(ws.get_by_test_id("v3-global-toolbar")); near(t2["y"], toolbar0["y"], "맨 아래 스크롤 머리 바 y", 1.0); near(t2["height"], toolbar0["height"], "맨 아래 머리 바 높이", 1.0)
    last_text = row_text(ws, "job-event-always"); assert "노드 연결 후 동기화" in last_text and "node-b가 붙으면 · 매번" in last_text, last_text
    assert "0 9 * * *" not in ws.get_by_test_id("process-facade").inner_text()
    assert_common(page, ws)
def resize(page, ctx):
    fake = ProcessControlFake(); ws = open_process(page, ctx, fake); assert_toolbar(ws, 1440); assert_flow_geometry(ws, 1440)
    for target in [1440, 1024, 768, 390]:
        page.set_viewport_size({"width": target, "height": 1000})
        page.wait_for_function("w => innerWidth === w", arg=target, timeout=3000)
        page.wait_for_timeout(150)
        cols = 4 if target > 1100 else 3 if target > 820 else 2 if target > 640 else 1
        page.wait_for_function("n => { const f=document.querySelector('[data-testid=process-flow]'); return !!f && getComputedStyle(f).gridTemplateColumns.split(' ').length === n; }", arg=cols, timeout=3000)
        assert_flow_geometry(ws, target)
        expect_count = 1 if target >= 768 else 0
        page.wait_for_function("n => document.querySelectorAll('[data-testid=constellation-entry]').length === n", arg=expect_count, timeout=3000)
        assert_no_overflow(page, ws)
        page.screenshot(path=str(ctx["out"] / f"resize-view-{target}-dark.png"), animations="disabled")
    assert_common(page, ws)
def tab_flow(page, ctx):
    fake = ProcessControlFake(); ws = open_process(page, ctx, fake)
    def active(): return page.evaluate("() => { const el=document.activeElement; return el ? (el.getAttribute('data-testid') || el.getAttribute('aria-label') || el.tagName) : null; }")
    def tab_to(testid, limit=70):
        for _ in range(limit):
            page.keyboard.press("Tab"); page.wait_for_timeout(15)
            if active() == testid: return
        raise AssertionError(f"Tab으로 {testid}에 도달하지 못함")
    tab_to("process-rule-guard-tripped")
    style = page.evaluate("() => { const el=document.activeElement; const s=getComputedStyle(el); return {testid:el.getAttribute('data-testid'), outlineStyle:s.outlineStyle, outlineWidth:s.outlineWidth}; }")
    assert style["testid"] == "process-rule-guard-tripped" and style["outlineStyle"] == "solid" and float(style["outlineWidth"].replace("px", "")) >= 2, style
    page.keyboard.press("Enter")
    expect(ws.get_by_test_id("process-detail-title")).to_have_text("빌드 실패 반복 차단 가드", timeout=10000)
    assert ws.get_by_test_id("process-rule-guard-tripped").get_attribute("aria-pressed") == "true"
    tab_to("process-reset-open")
    page.keyboard.press("Enter")
    confirm = ws.get_by_test_id("process-reset-confirm"); expect(confirm).to_be_visible()
    wait_focus(page, "document.activeElement?.getAttribute('data-testid') === 'process-reset-confirm-ok'")
    assert confirm.get_attribute("aria-label") == "회로 차단 해제"
    expect(confirm.locator(".automation-confirm-desc")).to_have_text(RESET_CONFIRM)
    expect(confirm.get_by_test_id("process-reset-confirm-ok")).to_have_text("회로 차단 해제")
    assert page.locator('[role="dialog"], [role="alertdialog"], [data-slot="dialog-popup"]').count() == 0
    shot(page, ctx, "tab-confirm")
    page.keyboard.press("Escape"); expect(confirm).to_have_count(0); wait_focus(page, "document.activeElement?.getAttribute('data-testid') === 'process-reset-open'")
    assert not any(r["method"] == "POST" and r["path"].endswith("/state") for r in fake.requests), fake.requests
    assert_common(page, ws)
def config_refresh(page, ctx):
    fake = ProcessControlFake(); ws = open_process(page, ctx, fake)
    select_rule(ws, "auto-needs", "카드 마감 승인 검토")
    main = ws.get_by_test_id("process-control-main"); edit = ws.get_by_test_id("process-edit-rule")
    main.evaluate("el => el.scrollTop = el.scrollHeight"); page.wait_for_timeout(120)
    saved = main.evaluate("el => el.scrollTop"); assert saved > 0, f"설정 편집 전 스크롤 {saved}"
    edit.click()
    dialog = page.locator('[data-slot="dialog-popup"].config-dialog'); expect(dialog).to_be_visible(timeout=15000)
    expect(page.get_by_test_id("automation-workspace")).to_be_visible(timeout=15000)
    kill_ui = dialog.get_by_test_id("automation-kill-switch"); expect(kill_ui).to_be_visible(timeout=10000)
    assert kill_ui.get_attribute("data-stopped") == "false", kill_ui.get_attribute("data-stopped")
    dialog.locator('[data-testid="automation-kill-switch"] [role="switch"][aria-label="전체 자동화 중지"]').click()
    confirm = dialog.get_by_test_id("automation-kill-confirm"); expect(confirm).to_be_visible()
    confirm.get_by_role("button", name="정지", exact=True).click()
    put = poll(lambda: next((r for r in fake.requests if r["method"] == "PUT" and r["path"] == "/api/settings/automation/kill-switch"), None), "비상 정지 PUT 대기")
    assert put["body"] == {"expectedVersion": 1, "stopped": True}, put["body"]
    expect(kill_ui).to_have_attribute("data-stopped", "true", timeout=10000)
    assert fake.kill_active and fake.kill_version == 2, (fake.kill_active, fake.kill_version)
    guard_setup = next(r for r in fake.global_rules if r["ruleId"] == "guard-setup")
    guard_setup.update(healthState="healthy", consecutiveFailures=0)
    page.evaluate("""() => { window.__seenLoading=false; window.__loadingObs=new MutationObserver(() => { if (document.querySelector('[data-testid=process-loading]')) window.__seenLoading=true; }); window.__loadingObs.observe(document.body, {childList:true, subtree:true}); }""")
    views0 = count_req(fake, "GET", "/api/settings/automation/process-view"); facades0 = count_req(fake, "GET", "/api/settings/automation/recurring-facade")
    dialog.locator('button[aria-label="닫기"]').first.click(); expect(dialog).to_have_count(0, timeout=10000)
    poll(lambda: count_req(fake, "GET", "/api/settings/automation/process-view") >= views0 + 1 and count_req(fake, "GET", "/api/settings/automation/recurring-facade") >= facades0 + 1, "설정 닫힘 뒤 재조회 대기")
    expect(ws.get_by_test_id("process-kill-banner")).to_be_visible(timeout=10000)
    expect(ws.get_by_test_id("process-summary-meta")).to_have_text("전체 규칙 7개, 가드 4개, 자동화 3개, 정상 5개, 장애 2개, 회로 차단 1개, 영향 카드 23개", timeout=10000)
    expect(ws.get_by_test_id("process-stage-publish")).to_contain_text("게시 전 에이전트 바인딩")
    assert stage_badges(ws, "publish") == ["가드", "정상"], stage_badges(ws, "publish")
    problems = [el.get_attribute("data-problem-rule-id") for el in ws.get_by_test_id("process-problems").locator("[data-problem-rule-id]").all()]
    assert problems == ["guard-tripped", "auto-needs"], problems
    assert rule_badges(ws, "process-rule-guard-setup") == ["보호 중"], rule_badges(ws, "process-rule-guard-setup")
    assert rule_badges(ws, "process-rule-guard-review") == ["보호 중"] and rule_badges(ws, "process-rule-guard-tripped") == ["회로 차단", "보호 중"], (rule_badges(ws, "process-rule-guard-review"), rule_badges(ws, "process-rule-guard-tripped"))
    assert rule_badges(ws, "process-rule-guard-deploy") == ["보호 중"] and rule_badges(ws, "process-rule-auto-failure") == ["일시 정지"], (rule_badges(ws, "process-rule-guard-deploy"), rule_badges(ws, "process-rule-auto-failure"))
    assert rule_badges(ws, "process-rule-auto-needs") == ["검토 필요", "일시 정지"] and rule_badges(ws, "process-unassigned-rule-auto-orphan") == ["일시 정지"], (rule_badges(ws, "process-rule-auto-needs"), rule_badges(ws, "process-unassigned-rule-auto-orphan"))
    expect(ws.get_by_test_id("process-kill-banner").locator(".process-kill-summary")).to_have_text("가드 규칙 4개가 보호 중이고 자동화 규칙 3개가 일시 정지되었습니다.")
    expect(ws.get_by_test_id("process-detail-title")).to_have_text("카드 마감 승인 검토")
    assert ws.get_by_test_id("process-rule-auto-needs").get_attribute("aria-pressed") == "true", ws.get_by_test_id("process-rule-auto-needs").get_attribute("aria-pressed")
    expect(ws.get_by_test_id("process-facade-row-job-morning")).to_contain_text("비상 정지로 일시 정지", timeout=10000)
    assert "비상 정지로 일시 정지" not in row_text(ws, "job-weekly") and "비상 정지로 일시 정지" in row_text(ws, "job-event"), (row_text(ws, "job-weekly"), row_text(ws, "job-event"))
    wait_focus(page, "document.activeElement?.getAttribute('data-testid') === 'process-edit-rule'")
    after = main.evaluate("el => el.scrollTop"); assert abs(after - saved) <= 2, (saved, after)
    assert page.evaluate("() => window.__seenLoading") is False, "설정 닫힘 중 로딩 뼈대 깜빡임"
    assert count_req(fake, "GET", "/api/settings/automation/process-view") == views0 + 1 and count_req(fake, "GET", "/api/settings/automation/recurring-facade") == facades0 + 1, (views0, facades0, count_req(fake, "GET", "/api/settings/automation/process-view"), count_req(fake, "GET", "/api/settings/automation/recurring-facade"))
    assert_common(page, ws)
def facade_error(page, ctx):
    fake = ProcessControlFake(fail_facade=True); ws = open_process(page, ctx, fake)
    facade = ws.get_by_test_id("process-facade"); error = facade.get_by_test_id("process-facade-error")
    expect(error).to_be_visible(); assert error.get_attribute("role") == "alert"
    expect(error).to_contain_text("정기 작업을 불러오지 못했습니다: 서버에서 요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.")
    assert "Facade" not in facade.inner_text() and "HTTP" not in facade.inner_text()
    assert_selectable(page, error.locator("p").first, "정기 작업 조회 오류")
    assert ws.get_by_test_id("process-flow").is_visible() and ws.get_by_test_id("process-summary-meta").is_visible() and ws.get_by_test_id("process-problems").is_visible()
    error.scroll_into_view_if_needed(); page.wait_for_timeout(100); shot(page, ctx, "facade-error-failed")
    before = count_req(fake, "GET", "/api/settings/automation/recurring-facade"); fake.fail_facade = False
    facade.get_by_test_id("process-facade-retry").click()
    expect(ws.get_by_test_id("process-facade-row-job-morning")).to_be_visible(timeout=15000)
    expect(ws.get_by_test_id("process-facade-row-job-event-always")).to_contain_text("node-b가 붙으면 · 매번", timeout=10000)
    assert error.count() == 0 and ws.locator(".process-facade-row").count() == 4
    assert count_req(fake, "GET", "/api/settings/automation/recurring-facade") == before + 1
    text = facade.inner_text(); assert "0 9 * * *" not in text and "(Asia/Seoul)" not in text and "node_connected" not in text
    ws.get_by_test_id("process-facade").scroll_into_view_if_needed(); page.wait_for_timeout(100)
    assert_common(page, ws)
def narrow_click(page, ctx):
    fake = ProcessControlFake(); ws = open_process(page, ctx, fake); assert ctx["width"] == 390
    detail = select_rule(ws, "auto-failure", "실패 대응 자동 분류")
    wait_visible(page, "process-detail-title"); wait_visible(page, "process-health-guidance")
    badges_box = box(detail.locator(".process-detail-badges")); assert badges_box["y"] >= 0 and badges_box["y"] + badges_box["height"] <= 1001, badges_box
    assert detail.get_attribute("data-health") == "healthy"; shot(page, ctx, "narrow-click-first")
    detail.get_by_test_id("process-detail-back").click()
    wait_focus(page, "document.activeElement?.getAttribute('data-testid') === 'process-rule-auto-failure'")
    trigger_box = box(ws.get_by_test_id("process-rule-auto-failure")); assert trigger_box["y"] >= 0 and trigger_box["y"] + trigger_box["height"] <= 1001, trigger_box
    assert ws.get_by_test_id("process-rule-auto-failure").get_attribute("aria-pressed") == "true"
    detail = select_rule(ws, "guard-deploy", "배포 전 확인 가드")
    wait_visible(page, "process-detail-title"); wait_visible(page, "process-health-guidance")
    badges_box = box(detail.locator(".process-detail-badges")); assert badges_box["y"] >= 0 and badges_box["y"] + badges_box["height"] <= 1001, badges_box
    expect(detail.get_by_test_id("process-detail-back")).to_be_visible(); assert detail.get_attribute("data-health") == "healthy"
    shot(page, ctx, "narrow-click-last")
    assert_common(page, ws)
def recovery_align(page, ctx):
    fake = ProcessControlFake(); ws = open_process(page, ctx, fake); w = ctx["width"]
    detail = select_rule(ws, "guard-tripped", "빌드 실패 반복 차단 가드")
    wait_visible(page, "process-detail-title"); wait_visible(page, "process-health-guidance")
    rows = detail.locator(".process-recovery-row"); assert rows.count() == 4, rows.count()
    data = []
    for i in range(4):
        data.append(rows.nth(i).evaluate("""el => { const r=el.getBoundingClientRect(); const c=el.querySelector('.process-recovery-copy').getBoundingClientRect(); const b=el.querySelector('button').getBoundingClientRect(); const n=el.querySelector('.process-recovery-name').getBoundingClientRect(); const d=el.querySelector('.process-recovery-copy p').getBoundingClientRect(); const s=getComputedStyle(el);
            return {left:r.left,right:r.right,dir:s.flexDirection,align:s.alignItems,copyLeft:c.left,copyRight:c.right,btnLeft:b.left,btnRight:b.right,btnWidth:b.width,nameLeft:n.left,descLeft:d.left}; }"""))
    if w <= 767:
        assert all(d["dir"] == "column" and d["align"] == "stretch" for d in data), data
        assert all(abs(d["copyLeft"] - d["left"]) <= 1.2 and abs(d["btnLeft"] - d["left"]) <= 1.2 and abs(d["btnRight"] - d["right"]) <= 1.2 and abs(d["nameLeft"] - d["left"]) <= 1.2 and abs(d["descLeft"] - d["left"]) <= 1.2 for d in data), data
        assert max(d["btnLeft"] for d in data) - min(d["btnLeft"] for d in data) <= 1.2, data
    else:
        assert all(d["dir"] == "row" and d["align"] == "center" for d in data), data
        assert all(abs(d["copyLeft"] - d["left"]) <= 1.2 and abs(d["btnRight"] - d["right"]) <= 1.2 for d in data), data
        assert max(d["btnRight"] for d in data) - min(d["btnRight"] for d in data) <= 1.2 and max(d["copyLeft"] for d in data) - min(d["copyLeft"] for d in data) <= 1.2, data
    detail.locator(".process-recovery").screenshot(path=str(ctx["out"] / f"recovery-rows-{w}-{ctx['theme']}.png"), animations="disabled")
    if w == 390:
        shot(page, ctx, "narrow-click-tripped")
        detail.get_by_test_id("process-reset-open").click(); confirm = detail.get_by_test_id("process-reset-confirm"); expect(confirm).to_be_visible()
        assert confirm.evaluate("el => !!el.closest('.process-recovery')")
        shot(page, ctx, "recovery-confirm")
        page.keyboard.press("Escape"); expect(confirm).to_have_count(0); wait_focus(page, "document.activeElement?.getAttribute('data-testid') === 'process-reset-open'")
        detail.evaluate("el => el.scrollIntoView({block:'start'})"); page.wait_for_timeout(120)
    assert_common(page, ws)
def drag_select(page, ctx):
    fake = ProcessControlFake(); ws = open_process(page, ctx, fake)
    select_rule(ws, "guard-tripped", "빌드 실패 반복 차단 가드")
    detail = ws.get_by_test_id("process-detail")
    tripped_btn = ws.get_by_test_id("process-rule-guard-tripped")
    checks = [("규칙 버튼", tripped_btn), ("규칙 이름", tripped_btn.locator(".process-rule-name")),
              ("규칙 배지", tripped_btn.locator('.process-rule-badges [data-slot="badge"]').first), ("단계 제목", ws.get_by_test_id("process-stage-review").locator(".process-stage-title"))]
    for name, loc in checks: assert_unselectable(loc, name)
    err = detail.get_by_test_id("process-last-error"); expect(err).to_have_text(TRIPPED_ERROR); assert_selectable(page, err, "마지막 오류")
    ferr = ws.get_by_test_id("process-facade-last-error-job-weekly"); assert_selectable(page, ferr, "정기 작업 최근 오류"); assert "노드 연결이 끊겨" in ferr.inner_text()
    btn = ws.get_by_test_id("process-rule-guard-setup"); btn.scroll_into_view_if_needed(); page.wait_for_timeout(80)
    b = box(btn); page.evaluate("() => window.getSelection()?.removeAllRanges()")
    page.mouse.move(b["x"] + 4, b["y"] + b["height"] / 2); page.mouse.down(); page.mouse.move(b["x"] + b["width"] * 0.7, b["y"] + b["height"] / 2, steps=8); page.mouse.up()
    sel = page.evaluate("() => window.getSelection()?.toString() || ''"); assert "게시 전" not in sel and "설정 필요" not in sel, sel
    select_rule(ws, "guard-tripped", "빌드 실패 반복 차단 가드"); detail = ws.get_by_test_id("process-detail")
    err = detail.get_by_test_id("process-last-error"); err.scroll_into_view_if_needed(); page.wait_for_timeout(100)
    b = box(err); assert b["width"] > 60 and b["height"] >= 16, b
    page.evaluate("() => window.getSelection()?.removeAllRanges()")
    page.mouse.move(b["x"] + 2, b["y"] + 7); page.mouse.down(); page.mouse.move(b["x"] + b["width"] - 4, b["y"] + b["height"] - 7, steps=20); page.mouse.up()
    sel = page.evaluate("() => window.getSelection()?.toString() || ''"); assert "빌드 실패" in sel and len(sel.strip()) >= 8, sel
    shot(page, ctx, "drag-selection")
    assert_common(page, ws)
def facade_toggle(page, ctx):
    fake = ProcessControlFake(); ws = open_process(page, ctx, fake); assert_switches_right(ws)
    morning = row_text(ws, "job-morning"); weekly = row_text(ws, "job-weekly"); event = row_text(ws, "job-event")
    expect(ws.get_by_test_id("process-facade-row-job-event")).to_contain_text("node-a가 붙으면 · 1회", timeout=10000)
    expect(ws.get_by_test_id("process-facade-row-job-event-always")).to_contain_text("node-b가 붙으면 · 매번", timeout=10000)
    event = row_text(ws, "job-event"); always = row_text(ws, "job-event-always")
    assert "예약 반복" in morning and "매일 09:00" in morning and "최근 실행" in morning, morning
    assert "한 번 실행" in weekly and f"1회 · {once_time(page, '2026-12-31T09:00:00Z')}" in weekly and "실행 기록 없음" in weekly and "오류" in weekly and "최근 오류: 노드 연결이 끊겨 실행하지 못했습니다." in weekly, weekly
    assert "이벤트" in event and "node-a가 붙으면 · 1회" in event and "정상" in event and "최근 실행" in event, event
    assert "이벤트" in always and "node-b가 붙으면 · 매번" in always and "정상" in always and "최근 실행" in always, always
    all_text = ws.get_by_test_id("process-facade").inner_text()
    for raw in ["0 9 * * *", "(Asia/Seoul)", "2026-12-31T09:00:00Z", "node_connected", "30 8 * * 1-5"]: assert raw not in all_text, (raw, all_text)
    assert_selectable(page, ws.get_by_test_id("process-facade-last-error-job-weekly"), "정기 작업 최근 오류")
    ws.get_by_role("switch", name="아침 카드 정리 활성", exact=True).click(); wait_switch(page, "아침 카드 정리 활성", "false")
    puts = poll(lambda: [r for r in fake.requests if r["method"] == "PUT" and r["path"] == "/api/settings/automation/recurring-facade/job-morning/enabled"], "아침 토글 PUT")
    assert len(puts) == 1 and puts[0]["body"] == {"expectedVersion": 3, "enabled": False, "ownerEmail": "qa@example.test"}, puts
    assert fake.jobs["job-morning"]["version"] == 4 and fake.jobs["job-morning"]["enabled"] is False
    ws.get_by_role("switch", name="주간 회고 보고 활성", exact=True).click(); wait_switch(page, "주간 회고 보고 활성", "true")
    puts = poll(lambda: [r for r in fake.requests if r["method"] == "PUT" and r["path"] == "/api/settings/automation/recurring-facade/job-weekly/enabled"], "주간 토글 PUT")
    assert len(puts) == 1 and puts[0]["body"] == {"expectedVersion": 1, "enabled": True, "ownerEmail": "qa@example.test"}, puts
    assert fake.jobs["job-weekly"]["version"] == 2 and fake.jobs["job-weekly"]["enabled"] is True
    fake.fail_toggle = True; event_sw = ws.get_by_role("switch", name="카드 완료 후 정리 활성", exact=True); event_sw.click()
    error = ws.get_by_test_id("process-facade-error-job-event")
    expect(error).to_have_text("정기 작업 상태를 바꾸지 못했습니다: 다른 곳에서 먼저 바뀌었습니다. 화면을 새로 고친 뒤 다시 시도해 주세요.", timeout=10000)
    assert event_sw.get_attribute("aria-checked") == "true" and fake.jobs["job-event"]["enabled"] is True and fake.jobs["job-event"]["version"] == 5
    assert error.evaluate("el => !!el.closest('[data-testid=\"process-facade-row-job-event\"]')")
    puts = [r for r in fake.requests if r["method"] == "PUT" and r["path"] == "/api/settings/automation/recurring-facade/job-event/enabled"]
    assert len(puts) == 1 and puts[0]["body"] == {"expectedVersion": 5, "enabled": False, "ownerEmail": "qa@example.test"}, puts
    assert_selectable(page, error, "정기 작업 토글 오류"); assert "Job version conflict" not in ws.inner_text()
    error.evaluate("el => el.scrollIntoView({block: 'center'})"); page.wait_for_timeout(120)
    expect(ws.get_by_test_id("process-flow")).to_be_visible(); expect(ws.get_by_test_id("process-summary-meta")).to_be_visible(); assert_switches_right(ws)
    shot(page, ctx, "facade-toggle-error"); assert_common(page, ws)
def scope_folder(page, ctx):
    fake = ProcessControlFake(); ws = open_process(page, ctx, fake)
    folders0 = count_req(fake, "GET", "/api/folders"); views0 = count_req(fake, "GET", "/api/settings/automation/process-view"); facades0 = count_req(fake, "GET", "/api/settings/automation/recurring-facade")
    select_rule(ws, "guard-tripped", "빌드 실패 반복 차단 가드")
    expect(ws.get_by_test_id(f"process-affected-card-{CARD_IDS[0]}")).to_have_text(f"#3465 {LONG_CARD_TITLE}", timeout=10000)
    ws.get_by_role("combobox", name="범위", exact=True).click(); page.get_by_role("option", name="신규 프로젝트", exact=True).wait_for(timeout=10000)
    options = [text.strip() for text in page.get_by_role("option").all_inner_texts()]; assert options == ["전체", "운영 자동화", "신규 프로젝트"], options
    page.get_by_role("option", name="운영 자동화", exact=True).click()
    expect(ws.get_by_test_id("process-summary-meta")).to_have_text("전체 규칙 1개, 가드 1개, 자동화 0개, 정상 1개, 장애 0개, 회로 차단 0개, 영향 카드 0개", timeout=15000)
    views = [r for r in fake.requests if r["method"] == "GET" and r["path"] == "/api/settings/automation/process-view"]
    facades = [r for r in fake.requests if r["method"] == "GET" and r["path"] == "/api/settings/automation/recurring-facade"]
    assert len(views) == views0 + 1 and views[-1]["query"].get("folderId") == [FOLDER_OPS], views
    assert len(facades) == facades0 + 1 and facades[-1]["query"].get("folderId") == [FOLDER_OPS], facades
    assert count_req(fake, "GET", "/api/folders") == folders0
    for sid in STAGE_IDS: expect(ws.get_by_test_id(f"process-stage-{sid}")).to_be_visible()
    assert ws.get_by_test_id("process-stage-ops-intake").count() == 0
    assert stage_badges(ws, "review") == ["가드", "정상"] and stage_badges(ws, "publish") == ["가드", "규칙 없음"] and stage_badges(ws, "closing") == ["자동화", "규칙 없음"]
    assert rule_badges(ws, "process-rule-folder-guard") == []
    expect(ws.get_by_test_id("process-detail")).to_contain_text("규칙을 선택하면 상세와 복구 방법을 볼 수 있습니다.")
    expect(ws.get_by_test_id("process-problems")).to_contain_text("장애 규칙이 없습니다."); expect(ws.get_by_test_id("process-unassigned")).to_contain_text("단계 미배정 규칙이 없습니다.")
    row = row_text(ws, "job-ops"); assert "운영 폴더 아침 정리" in row and "예약 반복" in row and "평일 08:30" in row and "30 8 * * 1-5" not in row, row
    assert ws.get_by_test_id("process-facade-row-job-morning").count() == 0 and ws.locator(".process-facade-row").count() == 1
    select_rule(ws, "folder-guard", "운영 폴더 접수 가드")
    await_dialog(page, ws.get_by_test_id("process-edit-rule")); expect(ws.get_by_test_id("process-detail-title")).to_have_text("운영 폴더 접수 가드")
    assert_common(page, ws)
def recovery_done(page, ctx):
    fake = ProcessControlFake(); ws = open_process(page, ctx, fake)
    detail = select_rule(ws, "guard-tripped", "빌드 실패 반복 차단 가드"); failed_at = fmt_date(page, "2026-12-30T08:44:58Z")
    detail.get_by_test_id("process-reset-open").click(); confirm = ws.get_by_test_id("process-reset-confirm")
    expect(confirm).to_have_attribute("role", "group"); expect(confirm).to_have_attribute("aria-label", "회로 차단 해제")
    expect(confirm.locator(".automation-confirm-desc")).to_have_text(RESET_CONFIRM)
    expect(ws.get_by_test_id("process-reset-confirm-ok")).to_have_text("회로 차단 해제")
    fake.fail_reset = True; ws.get_by_test_id("process-reset-confirm-ok").click()
    error = ws.get_by_test_id("process-action-error"); expect(error).to_be_visible(timeout=10000); assert error.get_attribute("role") == "alert"
    expect(error).to_have_text("요청을 처리하지 못했습니다: 다른 곳에서 먼저 바뀌었습니다. 화면을 새로 고친 뒤 다시 시도해 주세요.")
    assert "Rule version conflict" not in ws.inner_text(); assert_selectable(page, error, "복구 실패 안내")
    expect(confirm).to_be_visible(); assert detail.get_attribute("data-health") == "tripped"
    fake.fail_reset = False; ws.get_by_test_id("process-reset-confirm-ok").click()
    page.wait_for_function("() => document.querySelector('[data-testid=process-detail]')?.getAttribute('data-health') === 'healthy'", timeout=15000)
    detail = ws.get_by_test_id("process-detail"); expect(detail.get_by_test_id("process-health-guidance")).to_have_text("추가 조치가 필요하지 않습니다.")
    assert confirm.count() == 0 and ws.get_by_test_id("process-reset-open").count() == 0
    assert detail_badges(detail) == ["가드", "정상"], detail_badges(detail)
    wait_focus(page, "document.activeElement?.getAttribute('data-testid') === 'process-detail-title'")
    last_error = detail.get_by_test_id("process-last-error"); expect(last_error).to_have_text(TRIPPED_ERROR)
    assert "process-muted" in (last_error.get_attribute("class") or "") and "process-error-text" not in (last_error.get_attribute("class") or "")
    assert "이전 실패 참고 기록" in detail.inner_text() and "마지막 오류" not in detail.inner_text()
    assert_selectable(page, last_error, "이전 실패 참고 기록")
    facts = detail.locator(".process-detail-facts li").all_inner_texts(); assert f"마지막 실패 실행 {failed_at}" in facts and "대기 제안 2건" in facts, facts
    assert all("연속 실패" not in item and "회로 차단 시각" not in item for item in facts), facts
    assert detail.locator('.process-affected-cards li').count() == 6 and "외 18건" in detail.get_by_test_id("process-affected-more").inner_text()
    expect(ws.get_by_test_id("process-summary-meta")).to_have_text("전체 규칙 7개, 가드 4개, 자동화 3개, 정상 5개, 장애 2개, 회로 차단 0개, 영향 카드 23개")
    assert [el.get_attribute("data-problem-rule-id") for el in ws.get_by_test_id("process-problems").locator("[data-problem-rule-id]").all()] == ["guard-setup", "auto-needs"]
    assert stage_badges(ws, "review") == ["가드", "정상"] and stage_badges(ws, "closing") == ["자동화", "장애"]
    posts = [r for r in fake.requests if r["method"] == "POST" and r["path"] == "/api/settings/automation/rules/guard-tripped/state"]
    assert len(posts) == 2 and all(r["body"] == {"expectedVersion": 9, "resetHealth": True} for r in posts), posts
    replay_open = ws.get_by_test_id("process-replay-open"); assert not replay_open.is_disabled()
    replay_open.click(); rconfirm = ws.get_by_test_id("process-replay-confirm")
    expect(rconfirm.locator(".automation-confirm-desc")).to_have_text(f"{failed_at}에 실패한 실행을 처음 단계부터 다시 실행할까요?")
    assert "hop" not in rconfirm.inner_text(); expect(ws.get_by_test_id("process-replay-confirm-ok")).to_have_text("다시 실행")
    fake.fail_replay = True; ws.get_by_test_id("process-replay-confirm-ok").click()
    error = ws.get_by_test_id("process-action-error"); expect(error).to_be_visible(timeout=10000)
    expect(error).to_have_text("요청을 처리하지 못했습니다: 규칙이나 실행을 찾을 수 없습니다. 화면을 새로 고친 뒤 다시 시도해 주세요.")
    assert "Run not found" not in ws.inner_text(); assert_selectable(page, error, "재실행 실패 안내"); expect(rconfirm).to_be_visible()
    fake.fail_replay = False; ws.get_by_test_id("process-replay-confirm-ok").click()
    notice = ws.get_by_test_id("process-replay-notice"); expect(notice).to_be_visible(timeout=15000)
    expect(notice).to_have_text(f"{failed_at} · 마지막 실패 실행의 재실행을 대기열에 등록했습니다."); assert_selectable(page, notice, "재실행 안내")
    detail = ws.get_by_test_id("process-detail"); assert detail.get_attribute("data-health") == "healthy"
    assert "run-" not in detail.inner_text() and "hop" not in detail.inner_text() and ws.get_by_test_id("process-action-error").count() == 0
    facts = detail.locator(".process-detail-facts li").all_inner_texts(); assert f"마지막 실패 실행 {failed_at}" in facts, facts
    replay_open = ws.get_by_test_id("process-replay-open"); assert not replay_open.is_disabled() and ws.get_by_test_id("process-replay-confirm").count() == 0
    expect(ws.get_by_test_id("process-summary-meta")).to_have_text("전체 규칙 7개, 가드 4개, 자동화 3개, 정상 5개, 장애 2개, 회로 차단 0개, 영향 카드 23개")
    assert [el.get_attribute("data-problem-rule-id") for el in ws.get_by_test_id("process-problems").locator("[data-problem-rule-id]").all()] == ["guard-setup", "auto-needs"]
    replays = [r for r in fake.requests if r["method"] == "POST" and r["path"] == "/api/settings/automation/runs/run-8f3a21/replay"]
    assert len(replays) == 2 and all(r["body"] == {} for r in replays), replays
    wait_focus(page, "document.activeElement?.getAttribute('data-testid') === 'process-detail-title'")
    assert_common(page, ws)
def error_retry(page, ctx):
    fake = ProcessControlFake(fail_view=True); prepare(page, ctx, fake)
    page.goto(f"{ctx['base_url']}/process", wait_until="domcontentloaded"); ws = page.get_by_test_id("process-control-view")
    expect(ws).to_be_visible(timeout=45000); assert_skin(page, ctx)
    error = ws.get_by_test_id("process-error"); expect(error).to_be_visible(timeout=20000); assert error.get_attribute("role") == "alert"
    expect(error).to_contain_text("프로세스 현황을 불러오지 못했습니다"); detail = error.locator(".automation-load-error-detail")
    expect(detail).to_have_text("서버에서 요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요."); assert_selectable(page, detail, "조회 오류 안내")
    assert "HTTP" not in ws.inner_text(); shot(page, ctx, "error-503")
    for testid in ["process-summary-meta", "process-flow", "process-facade"]: assert ws.get_by_test_id(testid).count() == 0, testid
    views = count_req(fake, "GET", "/api/settings/automation/process-view"); assert views >= 1
    fake.fail_view = False; ws.get_by_test_id("process-retry").click()
    expect(ws.get_by_test_id("process-summary-meta")).to_be_visible(timeout=15000); expect(ws.get_by_test_id("process-flow")).to_be_visible()
    expect(ws.get_by_test_id("process-facade-row-job-morning")).to_be_visible(timeout=10000); assert ws.get_by_test_id("process-error").count() == 0
    assert count_req(fake, "GET", "/api/settings/automation/process-view") == views + 1
    expect(ws.get_by_test_id("process-summary-meta")).to_have_text("전체 규칙 7개, 가드 4개, 자동화 3개, 정상 4개, 장애 3개, 회로 차단 1개, 영향 카드 23개")
    assert_common(page, ws)
def forbidden(page, ctx):
    fake = ProcessControlFake(forbidden=True, admin=False); ws = open_process(page, ctx, fake, wait_testid="process-forbidden")
    panel = ws.get_by_test_id("process-forbidden"); expect(panel).to_be_visible(); assert panel.get_attribute("role") == "alert"
    expect(panel).to_contain_text("접근 권한이 없습니다"); expect(panel).to_contain_text("프로세스 관제는 관리자만 볼 수 있습니다."); expect(ws.get_by_test_id("process-back-home")).to_have_text("홈으로 돌아가기")
    for testid in ["process-summary-meta", "process-flow", "process-facade", "process-facade-row-job-morning", "process-loading", "process-error"]: assert ws.get_by_test_id(testid).count() == 0, testid
    assert_toolbar(ws, ctx["width"]); assert_common(page, ws)
def loading(page, ctx):
    fake = ProcessControlFake(hold_view=True); ws = open_process(page, ctx, fake, wait_testid="process-loading"); w = ctx["width"]
    panel = ws.get_by_test_id("process-loading"); expect(panel).to_be_visible()
    assert panel.get_attribute("role") == "status" and panel.get_attribute("aria-busy") == "true" and panel.get_attribute("aria-label") == "프로세스 현황을 불러오는 중입니다."
    expect(panel).to_contain_text("프로세스 현황을 불러오는 중입니다.")
    flow = ws.get_by_test_id("process-loading-flow"); assert flow.locator(".process-loading-stage").count() == 7
    cols = flow.evaluate("el => getComputedStyle(el).gridTemplateColumns.split(' ').length"); assert cols == (4 if w > 1100 else 1 if w <= 640 else 2), (w, cols)
    columns = ws.get_by_test_id("process-loading-columns"); assert columns.locator(".process-loading-panel").count() == 2 and columns.locator('[data-testid="process-loading-detail"]').count() == 1
    ccols = columns.evaluate("el => getComputedStyle(el).gridTemplateColumns.split(' ').length"); assert ccols == (2 if w > 1100 else 1), (w, ccols)
    facade = ws.get_by_test_id("process-loading-facade"); expect(facade).to_be_visible(); assert facade.locator(".process-loading-row").count() == 1 and facade.locator(".process-loading-toggle").count() == 1
    for testid in ["process-summary-meta", "process-flow", "process-error", "process-empty", "process-flow"]: assert ws.get_by_test_id(testid).count() == 0, testid
    shot(page, ctx, "loading-busy")
    assert fake.held_view, "보류된 process-view 요청 없음"
    for route in list(fake.held_view):
        folder = parse_qs(urlsplit(route.request.url).query).get("folderId", [None])[0]; route.fulfill(json=fake.view_payload(folder))
    fake.held_view.clear(); expect(ws.get_by_test_id("process-summary-meta")).to_be_visible(timeout=15000); expect(ws.get_by_test_id("process-flow")).to_be_visible()
    expect(ws.get_by_test_id("process-facade-row-job-morning")).to_be_visible(timeout=10000); assert ws.get_by_test_id("process-loading").count() == 0
    assert_common(page, ws)
def rule_button_fit(page, ctx):
    fake = ProcessControlFake()
    deploy = next(rule for rule in fake.global_rules if rule["ruleId"] == "guard-deploy")
    deploy.update(healthState="needs_review", enabled=False)
    ws = open_process(page, ctx, fake); w = ctx["width"]
    cases = [("auto-failure", 0), ("guard-setup", 1), ("guard-deploy", 2)]
    for rid, badge_count in cases:
        button = ws.get_by_test_id(f"process-rule-{rid}")
        assert len(rule_badges(ws, f"process-rule-{rid}")) == badge_count, (rid, rule_badges(ws, f"process-rule-{rid}"))
        button.scroll_into_view_if_needed(); page.wait_for_timeout(100)
        m = button.evaluate("""btn => { const r=btn.getBoundingClientRect(), s=getComputedStyle(btn); const name=btn.querySelector('.process-rule-name'); const nr=name.getBoundingClientRect();
            const wrap=btn.querySelector('.process-rule-badges'); const wr=wrap?wrap.getBoundingClientRect():null;
            return {rectTop:r.top,rectBottom:r.bottom,height:r.height,clientHeight:btn.clientHeight,padTop:parseFloat(s.paddingTop),padBottom:parseFloat(s.paddingBottom),
              borderTop:parseFloat(s.borderTopWidth),borderBottom:parseFloat(s.borderBottomWidth),rowGap:parseFloat(s.rowGap),flexDirection:s.flexDirection,
              nameTop:nr.top,nameBottom:nr.bottom,nameLeft:nr.left,nameRight:nr.right,nameHeight:nr.height,
              badgeCount:wrap?wrap.querySelectorAll('[data-slot="badge"]').length:0,badgesTop:wr?wr.top:null,badgesBottom:wr?wr.bottom:null,
              badgesLeft:wr?wr.left:null,badgesHeight:wr?wr.height:null}; }""")
        assert m["badgeCount"] == badge_count, (rid, m)
        assert m["nameHeight"] <= 36 and m["height"] <= 90 and abs(m["height"] - (m["clientHeight"] + m["borderTop"] + m["borderBottom"])) <= 1.0, (rid, m)
        if w <= 767:
            assert m["flexDirection"] == "column", (rid, m)
            has_badges = m["badgesHeight"] is not None
            content_top = m["nameTop"]; content_bottom = m["badgesBottom"] if has_badges else m["nameBottom"]
            content_h = content_bottom - content_top
            expected_h = m["nameHeight"] + (m["rowGap"] + m["badgesHeight"] if has_badges else 0)
            assert abs(content_h - expected_h) <= 1.5 and abs(m["clientHeight"] - (m["padTop"] + m["padBottom"] + content_h)) <= 1.5, (rid, m)
            top_space = content_top - m["rectTop"] - m["borderTop"]; bottom_space = m["rectBottom"] - content_bottom - m["borderBottom"]
            assert abs(top_space - m["padTop"]) <= 1.2 and abs(bottom_space - m["padBottom"]) <= 1.2 and abs(top_space - bottom_space) <= 1.2, (rid, m)
            if has_badges:
                assert abs(m["nameLeft"] - m["badgesLeft"]) <= 1.2 and abs((m["badgesTop"] - m["nameBottom"]) - m["rowGap"]) <= 1.5 and m["badgesHeight"] <= 30, (rid, m)
        else:
            assert m["flexDirection"] == "row", (rid, m)
            if badge_count == 0:
                assert m["height"] <= 48, (rid, m)
            else:
                assert m["height"] <= 64, (rid, m)
                assert m["nameRight"] <= m["badgesLeft"] + 1 and m["nameTop"] < m["badgesBottom"] and m["badgesTop"] < m["nameBottom"], (rid, m)
                assert abs((m["nameTop"] + m["nameBottom"]) / 2 - (m["badgesTop"] + m["badgesBottom"]) / 2) <= 2.0, (rid, m)
        shot(page, ctx, f"rule-fit-{badge_count}")
        button.screenshot(path=str(ctx["out"] / f"rule-fit-{badge_count}-{w}-{ctx['theme']}.png"), animations="disabled")
    if w == 390:
        detail = select_rule(ws, "auto-failure", "실패 대응 자동 분류")
        wait_visible(page, "process-detail-title"); wait_visible(page, "process-health-guidance")
        detail.get_by_test_id("process-detail-back").click()
        wait_focus(page, "document.activeElement?.getAttribute('data-testid') === 'process-rule-auto-failure'")
    assert_common(page, ws)
def affected_cards(page, ctx):
    fake = ProcessControlFake(); ws = open_process(page, ctx, fake); w = ctx["width"]
    detail = select_rule(ws, "guard-tripped", "빌드 실패 반복 차단 가드"); wait_visible(page, "process-detail-title")
    def requests():
        return [r for r in fake.requests if r["method"] == "GET" and r["path"].startswith("/api/cards/")]
    poll(lambda: len(requests()) >= 5, "영향 카드 조회 대기")
    expected = [(CARD_IDS[0], f"#3465 {LONG_CARD_TITLE}"), (CARD_IDS[1], "#3102 결제 실패 알림 정리"),
                (CARD_IDS[2], "카드 상세 보기"), (CARD_IDS[3], "카드 상세 보기"), (CARD_IDS[4], "카드 상세 보기")]
    for cid, label in expected:
        link = detail.get_by_test_id(f"process-affected-card-{cid}")
        expect(link).to_have_text(label, timeout=10000); assert link.get_attribute("href") == f"/?card={cid}", link.get_attribute("href")
        assert link.get_attribute("title") == (label if label.startswith("#") else None), (cid, link.get_attribute("title"))
    assert len(requests()) == 5 and {unquote(r["path"].rsplit("/", 1)[-1]) for r in requests()} == set(CARD_IDS[:5]), requests()
    expect(detail.get_by_test_id("process-affected-more")).to_have_text("외 18건")
    assert detail.get_by_test_id(f"process-affected-card-{CARD_IDS[5]}").count() == 0
    grid_cols = detail.locator(".process-affected-cards").evaluate("el => getComputedStyle(el).gridTemplateColumns.split(' ').length")
    assert grid_cols == (2 if w >= 1100 else 1), grid_cols
    first_link = detail.get_by_test_id(f"process-affected-card-{CARD_IDS[0]}")
    style = first_link.evaluate("""a => { const s=getComputedStyle(a); const r=a.getBoundingClientRect(); return {overflow:s.overflow,textOverflow:s.textOverflow,whiteSpace:s.whiteSpace,scrollWidth:a.scrollWidth,clientWidth:a.clientWidth,height:r.height}; }""")
    assert style["overflow"] == "hidden" and style["textOverflow"] == "ellipsis" and style["whiteSpace"] == "nowrap", style
    assert style["scrollWidth"] > style["clientWidth"] and abs(style["height"] - 22) <= 0.6, style
    lis = detail.locator(".process-affected-cards > li")
    heights = lis.evaluate_all("els => els.map(el => el.getBoundingClientRect().height)")
    assert len(heights) == 6 and max(heights) - min(heights) <= 1.0 and max(heights) <= 23, heights
    dtext = detail.inner_text(); assert not re.search(r"#[0-9a-f]{8}", dtext) and "카드 정보를 불러오는 중" not in dtext, dtext
    detail.scroll_into_view_if_needed(); page.wait_for_timeout(120)
    shot(page, ctx, "affected-cards")
    detail.locator(".process-affected-cards").screenshot(path=str(ctx["out"] / f"affected-cards-list-{w}-{ctx['theme']}.png"), animations="disabled")
    select_rule(ws, "auto-needs", "카드 마감 승인 검토")
    detail = select_rule(ws, "guard-tripped", "빌드 실패 반복 차단 가드")
    expect(detail.get_by_test_id(f"process-affected-card-{CARD_IDS[0]}")).to_have_text(f"#3465 {LONG_CARD_TITLE}")
    assert len(requests()) == 5, requests()
    assert_common(page, ws)
def event_repeat(page, ctx):
    fake = ProcessControlFake(); ws = open_process(page, ctx, fake); w = ctx["width"]
    facade = ws.get_by_test_id("process-facade")
    expect(ws.get_by_test_id("process-facade-row-job-event")).to_contain_text("node-a가 붙으면 · 1회", timeout=10000)
    expect(ws.get_by_test_id("process-facade-row-job-event-always")).to_contain_text("node-b가 붙으면 · 매번", timeout=10000)
    assert count_req(fake, "GET", "/api/recurring-jobs") == 1
    for token in ["예약 반복", "매일 09:00", "정상"]: assert token in row_text(ws, "job-morning"), (token, row_text(ws, "job-morning"))
    weekly = row_text(ws, "job-weekly"); assert "한 번 실행" in weekly and f"1회 · {once_time(page, '2026-12-31T09:00:00Z')}" in weekly, weekly
    for token in ["이벤트", "node-a가 붙으면 · 1회", "정상", f"최근 실행 {fmt_date(page, '2026-12-29T22:10:00Z')}"]: assert token in row_text(ws, "job-event"), token
    for token in ["이벤트", "node-b가 붙으면 · 매번", "정상", f"최근 실행 {fmt_date(page, '2026-12-30T08:10:00Z')}"]: assert token in row_text(ws, "job-event-always"), token
    ftext = facade.inner_text()
    for raw in ["0 9 * * *", "(Asia/Seoul)", "node_connected", "event_trigger", "repeat", "job-event", "job-morning"]: assert raw not in ftext, raw
    assert_switches_right(ws)
    facade.scroll_into_view_if_needed(); page.wait_for_timeout(120)
    shot(page, ctx, "event-repeat")
    facade.screenshot(path=str(ctx["out"] / f"event-repeat-facade-{w}-{ctx['theme']}.png"), animations="disabled")
    fake.fail_recurring_jobs = True
    page.reload(wait_until="domcontentloaded"); view = page.get_by_test_id("process-control-view")
    expect(view).to_be_visible(timeout=45000); assert_skin(page, ctx)
    expect(view.get_by_test_id("process-facade-row-job-event")).to_be_visible(timeout=20000)
    expect(view.get_by_test_id("process-facade-row-job-event-always")).to_be_visible(timeout=10000)
    assert view.get_by_test_id("process-facade-error").count() == 0
    event = row_text(view, "job-event"); always = row_text(view, "job-event-always")
    assert "node-a가 붙으면" in event and "1회" not in event, event
    assert "node-b가 붙으면" in always and "매번" not in always, always
    assert "node_connected" not in view.get_by_test_id("process-facade").inner_text()
    assert_switches_right(view)
    view.get_by_test_id("process-facade").scroll_into_view_if_needed(); page.wait_for_timeout(120)
    shot(page, ctx, "event-repeat-fallback")
    assert_common(page, view)
def setup_recovery(page, ctx):
    fake = ProcessControlFake(); ws = open_process(page, ctx, fake); w = ctx["width"]
    detail = select_rule(ws, "guard-setup", "게시 전 에이전트 바인딩")
    wait_visible(page, "process-detail-title"); wait_visible(page, "process-health-guidance")
    assert detail.get_attribute("data-health") == "setup_required" and detail_badges(detail) == ["가드", "설정 필요"]
    expect(detail.get_by_test_id("process-health-guidance")).to_have_text("설정에서 규칙 설정을 보완한 뒤 아래에서 정상 상태로 되돌려 주세요.")
    assert detail.locator(".process-recovery-row").count() == 3 and detail.get_by_test_id("process-replay-open").count() == 0
    reset_open = detail.get_by_test_id("process-reset-open"); expect(reset_open).to_be_enabled(); expect(reset_open).to_have_text("정상으로 되돌리기")
    expect(detail).to_contain_text("설정 보완 후 정상으로 되돌리기")
    expect(detail).to_contain_text("설정에서 규칙 설정을 보완한 뒤 정상 상태로 되돌리고 연속 실패 횟수를 초기화합니다.")
    assert detail.get_by_test_id("process-pas").is_visible() and fake.find_rule("guard-setup")["healthState"] == "setup_required"
    assert not any(r["method"] == "POST" and r["path"].endswith("/state") for r in fake.requests)
    detail.locator(".process-recovery").scroll_into_view_if_needed(); page.wait_for_timeout(120)
    shot(page, ctx, "setup-recovery-before")
    reset_open.click(); confirm = detail.get_by_test_id("process-reset-confirm"); expect(confirm).to_be_visible()
    assert confirm.get_attribute("role") == "group" and confirm.get_attribute("aria-label") == "설정 보완 후 정상으로 되돌리기"
    expect(confirm.locator(".automation-confirm-desc")).to_have_text("설정에서 규칙 설정을 보완한 뒤 정상 상태로 되돌릴까요? 이전 실패 실행 기록은 참고용으로 남습니다.")
    expect(confirm.get_by_test_id("process-reset-confirm-ok")).to_have_text("정상으로 되돌리기")
    wait_focus(page, "document.activeElement?.getAttribute('data-testid') === 'process-reset-confirm-ok'")
    assert confirm.evaluate("el => !!el.closest('.process-recovery')")
    shot(page, ctx, "setup-recovery-confirm")
    ws.get_by_test_id("process-reset-confirm-ok").click()
    page.wait_for_function("() => document.querySelector('[data-testid=process-detail]')?.getAttribute('data-health') === 'healthy'", timeout=15000)
    detail = ws.get_by_test_id("process-detail")
    posts = [r for r in fake.requests if r["method"] == "POST" and r["path"] == "/api/settings/automation/rules/guard-setup/state"]
    assert len(posts) == 1 and posts[0]["body"] == {"expectedVersion": 0, "resetHealth": True}, posts
    assert fake.find_rule("guard-setup")["healthState"] == "healthy"
    expect(detail.get_by_test_id("process-health-guidance")).to_have_text("추가 조치가 필요하지 않습니다.")
    assert detail_badges(detail) == ["가드", "정상"] and detail.get_by_test_id("process-reset-open").count() == 0 and detail.locator(".process-recovery-row").count() == 1
    wait_focus(page, "document.activeElement?.getAttribute('data-testid') === 'process-detail-title'")
    detail.locator(".process-recovery").scroll_into_view_if_needed(); page.wait_for_timeout(100)
    shot(page, ctx, "setup-recovery-after")
    ws.get_by_test_id("process-facade").scroll_into_view_if_needed(); page.wait_for_timeout(120)
    assert_common(page, ws)
CONSOLE_ALLOW = ({"rule": "console-error", "selector": "console", "why": "실패·거부 장면을 만들려고 일부러 돌려준 503·403·404·409 응답의 브라우저 자원 오류"},)
def scenario(probe):
    probe.use_button_shape("square"); process, base = start_vite(); atexit.register(lambda: (process.terminate(), process.wait(timeout=20)))
    probe.base_url = probe.base_url or base; probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce", service_workers="block")
    def S(name, fn, widths, themes=("dark", "light"), allow=()): probe.state(name, fn, widths=widths, themes=list(themes), allow=allow, reuse_key=None, timeout_sec=90)
    S("flow-detail", flow_detail, [1440, 1280, 1024, 390], allow=CONSOLE_ALLOW)
    S("kill-switch", kill_switch, [1440, 1280, 1024, 390], ("light",))
    S("empty-state", empty_state, [1440, 1280, 1024, 390], ("light",))
    S("scroll", scroll_state, [1440, 1280, 1024, 390], ("dark",))
    S("resize", resize, [1440], ("dark",)); S("tab-flow", tab_flow, [1440], ("dark",), CONSOLE_ALLOW); S("config-refresh", config_refresh, [1440], ("dark",))
    S("facade-error", facade_error, [1440, 390], ("dark",), CONSOLE_ALLOW)
    S("narrow-click", narrow_click, [390], ("light",)); S("recovery-align", recovery_align, [390, 768], ("light",), CONSOLE_ALLOW)
    S("drag-select", drag_select, [1440], ("dark",), CONSOLE_ALLOW); S("facade-toggle", facade_toggle, [1440, 390], ("dark",), CONSOLE_ALLOW)
    S("scope-folder", scope_folder, [1440, 390], ("dark",), CONSOLE_ALLOW); S("recovery-done", recovery_done, [1440, 390], ("dark",), CONSOLE_ALLOW)
    S("error-retry", error_retry, [1440, 390], ("dark",), CONSOLE_ALLOW); S("forbidden", forbidden, [1440, 390], ("light",), CONSOLE_ALLOW)
    S("loading", loading, [1440, 390], ("dark",))
    S("rule-button-fit", rule_button_fit, [390, 700, 768], ("light",))
    S("affected-cards", affected_cards, [1440, 390], ("dark",), CONSOLE_ALLOW)
    S("event-repeat", event_repeat, [1440, 390], ("dark",), CONSOLE_ALLOW)
    S("setup-recovery", setup_recovery, [1440, 390], ("dark",))
