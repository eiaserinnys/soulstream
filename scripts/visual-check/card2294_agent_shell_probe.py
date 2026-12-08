#!/usr/bin/env python3
"""설정 창 에이전트 탭의 목록, 여섯 탭, 모델 고르기, 저장 줄, 이동 확인, 삭제, 좁은 폭 전환을 설정 견본으로 확인한다."""
from __future__ import annotations

import atexit
import re
import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2294_agent_shell_fields import MOVED_ROWS, added_row_focus, assembly_loading, incomplete_binding
from card2294_agent_shell_pages import NO_SERVICE_WORKER, TABS, fits, footer, narrow, open_agent, open_agents, open_tab, row, shot, tab
from card2294_agent_shell_tabs import TAB_FIT_WIDTHS, TAB_LANGUAGES, tabs_fit
from settings_i18n import start_vite
from settings_toolbar_fakes import Fake


def stop(process):
    process.terminate()
    process.wait(timeout=20)


def agent_list(page, ctx):
    dialog = open_agents(page, ctx)
    expect(row(dialog, "agent-q")).to_be_visible()
    dots = row(dialog, "agent-q").get_by_role("img")
    expect(dots).to_have_count(2)
    expect(row(dialog, "agent-q").get_by_role("img", name="sample-node")).to_have_attribute("data-state", "on")
    expect(row(dialog, "agent-q").get_by_role("img", name="node-b")).to_have_attribute("data-state", "off")
    search = dialog.get_by_role("searchbox")
    expect(search).to_have_attribute("placeholder", re.compile(r"^\d+개 중 찾기$"))
    if narrow(page):
        expect(dialog.locator("#agent-profile-tabs")).to_be_hidden()
    fits(page, dialog)
    shot(page, ctx, "list")
    return dialog


def tab_view(tab_id):
    def view(page, ctx):
        dialog = open_agent(page, ctx)
        open_tab(page, dialog, tab_id)
        expect(dialog.locator("[data-slot=frame-loading]")).to_have_count(0)
        if tab_id == "instructions":
            expect(dialog.get_by_test_id("agent-context-assembly")).to_be_visible()
        if tab_id == "overview":
            expect(dialog.get_by_role("heading", name="검수 프로필")).to_be_visible()
            expect(dialog.get_by_text("agent-q · 2곳에서 실행")).to_be_visible()
        expect(dialog.get_by_role("combobox", name="실행 노드")).to_have_count(1 if tab_id in ("instructions", "mcp") else 0)
        fits(page, dialog)
        if tab_id in MOVED_ROWS:
            MOVED_ROWS[tab_id](page, ctx, dialog)
        shot(page, ctx, f"tab-{tab_id}")
        return dialog
    return view


def open_picker(page, dialog):
    dialog.get_by_role("button", name="모델", exact=True).click()
    popup = page.get_by_test_id("model-preset-popup")
    expect(popup.locator('button[data-preset-id="sample-flash"]')).to_be_visible()
    return popup


def popup_fits(page, popup):
    box = popup.bounding_box()
    viewport = page.viewport_size
    assert box["x"] >= 0 and box["x"] + box["width"] <= viewport["width"], box
    assert box["y"] >= 0 and box["y"] + box["height"] <= viewport["height"], box
    assert popup.evaluate("el => el.scrollWidth <= el.clientWidth + 1")


def model_picker(page, ctx):
    dialog = open_agent(page, ctx)
    open_tab(page, dialog, "execution")
    popup = open_picker(page, dialog)
    expect(popup.get_by_role("group")).to_have_count(2)
    flash = popup.locator('button[data-preset-id="sample-flash"]')
    expect(flash).to_be_enabled()
    expect(flash).to_contain_text("월 한도 소진")
    expect(popup.locator('button[data-preset-id="sample-a"]').get_by_role("img")).to_have_count(2)
    popup_fits(page, popup)
    shot(page, ctx, "picker")
    popup.get_by_role("searchbox").fill("flash")
    expect(popup.locator("button[data-preset-id]")).to_have_count(1)
    shot(page, ctx, "picker-search")
    popup.get_by_role("searchbox").fill("")
    return page.locator("body")


def make_dirty(page, dialog):
    open_tab(page, dialog, "tools")
    dialog.get_by_role("combobox", name="권한 모드").click()
    page.get_by_role("option", name="plan", exact=True).click()
    open_tab(page, dialog, "execution")
    dialog.get_by_label("최대 턴").fill("30")
    expect(footer(dialog)).to_contain_text("실행 1곳, 도구와 권한 1곳")


def half_width_buttons(page, dialog):
    discard = footer(dialog).get_by_role("button", name="버리기", exact=True).bounding_box()
    save = footer(dialog).get_by_role("button", name="저장", exact=True).bounding_box()
    assert abs(discard["width"] - save["width"]) <= 1, (discard, save)
    assert abs(discard["y"] - save["y"]) <= 1, (discard, save)


def dirty(page, ctx):
    dialog = open_agent(page, ctx)
    make_dirty(page, dialog)
    expect(footer(dialog)).to_contain_text("바뀜")
    expect(tab(dialog, "실행").get_by_role("img", name="바뀜")).to_be_visible()
    expect(tab(dialog, "도구").get_by_role("img", name="바뀜")).to_be_visible()
    expect(dialog.get_by_role("button", name=re.compile("저장$"))).to_have_count(1)
    if page.viewport_size["width"] < 640:
        half_width_buttons(page, dialog)
    fits(page, dialog)
    shot(page, ctx, "dirty")
    return dialog


def to_other_row(page, dialog):
    if narrow(page):
        dialog.get_by_role("button", name="목록으로").click()
    row(dialog, "empty-sample").click()


def leave_confirm(page, ctx):
    dialog = open_agent(page, ctx)
    make_dirty(page, dialog)
    to_other_row(page, dialog)
    expect(footer(dialog)).to_contain_text("저장하지 않은 변경 2곳이 있어요.")
    expect(footer(dialog)).to_contain_text("소스 없는 프로필(으)로 옮기면 사라져요")
    fits(page, dialog)
    shot(page, ctx, "leave")
    return dialog


def open_delete(page, dialog):
    open_tab(page, dialog, "overview")
    dialog.get_by_role("button", name="에이전트 삭제").click()
    confirm = page.get_by_test_id("agent-delete-dialog")
    expect(confirm).to_be_visible()
    return confirm


def delete_dialog(page, ctx):
    dialog = open_agent(page, ctx)
    confirm = open_delete(page, dialog)
    expect(confirm).to_contain_text("검수 프로필 삭제")
    shot(page, ctx, "delete")
    return page.locator("body")


def narrow_switch(page, ctx):
    dialog = open_agents(page, ctx)
    expect(dialog.locator("#agent-profile-tabs")).to_be_hidden()
    row(dialog, "empty-sample").click()
    expect(dialog.locator("#agent-profile-tabs")).to_be_visible()
    expect(dialog.locator("[data-settings-list-row]").first).to_be_hidden()
    expect(tab(dialog, "도구")).to_have_text("도구")
    tab(dialog, "노드").scroll_into_view_if_needed()
    expect(tab(dialog, "노드")).to_be_in_viewport()
    shot(page, ctx, "narrow-detail")
    dialog.get_by_role("button", name="목록으로").click()
    expect(row(dialog, "empty-sample")).to_be_visible()
    shot(page, ctx, "narrow-list")
    return dialog


def new_agent(page, ctx):
    dialog = open_agents(page, ctx)
    dialog.get_by_role("button", name="새 에이전트").click()
    expect(dialog.get_by_role("heading", name="새 에이전트", exact=True)).to_be_visible()
    expect(dialog.get_by_label("에이전트 ID")).to_be_enabled()
    expect(tab(dialog, "MCP")).to_be_disabled()
    fits(page, dialog)
    shot(page, ctx, "new-agent")
    return dialog


def focus_after_action(page, ctx):
    dialog = open_agent(page, ctx)
    open_tab(page, dialog, "execution")
    expect(tab(dialog, "실행")).to_be_focused()
    trigger = dialog.get_by_role("button", name="모델", exact=True)
    popup = open_picker(page, dialog)
    expect(popup.get_by_role("searchbox")).to_be_focused()
    page.keyboard.press("Escape")
    expect(popup).to_have_count(0)
    expect(trigger).to_be_focused()
    popup = open_picker(page, dialog)
    popup.locator('button[data-preset-id="sample-flash"]').click()
    expect(trigger).to_be_focused()
    expect(trigger).to_have_text("sample-flash")
    footer(dialog).get_by_role("button", name="저장", exact=True).click()
    expect(footer(dialog)).to_contain_text("프로필을 저장했습니다.")
    expect(footer(dialog).get_by_role("button", name="완료")).to_be_focused()
    dialog.get_by_label("최대 턴").fill("31")
    footer(dialog).get_by_role("button", name="버리기").click()
    expect(footer(dialog).get_by_role("button", name="완료")).to_be_focused()
    dialog.get_by_label("최대 턴").fill("32")
    row(dialog, "empty-sample").click()
    expect(footer(dialog).get_by_role("button", name="계속 편집")).to_be_focused()
    footer(dialog).get_by_role("button", name="계속 편집").click()
    expect(row(dialog, "empty-sample")).to_be_focused()
    row(dialog, "empty-sample").click()
    footer(dialog).get_by_role("button", name="버리고 이동").click()
    expect(dialog.get_by_role("heading", name="소스 없는 프로필")).to_be_visible()
    expect(row(dialog, "empty-sample")).to_be_focused()
    confirm = open_delete(page, dialog)
    expect(confirm.get_by_role("button", name="취소")).to_be_focused()
    page.keyboard.press("Escape")
    expect(confirm).to_have_count(0)
    expect(dialog.get_by_role("button", name="에이전트 삭제")).to_be_focused()
    added_row_focus(page, dialog)
    page.set_viewport_size({"width": 360, "height": 1000})
    dialog.get_by_role("button", name="목록으로").click()
    expect(row(dialog, "empty-sample")).to_be_focused()
    row(dialog, "agent-q").click()
    expect(dialog.get_by_role("button", name="목록으로")).to_be_focused()
    open_tab(page, dialog, "execution")
    dialog.get_by_label("최대 턴").fill("34")
    dialog.get_by_role("button", name="목록으로").click()
    row(dialog, "empty-sample").click()
    footer(dialog).get_by_role("button", name="버리고 이동").click()
    expect(dialog.get_by_role("button", name="목록으로")).to_be_focused()
    page.set_viewport_size({"width": 1440, "height": 1000})
    confirm = open_delete(page, dialog)
    confirm.get_by_role("button", name="삭제", exact=True).click()
    expect(confirm).to_have_count(0)
    expect(row(dialog, "empty-sample")).to_have_count(0)
    expect(dialog.get_by_role("button", name="에이전트 삭제")).to_be_focused()
    return dialog


def keyboard(page, ctx):
    dialog = open_agent(page, ctx)
    dialog.get_by_role("searchbox").focus()
    page.keyboard.press("Tab")
    expect(dialog.get_by_role("button", name="새 에이전트")).to_be_focused()
    page.keyboard.press("Tab")
    expect(dialog.locator("[data-settings-list-row]").first).to_be_focused()
    open_tab(page, dialog, "execution")
    for name in ("지침", "도구", "MCP", "노드"):
        page.keyboard.press("Tab")
        expect(tab(dialog, name)).to_be_focused()
    page.keyboard.press("Tab")
    expect(dialog.get_by_role("button", name="모델", exact=True)).to_be_focused()
    page.keyboard.press("Enter")
    popup = page.get_by_test_id("model-preset-popup")
    expect(popup.get_by_role("searchbox")).to_be_focused()
    page.keyboard.press("ArrowDown")
    expect(popup.locator('button[data-preset-id=""]')).to_be_focused()
    page.keyboard.press("ArrowDown")
    expect(popup.locator("button[data-preset-id]").nth(1)).to_be_focused()
    page.keyboard.press("Escape")
    expect(popup).to_have_count(0)
    expect(dialog).to_be_visible()
    dialog.get_by_label("최대 턴").fill("30")
    row(dialog, "empty-sample").click()
    page.keyboard.press("Tab")
    expect(footer(dialog).get_by_role("button", name="버리고 이동")).to_be_focused()
    page.keyboard.press("Tab")
    expect(footer(dialog).get_by_role("button", name="저장하고 이동")).to_be_focused()
    page.keyboard.press("Escape")
    expect(dialog).to_be_visible()
    expect(footer(dialog)).to_contain_text("실행 1곳")
    expect(row(dialog, "empty-sample")).to_be_focused()
    page.keyboard.press("Escape")
    expect(footer(dialog).get_by_role("alert")).to_contain_text("창을 닫으면 에이전트 변경 1곳이 사라집니다.")
    return dialog


def narrow_long(page, ctx):
    dialog = open_agents(page, ctx, "&longAgent=1")
    long_id = "sample-agent-with-a-very-long-identifier-for-narrow-width-review"
    expect(row(dialog, long_id)).to_be_visible()
    fits(page, dialog)
    shot(page, ctx, "long-list")
    row(dialog, long_id).click()
    for tab_id in TABS:
        open_tab(page, dialog, tab_id)
        expect(dialog.locator("[data-slot=frame-loading]")).to_have_count(0)
        fits(page, dialog)
    open_tab(page, dialog, "execution")
    popup = open_picker(page, dialog)
    popup_fits(page, popup)
    shot(page, ctx, "long-picker")
    page.keyboard.press("Escape")
    make_dirty(page, dialog)
    open_tab(page, dialog, "overview")
    dialog.get_by_label("이름", exact=True).fill("바뀐 이름")
    dialog.get_by_role("button", name="별칭 추가").click()
    open_tab(page, dialog, "nodes")
    dialog.get_by_label("작업 폴더 1").fill("/workspace/" + "very-long-folder-name-" * 6)
    fits(page, dialog)
    half_width_buttons(page, dialog)
    shot(page, ctx, "long-dirty")
    dialog.get_by_role("button", name="목록으로").click()
    row(dialog, "agent-q").click()
    fits(page, dialog)
    for name in ("계속 편집", "버리고 이동", "저장하고 이동"):
        box = footer(dialog).get_by_role("button", name=name).bounding_box()
        assert box["x"] >= 0 and box["x"] + box["width"] <= ctx["width"], (name, box)
    shot(page, ctx, "long-leave")
    return dialog


def loading(page, ctx):
    dialog = open_agents(page, ctx, "&profileList=loading")
    expect(dialog.locator(".config-detail [data-slot=frame-loading]")).to_be_visible()
    shot(page, ctx, "loading")
    return assembly_loading(page, ctx)


def failure(page, ctx):
    dialog = open_agents(page, ctx, "&profileList=failure")
    expect(dialog.get_by_role("alert")).to_contain_text("에이전트 목록을 불러오지 못했습니다.")
    expect(dialog.get_by_role("button", name="다시 시도")).to_be_visible()
    shot(page, ctx, "failure-list")
    page.evaluate("history.replaceState(null, '', '/dialogues?sample=settings')")
    dialog.get_by_role("button", name="다시 시도").click()
    expect(row(dialog, "agent-q")).to_be_visible()

    page.evaluate("history.replaceState(null, '', '/dialogues?sample=settings&presetState=failure')")
    row(dialog, "empty-sample").click()
    row(dialog, "agent-q").click() if not narrow(page) else None
    open_tab(page, dialog, "execution")
    dialog.get_by_role("button", name="모델", exact=True).click()
    popup = page.get_by_test_id("model-preset-popup")
    if popup.get_by_role("alert").count() == 0:
        page.keyboard.press("Escape")
        page.goto(f"{ctx['base_url']}/dialogues?sample=settings&presetState=failure", wait_until="domcontentloaded")
        dialog.get_by_test_id("config-category-nav").get_by_role("button", name="에이전트", exact=True).click()
        row(dialog, "agent-q").click()
        open_tab(page, dialog, "execution")
        dialog.get_by_role("button", name="모델", exact=True).click()
    expect(popup.get_by_role("alert")).to_contain_text("sample-usage-node 목록을 읽지 못했습니다.")
    expect(popup.locator('button[data-preset-id="sample-sol"]')).to_be_visible()
    shot(page, ctx, "failure-presets")
    page.evaluate("history.replaceState(null, '', '/dialogues?sample=settings&profileSave=failure')")
    popup.get_by_role("button", name="다시 시도").click()
    expect(popup.locator('button[data-preset-id="sample-flash"]')).to_be_visible()
    page.keyboard.press("Escape")

    dialog.get_by_label("최대 턴").fill("33")
    footer(dialog).get_by_role("button", name="저장", exact=True).click()
    expect(footer(dialog).get_by_role("alert")).to_contain_text("프로필을 저장하지 못했습니다.")
    expect(dialog.get_by_label("최대 턴")).to_have_value("33")
    expect(footer(dialog).get_by_role("button", name="저장", exact=True)).to_be_focused()
    shot(page, ctx, "failure-save")
    footer(dialog).get_by_role("button", name="버리기").click()

    page.evaluate("history.replaceState(null, '', '/dialogues?sample=settings&profileDelete=conflict')")
    confirm = open_delete(page, dialog)
    confirm.get_by_role("button", name="삭제", exact=True).click()
    expect(confirm.get_by_role("alert")).to_contain_text("다른 사용자가 먼저 수정했습니다.")
    shot(page, ctx, "failure-delete")
    confirm.get_by_role("button", name="최신 버전 다시 불러오기").click()
    expect(confirm).to_have_count(0)
    expect(dialog.get_by_role("heading", name="검수 프로필")).to_be_visible()
    incomplete_binding(page, ctx, dialog)
    return dialog


def resize(page, ctx):
    dialog = open_agents(page, ctx)
    open_tab(page, dialog, "overview")
    field = dialog.get_by_label("이름", exact=True)
    field.fill("저장 전 이름")
    page.set_viewport_size({"width": 360, "height": 1000})
    expect(field).to_have_value("저장 전 이름")
    expect(field).to_be_visible()
    expect(tab(dialog, "도구")).to_have_text("도구")
    half_width_buttons(page, dialog)
    fits(page, dialog)
    shot(page, ctx, "resize-narrow")
    page.set_viewport_size({"width": 1440, "height": 1000})
    expect(field).to_have_value("저장 전 이름")
    expect(tab(dialog, "도구")).to_have_text("도구와 권한")
    expect(row(dialog, "agent-q")).to_be_visible()
    open_tab(page, dialog, "execution")
    popup = open_picker(page, dialog)
    page.set_viewport_size({"width": 360, "height": 1000})
    page.wait_for_function("""() => {
      const box = document.querySelector('[data-testid=model-preset-popup]').closest('[data-slot=popover-popup]').getBoundingClientRect();
      return box.left >= 0 && box.right <= innerWidth;
    }""", timeout=15000)
    popup_fits(page, popup)
    shot(page, ctx, "resize-picker")
    return page.locator("body")


def review_samples(page, ctx):
    fake = Fake(user_prefs={"wallpaper": {"mode": "bokeh"}, "uploaded": False})
    page.route("**/api/**", fake.handle)
    page.route("**/cogito/**", fake.handle)
    page.add_init_script(f"localStorage.setItem('soul-language', 'ko'); localStorage.setItem('ls.webglGlass', '0'); localStorage.setItem('soul-dashboard-theme', '{ctx['theme']}')")
    page.add_init_script(NO_SERVICE_WORKER)
    page.goto(f"{ctx['base_url']}/components", wait_until="domcontentloaded")
    sample = page.locator('[data-component="SettingsSaveBar"]')
    expect(sample).to_be_visible(timeout=30000)
    expect(page.locator('[data-component="ModelPresetPicker"]')).to_be_visible()
    expect(page.locator('[data-component="AgentTabs"]')).to_be_visible()
    sample.scroll_into_view_if_needed()
    shot(page, ctx, "review-samples")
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
        {"rule": "contrast", "selector": ".agent-save-actions button, .agent-delete-row button, [data-testid='agent-delete-dialog'] [data-slot='dialog-footer'] button, .config-discard button, .config-discard p", "why": "대상 밖 기존 결함: 공용 Button 기본, destructive 변형과 설정 창 닫기 확인 글의 대비(옛 저장, 버리기 단추와 같음)"},
    ]
    expected_errors = [{"rule": "console-error", "selector": "console", "why": "견본이 일부러 실패 응답(409, 500, 503)을 돌려줌"}]
    covered = "펼친 팝오버가 뒤에 있는 칸을 덮는 것은 의도한 겹침. 칸 자체는 tab-execution 상태가 본다"
    popover = [{"rule": rule, "selector": "#agent-profile-pane-panel *", "why": covered} for rule in ("overlap", "contrast")]
    behind = [{"rule": rule, "selector": ".config-dialog *", "why": "삭제 확인 창이 뒤의 설정 창을 덮고 흐리게 하는 것은 의도한 겹침"} for rule in ("overlap", "contrast")]
    outside_new = "#components-controls :not([data-component='ModelPresetPicker'] *, [data-component='AgentTabs'] *, [data-component='SettingsSaveBar'] *)"
    other_samples = [{"rule": rule, "selector": selector, "why": "대상 밖: 검수 창의 다른 견본에 있는 기존 결함. 새 견본 안은 그대로 검사한다"}
                     for rule, selector in (("contrast", outside_new),
                                            ("clipped-text", outside_new),
                                            ("console-error", "console"))]
    extras = {model_picker: popover, resize: popover, failure: expected_errors, delete_dialog: behind, review_samples: other_samples}
    both = [1440, 360]
    themes = ["light", "dark"]
    states = [
        ("list", agent_list, both, themes),
        *[(f"tab-{tab_id}", tab_view(tab_id), both, themes) for tab_id in TABS],
        *[(f"tabs-fit-{language}", tabs_fit(language), TAB_FIT_WIDTHS, ["light"]) for language in TAB_LANGUAGES],
        ("model-picker", model_picker, both, themes),
        ("dirty", dirty, both, themes),
        ("leave-confirm", leave_confirm, both, themes),
        ("delete-dialog", delete_dialog, both, themes),
        ("narrow-switch", narrow_switch, [360], themes),
        ("new-agent", new_agent, both, ["light"]),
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
