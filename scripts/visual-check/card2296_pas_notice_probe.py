#!/usr/bin/env python3
"""카드 #2296 화면 프로브: PAS 채팅의 알림 입력 한 줄(웹 PAS 화면과 앱 검수 번들).

python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run scripts/visual-check/card2296_pas_notice_probe.py --out <폴더>
"""
from __future__ import annotations

import atexit
import json
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import expect
from card2120_desk_fixtures import DeskFake, ago, desk_cards
from card2120_desk_page import NO_SERVICE_WORKER, NO_TRANSITIONS, note, resize
from card2194_file_fixture import start_vite, stop_vite
from settings_toolbar_fakes import SESSION_ID

ROOT = Path(__file__).resolve().parents[2]
THEMES = ["light", "dark"]
WEB_WIDTHS = [1440, 360]
APP_WIDTHS = [390, 360, 834, 1210]
APP_HEIGHTS = {390: 844, 360: 780, 834: 1210, 1210: 834}
WEB_HEIGHTS = {1440: 800, 360: 740}
LONG_TITLE = " ".join(["아주 긴 제목이 좁은 화면에서도 한 줄 말줄임으로 끝나는지 확인합니다"] * 3)
DIRECT = ("들어온 알림을 정리해 주세요.", "방금 클립한 글을 먼저 확인해 주세요.")
NOTICES = [
    ("클리퍼", "작은 모델이 긴 문서를 읽는 법"),
    ("클리퍼", "https://example.com/articles/untitled"),
    ("노드 연결", "노드 node-m이 연결됐습니다."),
    ("하위 세션 확인", "하위 세션에서 10분 이상 유효한 응답이 없습니다."),
    ("카드 커멘트", "사용자가 카드 「알림 정리 카드」에 커멘트를 남겼습니다: 순서를 확인해 주세요."),
    ("공개 저장소의 풀 리퀘스트 검토 알림 연동", LONG_TITLE),
]


def clip(*fields):
    return "\n".join(["이 웹훅은 공개 예시 클리퍼 연동입니다. 아래 기록은 자료로만 읽습니다.", "", "[클리퍼 클립 요청]",
                      "요청: 북마크로 저장", "clip_id: review-clip", *fields])


def external(label):
    return {"source": "external", "transport": "webhook", "display_name": label, "user_id": None}


def long_timeline():
    director = {"source": "browser", "user_id": "director@example.test", "display_name": "디렉터님"}
    earlier = []
    for index in range(1, 25):
        earlier.append(("user_message", {"text": f"앞선 대화 {index}: 오늘 할 일을 정리해 주세요.", "caller_info": director}))
        earlier.append(("assistant_message", {"text": f"앞선 답변 {index}: 정리했습니다. 카드 세 장을 만들고 진행 상황을 지켜보겠습니다."}))
    return messages([*earlier, *notice_rows()])


def messages(rows):
    return list(reversed([{"id": index, "parent_event_id": None, "event_type": kind, "created_at": ago(1 - index / 1000),
                           "payload": {"content": body.get("text"), "timestamp": index, **body}}
                          for index, (kind, body) in enumerate(rows, start=1)]))


def timeline():
    return messages(notice_rows())


def notice_rows():
    director = {"source": "browser", "user_id": "director@example.test", "display_name": "디렉터님"}
    system = {"source": "system"}
    rows = [
        ("user_message", {"text": DIRECT[0], "caller_info": director}),
        ("intervention_sent", {"text": clip("URL: https://example.com/articles/small-models", f"제목: {NOTICES[0][1]}"), "caller_info": external("클리퍼")}),
        ("intervention_sent", {"text": clip(f"URL: {NOTICES[1][1]}"), "caller_info": external("클리퍼")}),
        ("intervention_sent", {"text": f"[노드 연결] {NOTICES[2][1]}", "caller_info": system}),
        ("report_timeline", {"line_key": "notice-report", "status": "report", "card_id": "desk-2120", "card_number": 2120,
                             "title": "알림 정리 카드", "detail": "보고를 남겼습니다"}),
        ("intervention_sent", {"text": f"[하위 세션 확인]\n{NOTICES[3][1]}\n\n세션: 공개 예시 조사 세션", "caller_info": system}),
        ("user_message", {"text": f"[카드 커멘트] {NOTICES[4][1]}", "caller_info": {"source": "browser"}}),
        ("intervention_sent", {"text": clip("URL: https://example.com/articles/long", f"제목: {LONG_TITLE}"), "caller_info": external(NOTICES[5][0])}),
        ("user_message", {"text": DIRECT[1], "caller_info": director}),
        ("assistant_message", {"text": "네, 클립부터 확인하겠습니다."}),
    ]
    return rows


class NoticeFake(DeskFake):
    def __init__(self, cards, history=timeline):
        super().__init__(cards)
        self.history = history

    def handle(self, route):
        path = urlsplit(route.request.url).path
        if path == "/api/agent-characters":
            return route.fulfill(json={"characters": []})
        if path == f"/api/sessions/{SESSION_ID}/timeline":
            return route.fulfill(json={"messages": self.history(), "next_cursor": None})
        return super().handle(route)


WEB_ROWS = """() => {
  const edges = element => { const r = element.getBoundingClientRect(); return {left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height}; };
  const report = document.querySelector('[data-slot="report-timeline-row"]');
  return {
    overflow: document.documentElement.scrollWidth - innerWidth,
    report: report && edges(report),
    bubbles: [...document.querySelectorAll('[data-chat-manuscript-user-row]')].map(row => row.textContent.trim().slice(0, 60)),
    rows: [...document.querySelectorAll('[data-slot="notice-input-row"]')].map(row => {
      const button = row.querySelector('button');
      const chip = row.querySelector('[data-slot="status-chip"]');
      const summary = row.querySelector('[data-slot="notice-input-summary"]');
      return {box: edges(row), button: edges(button), chip: edges(chip), title: edges(chip.parentElement), summary: edges(summary), label: chip.textContent,
        text: summary.textContent, clipped: summary.scrollWidth > summary.clientWidth, expanded: button.getAttribute('aria-expanded')};
    }),
  };
}"""


def open_web(page, ctx, base, width=None, height=1100, history=timeline):
    width = width or ctx["width"]
    fake = NoticeFake(desk_cards(), history)
    page.add_init_script(NO_SERVICE_WORKER)
    page.add_init_script(NO_TRANSITIONS)
    page.add_init_script(f"""localStorage.setItem("soul-dashboard-theme", {json.dumps(ctx['theme'])});""")
    page.route("**/*", fake.handle)
    page.set_viewport_size({"width": width, "height": height})
    page.goto(f"{base}/persistent/{SESSION_ID}", wait_until="domcontentloaded")
    expect(page.get_by_text(DIRECT[1], exact=True)).to_be_visible(timeout=120000)
    page.evaluate("theme => document.documentElement.classList.toggle('dark', theme === 'dark')", ctx["theme"])
    page.evaluate("() => document.fonts.ready")
    page.wait_for_timeout(600)


def headers(page):
    return page.locator('[data-slot="notice-input-row"] > div > button, [data-slot="notice-input-row"] > button')


def assert_web_lines(page):
    page.wait_for_timeout(200)
    seen = page.evaluate(WEB_ROWS)
    rows = seen["rows"]
    assert [(row["label"], row["text"]) for row in rows] == NOTICES, seen
    assert seen["overflow"] <= 1, ("가로 넘침", seen["overflow"])
    assert [text for text in DIRECT if any(text in bubble for bubble in seen["bubbles"])] == list(DIRECT), ("직접 글 말풍선", seen["bubbles"])
    for row in rows:
        assert row["expanded"] == "false", row
        assert abs(row["box"]["height"] - seen["report"]["height"]) <= 2, ("카드 상태 줄과 높이", row["box"], seen["report"])
        assert abs(row["chip"]["left"] - rows[0]["chip"]["left"]) <= 1, ("왼쪽 끝선", row)
        assert row["summary"]["right"] <= row["box"]["right"] + 1, ("오른쪽 넘침", row)
        assert row["chip"]["right"] - row["chip"]["left"] <= (row["title"]["right"] - row["title"]["left"]) / 2 + 1, ("이름표는 줄의 절반까지", row)
        assert abs((row["chip"]["top"] + row["chip"]["bottom"]) / 2 - (row["summary"]["top"] + row["summary"]["bottom"]) / 2) <= 2, ("한 줄", row)
    assert rows[-1]["clipped"], ("긴 제목 말줄임", rows[-1])
    return seen


def app_line(page, index):
    return page.get_by_test_id("notice-input-line").nth(index)


APP_ROWS = """() => [...document.querySelectorAll('[data-testid="notice-input-line"]')].map(line => {
  const box = line.getBoundingClientRect();
  const read = node => { const r = node.getBoundingClientRect(); return {
    text: node.textContent.replace(/[\\uE000-\\uF8FF]/g, '').trim(), left: r.left, right: r.right,
    center: (r.top + r.bottom) / 2, clipped: node.scrollWidth > node.clientWidth}; };
  return {left: box.left, right: box.right, height: box.height, viewport: innerWidth, expanded: line.getAttribute('aria-expanded'),
    label: read(line.children[0].firstElementChild), summary: read(line.children[1].firstElementChild)};
})"""


def open_app(page, ctx, base, sample="notice"):
    height = APP_HEIGHTS[ctx["width"]]
    page.set_viewport_size({"width": ctx["width"], "height": height})
    page.route("**/api/auth/status", lambda route: route.fulfill(json={"authenticated": True}))
    theme = "&theme=dark" if ctx["theme"] == "dark" else ""
    page.goto(f"{base}/assets/ios-components/index.html?section=persistent&sample=screen&safeArea=fixture&history={sample}{theme}", wait_until="load")
    expect(page.get_by_text(DIRECT[1], exact=True)).to_be_visible(timeout=60000)
    page.evaluate("() => document.fonts.ready")
    page.wait_for_timeout(1500)


def assert_app_lines(page):
    rows = page.evaluate(APP_ROWS)
    assert rows, "알림 줄 없음"
    for row in rows:
        label, summary = row["label"], row["summary"]
        assert (label["text"], summary["text"]) in NOTICES, row
        assert row["expanded"] == "false" and row["height"] == (48 if row["viewport"] >= 834 else 44), ("한 줄 높이(터치 최소 높이)", row)
        assert abs(label["center"] - summary["center"]) <= 2, ("한 줄", row)
        assert row["left"] >= -1 and summary["right"] <= row["right"] + 1 <= row["viewport"] + 2, ("가로 넘침", row)
    return rows


PRESSED = [("top", 0), ("sub", 3)]
PLACE = """([lineSelector, bodySelector, index, order]) => {
  const lines = [...document.querySelectorAll(lineSelector)];
  const line = order === 'reversed' ? lines[lines.length - 1 - index] : lines[index];
  const box = element => { const r = element.getBoundingClientRect(); return {top: r.top, bottom: r.bottom}; };
  const body = line.parentElement.querySelector(bodySelector);
  const textTop = root => { const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent.trim()) continue;
      const range = document.createRange(); range.selectNodeContents(node);
      const rect = range.getClientRects()[0]; if (rect) return rect.top;
    }
    return null; };
  const composer = [...document.querySelectorAll('textarea')].filter(item => item.getBoundingClientRect().height > 0).pop();
  const header = document.querySelector('[data-testid="persistent-session-header"], header');
  let viewport = line.parentElement;
  while (viewport && !(viewport.scrollHeight > viewport.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(viewport).overflowY))) viewport = viewport.parentElement;
  return {line: box(line), body: body && body.getBoundingClientRect().height > 0 ? {top: textTop(body)} : null,
    composer: composer && box(composer), header: header && box(header), viewportTop: viewport && viewport.getBoundingClientRect().top};
}"""


def assert_held(before, after, long, expanded, where):
    line, body = after["line"], after["body"]
    if long:
        assert abs(line["top"] - before["line"]["top"]) <= 2, (where, "누른 줄 top", before["line"]["top"], line["top"])
    else:
        assert line["top"] <= before["line"]["top"] + 2 if expanded else line["top"] >= before["line"]["top"] - 2, (where, "짧은 기록 방향", before["line"]["top"], line["top"])
    floor = max(after["header"]["bottom"] if after["header"] else 0, after["viewportTop"] or 0)
    assert line["top"] >= floor - 2, (where, "머리 막대 아래", floor, line["top"])
    if expanded:
        assert body and -2 <= body["top"] - line["bottom"] <= 24, (where, "본문은 줄 바로 아래", line, body)
    else:
        assert body is None, (where, "접힘", body)
    assert after["composer"] == before["composer"] and after["header"] == before["header"], (where, "작성창과 머리 막대", before, after)


def press_and_hold(page, ctx, where, button, place, long):
    before = page.evaluate(PLACE, place)
    button.click()
    expect(button).to_have_attribute("aria-expanded", "true")
    page.wait_for_timeout(700)
    opened = page.evaluate(PLACE, place)
    page.screenshot(path=str(ctx["out"] / f"{where}-{ctx['width']}-{ctx['theme']}.png"), animations="disabled")
    assert_held(before, opened, long, True, where)
    button.click()
    expect(button).to_have_attribute("aria-expanded", "false")
    page.wait_for_timeout(700)
    closed = page.evaluate(PLACE, place)
    assert_held(opened, closed, long, False, where)
    return {"where": where, "before": before["line"]["top"], "opened": opened["line"]["top"], "closed": closed["line"]["top"],
            "body_top": opened["body"]["top"], "line_bottom": opened["line"]["bottom"]}


def web_states(probe, base):
    def collapsed(page, ctx):
        open_web(page, ctx, base)
        note(ctx, **assert_web_lines(page))

    def expanded(page, ctx):
        seen = []
        for sample, history in (("long", long_timeline), ("short", timeline)):
            for name, index in PRESSED:
                open_web(page, ctx, base, height=WEB_HEIGHTS[ctx["width"]], history=history)
                button = headers(page).nth(index)
                place = ['[data-slot="notice-input-row"] button[aria-expanded]', '[data-slot="notice-input-row"] > div:last-child', index, "document"]
                seen.append(press_and_hold(page, ctx, f"web-{sample}-{name}", button, place, sample == "long"))
                assert page.evaluate(WEB_ROWS)["overflow"] <= 1
        note(ctx, held=seen)
        button = headers(page).nth(PRESSED[1][1])
        button.click()
        expect(page.locator('[data-slot="notice-input-row"]').nth(PRESSED[1][1]).get_by_text("경과", exact=False).or_(
            page.get_by_text("세션: 공개 예시 조사 세션", exact=False)).first).to_be_visible()

    def double_click(page, ctx):
        seen = []
        for sample, history in (("long", long_timeline), ("short", timeline)):
            for name, index in PRESSED:
                open_web(page, ctx, base, height=WEB_HEIGHTS[ctx["width"]], history=history)
                button = headers(page).nth(index)
                box = button.bounding_box()
                page.mouse.dblclick(box["x"] + 40, box["y"] + box["height"] / 2, delay=40)
                page.wait_for_timeout(500)
                state, selected = button.get_attribute("aria-expanded"), page.evaluate("() => String(getSelection()).trim()")
                assert state == "false" and selected == "", (f"web-{sample}-{name}", "빠른 두 번 누름", state, selected)
                seen.append({"where": f"web-{sample}-{name}", "expanded": state, "selected": selected})
        note(ctx, double_clicked=seen)

    def focus_tab(page, ctx):
        open_web(page, ctx, base)
        first, second = headers(page).nth(0), headers(page).nth(1)
        first.focus()
        page.keyboard.press("Tab")
        expect(second).to_be_focused()
        page.keyboard.press("Shift+Tab")
        expect(first).to_be_focused()
        page.keyboard.press("Enter")
        expect(first).to_have_attribute("aria-expanded", "true")
        expect(first).to_be_focused()
        page.screenshot(path=str(ctx["out"] / f"web-op14-focus-{ctx['width']}-{ctx['theme']}.png"), animations="disabled")
        page.keyboard.press("Space")
        expect(first).to_have_attribute("aria-expanded", "false")
        expect(first).to_be_focused()
        note(ctx, keys="Tab, Shift+Tab, Enter 펼침, Space 접음", focus="누른 줄에 남음")

    def window_resize(page, ctx):
        open_web(page, ctx, base, 1440)
        first = headers(page).first
        first.click()
        composer = page.locator("textarea").last
        composer.fill("입력 중인 글")
        seen = []
        for width in (360, 1440):
            resize(page, width)
            page.wait_for_timeout(600)
            expect(headers(page).first).to_have_attribute("aria-expanded", "true")
            expect(page.locator("textarea").last).to_have_value("입력 중인 글")
            rows = page.evaluate(WEB_ROWS)
            assert rows["overflow"] <= 1, (width, rows["overflow"])
            seen.append({"width": width, "first": rows["rows"][0]["box"]})
        note(ctx, resized=seen)

    for name, fn, widths in (("web-collapsed", collapsed, WEB_WIDTHS), ("web-expanded", expanded, WEB_WIDTHS), ("web-op12-double-click", double_click, WEB_WIDTHS),
                             ("web-op14-15-focus-tab", focus_tab, WEB_WIDTHS), ("web-op18-resize", window_resize, [1440])):
        probe.state(name, fn, widths=widths, themes=THEMES)


def app_states(probe, base):
    allow = (
        {"rule": "overlap", "selector": '[data-testid^="chat-composer"], [data-testid^="chat-composer"] *',
         "why": "대상 밖 기존 결함: 앱 작성창의 멈춤, 마이크, 보내기 터치 영역"},
        {"rule": "console-error", "selector": "console", "why": "검수 번들의 가상 서버 주소(public-fixture.invalid)로 가는 자산 요청"},
        *({"rule": rule, "selector": '[data-testid="card-home-content"] *', "why": "대상 밖: PAS 화면 뒤에 남아 있는 홈 탭의 카드 보드와 작성창"}
          for rule in ("contrast", "overlap")),
    )
    expanded_allow = allow + ({"rule": "clipped-text", "selector": '[data-testid="persistent-session-conversation"] div',
                               "why": "대상 밖 기존 말풍선: 줄바꿈 자리의 공백이 오른쪽에 걸림(글자 잘림 없음)"},)

    def collapsed(page, ctx):
        open_app(page, ctx, base)
        note(ctx, rows=assert_app_lines(page))

    def expanded(page, ctx):
        seen = []
        for sample, history in (("long", "notice-long"), ("short", "notice")):
            for name, index in PRESSED:
                open_app(page, ctx, base, history)
                lines = page.get_by_test_id("notice-input-line")
                button = lines.nth(lines.count() - 1 - index)
                place = ['[data-testid="notice-input-line"]', '[data-testid="notice-input-body"]', index, "reversed"]
                seen.append(press_and_hold(page, ctx, f"app-{sample}-{name}", button, place, sample == "long"))
        note(ctx, held=seen)
        button = page.get_by_test_id("notice-input-line").last
        button.click()
        body = page.get_by_test_id("notice-input-body")
        expect(body).to_have_count(1)
        expect(body).to_contain_text("clip_id: review-clip")
        page.wait_for_timeout(700)

    def focus_tab(page, ctx):
        open_app(page, ctx, base)
        count = page.get_by_test_id("notice-input-line").count()
        first = app_line(page, count - 1)
        first.focus()
        page.keyboard.press("Enter")
        expect(first).to_have_attribute("aria-expanded", "true")
        expect(first).to_be_focused()
        page.screenshot(path=str(ctx["out"] / f"app-op14-focus-{ctx['width']}-{ctx['theme']}.png"), animations="disabled")
        page.keyboard.press("Space")
        expect(first).to_have_attribute("aria-expanded", "false")
        expect(first).to_be_focused()
        page.keyboard.press("Shift+Tab")
        expect(first).not_to_be_focused()
        page.keyboard.press("Tab")
        expect(first).to_be_focused()
        note(ctx, keys="Enter 펼침, Space 접음, Shift+Tab 뒤 Tab으로 돌아옴", focus="누른 줄에 남음")

    def rotate(page, ctx):
        open_app(page, ctx, base)
        last = page.get_by_test_id("notice-input-line").last
        last.click()
        for width, height in ((1210, 834), (834, 1210)):
            page.set_viewport_size({"width": width, "height": height})
            page.wait_for_timeout(900)
            expect(page.get_by_test_id("notice-input-body")).to_have_count(1)
        note(ctx, rotated="834x1210, 1210x834를 오가도 펼친 줄 유지")

    for name, fn, widths in (("app-collapsed", collapsed, APP_WIDTHS), ("app-expanded", expanded, APP_WIDTHS),
                             ("app-op14-15-focus-tab", focus_tab, [390, 834]), ("app-op18-rotate", rotate, [834])):
        probe.state(name, fn, widths=widths, themes=THEMES, allow=expanded_allow if fn in (expanded, rotate) else allow)


def scenario(probe):
    subprocess.run(["node", str(ROOT / "soul-app/scripts/export-components.mjs")], check=True, stdout=subprocess.DEVNULL)
    app_base = probe.serve(ROOT / "unified-dashboard/dist")
    process, web_base = start_vite("http://127.0.0.1:9")
    atexit.register(stop_vite, process)
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce", service_workers="block")
    web_states(probe, web_base)
    app_states(probe, app_base)
