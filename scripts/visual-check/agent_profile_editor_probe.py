#!/usr/bin/env python3
from __future__ import annotations

import atexit
import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from settings_i18n import start_vite
from settings_toolbar_fakes import Fake


def stop(process):
    process.terminate()
    process.wait(timeout=20)


def open_editor(page, ctx, query=""):
    fake = Fake(user_prefs={"wallpaper": {"mode": "bokeh"}, "uploaded": False})
    page.route("**/api/**", fake.handle)
    page.route("**/cogito/**", fake.handle)
    page.add_init_script("""localStorage.setItem('soul-language', 'ko'); localStorage.setItem('ls.webglGlass', '0');
      Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: {
        addEventListener() {}, removeEventListener() {}, register: async () => ({ update: async () => {}, addEventListener() {} })
      }});""")
    page.goto(f"{ctx['base_url']}/dialogues?sample=settings{query}", wait_until="domcontentloaded")
    nav = page.get_by_test_id("config-category-nav")
    expect(nav).to_be_visible(timeout=30000)
    nav.get_by_role("button", name="에이전트 프로필", exact=True).click()
    expect(page.get_by_test_id("agent-profile-editor")).to_be_visible()
    return page.get_by_test_id("agent-profile-settings")


def editing(page, ctx, query=""):
    root = open_editor(page, ctx, query)
    root.get_by_role("tab", name="편집", exact=True).click()
    expect(root.get_by_role("combobox", name="백엔드", exact=True)).to_have_text("codex")
    expect(root.get_by_label("작업 폴더 1")).to_have_value("/workspace/a")
    expect(root.get_by_label("작업 폴더 2")).to_have_value("/workspace/b")
    root.get_by_role("heading", name="실행 설정").evaluate("element => element.scrollIntoView({block: 'start'})")
    return root


def display(page, ctx):
    root = editing(page, ctx)
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    page.screenshot(path=str(ctx["out"].parent / f"after-{ctx['width']}.png"), animations="disabled")
    return root


def binding_rows(page, ctx):
    root = editing(page, ctx)
    root.get_by_role("heading", name="노드 연결").scroll_into_view_if_needed()
    for label in ("노드 1", "작업 폴더 1", "노드 연결 1 삭제", "노드 2", "작업 폴더 2", "노드 연결 2 삭제"):
        box = root.get_by_label(label, exact=True).bounding_box()
        assert box and box["x"] >= 0 and box["x"] + box["width"] <= ctx["width"], (label, box)
    for index in (1, 2):
        node = root.get_by_label(f"노드 {index}", exact=True).bounding_box()
        workspace = root.get_by_label(f"작업 폴더 {index}", exact=True).bounding_box()
        assert node["x"] + node["width"] <= workspace["x"] or node["y"] + node["height"] <= workspace["y"], (node, workspace)
    return root


def focus_after_action(page, ctx):
    root = editing(page, ctx)
    root.get_by_role("button", name="노드 연결 추가").click()
    expect(root.get_by_role("combobox", name="노드 3", exact=True)).to_be_focused()
    root.get_by_role("button", name="노드 연결 3 삭제").click()
    expect(root.get_by_role("combobox", name="노드 2", exact=True)).to_be_focused()
    return root


def keyboard(page, ctx):
    root = editing(page, ctx)
    trigger = root.get_by_role("combobox", name="백엔드", exact=True)
    trigger.focus()
    page.keyboard.press("Enter")
    expect(page.get_by_role("option", name="노드 설정 따름")).to_be_visible()
    page.keyboard.press("Escape")
    expect(trigger).to_be_focused()
    page.keyboard.press("Tab")
    expect(root.get_by_label("모델", exact=True)).to_be_focused()
    page.keyboard.press("Tab")
    expect(root.get_by_label("최대 턴", exact=True)).to_be_focused()
    page.keyboard.press("Tab")
    expect(root.get_by_role("combobox", name="컨텍스트 범위", exact=True)).to_be_focused()
    return root


def failure(page, ctx):
    root = editing(page, ctx, "&profileSave=failure")
    root.get_by_role("button", name="프로필 저장", exact=True).click()
    expect(root.get_by_role("alert")).to_contain_text("프로필을 저장하지 못했습니다")
    expect(root.get_by_role("button", name="프로필 저장", exact=True)).to_be_enabled()
    return root


def resize(page, ctx):
    root = editing(page, ctx)
    field = root.get_by_label("모델", exact=True)
    field.fill("model-b")
    panel = root.locator('[role="tabpanel"] .overflow-y-auto').first
    scroll = panel.evaluate("element => element.scrollTop")
    page.set_viewport_size({"width": 360, "height": 1000})
    expect(field).to_have_value("model-b")
    assert panel.evaluate("element => element.scrollTop") == scroll
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    page.set_viewport_size({"width": 1440, "height": 1000})
    expect(field).to_have_value("model-b")
    return root


def loading(page, ctx):
    root = open_editor(page, ctx, "&assemblyState=loading")
    expect(root.get_by_label("조립하는 중").first).to_be_visible()
    return root


def scenario(probe):
    process, base = start_vite()
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce", service_workers="block")
    outside = "대상 밖 기존 결함: 기존 설정 화면과 프로필 목록·구성·도구 제한의 대비"
    allow = [
        {"rule": "contrast", "selector": "header p", "why": outside},
        {"rule": "contrast", "selector": "aside *", "why": outside},
        {"rule": "contrast", "selector": "#agent-profile-pane-edit, #agent-profile-pane-assembly", "why": outside},
        {"rule": "contrast", "selector": "#agent-profile-pane-panel > div > section:nth-child(4) > p, #agent-profile-pane-panel > div > section:nth-child(7) > div > p, #agent-profile-pane-panel > div > p", "why": outside},
        {"rule": "contrast", "selector": "#_r_3_ > div:nth-child(4) > div > p", "why": outside},
    ]
    for name, fn, widths in [
        ("wide", display, [1440]),
        ("narrow", display, [360]),
        ("bindings-narrow", binding_rows, [360]),
        ("focus-14", focus_after_action, [1440]),
        ("keyboard-15", keyboard, [1440]),
        ("overflow-16", display, [360]),
        ("failure-17", failure, [1440]),
        ("resize-18", resize, [1440]),
        ("loading", loading, [1440]),
    ]:
        probe.state(name, fn, widths=widths, themes=["light"], allow=allow)
