#!/usr/bin/env python3
"""설정 창 에이전트의 지침, 도구와 권한, MCP 탭을 설정 견본으로 확인한다."""
from __future__ import annotations

import atexit
import re
import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2294_agent_shell_pages import NO_SERVICE_WORKER, footer, open_agent, open_tab, row, shot, tab
from card2294_agent_shell_tabs import TAB_LANGUAGES, text
from card2294_agent_tabs_checks import assembly_counts, bundle_alignment, head_link_at_edge, left, near_trigger, note_alignment, scope_lines
from card2294_agent_tabs_pages import (GROUPS, LONG_MCP, choose_profile, group_head, instructions, mcp, mcp_rows, node_row, rows_fit,
                                       show_assembly, toggle, tool_list, tools)
from settings_i18n import start_vite
from settings_toolbar_fakes import Fake


def stop(process):
    process.terminate()
    process.wait(timeout=20)


def instructions_tab(page, ctx):
    dialog = instructions(page, ctx)
    expect(dialog.get_by_role("combobox", name="실행 노드")).to_have_count(0)
    expect(dialog.get_by_test_id("bundle-condition").first).to_be_visible()
    expect(dialog.get_by_test_id("atom-context-summary")).to_have_count(0)
    rows_fit(page, ctx, dialog)
    shot(page, ctx, "instructions")
    nodes = show_assembly(dialog)
    expect(node_row(nodes, "sample-node")).to_contain_text(re.compile(r"들어감 \d+"))
    expect(node_row(nodes, "node-b")).to_contain_text("연결 끊김")
    expect(toggle(nodes, "node-b")).to_have_count(0)
    expect(dialog.get_by_test_id("atom-context-summary")).to_have_text("프로필 지침")
    rows_fit(page, ctx, dialog)
    shot(page, ctx, "assembly")
    toggle(nodes, "sample-node").click()
    expect(nodes.get_by_test_id("agent-context-assembly").get_by_role("button", name=re.compile("^전체"))).to_be_visible()
    rows_fit(page, ctx, dialog)
    node_row(nodes, "sample-node").scroll_into_view_if_needed()
    shot(page, ctx, "assembly-open")
    return dialog


def tools_tab(page, ctx):
    dialog = tools(page, ctx)
    listing = tool_list(dialog)
    expect(group_head(listing, "내장 도구")).to_have_attribute("aria-expanded", "true")
    expect(group_head(listing, "Bash(…)")).to_have_attribute("aria-expanded", "false")
    scope_lines(page, dialog)
    rows_fit(page, ctx, dialog)
    shot(page, ctx, "tools-head")
    dialog.get_by_role("button", name="자세히", exact=True).click()
    detail = page.get_by_text("Gemini는 권한 모드가 dontAsk일 때만", exact=False)
    expect(detail).to_be_visible()
    near_trigger(page, dialog.get_by_role("button", name="자세히", exact=True))
    shot(page, ctx, "tools-detail")
    page.keyboard.press("Escape")
    expect(detail).to_have_count(0)
    expect(dialog.get_by_role("button", name="자세히", exact=True)).to_be_focused()
    listing.scroll_into_view_if_needed()
    shot(page, ctx, "tools")
    group_head(listing, "Bash(…)").click()
    expect(listing.locator('[data-tool="Bash(git push:*)"]')).to_be_visible()
    group_head(listing, "mcp__sample_review_server__").click()
    rows_fit(page, ctx, dialog)
    shot(page, ctx, "tools-open")
    search = listing.get_by_role("searchbox")
    search.fill("push")
    expect(listing.locator("[data-tool]")).to_have_count(1)
    expect(footer(dialog).get_by_role("button", name="완료")).to_be_visible()
    shot(page, ctx, "tools-search")
    search.fill("없는 도구 이름")
    expect(listing).to_contain_text("일치하는 항목이 없습니다.")
    shot(page, ctx, "tools-no-match")
    search.fill("")
    return dialog


def mcp_tab(page, ctx):
    dialog = mcp(page, ctx)
    rows = mcp_rows(dialog)
    expect(rows.locator("[data-node-id]")).to_have_count(3)
    expect(node_row(rows, "node-b").get_by_role("img", name="연결 끊김")).to_be_visible()
    expect(node_row(rows, "sample-node")).to_contain_text("empty-sample (sample-node)")
    head_link_at_edge(page, dialog)
    rows_fit(page, ctx, dialog)
    shot(page, ctx, "mcp")
    toggle(rows, "sample-node").click()
    expect(node_row(rows, "sample-node").locator(".agent-mcp-server")).to_have_count(3)
    rows_fit(page, ctx, dialog)
    shot(page, ctx, "mcp-preview")
    node_row(rows, "sample-node").get_by_role("tab", name="격리").click()
    expect(node_row(rows, "sample-node").locator(".agent-mcp-server")).to_have_count(1)
    toggle(rows, "node-b").click()
    expect(node_row(rows, "node-b").get_by_role("alert")).to_contain_text("연결 끊김")
    expect(node_row(rows, "sample-node").get_by_role("alert")).to_have_count(0)
    node_row(rows, "node-b").get_by_role("button", name="다시 시도").click()
    expect(node_row(rows, "node-b").get_by_role("alert")).to_contain_text("연결 끊김")
    expect(toggle(rows, "node-b")).to_be_focused()
    rows_fit(page, ctx, dialog)
    node_row(rows, "node-b").scroll_into_view_if_needed()
    shot(page, ctx, "mcp-disconnected")
    return dialog


def mcp_dirty(page, ctx):
    dialog = mcp(page, ctx)
    choose_profile(page, dialog, "sample-node", LONG_MCP)
    choose_profile(page, dialog, "sample-usage-node", "기본 도구")
    expect(footer(dialog)).to_contain_text("MCP 2곳")
    expect(tab(dialog, "MCP").get_by_role("img", name="바뀜")).to_be_visible()
    expect(dialog.get_by_role("button", name="이 에이전트 전용으로 분리")).to_be_disabled()
    expect(dialog.get_by_text("저장한 뒤 복제할 수 있습니다").first).to_be_visible()
    rows_fit(page, ctx, dialog)
    shot(page, ctx, "mcp-dirty")
    return dialog


def open_fork(page, dialog):
    dialog.get_by_role("button", name="이 에이전트 전용으로 분리").click()
    confirm = page.get_by_role("dialog", name="프로필 분리")
    expect(confirm.get_by_role("button", name="취소")).to_be_focused()
    return confirm


def fork_dialog(page, ctx):
    dialog = mcp(page, ctx)
    mcp_rows(dialog)
    open_fork(page, dialog)
    shot(page, ctx, "mcp-fork")
    return page.locator("body")


def mcp_states(page, ctx):
    dialog = mcp(page, ctx, "&mcpState=unmanaged")
    expect(mcp_rows(dialog).locator("[data-node-id]")).to_have_count(2)
    unmanaged = dialog.get_by_text("MCP를 중앙에서 관리하지 않는 노드: node-b")
    expect(unmanaged).to_be_visible()
    assert abs(left(unmanaged) - left(mcp_rows(dialog))) <= 1, "관리하지 않는 노드 줄의 시작선이 어긋남"
    rows_fit(page, ctx, dialog)
    shot(page, ctx, "mcp-unmanaged")
    dialog = mcp(page, ctx, "&mcpState=forbidden")
    expect(dialog.get_by_text("관리자만 볼 수 있습니다.")).to_be_visible()
    expect(dialog.get_by_test_id("agent-mcp-nodes")).to_have_count(0)
    shot(page, ctx, "mcp-forbidden")
    return dialog


def bundle_focus(page, dialog):
    first, second = "공통 지침과 긴 이름을 가진 검수용 번들", "실행 조건"
    button = lambda label: dialog.get_by_role("button", name=label, exact=True)
    button(f"{first} 아래로").click()
    expect(button(f"{first} 위로")).to_be_focused()
    button(f"{first} 위로").click()
    expect(button(f"{first} 아래로")).to_be_focused()
    button(f"{first} 제거").click()
    expect(button(f"{second} 제거")).to_be_focused()
    button(f"{second} 제거").click()
    select = dialog.get_by_label("추가할 번들", exact=True)
    expect(select).to_be_focused()
    select.select_option(second)
    button("번들 추가").click()
    expect(select).to_be_focused()
    footer(dialog).get_by_role("button", name="버리기").click()


def focus_after_action(page, ctx):
    dialog = instructions(page, ctx, GROUPS)
    bundle_focus(page, dialog)
    nodes = show_assembly(dialog)
    expect(toggle(nodes, "sample-node")).to_be_focused()
    page.keyboard.press("Enter")
    expect(toggle(nodes, "sample-node")).to_have_attribute("aria-expanded", "true")
    expect(toggle(nodes, "sample-node")).to_be_focused()

    open_tab(page, dialog, "tools")
    listing = tool_list(dialog)
    listing.get_by_role("button", name="Write 빼기", exact=True).click()
    expect(listing.get_by_role("button", name="Edit 빼기", exact=True)).to_be_focused()
    add = listing.get_by_role("textbox", name="금지 도구에 추가할 도구")
    add.fill("WebFetch")
    listing.get_by_role("button", name="금지 도구: 도구 추가").click()
    expect(add).to_be_focused()
    expect(add).to_have_value("")
    expect(listing.locator('[data-tool="WebFetch"]')).to_be_visible()
    expect(footer(dialog)).to_contain_text("도구와 권한 1곳")
    footer(dialog).get_by_role("button", name="버리기").click()
    expect(footer(dialog).get_by_role("button", name="완료")).to_be_focused()

    open_tab(page, dialog, "mcp")
    mcp_rows(dialog)
    confirm = open_fork(page, dialog)
    page.keyboard.press("Escape")
    expect(confirm).to_have_count(0)
    expect(dialog).to_be_visible()
    select = dialog.get_by_role("combobox", name="sample-node MCP 프로필", exact=True)
    expect(select).to_be_focused()
    confirm = open_fork(page, dialog)
    confirm.get_by_role("button", name="분리", exact=True).click()
    expect(confirm).to_have_count(0)
    expect(dialog.get_by_role("status").filter(has_text="프로필을 분리했습니다.")).to_be_visible()
    expect(select).to_be_focused()
    choose_profile(page, dialog, "sample-node", LONG_MCP)
    expect(select).to_be_focused()
    footer(dialog).get_by_role("button", name="저장", exact=True).click()
    expect(footer(dialog)).to_contain_text("프로필을 저장했습니다.")
    expect(footer(dialog).get_by_role("button", name="완료")).to_be_focused()
    return dialog


def keyboard(page, ctx):
    dialog = tools(page, ctx)
    listing = tool_list(dialog)
    listing.get_by_role("searchbox").focus()
    page.keyboard.press("Tab")
    add = listing.get_by_role("textbox", name="금지 도구에 추가할 도구")
    expect(add).to_be_focused()
    add.press_sequentially("Task")
    page.keyboard.press("Enter")
    expect(listing.locator('[data-tool="Task"]')).to_be_visible()
    expect(add).to_be_focused()
    page.keyboard.press("Tab")
    expect(listing.get_by_role("button", name="금지 도구: 도구 추가")).to_be_focused()
    page.keyboard.press("Tab")
    expect(group_head(listing, "내장 도구")).to_be_focused()
    page.keyboard.press("Enter")
    expect(group_head(listing, "내장 도구")).to_have_attribute("aria-expanded", "false")
    page.keyboard.press("Enter")
    page.keyboard.press("Tab")
    expect(listing.get_by_role("button", name="Write 빼기", exact=True)).to_be_focused()
    footer(dialog).get_by_role("button", name="버리기").click()

    open_tab(page, dialog, "mcp")
    rows = mcp_rows(dialog)
    toggle(rows, "sample-node").focus()
    page.keyboard.press("Tab")
    select = dialog.get_by_role("combobox", name="sample-node MCP 프로필", exact=True)
    expect(select).to_be_focused()
    page.keyboard.press("Enter")
    expect(page.get_by_role("option", name="연결 없음", exact=True)).to_be_visible()
    page.keyboard.press("Escape")
    expect(page.get_by_role("option", name="연결 없음", exact=True)).to_have_count(0)
    expect(dialog).to_be_visible()
    expect(select).to_be_focused()
    page.keyboard.press("Tab")
    expect(dialog.get_by_role("button", name="sample-node 프로필 내용 편집")).to_be_focused()

    open_tab(page, dialog, "instructions")
    show = dialog.get_by_role("button", name="조립 결과 보기")
    show.focus()
    page.keyboard.press("Enter")
    expect(toggle(dialog.get_by_test_id("agent-assembly-nodes"), "sample-node")).to_be_focused()
    show.focus()
    page.keyboard.press("Enter")
    expect(dialog.get_by_test_id("agent-assembly-nodes")).to_have_count(0)
    expect(show).to_be_focused()
    return dialog


def narrow_long(page, ctx):
    dialog = open_agent(page, ctx, "&longAgent=1&toolLimits=groups&longNode=1")
    open_tab(page, dialog, "instructions")
    nodes = show_assembly(dialog)
    toggle(nodes, "sample-node").click()
    expect(nodes.get_by_test_id("agent-context-assembly")).to_be_visible()
    rows_fit(page, ctx, dialog)
    shot(page, ctx, "long-instructions")
    open_tab(page, dialog, "tools")
    listing = tool_list(dialog)
    listing.get_by_role("textbox", name="금지 도구에 추가할 도구").fill("mcp__" + "very_long_server_name_" * 5 + "__list")
    listing.get_by_role("button", name="금지 도구: 도구 추가").click()
    for head in listing.locator("[data-tool-group] > button").all():
        if head.get_attribute("aria-expanded") == "false":
            head.click()
    rows_fit(page, ctx, dialog)
    shot(page, ctx, "long-tools")
    open_tab(page, dialog, "mcp")
    rows = mcp_rows(dialog)
    choose_profile(page, dialog, "sample-node", LONG_MCP)
    toggle(rows, "sample-node").click()
    expect(node_row(rows, "sample-node").locator(".agent-mcp-server").first).to_be_visible()
    rows_fit(page, ctx, dialog)
    shot(page, ctx, "long-mcp")
    return dialog


def loading(page, ctx):
    dialog = instructions(page, ctx, "&assemblyState=loading")
    nodes = show_assembly(dialog)
    expect(node_row(nodes, "sample-node").get_by_role("status")).to_contain_text("조립하는 중")
    expect(node_row(nodes, "node-b")).to_contain_text("연결 끊김")
    shot(page, ctx, "loading-assembly")
    dialog = mcp(page, ctx, "&mcpState=previewLoading")
    rows = mcp_rows(dialog)
    toggle(rows, "sample-node").click()
    expect(node_row(rows, "sample-node").locator("[data-slot=frame-loading]")).to_be_visible()
    shot(page, ctx, "loading-preview")
    dialog = mcp(page, ctx, "&mcpState=saving")
    choose_profile(page, dialog, "sample-node", LONG_MCP)
    save = footer(dialog).get_by_role("button", name=re.compile("^저장"))
    save.click()
    expect(save).to_be_disabled()
    expect(dialog.get_by_role("combobox", name="sample-node MCP 프로필", exact=True)).to_have_text(LONG_MCP)
    shot(page, ctx, "loading-save")
    return dialog


def failure(page, ctx):
    dialog = instructions(page, ctx, "&assemblyState=failure")
    nodes = show_assembly(dialog)
    expect(node_row(nodes, "sample-node").get_by_role("alert")).to_contain_text("노드에 연결하지 못했습니다.")
    expect(node_row(nodes, "node-b").get_by_role("alert")).to_have_count(0)
    rows_fit(page, ctx, dialog)
    shot(page, ctx, "failure-assembly")
    page.evaluate("history.replaceState(null, '', '/dialogues?sample=settings')")
    node_row(nodes, "sample-node").get_by_role("button", name="다시 시도").click()
    expect(node_row(nodes, "sample-node")).to_contain_text(re.compile(r"들어감 \d+"))
    expect(toggle(nodes, "sample-node")).to_be_focused()

    for state, message, name in (("failure", "MCP 연결을 저장하지 못했습니다.", "failure-mcp"),
                                 ("conflict", "다른 곳에서 변경됐습니다.", "failure-conflict")):
        dialog = mcp(page, ctx, f"&mcpState={state}")
        choose_profile(page, dialog, "sample-node", LONG_MCP)
        footer(dialog).get_by_role("button", name="저장", exact=True).click()
        expect(footer(dialog).get_by_role("alert")).to_contain_text(message)
        expect(dialog.get_by_role("combobox", name="sample-node MCP 프로필", exact=True)).to_have_text(LONG_MCP)
        expect(footer(dialog)).to_contain_text("MCP 1곳")
        save = footer(dialog).get_by_role("button", name="저장", exact=True)
        if state == "conflict":
            expect(save).to_be_disabled()
            expect(footer(dialog).get_by_role("button", name="새로 읽기")).to_be_focused()
        else:
            expect(save).to_be_enabled()
        shot(page, ctx, name)
    open_tab(page, dialog, "overview")
    open_tab(page, dialog, "mcp")
    expect(footer(dialog).get_by_role("alert")).to_contain_text("다른 곳에서 변경됐습니다.")
    page.evaluate("history.replaceState(null, '', '/dialogues?sample=settings')")
    footer(dialog).get_by_role("button", name="새로 읽기").click()
    expect(footer(dialog).get_by_role("alert")).to_have_count(0)
    expect(footer(dialog).get_by_role("button", name="저장", exact=True)).to_be_focused()
    footer(dialog).get_by_role("button", name="저장", exact=True).click()
    expect(footer(dialog)).to_contain_text("프로필을 저장했습니다.")
    return dialog


def resize(page, ctx):
    dialog = tools(page, ctx)
    listing = tool_list(dialog)
    add = listing.get_by_role("textbox", name="금지 도구에 추가할 도구")
    add.fill("저장 전 입력")
    group_head(listing, "Bash(…)").click()
    page.set_viewport_size({"width": 360, "height": 1000})
    expect(add).to_have_value("저장 전 입력")
    expect(group_head(listing, "Bash(…)")).to_have_attribute("aria-expanded", "true")
    rows_fit(page, ctx, dialog)
    shot(page, ctx, "resize-tools")
    page.set_viewport_size({"width": 1440, "height": 1000})
    open_tab(page, dialog, "mcp")
    rows = mcp_rows(dialog)
    choose_profile(page, dialog, "sample-node", LONG_MCP)
    toggle(rows, "sample-node").click()
    page.set_viewport_size({"width": 360, "height": 1000})
    expect(dialog.get_by_role("combobox", name="sample-node MCP 프로필", exact=True)).to_have_text(LONG_MCP)
    expect(toggle(rows, "sample-node")).to_have_attribute("aria-expanded", "true")
    expect(footer(dialog)).to_contain_text("MCP 1곳")
    rows_fit(page, ctx, dialog)
    shot(page, ctx, "resize-mcp")
    return dialog


def languages(language):
    def view(page, ctx):
        def agents(key, **values):
            return text(language, "agents", key, **values)

        dialog = open_agent(page, ctx, "&toolLimits=groups", language=language, nav=text(language, "settings", "tabs.agents.shortLabel"))
        tabs = dialog.locator("#agent-profile-tabs [role=tab]")
        tabs.nth(2).click()
        dialog.get_by_role("button", name=agents("assembly.show"), exact=True).click()
        nodes = dialog.get_by_test_id("agent-assembly-nodes")
        expect(node_row(nodes, "node-b")).to_contain_text(agents("node.disconnected"))
        rows_fit(page, ctx, dialog)
        shot(page, ctx, f"lang-{language}-instructions")
        tabs.nth(3).click()
        expect(dialog.get_by_test_id("tool-list-disallowed")).to_be_visible()
        scope_lines(page, dialog)
        rows_fit(page, ctx, dialog)
        dialog.get_by_test_id("tool-list-disallowed").scroll_into_view_if_needed()
        shot(page, ctx, f"lang-{language}-tools")
        tabs.nth(4).click()
        expect(dialog.get_by_text(agents("mcpTab.editInSettings"))).to_be_visible()
        head_link_at_edge(page, dialog, one_line=language == "ko")
        toggle(mcp_rows(dialog), "sample-node").click()
        expect(dialog.locator(".agent-mcp-server").first).to_be_visible()
        rows_fit(page, ctx, dialog)
        shot(page, ctx, f"lang-{language}-mcp")
        return dialog
    return view


def review_samples(page, ctx):
    fake = Fake(user_prefs={"wallpaper": {"mode": "bokeh"}, "uploaded": False})
    page.route("**/api/**", fake.handle)
    page.route("**/cogito/**", fake.handle)
    page.add_init_script(f"localStorage.setItem('soul-language', 'ko'); localStorage.setItem('ls.webglGlass', '0'); localStorage.setItem('soul-dashboard-theme', '{ctx['theme']}')")
    page.add_init_script(NO_SERVICE_WORKER)
    page.goto(f"{ctx['base_url']}/components", wait_until="domcontentloaded")
    listing = page.locator('[data-component="ToolList"]')
    rows = page.locator('[data-component="AgentNodeRow"]')
    expect(listing).to_be_visible(timeout=120000)
    expect(rows).to_be_visible()
    toggle(rows, "node-a").click()
    listing.scroll_into_view_if_needed()
    shot(page, ctx, "review-tool-list")
    rows.scroll_into_view_if_needed()
    shot(page, ctx, "review-node-row")
    return rows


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
        {"rule": "contrast", "selector": ".agent-mcp-server [data-slot='badge']", "why": "대상 밖 기존 결함: 공용 Badge info 변형의 라이트 대비(4.31:1)"},
    ]
    assembly_view = [{"rule": "contrast", "selector": "[data-testid='agent-context-assembly'] section p, [data-testid='agent-context-assembly'] section button span",
                      "why": "대상 밖 기존 결함: 조립 보기의 스킬 목록 흐린 글 대비(3.88:1부터 4.24:1). 이 단위는 조립 보기를 노드 줄 안으로 옮기기만 함"}]
    expected_errors = [{"rule": "console-error", "selector": "console", "why": "견본이 일부러 실패 응답(403, 409, 500, 503)을 돌려줌"}]
    behind = [{"rule": rule, "selector": ".config-dialog *", "why": "분리 확인 창이 뒤의 설정 창을 덮고 흐리게 하는 것은 의도한 겹침"} for rule in ("overlap", "contrast")]
    behind.append({"rule": "contrast", "selector": "[data-slot='dialog-description'], [data-slot='dialog-footer'] button", "why": "대상 밖 기존 결함: 공용 확인 창 설명 글과 Button 기본 변형의 대비"})
    outside_new = "#components-controls :not([data-component='ToolList'] *, [data-component='AgentNodeRow'] *)"
    other_samples = [{"rule": rule, "selector": selector, "why": "대상 밖: 검수 창의 다른 견본에 있는 기존 결함. 새 견본 안은 그대로 검사한다"}
                     for rule, selector in (("contrast", outside_new), ("clipped-text", outside_new), ("console-error", "console"))]
    extras = {instructions_tab: assembly_view, mcp_tab: expected_errors, mcp_states: expected_errors, failure: expected_errors + assembly_view,
              narrow_long: assembly_view, focus_after_action: assembly_view, keyboard: assembly_view, fork_dialog: behind, review_samples: other_samples,
              assembly_counts: assembly_view, note_alignment: expected_errors + behind + assembly_view}
    both = [1440, 360]
    themes = ["light", "dark"]
    states = [
        ("instructions", instructions_tab, both, themes),
        ("assembly-counts", assembly_counts, both, ["light"]),
        ("bundle-align", bundle_alignment, both, themes),
        ("note-align", note_alignment, both, ["light"]),
        ("tools", tools_tab, both, themes),
        ("mcp", mcp_tab, both, themes),
        ("mcp-dirty", mcp_dirty, both, themes),
        ("mcp-fork", fork_dialog, both, themes),
        ("mcp-states", mcp_states, both, ["light"]),
        *[(f"lang-{language}", languages(language), [1440, 1024, 360], ["light"]) for language in TAB_LANGUAGES],
        ("focus-14", focus_after_action, [1440], ["light"]),
        ("keyboard-15", keyboard, [1440], ["light"]),
        ("overflow-16", narrow_long, [360], themes),
        ("loading-13", loading, both, ["light"]),
        ("failure-17", failure, both, ["light"]),
        ("resize-18", resize, [1440], ["light"]),
        ("review-samples", review_samples, [1440, 360], ["light"]),
    ]
    for name, fn, widths, state_themes in states:
        probe.state(name, fn, widths=widths, themes=state_themes, allow=allow + extras.get(fn, []))
