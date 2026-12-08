#!/usr/bin/env python3
"""설정 창 폭에서 여섯 탭이 언어마다 바뀐 점 0개와 5개로 모두 보이는지 검사한다."""
from __future__ import annotations

import json
from pathlib import Path

from playwright.sync_api import expect

from card2294_agent_shell_pages import footer, open_agent, shot

LOCALES = Path(__file__).resolve().parents[2] / "packages/i18n/src/locales"
TAB_FIT_WIDTHS = [1024, 1280, 1440]
TAB_LANGUAGES = ["ko", "en", "ja", "zh-Hans"]
MEASURE = """strip => {
  const left = strip.getBoundingClientRect().left;
  const tabs = [...strip.querySelectorAll('[role=tab]')];
  const lines = tab => { const range = document.createRange(); range.selectNodeContents(tab.firstChild); return range.getClientRects().length; };
  return {
    height: strip.offsetHeight,
    labels: tabs.map(tab => tab.textContent),
    hidden: tabs.filter(tab => tab.getBoundingClientRect().right - left > strip.clientWidth + 0.5).map(tab => tab.textContent),
    broken: tabs.filter(tab => lines(tab) !== 1 || tab.scrollWidth > tab.clientWidth + 1).map(tab => tab.textContent),
  };
}"""


def text(language, namespace, key, **values):
    node = json.loads((LOCALES / language / f"{namespace}.json").read_text(encoding="utf-8"))
    for part in key.split("."):
        node = node[part]
    for name, value in values.items():
        node = node.replace("{{" + name + "}}", str(value))
    return node


def change_five_tabs(page, dialog, language):
    def agents(key):
        return text(language, "agents", key)

    tabs = dialog.locator("#agent-profile-tabs [role=tab]")
    tabs.nth(0).click()
    dialog.get_by_label(agents("profile.name"), exact=True).fill("바뀐 이름")
    tabs.nth(1).click()
    dialog.get_by_label(agents("profile.execution.maxTurns"), exact=True).fill("30")
    tabs.nth(2).click()
    dialog.get_by_role("button", name=agents("context.addSource"), exact=True).click()
    tabs.nth(3).click()
    dialog.get_by_role("combobox", name=agents("profile.toolLimit.permissionMode"), exact=True).click()
    page.get_by_role("option", name="plan", exact=True).click()
    tabs.nth(5).click()
    dialog.get_by_role("button", name=agents("profile.binding.add"), exact=True).click()
    tabs.nth(0).click()
    expect(dialog.locator("#agent-profile-tabs .agent-tab-dot")).to_have_count(5)


def tabs_fit(language):
    def view(page, ctx):
        full = text(language, "agents", "editor.tab.tools")
        dialog = open_agent(page, ctx, language=language, nav=text(language, "settings", "tabs.agents.shortLabel"))
        strip = dialog.locator("#agent-profile-tabs [role=tablist]")
        clean = strip.evaluate(MEASURE)
        change_five_tabs(page, dialog, language)
        dirty = strip.evaluate(MEASURE)
        for dots, measured in ((0, clean), (5, dirty)):
            assert not measured["hidden"], f"{language} {ctx['width']} 점 {dots}개: 탭 줄 밖 {measured['hidden']}"
            assert not measured["broken"], f"{language} {ctx['width']} 점 {dots}개: 줄바꿈이나 잘림 {measured['broken']}"
            if language != "en":
                assert measured["labels"][3] == full, measured["labels"]
        assert clean["height"] == dirty["height"], (clean["height"], dirty["height"])
        expect(footer(dialog)).to_contain_text(text(language, "agents", "editor.tabChanges", tab=full, count=1))
        shot(page, ctx, f"tabs-{language}")
        return dialog
    return view
