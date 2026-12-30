"""카드 #3465 프로세스 관제 화면 시각 검수: 흐름도, 장애 복구, 비상 정지, 폴더 범위."""
from __future__ import annotations
import atexit, json, re, sys
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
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
STAGES = [
    {"id": "intake", "label": "접수", "lane": "guard", "description": "새 요청과 실패 카드를 접수해 중복을 거릅니다.", "gateNote": "중복 접수 차단", "order": 0},
    {"id": "verify", "label": "검증", "lane": "guard", "description": "접수한 카드의 빌드와 검증 상태를 확인합니다.", "gateNote": None, "order": 1},
    {"id": "triage", "label": "분류와 연결", "lane": "automation", "description": "실패 원인을 분류하고 담당 카드를 연결합니다.", "gateNote": None, "order": 2},
    {"id": "followup", "label": "후속 알림", "lane": "automation", "description": "처리 결과를 정리해 담당자에게 알립니다.", "gateNote": "하루 최대 10회 실행", "order": 3}]
OPS_STAGES = [{"id": "ops-intake", "label": "접수", "lane": "guard", "description": "운영 폴더로 들어온 요청을 접수합니다.", "gateNote": "중복 접수 차단", "order": 0}]
TRIPPED_ERROR = "빌드 실패가 연속 5회 이어져 회로가 차단되었습니다. 노드 연결과 빌드 환경을 확인해 주세요."
DEGRADED_ERROR = "에이전트 응답 시간이 초과되었습니다. 노드 연결 상태와 모델 한도를 확인해 주세요."
TRIPPED = dict(healthState="tripped", consecutiveFailures=5, lastError=TRIPPED_ERROR, lastErrorAt="2026-12-30T08:44:58Z",
               trippedAt="2026-12-30T08:45:10Z", lastFailedRunId="run-8f3a21", pendingProposalCount=2, affectedCards=["card-3465-a", "card-3465-b"])
DEGRADED = dict(healthState="degraded", consecutiveFailures=2, lastError=DEGRADED_ERROR, lastErrorAt="2026-12-30T08:40:00Z", lastFailedRunId="run-5b7c92", pendingProposalCount=1, affectedCards=["card-3465-c"])
def make_rule(rule_id, name, plane, stage, **kw):
    rule = {"ruleId": rule_id, "name": name, "plane": plane, "enabled": True, "healthState": "healthy", "consecutiveFailures": 0, "lastError": None,
            "lastErrorAt": None, "lastFailedRunId": None, "trippedAt": None, "processStage": stage, "protectedUnderKillSwitch": False,
            "pausedUnderKillSwitch": False, "pendingProposalCount": 0, "affectedCards": []}
    rule.update(kw); return rule
def normal_rules():
    return [make_rule("guard-intake", "접수 중복 차단 가드", "guard", "intake"), make_rule("guard-tripped", "빌드 실패 반복 차단", "guard", "verify", **TRIPPED),
            make_rule("auto-triage", "실패 카드 분류와 담당 연결", "automation", "triage", **DEGRADED), make_rule("auto-report", "검토 결과 알림", "automation", "triage"),
            make_rule("auto-orphan", "주말 정리 알림", "automation", None)]
def kill_rules():
    return [make_rule("guard-intake", "접수 중복 차단 가드", "guard", "intake", protectedUnderKillSwitch=True),
            make_rule("guard-tripped", "빌드 실패 반복 차단", "guard", "verify", **TRIPPED, protectedUnderKillSwitch=True),
            make_rule("guard-off", "수동 검증 가드", "guard", "verify", enabled=False, protectedUnderKillSwitch=True),
            make_rule("auto-triage", "실패 카드 분류와 담당 연결", "automation", "triage", **DEGRADED, pausedUnderKillSwitch=True),
            make_rule("auto-off", "오래된 알림 규칙", "automation", "triage", enabled=False, pausedUnderKillSwitch=True),
            make_rule("auto-orphan", "주말 정리 알림", "automation", None, enabled=False, pausedUnderKillSwitch=True)]
def make_job(job_id, title, kind, summary, *, enabled=True, health="healthy", last_run=None, last_error=None, version=1, folder_id=None):
    return {"jobId": job_id, "title": title, "folderId": folder_id, "scheduleKind": kind, "scheduleSummary": summary, "enabled": enabled,
            "healthState": health, "lastRunAt": last_run, "lastError": last_error, "ownerEmail": "qa@example.test", "version": version,
            "pausedByKillSwitch": False, "source": "recurring_jobs"}
def default_jobs():
    return [make_job("job-morning", "아침 카드 정리", "cron", "매일 09:00", last_run="2026-12-30T09:00:00Z", version=3),
            make_job("job-weekly", "주간 회고 보고", "once", "2026-12-31 18:00 한 번", enabled=False, health="error", last_error="노드 연결이 끊겨 실행하지 못했습니다."),
            make_job("job-event", "카드 완료 후 정리", "event", "카드 완료 이벤트", last_run="2026-12-29T22:10:00Z", version=5),
            make_job("job-ops", "운영 폴더 아침 정리", "cron", "평일 08:30", last_run="2026-12-30T08:30:00Z", version=2, folder_id=FOLDER_OPS)]
def clear_health(rule):
    rule.update(healthState="healthy", consecutiveFailures=0, lastError=None, lastErrorAt=None, lastFailedRunId=None, trippedAt=None)
def build_view(folder_id, stage_specs, rules, kill_active):
    stage_by_id = {spec["id"]: {**spec, "rules": []} for spec in stage_specs}; unassigned = []
    for rule in rules:
        target = stage_by_id.get(rule["processStage"]) if rule["processStage"] else None
        (target["rules"] if target is not None else unassigned).append(rule)
    stages = []
    for spec in stage_specs:
        entry = stage_by_id[spec["id"]]; states = [rule["healthState"] for rule in entry["rules"]]
        health = "empty" if not states else ("unhealthy" if any(state != "healthy" for state in states) else "healthy")
        stages.append({**spec, "health": health, "rules": entry["rules"]})
    healthy = sum(1 for rule in rules if rule["healthState"] == "healthy"); cards = {card for rule in rules for card in rule["affectedCards"]}
    summary = {"totalRules": len(rules), "guardRules": sum(1 for r in rules if r["plane"] == "guard"), "automationRules": sum(1 for r in rules if r["plane"] == "automation"),
               "healthyRules": healthy, "unhealthyRules": len(rules) - healthy, "trippedRules": sum(1 for r in rules if r["healthState"] == "tripped"),
               "pendingProposals": sum(r["pendingProposalCount"] for r in rules), "affectedCardCount": len(cards)}
    kill = {"global": kill_active, "folderStopped": False, "active": kill_active,
            "guardProtectedCount": sum(1 for r in rules if r["enabled"] and r["plane"] == "guard") if kill_active else 0,
            "automationPausedCount": sum(1 for r in rules if r["enabled"] and r["plane"] == "automation") if kill_active else 0}
    return {"folderId": folder_id, "generatedAt": NOW, "killSwitch": kill, "summary": summary, "stages": stages, "unassignedRules": unassigned}
class ProcessControlFake(Fake):
    def __init__(self, *, kill=False, forbidden=False, admin=True, hold_view=False, fail_view=0, fail_facade=0):
        super().__init__(admin=admin, user_prefs={"wallpaper": {"mode": "bokeh"}, "uploaded": False})
        self.kill_active = kill; self.forbidden = forbidden; self.hold_view = hold_view; self.fail_view = fail_view; self.fail_facade = fail_facade
        self.global_rules = kill_rules() if kill else normal_rules()
        self.folder_rules = {FOLDER_OPS: [make_rule("folder-guard", "운영 폴더 접수 가드", "guard", "ops-intake")], FOLDER_EMPTY: []}
        self.rule_versions = {rule["ruleId"]: 0 for rule in self.all_rules()}
        self.rule_versions.update({"guard-tripped": 9, "auto-triage": 4, "folder-guard": 2})
        self.jobs = {job["jobId"]: job for job in default_jobs()}; self.requests = []; self.held_view = []; self.fail_toggle = False
    def all_rules(self):
        yield from self.global_rules
        for rules in self.folder_rules.values(): yield from rules
    def find_rule(self, rule_id):
        return next((rule for rule in self.all_rules() if rule["ruleId"] == rule_id), None)
    def view_payload(self, folder_id):
        if folder_id == FOLDER_OPS: return build_view(FOLDER_OPS, OPS_STAGES, self.folder_rules[FOLDER_OPS], False)
        if folder_id == FOLDER_EMPTY: return build_view(FOLDER_EMPTY, [], self.folder_rules[FOLDER_EMPTY], False)
        return build_view(None, STAGES, self.global_rules, self.kill_active)
    def item_view(self, job): return {**job, "pausedByKillSwitch": self.kill_active and job["enabled"]}
    def facade_items(self, folder_id):
        if folder_id == FOLDER_OPS: return [self.item_view(self.jobs["job-ops"])]
        if folder_id == FOLDER_EMPTY: return []
        return [self.item_view(self.jobs[job_id]) for job_id in ("job-morning", "job-weekly", "job-event")]
    def handle(self, route):
        request = route.request; url = urlsplit(request.url); path = url.path; method = request.method; query = parse_qs(url.query)
        if path == "/api/ui-events/config" and method == "GET":
            return route.fulfill(json={"enabled": False})
        if path == "/api/admin/multi-user" and method == "GET":
            return route.fulfill(json={"enabled": False})
        if path == "/api/folders" and method == "GET":
            self.requests.append({"method": method, "path": path, "query": query, "body": None}); return route.fulfill(json=FOLDERS)
        if path.startswith("/api/settings/automation"):
            body = request.post_data_json if request.post_data else None
            self.requests.append({"method": method, "path": path, "query": query, "body": body}); return self.automation(route, method, path, query, body)
        return super().handle(route)
    def automation(self, route, method, path, query, body):
        tail = path[len("/api/settings/automation"):]
        if tail == "/process-view" and method == "GET":
            if self.hold_view: self.held_view.append(route); return
            if self.forbidden: return route.fulfill(status=403, json={"detail": "이 작업을 할 권한이 없습니다."})
            if self.fail_view: self.fail_view -= 1; return route.fulfill(status=503, json={"detail": "일시적으로 현황을 읽지 못했습니다."})
            return route.fulfill(json=self.view_payload(query.get("folderId", [None])[0]))
        if tail == "/recurring-facade" and method == "GET":
            if self.forbidden: return route.fulfill(status=403, json={"detail": "이 작업을 할 권한이 없습니다."})
            if self.fail_facade: self.fail_facade -= 1; return route.fulfill(status=503, json={"detail": "정기 작업 목록을 읽지 못했습니다."})
            return route.fulfill(json={"items": self.facade_items(query.get("folderId", [None])[0])})
        if tail == "/catalog" and method == "GET": return route.fulfill(json=CATALOG)
        if tail == "/kill-switch" and method == "GET": return route.fulfill(json={"version": 1, "global": self.kill_active, "folders": [], "folderEntries": {}})
        if tail == "/rules/validate" and method == "POST": return route.fulfill(json={"valid": True, "errors": []})
        if tail == "/rules" and method == "GET": return route.fulfill(json={"rules": []})
        if tail.startswith("/recurring-facade/") and tail.endswith("/enabled") and method == "PUT": return self.toggle(route, tail, body)
        if tail.startswith("/runs/") and tail.endswith("/replay") and method == "POST":
            if not isinstance(body, dict) or body: return route.fulfill(status=422, json={"detail": "요청 형식이 올바르지 않습니다."})
            run_id = tail.split("/")[2]; rule = next((r for r in self.all_rules() if r["lastFailedRunId"] == run_id), None)
            if rule is None: return route.fulfill(status=404, json={"detail": "실행을 찾지 못했습니다."})
            clear_health(rule); return route.fulfill(status=202, json={"runId": f"run-replay-{run_id.split('-')[-1]}", "replayOfRunId": run_id})
        parts = tail.split("/")
        if len(parts) >= 3 and parts[1] == "rules":
            rule_id = parts[2]; rest = parts[3:]; rule = self.find_rule(rule_id)
            if rule is None: return route.fulfill(status=404, json={"detail": "규칙을 찾지 못했습니다."})
            if method == "GET" and not rest: return route.fulfill(json={"rule": {**rule, "version": self.rule_versions.get(rule_id, 0)}})
            if method == "POST" and rest == ["state"]:
                payload = body if isinstance(body, dict) else {}; version = payload.get("expectedVersion")
                if set(payload) != {"expectedVersion", "resetHealth"} or payload.get("resetHealth") is not True or not isinstance(version, int) or isinstance(version, bool):
                    return route.fulfill(status=422, json={"detail": "요청 형식이 올바르지 않습니다."})
                if version != self.rule_versions.get(rule_id, 0): return route.fulfill(status=409, json={"detail": "다른 곳에서 먼저 바뀌었습니다."})
                clear_health(rule); self.rule_versions[rule_id] = version + 1
                return route.fulfill(json={"rule": {**rule, "version": self.rule_versions[rule_id]}})
        return route.fulfill(status=404, json={"detail": f"알 수 없는 경로 {method} {path}"})
    def toggle(self, route, tail, body):
        job_id = tail.split("/")[2]; job = self.jobs.get(job_id); payload = body if isinstance(body, dict) else {}; version = payload.get("expectedVersion")
        valid = (set(payload) <= {"ownerEmail", "reason", "expectedVersion", "enabled"} and isinstance(payload.get("enabled"), bool)
                 and isinstance(version, int) and not isinstance(version, bool))
        if not valid: return route.fulfill(status=422, json={"detail": "요청 형식이 올바르지 않습니다."})
        if job is None: return route.fulfill(status=404, json={"detail": "정기 작업을 찾지 못했습니다."})
        if self.fail_toggle or version != job["version"]:
            self.fail_toggle = False; return route.fulfill(status=409, json={"detail": "다른 곳에서 먼저 바뀌었습니다."})
        job["enabled"] = payload["enabled"]; job["version"] = version + 1
        return route.fulfill(json={"item": self.item_view(job)})
def box(loc):
    bounds = loc.bounding_box(); assert bounds is not None, f"bounding box 없음: {loc}"; return bounds
def near(a, b, msg, tol=1.5): assert abs(a - b) <= tol, f"{msg}: {a:.1f} != {b:.1f}"
def fmt_date(page, iso): return page.evaluate("iso => new Intl.DateTimeFormat('ko', {dateStyle: 'medium', timeStyle: 'short'}).format(new Date(iso))", iso)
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
RAW_ENUM = re.compile(r"(?<![A-Za-z])(guard|automation|healthy|degraded|tripped|cron|once|event|empty|unhealthy)(?![A-Za-z])")
def assert_no_raw_enum(ws):
    text = ws.inner_text(); match = RAW_ENUM.search(text); assert not match, f"원시 코드값 노출: {match.group(0)!r} in {text[:160]!r}"
    assert '{"' not in text, "원시 JSON 노출"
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
    if width == 1440:
        assert order == ["홈", "constellation-entry", "process-control-entry", "atom-dashboard-button", "config-button"], order
        constellation = box(ws.get_by_test_id("constellation-entry")); process = box(entry); assert constellation["x"] + constellation["width"] <= process["x"] + 1, (constellation, process)
    else: assert order == ["홈", "process-control-entry", "atom-dashboard-button", "config-button"], order
    brand_text = header.locator(".persistent-session-brand").text_content() or ""; assert "소울스트림" in brand_text and "프로세스 관제" in brand_text, brand_text
def rule_badges(ws, testid): return [text.strip() for text in ws.get_by_test_id(testid).locator('[data-slot="badge"]').all_inner_texts()]
def stage_badges(ws, stage_id): return [text.strip() for text in ws.get_by_test_id(f"process-stage-{stage_id}").locator('.process-stage-head [data-slot="badge"]').all_inner_texts()]
def row_text(ws, job_id): return ws.get_by_test_id(f"process-facade-row-{job_id}").inner_text()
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
def flow_detail(page, ctx):
    fake = ProcessControlFake(); ws = open_process(page, ctx, fake); assert_toolbar(ws, ctx["width"])
    expect(ws.get_by_test_id("process-summary-meta")).to_have_text("전체 규칙 5개, 가드 2개, 자동화 3개, 정상 3개, 장애 2개, 회로 차단 1개, 영향 카드 3개"); assert_no_kpi(ws)
    stage_ids = ["intake", "verify", "triage", "followup"]; boxes = [box(ws.get_by_test_id(f"process-stage-{sid}")) for sid in stage_ids]
    connectors = ws.locator(".process-flow-connector"); assert connectors.count() == 3
    if ctx["width"] == 1440:
        assert all(boxes[i]["x"] + boxes[i]["width"] <= boxes[i + 1]["x"] + 1 for i in range(3)), boxes; assert max(b["y"] for b in boxes) - min(b["y"] for b in boxes) < 2, boxes
    else:
        assert all(boxes[i]["y"] + boxes[i]["height"] <= boxes[i + 1]["y"] + 1 for i in range(3)), boxes; assert max(b["x"] for b in boxes) - min(b["x"] for b in boxes) < 2, boxes
        matrix = connectors.first.evaluate("el => { const m=getComputedStyle(el).transform.match(/matrix\\(([^)]+)\\)/); return m ? m[1].split(',').map(Number) : null; }")
        assert matrix and abs(matrix[0]) < 0.01 and abs(matrix[1]) > 0.99, matrix
    assert stage_badges(ws, "intake") == ["가드", "정상"] and stage_badges(ws, "verify") == ["가드", "장애"] and stage_badges(ws, "triage") == ["자동화", "장애"] and stage_badges(ws, "followup") == ["자동화", "규칙 없음"]
    columns = ws.evaluate("""() => { const cols=document.querySelector('.process-columns'); const tracks=getComputedStyle(cols).gridTemplateColumns.split(' ').length;
        const kids=[...cols.children].filter(e=>e.getBoundingClientRect().height>0).map(e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width};});
        return {tracks, kids}; }""")
    assert columns["tracks"] == (2 if ctx["width"] == 1440 else 1), columns
    if ctx["width"] == 1440: assert len(columns["kids"]) == 2 and abs(columns["kids"][0]["y"] - columns["kids"][1]["y"]) < 2, columns
    else: assert len(columns["kids"]) == 2 and columns["kids"][1]["y"] >= columns["kids"][0]["y"] + 100, columns
    assert ws.get_by_test_id("process-stage-intake").locator(".process-stage-gate").inner_text() == "게이트: 중복 접수 차단"
    assert ws.get_by_test_id("process-stage-followup").locator(".process-stage-gate").inner_text() == "게이트: 하루 최대 10회 실행"
    assert ws.get_by_test_id("process-stage-verify").locator(".process-stage-gate").count() == 0
    expect(ws.get_by_test_id("process-stage-followup")).to_contain_text("이 단계에 배정된 규칙이 없습니다.")
    assert ws.get_by_test_id("process-stage-triage").locator(".process-rule-button").count() == 2
    assert rule_badges(ws, "process-rule-guard-intake") == [] and rule_badges(ws, "process-rule-guard-tripped") == ["회로 차단"]
    assert rule_badges(ws, "process-rule-auto-triage") == ["저하"] and rule_badges(ws, "process-rule-auto-report") == []
    problems = ws.get_by_test_id("process-problems")
    assert [el.get_attribute("data-problem-rule-id") for el in problems.locator("[data-problem-rule-id]").all()] == ["guard-tripped", "auto-triage"]
    expect(problems).to_contain_text("빌드 실패 반복 차단"); expect(problems).to_contain_text("실패 카드 분류와 담당 연결")
    assert ws.get_by_test_id("process-unassigned").locator("[data-rule-id]").count() == 1
    expect(ws.get_by_test_id("process-detail")).to_contain_text("규칙을 선택하면 상세와 복구 방법을 볼 수 있습니다.")
    ws.get_by_test_id("process-rule-guard-tripped").click(); expect(ws.get_by_test_id("process-detail-title")).to_have_text("빌드 실패 반복 차단")
    assert ws.get_by_test_id("process-rule-guard-tripped").get_attribute("aria-pressed") == "true" and ws.get_by_test_id("process-problem-guard-tripped").get_attribute("aria-pressed") == "true"
    detail = ws.get_by_test_id("process-detail")
    assert [text.strip() for text in detail.locator(".process-detail-badges [data-slot=badge]").all_inner_texts()] == ["가드", "회로 차단"]
    expect(detail.get_by_test_id("process-detail-health")).to_have_text("회로 차단"); facts = detail.locator(".process-detail-facts").inner_text()
    for token in ["연속 실패 5회", "대기 제안 2건", "마지막 실패 실행 run-8f3a21", f"마지막 오류 {fmt_date(page, '2026-12-30T08:44:58Z')}", f"회로 차단 시각 {fmt_date(page, '2026-12-30T08:45:10Z')}"]:
        assert token in facts, (token, facts)
    expect(detail.locator(".process-error-text")).to_have_text(TRIPPED_ERROR)
    link_a = detail.get_by_test_id("process-affected-card-card-3465-a"); link_b = detail.get_by_test_id("process-affected-card-card-3465-b")
    expect(link_a).to_have_text("카드 card-3465-a 확인"); assert link_a.get_attribute("href") == "/?card=card-3465-a" and link_b.get_attribute("href") == "/?card=card-3465-b"
    for testid in ["process-reset-open", "process-replay-open", "process-edit-rule", "process-pas"]: expect(detail.get_by_test_id(testid)).to_be_visible()
    detail_text = detail.inner_text(); assert "마지막 실패 실행을 hop 0에서 다시 실행합니다." in detail_text and "회로 차단된 규칙의 건강 상태를 정상으로 되돌립니다." in detail_text
    facade = ws.get_by_test_id("process-facade"); expect(facade).to_contain_text("정기 작업")
    for token in ["예약 반복", "매일 09:00", "정상", f"최근 실행 {fmt_date(page, '2026-12-30T09:00:00Z')}"]: assert token in row_text(ws, "job-morning"), token
    for token in ["한 번 실행", "2026-12-31 18:00 한 번", "오류", "실행 기록 없음", "최근 오류: 노드 연결이 끊겨 실행하지 못했습니다."]: assert token in row_text(ws, "job-weekly"), token
    for token in ["이벤트", "카드 완료 이벤트", "정상", f"최근 실행 {fmt_date(page, '2026-12-29T22:10:00Z')}"]: assert token in row_text(ws, "job-event"), token
    assert "비상 정지로 일시 정지" not in facade.inner_text()
    for title, checked in [("아침 카드 정리 활성", "true"), ("주간 회고 보고 활성", "false"), ("카드 완료 후 정리 활성", "true")]:
        assert ws.get_by_role("switch", name=title, exact=True).get_attribute("aria-checked") == checked, title
    assert_switches_right(ws); assert_no_raw_enum(ws); assert_keep_all(ws); assert_no_small_text(page, ws); assert_no_overflow(page, ws)
def reset_confirm(page, ctx):
    fake = ProcessControlFake(); ws = open_process(page, ctx, fake)
    ws.get_by_test_id("process-rule-guard-tripped").click(); expect(ws.get_by_test_id("process-detail-title")).to_have_text("빌드 실패 반복 차단")
    ws.get_by_test_id("process-reset-open").click(); confirm = ws.get_by_test_id("process-reset-confirm"); expect(confirm).to_be_visible()
    assert confirm.get_attribute("role") == "group" and confirm.get_attribute("aria-label") == "회로 차단 해제"
    expect(confirm).to_contain_text("회로 차단을 해제할까요? 연속 실패 횟수와 오류 기록이 지워집니다.")
    assert page.locator('[role="dialog"], [role="alertdialog"], [data-slot="dialog-popup"]').count() == 0, "모달 위 중첩 모달"
    assert confirm.evaluate("el => !!el.closest('[data-testid=\"process-detail\"] .process-recovery')"), "확인이 패널 밖에 있음"
    wait_focus(page, "document.activeElement?.getAttribute('data-testid') === 'process-reset-confirm-ok'")
    page.keyboard.press("Escape"); expect(confirm).to_have_count(0); wait_focus(page, "document.activeElement?.getAttribute('data-testid') === 'process-reset-open'")
    assert not any(r["method"] == "POST" and r["path"].endswith("/state") for r in fake.requests), fake.requests
    ws.get_by_test_id("process-reset-open").click(); expect(confirm).to_be_visible(); wait_focus(page, "document.activeElement?.getAttribute('data-testid') === 'process-reset-confirm-ok'")
    assert_no_raw_enum(ws); assert_keep_all(ws); assert_no_small_text(page, ws); assert_no_overflow(page, ws)
def replay_confirm(page, ctx):
    fake = ProcessControlFake(); ws = open_process(page, ctx, fake)
    ws.get_by_test_id("process-problem-auto-triage").click(); expect(ws.get_by_test_id("process-detail-title")).to_have_text("실패 카드 분류와 담당 연결")
    assert ws.get_by_test_id("process-reset-open").count() == 0, "저하 규칙에 회로 차단 해제가 보임"
    ws.get_by_test_id("process-replay-open").click(); confirm = ws.get_by_test_id("process-replay-confirm"); expect(confirm).to_be_visible()
    assert confirm.get_attribute("role") == "group" and confirm.get_attribute("aria-label") == "마지막 실패 실행 다시 실행"
    expect(confirm).to_contain_text("마지막 실패 실행을 hop 0에서 다시 실행할까요?")
    assert page.locator('[role="dialog"], [role="alertdialog"], [data-slot="dialog-popup"]').count() == 0
    assert confirm.evaluate("el => !!el.closest('[data-testid=\"process-detail\"] .process-recovery')"), "확인이 패널 밖에 있음"
    wait_focus(page, "document.activeElement?.getAttribute('data-testid') === 'process-replay-confirm-ok'")
    assert_no_raw_enum(ws); assert_keep_all(ws); assert_no_small_text(page, ws); assert_no_overflow(page, ws)
def recovery_done(page, ctx):
    fake = ProcessControlFake(); ws = open_process(page, ctx, fake)
    def views(): return [r for r in fake.requests if r["method"] == "GET" and r["path"] == "/api/settings/automation/process-view"]
    base_views = len(views())
    ws.get_by_test_id("process-rule-guard-tripped").click(); expect(ws.get_by_test_id("process-detail-title")).to_have_text("빌드 실패 반복 차단")
    ws.get_by_test_id("process-reset-open").click(); ws.get_by_test_id("process-reset-confirm-ok").click()
    expect(ws.get_by_test_id("process-detail-health")).to_have_text("정상", timeout=15000); wait_focus(page, "document.activeElement?.getAttribute('data-testid') === 'process-detail-title'")
    assert ws.get_by_test_id("process-reset-open").count() == 0 and ws.get_by_test_id("process-replay-open").count() == 0
    assert ws.get_by_test_id("process-problems").locator('[data-problem-rule-id="guard-tripped"]').count() == 0
    gets = [r for r in fake.requests if r["method"] == "GET" and r["path"] == "/api/settings/automation/rules/guard-tripped"]
    posts = [r for r in fake.requests if r["method"] == "POST" and r["path"] == "/api/settings/automation/rules/guard-tripped/state"]
    assert len(gets) == 1 and len(posts) == 1 and posts[0]["body"] == {"expectedVersion": 9, "resetHealth": True}, (gets, posts)
    assert len(views()) == base_views + 1, (base_views, len(views())); expect(ws.get_by_test_id("process-detail")).to_contain_text("기록된 오류가 없습니다.")
    assert rule_badges(ws, "process-rule-guard-tripped") == [], rule_badges(ws, "process-rule-guard-tripped")
    ws.get_by_test_id("process-problem-auto-triage").click(); expect(ws.get_by_test_id("process-detail-title")).to_have_text("실패 카드 분류와 담당 연결")
    ws.get_by_test_id("process-replay-open").click(); expect(ws.get_by_test_id("process-replay-confirm")).to_contain_text("hop 0")
    ws.get_by_test_id("process-replay-confirm-ok").click()
    expect(ws.get_by_test_id("process-replay-notice")).to_have_text("실행 run-replay-5b7c92 다시 실행을 요청했습니다.", timeout=15000)
    expect(ws.get_by_test_id("process-detail-health")).to_have_text("정상"); wait_focus(page, "document.activeElement?.getAttribute('data-testid') === 'process-detail-title'")
    replays = [r for r in fake.requests if r["method"] == "POST" and r["path"] == "/api/settings/automation/runs/run-5b7c92/replay"]
    assert len(replays) == 1 and replays[0]["body"] == {}, replays; assert len(views()) == base_views + 2, (base_views, len(views()))
    expect(ws.get_by_test_id("process-problems")).to_contain_text("장애 규칙이 없습니다.")
    expect(ws.get_by_test_id("process-summary-meta")).to_have_text("전체 규칙 5개, 가드 2개, 자동화 3개, 정상 5개, 장애 0개, 회로 차단 0개, 영향 카드 3개")
    assert stage_badges(ws, "verify") == ["가드", "정상"] and stage_badges(ws, "triage") == ["자동화", "정상"] and stage_badges(ws, "followup") == ["자동화", "규칙 없음"]
    assert ws.get_by_test_id("process-replay-open").count() == 0 and ws.get_by_test_id("process-reset-open").count() == 0
    assert rule_badges(ws, "process-rule-guard-tripped") == [] and rule_badges(ws, "process-rule-auto-triage") == []
    assert ws.get_by_test_id("process-detail").get_by_test_id("process-affected-card-card-3465-c").count() == 1
    assert_no_raw_enum(ws); assert_keep_all(ws); assert_no_small_text(page, ws); assert_no_overflow(page, ws)
def kill_switch(page, ctx):
    fake = ProcessControlFake(kill=True); ws = open_process(page, ctx, fake)
    banner = ws.get_by_test_id("process-kill-banner"); expect(banner).to_be_visible()
    for token in ["비상 정지 작동 중", "비상 정지가 켜져 있습니다", "가드 규칙 2개가 보호 중이고 자동화 규칙 1개가 일시 정지되었습니다."]: expect(banner).to_contain_text(token)
    expect(ws.get_by_test_id("process-summary-meta")).to_have_text("전체 규칙 6개, 가드 3개, 자동화 3개, 정상 4개, 장애 2개, 회로 차단 1개, 영향 카드 3개")
    assert rule_badges(ws, "process-rule-guard-intake") == ["보호 중"] and rule_badges(ws, "process-rule-guard-tripped") == ["회로 차단", "보호 중"]
    assert rule_badges(ws, "process-rule-guard-off") == ["비활성"], rule_badges(ws, "process-rule-guard-off")
    assert rule_badges(ws, "process-rule-auto-triage") == ["저하", "일시 정지"] and rule_badges(ws, "process-rule-auto-off") == ["비활성"] and rule_badges(ws, "process-unassigned-rule-auto-orphan") == ["비활성"]
    assert rule_badges(ws, "process-problem-guard-tripped") == ["회로 차단", "보호 중"] and rule_badges(ws, "process-problem-auto-triage") == ["저하", "일시 정지"]
    counts = ws.get_by_test_id("process-flow").evaluate("""root => { const out={}; for (const b of root.querySelectorAll('[data-slot=badge]')) { const t=b.textContent.trim(); out[t]=(out[t]||0)+1; } return out; }""")
    assert counts.get("보호 중") == 2 and counts.get("일시 정지") == 1 and counts.get("비활성") == 2, counts
    assert stage_badges(ws, "intake") == ["가드", "정상"] and stage_badges(ws, "verify") == ["가드", "장애"] and stage_badges(ws, "triage") == ["자동화", "장애"]
    facade = ws.get_by_test_id("process-facade")
    assert "비상 정지로 일시 정지" in row_text(ws, "job-morning") and "비상 정지로 일시 정지" in row_text(ws, "job-event")
    assert "비상 정지로 일시 정지" not in row_text(ws, "job-weekly") and "실행 기록 없음" in row_text(ws, "job-weekly") and "비상 정지로 일시 정지" in facade.inner_text()
    assert_switches_right(ws); assert_no_raw_enum(ws); assert_keep_all(ws); assert_no_small_text(page, ws); assert_no_overflow(page, ws)
def facade_toggle(page, ctx):
    fake = ProcessControlFake(); ws = open_process(page, ctx, fake); assert_switches_right(ws)
    ws.get_by_role("switch", name="아침 카드 정리 활성", exact=True).click(); wait_switch(page, "아침 카드 정리 활성", "false")
    puts = [r for r in fake.requests if r["method"] == "PUT" and r["path"] == "/api/settings/automation/recurring-facade/job-morning/enabled"]
    assert len(puts) == 1 and puts[0]["body"] == {"expectedVersion": 3, "enabled": False}, puts; assert fake.jobs["job-morning"]["version"] == 4 and fake.jobs["job-morning"]["enabled"] is False
    ws.get_by_role("switch", name="주간 회고 보고 활성", exact=True).click(); wait_switch(page, "주간 회고 보고 활성", "true")
    puts = [r for r in fake.requests if r["method"] == "PUT" and r["path"].endswith("/job-weekly/enabled")]; assert len(puts) == 1 and puts[0]["body"] == {"expectedVersion": 1, "enabled": True}, puts
    fake.fail_toggle = True; event = ws.get_by_role("switch", name="카드 완료 후 정리 활성", exact=True); event.click()
    error = ws.get_by_test_id("process-facade-error-job-event"); expect(error).to_have_text("정기 작업 상태를 바꾸지 못했습니다: 다른 곳에서 먼저 바뀌었습니다.", timeout=10000)
    assert event.get_attribute("aria-checked") == "true", event.get_attribute("aria-checked"); assert fake.jobs["job-event"]["enabled"] is True and fake.jobs["job-event"]["version"] == 5
    assert error.evaluate("el => el.closest('[data-testid=\"process-facade-row-job-event\"]') !== null")
    expect(ws.get_by_test_id("process-flow")).to_be_visible(); expect(ws.get_by_test_id("process-summary-meta")).to_be_visible(); assert_no_raw_enum(ws); assert_keep_all(ws)
def scope_folder(page, ctx):
    fake = ProcessControlFake(); ws = open_process(page, ctx, fake)
    def count(path): return sum(1 for r in fake.requests if r["method"] == "GET" and r["path"] == path)
    def gets(path): return [r for r in fake.requests if r["method"] == "GET" and r["path"] == path]
    folders_before = count("/api/folders"); views_before = count("/api/settings/automation/process-view"); facades_before = count("/api/settings/automation/recurring-facade")
    assert folders_before >= 1 and views_before >= 1 and facades_before >= 1
    ws.get_by_test_id("process-rule-guard-tripped").click(); expect(ws.get_by_test_id("process-detail-title")).to_have_text("빌드 실패 반복 차단")
    ws.get_by_role("combobox", name="범위", exact=True).click(); page.get_by_role("option", name="신규 프로젝트", exact=True).wait_for(timeout=10000)
    options = [text.strip() for text in page.get_by_role("option").all_inner_texts()]; assert options == ["전체", "운영 자동화", "신규 프로젝트"], options
    page.get_by_role("option", name="운영 자동화", exact=True).click()
    expect(ws.get_by_test_id("process-summary-meta")).to_have_text("전체 규칙 1개, 가드 1개, 자동화 0개, 정상 1개, 장애 0개, 회로 차단 0개, 영향 카드 0개", timeout=15000)
    expect(ws.get_by_test_id("process-facade-row-job-ops")).to_contain_text("평일 08:30")
    views = gets("/api/settings/automation/process-view"); facades = gets("/api/settings/automation/recurring-facade")
    assert len(views) == views_before + 1 and views[-1]["query"].get("folderId") == [FOLDER_OPS], views
    assert len(facades) == facades_before + 1 and facades[-1]["query"].get("folderId") == [FOLDER_OPS], facades
    assert count("/api/folders") == folders_before, "폴더 목록 재조회"; expect(ws.get_by_test_id("process-stage-ops-intake")).to_be_visible(); assert ws.get_by_test_id("process-stage-intake").count() == 0
    expect(ws.get_by_test_id("process-detail")).to_contain_text("규칙을 선택하면 상세와 복구 방법을 볼 수 있습니다."); assert rule_badges(ws, "process-rule-folder-guard") == []
    expect(ws.get_by_test_id("process-problems")).to_contain_text("장애 규칙이 없습니다."); expect(ws.get_by_test_id("process-unassigned")).to_contain_text("단계 미배정 규칙이 없습니다.")
    expect(ws.get_by_test_id("process-facade-row-job-ops")).to_contain_text("운영 폴더 아침 정리")
    assert ws.get_by_test_id("process-facade-row-job-morning").count() == 0
    ws.get_by_test_id("process-rule-folder-guard").click(); expect(ws.get_by_test_id("process-detail-title")).to_have_text("운영 폴더 접수 가드")
    await_dialog(page, ws.get_by_test_id("process-edit-rule")); assert ws.get_by_test_id("process-detail-title").inner_text() == "운영 폴더 접수 가드"
    assert_no_raw_enum(ws); assert_keep_all(ws); assert_no_small_text(page, ws); assert_no_overflow(page, ws)
def empty_state(page, ctx):
    fake = ProcessControlFake(); ws = open_process(page, ctx, fake); choose_scope(page, ws, "신규 프로젝트")
    expect(ws.get_by_test_id("process-summary-meta")).to_have_text("전체 규칙 0개, 가드 0개, 자동화 0개, 정상 0개, 장애 0개, 회로 차단 0개, 영향 카드 0개", timeout=15000)
    empty = ws.get_by_test_id("process-empty"); expect(empty).to_be_visible(); expect(empty).to_contain_text("표시할 규칙이 없습니다")
    expect(empty).to_contain_text("이 범위에 자동화 규칙이나 가드 규칙이 없습니다. 설정에서 규칙을 만들 수 있습니다.")
    for testid in ["process-flow", "process-problems", "process-unassigned", "process-detail"]: assert ws.get_by_test_id(testid).count() == 0, testid
    expect(ws.get_by_test_id("process-facade")).to_contain_text("이 범위에 정기 작업이 없습니다.")
    views = [r for r in fake.requests if r["method"] == "GET" and r["path"] == "/api/settings/automation/process-view"]; assert views[-1]["query"].get("folderId") == [FOLDER_EMPTY], views
    await_dialog(page, ws.get_by_test_id("process-empty-settings")); assert_no_raw_enum(ws); assert_keep_all(ws); assert_no_small_text(page, ws); assert_no_overflow(page, ws)
def error_retry(page, ctx):
    fake = ProcessControlFake(fail_view=2); prepare(page, ctx, fake)
    page.goto(f"{ctx['base_url']}/process", wait_until="domcontentloaded")
    ws = page.get_by_test_id("process-control-view"); expect(ws).to_be_visible(timeout=45000); assert_skin(page, ctx)
    error = ws.get_by_test_id("process-error"); expect(error).to_be_visible(timeout=20000); assert error.get_attribute("role") == "alert"
    expect(error).to_contain_text("프로세스 현황을 불러오지 못했습니다"); expect(error).to_contain_text("일시적으로 현황을 읽지 못했습니다.")
    for testid in ["process-summary-meta", "process-flow", "process-facade"]: assert ws.get_by_test_id(testid).count() == 0, testid
    def views(): return sum(1 for r in fake.requests if r["method"] == "GET" and r["path"] == "/api/settings/automation/process-view")
    assert views() == 2, views(); ws.get_by_test_id("process-retry").click()
    expect(ws.get_by_test_id("process-summary-meta")).to_be_visible(timeout=15000); expect(ws.get_by_test_id("process-flow")).to_be_visible(); assert views() == 3, views()
    fake.fail_view = 2; page.reload(wait_until="domcontentloaded"); expect(page.get_by_test_id("process-error")).to_be_visible(timeout=20000)
    assert ws.get_by_test_id("process-summary-meta").count() == 0 and views() == 5, views()
    assert_no_raw_enum(ws); assert_keep_all(ws); assert_no_small_text(page, ws); assert_no_overflow(page, ws)
def forbidden(page, ctx):
    fake = ProcessControlFake(forbidden=True, admin=False); ws = open_process(page, ctx, fake, wait_testid="process-forbidden")
    panel = ws.get_by_test_id("process-forbidden"); expect(panel).to_be_visible(); assert panel.get_attribute("role") == "alert"
    expect(panel).to_contain_text("접근 권한이 없습니다"); expect(panel).to_contain_text("프로세스 관제는 관리자만 볼 수 있습니다."); expect(ws.get_by_test_id("process-back-home")).to_have_text("홈으로 돌아가기")
    for testid in ["process-summary-meta", "process-flow", "process-facade", "process-facade-row-job-morning"]: assert ws.get_by_test_id(testid).count() == 0, testid
    assert_toolbar(ws, ctx["width"]); assert_no_raw_enum(ws); assert_keep_all(ws); assert_no_small_text(page, ws); assert_no_overflow(page, ws)
def loading(page, ctx):
    fake = ProcessControlFake(hold_view=True); ws = open_process(page, ctx, fake, wait_testid="process-loading")
    panel = ws.get_by_test_id("process-loading"); expect(panel).to_be_visible()
    assert panel.get_attribute("role") == "status" and panel.get_attribute("aria-busy") == "true" and panel.get_attribute("aria-label") == "프로세스 현황을 불러오는 중입니다."
    expect(panel).to_contain_text("프로세스 현황을 불러오는 중입니다."); assert ws.get_by_test_id("process-loading-flow").locator(".process-loading-stage").count() == 3
    expect(ws.get_by_test_id("process-loading-detail")).to_be_visible()
    for testid in ["process-summary-meta", "process-flow", "process-error", "process-empty"]: assert ws.get_by_test_id(testid).count() == 0, testid
    assert_no_small_text(page, ws); assert_no_overflow(page, ws)
CONSOLE_ALLOW = ({"rule": "console-error", "selector": "console", "why": "실패·거부 장면을 만들려고 일부러 돌려준 503·403·409 응답의 브라우저 자원 오류"},)
def scenario(probe):
    probe.use_button_shape("square"); process, base = start_vite(); atexit.register(lambda: (process.terminate(), process.wait(timeout=20)))
    probe.base_url = probe.base_url or base; probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce", service_workers="block")
    def S(name, fn, widths, themes=("dark", "light"), allow=()): probe.state(name, fn, widths=widths, themes=list(themes), allow=allow, reuse_key=None, timeout_sec=60)
    S("flow-detail", flow_detail, [1440, 390]); S("reset-confirm", reset_confirm, [1440, 390]); S("replay-confirm", replay_confirm, [1440, 390], ("dark",))
    S("recovery-done", recovery_done, [1440, 390]); S("kill-switch", kill_switch, [1440, 390]); S("facade-toggle", facade_toggle, [1440, 390], ("dark",), CONSOLE_ALLOW)
    S("scope-folder", scope_folder, [1440, 390]); S("empty-state", empty_state, [1440, 390]); S("error-retry", error_retry, [1440, 390], ("dark", "light"), CONSOLE_ALLOW)
    S("forbidden", forbidden, [1440, 390], ("dark", "light"), CONSOLE_ALLOW); S("loading", loading, [1440, 390], ("dark",))
