#!/usr/bin/env python3
from __future__ import annotations

import atexit
import re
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
    page.add_init_script(f"localStorage.setItem('soul-dashboard-theme', '{ctx['theme']}')")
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


def bottom(box):
    return box["y"] + box["height"]


def center_y(box):
    return box["y"] + box["height"] / 2


def stacked_row_spacing(root):
    node = root.get_by_label("노드 1", exact=True).bounding_box()
    folder = root.get_by_label("작업 폴더 1", exact=True).bounding_box()
    folder_label = root.get_by_label("작업 폴더 1", exact=True).locator("xpath=ancestor::label[1]").bounding_box()
    second_label = root.locator(".agent-profile-binding-row").nth(1).locator(".agent-profile-binding-label").first.bounding_box()
    inside, between = folder_label["y"] - bottom(node), second_label["y"] - bottom(folder)
    assert between >= 2 * inside, f"행 사이 {between} / 행 안 {inside}"


def binding_rows(page, ctx):
    root = editing(page, ctx)
    root.get_by_role("heading", name="노드 연결").evaluate("element => element.scrollIntoView({block: 'start'})")
    for label in ("노드 1", "작업 폴더 1", "노드 연결 1 삭제", "노드 2", "작업 폴더 2", "노드 연결 2 삭제"):
        box = root.get_by_label(label, exact=True).bounding_box()
        assert box and box["x"] >= 0 and box["x"] + box["width"] <= ctx["width"], (label, box)
    for index in (1, 2):
        node = root.get_by_label(f"노드 {index}", exact=True).bounding_box()
        workspace = root.get_by_label(f"작업 폴더 {index}", exact=True).bounding_box()
        assert node["x"] + node["width"] <= workspace["x"] or node["y"] + node["height"] <= workspace["y"], (node, workspace)
    first = root.get_by_label("노드 1", exact=True).bounding_box()
    folder = root.get_by_label("작업 폴더 1", exact=True).bounding_box()
    assert abs(first["height"] - folder["height"]) <= 1
    node_font = root.get_by_label("노드 1", exact=True).evaluate("el => getComputedStyle(el).fontSize")
    folder_font = root.get_by_label("작업 폴더 1", exact=True).evaluate("el => getComputedStyle(el).fontSize")
    assert node_font == folder_font and float(node_font.removesuffix("px")) >= 16
    stacked_row_spacing(root)
    page.screenshot(path=str(ctx["out"].parent / f"bindings-{ctx['width']}-{ctx['theme']}.png"), animations="disabled")
    return root


def alignment(page, ctx):
    root = editing(page, ctx)
    node = root.get_by_label("노드 1", exact=True).bounding_box()
    folder = root.get_by_label("작업 폴더 1", exact=True).bounding_box()
    backend = root.get_by_label("백엔드", exact=True).bounding_box()
    model = root.get_by_label("모델", exact=True).bounding_box()
    assert abs(node["y"] - folder["y"]) <= 1, f"행 위끝 차이: {node['y']} / {folder['y']}"
    label_y = root.get_by_label("노드 1", exact=True).evaluate("el => document.querySelector(`label[for='${el.id}']`).getBoundingClientRect().y")
    folder_label_y = root.get_by_label("작업 폴더 1", exact=True).evaluate("el => el.closest('label').getBoundingClientRect().y")
    assert abs(label_y - folder_label_y) <= 1
    assert abs(node["x"] - backend["x"]) <= 1 and abs(node["width"] - backend["width"]) <= 1
    assert abs(folder["x"] - model["x"]) <= 1
    add = root.get_by_role("button", name="노드 연결 추가").bounding_box()
    delete = root.get_by_label("노드 연결 1 삭제").bounding_box()
    assert abs((add["x"] + add["width"]) - (delete["x"] + delete["width"])) <= 1
    rows = [[root.get_by_label(label, exact=True).bounding_box() for label in (f"노드 {index}", f"작업 폴더 {index}", f"노드 연결 {index} 삭제")]
            for index in (1, 2)]
    section = lambda name: root.get_by_role("heading", name=name, exact=True).locator("xpath=ancestor::section[1]").bounding_box()
    trust = root.get_by_role("combobox", name="신뢰 실행 필요", exact=True).bounding_box()
    bundle_select = root.get_by_label("추가할 번들", exact=True).bounding_box()
    gaps = {
        "행 칸 사이": min(box["y"] for box in rows[1]) - max(bottom(box) for box in rows[0]),
        "묶음 위": section("노드 연결")["y"] - bottom(trust),
        "묶음 아래": section("컨텍스트 번들")["y"] - max(bottom(box) for box in rows[1]),
        "다른 묶음 사이": section("Atom 컨텍스트")["y"] - bottom(bundle_select),
    }
    assert gaps["행 칸 사이"] <= 16 and all(abs(gaps[key] - gaps["다른 묶음 사이"]) <= 1 for key in ("묶음 위", "묶음 아래")), gaps
    root.get_by_role("heading", name="노드 연결").evaluate("element => element.scrollIntoView({block: 'start'})")
    page.screenshot(path=str(ctx["out"].parent / f"bindings-{ctx['width']}-{ctx['theme']}.png"), animations="disabled")
    return root


def middle(page, ctx):
    root = editing(page, ctx)
    node = root.get_by_label("노드 1", exact=True).bounding_box()
    folder = root.get_by_label("작업 폴더 1", exact=True).bounding_box()
    backend = root.get_by_label("백엔드", exact=True).bounding_box()
    assert abs(node["width"] - backend["width"]) <= 1 and folder["y"] > node["y"]
    root.get_by_role("heading", name="노드 연결").evaluate("element => element.scrollIntoView({block: 'start'})")
    stacked_row_spacing(root)
    page.screenshot(path=str(ctx["out"].parent / f"bindings-{ctx['width']}-{ctx['theme']}.png"), animations="disabled")
    return root


def same_line(page, ctx):
    root = editing(page, ctx)
    root.get_by_role("button", name="별칭 추가", exact=True).click()
    atom = root.get_by_label("Atom node UUID").first.locator("xpath=ancestor::div[contains(@class,'rounded-floor')][1]")
    alias = root.get_by_label("별칭 ID", exact=True).last.locator("xpath=ancestor::label[1]/..")
    pairs = {
        "번들 줄": (root.get_by_label("추가할 번들", exact=True), root.get_by_role("button", name="번들 추가", exact=True)),
        "Atom 행": (atom.get_by_label("깊이", exact=True), atom.get_by_role("button", name=re.compile(r"^Atom 컨텍스트 \d+ 삭제$"))),
        "별칭 행": (alias.get_by_label("별칭 ID", exact=True), alias.get_by_role("button", name=re.compile(r"^별칭 \d+ 삭제$"))),
    }
    differences = {}
    for key, (field, button) in pairs.items():
        a, b = field.bounding_box(), button.bounding_box()
        differences[key] = {"가운데": round(center_y(b) - center_y(a), 1)}
        if key == "번들 줄":
            differences[key]["높이"] = round(b["height"] - a["height"], 1)
    root.get_by_label("추가할 번들", exact=True).evaluate("element => element.scrollIntoView({block: 'start'})")
    page.screenshot(path=str(ctx["out"].parent / f"bundle-atom-{ctx['width']}-{ctx['theme']}.png"), animations="disabled")
    pairs["별칭 행"][0].evaluate("element => element.scrollIntoView({block: 'center'})")
    page.screenshot(path=str(ctx["out"].parent / f"alias-{ctx['width']}-{ctx['theme']}.png"), animations="disabled")
    assert all(abs(value) <= 1 for item in differences.values() for value in item.values()), differences
    return root


def invalid(page, ctx):
    root = editing(page, ctx, "&profileSave=failure")
    root.get_by_role("button", name="노드 연결 추가").click()
    node = root.get_by_label("노드 3", exact=True)
    folder = root.get_by_label("작업 폴더 3", exact=True)
    delete = root.get_by_label("노드 연결 3 삭제", exact=True)
    measure = """el => {
      const a = el.getBoundingClientRect(), b = el.closest('.agent-profile-binding-row').getBoundingClientRect();
      return {x: a.x - b.x, y: a.y - b.y, bottom: a.bottom - b.y};
    }"""
    before = [item.evaluate(measure) for item in (node, folder, delete)]
    root.get_by_role("button", name="프로필 저장", exact=True).click()
    expect(root.get_by_text("노드를 선택하세요")).to_be_visible()
    expect(root.get_by_text("작업 폴더를 입력하세요")).to_be_visible()
    assert root.get_by_text("프로필을 저장하지 못했습니다", exact=False).count() == 0
    expect(node).to_be_focused()
    for item in (node, folder):
        assert item.get_attribute("aria-invalid") == "true"
        assert item.get_attribute("aria-describedby")
    after = [item.evaluate(measure) for item in (node, folder, delete)]
    moved = [abs(a["x"] - b["x"]) > 1 or abs(a["y"] - b["y"]) > 1 for a, b in zip(before, after)]
    stacked = after[1]["y"] >= after[0]["bottom"]
    assert not (moved[0] or moved[2] or (moved[1] and not stacked)), (before, after)
    assert stacked or max(item["y"] for item in after) - min(item["y"] for item in after) <= 1, after
    errors = [item.locator("xpath=ancestor::div[contains(@class,'agent-profile-binding-field')][1]")
              .locator(".agent-profile-binding-error").evaluate(measure) for item in (node, folder)]
    assert all(abs(error["y"] - field["bottom"]) <= 1 for error, field in zip(errors, after)), (errors, after)
    assert not stacked or folder.locator("xpath=ancestor::label[1]").evaluate(measure)["y"] >= errors[0]["bottom"], errors
    assert node.evaluate("(el, other) => getComputedStyle(el).borderColor === getComputedStyle(other).borderColor", folder.element_handle())
    for alert in root.get_by_role("alert").all():
        assert alert.evaluate("""el => {
          const probe = document.createElement('span');
          probe.style.color = 'var(--destructive-foreground)';
          probe.style.font = 'var(--v3-type-meta) var(--v3-font-family)';
          el.parentElement.append(probe);
          const a = getComputedStyle(el), b = getComputedStyle(probe);
          const ok = a.color === b.color && a.fontSize === b.fontSize;
          probe.remove(); return ok;
        }""")
    page.screenshot(path=str(ctx["out"].parent / f"invalid-{ctx['width']}-{ctx['theme']}.png"), animations="disabled")
    return root


def assembly_ready(page, ctx):
    root = open_editor(page, ctx)
    expect(root.locator('[data-status="filtered"]').first).to_be_visible(timeout=15000)
    root.locator('[data-status="filtered"]').first.scroll_into_view_if_needed()
    return root


def profile_loading(page, ctx):
    fake = Fake(user_prefs={"wallpaper": {"mode": "bokeh"}, "uploaded": False})
    page.route("**/api/**", fake.handle)
    page.route("**/cogito/**", fake.handle)
    page.add_init_script("""Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: {
      addEventListener() {}, removeEventListener() {}, register: async () => ({ update: async () => {}, addEventListener() {} })
    }});""")
    page.goto(f"{ctx['base_url']}/dialogues?sample=settings&profileList=loading", wait_until="domcontentloaded")
    nav = page.get_by_test_id("config-category-nav")
    expect(nav).to_be_visible(timeout=30000)
    nav.get_by_role("button", name="에이전트 프로필", exact=True).click()
    expect(page.get_by_text("프로필을 불러오는 중", exact=False)).to_be_visible()
    return page.locator(".config-detail")


def portrait_and_tab(page, ctx):
    root = editing(page, ctx)
    root.get_by_label("에이전트 ID", exact=True).evaluate("element => element.scrollIntoView({block: 'start'})")
    button = root.get_by_role("button", name="파일 선택", exact=True)
    expect(button).to_be_visible()
    assert button.evaluate("el => el.scrollWidth <= el.clientWidth")
    expect(root.get_by_label("초상화", exact=True)).to_be_hidden()
    with page.expect_file_chooser():
        button.click()
    page.screenshot(path=str(ctx["out"].parent / f"portrait-tab-{ctx['width']}-{ctx['theme']}.png"), animations="disabled")
    return root


def focus_after_action(page, ctx):
    root = editing(page, ctx)
    root.get_by_role("button", name="노드 연결 추가").click()
    expect(root.get_by_role("combobox", name="노드 3", exact=True)).to_be_focused()
    root.get_by_role("button", name="노드 연결 3 삭제").click()
    expect(root.get_by_role("combobox", name="노드 2", exact=True)).to_be_focused()
    for add_name, field_name, delete_name in (
        ("별칭 추가", "별칭 ID", "별칭 {} 삭제"),
        ("소스 추가", "Atom node UUID", "Atom 컨텍스트 {} 삭제"),
    ):
        fields = root.get_by_label(field_name, exact=True)
        add = root.get_by_role("button", name=add_name, exact=True)
        before = fields.count()
        add.click()
        expect(fields.nth(before)).to_be_focused()
        root.get_by_role("button", name=delete_name.format(before + 1), exact=True).click()
        expect(fields.nth(before - 1) if before else add).to_be_focused()
    return root


def keyboard(page, ctx):
    root = editing(page, ctx)
    trigger = root.get_by_role("combobox", name="백엔드", exact=True)
    trigger.focus()
    page.keyboard.press("Enter")
    expect(page.get_by_role("option", name="미설정")).to_be_visible()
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
    assert scroll > 0 and panel.evaluate("element => element.scrollTop") > 0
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
    outside = "대상 영역 안 기존 결함, 조금 모자란 대비, 1차 검수에서 고치지 않기로 함"
    allow = [
        {"rule": "contrast", "selector": "header p", "why": outside},
        {"rule": "contrast", "selector": "aside p, aside button.text-muted-foreground span", "why": outside},
        {"rule": "contrast", "selector": "#agent-profile-pane-panel > div > section:nth-child(4) > p", "why": outside},
        {"rule": "contrast", "selector": "#_r_3_ > div:nth-child(4) > div > p", "why": outside},
    ]
    for name, fn, widths, themes in [
        ("wide", display, [1440], ["light", "dark"]),
        ("narrow", display, [360], ["light", "dark"]),
        ("bindings-narrow", binding_rows, [360], ["light", "dark"]),
        ("alignment", alignment, [1440], ["light", "dark"]),
        ("middle", middle, [800], ["light", "dark"]),
        ("invalid", invalid, [1440, 800, 360], ["light", "dark"]),
        ("same-line", same_line, [1440, 800, 360], ["light", "dark"]),
        ("assembly-ready", assembly_ready, [1440, 360], ["light", "dark"]),
        ("profile-loading", profile_loading, [1440], ["light"]),
        ("portrait-tab", portrait_and_tab, [1440, 360], ["light", "dark"]),
        ("focus-14", focus_after_action, [1440], ["light"]),
        ("keyboard-15", keyboard, [1440], ["light"]),
        ("overflow-16", display, [360], ["light"]),
        ("failure-17", failure, [1440], ["light"]),
        ("resize-18", resize, [1440], ["light"]),
        ("loading", loading, [1440], ["light"]),
    ]:
        probe.state(name, fn, widths=widths, themes=themes, allow=allow)
