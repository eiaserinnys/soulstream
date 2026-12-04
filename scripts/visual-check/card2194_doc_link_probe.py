#!/usr/bin/env python3
"""카드 #2194 화면 프로브: 카드 패널과 채팅의 내부 문서 링크를 첨부 뷰어로 연다.

python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run scripts/visual-check/card2194_doc_link_probe.py --out <폴더>
"""
from __future__ import annotations

import atexit
import re
import sys
from pathlib import Path
from urllib.parse import parse_qs, quote, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import expect
from card2120_desk_fixtures import ago, desk_cards
from card2120_desk_page import IMAGES_READY, UNREAD, detail, note, prepare, resize, settled
from card2120_desk_probe import CARD_DETAIL, COVERED, FOLDED_PROGRESS
from settings_i18n import start_vite
from settings_toolbar_fakes import SESSION_ID

THEMES = ["light", "dark"]
CARD_SESSION = "desk-session-2120"
SCRIPT = "/home/eias/workspace/.local/artifacts/c2189-chatgpt-memory-shorts/script_v3.md"
LONG_NAME = "대본_v3_메모리_끄기_반박_선제_대응과_본명_추출_장면_최종본_낭독_검사_반영_세_번째_회차.md"
LONG = f"/home/eias/haniel-root/workspace/.local/artifacts/c2189-chatgpt-memory-shorts-final-review-round-3/{LONG_NAME}"
RELATIVE = "docs/review/memory-shorts-checklist.md"
FILES_LINK = "/api/attachments/files?nodeId=eiaserinnys&path=%2Fhome%2Feias%2Fincoming%2Fnotes.md"
DOCUMENT = """# 대본 v3

48.7초(310음절) 타이트 대본입니다.

## 1. 훅

- "돈이 부족해 병원 대신 AI에 의존함."
- 공식 안내와 다른 3명 중 1명 질환 기록

## 2. 반박 선제 처리

| 구간 | 길이 | 확인 |
|---|---|---|
| 첨부 이력서 본명 추출 | 12.4초 | 린트 0건 |
| 속마음 기록 97% | 9.1초 | 낭독 검사 중 |

`/home/eias/workspace/.local/artifacts/c2189-chatgpt-memory-shorts/script_v3.md`
""" + "".join(f"\n## {index}. 장면\n\n메모리를 끄면 되잖아라는 반박을 먼저 꺼내고, 원문 대조 결과를 이어서 읽습니다.\n" for index in range(3, 14))
PROGRESS = (f"두 시청자 세션의 비판을 받아들여 [script_v3.md](file://{SCRIPT})로 대본을 전면 개편했습니다.\n\n"
            f"[{LONG_NAME}](file://{quote(LONG)}) 와 [점검표]({RELATIVE}#L12)도 함께 남겼습니다. "
            "[바깥 글](https://example.com/a.md)은 새 탭입니다.")
CHAT = (f"대본을 새로 썼습니다. [script_v3.md](file://{SCRIPT})를 확인해 주세요.\n\n"
        f"- [긴 이름 대본]({LONG})\n- [점검표]({RELATIVE})\n- [첨부 메모]({FILES_LINK})\n- [바깥 글](https://example.com/a.md)")


def stop(process):
    process.terminate()
    process.wait(timeout=20)


class Files:
    """세션 작업 폴더 파일 API와 첨부 경로 API의 대역."""

    def __init__(self, *failures, hold=False):
        self.failures = list(failures)
        self.hold = hold
        self.held = []
        self.requests = []

    def handle(self, route):
        url = urlsplit(route.request.url)
        self.requests.append((url.path, parse_qs(url.query)))
        if self.hold:
            return self.held.append(route)
        if self.failures:
            return route.fulfill(status=self.failures.pop(0), json={"detail": "refused"})
        data = DOCUMENT.encode()
        start, end = map(int, re.match(r"bytes=(\d+)-(\d+)", route.request.headers["range"]).groups())
        part = data[start:end + 1]
        return route.fulfill(status=206, body=part, headers={
            "Content-Type": "text/markdown; charset=utf-8", "Accept-Ranges": "bytes",
            "Content-Range": f"bytes {start}-{start + len(part) - 1}/{len(data)}", "Content-Length": str(len(part))})


def progress_route(route):
    at = ago(0.1)
    milestone = {"id": "doc-progress", "text": "대본을 다시 썼습니다", "turn": "agent", "ask": None, "at": at}
    entry = {"sessionId": CARD_SESSION, "eventId": 1, "startedAt": at, "at": at, "text": PROGRESS, "truncated": False}
    route.fulfill(json={"cardId": "desk-2120", "sessionIds": [CARD_SESSION],
                        "bundles": [{"milestone": milestone, "entries": [entry]}]})


def chat_route(route):
    messages = [{"id": event_id, "parent_event_id": None, "event_type": kind, "created_at": ago(1 - event_id / 10),
                 "payload": {"content": body, "text": body, "timestamp": event_id}}
                for event_id, kind, body in ((2, "assistant_message", CHAT), (1, "user_message", "지금 대본 상황을 알려 줘."))]
    route.fulfill(json={"messages": messages, "next_cursor": None})


def prepare_files(page, ctx, files):
    prepare(page, ctx, desk_cards(), UNREAD, ctx["width"])
    page.route("**/api/sessions/*/workspace/file**", files.handle)
    page.route("**/api/attachments/files**", files.handle)
    page.route("**/api/cards/desk-2120/progress", progress_route)
    page.route(f"**/api/sessions/{SESSION_ID}/timeline**", chat_route)
    popups = []
    page.context.on("page", lambda popup: popups.append(popup))
    return popups


def open_card(page, ctx, files):
    popups = prepare_files(page, ctx, files)
    page.goto(f"{ctx['base_url']}/", wait_until="domcontentloaded")
    expect(page.get_by_test_id("v3-global-toolbar")).to_be_visible(timeout=120000)
    page.locator('.v3-card-board [data-card-id="desk-2120"] .v3-postit-open').click()
    settled(page)
    link = detail(page).locator(".pas-rt-progress-body").get_by_role("link", name="script_v3.md")
    expect(link).to_be_visible()
    link.scroll_into_view_if_needed()
    return popups, link


def open_chat(page, ctx, files):
    popups = prepare_files(page, ctx, files)
    page.goto(f"{ctx['base_url']}/persistent/{SESSION_ID}", wait_until="domcontentloaded")
    link = page.locator('[data-slot="chat-body"]').get_by_role("link", name="script_v3.md")
    expect(link).to_be_visible(timeout=120000)
    page.evaluate("() => document.fonts.ready")
    page.wait_for_function(IMAGES_READY)
    return popups, link


def viewer(page):
    return page.locator(".chat-image-viewer-popup")


def assert_on_top(page):
    seen = viewer(page).evaluate("""element => {
      const box = element.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return {inside: element.contains(hit), left: box.left, right: box.right, window: innerWidth,
        page: document.documentElement.scrollWidth, focus: element.contains(document.activeElement)};
    }""")
    assert seen["inside"] and seen["focus"], ("뷰어가 맨 위가 아니거나 초점이 밖", seen)
    assert seen["left"] >= -0.5 and seen["right"] <= seen["window"] + 0.5 and seen["page"] <= seen["window"], ("넘침", seen)
    return seen


def assert_document(page, popups, address):
    expect(viewer(page).get_by_role("heading", name="대본 v3")).to_be_visible()
    page.wait_for_timeout(300)
    assert not popups and urlsplit(page.url).path == address, (popups, page.url)


def assert_request(files, session, path):
    assert files.requests[0][0] == f"/api/sessions/{session}/workspace/file", files.requests
    assert files.requests[0][1]["path"] == [path], files.requests


def card_viewer(page, ctx):
    files = Files()
    popups, link = open_card(page, ctx, files)
    link.click()
    assert_document(page, popups, "/")
    assert_request(files, CARD_SESSION, SCRIPT)
    note(ctx, viewer=assert_on_top(page), requests=files.requests)


def card_long_name(page, ctx):
    files = Files()
    popups, _ = open_card(page, ctx, files)
    entry = detail(page).locator(".pas-rt-progress-body").first
    entry.locator("..").click(position={"x": 4, "y": 4})
    entry.get_by_role("link", name=LONG_NAME).click()
    assert_document(page, popups, "/")
    assert_request(files, CARD_SESSION, LONG)
    title = viewer(page).locator('[data-slot="attachment-name"]')
    expect(title).to_have_text(LONG_NAME)
    note(ctx, viewer=assert_on_top(page))


def chat_viewer(page, ctx):
    files = Files()
    popups, link = open_chat(page, ctx, files)
    link.click()
    assert_document(page, popups, f"/persistent/{SESSION_ID}")
    assert_request(files, SESSION_ID, SCRIPT)
    note(ctx, viewer=assert_on_top(page), requests=files.requests)


def chat_other_links(page, ctx):
    files = Files()
    popups, _ = open_chat(page, ctx, files)
    body = page.locator('[data-slot="chat-body"]')
    outside = body.get_by_role("link", name="바깥 글")
    expect(outside).to_have_attribute("href", "https://example.com/a.md")
    expect(outside).to_have_attribute("target", "_blank")
    expected = [("긴 이름 대본", f"/api/sessions/{SESSION_ID}/workspace/file", LONG),
                ("점검표", f"/api/sessions/{SESSION_ID}/workspace/file", RELATIVE),
                ("첨부 메모", "/api/attachments/files", "/home/eias/incoming/notes.md")]
    for index, (name, route_path, path) in enumerate(expected):
        files.requests.clear()
        link = body.get_by_role("link", name=name)
        link.click()
        assert_document(page, popups, f"/persistent/{SESSION_ID}")
        assert files.requests[0][0] == route_path and files.requests[0][1]["path"] == [path], files.requests
        if index < len(expected) - 1:
            page.keyboard.press("Escape")
            expect(viewer(page)).to_have_count(0)
            expect(link).to_be_focused()
    note(ctx, viewer=assert_on_top(page))


def loading(opener):
    def state(page, ctx):
        files = Files(hold=True)
        popups, link = opener(page, ctx, files)
        link.click()
        expect(viewer(page).get_by_role("status")).to_have_text("미리보기를 불러오는 중…")
        page.wait_for_timeout(300)
        assert not popups and files.held, (popups, files.requests)
        note(ctx, viewer=assert_on_top(page))
    return state


def failure(status, message, retryable, opener=open_card):
    def state(page, ctx):
        files = Files(status)
        popups, link = opener(page, ctx, files)
        link.click()
        expect(viewer(page).locator('[data-slot="dialog-error-message"]')).to_have_text(message)
        expect(viewer(page).get_by_role("button", name="다시 시도")).to_have_count(1 if retryable else 0)
        page.wait_for_timeout(300)
        assert not popups, popups
        note(ctx, viewer=assert_on_top(page))
    return state


def retry(page, ctx):
    files = Files(503)
    popups, link = open_card(page, ctx, files)
    link.click()
    viewer(page).get_by_role("button", name="다시 시도").click()
    assert_document(page, popups, "/")
    assert len(files.requests) >= 2, files.requests


def focus_after_press(opener, address):
    def state(page, ctx):
        popups, link = opener(page, ctx, Files())
        link.click()
        assert_document(page, popups, address)
        opened = assert_on_top(page)
        viewer(page).get_by_role("button", name="닫기").click()
        expect(viewer(page)).to_have_count(0)
        expect(link).to_be_focused()
        link.press("Enter")
        assert_document(page, popups, address)
        page.keyboard.press("Escape")
        expect(viewer(page)).to_have_count(0)
        expect(link).to_be_focused()
        if address == "/":
            expect(detail(page)).to_be_visible()
        note(ctx, opened=opened, returned="누른 링크")
    return state


def tab_and_escape(page, ctx):
    popups, link = open_card(page, ctx, Files())
    link.click()
    assert_document(page, popups, "/")
    order = []
    for _ in range(8):
        page.keyboard.press("Tab")
        order.append(page.evaluate("""() => {
          const element = document.activeElement;
          return {inside: !!element.closest('.chat-image-viewer-popup'),
            guard: element.hasAttribute('data-base-ui-focus-guard'),
            label: element.getAttribute('aria-label') || element.getAttribute('data-slot') || element.tagName};
        }"""))
    assert all(step["inside"] or step["guard"] for step in order), order
    page.keyboard.press("Escape")
    expect(viewer(page)).to_have_count(0)
    expect(detail(page)).to_be_visible()
    expect(link).to_be_focused()
    note(ctx, tab=order)


def window_resize(page, ctx):
    popups, link = open_chat(page, ctx, Files())
    composer = page.get_by_role("textbox").last
    composer.fill("입력 중인 글")
    link.click()
    assert_document(page, popups, f"/persistent/{SESSION_ID}")
    panel = viewer(page).locator('[data-slot="dialog-panel-scroll"]')
    panel.evaluate("element => { element.scrollTop = 200; }")
    seen = [assert_on_top(page)]
    for width in (360, 1440):
        resize(page, width)
        page.wait_for_timeout(500)
        expect(viewer(page).get_by_role("heading", name="대본 v3")).to_be_visible()
        seen.append(assert_on_top(page))
    scrolled = panel.evaluate("element => element.scrollTop")
    assert scrolled > 0, scrolled
    resize(page, 360)
    page.wait_for_timeout(500)
    page.keyboard.press("Escape")
    expect(viewer(page)).to_have_count(0)
    expect(page.get_by_role("textbox").last).to_have_value("입력 중인 글")
    resize(page, ctx["width"])
    page.wait_for_timeout(500)
    link.click()
    assert_document(page, popups, f"/persistent/{SESSION_ID}")
    note(ctx, widths=seen, scrolled=scrolled)


BEHIND = tuple({"rule": rule, "selector": "#root, #root *", "why": "의도한 덮음: 뷰어 막 밑의 바깥 화면"}
               for rule in ("overlap", "contrast", "clipped-text"))
SHARED_VIEWER = ({"rule": "contrast", "selector": ".chat-image-viewer-metadata",
                  "why": "대상 밖 기존 결함: 공용 첨부 뷰어의 크기 표기 색, 이번 변경은 뷰어 모양을 바꾸지 않음"},)
VIEWER_STATE = ({"rule": "contrast", "selector": ".chat-attachment-state, .chat-attachment-state > span",
                 "why": "대상 밖 기존 결함: 공용 첨부 뷰어의 불러오는 중과 실패 문구 색, 이번 변경은 뷰어 모양을 바꾸지 않음"},)
REFUSED = ({"rule": "console-error", "selector": "console", "why": "의도한 파일 조회 거절 응답의 브라우저 기록"},)
CHAT_FAKE = ({"rule": "console-error", "selector": "console",
              "why": "검수용 가짜 서버에 없는 대화 세션의 부가 조회 응답"},)


CHAT_LINK = ({"rule": "contrast", "selector": '[data-slot="chat-body"] a',
              "why": "대상 밖 기존 결함: 채팅 본문 마크다운 링크의 밝은 테마 색, 이번 변경은 링크 주소만 바꿈"},)


def scenario(probe):
    process, base = start_vite()
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce")

    def state(name, fn, widths, allow=(), behind=BEHIND + SHARED_VIEWER):
        probe.state(name, fn, widths=widths, themes=THEMES, allow=behind + allow)

    closed_card = COVERED + CARD_DETAIL + FOLDED_PROGRESS

    state("card-viewer", card_viewer, [1440, 360])
    state("card-long-name", card_long_name, [1440, 360])
    state("chat-viewer", chat_viewer, [1440, 360])
    state("chat-other-links", chat_other_links, [1440, 360])
    state("op13-loading", loading(open_card), [1440, 360], VIEWER_STATE)
    state("op14-focus-card", focus_after_press(open_card, "/"), [1440, 360], behind=closed_card)
    state("op14-focus-chat", focus_after_press(open_chat, f"/persistent/{SESSION_ID}"), [1440, 360], behind=CHAT_LINK)
    state("op15-tab-esc", tab_and_escape, [1440, 360], behind=closed_card)
    state("op16-narrow-chat", chat_viewer, [360])
    state("op17-forbidden", failure(403, "첨부를 읽을 수 없습니다.", False), [1440, 360], REFUSED + VIEWER_STATE)
    state("op17-not-found", failure(404, "첨부를 찾을 수 없습니다.", False, open_chat), [1440, 360], REFUSED + VIEWER_STATE + CHAT_FAKE)
    state("op17-offline", failure(503, "첨부를 불러오지 못했습니다.", True), [1440, 360], REFUSED + VIEWER_STATE)
    state("op17-retry", retry, [1440], REFUSED)
    state("op18-resize", window_resize, [1440])
