#!/usr/bin/env python3
"""설정 「코딩 에이전트 연결」 탭의 노드 Claude 줄이 받은 중앙 계정을 읽기 전용으로 보이는지 실제 화면에서 확인한다.

사용: python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run scripts/visual-check/claude_central_usage_probe.py --out <폴더> --widths 1440,360
장면 데이터는 운영 형태(중앙 계정 3개, 7일 98/17/98%, 5시간 창 없음, 모델 범위 창)이고 이메일과 노드 이름은 가짜 값이다.
"""
from __future__ import annotations

import atexit
import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))

from playwright.sync_api import expect  # noqa: E402
from settings_i18n import DIALOG, LocaleFake, start_vite  # noqa: E402
from settings_toolbar_fakes import NODE, open_settings, provider, quota  # noqa: E402

NOW = datetime.now(timezone.utc)
RECEIVED_ONLY = "node-a"
MIXED = "node-b"
LONG = "node-c"
FAILING = "node-d"
LOADING = "node-e"
NODES = (RECEIVED_ONLY, MIXED, LONG, FAILING, LOADING)
LONG_EMAIL = "studio-charlie-extremely-long-shared-team-address-for-ellipsis-check@subdomain.example.test"
CONTROLS = '[role="switch"], .c724-account-actions, button, a, input, [tabindex]'


def at(**offset):
    return (NOW + timedelta(**offset)).isoformat()


def window(percent, **reset):
    return {"used_percent": percent, "resets_at": at(**reset)}


def account(account_id, email, *, source, weekly, scoped, sessions=0, priority=0, five=None):
    return {
        "id": account_id, "email": email, "priority": priority, "plan": "Max", "enabled": True,
        "auth_state": "ok", "source": source, "observed_at": at(minutes=-1), "login_expires_at": None,
        "blocked": None, "active_sessions": sessions, "stale": False,
        "usage": {"five_hour": five, "seven_day": weekly, "scoped": [{"key": "fable", "label": "Fable", **scoped}]},
    }


CENTRAL = [
    account("central-1", "studio-alpha@example.test", source="central", sessions=3,
            weekly=window(98, hours=6), scoped=window(23, hours=6)),
    account("central-2", "studio-bravo@example.test", source="central", sessions=2,
            weekly=window(17, days=2, hours=21), scoped=window(4, days=2, hours=21)),
    account("central-3", "studio-charlie-long-team-address@example.test", source="central",
            weekly=window(98, days=1, hours=4), scoped=window(38, days=1, hours=4)),
]
LOCAL = account("local-1", "node-owner@example.test", source="local", sessions=1, priority=1,
                five=window(41, hours=2), weekly=window(63, days=4), scoped=window(12, days=4))
LONG_CENTRAL = account("central-long", LONG_EMAIL, source="central", sessions=1,
                       weekly=window(64, days=1), scoped=window(12, days=1))
LONG_LOCAL = account("local-long", LONG_EMAIL.replace("studio-charlie", "node-owner"), source="local", priority=1,
                     five=window(41, hours=2), weekly=window(63, days=4), scoped=window(12, days=4))


def pool_body(accounts):
    return {
        "mode": "pool", "accounts": accounts, "scoped_pools": {},
        "pool": {"available_count": len(accounts), "total_count": len(accounts),
                 "best_weekly_remaining_percent": 83, "best_weekly_resets_at": at(days=2, hours=21),
                 "earliest_available_at": None},
    }


CENTRAL_POOL = [{**CENTRAL[0], "source": "local", "priority": 1}, {**CENTRAL[1], "source": "local", "priority": 2}]
LONG_CENTRAL_POOL = [{**LONG_CENTRAL, "source": "local", "priority": 1}, {**CENTRAL[1], "source": "local", "priority": 2}]


ACCOUNTS = {
    RECEIVED_ONLY: pool_body(CENTRAL),
    MIXED: pool_body([LOCAL, CENTRAL[0], CENTRAL[1]]),
    LONG: pool_body([LONG_LOCAL, LONG_CENTRAL]),
}


def claude_summary():
    reset = int((NOW + timedelta(days=2, hours=21)).timestamp())
    weekly = {**quota("claude:7d", "7일", "7d", 83), "resetAt": reset}
    scoped = {**quota("claude:7d:fable", "Fable", "7d", 96), "model": "Fable", "resetAt": reset}
    return provider("auto", [weekly, scoped], mode="pool")


class CentralUsageFake(LocaleFake):
    def __init__(self):
        super().__init__()
        self.held = []
        self.central_accounts = CENTRAL_POOL

    def node_list(self):
        return [{**NODE, "nodeId": node_id, "port": 3105 + index, "capabilities": {"node_git_setup_v1": True}}
                for index, node_id in enumerate(NODES)]

    def usage_body(self):
        def node(node_id):
            return {"nodeId": node_id, "fetchedAt": at(minutes=-1), "stale": False, "staleSince": None, "providers": {
                "claude": claude_summary(),
                "opencode_go": provider("auto", [
                    quota("opencode:short", "5h", "5h", 100), quota("opencode:monthly", "monthly", "monthly", 0)]),
                "codex": provider("auto", [quota("codex:weekly", "7일", "7d", 64)], login_supported=True),
                "antigravity": None,
            }}
        return {"generatedAt": at(), "collectedAt": None, "nodes": [node(node_id) for node_id in NODES]}

    def handle(self, route):
        path = urlsplit(route.request.url).path
        if path.startswith("/api/nodes/") and path.endswith("/claude-auth/accounts"):
            node_id = path.split("/")[3]
            if node_id == LOADING:
                self.held.append(route)
                return
            if node_id == FAILING:
                return route.fulfill(status=503, json={"code": "accounts_unavailable", "message": "sample accounts failed"})
            return route.fulfill(json=ACCOUNTS[node_id])
        if path == "/api/claude-auth/central/accounts":
            return route.fulfill(json=pool_body(self.central_accounts))
        if path == "/api/claude-auth/central/settings":
            return route.fulfill(json={"default_receive": True, "nodes": {},
                                       "effective": [{"node_id": node_id, "receive": True} for node_id in NODES]})
        return super().handle(route)


PANEL = '[data-testid="node-providers-panel"]'
ALLOW = (
    {"rule": "contrast", "selector": f":not({PANEL}, {PANEL} *)",
     "why": "대상 밖 기존 결함: 설정 창 틀과 노드 목록의 보조 글 대비(이 변경이 건드리지 않는 영역). 노드 Claude 줄 안은 그대로 검사한다"},
    {"rule": "console-error", "selector": "console",
     "why": "대상 밖 기존 결함: 가짜 응답이 다루지 않는 다른 설정 탭의 호출과 서비스 워커 스크립트 오류. 장면의 계정 응답 실패는 의도한 503"},
)


def stop(process):
    process.terminate()
    process.wait(timeout=20)


def note(ctx, **values):
    folder = ctx["out"] / "observations"
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"{ctx['name']}-{ctx['width']}-{ctx['theme']}.json"
    path.write_text(json.dumps(values, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def prepare_page(page, ctx, central_accounts=None):
    fake = CentralUsageFake()
    if central_accounts is not None:
        fake.central_accounts = central_accounts
    page.route("**/api/**", fake.handle)
    page.route("**/cogito/**", fake.handle)
    page.add_init_script(
        "localStorage.setItem('soul-dashboard-theme','%s'); localStorage.setItem('ls.webglGlass','0'); "
        "localStorage.setItem('soul-language','ko'); "
        "localStorage.setItem('soulstream-pas-device:qa@example.test', JSON.stringify("
        "{openOnStart:false,lastSessionId:null,showWeeklyUsage:false,weeklyUsageNodeSelection:null}));" % ctx["theme"])
    page.route("**/api/config/settings", lambda route: route.fulfill(json={"categories": []}))
    page.route("**/api/planner/starred-folders**", lambda route: route.fulfill(json={"items": [], "nextCursor": None}))
    return fake


def open_node(page, ctx, node_id):
    fake = prepare_page(page, ctx)
    page.goto(ctx["base_url"] + "/", wait_until="domcontentloaded")
    page.get_by_test_id("dev-email-input").fill("qa@example.test")
    page.get_by_test_id("dev-login-button").click()
    expect(page.get_by_test_id("v3-global-toolbar")).to_be_visible(timeout=30000)
    open_settings(page)
    page.locator(DIALOG).first.get_by_role("navigation").get_by_role("button", name="AI 연결과 사용량", exact=True).click()
    tab = page.get_by_test_id("coding-agents-tab")
    expect(tab).to_be_visible()
    tab.locator("aside").get_by_text(node_id, exact=True).click()
    expect(page.locator(".config-detail")).to_contain_text(node_id)
    return fake


def claude_row(page):
    row = page.get_by_test_id("node-providers-panel").get_by_test_id("claude-pool-row")
    expect(row).to_be_visible()
    return row


def toggle(row):
    return row.get_by_test_id("claude-pool-row-header").locator("button[aria-expanded]").last


def expand(page):
    row = claude_row(page)
    toggle(row).click()
    expect(row.get_by_test_id("claude-central-receive")).to_be_visible()
    page.wait_for_timeout(300)
    return row


ALIGNMENT = """() => [...document.querySelectorAll('[data-testid="node-providers-panel"] [data-testid="claude-pool-row"] [data-account-id]')].map(r => {
  const d = r.querySelector('.c724-status-dot').getBoundingClientRect();
  const e = r.querySelector('.c724-account-email').getBoundingClientRect();
  return {id: r.dataset.accountId, diff: Math.abs((d.top + d.height / 2) - (e.top + e.height / 2))};
})"""


def assert_dot_aligned(page, ctx):
    rows = page.evaluate(ALIGNMENT)
    assert rows and all(item["diff"] <= 1 for item in rows), ("상태 점과 이메일의 세로 중심이 어긋남", rows)
    note(ctx, dot_email_center_diff=rows)


def nodes_tab(page, ctx, node_id, central_accounts, label, width=None):
    prepare_page(page, ctx, central_accounts)
    page.goto(ctx["base_url"] + "/", wait_until="domcontentloaded")
    page.get_by_test_id("dev-email-input").fill("qa@example.test")
    page.get_by_test_id("dev-login-button").click()
    expect(page.get_by_test_id("v3-global-toolbar")).to_be_visible(timeout=30000)
    open_settings(page)
    page.locator(DIALOG).first.get_by_role("navigation").get_by_role("button", name="노드", exact=True).click()
    if width:
        page.set_viewport_size({"width": width, "height": 1000})
    central = page.get_by_test_id("claude-central-pool-card")
    expect(central).to_be_visible()
    central.get_by_test_id("claude-central-pool-header").click()
    expect(central.get_by_test_id("claude-pool-row")).to_be_visible()
    central.get_by_test_id("claude-pool-row").get_by_test_id("claude-pool-row-header").locator("button[aria-expanded]").last.click()
    expect(central.locator("[data-account-id]").first).to_be_visible()
    card = page.get_by_test_id("node-card").filter(has_text=node_id)
    card.get_by_text(node_id, exact=True).first.click()
    node_row = card.get_by_test_id("claude-pool-row")
    expect(node_row).to_be_visible()
    toggle(node_row).click()
    expect(node_row.locator("[data-account-id]").first).to_be_visible()
    page.wait_for_timeout(300)
    rows = page.evaluate("""() => [...document.querySelectorAll('[data-testid="claude-central-pool-card"] [data-account-id], [data-testid="node-card"] [data-account-id]')].map(r => {
      const d = r.querySelector('.c724-status-dot').getBoundingClientRect();
      const e = r.querySelector('.c724-account-email').getBoundingClientRect();
      return {id: r.dataset.accountId, diff: Math.abs((d.top + d.height / 2) - (e.top + e.height / 2))};
    })""")
    assert len(rows) >= 3 and all(item["diff"] <= 1 for item in rows), ("상태 점과 이메일의 세로 중심이 어긋남", rows)
    values = facts(page)
    assert values["document"][0] <= values["document"][1], values
    for tag, element in (("central", central), ("node", card)):
        element.scroll_into_view_if_needed()
        element.screenshot(path=str(ctx["out"] / f"{ctx['name']}-{tag}-{ctx['width']}-{ctx['theme']}.png"), animations="disabled")
    note(ctx, label=label, dot_email_center_diff=rows, document=values["document"])
    return page.locator(DIALOG).first


def nodes_tab_normal(page, ctx):
    return nodes_tab(page, ctx, MIXED, CENTRAL_POOL, "보통 이메일")


def nodes_tab_long(page, ctx):
    return nodes_tab(page, ctx, LONG, LONG_CENTRAL_POOL, "긴 이메일")


def nodes_tab_normal_1024(page, ctx):
    return nodes_tab(page, ctx, MIXED, CENTRAL_POOL, "보통 이메일 1024", width=1024)


def nodes_tab_long_1024(page, ctx):
    return nodes_tab(page, ctx, LONG, LONG_CENTRAL_POOL, "긴 이메일 1024", width=1024)


def row_shot(row, ctx):
    row.scroll_into_view_if_needed()
    row.screenshot(path=str(ctx["out"] / f"{ctx['name']}-row-{ctx['width']}-{ctx['theme']}.png"), animations="disabled")


def received_rows(row):
    return row.locator('[data-read-only="true"]')


def facts(page):
    return page.evaluate("""() => {
      const row = document.querySelector('[data-testid="claude-pool-row"]');
      const detail = document.querySelector('.config-detail');
      const clip = (e) => e.scrollWidth > e.clientWidth;
      return {
        document: [document.documentElement.scrollWidth, innerWidth],
        detail: detail ? [detail.clientWidth, detail.scrollWidth] : null,
        header: row?.querySelector('[data-testid="claude-pool-row-header"]')?.innerText,
        label: row?.querySelector('.c724-pool-group-label')?.textContent ?? null,
        lists: row ? row.querySelectorAll('.c724-account-list').length : 0,
        received: row ? row.querySelectorAll('[data-read-only="true"]').length : 0,
        receivedWithBars: row ? row.querySelectorAll('[data-read-only="true"] .c724-quota-cell').length : 0,
        emails: [...(row?.querySelectorAll('[data-account-id] .c724-account-email') || [])].map(e => ({
          text: e.textContent, ellipsis: getComputedStyle(e).textOverflow, clipped: clip(e),
          right: Math.round(e.getBoundingClientRect().right), rowRight: Math.round(e.closest('[data-account-id]').getBoundingClientRect().right)})),
      };
    }""")


def assert_received(page, ctx, row, count):
    expect(received_rows(row)).to_have_count(count)
    expect(row.locator(".c724-pool-group-label")).to_have_text("중앙 풀")
    for index in range(count):
        item = received_rows(row).nth(index)
        expect(item.locator(".c724-quota-cell").first).to_be_visible()
        assert item.locator(CONTROLS).count() == 0, "받은 행에 조작 요소가 있다"
    values = facts(page)
    assert values["document"][0] <= values["document"][1], values
    assert values["receivedWithBars"] >= count, values
    note(ctx, **values)
    return values


def received_only(page, ctx):
    open_node(page, ctx, RECEIVED_ONLY)
    row = expand(page)
    assert_received(page, ctx, row, 3)
    assert row.locator(".c724-pool-account-body > .c724-account-list").count() == 1, "빈 로컬 목록 묶음이 남았다"
    row_shot(row, ctx)
    return page.locator(DIALOG).first


def mixed(page, ctx):
    open_node(page, ctx, MIXED)
    row = expand(page)
    assert_received(page, ctx, row, 2)
    local = row.locator('[data-account-id="local-1"]')
    expect(local.get_by_role("switch")).to_be_visible()
    expect(local.get_by_role("button", name="재로그인")).to_be_visible()
    expect(local.get_by_role("button", name="계정 삭제")).to_be_visible()
    assert local.locator(".c724-badge-accent").count() == 0, "로컬 1개인데 순위 배지가 있다"
    row_shot(row, ctx)
    return page.locator(DIALOG).first


def collapsed(page, ctx):
    open_node(page, ctx, RECEIVED_ONLY)
    row = claude_row(page)
    header = row.get_by_test_id("claude-pool-row-header")
    expect(header).to_contain_text("3/3 가용")
    expect(header).to_contain_text("계정 3")
    note(ctx, header=header.inner_text())
    return page.locator(DIALOG).first


def long_email(page, ctx):
    open_node(page, ctx, LONG)
    row = expand(page)
    assert_received(page, ctx, row, 1)
    values = facts(page)
    assert values["detail"][1] <= values["detail"][0] + 1, ("본문 가로 넘침", values)
    for email in values["emails"]:
        assert email["right"] <= email["rowRight"] + 1, ("이메일이 행 밖으로 나감", email)
    assert any(email["clipped"] and email["ellipsis"] == "ellipsis" for email in values["emails"]), values
    assert_dot_aligned(page, ctx)
    row_shot(row, ctx)
    return page.locator(DIALOG).first


def mixed_1024(page, ctx):
    open_node(page, ctx, MIXED)
    page.set_viewport_size({"width": 1024, "height": 1000})
    row = expand(page)
    assert_received(page, ctx, row, 2)
    assert_dot_aligned(page, ctx)
    row_shot(row, ctx)
    return page.locator(DIALOG).first


def long_email_1024(page, ctx):
    open_node(page, ctx, LONG)
    page.set_viewport_size({"width": 1024, "height": 1000})
    row = expand(page)
    assert_received(page, ctx, row, 1)
    assert_dot_aligned(page, ctx)
    row_shot(row, ctx)
    return page.locator(DIALOG).first


def review_receive_toggle(page, ctx):
    prepare_page(page, ctx)
    page.goto(ctx["base_url"] + "/components", wait_until="domcontentloaded", timeout=120000)
    page.wait_for_timeout(6000)
    if page.get_by_test_id("dev-email-input").count():
        page.get_by_test_id("dev-email-input").fill("qa@example.test")
        page.get_by_test_id("dev-login-button").click()
    box = page.locator('[data-review-scene="received-mixed"]')
    box.wait_for(timeout=60000)
    box.scroll_into_view_if_needed()
    for _ in range(4):
        if box.get_by_test_id("claude-pool-row").count() >= 2 and box.get_by_test_id("claude-central-receive").count():
            break
        closed = box.locator('[aria-expanded="false"]')
        rows = box.get_by_test_id("claude-pool-row")
        toggled = False
        for index in range(rows.count()):
            button = rows.nth(index).get_by_test_id("claude-pool-row-header").locator("button[aria-expanded='false']")
            if button.count():
                button.last.click()
                page.wait_for_timeout(500)
                toggled = True
                break
        if not toggled and closed.count():
            closed.first.click()
            page.wait_for_timeout(600)
    node_row = box.get_by_test_id("claude-pool-row").last

    def state():
        return node_row.evaluate("""r => ({
          received: r.querySelectorAll('[data-read-only]').length,
          label: r.querySelectorAll('.c724-pool-group-label').length,
          local: [...r.querySelectorAll('[data-account-id]:not([data-read-only])')].length,
          head: r.querySelector('[data-testid="claude-pool-row-header"]').innerText.split('\\n').join(' ')})""")

    switch = node_row.get_by_test_id("claude-central-receive").get_by_role("switch")
    first = state()
    assert (first["local"], first["received"], first["label"]) == (2, 3, 1) and "3/5 가용" in first["head"], first
    switch.click()
    expect(node_row.locator(".c724-pool-group-label")).to_have_count(0)
    off = state()
    assert (off["local"], off["received"], off["label"]) == (2, 0, 0) and "2/2 가용" in off["head"], off
    node_row.screenshot(path=str(ctx["out"] / f"review-received-mixed-off-{ctx['width']}-{ctx['theme']}.png"), animations="disabled")
    switch.click()
    expect(node_row.locator(".c724-pool-group-label")).to_have_count(1)
    again = state()
    assert again == first, (first, again)
    node_row.screenshot(path=str(ctx["out"] / f"review-received-mixed-on-{ctx['width']}-{ctx['theme']}.png"), animations="disabled")
    note(ctx, first=first, off=off, again=again)


def loading(page, ctx):
    open_node(page, ctx, LOADING)
    pending = page.get_by_test_id("node-providers-panel").locator('[data-state="pending"]')
    expect(pending).to_be_visible()
    expect(pending.locator(".c724-quota-skeleton, [data-slot='skeleton'], .c724-quota-cell").first).to_be_visible()
    note(ctx, state="계정 목록을 기다리는 동안 틀과 스켈레톤")
    return page.locator(DIALOG).first


def failure(page, ctx):
    open_node(page, ctx, FAILING)
    legacy = page.get_by_test_id("legacy-claude-row")
    expect(legacy).to_be_visible()
    expect(legacy.get_by_role("button")).not_to_have_count(0)
    assert page.get_by_test_id("claude-pool-row").count() == 0
    note(ctx, state="계정 목록 실패: 레거시 인증 행으로 내려가 로그인을 계속 쓸 수 있다")
    return page.locator(DIALOG).first


def focus_after_toggle(page, ctx):
    open_node(page, ctx, RECEIVED_ONLY)
    row = claude_row(page)
    button = toggle(row)
    button.focus()
    page.keyboard.press("Enter")
    expect(row.get_by_test_id("claude-central-receive")).to_be_visible()
    expanded = page.evaluate("() => document.activeElement?.getAttribute('aria-label')")
    expect(button).to_be_focused()
    page.keyboard.press("Enter")
    expect(row.get_by_test_id("claude-central-receive")).to_have_count(0)
    expect(button).to_be_focused()
    note(ctx, expand_focus=expanded, collapse_focus=page.evaluate("() => document.activeElement?.getAttribute('aria-label')"))


def tab_order(page, ctx):
    open_node(page, ctx, MIXED)
    row = expand(page)
    toggle(row).focus()
    visited = []
    for _ in range(14):
        page.keyboard.press("Tab")
        info = page.evaluate("""() => { const e = document.activeElement; const r = e.getBoundingClientRect();
          return {label: e.getAttribute('aria-label') || e.textContent.trim().slice(0, 30), inReceived: !!e.closest('[data-read-only="true"]'),
                  inRow: !!e.closest('[data-testid="claude-pool-row"]'), visible: r.width > 0 && r.height > 0}; }""")
        if not info["inRow"]:
            break
        visited.append(info)
    assert visited, "행 안에서 초점이 움직이지 않았다"
    assert not any(item["inReceived"] for item in visited), visited
    assert all(item["visible"] for item in visited), visited
    note(ctx, visited=visited, escape="해당 없음: 이 변경에는 대화상자, 팝오버, 메뉴가 없다")


def resize(page, ctx):
    open_node(page, ctx, RECEIVED_ONLY)
    row = expand(page)
    assert_received(page, ctx, row, 3)
    for width in (360, 1440):
        page.set_viewport_size({"width": width, "height": 1000})
        page.wait_for_timeout(300)
        row = claude_row(page)
        expect(received_rows(row)).to_have_count(3)
        expect(row.locator(".c724-pool-group-label")).to_be_visible()
        values = facts(page)
        assert values["document"][0] <= values["document"][1], (width, values)
    note(ctx, widths=[1440, 360, 1440], received=3, expanded=True)


def scenario(probe):
    process, base = start_vite()
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce")
    probe.state("received-only-expanded", received_only, allow=ALLOW)
    probe.state("mixed-expanded", mixed, allow=ALLOW)
    probe.state("collapsed", collapsed, allow=ALLOW)
    probe.state("long-email", long_email, allow=ALLOW)
    probe.state("mixed-expanded-1024", mixed_1024, widths=[1440], allow=ALLOW)
    probe.state("long-email-1024", long_email_1024, widths=[1440], allow=ALLOW)
    probe.state("nodes-tab-normal", nodes_tab_normal, allow=ALLOW)
    probe.state("nodes-tab-long", nodes_tab_long, allow=ALLOW)
    probe.state("nodes-tab-normal-1024", nodes_tab_normal_1024, widths=[1440], allow=ALLOW)
    probe.state("nodes-tab-long-1024", nodes_tab_long_1024, widths=[1440], allow=ALLOW)
    probe.state("review-receive-toggle", review_receive_toggle, widths=[1440], themes=["dark"], allow=ALLOW)
    probe.state("loading", loading, allow=ALLOW)
    probe.state("accounts-failure", failure, allow=ALLOW)
    probe.state("op14-focus", focus_after_toggle, widths=[1440], themes=["light"], allow=ALLOW)
    probe.state("op15-tab-order", tab_order, widths=[1440], themes=["light"], allow=ALLOW)
    probe.state("op18-resize", resize, widths=[1440], themes=["light"], allow=ALLOW)
