from __future__ import annotations
import atexit
import sys
from pathlib import Path
from playwright.sync_api import expect
sys.path.insert(0, str(Path(__file__).resolve().parent))
from settings_i18n import start_vite
from settings_toolbar_fakes import Fake

TAB = '[data-testid="installation-settings-tab"]'
DIALOG = '[data-slot="dialog-popup"]'

def stop(process):
    process.terminate()
    process.wait(timeout=20)

def open_tab(page, ctx, query=""):
    fake = Fake(user_prefs={"wallpaper": {"mode": "bokeh"}, "uploaded": False})
    page.route("**/api/**", fake.handle)
    page.route("**/cogito/**", fake.handle)
    page.add_init_script("localStorage.setItem('soul-language', 'ko'); localStorage.setItem('ls.webglGlass', '0');")
    page.add_init_script("""Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: {
      addEventListener() {}, removeEventListener() {}, register: async () => ({ update: async () => {}, addEventListener() {} })
    }});""")
    page.add_init_script(f"localStorage.setItem('soul-dashboard-theme', '{ctx['theme']}')")
    page.goto(f"{ctx['base_url']}/dialogues?sample=settings{query}", wait_until="domcontentloaded")
    nav = page.get_by_test_id("config-category-nav")
    expect(nav).to_be_visible(timeout=30000)
    nav.get_by_role("button", name="설치 환경", exact=True).click()
    tab = page.locator(TAB)
    expect(tab).to_be_visible()
    return tab

def part(tab):
    return tab.get_by_role("region", name="발행 출처", exact=True)

def field(tab):
    return part(tab).get_by_role("textbox", name="발행 출처")

def button(tab, name):
    return part(tab).get_by_role("button", name=name, exact=True)

def shot(page, ctx, name):
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    page.screenshot(path=str(ctx["out"].parent / f"{name}-{ctx['width']}.png"), animations="disabled")
    return page.locator(DIALOG)

def set_value(page, ctx):
    tab = open_tab(page, ctx)
    expect(field(tab)).to_have_value("https://pages.example.test")
    bounds = tab.bounding_box()
    for element in tab.locator('section h3, [data-slot="input-control"]').all():
        rect = element.bounding_box()
        assert abs(rect["x"] - bounds["x"]) <= 1, (rect, bounds)
    return shot(page, ctx, "set")

def loading(page, ctx):
    tab = open_tab(page, ctx, "&installation=loading")
    expect(tab.locator('[data-slot="frame-loading"]')).to_have_count(2)
    return shot(page, ctx, "loading")

def reference(page, ctx):
    open_tab(page, ctx)
    if ctx["width"] <= 640:
        page.get_by_role("button", name="모든 설정", exact=True).click()
    page.get_by_test_id("config-category-nav").get_by_role("button", name="노드 배치와 격리", exact=True).click()
    expect(page.get_by_test_id("node-placement-tab")).to_be_visible()
    page.screenshot(path=str(ctx["out"].parent / f"before-{ctx['width']}.png"), animations="disabled")
    return page.locator(DIALOG)

def empty(page, ctx):
    tab = open_tab(page, ctx, "&installation=empty")
    expect(field(tab)).to_have_value("")
    return shot(page, ctx, "empty")

def saved(page, ctx):
    tab = open_tab(page, ctx)
    field(tab).fill("https://other.example.test")
    button(tab, "저장").click()
    expect(part(tab).get_by_role("status")).to_be_visible()
    return shot(page, ctx, "saved")

def trimmed(page, ctx):
    tab = open_tab(page, ctx)
    field(tab).fill("  https://pages.example.test:8443  \n  \nhttps://other.example.test ")
    button(tab, "저장").click()
    expect(part(tab).get_by_role("status")).to_be_visible()
    expect(field(tab)).to_have_value("https://pages.example.test:8443\nhttps://other.example.test")
    return shot(page, ctx, "trimmed")

def failure(page, ctx):
    tab = open_tab(page, ctx, "&installation=failure")
    expect(part(tab).get_by_role("alert")).to_be_visible()
    expect(button(tab, "다시 불러오기")).to_be_enabled()
    return shot(page, ctx, "failure")

def save_error(page, ctx, kind):
    tab = open_tab(page, ctx, f"&installationSave={kind}")
    field(tab).fill("https://other.example.test")
    button(tab, "저장").click()
    expect(part(tab).get_by_role("alert")).to_be_visible()
    return shot(page, ctx, kind)

def conflict(page, ctx): return save_error(page, ctx, "conflict")
def invalid(page, ctx): return save_error(page, ctx, "invalid")

def long_values(page, ctx):
    tab = open_tab(page, ctx, "&installation=long")
    assert len(field(tab).input_value().splitlines()) == 5
    return shot(page, ctx, "long")

def focus(page, ctx):
    tab = open_tab(page, ctx)
    field(tab).fill("https://other.example.test")
    button(tab, "저장").click()
    expect(part(tab).get_by_role("status")).to_be_visible()
    expect(field(tab)).to_be_focused(timeout=3000)
    return page.locator(DIALOG)

def keyboard(page, ctx):
    tab = open_tab(page, ctx)
    field(tab).focus()
    page.keyboard.press("Tab")
    expect(button(tab, "다시 불러오기")).to_be_focused()
    page.keyboard.press("Escape")
    expect(page.locator(DIALOG)).to_have_count(0)
    open_tab(page, ctx)
    return page.locator(DIALOG)

def overflow(page, ctx):
    tab = open_tab(page, ctx, "&installation=long")
    for element in tab.locator("section, input, textarea, button").all():
        box = element.bounding_box()
        if box: assert box["x"] >= 0 and box["x"] + box["width"] <= ctx["width"] + 1, box
    return shot(page, ctx, "overflow")

def resize(page, ctx):
    tab = open_tab(page, ctx)
    field(tab).fill("https://draft.example.test")
    for width in (390, 1440):
        page.set_viewport_size({"width": width, "height": 1000})
        expect(field(tab)).to_have_value("https://draft.example.test")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    return page.locator(DIALOG)

def scenario(probe):
    process, base = start_vite()
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce", service_workers="block")
    outside = "대상 밖 기존 설정 창과 공용 단추의 대비"
    allow = [
        {"rule": "contrast", "selector": "header p", "why": outside},
        {"rule": "contrast", "selector": "aside p, aside button.text-muted-foreground span", "why": outside},
        {"rule": "contrast", "selector": ".config-save-state", "why": outside},
        {"rule": "contrast", "selector": f"{TAB} button[type=submit]", "why": outside},
        {"rule": "contrast", "selector": f"{TAB} h3 + p.text-muted-foreground", "why": outside},
        {"rule": "contrast", "selector": '[data-testid="node-placement-tab"] h3 + p.text-muted-foreground', "why": "대상 밖 기존 노드 배치 탭의 보조 글 대비"},
    ]
    for name, fn in [("reference", reference), ("loading", loading), ("set", set_value), ("empty", empty), ("saved", saved), ("trimmed", trimmed), ("failure-17", failure), ("conflict", conflict), ("invalid", invalid), ("long", long_values), ("focus-14", focus), ("keyboard-15", keyboard), ("overflow-16", overflow), ("resize-18", resize)]:
        probe.state(name, fn, widths=[1440, 390], themes=["light"], allow=allow)
