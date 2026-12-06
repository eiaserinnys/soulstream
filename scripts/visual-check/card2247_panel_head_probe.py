#!/usr/bin/env python3
"""패널 머리의 두 줄 배치와 조작을 실제 화면에서 확인한다."""
import atexit
import sys
from pathlib import Path
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))

from playwright.sync_api import expect
from card2120_desk_fixtures import LONG_TITLE, desk_cards, item
from card2120_desk_page import UNREAD, detail, note, prepare, settled
from card2120_desk_probe import BEHIND, CARD_DETAIL, CHAT_EDGE, stop
from card2187_chat_column_probe import FULLSCREEN_CHAT, chat, open_chat, keyboard, failure, focus
from card2187_review_fixtures import FILES_ALLOW, files_fixture, files_pane, route_sessions
from cards_i18n import DETAIL
from lang_cjk import FOLDER, PROJECT, RUN, SAMPLES, SweepFolder
from settings_i18n import start_vite
from settings_toolbar_fakes import Fake

WIDTHS = [1440, 1024, 390, 360]
THEMES = ["light", "dark"]
TITLES = {"short": SAMPLES["ko"][0], "korean": LONG_TITLE, "english": "LongUnbrokenWord" * 15}
COVERED = tuple({"rule": rule, "selector": f":is({BEHIND}, {BEHIND} *):not(.v3-panel-head, .v3-panel-head *)",
                 "why": "의도한 덮음: 작업대 막 밑의 바깥 화면"} for rule in ("overlap", "contrast"))


def measure(page, ctx, header):
    expect(header).to_be_visible()
    covered_matches = header.evaluate("""(header, selectors) => [header, ...header.querySelectorAll('*')]
      .filter(node => selectors.some(selector => node.matches(selector))).length""", [item["selector"] for item in COVERED])
    assert covered_matches == 0, ("머리 요소가 덮음 허용에 포함됨", covered_matches)
    header.screenshot(path=str(ctx["out"] / f"before-check-{ctx['name']}-{ctx['width']}-{ctx['theme']}.png"))
    values = header.evaluate("""el => {
      const rect = node => {const r = node.getBoundingClientRect(); return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height}};
      const h=rect(el), style=getComputedStyle(el), row=el.querySelector('.v3-panel-header-controls');
      const title=el.querySelector('.v3-panel-header-title'), text=title?.querySelector('.v3-task-title-button, .v3-chat-session-title strong');
      const actions=[...el.querySelectorAll('.v3-panel-header-actions .dashboard-icon-cap')].map(rect);
      const leading=[...el.querySelectorAll('.v3-panel-header-leading .dashboard-icon-cap')].map(rect);
      const chips=[...el.querySelectorAll('.v3-panel-header-chips > *')].map(node=>({
        text:node.textContent.trim(), box:rect(node), scroll:node.scrollWidth, client:node.clientWidth, model:node.matches('[data-testid="session-model-preset"]'),
        iconOnly:node.hasAttribute('data-icon-only'), labelHidden:!!node.querySelector('.v3-folder-status-label.sr-only'), accessible:node.getAttribute('aria-label'), tooltip:node.getAttribute('title'),
        children:[...node.querySelectorAll('button, button span, .v3-status-chip > span, [data-slot="status-chip"]')].filter(child=>getComputedStyle(child).display!=='inline' && !child.classList.contains('sr-only') && getComputedStyle(child).clipPath==='none').map(child=>({text:child.textContent.trim(),scroll:child.scrollWidth,client:child.clientWidth}))
      }));
      const inline=el.classList.contains('v3-inline-folder-header');
      const reviewPage=el.parentElement.matches('[data-testid="components-review"], [data-testid="dialogues-review"]');
      const body=inline && (reviewPage ? el.parentElement.querySelector('.v3-task-detail-layout, .v3-dialogue-controls') : el.parentElement.querySelector('.v3-task-detail-content'));
      const section=inline && (reviewPage ? body : body?.querySelector('.v3-detail-section-head'));
      el.lang='ja';
      const japaneseWordBreak=text && getComputedStyle(text).wordBreak;
      el.lang='zh-Hans';
      const chineseWordBreak=text && getComputedStyle(text).wordBreak;
      el.removeAttribute('lang');
      return {header:h, inner:[h.left+parseFloat(style.paddingLeft),h.right-parseFloat(style.paddingRight)],
        row:row && rect(row), title:title && rect(title), text:text && {box:rect(text),clamp:getComputedStyle(text).webkitLineClamp,
          height:text.clientHeight,scrollHeight:text.scrollHeight,line:parseFloat(getComputedStyle(text).lineHeight),fontSize:getComputedStyle(text).fontSize,
          wordBreak:getComputedStyle(text).wordBreak,japaneseWordBreak,chineseWordBreak,overflow:getComputedStyle(text).textOverflow},
        legacyMatches:[row,title].map(node=>node?.matches('.v3-chat-header > div:not(.v3-chat-session-title)')),
        direction:row && getComputedStyle(row).flexDirection,
        actions,leading,chips,inlineBody:body && rect(body),inlineSection:section && rect(section),
        bottomBorder:parseFloat(style.borderBottomWidth),bottomMargin:parseFloat(style.marginBottom),
        buttons:[...el.querySelectorAll('.dashboard-icon-cap')].map(button=>({box:rect(button),small:button.classList.contains('dashboard-icon-cap--small')})),
        document:[document.documentElement.scrollWidth,innerWidth]};
    }""")
    note(ctx, covered_head_matches=covered_matches, **values)
    assert values["row"] and values["title"], values
    assert abs(values["title"]["left"] - values["inner"][0]) <= 1, values
    assert abs(values["title"]["right"] - values["inner"][1]) <= 1, values
    assert values["title"]["top"] > values["row"]["bottom"], values
    assert values["text"]["clamp"] == "3" and values["text"]["height"] <= values["text"]["line"] * 3 + 1, values
    assert values["text"]["overflow"] == "ellipsis", values
    assert values["text"]["japaneseWordBreak"] == values["text"]["chineseWordBreak"] == "normal", values
    assert values["text"]["box"]["width"] >= values["title"]["width"] - 1, values
    assert values["document"][0] <= values["document"][1], values
    issues = []
    for chip in values["chips"]:
        if chip["model"]:
            continue
        if chip["iconOnly"] and (not chip["labelHidden"] or not chip["accessible"] or chip["accessible"] != chip["tooltip"]):
            issues.append(("아이콘 상태 이름", chip))
        if not chip["iconOnly"] and (chip["scroll"] > chip["client"] + 1 or any(child["scroll"] > child["client"] + 1 for child in chip["children"])):
            issues.append(("칩 글자 잘림", chip))
    actions = values["actions"]
    if any(abs(box["width"] - 44) > 1 or abs(box["height"] - 44) > 1 for box in actions):
        issues.append(("행동 단추 크기", actions))
    if any(abs(actions[i]["left"] - actions[i-1]["right"] - 4) > 1 for i in range(1, len(actions))):
        issues.append(("행동 단추 간격", actions))
    if header.evaluate("el => el.classList.contains('v3-chat-header')") and actions and values["chips"]:
        row_title_gap = values["title"]["top"] - values["row"]["bottom"]
        if abs(row_title_gap - 16) > 1:
            issues.append(("제목 간격", row_title_gap))
        chip_boxes = [chip["box"] for chip in values["chips"] if chip["box"]["width"] and chip["box"]["height"]]
        first = chip_boxes[0]
        if abs((first["top"] + first["bottom"] - actions[0]["top"] - actions[0]["bottom"]) / 2) > 1:
            issues.append(("첫 칩과 단추 세로 정렬", first, actions[0]))
        lines = []
        for box in chip_boxes:
            center = (box["top"] + box["bottom"]) / 2
            line = next((line for line in lines if abs(line["center"] - center) <= 1), None)
            if line is None:
                lines.append({"center": center, "top": box["top"], "bottom": box["bottom"]})
            else:
                line["top"] = min(line["top"], box["top"])
                line["bottom"] = max(line["bottom"], box["bottom"])
        lines.sort(key=lambda line: line["top"])
        if len(lines) > 1:
            title_gap = values["title"]["top"] - lines[-1]["bottom"]
            if any(lines[i]["top"] - lines[i-1]["bottom"] > title_gap - 4 for i in range(1, len(lines))):
                issues.append(("칩 줄 간격", lines, title_gap))
    leading = values["leading"]
    if any(abs(leading[i]["left"] - leading[i-1]["right"] - 4) > 1 for i in range(1, len(leading))):
        issues.append(("앞 단추 간격", leading))
    if values["inlineBody"] and values["inlineSection"]:
        if abs(values["title"]["left"] - values["inlineSection"]["left"]) > 1 or abs(values["inner"][1] - values["inlineBody"]["right"]) > 1:
            issues.append(("인라인 본문 정렬", values["inlineBody"], values["inlineSection"]))
    if header.evaluate("el => !!el.closest('.v3-card-detail')") and (values["bottomBorder"] or values["bottomMargin"]):
        issues.append(("카드 구분선과 여백", values["bottomBorder"], values["bottomMargin"]))
    assert not issues, issues
    for button in values["buttons"]:
        box = button["box"]
        size = 32 if button["small"] else 44
        assert abs(box["width"] - size) <= 1 and abs(box["height"] - size) <= 1, values
        assert box["left"] >= values["inner"][0] - 1 and box["right"] <= values["inner"][1] + 1, values
        assert box["top"] >= values["row"]["top"] - 1 and box["bottom"] <= values["row"]["bottom"] + 1, values


def desk(page, ctx, title):
    open_title_desk(page, ctx, title)
    measure(page, ctx, detail(page).locator("header"))


def open_title_desk(page, ctx, title, status=None, complete=False):
    cards = desk_cards(TITLES[title])
    if status:
        cards[0]["status"] = status
    if complete:
        cards[0]["items"] = [item(1, "확인한 항목", "confirmed")]
    prepare(page, ctx, cards, UNREAD, ctx["width"])
    page.add_init_script("""document.addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style');
      style.textContent = '[data-testid="v3-session-stream-retry"] { display: none !important; }';
      document.head.append(style);
    });""")
    route_sessions(page, cards)
    files_fixture(page)
    page.goto(ctx["base_url"] + "/", wait_until="domcontentloaded")
    expect(page.get_by_test_id("v3-global-toolbar")).to_be_visible(timeout=120000)
    page.locator('.v3-card-board [data-card-id="desk-2120"] .v3-postit-open').click()
    settled(page)


def complete_card(page, ctx):
    open_title_desk(page, ctx, "short", complete=True)
    header = detail(page).locator("header")
    action = header.locator(".v3-folder-header-actions[data-complete-emphasis] > .dashboard-icon-cap").last
    expect(action).to_be_visible()
    colors = action.evaluate("""el => {
      const sample = document.createElement('span');
      sample.style.backgroundColor = 'var(--v3-complete)';
      el.appendChild(sample);
      const result = [getComputedStyle(el).backgroundColor, getComputedStyle(sample).backgroundColor];
      sample.remove();
      return result;
    }""")
    assert colors[0] == colors[1], colors
    note(ctx, complete_action_colors=colors)
    measure(page, ctx, header)


def open_session(page, ctx, title):
    open_title_desk(page, ctx, title)
    if ctx["width"] <= 760:
        detail(page).get_by_role("tab", name="세션", exact=False).click()
        detail(page).locator(".v3-card-session-history .v3-run-open").first.click()
        expect(chat(page)).to_be_visible()
    else:
        open_chat(page)


def session(page, ctx, title):
    open_session(page, ctx, title)
    measure(page, ctx, chat(page).locator(".v3-chat-header"))


def standalone(page, ctx, title):
    cards = desk_cards(TITLES[title])
    prepare(page, ctx, cards, UNREAD, ctx["width"])
    route_sessions(page, cards)
    files_fixture(page)
    session_id = cards[0]["assigneeSessionId"]
    session_data = {"agentSessionId": session_id, "displayName": TITLES[title], "status": "completed",
                    "eventCount": 2, "createdAt": cards[0]["createdAt"], "updatedAt": cards[0]["updatedAt"],
                    "nodeId": cards[0]["nodeId"], "agentId": "agent-s", "agentName": "새마음", "folderId": None,
                    "modelPreset": "fixture-long-model"}
    pending = []
    def sessions(route):
        if ctx["width"] <= 760 and not pending:
            pending.append(route)
        else:
            route.fulfill(json={"sessions": [session_data], "total": 1})
    page.route(lambda url: urlsplit(url).path == "/api/sessions", sessions)
    page.route(lambda url: urlsplit(url).path.endswith("/model-presets"),
               lambda route: route.fulfill(json={"model_presets": [{"id": "fixture-long-model", "label": "Long sample model name for panel testing"}]}))
    page.goto(f"{ctx['base_url']}/?session={cards[0]['assigneeSessionId']}", wait_until="domcontentloaded")
    if ctx["width"] <= 760:
        page.get_by_test_id("v3-mobile-tab-chat").click()
        assert pending, "세션 조회가 시작되지 않았습니다"
        pending[0].fulfill(json={"sessions": [session_data], "total": 1})
    pane = page.get_by_test_id("v3-standalone-session-chat")
    expect(pane).to_be_visible(timeout=30000)
    expect(pane.get_by_test_id("session-model-preset")).to_be_visible()
    assert 0 <= pane.bounding_box()["y"] < page.viewport_size["height"]
    measure(page, ctx, pane.locator(".v3-chat-header"))


def folder(page, ctx, title, longest_status=False):
    fake = SweepFolder()
    fake.authenticated = True
    language = "en" if longest_status else "ko"
    fake.preferences["language"] = language
    page.add_init_script(f"localStorage.setItem('ls.webglGlass','0'); localStorage.setItem('soul-language','{language}')")
    page.route("**/api/**", fake.handle)
    def folder_route(route):
        value = {**FOLDER, "name": TITLES[title]}
        cards = [{**DETAIL["card"], "folderId": FOLDER["id"], "status": "running"}] if longest_status else []
        route.fulfill(json={"folder": value, "page": {**PROJECT, "title": TITLES[title]}, "blocks": [], "sections": [], "cards": cards,
                            "subfolders": {"items": [], "nextCursor": None}, "sessions": {"items": [RUN], "nextCursor": None}})
    page.route(lambda url: urlsplit(url).path == "/api/planner/folders/demo-folder", folder_route)
    page.goto(ctx["base_url"] + "/?folder=demo-folder", wait_until="domcontentloaded")
    header = page.locator(".v3-folder-panel-header")
    expect(header).to_be_visible(timeout=30000)
    if longest_status:
        chip = header.locator(".v3-status-chip")
        expect(chip).to_have_attribute("title", "In progress")
        if ctx["width"] == 360:
            expect(chip).to_have_attribute("data-icon-only", "true")
            page.set_viewport_size({"width": 1440, "height": 900})
            expect(chip).not_to_have_attribute("data-icon-only", "true")
            page.set_viewport_size({"width": 360, "height": 844})
            expect(chip).to_have_attribute("data-icon-only", "true")
    measure(page, ctx, header)


def review_page(page, ctx, name):
    fake = Fake(user_prefs={"wallpaper": {"mode": "bokeh"}, "uploaded": False})
    page.route("**/api/**", fake.handle)
    page.route("**/cogito/**", fake.handle)
    page.add_init_script(f"localStorage.setItem('soul-dashboard-theme','{ctx['theme']}'); localStorage.setItem('ls.webglGlass','0'); localStorage.setItem('soul-language','ko')")
    page.goto(f"{ctx['base_url']}/{name}", wait_until="domcontentloaded")
    root = page.get_by_test_id("components-review" if name == "components" else "dialogues-review")
    expect(root).to_be_visible(timeout=120000)
    measure(page, ctx, root.locator(":scope > header").first)
    if name == "components":
        samples = page.get_by_test_id("components-panel-headers")
        sample_status = samples.locator(".v3-folder-panel-header .v3-status-chip")
        expect(sample_status).to_have_attribute("title", "In progress")
        if ctx["width"] == 360:
            expect(sample_status).to_have_attribute("data-icon-only", "true")
        for header in samples.locator("header").all():
            header.scroll_into_view_if_needed()
            if header.evaluate("el => el.classList.contains('v3-chat-header')"):
                page.screenshot(path=str(ctx["out"] / f"components-session-{ctx['width']}-{ctx['theme']}.png"))
            measure(page, ctx, header)


def files(page, ctx):
    open_session(page, ctx, "short")
    chat(page).get_by_role("button", name="파일", exact=True).click()
    pane = files_pane(page)
    expect(pane).to_be_visible()
    header = pane.locator(".v3-chat-header")
    header.screenshot(path=str(ctx["out"] / f"files-{ctx['width']}-{ctx['theme']}.png"))
    note(ctx, header=header.bounding_box())


def narrow(page, ctx):
    desk(page, ctx, "korean")


def edit_title(page, ctx):
    open_title_desk(page, ctx, "short")
    title = detail(page).locator(".v3-task-title-button")
    title.click()
    editor = detail(page).locator(".v3-task-title-input")
    expect(editor).to_be_focused()
    editor.fill("편집 중인 제목")
    geometry = editor.evaluate("""el => { const a=el.getBoundingClientRect(), b=el.closest('.v3-panel-header-title').getBoundingClientRect(); return [a.left,a.right,b.left,b.right]; }""")
    assert abs(geometry[0] - geometry[2]) <= 1 and abs(geometry[1] - geometry[3]) <= 1, geometry
    page.screenshot(path=str(ctx["out"] / f"title-edit-{ctx['width']}-{ctx['theme']}.png"))
    page.keyboard.press("Escape")
    expect(title).to_be_visible()
    expect(title).to_be_focused()
    title.click()
    expect(editor).to_be_focused()
    page.keyboard.press("Enter")
    expect(title).to_be_focused()
    note(ctx, input_focus="제목 입력", enter="변경 없이 닫기", escape="원래 제목 복원", focus_after="제목")


def status_menu(page, ctx, fallback=False, mouse=False):
    open_title_desk(page, ctx, "short", "awaiting_verification" if fallback else None)
    chip = detail(page).locator("header .v3-panel-header-chips button")
    if mouse:
        chip.click()
    else:
        chip.focus()
        page.keyboard.press("Enter")
    expect(page.locator("[data-card-status-picker]")).to_be_visible()
    options = page.locator('[data-card-status-picker] [aria-label="카드 상태 목록"] button')
    selected = page.locator('[data-card-status-picker] [aria-label="카드 상태 목록"] button[aria-pressed="true"]')
    expect(options.first).to_be_enabled()
    if mouse:
        expect(chip).to_be_focused()
    elif fallback:
        expect(selected).to_have_count(0)
        expect(options.first).to_be_focused()
    else:
        expect(selected).to_be_focused()
    first_focus = page.evaluate("() => document.activeElement?.getAttribute('aria-label') || document.activeElement?.textContent?.trim()")
    page.keyboard.press("Escape")
    expect(page.locator("[data-card-status-picker]")).to_have_count(0)
    expect(chip).to_be_focused()
    note(ctx, first_focus=first_focus, enter="상태 메뉴 열기", escape="상태 메뉴 닫기", focus_after="상태 칩")


def resize_title(page, ctx):
    open_title_desk(page, ctx, "short")
    detail(page).locator(".v3-task-title-button").click()
    editor = detail(page).locator(".v3-task-title-input")
    editor.fill("입력 중인 제목")
    for width in (390, 1440):
        page.set_viewport_size({"width": width, "height": 900})
        expect(editor).to_have_value("입력 중인 제목")
        expect(editor).to_be_visible()
    note(ctx, widths=[1440, 390, 1440], draft=editor.input_value())


def scenario(probe):
    process, base = start_vite()
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce")
    allow = COVERED + CARD_DETAIL + CHAT_EDGE + FILES_ALLOW + FULLSCREEN_CHAT
    for title in TITLES:
        for surface, fn in (("folder", folder), ("card", desk), ("session", session), ("standalone", standalone)):
            probe.state(f"{surface}-{title}", lambda page, ctx, fn=fn, title=title: fn(page, ctx, title), widths=WIDTHS, themes=THEMES, allow=allow)
    probe.state("folder-long-status", lambda page, ctx: folder(page, ctx, "short", longest_status=True), widths=[1440, 360], themes=THEMES, allow=allow)
    probe.state("card-complete", complete_card, widths=[1440, 360], themes=THEMES, allow=allow)
    review_allow = tuple({"rule": rule, "selector": ":not(.v3-panel-head, .v3-panel-head *)", "why": "대상 밖 기존 결함: 검수 창의 다른 표본"} for rule in ("contrast", "overlap", "clipped-text"))
    for name in ("components", "dialogues"):
        probe.state(f"review-{name}", lambda page, ctx, name=name: review_page(page, ctx, name), widths=[1440, 360], themes=["light"], allow=allow + review_allow)
    probe.state("files", files, widths=[1440, 1024, 390, 360], themes=THEMES, allow=allow)
    probe.state("op14-focus", focus, widths=[1440], themes=["light"], allow=allow)
    probe.state("op14-title-edit", edit_title, widths=[390], themes=["light"], allow=allow)
    probe.state("op15-status-menu", status_menu, widths=[1440], themes=["light"], allow=allow)
    probe.state("op15-status-fallback", lambda page, ctx: status_menu(page, ctx, fallback=True), widths=[1440], themes=["light"], allow=allow)
    probe.state("op15-status-mouse", lambda page, ctx: status_menu(page, ctx, mouse=True), widths=[1440], themes=["light"], allow=allow)
    probe.state("op15-keyboard", keyboard, widths=[960], themes=["light"], allow=allow)
    probe.state("op16-long", narrow, widths=[360], themes=THEMES, allow=allow)
    probe.state("op16-folder", lambda page, ctx: folder(page, ctx, "korean"), widths=[360], themes=THEMES, allow=allow)
    probe.state("op16-session", lambda page, ctx: session(page, ctx, "korean"), widths=[360], themes=THEMES, allow=allow)
    probe.state("op16-standalone", lambda page, ctx: standalone(page, ctx, "korean"), widths=[360], themes=THEMES, allow=allow)
    probe.state("op17-failure", failure, widths=[1440], themes=["light"], allow=allow)
    probe.state("op18-resize", resize_title, widths=[1440], themes=["light"], allow=allow)
