#!/usr/bin/env python3
"""카드 #2571 Constellation 궤도 띠와 세션 계층 프로브.
screen_probe 시나리오로 실행한다.
    python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
        unified-dashboard/scripts/visual-check/card2571_orbits_probe.py \
        --out <out> \
        --widths 1440,1280,1024 --themes dark
종료 코드: 0 통과, 1 미달, 2 측정 무효.
"""
from __future__ import annotations
import atexit
import json
import sys
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(ROOT / "scripts" / "visual-check"))
from playwright.sync_api import expect
import card2120_desk_fixtures as F
import card2571_index_probe as I
import card2571_lens_probe as L
import card2571_perf_page as P
SPAN = 1.4
OWNER_ROLE = "이끄는 별"
PLANET_ROLE = "행성"
MOON_ROLE = "위성"
BLOCK_ROLE = "막힘"
BLOCKED_COUNT = 2
FULL_NAME = "사슬 F 세션"
ALLOW = [
    {"rule": "pill-shape", "selector": ".ci-left-toggle",
     "why": "대상 밖 기존 결함: origin/main의 unified-dashboard/client/constellation/index/constellation-index-skin.css:27에서 목록 접기를 포함한 index 하위 요소에 border-radius: 0 !important를 적용한다."},
    {"rule": "pill-shape", "selector": ".constellation-hud .lbl", "why": "HUD 이름표의 곡률 0은 기존 HUD/스킨 CSS 값이고 이 단위는 궤도 띠·세션 계층·보류 거름만 바꾼다. 대상 밖 기존 결함."},
    {"rule": "pill-shape", "selector": "[data-testid=ci-toolstrip] button", "why": "상단 도구 띠의 아이콘 단추는 공용 DashboardIconCap의 둥근 사각 스타일이다. 대상 밖 기존 결함."},
    {"rule": "pill-shape", "selector": ".v3-card-stream-chip", "why": "오른쪽 카드 상세의 상태 칩 곡률은 공용 v3-card-stream-chip 스타일이다. 대상 밖 기존 결함."},
    {"rule": "pill-shape", "selector": "[data-testid=ci-inspector] button", "why": "오른쪽 카드 상세의 동작 단추는 공용 v3 버튼 스타일의 곡률이다. 대상 밖 기존 결함."},
    {"rule": "control-selectable", "selector": "[data-testid=ci-inspector] [role=button]", "why": "오른쪽 카드 상세 대화 말풍선(role=button)의 user-select auto는 공용 v3 채팅 부품 스타일이다. 대상 밖 기존 결함."},
    {"rule": "control-selectable", "selector": ".v3-run-open", "why": "왼쪽 실행 목록 행(v3-run-open) 글자의 user-select는 공용 v3 목록 부품 스타일이다. 대상 밖 기존 결함."},
]
DRAFT_NUMBERS = tuple(range(4001, 4031))
HOLD_NUMBERS = tuple(range(4101, 4104))
QUEUE_NUMBERS = tuple(range(4201, 4211)) + tuple(range(4301, 4311))
OTHER_NUMBERS = (4401, 4402, 4404, 4405)
CHAIN_NO = 4403
MANY_NO = 4502
CHAIN_ID = f"desk-{CHAIN_NO}"
MANY_ID = f"desk-{MANY_NO}"
CHAIN_A = "orbit-chain-A"
CHAIN_B, CHAIN_C, CHAIN_D, CHAIN_E, CHAIN_F = (f"orbit-chain-{name}" for name in "BCDEF")
MANY_OWNER = "orbit-many-owner"
MANY_CHILDREN = tuple(f"orbit-many-{index:02d}" for index in range(99))
ENGINE_STATE_JS = """() => {
  const e = window.__lensEngine;
  if (!e || !e.models) return null;
  return {time: e.time, selected: e.selected, selectedCardId: e.selectedCardId, pas: e.pasSelected,
    flight: e.camera.flight !== null, busy: e.camera.busy(),
    models: e.models.map(m => {
      const slot = e.slots.get(m.system.cardId);
      return {cardId: m.system.cardId, no: m.system.no ?? null, title: m.system.title, state: m.system.state,
        owner: m.system.owner ? m.system.owner.id : null, radius: slot ? slot.radius : null,
        angle: slot ? slot.angle : null, nodes: m.flat.map(n => ({id: n.id, parentId: n.session.parentId ?? null, depth: n.depth}))};
    })};
}"""
HUD_STATE_JS = """() => {
  const box = element => {
    if (!element || element.hidden) return null;
    const style = getComputedStyle(element), rect = element.getBoundingClientRect();
    if (style.display === 'none' || style.visibility === 'hidden' || rect.width < 1 || rect.height < 1) return null;
    return [rect.left, rect.top, rect.right, rect.bottom];
  };
  const starLabels = [...document.querySelectorAll('.constellation-hud .lbl[data-i]')].map(element => {
    const rect = box(element);
    return {i: Number(element.dataset.i), label: element.getAttribute('aria-label') || '', text: element.textContent.trim(), shown: rect !== null, box: rect};
  });
  const orbitLabels = [...document.querySelectorAll('.constellation-hud .lbl.orb')].map(element => {
    const rect = box(element), mark = element.querySelector('i'), head = element.querySelector('.readout > span:first-child');
    return {sid: element.dataset.sid || '', text: element.textContent.trim(), aria: element.getAttribute('aria-label') || '',
      mark: mark ? mark.textContent : '', head: head ? head.textContent : '', headScroll: head ? head.scrollWidth : 0,
      headClient: head ? head.clientWidth : 0, shown: rect !== null, box: rect};
  });
  const legend = [...document.querySelectorAll('[data-testid="ci-legend"] li')].map(item => ({
    text: item.textContent.trim(), count: item.querySelector('b') ? item.querySelector('b').textContent : ''}));
  const obstacles = {};
  for (const [index, element] of document.querySelectorAll('[data-obstacle]').entries()) {
    if (element.checkVisibility && !element.checkVisibility({visibilityProperty: true})) continue;
    const rect = element.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) continue;
    obstacles[element.className || element.getAttribute('data-testid') || `obstacle-${index}`] = [rect.left, rect.top, rect.right, rect.bottom];
  }
  return {starLabels, orbitLabels, legend, obstacles, scrollWidth: document.documentElement.scrollWidth, width: innerWidth,
    detail: Boolean(document.querySelector('[data-testid="ci-card-detail"]'))};
}"""
def invalid(message):
    print(f"측정 무효: {message}", flush=True)
    raise SystemExit(2)
def _row(session_id, name, *, card, caller=None, status="completed", hours=1.0, message=None):
    row = I.raw_session(session_id, name, card=card, caller=caller, status=status)
    row["created_at"], row["updated_at"] = L.fixed_ago(hours + 2), L.fixed_ago(hours)
    row["last_message"] = {"type": "assistant_message", "preview": message or f"{name} 마지막 작업 내용입니다",
                           "timestamp": L.fixed_ago(hours)}
    return row
def build_cards():
    cards = [F.desk_card(n, "todo", 0.5 + i * 0.01, f"초안 카드 {i + 1:02d}", "요청을 정리해 두었습니다", preset=i % 3)
             for i, n in enumerate(DRAFT_NUMBERS)]
    cards += [F.desk_card(n, "on_hold", 0.6 + i * 0.01, f"보류 카드 {i + 1:02d}", "보류해 두었습니다", preset=i % 3)
              for i, n in enumerate(HOLD_NUMBERS)]
    cards += [F.desk_card(n, "queued", 0.7 + i * 0.01, f"대기 카드 {i + 1:02d}", "앞 카드가 끝나면 시작합니다", preset=i % 3)
              for i, n in enumerate(QUEUE_NUMBERS[:10])]
    cards += [F.desk_card(n, "awaiting_verification", 0.8 + i * 0.01, f"검증 대기 카드 {i + 1:02d}", "검증을 기다립니다", preset=i % 3)
              for i, n in enumerate(QUEUE_NUMBERS[10:])]
    cards += [F.desk_card(4401, "running", 0.2, F.LONG_TITLE, "작업을 진행합니다", preset=0),
              F.desk_card(4402, "blocked", 0.3, "막힘 카드", "보고를 기다립니다", preset=1, blockedKind="no_report"),
              F.desk_card(4404, "review", 0.25, "검수 카드", "검수를 기다립니다", preset=0),
              F.desk_card(4405, "supervisor_review", 0.35, "상위 검수 카드", "검수자 검토를 기다립니다", preset=1)]
    chain = F.desk_card(CHAIN_NO, "blocked", 0.4, "사슬 카드", "사슬 세션을 확인합니다", preset=2, blockedKind="question", ask="이대로 진행할까요?")
    chain.update(assigneeKind="session", assigneeSessionId=CHAIN_A)
    many = F.desk_card(MANY_NO, "blocked", 0.16, "세션 99개 카드", "세션 99개를 확인합니다", preset=1, blockedKind="no_report")
    many.update(assigneeKind="session", assigneeSessionId=MANY_OWNER)
    return cards + [chain, many]
def build_sessions(cards):
    rows = []
    for card in cards:
        owner = card.get("assigneeSessionId")
        if card["id"] in (CHAIN_ID, MANY_ID) or not owner: continue
        rows.append(_row(owner, f"{card['title']} 담당", card=card["id"], status="running" if card["status"] == "running" else "completed",
                         hours=0.3, message=f"{card['title']} 담당 세션 메시지"))
    rows += [
        _row(CHAIN_A, "사슬 담당 세션", card=CHAIN_ID, status="running", hours=0.1, message="사슬 담당 세션 메시지"),
        _row(CHAIN_B, f"사슬 B 세션 {F.LONG_TITLE}", card=CHAIN_ID, caller=CHAIN_A, hours=0.2, message="사슬 B 세션 메시지"),
        _row(CHAIN_C, "사슬 C 세션", card=CHAIN_ID, caller=CHAIN_A, hours=0.25, message=F.LONG_NOW),
        _row(CHAIN_D, "사슬 D 세션", card=CHAIN_ID, caller=CHAIN_B, hours=0.3, message="사슬 D 세션 메시지"),
        _row(CHAIN_E, "사슬 E 세션", card=CHAIN_ID, caller=CHAIN_D, hours=0.35, message="사슬 E 세션 메시지"),
        _row(CHAIN_F, "사슬 F 세션", card=CHAIN_ID, caller="orbit-outside-parent", hours=0.4, message="사슬 F 세션 메시지"),
        _row(MANY_OWNER, "99개 담당 세션", card=MANY_ID, status="running", hours=0.05, message="99개 담당 세션 메시지"),
    ]
    return rows + [_row(s, f"세션 {i + 1:02d}", card=MANY_ID, caller=MANY_OWNER, hours=0.5 + i * 0.01, message=f"세션 {i + 1:02d} 메시지")
                   for i, s in enumerate(MANY_CHILDREN)]
class OrbitsFake(I.IndexFake):
    def __init__(self):
        super().__init__()
        self.rows = build_cards()
        self.cards = {card["id"]: card for card in self.rows}
        self.session_rows = build_sessions(self.rows)
        self.pas_sessions = [I.pas_session("orbits-pas-1", "영구 세션 1")]
    def handle(self, route):
        url = urlsplit(route.request.url)
        query = parse_qs(url.query)
        if url.path == "/api/sessions" and query.get("session_id") == ["orbits-pas-1"]:
            row = I.raw_session("orbits-pas-1", "영구 세션 1", persistent=True)
            return route.fulfill(json={"sessions": [row], "total": 1})
        return super().handle(route)
    def first_stream_body(self):
        listed = self.session_rows
        return f"event: session_list\ndata: {json.dumps({'type': 'session_list', 'sessions': listed, 'total': len(listed)})}\n\n"
    def detail(self, card):
        base = I.detail_of(card)
        rows = [row for row in self.session_rows if row["card_id"] == card["id"]]
        linked = [{"sessionId": row["agent_session_id"], "cardId": card["id"], "displayName": row["display_name"],
                   "nodeId": row["node_id"], "agentId": row["agent_id"], "agentName": row["agent_name"],
                   "modelPreset": None, "modelLabel": row["model_label"], "status": row["status"],
                   "createdAt": row["created_at"], "updatedAt": row["updated_at"],
                   "callerSessionId": row["caller_session_id"]}
                  for row in rows]
        base["sessions"], base["descendantSessions"] = linked[:20], linked[20:]
        return base
def open_app(page, ctx, fake, engine_time=0.0):
    page.clock.install(time=L.BASE_TIME)
    page.clock.pause_at(L.BASE_TIME)
    width = ctx["width"]
    page.set_viewport_size({"width": width, "height": 900})
    I.prepare_page(page, {"base_url": ctx["base_url"], "theme": ctx["theme"]}, fake, width)
    page.set_viewport_size({"width": width, "height": 900})
    page.emulate_media(color_scheme="dark", reduced_motion="no-preference")
    page.goto(f"{ctx['base_url']}/constellation", wait_until="domcontentloaded", timeout=120000)
    for _ in range(300):
        if page.evaluate(L.MOUNT_JS) and page.evaluate(L.ENGINE_JS) and page.evaluate(
                "() => Boolean(window.__lensEngine && window.__lensEngine.models && window.__lensEngine.models.length > 0)"):
            break
        page.clock.run_for(16)
    else:
        invalid("Constellation이 제 시간에 뜨지 않았다")
    page.clock.run_for(16)
    if not page.evaluate(L.WEBGL_JS): invalid("WebGL을 만들지 못했다")
    page.evaluate("() => document.fonts.ready")
    L.pause_engine(page)
    page.mouse.move(4, 4)
    page.evaluate("(t) => { const e = window.__lensEngine; e.time = t; e.dirty = true; }", engine_time)
    page.clock.run_for(600)
def finish(page):
    page.evaluate("() => { const e = window.__lensEngine; if (e && e.raf) cancelAnimationFrame(e.raf); }")
    page.clock.resume()
def engine_state(page):
    return page.evaluate(ENGINE_STATE_JS)
def hud_state(page):
    return page.evaluate(HUD_STATE_JS)
def overlaps(a, b, margin=1.0):
    return a[0] < b[2] - margin and a[2] > b[0] + margin and a[1] < b[3] - margin and a[3] > b[1] + margin
def check_hud_layout(hud, ctx):
    where = f"{ctx['name']}-{ctx['width']}-{ctx['theme']}"
    if hud["scrollWidth"] > hud["width"] + 1: raise AssertionError(f"{where}: 가로 넘침 {hud['scrollWidth']} > {hud['width']}")
    for kind, items in (("항성", hud["starLabels"]), ("궤도", hud["orbitLabels"])):
        for item in items:
            if not item["shown"] or not item["box"]: continue
            name = item.get("label") or item.get("sid")
            for obstacle, rect in hud["obstacles"].items():
                if overlaps(item["box"], rect): raise AssertionError(f"{where}: {kind} 이름표 {name}가 {obstacle}와 겹친다")
            if kind == "궤도":
                width = item["box"][2] - item["box"][0]
                if width < 104 - 0.5: raise AssertionError(f"{where}: 궤도 이름표 {item['sid']} 폭 {width:.1f} < 104")
def assert_overview(page, ctx, expected_time):
    state = engine_state(page)
    if state is None: invalid("전체 보기에서 엔진 상태를 읽지 못했다")
    if abs(state["time"] - expected_time) > 1e-6: raise AssertionError(f"{ctx['name']}: 궤도 시각 {state['time']} != {expected_time}")
    models = {model["cardId"]: model for model in state["models"]}
    def group(numbers, kind):
        found = []
        for number in numbers:
            card_id = f"desk-{number}"
            if card_id not in models: raise AssertionError(f"{ctx['name']}: {kind} 카드가 엔진 항성에 없다: {card_id}")
            found.append(models[card_id])
        return found
    draft, queue = group(DRAFT_NUMBERS, "draft"), group(QUEUE_NUMBERS, "queue")
    for number in HOLD_NUMBERS:
        if f"desk-{number}" in models: raise AssertionError(f"{ctx['name']}: 보류 카드가 엔진 항성에 있다: desk-{number}")
    for kind, items, low, high in (("draft", draft, 0.30, 0.40), ("queue", queue, 0.42, 0.52)):
        for model in items:
            if model["state"] != kind: raise AssertionError(f"{ctx['name']}: {model['cardId']} 상태가 {kind}가 아니다: {model['state']}")
            radius = model["radius"]
            if radius is None or radius < SPAN * low - 1e-6 or radius > SPAN * high + 1e-6: raise AssertionError(f"{ctx['name']}: {kind} 반지름이 띠 밖이다: {model['cardId']} {radius}")
        radii = [model["radius"] for model in items]
        if max(radii) - min(radii) < SPAN * 0.06 - 1e-6: raise AssertionError(f"{ctx['name']}: {kind} 띠 퍼짐이 부족하다: {max(radii) - min(radii)}")
    hud = hud_state(page)
    hold_numbers = {f"#{number}" for number in HOLD_NUMBERS}
    hold_titles = {f"보류 카드 {index + 1:02d}" for index in range(len(HOLD_NUMBERS))}
    for label in hud["starLabels"]:
        composite = f"{label['label']} {label['text']}"
        if any(number in composite for number in hold_numbers) or any(title in composite for title in hold_titles): raise AssertionError(f"{ctx['name']}: 보류 카드가 HUD 이름표에 있다: {composite}")
    legend = hud["legend"]
    if any("보류" in item["text"] for item in legend): raise AssertionError(f"{ctx['name']}: 범례에 보류가 있다: {legend}")
    if not any(item["text"].startswith(BLOCK_ROLE) and item["count"] == str(BLOCKED_COUNT) for item in legend): raise AssertionError(f"{ctx['name']}: 범례에 막힘 {BLOCKED_COUNT}가 없다: {legend}")
    check_hud_layout(hud, ctx)
    if ctx["name"] == "overview-0s":
        assert_hover_block(page, ctx)
    return state
def assert_hover_block(page, ctx):
    state = engine_state(page)
    label = None
    for index, model in enumerate(state["models"] if state else []):
        if model["cardId"] not in ("desk-4402", "desk-4502"): continue
        candidate = page.locator(f'.constellation-hud button.lbl[data-i="{index}"]')
        if candidate.count() and candidate.is_visible():
            label = candidate
            break
    if label is None: raise AssertionError(f"{ctx['name']}: 막힘 카드 HUD 이름표가 보이지 않는다")
    label.hover()
    page.clock.run_for(32)
    tip = page.locator(I.HOVER_TIP)
    expect(tip).to_be_visible(timeout=10000)
    chip = tip.locator(".ci-tip-chip").inner_text().strip()
    if chip != BLOCK_ROLE: raise AssertionError(f"{ctx['name']}: 마우스 올림 팁 칩이 막힘이 아니다: {chip}")
    if "보류" in tip.inner_text(): raise AssertionError(f"{ctx['name']}: 마우스 올림 팁에 보류가 있다: {tip.inner_text()[:120]}")
    page.mouse.move(4, 4)
    page.clock.run_for(32)
    expect(tip).to_have_count(0, timeout=10000)
def sync_clock(page):
    for _ in range(4):
        page.evaluate("() => { const e = window.__lensEngine; if (e) e.dirty = true; }")
        page.clock.run_for(16)
def select_card_by_hud(page, card_id, number):
    sync_clock(page)
    index = page.evaluate(
        "(id) => { const e = window.__lensEngine; return e ? e.models.findIndex(m => m.system.cardId === id) : -1; }",
        card_id,
    )
    if index < 0: invalid(f"HUD 항성 목록에 카드가 없다: {card_id}")
    button = page.locator(f'.constellation-hud button.lbl[data-i="{index}"]')
    for _ in range(90):
        if button.count() and button.is_visible():
            break
        page.clock.run_for(16)
    if not (button.count() and button.is_visible()): raise AssertionError(f"HUD 이름표 단추가 보이지 않는다: {card_id} #{number}")
    label = button.get_attribute("aria-label") or ""
    if f"#{number}" not in label: raise AssertionError(f"HUD 이름표 단추가 다른 카드다: {label} != #{number}")
    button.click()
    page.clock.run_for(16)
    for _ in range(120):
        if page.evaluate(
                "(id) => { const e = window.__lensEngine; return Boolean(e) && e.selected >= 0 && e.selectedCardId === id; }",
                card_id):
            break
        page.clock.run_for(16)
    else:
        raise AssertionError(f"HUD 이름표를 눌러도 그 카드가 골라지지 않는다: {card_id}")
    expect(page.locator(I.CARD_DETAIL)).to_be_visible(timeout=60000)
    for _ in range(12):
        page.clock.fast_forward(1000)
        if page.evaluate("() => Boolean(window.__lensEngine) && window.__lensEngine.camera.flight === null "
                         "&& !window.__lensEngine.camera.busy()"):
            break
    else:
        invalid("카드 상세 비행이 제 시간에 끝나지 않았다")
    page.clock.run_for(600)
def selected_model(state, ctx):
    if state is None or state["selected"] < 0: invalid(f"{ctx['name']}: 고른 카드가 없다")
    if state["selected"] >= len(state["models"]): raise AssertionError(f"{ctx['name']}: 고른 항성이 카드가 아니다")
    return state["models"][state["selected"]]
def assert_chain(page, ctx):
    state = engine_state(page)
    model = selected_model(state, ctx)
    if model["cardId"] != CHAIN_ID: raise AssertionError(f"{ctx['name']}: 고른 카드가 사슬 카드가 아니다: {model['cardId']}")
    if model["owner"] != CHAIN_A: raise AssertionError(f"{ctx['name']}: 사슬 카드 담당 세션이 {model['owner']}")
    nodes = {node["id"]: node for node in model["nodes"]}
    if CHAIN_A in nodes: raise AssertionError(f"{ctx['name']}: 담당 세션이 궤도 노드에 있다")
    expected = {CHAIN_B, CHAIN_C, CHAIN_D, CHAIN_E, CHAIN_F}
    if set(nodes) != expected: raise AssertionError(f"{ctx['name']}: 궤도 세션이 다르다: {sorted(nodes)}")
    parents = {session_id: nodes[session_id]["parentId"] for session_id in expected}
    expected_parents = {CHAIN_B: None, CHAIN_C: None, CHAIN_F: None, CHAIN_D: CHAIN_B, CHAIN_E: CHAIN_D}
    if parents != expected_parents: raise AssertionError(f"{ctx['name']}: 부모 관계가 다르다: {parents}")
    for session_id, depth in ((CHAIN_B, 1), (CHAIN_C, 1), (CHAIN_F, 1), (CHAIN_D, 2), (CHAIN_E, 3)):
        if nodes[session_id]["depth"] != depth: raise AssertionError(f"{ctx['name']}: {session_id} 깊이 {nodes[session_id]['depth']} != {depth}")
    hud = hud_state(page)
    labels = {label["sid"]: label for label in hud["orbitLabels"]}
    for session_id in (CHAIN_B, CHAIN_C, CHAIN_F):
        label = labels.get(session_id)
        if not label or not label["shown"]: raise AssertionError(f"{ctx['name']}: 행성 이름표가 보이지 않는다: {session_id}")
        composite = f"{label['text']} {label['aria']}"
        if label["mark"] != "" or PLANET_ROLE in label["head"]: raise AssertionError(f"{ctx['name']}: 행성 이름표 첫 줄에 보이는 행성 표식이 있다: {session_id} {label}")
        if PLANET_ROLE not in label["aria"]: raise AssertionError(f"{ctx['name']}: 행성 이름표 aria-label에 행성 문구가 없다: {session_id} {label}")
        if OWNER_ROLE in composite: raise AssertionError(f"{ctx['name']}: 행성 이름표에 담당 문구가 있다: {session_id} {composite}")
    f_label = labels.get(CHAIN_F)
    if not f_label or FULL_NAME not in f_label["head"] or f_label["headScroll"] > f_label["headClient"] + 1: raise AssertionError(f"{ctx['name']}: F 이름표 첫 줄이 말줄임 없이 끝까지 보이지 않는다: {f_label}")
    for session_id in (CHAIN_D, CHAIN_E):
        label = labels.get(session_id)
        if not label or not label["shown"]: raise AssertionError(f"{ctx['name']}: 위성 이름표가 보이지 않는다: {session_id}")
        composite = f"{label['text']} {label['aria']}"
        if label["mark"] != MOON_ROLE or MOON_ROLE not in label["aria"]: raise AssertionError(f"{ctx['name']}: 위성 이름표 역할 글자가 다르다: {session_id} {label}")
        if OWNER_ROLE in composite: raise AssertionError(f"{ctx['name']}: 위성 이름표에 담당 문구가 있다: {session_id} {composite}")
    star = next((label for label in hud["starLabels"] if label["i"] == state["selected"]), None)
    if not star or OWNER_ROLE not in star["label"]: raise AssertionError(f"{ctx['name']}: 항성 이름표에 담당 문구가 없다: {star}")
    check_hud_layout(hud, ctx)
def assert_many(page, ctx):
    state = engine_state(page)
    model = selected_model(state, ctx)
    if model["cardId"] != MANY_ID: raise AssertionError(f"{ctx['name']}: 고른 카드가 세션 99개 카드가 아니다: {model['cardId']}")
    if model["owner"] != MANY_OWNER: raise AssertionError(f"{ctx['name']}: 세션 99개 카드 담당 세션이 {model['owner']}")
    ids = [node["id"] for node in model["nodes"]]
    if len(ids) != 99: raise AssertionError(f"{ctx['name']}: 궤도 세션 수 {len(ids)} != 99")
    if MANY_OWNER in ids: raise AssertionError(f"{ctx['name']}: 담당 세션이 궤도 세션에 있다")
    if set(ids) != set(MANY_CHILDREN): raise AssertionError(f"{ctx['name']}: 궤도 세션 목록이 자식 99개와 다르다")
    hud = hud_state(page)
    orbit_ids = set(page.evaluate("window.__lensEngine.hud.orbits.map(a => a.b.dataset.sid)"))
    labels = hud["orbitLabels"]
    assert labels and all(label["shown"] and label["sid"] in orbit_ids for label in labels), labels
    if MANY_OWNER in orbit_ids: raise AssertionError(f"{ctx['name']}: 담당 세션 이름표가 있다")
    if orbit_ids != set(MANY_CHILDREN): raise AssertionError(f"{ctx['name']}: HUD 궤도 이름표 {len(orbit_ids)}개가 자식 99개와 다르다")
    check_hud_layout(hud, ctx)
def overview(seconds):
    def state(page, ctx):
        open_app(page, ctx, OrbitsFake(), engine_time=seconds)
        assert_overview(page, ctx, seconds)
        finish(page)
    return state
def chain_detail(page, ctx):
    open_app(page, ctx, OrbitsFake(), engine_time=0.0)
    select_card_by_hud(page, CHAIN_ID, CHAIN_NO)
    assert_chain(page, ctx)
    finish(page)
def many_detail(page, ctx):
    open_app(page, ctx, OrbitsFake(), engine_time=0.0)
    select_card_by_hud(page, MANY_ID, MANY_NO)
    assert_many(page, ctx)
    finish(page)
def escape_detail(page, ctx):
    open_app(page, ctx, OrbitsFake(), engine_time=0.0)
    select_card_by_hud(page, CHAIN_ID, CHAIN_NO)
    for _ in range(3):
        page.keyboard.press("Escape")
        page.clock.run_for(120)
        state = engine_state(page)
        if state is not None and state["selected"] < 0 and not state["pas"]:
            break
    else:
        raise AssertionError("Esc를 눌러도 카드 상세 선택이 풀리지 않았다")
    page.clock.fast_forward(1000)
    page.clock.fast_forward(1000)
    page.clock.run_for(600)
    state = engine_state(page)
    if state is None or state["selected"] >= 0 or state["pas"]: raise AssertionError(f"나온 뒤 선택이 남아 있다 {state}")
    finish(page)
def resize_detail(page, ctx):
    open_app(page, ctx, OrbitsFake(), engine_time=0.0)
    select_card_by_hud(page, CHAIN_ID, CHAIN_NO)
    assert_chain(page, ctx)
    page.set_viewport_size({"width": 1024, "height": 900})
    page.clock.run_for(600)
    sync_clock(page)
    page.wait_for_timeout(150)
    assert_chain(page, {**ctx, "width": 1024})
    page.set_viewport_size({"width": ctx["width"], "height": 900})
    page.clock.run_for(600)
    sync_clock(page)
    page.wait_for_timeout(150)
    assert_chain(page, ctx)
    finish(page)
def settle_camera(page):
    for _ in range(12):
        page.clock.fast_forward(1000)
        state = engine_state(page)
        if state and not state["flight"] and not state["busy"]:
            break
    page.clock.run_for(600)
    sync_clock(page)
def owner_ledger(page, ctx):
    open_app(page, ctx, OrbitsFake(), engine_time=0.0)
    I.session_row(page, CHAIN_A).click()
    page.clock.run_for(32)
    settle_camera(page)
    state = engine_state(page)
    if state is None: invalid("담당 세션 행을 누른 뒤 엔진 상태를 읽지 못했다")
    detail = page.locator(I.CARD_DETAIL)
    expect(detail).to_be_visible(timeout=60000)
    if state["selectedCardId"] != CHAIN_ID or detail.get_attribute("data-card") != CHAIN_ID: raise AssertionError(f"{ctx['name']}: 담당 세션 행을 눌러도 그 카드 항성이 골라지지 않는다: "
                             f"{state['selectedCardId']} {detail.get_attribute('data-card')}")
    if detail.get_attribute("data-initial") != CHAIN_A: raise AssertionError(f"{ctx['name']}: 오른쪽 칸이 담당 세션을 열지 않는다: {detail.get_attribute('data-initial')}")
    selected_model(state, ctx)
    finish(page)
def push_card(fake, page, card_id, status):
    for _ in range(200):
        if fake.held_stream:
            break
        page.clock.run_for(100)
        page.wait_for_timeout(20)
    if not fake.held_stream: raise AssertionError("카드 스트림 재연결이 오지 않았다")
    card = fake.cards[card_id]
    version = int(card.get("version") or 1) + 1
    patch = {**card, "status": status, "version": version}
    fake.cards[card_id] = patch
    event = {"type": "card_updated", "cardId": card_id, "folderId": card.get("folderId"), "version": version,
             "changeScopes": ["summary"], "card": patch}
    fake.held_stream.pop().fulfill(content_type="text/event-stream",
                                   body=f"event: card_updated\ndata: {json.dumps(event)}\n\n")
def wait_card(page, card_id, present):
    for _ in range(300):
        page.clock.run_for(100)
        page.wait_for_timeout(10)
        state = engine_state(page)
        if state is not None and ((card_id in [model["cardId"] for model in state["models"]]) == present):
            return True
    return False
def wait_hud_number(page, number, present):
    token = f"#{number}"
    for _ in range(200):
        page.clock.run_for(100)
        hits = [label for label in hud_state(page)["starLabels"] if token in label["label"]]
        if bool(hits) == present:
            return True
    return False
def hold_live(page, ctx):
    fake = OrbitsFake()
    fake.live_update = True
    open_app(page, ctx, fake, engine_time=0.0)
    target = f"desk-{DRAFT_NUMBERS[0]}"
    state = engine_state(page)
    if state is None or target not in [model["cardId"] for model in state["models"]]: raise AssertionError(f"{ctx['name']}: 보류 전환 전에 초안 카드가 항성에 없다: {target}")
    push_card(fake, page, target, "on_hold")
    if not wait_card(page, target, False): raise AssertionError(f"{ctx['name']}: 초안 카드를 보류로 바꿔도 항성에서 빠지지 않는다: {target}")
    if not wait_hud_number(page, DRAFT_NUMBERS[0], False): raise AssertionError(f"{ctx['name']}: 보류로 바뀐 카드의 HUD 이름표가 남아 있다")
    push_card(fake, page, target, "todo")
    if not wait_card(page, target, True): raise AssertionError(f"{ctx['name']}: 보류를 풀어도 항성이 다시 나타나지 않는다: {target}")
    if not wait_hud_number(page, DRAFT_NUMBERS[0], True): raise AssertionError(f"{ctx['name']}: 보류를 푼 카드의 HUD 이름표가 다시 나타나지 않는다")
    sync_clock(page)
    finish(page)
def scenario(probe):
    server, url = P.start_server()
    atexit.register(lambda: (server.shutdown(), server.server_close()))
    probe.base_url = probe.base_url or url
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="no-preference")
    widths = [1440, 1280, 1024]
    probe.state("overview-0s", overview(0), widths=widths, themes=["dark"], allow=ALLOW)
    probe.state("overview-60s", overview(60), widths=widths, themes=["dark"], allow=ALLOW)
    probe.state("chain-detail", chain_detail, widths=widths, themes=["dark"], allow=ALLOW)
    probe.state("many-detail", many_detail, widths=widths, themes=["dark"], allow=ALLOW)
    probe.state("owner-ledger", owner_ledger, widths=widths, themes=["dark"], allow=ALLOW)
    probe.state("hold-live", hold_live, widths=widths, themes=["dark"], allow=ALLOW)
    probe.state("escape-detail", escape_detail, widths=[1440], themes=["dark"], allow=ALLOW)
    probe.state("resize-detail", resize_detail, widths=[1440], themes=["dark"], allow=ALLOW)
