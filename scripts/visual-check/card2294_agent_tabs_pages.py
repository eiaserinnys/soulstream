#!/usr/bin/env python3
"""지침, 도구와 권한, MCP 탭 프로브가 함께 쓰는 화면 열기와 상태 확인."""
from __future__ import annotations

from playwright.sync_api import expect

from card2294_agent_shell_pages import fits, open_agent, open_tab

GROUPS = "&toolLimits=groups"
LONG_MCP = "여러 노드가 함께 쓰는 아주 긴 이름의 검수용 MCP 프로필"


def instructions(page, ctx, query=""):
    dialog = open_agent(page, ctx, query)
    open_tab(page, dialog, "instructions")
    expect(dialog.get_by_role("button", name="번들 관리")).to_be_visible()
    return dialog


def show_assembly(dialog):
    dialog.get_by_role("button", name="조립 결과 보기").click()
    nodes = dialog.get_by_test_id("agent-assembly-nodes")
    expect(nodes.locator("[data-node-id]")).to_have_count(2)
    return nodes


def node_row(scope, node_id):
    return scope.locator(f'[data-node-id="{node_id}"]')


def toggle(scope, node_id):
    return node_row(scope, node_id).locator("button.agent-node-toggle")


def tools(page, ctx, query=GROUPS):
    dialog = open_agent(page, ctx, query)
    open_tab(page, dialog, "tools")
    expect(dialog.get_by_test_id("tool-list-disallowed")).to_be_visible()
    return dialog


def tool_list(dialog, name="disallowed"):
    return dialog.get_by_test_id(f"tool-list-{name}")


def group_head(listing, title):
    return listing.locator(f'[data-tool-group="{title}"] > button')


def mcp(page, ctx, query=""):
    dialog = open_agent(page, ctx, query)
    open_tab(page, dialog, "mcp")
    return dialog


def mcp_rows(dialog):
    rows = dialog.get_by_test_id("agent-mcp-nodes")
    expect(rows).to_be_visible()
    return rows


def choose_profile(page, dialog, node_id, name):
    dialog.get_by_role("combobox", name=f"{node_id} MCP 프로필", exact=True).click()
    page.get_by_role("option", name=name, exact=True).click()
    expect(dialog.get_by_role("combobox", name=f"{node_id} MCP 프로필", exact=True)).to_have_text(name)


def rows_fit(page, ctx, dialog):
    fits(page, dialog)
    wide = dialog.evaluate("""root => [...root.querySelectorAll('.agent-node-row, .agent-bundle-row, .agent-tool-list, .agent-tool-chip, .agent-mcp-server')]
      .filter(element => element.getBoundingClientRect().right > root.getBoundingClientRect().right + 1 || element.scrollWidth > element.clientWidth + 1)
      .map(element => `${element.className} ${element.textContent.slice(0, 60)}`)""")
    assert not wide, f"줄 넘침 {wide}"
