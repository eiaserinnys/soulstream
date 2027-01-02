from __future__ import annotations

import atexit
import json
import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from settings_i18n import start_vite
from settings_toolbar_fakes import Fake

TAB = '[data-testid="runtime-config-tab"]'
DIALOG = '[data-slot="dialog-popup"]'
FIELD_ROW = '[data-testid="config-field-row"]'
SPLIT_TOKEN_JS = """(el) => {
  const broken = [];
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    const re = document.documentElement.lang.startsWith("ja") ? /[A-Za-z0-9]+|[^A-Za-z0-9]/gu : document.documentElement.lang.startsWith("zh")
      ? /\\p{Script=Han}|[^\\s\\p{Script=Han}]+/gu : /\\S+/g;
    for (const {index, 0: segment} of node.textContent.matchAll(re)) {
      const range = document.createRange();
      range.setStart(node, index); range.setEnd(node, index + segment.length);
      const lines = new Set([...range.getClientRects()].filter(r => r.width > 0 && r.height > 0).map(r => Math.round(r.top)));
      if (lines.size > 1) broken.push(segment);
    }
  }
  return broken;
}"""
ORPHAN_MS_JS = """(el) => {
  const orphaned = [];
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let node;
  const top = (node, start, end) => {
    const range = document.createRange();
    range.setStart(node, start); range.setEnd(node, end);
    const rect = [...range.getClientRects()].find(r => r.width > 0 && r.height > 0);
    return rect && Math.round(rect.top);
  };
  while ((node = walker.nextNode())) {
    const unit = node.textContent.indexOf("(ms)");
    if (unit < 1) continue;
    const before = node.textContent.slice(0, unit).trimEnd().length - 1;
    const first = top(node, before, before + 1);
    const last = top(node, unit + 3, unit + 4);
    if (first !== undefined && first !== last) orphaned.push(node.textContent);
  }
  return orphaned;
}"""


def stop(process):
    process.terminate()
    process.wait(timeout=20)


_PAGE_SETUP = {}


def open_tab(page, ctx, query: str = "", wait: str = "form", language="ko", title="런타임 설정"):
    key = (ctx["width"], ctx["theme"])
    entry = _PAGE_SETUP.get(key)
    if entry is None or entry["page"] is not page:
        holder = {"fake": None}

        def handle(route):
            return holder["fake"].handle(route)

        page.route("**/api/**", handle)
        page.route("**/cogito/**", handle)
        page.add_init_script("localStorage.setItem('ls.webglGlass', '0');")
        page.add_init_script("""Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: {
          addEventListener() {}, removeEventListener() {}, register: async () => ({ update: async () => {}, addEventListener() {} })
        }});""")
        page.add_init_script(f"localStorage.setItem('soul-dashboard-theme', '{ctx['theme']}')")
        entry = {"page": page, "holder": holder}
        _PAGE_SETUP[key] = entry
    entry["holder"]["fake"] = Fake(user_prefs={"wallpaper": {"mode": "bokeh"}, "uploaded": False})
    page.bring_to_front()
    if page.url == "about:blank":
        page.add_init_script("if (!localStorage.getItem('soul-language')) localStorage.setItem('soul-language', 'ko')")
    else:
        page.evaluate("lang => localStorage.setItem('soul-language', lang)", language)
    page.goto(f"{ctx['base_url']}/dialogues?sample=settings{query}", wait_until="domcontentloaded")
    nav = page.get_by_test_id("config-category-nav")
    expect(nav).to_be_visible(timeout=30000)
    nav.get_by_role("button", name=title, exact=True).click()
    tab = page.locator(TAB)
    expect(tab).to_be_visible(timeout=30000)
    if wait == "form":
        expect(tab.locator("form")).to_be_visible(timeout=30000)
    elif wait == "loading":
        expect(tab.locator('[data-slot="frame-loading"]')).to_be_visible(timeout=30000)
    elif wait == "alert":
        expect(tab.get_by_role("alert")).to_be_visible(timeout=30000)
    return tab


def aside_button(tab, name: str):
    return tab.locator("aside").get_by_role("button", name=name, exact=True)


def row(tab, label: str):
    return tab.locator(FIELD_ROW).filter(has_text=label)


def reveal(locator):
    locator.scroll_into_view_if_needed()


def dialog_shot(page, ctx, reveal_target=None):
    if reveal_target is not None:
        reveal(reveal_target)
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    return page.locator(DIALOG)


def reference(page, ctx):
    tab = open_tab(page, ctx)
    expect(page.locator(DIALOG)).to_contain_text("저장한 값은 서비스를 다시 시작하면 적용됩니다.")
    expect(tab.get_by_label("서버 URL", exact=True)).to_have_value("https://atom.example.test")
    expect(aside_button(tab, "오케스트레이터")).to_be_visible()
    return dialog_shot(page, ctx)


def loading(page, ctx):
    tab = open_tab(page, ctx, "&runtimeLoad=loading", wait="loading")
    expect(tab).to_have_attribute("aria-busy", "true")
    expect(tab.locator('[data-slot="frame-loading"]')).to_be_visible()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    return page.locator(DIALOG)


def global_settings(page, ctx):
    tab = open_tab(page, ctx)
    aside_button(tab, "노드 기본값").click()
    expect(tab.get_by_label("로그 수준", exact=True)).to_have_value("info")
    expect(tab.get_by_role("switch", name="MCP 사용", exact=True)).to_have_attribute("aria-checked", "true")
    return dialog_shot(page, ctx, tab.get_by_label("로그 수준", exact=True))


def secrets(page, ctx):
    tab = open_tab(page, ctx)
    aside_button(tab, "인증 경계").click()
    jwt = row(tab, "JWT 시크릿")
    bearer = row(tab, "시스템 베어러 토큰")
    admin = row(tab, "대시보드 관리자 비밀번호")
    expect(jwt.get_by_text("저장됨", exact=True)).to_be_visible()
    expect(bearer.get_by_text("미설정", exact=True)).to_be_visible()
    expect(admin.get_by_text("저장됨", exact=True)).to_be_visible()
    jwt_check = jwt.get_by_role("checkbox")
    bearer_check = bearer.get_by_role("checkbox")
    expect(jwt_check).to_be_enabled()
    expect(bearer_check).to_be_disabled()
    jwt_check.check()
    expect(jwt.get_by_label("JWT 시크릿", exact=True)).to_be_disabled()
    jwt_check.uncheck()
    expect(jwt.get_by_label("JWT 시크릿", exact=True)).to_be_enabled()
    return dialog_shot(page, ctx, jwt)


def node_switch(page, ctx):
    tab = open_tab(page, ctx)
    aside_button(tab, "sample-node").click()
    mode = tab.get_by_label("세션 격리 모드", exact=True)
    expect(mode).to_have_value("enforce")
    expect(tab.get_by_label("워크트리 생성 제한 시간(ms)", exact=True)).to_have_value("120000")
    aside_button(tab, "sample-usage-node").click()
    expect(tab.get_by_label("세션 격리 모드", exact=True)).to_have_value("off")
    expect(tab.get_by_label("Atom 서버 URL", exact=True)).to_have_value("https://atom.example.test")
    aside_button(tab, "sample-node").click()
    expect(tab.get_by_label("세션 격리 모드", exact=True)).to_have_value("enforce")
    return dialog_shot(page, ctx, tab.get_by_label("세션 격리 모드", exact=True))


def node_add(page, ctx):
    tab = open_tab(page, ctx)
    aside_button(tab, "새 노드 추가").click()
    node_id = tab.get_by_label("노드 ID", exact=True)
    expect(node_id).to_be_visible()
    node_id.fill("qa-runtime-node")
    tab.get_by_label("워크트리 생성 제한 시간(ms)", exact=True).fill("90000")
    tab.get_by_role("button", name="저장", exact=True).click()
    expect(tab.get_by_role("status")).to_contain_text("저장했습니다.")
    expect(aside_button(tab, "qa-runtime-node")).to_be_visible()
    expect(tab.get_by_label("워크트리 생성 제한 시간(ms)", exact=True)).to_have_value("90000")
    return dialog_shot(page, ctx, tab.get_by_label("워크트리 생성 제한 시간(ms)", exact=True))


def saved(page, ctx):
    tab = open_tab(page, ctx)
    server = tab.get_by_label("서버 URL", exact=True)
    server.fill("https://changed.example.test")
    tab.get_by_role("button", name="저장", exact=True).click()
    expect(tab.get_by_role("status")).to_contain_text("저장했습니다.")
    expect(server).to_have_value("https://changed.example.test")
    return dialog_shot(page, ctx, server)


def load_failure(page, ctx):
    tab = open_tab(page, ctx, "&runtimeLoad=failure", wait="alert")
    alert = tab.get_by_role("alert")
    expect(alert).to_contain_text("런타임 설정 서비스를 사용할 수 없습니다")
    reload = tab.get_by_role("button", name="다시 불러오기", exact=True)
    expect(reload).to_be_enabled()
    return dialog_shot(page, ctx, alert)


def save_failure(page, ctx):
    tab = open_tab(page, ctx, "&runtimeSave=failure")
    server = tab.get_by_label("서버 URL", exact=True)
    server.fill("https://failed.example.test")
    tab.get_by_role("button", name="저장", exact=True).click()
    alert = tab.get_by_role("alert")
    expect(alert).to_contain_text("런타임 설정 서비스를 사용할 수 없습니다")
    expect(server).to_have_value("https://failed.example.test")
    return dialog_shot(page, ctx, alert)


def conflict(page, ctx):
    tab = open_tab(page, ctx, "&runtimeSave=conflict")
    server = tab.get_by_label("서버 URL", exact=True)
    server.fill("https://conflict.example.test")
    tab.get_by_role("button", name="저장", exact=True).click()
    alert = tab.get_by_role("alert")
    expect(alert).to_contain_text("다른 곳에서 먼저 바뀌었습니다")
    expect(tab.get_by_role("button", name="다시 불러오기", exact=True)).to_be_focused(timeout=3000)
    expect(tab.get_by_role("button", name="저장", exact=True)).to_be_disabled()
    return dialog_shot(page, ctx, alert)


def invalid(page, ctx):
    tab = open_tab(page, ctx, "&runtimeSave=invalid")
    server = tab.get_by_label("서버 URL", exact=True)
    server.fill("https://invalid.example.test")
    tab.get_by_role("button", name="저장", exact=True).click()
    alert = tab.get_by_role("alert")
    expect(alert).to_contain_text("입력한 런타임 설정 값이 올바르지 않습니다.")
    expect(alert).to_contain_text("노드 이름")
    expect(alert).not_to_contain_text("NODE_NAME")
    expect(alert).to_have_attribute("data-v3-selectable-content", "true")
    alert.dblclick()
    assert page.evaluate("() => getSelection().toString().length") > 0
    return dialog_shot(page, ctx, alert)


def empty_nodes(page, ctx):
    tab = open_tab(page, ctx, "&runtimeNodes=empty")
    expect(tab.locator("aside")).to_contain_text("등록된 노드가 없습니다.")
    expect(aside_button(tab, "새 노드 추가")).to_be_visible()
    return dialog_shot(page, ctx, tab.locator("aside"))


def long_values(page, ctx):
    tab = open_tab(page, ctx, "&runtimeValues=long")
    aside_button(tab, "오케스트레이터").click()
    dashboard_dir = tab.get_by_label("대시보드 폴더", exact=True)
    expect(dashboard_dir).to_have_value(
        "/srv/soulstream/runtime/very/long/directory/name/for/layout/verification/without/break/opportunities/dashboard-root"
    )
    return dialog_shot(page, ctx, dashboard_dir)


def long_node_values(page, ctx):
    tab = open_tab(page, ctx, "&runtimeValues=long")
    aside_button(tab, "sample-node").click()
    path_input = tab.get_by_label("에이전트 설정 경로", exact=True)
    expect(path_input).to_have_value(
        "/srv/soulstream/nodes/sample-node/agents/configuration/directory/with/a/very/long/path/without/break/opportunities"
    )
    return dialog_shot(page, ctx, path_input)


def focus_after_action(page, ctx):
    tab = open_tab(page, ctx)
    server = tab.get_by_label("서버 URL", exact=True)
    server.fill("https://focus.example.test")
    tab.get_by_role("button", name="저장", exact=True).click()
    expect(tab.get_by_role("status")).to_contain_text("저장했습니다.")
    expect(server).to_be_focused(timeout=3000)
    return dialog_shot(page, ctx, server)


def keyboard(page, ctx):
    tab = open_tab(page, ctx)
    last = tab.get_by_label("규칙 루트 ID", exact=True)
    reload = tab.get_by_role("button", name="다시 불러오기", exact=True)
    last.press("Tab")
    expect(reload).to_be_focused()
    reload.press("Escape")
    expect(page.locator(DIALOG)).to_have_count(0)
    tab = open_tab(page, ctx)
    return dialog_shot(page, ctx)


def overflow(page, ctx):
    tab = open_tab(page, ctx, "&runtimeValues=long")
    aside_button(tab, "sample-node").click()
    field = tab.get_by_label("에이전트 설정 경로", exact=True)
    expect(field).to_be_visible()
    for element in tab.locator("aside, section, input, textarea, select, button, p, h3").all():
        box = element.bounding_box()
        if box:
            assert box["x"] >= -1 and box["x"] + box["width"] <= ctx["width"] + 1, box
    return dialog_shot(page, ctx, field)


def resize(page, ctx):
    tab = open_tab(page, ctx)
    server = tab.get_by_label("서버 URL", exact=True)
    server.fill("https://draft.example.test")
    for width in (390, 1440):
        page.set_viewport_size({"width": width, "height": 900 if width > 640 else 800})
        expect(server).to_have_value("https://draft.example.test")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    return dialog_shot(page, ctx, server)


def fully_visible(item):
    expect(item).to_be_in_viewport(ratio=0.99)


def outcomes(page, ctx):
    for mode in ["invalid", "conflict", "failure", "success"]:
        tab = open_tab(page, ctx, f"&runtimeSave={mode}")
        for target, label in [("노드 기본값", "대시보드 사용자 이름"), ("sample-node", "대시보드 사용자 초상화")]:
            aside_button(tab, target).click()
            field = tab.get_by_label(label, exact=True)
            save = tab.locator("button[type=submit]")
            result = tab.get_by_role("status" if mode == "success" else "alert")
            field.fill("sample-edit")
            save.click()
            fully_visible(result)
            fully_visible(save)
            if mode == "conflict":
                tab.get_by_role("button", name="다시 불러오기", exact=True).click()
            elif mode == "success":
                field.fill("sample-enter")
                field.press("Enter")
                fully_visible(result)
    return dialog_shot(page, ctx)


def stays_put(page, ctx):
    original = page.viewport_size
    crossed = {"width": 600 if original["width"] > 640 else 700, "height": original["height"]}
    tab = open_tab(page, ctx)
    aside_button(tab, "노드 기본값").click()
    pane = page.locator(".config-detail")
    status = tab.get_by_role("status")
    save = tab.locator("button[type=submit]")
    for value in ("/sample-first", "/sample-second"):
        tab.get_by_label("MCP 경로", exact=True).fill(value)
        save.click()
        fully_visible(status)
        fully_visible(save)
    pane.evaluate("e => e.scrollTop = 0")
    expect(status).not_to_be_in_viewport()
    for size in (crossed, original):
        page.set_viewport_size(size)
        page.wait_for_timeout(600)
        assert pane.evaluate("e => e.scrollTop") == 0, size

    aside_button(tab, "sample-node").click()
    for turn in range(2):
        tab.get_by_role("button", name="노드 설정 삭제").click()
        tab.get_by_role("alert").get_by_role("button", name="삭제", exact=True).click()
        expect(status).to_contain_text("삭제했습니다.")
        fully_visible(status)
        if turn == 0:
            pane.evaluate("e => e.scrollTop = e.scrollHeight")
            expect(status).not_to_be_in_viewport()
            for size in (crossed, original):
                page.set_viewport_size(size)
                page.wait_for_timeout(600)
                expect(status).not_to_be_in_viewport()
    return dialog_shot(page, ctx)


def overrides(page, ctx):
    tab = open_tab(page, ctx)
    aside_button(tab, "sample-usage-node").click()
    expect(tab.get_by_text("전역 값 사용", exact=True).first).to_be_visible()
    expect(tab.get_by_text("전역 값으로 되돌리기")).to_have_count(0)
    expect(tab.get_by_text("저장된 값 삭제")).to_have_count(1)
    delete = tab.get_by_role("button", name="노드 설정 삭제")
    delete.click()
    fully_visible(tab.get_by_role("alert"))
    tab.get_by_role("button", name="취소", exact=True).click()
    expect(delete).to_be_focused()
    aside_button(tab, "sample-node").click()
    return dialog_shot(page, ctx, tab.get_by_text("전역 값 덮어쓰기", exact=True))


def localized_tab(page, ctx, lang):
    root = Path(__file__).resolve().parents[2] / "packages/i18n/src/locales" / lang
    title = json.loads((root / "settings.json").read_text())["tabs"]["runtime_config"]["label"]
    return open_tab(page, ctx, language=lang, title=title), json.loads((root / "admin.json").read_text())["runtimeConfig"]


def labels(page, ctx):
    for lang in ["ko", "en", "ja", "zh-Hans"]:
        tab, config = localized_tab(page, ctx, lang)
        for name in [*config["areas"].values(), "sample-node"]:
            aside_button(tab, name).click()
            clipped = tab.locator(FIELD_ROW).locator("label, span.font-medium").evaluate_all(
                "els => els.filter(e => e.clientWidth && e.scrollWidth > e.clientWidth + 1).map(e => e.textContent)")
            assert not clipped, (lang, clipped)
            assert not (orphaned := tab.evaluate(ORPHAN_MS_JS)), (lang, orphaned)
    return dialog_shot(page, ctx)


def sweep(state):
    def run(page, ctx):
        tab = open_tab(page, ctx, "&runtimeSave=failure" if state == "error" else "")
        aside_button(tab, "sample-node").click()
        toggle = tab.get_by_role("switch", name="끝난 카드 폴더 자동 정리")
        expect(toggle).to_be_checked()
        if state in ("en", "ja", "zh-Hans"):
            tab, config = localized_tab(page, ctx, state)
            aside_button(tab, "sample-node").click()
            toggle = tab.get_by_role("switch", name=config["fields"]["node"]["unitFolderSweepEnabled"])
        elif state != "on":
            toggle.click()
            expect(toggle).to_be_focused()
            if state == "resize":
                page.set_viewport_size({"width": 390, "height": 800})
            if state in ("saved", "error"):
                tab.get_by_role("button", name="저장", exact=True).click()
                result = tab.get_by_role("status" if state == "saved" else "alert")
                expect(result).to_contain_text("저장했습니다." if state == "saved" else "런타임 설정 서비스를 사용할 수 없습니다")
                fully_visible(result)
                fully_visible(tab.locator("button[type=submit]"))
            expect(toggle).not_to_be_checked()
        return dialog_shot(page, ctx, None if state in ("saved", "error") else toggle)
    return run


def checked(fn):
    def run(page, ctx):
        assert page.viewport_size["width"] == ctx["width"], (fn.__name__, ctx["width"], page.viewport_size)
        result = fn(page, ctx)
        tab = page.locator(TAB)
        if tab.is_visible():
            broken = tab.evaluate(SPLIT_TOKEN_JS)
            assert not broken, f"낱말 중간 줄바꿈: {broken}"
            assert not (orphaned := tab.evaluate(ORPHAN_MS_JS)), f"(ms) 혼자 줄바꿈: {orphaned}"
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
        {"rule": "contrast", "selector": f"{TAB} button[type=submit]", "why": "대상 밖 공용 Button 토큰의 대비"},
        {"rule": "pill-shape", "selector": '[data-testid="config-category-nav"] button[aria-current="page"]', "why": "대상 밖 기존 ConfigCategoryNav 선택 탭의 공용 rounded-floor 곡률"},
        {"rule": "pill-shape", "selector": f"{TAB} aside [data-settings-list-row]", "why": "대상 밖 기존 SettingsListRow 목록 행의 공용 rounded-floor 곡률"},
        {"rule": "small-target", "selector": f"{TAB} {FIELD_ROW} button[title]", "why": "대상 밖 기존 SettingFieldWidget 비밀 입력 눈 아이콘 단추의 22px 누름 자리"},
        {"rule": "small-target", "selector": f"{TAB} {FIELD_ROW} button[role='switch']", "why": "대상 밖 기존 SettingFieldWidget 스위치의 36×20px 누름 자리"},
    ]
    states = [
        *((f"sweep-{state}", sweep(state), [1440, 390], ["light"]) for state in ("on", "off", "saved", "en")),
        *((f"sweep-{lang}", sweep(lang), [1440], ["light"]) for lang in ("ja", "zh-Hans")),
        ("sweep-error", sweep("error"), [390], ["light"]),
        ("sweep-resize", sweep("resize"), [1440], ["light"]),
        ("outcomes", outcomes, [390, 1440], ["light"]),
        ("overrides", overrides, [1440, 390], ["dark"]),
        ("labels", labels, [1440, 390], ["light"]),
        ("stay", stays_put, [1440, 390], ["light"]),
        ("reference", reference, [1440, 390], ["light", "dark"]),
        ("loading", loading, [1440, 390], ["light"]),
        ("global", global_settings, [1440], ["light", "dark"]),
        ("secrets", secrets, [390], ["light", "dark"]),
        ("node-switch", node_switch, [390], ["dark"]),
        ("node-add", node_add, [390], ["light"]),
        ("save", saved, [1440], ["light"]),
        ("load-failure", load_failure, [390], ["dark"]),
        ("save-failure", save_failure, [1440], ["dark"]),
        ("conflict", conflict, [390], ["light"]),
        ("invalid", invalid, [390], ["dark"]),
        ("empty-nodes", empty_nodes, [390], ["light"]),
        ("long", long_values, [390], ["light"]),
        ("long-node", long_node_values, [1440], ["dark"]),
        ("focus-14", focus_after_action, [1440], ["light"]),
        ("keyboard-15", keyboard, [390], ["dark"]),
        ("overflow-16", overflow, [390], ["light"]),
        ("resize-18", resize, [1440], ["light"]),
    ]
    for name, fn, widths, themes in states:
        probe.state(name, checked(fn), widths=widths, themes=themes, allow=allow, reuse_key=None if name == "sweep-resize" else "runtime-config")
