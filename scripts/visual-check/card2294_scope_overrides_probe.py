#!/usr/bin/env python3
from __future__ import annotations

import atexit
import re
import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2294_agent_shell_pages import NO_SERVICE_WORKER, fits, footer, open_agent, open_tab, shot, tab
from card2294_agent_shell_tabs import TAB_LANGUAGES, text
from card2294_agent_tabs_pages import node_row, rows_fit, tool_list
from settings_i18n import start_vite
from settings_toolbar_fakes import Fake

OVERRIDES = "&overrides"
AGENT = "override-sample"
PILLS = """root => [...root.querySelectorAll('.agent-scope-pill')].filter(pill => {
  const label = pill.querySelector('span');
  return label.getClientRects().length !== 1 || pill.scrollWidth > pill.clientWidth + 1
    || pill.getBoundingClientRect().height > parseFloat(getComputedStyle(label).lineHeight) + 10
    || pill.getBoundingClientRect().right > pill.parentElement.getBoundingClientRect().right + 1;
}).map(pill => pill.textContent)"""
EDGES = """root => [...root.querySelectorAll('.agent-form-row[data-scope-field]')].flatMap(row => {
  const pick = scope => scope.querySelector('.agent-model-trigger, [role=combobox], [data-slot=input-control]');
  const base = pick(row.querySelector(':scope > .agent-form-control')).getBoundingClientRect().right;
  return [...row.querySelectorAll('.agent-scope-rows .agent-node-control')].map(control =>
    [row.dataset.scopeField, control.closest('[data-node-id]').dataset.nodeId, pick(control).getBoundingClientRect().right - base]);
})"""
EMPTY = """root => [...root.querySelectorAll('.agent-panel p, .agent-panel small, .agent-matrix-chip, .agent-matrix th > span, .agent-matrix-source')]
  .filter(element => element.getClientRects().length && !element.textContent.trim()).map(element => element.className || element.tagName)"""


def stop(process):
    process.terminate()
    process.wait(timeout=20)


def agent(page, ctx, tab_id, query=OVERRIDES, agent_id=AGENT, **locale):
    dialog = open_agent(page, ctx, query, agent_id=agent_id, **locale)
    if tab_id:
        open_tab(page, dialog, tab_id)
    return dialog


def pill(dialog, field):
    return dialog.locator(f'[data-scope-field="{field}"] [data-scope-pill]')


def field_row(dialog, field):
    return dialog.locator(f'.agent-form-row[data-scope-field="{field}"]')


def matrix(dialog):
    return dialog.get_by_test_id("agent-node-matrix")


def cell(dialog, row_id, node_id):
    return matrix(dialog).locator(f'[data-matrix-row="{row_id}"] [data-matrix-node="{node_id}"]')


def checked(page, dialog):
    rows_fit(page, None, dialog)
    wrapped = dialog.evaluate(PILLS)
    assert not wrapped, f"알약 글이 한 줄이 아님 {wrapped}"
    empty = dialog.evaluate(EMPTY)
    assert not empty, f"빈 글 줄 {empty}"


def edges_aligned(dialog, expected):
    edges = dialog.evaluate(EDGES)
    assert len(edges) == expected, f"노드 줄 컨트롤 {len(edges)}개, 예상 {expected}개"
    off = [item for item in edges if abs(item[2]) > 1]
    assert not off, f"노드 줄 오른쪽 끝이 기본값 칸과 다름 {off}"


def matrix_fits(dialog):
    wide = dialog.evaluate("""root => [...root.querySelectorAll('.agent-matrix-scroll, .agent-matrix-stack, .agent-matrix-stack section')]
      .filter(element => element.scrollWidth > element.clientWidth + 1).map(element => `${element.className} ${element.scrollWidth - element.clientWidth}`)""")
    assert not wide, f"비교표 가로 넘침 {wide}"


def execution_pills(page, ctx):
    dialog = agent(page, ctx, "execution")
    expect(pill(dialog, "default_preset")).to_have_text("노드별 다름 1")
    expect(pill(dialog, "claude_auto_memory_enabled")).to_have_text("모든 노드 같음")
    expect(dialog.locator(".agent-scope-rows")).to_have_count(0)
    checked(page, dialog)
    shot(page, ctx, "exec-pills")
    return dialog


def model_rows(page, ctx):
    dialog = agent(page, ctx, "execution")
    pill(dialog, "default_preset").click()
    rows = field_row(dialog, "default_preset").locator(".agent-scope-rows")
    expect(node_row(rows, "sample-node").get_by_role("img", name="연결됨")).to_be_visible()
    expect(node_row(rows, "node-b").get_by_role("img", name="연결 끊김")).to_be_visible()
    expect(node_row(rows, "node-b").get_by_role("button", name="node-b 모델", exact=True)).to_have_text("기본값 따름")
    edges_aligned(dialog, 2)
    checked(page, dialog)
    shot(page, ctx, "model-rows-open")
    node_row(rows, "sample-node").get_by_role("button", name="sample-node 모델", exact=True).click()
    popup = page.get_by_test_id("model-preset-popup")
    expect(popup.locator('[data-preset-id="sample-sol"]')).to_be_visible()
    shot(page, ctx, "model-rows-picker")
    page.keyboard.press("Escape")
    node_row(rows, "node-b").get_by_role("button", name="node-b 모델", exact=True).click()
    expect(popup.locator("[data-preset-id]")).to_have_count(1)
    shot(page, ctx, "model-rows-picker-disconnected")
    page.keyboard.press("Escape")
    for field in ("backend", "max_turns", "context_scope"):
        pill(dialog, field).click()
    edges_aligned(dialog, 8)
    checked(page, dialog)
    field_row(dialog, "backend").scroll_into_view_if_needed()
    shot(page, ctx, "exec-rows")
    return dialog


def tools_custom(page, ctx):
    dialog = agent(page, ctx, "tools")
    expect(pill(dialog, "disallowed_tools")).to_have_text("노드별 다름 1")
    checked(page, dialog)
    shot(page, ctx, "tools-pills")
    pill(dialog, "disallowed_tools").click()
    rows = field_row(dialog, "disallowed_tools").locator(".agent-scope-rows")
    expect(tool_list(dialog, "disallowed-sample-node")).to_be_visible()
    dialog.get_by_role("combobox", name="node-b 금지 도구", exact=True).click()
    page.get_by_role("option", name="이 노드만 직접 정함", exact=True).click()
    expect(tool_list(dialog, "disallowed-node-b").locator("[data-tool]")).to_have_count(3)
    expect(tool_list(dialog)).to_have_count(1)
    edges_aligned(dialog, 2)
    checked(page, dialog)
    rows.scroll_into_view_if_needed()
    shot(page, ctx, "tools-custom-rows")
    node_row(rows, "node-b").scroll_into_view_if_needed()
    shot(page, ctx, "tools-custom-copied")
    return dialog


def dirty(page, ctx):
    dialog = agent(page, ctx, "execution")
    pill(dialog, "backend").click()
    dialog.get_by_role("combobox", name="sample-node 백엔드", exact=True).click()
    page.get_by_role("option", name="claude", exact=True).click()
    pill(dialog, "max_turns").click()
    dialog.get_by_role("spinbutton", name="node-b 최대 턴").fill("40")
    open_tab(page, dialog, "tools")
    pill(dialog, "claude_permission_mode").click()
    dialog.get_by_role("combobox", name="sample-node 권한 모드", exact=True).click()
    page.get_by_role("option", name="plan", exact=True).click()
    expect(footer(dialog)).to_contain_text("실행 2곳, 도구와 권한 1곳")
    expect(tab(dialog, "도구").get_by_role("img", name="바뀜")).to_be_visible()
    expect(tab(dialog, "노드").get_by_role("img", name="바뀜")).to_have_count(0)
    checked(page, dialog)
    shot(page, ctx, "dirty-bar")
    footer(dialog).get_by_role("button", name="저장", exact=True).click()
    expect(footer(dialog)).to_contain_text("프로필을 저장했습니다.")
    open_tab(page, dialog, "execution")
    expect(pill(dialog, "backend")).to_have_text("노드별 다름 2")
    expect(pill(dialog, "max_turns")).to_have_text("노드별 다름 2")
    return dialog


def node_matrix(page, ctx):
    dialog = agent(page, ctx, "nodes")
    heads = matrix(dialog).locator("thead [data-matrix-node]")
    expect(heads).to_have_count(3)
    expect(heads.nth(1)).to_contain_text("연결 끊김")
    expect(cell(dialog, "default_preset", "sample-node")).to_have_text("sample-a")
    expect(cell(dialog, "backend", "sample-node")).to_have_text("같음")
    expect(cell(dialog, "placement", "sample-usage-node")).to_contain_text("없음")
    expect(cell(dialog, "assembly", "sample-node")).to_have_text(re.compile(r"^\d+ 적용$"), timeout=20000)
    expect(cell(dialog, "assembly", "node-b")).to_have_text("연결 끊김")
    expect(matrix(dialog).locator('[data-matrix-row="mcp"]')).to_have_count(1)
    checked(page, dialog)
    matrix_fits(dialog)
    shot(page, ctx, "matrix-top")
    matrix(dialog).locator('[data-matrix-row="assembly"]').scroll_into_view_if_needed()
    shot(page, ctx, "matrix-bottom")
    return dialog


def narrow_nodes(page, ctx):
    dialog = agent(page, ctx, "nodes")
    sections = matrix(dialog).locator("section[data-matrix-node]")
    expect(sections).to_have_count(3)
    expect(matrix(dialog).locator("table")).to_have_count(0)
    first = sections.nth(0)
    expect(first).to_contain_text("이 노드에서 적용되는 값")
    expect(first.locator('[data-matrix-row="default_preset"]')).to_contain_text("이 노드만")
    expect(first.locator('[data-matrix-row="backend"]')).to_contain_text("기본값")
    expect(first.locator('[data-matrix-row="assembly"]')).to_contain_text(re.compile(r"\d+ 적용"), timeout=20000)
    checked(page, dialog)
    matrix_fits(dialog)
    shot(page, ctx, "nodes-narrow-top")
    first.locator('[data-matrix-row="max_turns"]').scroll_into_view_if_needed()
    shot(page, ctx, "nodes-narrow-values")
    sections.nth(2).scroll_into_view_if_needed()
    shot(page, ctx, "nodes-narrow-unplaced")
    return dialog


def cell_jump(page, ctx):
    dialog = agent(page, ctx, "nodes")
    cell(dialog, "max_turns", "sample-node").get_by_role("button").click()
    expect(tab(dialog, "실행")).to_have_attribute("aria-selected", "true")
    expect(pill(dialog, "max_turns")).to_have_attribute("aria-expanded", "true")
    expect(pill(dialog, "max_turns")).to_be_focused()
    expect(dialog.get_by_role("spinbutton", name="sample-node 최대 턴")).to_be_in_viewport()
    shot(page, ctx, "jump-execution")
    open_tab(page, dialog, "nodes")
    cell(dialog, "disallowed_tools", "sample-node").get_by_role("button").click()
    expect(tab(dialog, "도구")).to_have_attribute("aria-selected", "true")
    expect(pill(dialog, "disallowed_tools")).to_be_focused()
    shot(page, ctx, "jump-tools")
    open_tab(page, dialog, "nodes")
    cell(dialog, "mcp", "sample-node").get_by_role("button").click()
    expect(dialog.get_by_role("combobox", name="sample-node MCP 프로필", exact=True)).to_be_focused()
    shot(page, ctx, "jump-mcp")
    open_tab(page, dialog, "nodes")
    cell(dialog, "assembly", "sample-node").get_by_role("button").click()
    nodes = dialog.get_by_test_id("agent-assembly-nodes")
    expect(node_row(nodes, "sample-node").locator("button.agent-node-toggle")).to_have_attribute("aria-expanded", "true")
    expect(node_row(nodes, "sample-node").locator("button.agent-node-toggle")).to_be_focused()
    shot(page, ctx, "jump-assembly")
    open_tab(page, dialog, "nodes")
    cell(dialog, "workspace_dir", "node-b").get_by_role("button").click()
    expect(dialog.get_by_role("textbox", name="작업 폴더 2")).to_be_focused()
    return dialog


def place(page, ctx):
    dialog = agent(page, ctx, "nodes")
    matrix(dialog).get_by_role("button", name="sample-usage-node에 배치").click()
    workspace = dialog.get_by_role("textbox", name="작업 폴더 3")
    expect(workspace).to_be_focused()
    expect(workspace).to_be_in_viewport()
    expect(matrix(dialog).locator('[data-matrix-node="sample-usage-node"]').first).to_be_attached()
    expect(footer(dialog)).to_contain_text("노드 1곳")
    shot(page, ctx, "place")
    return dialog


def languages(language):
    def view(page, ctx):
        def agents(key, **values):
            return text(language, "agents", key, **values)

        dialog = open_agent(page, ctx, OVERRIDES, agent_id=AGENT, language=language,
                            nav=text(language, "settings", "tabs.agents.shortLabel"))
        tabs = dialog.locator("#agent-profile-tabs [role=tab]")
        tabs.nth(1).click()
        expect(pill(dialog, "default_preset")).to_have_text(agents("scope.differs", count=1))
        pill(dialog, "default_preset").click()
        checked(page, dialog)
        edges_aligned(dialog, 2)
        shot(page, ctx, f"lang-{language}-execution")
        tabs.nth(3).click()
        expect(pill(dialog, "allowed_tools")).to_have_text(agents("scope.same"))
        checked(page, dialog)
        shot(page, ctx, f"lang-{language}-tools")
        tabs.nth(5).click()
        expect(matrix(dialog)).to_contain_text(agents("matrix.unplaced"))
        checked(page, dialog)
        matrix_fits(dialog)
        shot(page, ctx, f"lang-{language}-nodes")
        return dialog
    return view


def focus_after_action(page, ctx):
    dialog = agent(page, ctx, "execution")
    pill(dialog, "backend").click()
    expect(pill(dialog, "backend")).to_be_focused()
    control = dialog.get_by_role("combobox", name="node-b 백엔드", exact=True)
    control.click()
    page.get_by_role("option", name="기본값 따름", exact=True).click()
    expect(control).to_be_focused()
    expect(pill(dialog, "backend")).to_have_text("모든 노드 같음")
    pill(dialog, "backend").click()
    expect(pill(dialog, "backend")).to_be_focused()
    expect(control).to_have_count(0)
    footer(dialog).get_by_role("button", name="버리기").click()
    expect(pill(dialog, "backend")).to_have_text("노드별 다름 1")
    shot(page, ctx, "focus")
    return dialog


def keyboard(page, ctx):
    dialog = agent(page, ctx, "execution")
    pill(dialog, "default_preset").focus()
    page.keyboard.press("Enter")
    expect(pill(dialog, "default_preset")).to_have_attribute("aria-expanded", "true")
    page.keyboard.press("Tab")
    expect(dialog.get_by_role("button", name="모델", exact=True)).to_be_focused()
    page.keyboard.press("Tab")
    trigger = dialog.get_by_role("button", name="sample-node 모델", exact=True)
    expect(trigger).to_be_focused()
    page.keyboard.press("Enter")
    expect(page.get_by_test_id("model-preset-popup").get_by_role("searchbox")).to_be_focused()
    page.keyboard.press("Escape")
    expect(page.get_by_test_id("model-preset-popup")).to_have_count(0)
    expect(trigger).to_be_focused()
    expect(dialog).to_be_visible()
    page.keyboard.press("Enter")
    expect(page.get_by_test_id("model-preset-popup").get_by_role("searchbox")).to_be_focused()
    page.keyboard.press("ArrowDown")
    page.keyboard.press("Enter")
    expect(page.get_by_test_id("model-preset-popup")).to_have_count(0)
    expect(trigger).to_have_text("기본값 따름")
    expect(trigger).to_be_focused()
    pill(dialog, "backend").focus()
    page.keyboard.press("Space")
    page.keyboard.press("Tab")
    page.keyboard.press("Tab")
    select = dialog.get_by_role("combobox", name="sample-node 백엔드", exact=True)
    expect(select).to_be_focused()
    page.keyboard.press("Enter")
    expect(page.get_by_role("option", name="기본값 따름", exact=True)).to_be_visible()
    page.keyboard.press("Escape")
    expect(page.get_by_role("option", name="기본값 따름", exact=True)).to_have_count(0)
    expect(select).to_be_focused()
    expect(dialog).to_be_visible()
    page.keyboard.press("Enter")
    expect(page.get_by_role("option", name="기본값 따름", exact=True)).to_be_focused()
    page.keyboard.press("Enter")
    expect(page.get_by_role("option")).to_have_count(0)
    expect(select).to_be_focused()
    shot(page, ctx, "keyboard")
    open_tab(page, dialog, "tools")
    pill(dialog, "disallowed_tools").click()
    listing = tool_list(dialog, "disallowed-sample-node")
    adding = listing.locator(".agent-tool-add input")
    adding.fill("WebFetch")
    adding.press("Enter")
    expect(listing.locator('[data-tool="WebFetch"]')).to_be_visible()
    expect(adding).to_be_focused()
    open_tab(page, dialog, "nodes")
    cell(dialog, "max_turns", "sample-node").get_by_role("button").focus()
    page.keyboard.press("Enter")
    expect(pill(dialog, "max_turns")).to_be_focused()
    return dialog


def narrow_long(page, ctx):
    long_id = "sample-agent-with-a-very-long-identifier-for-narrow-width-review"
    dialog = agent(page, ctx, "execution", query="&longAgent&longNode&toolLimits=groups", agent_id=long_id)
    pill(dialog, "default_preset").click()
    pill(dialog, "max_turns").click()
    checked(page, dialog)
    edges_aligned(dialog, 4)
    shot(page, ctx, "overflow-execution")
    open_tab(page, dialog, "tools")
    pill(dialog, "disallowed_tools").click()
    dialog.get_by_role("combobox", name="sample-node 금지 도구", exact=True).click()
    page.get_by_role("option", name="이 노드만 직접 정함", exact=True).click()
    checked(page, dialog)
    tool_list(dialog, "disallowed-sample-node").scroll_into_view_if_needed()
    shot(page, ctx, "overflow-tools")
    open_tab(page, dialog, "nodes")
    expect(matrix(dialog)).to_be_visible()
    checked(page, dialog)
    matrix_fits(dialog)
    shot(page, ctx, "overflow-nodes")
    return dialog


def loading(page, ctx):
    dialog = agent(page, ctx, "nodes", query=f"{OVERRIDES}&assemblyState=loading")
    expect(cell(dialog, "assembly", "sample-node").or_(matrix(dialog).locator('section [data-matrix-row="assembly"]').first).get_by_role("status")).to_have_text("읽는 중")
    matrix(dialog).locator('[data-matrix-row="assembly"]').first.scroll_into_view_if_needed()
    shot(page, ctx, "loading-matrix")
    return dialog


def failure(page, ctx):
    dialog = agent(page, ctx, "nodes", query=f"{OVERRIDES}&assemblyState=failure")
    expect(cell(dialog, "assembly", "sample-node")).to_have_text("실패")
    cell(dialog, "assembly", "sample-node").scroll_into_view_if_needed()
    checked(page, dialog)
    shot(page, ctx, "failure-matrix")
    cell(dialog, "assembly", "sample-node").get_by_role("button").click()
    nodes = dialog.get_by_test_id("agent-assembly-nodes")
    expect(nodes.get_by_role("button", name="다시 시도").first).to_be_visible()

    dialog = agent(page, ctx, "execution", query=f"{OVERRIDES}&profileSave=failure")
    pill(dialog, "backend").click()
    dialog.get_by_role("combobox", name="sample-node 백엔드", exact=True).click()
    page.get_by_role("option", name="claude", exact=True).click()
    footer(dialog).get_by_role("button", name="저장", exact=True).click()
    expect(footer(dialog).get_by_role("alert")).to_contain_text("프로필을 저장하지 못했습니다.")
    expect(dialog.get_by_role("combobox", name="sample-node 백엔드", exact=True)).to_have_text("claude")
    expect(footer(dialog)).to_contain_text("실행 1곳")
    expect(footer(dialog).get_by_role("button", name="저장", exact=True)).to_be_enabled()
    shot(page, ctx, "failure-save")

    dialog = agent(page, ctx, "nodes", query=f"{OVERRIDES}&mcpState=forbidden")
    expect(matrix(dialog)).to_be_visible()
    expect(matrix(dialog).locator('[data-matrix-row="mcp"]')).to_have_count(0)
    return dialog


def resize(page, ctx):
    dialog = agent(page, ctx, "execution")
    pill(dialog, "max_turns").click()
    dialog.get_by_role("spinbutton", name="node-b 최대 턴").fill("99")
    page.set_viewport_size({"width": 360, "height": 1000})
    expect(dialog.get_by_role("spinbutton", name="node-b 최대 턴")).to_have_value("99")
    edges_aligned(dialog, 2)
    checked(page, dialog)
    shot(page, ctx, "resize-execution")
    open_tab(page, dialog, "nodes")
    expect(matrix(dialog).locator("section[data-matrix-node]")).to_have_count(3)
    page.set_viewport_size({"width": 1440, "height": 1000})
    expect(matrix(dialog).locator("table")).to_have_count(0)
    expect(matrix(dialog).locator("thead [data-matrix-node]")).to_have_count(3)
    expect(cell(dialog, "max_turns", "node-b")).to_have_text("99")
    matrix_fits(dialog)
    shot(page, ctx, "resize-matrix")
    return dialog


def review_samples(page, ctx):
    fake = Fake(user_prefs={"wallpaper": {"mode": "bokeh"}, "uploaded": False})
    page.route("**/api/**", fake.handle)
    page.route("**/cogito/**", fake.handle)
    page.add_init_script(f"localStorage.setItem('soul-language', 'ko'); localStorage.setItem('ls.webglGlass', '0'); localStorage.setItem('soul-dashboard-theme', '{ctx['theme']}')")
    page.add_init_script(NO_SERVICE_WORKER)
    page.goto(f"{ctx['base_url']}/components", wait_until="domcontentloaded")
    pills = page.locator('[data-component="ScopePill"]')
    expect(pills).to_be_visible(timeout=120000)
    pills.scroll_into_view_if_needed()
    shot(page, ctx, "review-scope-pill")
    rows = page.locator('[data-component="NodeOverrideRows"]')
    rows.scroll_into_view_if_needed()
    shot(page, ctx, "review-node-rows")
    sample = page.locator('[data-component="NodeMatrix"]')
    sample.scroll_into_view_if_needed()
    shot(page, ctx, "review-node-matrix")
    return sample


def scenario(probe):
    process, base = start_vite()
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce", service_workers="block")
    shell = "대상 밖 기존 결함: 설정 창 공용 설명 글, 바닥 줄 글, 목차의 흐린 글 대비가 조금 모자람(4.24:1)"
    allow = [
        {"rule": "contrast", "selector": ".config-detail-heading p", "why": shell},
        {"rule": "contrast", "selector": ".config-save-state", "why": shell},
        {"rule": "contrast", "selector": ".config-category-nav h3, .config-category-nav button span", "why": shell},
        {"rule": "contrast", "selector": "[data-testid='agent-profile-settings'] aside p, [data-settings-list-row] span", "why": "대상 밖 기존 결함: 공용 SettingsListRow, SettingsListSection의 흐린 글 대비가 모자람"},
        {"rule": "contrast", "selector": ".agent-detail header p", "why": "대상 밖 기존 결함: 공용 SettingsDetailHeader 부제 대비가 모자람(4.24:1)"},
        {"rule": "contrast", "selector": "[data-slot='dialog-footer'] [data-slot='badge'], [data-slot='dialog-footer'] [data-slot='badge'] *, .agent-save-summary > [class*='text-info']", "why": "대상 밖 기존 결함: 공용 Badge info 변형의 라이트 대비(4.31:1)"},
        {"rule": "contrast", "selector": ".agent-save-actions button", "why": "대상 밖 기존 결함: 공용 Button 기본 변형의 대비"},
        {"rule": "contrast", "selector": "[data-slot='dialog-footer'] [role='status'], [data-slot='dialog-footer'] [role='status'] *", "why": "대상 밖 기존 결함: 앞 단위 바닥 줄의 저장 성공 글 대비(4.24:1)"},
    ]
    expected_errors = [{"rule": "console-error", "selector": "console", "why": "견본이 일부러 실패 응답(403, 500, 503)을 돌려줌"}]
    outside_new = "#components-controls :not([data-component='ScopePill'] *, [data-component='NodeOverrideRows'] *, [data-component='NodeMatrix'] *)"
    other_samples = [{"rule": rule, "selector": selector, "why": "대상 밖: 검수 창의 다른 견본에 있는 기존 결함. 새 견본 안은 그대로 검사한다"}
                     for rule, selector in (("contrast", outside_new), ("clipped-text", outside_new), ("console-error", "console"))]
    extras = {failure: expected_errors, review_samples: other_samples}
    wide = [1440, 1024]
    every = [1440, 1024, 360]
    themes = ["light", "dark"]
    states = [
        ("exec-pills", execution_pills, every, themes),
        ("model-rows", model_rows, [1440, 360], themes),
        ("tools-custom", tools_custom, [1440, 360], themes),
        ("dirty", dirty, [1440, 360], ["light"]),
        ("matrix", node_matrix, wide, themes),
        ("nodes-narrow", narrow_nodes, [360], themes),
        ("cell-jump", cell_jump, [1440], ["light"]),
        ("place", place, [1440], ["light"]),
        *[(f"lang-{language}", languages(language), every, ["light"]) for language in TAB_LANGUAGES],
        ("focus-14", focus_after_action, [1440], ["light"]),
        ("keyboard-15", keyboard, [1440], ["light"]),
        ("overflow-16", narrow_long, [360], themes),
        ("loading-13", loading, [1440, 360], ["light"]),
        ("failure-17", failure, [1440], ["light"]),
        ("resize-18", resize, [1440], ["light"]),
        ("review-samples", review_samples, [1440, 360], ["light"]),
    ]
    for name, fn, widths, state_themes in states:
        probe.state(name, fn, widths=widths, themes=state_themes, allow=allow + extras.get(fn, []))
