from __future__ import annotations
import atexit
import sys
from pathlib import Path
from playwright.sync_api import expect
sys.path.insert(0, str(Path(__file__).resolve().parent))
from settings_i18n import start_vite
from settings_toolbar_fakes import Fake
from settings_toolbar_r2 import BROKEN_WORDS_JS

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
    field(tab).fill("https://pages.example.test\nhttps://other.example.test/path" if kind == "invalid" else "https://other.example.test")
    button(tab, "저장").click()
    alert = part(tab).get_by_role("alert")
    expect(alert).to_be_visible()
    if kind == "invalid":
        expect(field(tab)).to_have_attribute("aria-invalid", "true")
        expect(alert).to_contain_text("2번째 줄")
        expect(field(tab)).to_be_focused()
        assert field(tab).get_attribute("aria-describedby") == alert.get_attribute("id")
    else:
        page.evaluate("() => getSelection().removeAllRanges()")
        alert.dblclick()
        assert page.evaluate("() => getSelection().toString().length") > 0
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

def invalid_catalog(page, ctx, domain=False):
    tab = open_tab(page, ctx, "&installationSave=invalid" + ("&installationInvalidField=domain" if domain else ""))
    section = tab.get_by_role("region", name="스킬과 도메인 카탈로그")
    catalog = section.get_by_label("도메인 카탈로그 ID" if domain else "스킬 카탈로그 ID")
    catalog.fill("invalid")
    section.get_by_role("button", name="저장", exact=True).click()
    alert = section.get_by_role("alert")
    expect(alert).to_contain_text("UUID")
    expect(catalog).to_have_attribute("aria-invalid", "true")
    expect(catalog).to_be_focused()
    assert catalog.get_attribute("aria-describedby") == alert.get_attribute("id")
    return shot(page, ctx, "invalid-domain" if domain else "invalid-catalog")

def invalid_domain(page, ctx):
    return invalid_catalog(page, ctx, domain=True)

def timezone_section(tab):
    section = tab.get_by_role("region", name="시스템 시간대", exact=True)
    section.scroll_into_view_if_needed()
    return section

def timezone_case(page, ctx, mode):
    tab = open_tab(page, ctx, f"&timezone={mode}")
    section = timezone_section(tab)
    if mode == "failure":
        expect(section.get_by_role("alert")).to_be_visible()
        reload = section.get_by_role("button", name="다시 불러오기")
        expect(reload).to_be_enabled()
        reload.scroll_into_view_if_needed()
        expect(section.get_by_role("alert")).to_be_in_viewport()
        expect(reload).to_be_in_viewport()
    elif mode == "loading":
        loading = section.locator('[data-slot="frame-loading"]')
        loading.scroll_into_view_if_needed()
        expect(loading).to_be_in_viewport()
    else:
        input_field = section.get_by_role("textbox", name="시스템 시간대")
        expect(input_field).to_have_value("" if mode == "empty" else "America/New_York")
        if mode == "empty": expect(section.get_by_text("기본값 UTC")).to_be_visible()
        if mode in ("saved", "conflict", "invalid"):
            input_field.fill("Invalid/Zone" if mode == "invalid" else "Pacific/Auckland")
            section.get_by_role("button", name="저장", exact=True).click()
            if mode == "saved":
                expect(section.get_by_role("status")).to_be_visible()
                expect(input_field).to_have_value("Pacific/Auckland")
            else:
                alert = section.get_by_role("alert")
                expect(alert).to_be_visible()
                if mode == "invalid":
                    expect(input_field).to_have_attribute("aria-invalid", "true")
                    expect(input_field).to_be_focused()
                    assert input_field.get_attribute("aria-describedby") == alert.get_attribute("id")
                else:
                    expect(alert).to_have_attribute("data-v3-selectable-content", "true")
                    alert.dblclick()
                    assert page.evaluate("() => getSelection().toString().length") > 0
    return shot(page, ctx, f"timezone-{mode}")

def timezone_heading(page, ctx):
    open_tab(page, ctx)
    expect(page.get_by_text("발행 출처, 카탈로그, 시스템 시간대를 정합니다.", exact=True)).to_be_in_viewport()
    return shot(page, ctx, "timezone-heading")

def timezone_focus(page, ctx):
    tab = open_tab(page, ctx)
    section = timezone_section(tab)
    field = section.get_by_role("textbox", name="시스템 시간대")
    field.fill("Pacific/Auckland")
    section.get_by_role("button", name="저장", exact=True).click()
    expect(field).to_be_focused()
    return page.locator(DIALOG)

def timezone_keyboard(page, ctx):
    tab = open_tab(page, ctx)
    section = timezone_section(tab)
    section.get_by_role("textbox", name="시스템 시간대").focus()
    page.keyboard.press("Tab")
    expect(section.get_by_role("button", name="다시 불러오기")).to_be_focused()
    page.keyboard.press("Escape")
    expect(page.locator(DIALOG)).to_have_count(0)
    open_tab(page, ctx)
    return page.locator(DIALOG)

def timezone_overflow(page, ctx):
    tab = open_tab(page, ctx)
    section = timezone_section(tab)
    section.get_by_role("textbox", name="시스템 시간대").fill("America/Argentina/ComodRivadavia")
    for element in section.locator("h3, p, input, button").all():
        box = element.bounding_box()
        if box: assert box["x"] >= 0 and box["x"] + box["width"] <= ctx["width"] + 1, box
    return shot(page, ctx, "timezone-overflow")

def timezone_resize(page, ctx):
    tab = open_tab(page, ctx)
    field = timezone_section(tab).get_by_role("textbox", name="시스템 시간대")
    field.fill("Pacific/Auckland")
    for width in (390, 1440):
        page.set_viewport_size({"width": width, "height": 1000})
        expect(field).to_have_value("Pacific/Auckland")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    return page.locator(DIALOG)

def checked(fn):
    def run(page, ctx):
        result = fn(page, ctx)
        tab = page.locator(TAB)
        if tab.is_visible():
            broken = tab.evaluate(BROKEN_WORDS_JS)
            assert not broken, f"낱말 중간 줄바꿈: {broken}"
        return result
    return run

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
        {"rule": "contrast", "selector": f"{TAB} h3 + p.text-muted-foreground", "why": "형제 절과 같은 공용 보조 글 토큰의 대비"},
        {"rule": "contrast", "selector": f"{TAB} label > span.text-muted-foreground", "why": "대상 밖 기존 SettingsField 공용 이름표 토큰의 대비"},
        {"rule": "contrast", "selector": '[data-testid="node-placement-tab"] h3 + p.text-muted-foreground', "why": "대상 밖 기존 노드 배치 탭의 보조 글 대비"},
    ]
    for name, fn in [("reference", reference), ("loading", loading), ("set", set_value), ("empty", empty), ("saved", saved), ("trimmed", trimmed), ("failure-17", failure), ("conflict", conflict), ("invalid", invalid), ("invalid-catalog", invalid_catalog), ("invalid-domain", invalid_domain), ("long", long_values), ("focus-14", focus), ("keyboard-15", keyboard), ("overflow-16", overflow), ("resize-18", resize)]:
        probe.state(name, checked(fn), widths=[1440, 390], themes=["light"], allow=allow)
    faded = [*allow, {"rule": "contrast", "selector": f"{TAB} > section:first-child > div:first-child > h3", "why": "스크롤 위쪽 흐림에 걸려 빠져나가는 앞 절 제목(시간대 절 아님)"}]
    for mode in ("set", "empty", "saved", "failure", "loading", "conflict", "invalid"):
        probe.state(f"timezone-{mode}", checked(lambda page, ctx, mode=mode: timezone_case(page, ctx, mode)), widths=[1440, 390], themes=["light"], allow=faded if mode == "failure" else allow)
    probe.state("timezone-heading", checked(timezone_heading), widths=[1440, 390], themes=["light"], allow=allow)
    for name, fn in [("timezone-focus-14", timezone_focus), ("timezone-keyboard-15", timezone_keyboard), ("timezone-overflow-16", timezone_overflow), ("timezone-resize-18", timezone_resize)]:
        probe.state(name, checked(fn), widths=[1440, 390], themes=["light"], allow=allow)
