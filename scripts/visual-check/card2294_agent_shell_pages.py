#!/usr/bin/env python3
"""에이전트 설정 프로브가 함께 쓰는 화면 열기, 찾기, 넘침 검사."""
from __future__ import annotations

import re

from playwright.sync_api import expect

from settings_toolbar_fakes import Fake

NO_SERVICE_WORKER = """Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: {
  addEventListener() {}, removeEventListener() {}, register: async () => ({ update: async () => {}, addEventListener() {} })
}});"""
TABS = ["overview", "execution", "instructions", "tools", "mcp", "nodes"]
OVERFLOW = """root => [...root.querySelectorAll('.config-detail, .agent-detail, .agent-panel, aside, [data-slot=dialog-footer]')]
  .filter(element => element.clientWidth > 0 && element.scrollWidth > element.clientWidth + 1)
  .map(element => `${element.className} ${element.scrollWidth - element.clientWidth}px`)"""
CUT = """root => [...root.querySelectorAll('button, p, span, h3, strong, label, small')]
  .filter(element => element.childElementCount === 0 && element.clientWidth > 1 && element.scrollWidth > element.clientWidth + 1
    && getComputedStyle(element).textOverflow !== 'ellipsis' && !element.closest('.sr-only, .agent-tabs'))
  .map(element => element.textContent)"""


def narrow(page):
    return page.viewport_size["width"] < 1024


def open_agents(page, ctx, query="", language="ko", nav="에이전트", extra_routes=()):
    fake = Fake(user_prefs={"wallpaper": {"mode": "bokeh"}, "uploaded": False})
    page.route("**/api/**", fake.handle)
    page.route("**/cogito/**", fake.handle)
    page.route("**/api/bootstrap", lambda route: route.fulfill(json={}))
    for pattern, handler in extra_routes:
        page.route(pattern, handler)
    page.add_init_script(f"localStorage.setItem('soul-language', '{language}'); localStorage.setItem('ls.webglGlass', '0'); localStorage.setItem('soul-dashboard-theme', '{ctx['theme']}')")
    page.add_init_script(NO_SERVICE_WORKER)
    page.goto(f"{ctx['base_url']}/dialogues?sample=settings{query}", wait_until="domcontentloaded")
    dialog = page.locator('[data-slot="dialog-popup"].config-dialog')
    expect(dialog.get_by_test_id("config-category-nav")).to_be_visible(timeout=30000)
    dialog.get_by_test_id("config-category-nav").locator("button").filter(has=page.get_by_text(nav, exact=True)).first.click()
    return dialog


def row(dialog, agent_id):
    return dialog.locator("[data-settings-list-row]").filter(has=dialog.page.get_by_text(agent_id, exact=True))


def footer(dialog):
    return dialog.locator('[data-slot="dialog-footer"]')


def tab(dialog, name):
    return dialog.locator("#agent-profile-tabs").get_by_role("tab", name=re.compile(rf"^{name}"))


def open_agent(page, ctx, query="", agent_id="agent-q", **locale):
    dialog = open_agents(page, ctx, query, **locale)
    expect(row(dialog, agent_id)).to_be_visible()
    row(dialog, agent_id).click()
    expect(dialog.locator("#agent-profile-tabs")).to_be_visible()
    return dialog


def open_tab(page, dialog, tab_id):
    names = {"overview": "개요", "execution": "실행", "instructions": "지침", "tools": "도구", "mcp": "MCP", "nodes": "노드"}
    tab(dialog, names[tab_id]).click()
    expect(tab(dialog, names[tab_id])).to_have_attribute("aria-selected", "true")


def fits(page, dialog):
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    wide = dialog.evaluate(OVERFLOW)
    assert not wide, f"가로 넘침 {wide}"
    cut = dialog.evaluate(CUT)
    assert not cut, f"말줄임 없이 잘린 글 {cut}"


def shot(page, ctx, name):
    page.screenshot(path=str(ctx["out"] / f"{name}-{ctx['width']}-{ctx['theme']}.png"), animations="disabled")
