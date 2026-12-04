from pathlib import PurePosixPath
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect

import card2194_doc_link_probe as base
from card2120_desk_fixtures import desk_cards, detail_of
from card2120_desk_page import detail, note
from card2194_file_fixture import MISSING_NAME

ARTIFACTS = PurePosixPath(base.SCRIPT).parent
VIDEO = str(ARTIFACTS / "final_v3.mp4")
PDF = str(ARTIFACTS / "storyboard.pdf")
MEDIA_PROGRESS = f"최종 영상 [final_v3.mp4](file://{VIDEO})과 콘티 [storyboard.pdf](file://{PDF})를 남겼습니다."
WORKSPACE = f"/api/sessions/{base.SESSION_ID}/workspace"
ENCODING_ERROR = "이 문자 인코딩은 미리볼 수 없습니다."
SAVE_ERROR = "원본 파일을 저장할 수 없습니다."


def open_session_file(page, ctx, files, path=base.SCRIPT):
    popups = base.prepare_files(page, ctx, files)
    page.route(f"**{WORKSPACE}", lambda route: route.fulfill(json={
        "session_id": base.SESSION_ID,
        "root": str(ARTIFACTS),
        "node": {"id": "eiaserinnys", "status": "ok"},
        "snapshot": None, "attribution": "full", "files": [],
        "read_only": [{"path": name, "size": None, "last_read_at": base.ago(1)}
                      for name in (base.SCRIPT, VIDEO, PDF)],
    }))
    page.goto(f"{ctx['base_url']}/persistent/{base.SESSION_ID}", wait_until="domcontentloaded")
    page.get_by_role("button", name="세션 파일", exact=True).click()
    pane = page.get_by_role("region", name="세션 파일")
    pane.get_by_role("button", name="읽기만 한 파일").click()
    return popups, pane.get_by_role("button", name=PurePosixPath(path).name)


def assert_save(page, ctx, url_path, path, missing=False, legacy=False):
    popup = base.viewer(page)
    button = popup.get_by_role("button", name="원본 저장")
    query = {"path": [path], "download": ["true"]}
    if legacy:
        query.update(nodeId=["eiaserinnys"], context_type=["session"], context_id=[base.SESSION_ID])
    if missing:
        button.click()
    else:
        with page.expect_download(timeout=5000) as download:
            button.click()
        saved = urlsplit(download.value.url)
        assert (saved.path, parse_qs(saved.query)) == (url_path, query)
        assert download.value.suggested_filename == PurePosixPath(path).name
        assert download.value.failure() is None
    downloads = ctx["downloads"]
    assert downloads.get(timeout=5) == (url_path, query) and downloads.empty()
    expect(popup.get_by_text(SAVE_ERROR, exact=True)).to_have_count(0)
    return url_path, query


def save_state(opener, path=base.SCRIPT, missing=False, legacy=False):
    def state(page, ctx):
        files = base.Files(missing=path if missing else None)
        if legacy:
            source = f"{base.FILES_LINK}&context_type=session&context_id={base.SESSION_ID}"
            popups, _ = opener(page, ctx, files, chat=base.CHAT.replace(base.FILES_LINK, source))
            link = page.locator('[data-slot="chat-body"]').get_by_role("link", name="첨부 메모")
        elif missing:
            popups, link = opener(page, ctx, files, name=MISSING_NAME,
                                  progress=base.PROGRESS.replace(base.SCRIPT, path).replace("script_v3.md", MISSING_NAME))
        else:
            popups, link = opener(page, ctx, files)
        address = page.url
        link.click()
        popup = base.viewer(page)
        if missing:
            expect(popup.locator('[data-slot="dialog-error-message"]')).to_have_text("첨부를 찾을 수 없습니다.")
        else:
            expect(popup.get_by_role("heading", name="대본 v3")).to_be_visible()
        route = files.requests[0][0]
        saved = assert_save(page, ctx, route, path, missing, legacy)
        assert not popups and page.url == address, (popups, page.url)
        note(ctx, requests=saved, viewer=base.assert_on_top(page))
    return state


def media_state(path, opener=None, missing=False):
    def state(page, ctx):
        files = base.Files(missing=path if missing else None)
        name = PurePosixPath(path).name
        popups, link = (opener(page, ctx, files, path) if opener else
                        base.open_card(page, ctx, files, name=name, progress=MEDIA_PROGRESS))
        address = page.url
        link.click()
        popup = base.viewer(page)
        player = None
        if missing:
            expect(popup).to_have_attribute("data-attachment-kind", "video")
            expect(popup.locator('[data-slot="dialog-error-message"]')).to_have_text("첨부를 찾을 수 없습니다.")
        elif path == VIDEO:
            video = popup.locator("video")
            expect(video).to_be_visible()
            element = video.element_handle()
            page.wait_for_function("video => video.readyState >= 2", arg=element, timeout=5000)
            video.evaluate("video => { video.muted = true; return video.play(); }")
            page.wait_for_function("video => video.currentTime > 0", arg=element, timeout=5000)
            video.evaluate("video => video.pause()")
            assert any(request[0] == path for request in files.ranges), files.ranges
            player = video.bounding_box()
            frame = popup.bounding_box()
            assert frame["x"] <= player["x"] <= player["x"] + player["width"] <= frame["x"] + frame["width"]
            assert frame["y"] <= player["y"] <= player["y"] + player["height"] <= frame["y"] + frame["height"]
        else:
            expect(popup.get_by_role("status").get_by_text("PDF", exact=True)).to_be_visible()
            assert not files.requests, files.requests
            session = base.SESSION_ID if opener else base.CARD_SESSION
            assert_save(page, ctx, f"/api/sessions/{session}/workspace/file", path)
        expect(popup.get_by_text(ENCODING_ERROR, exact=True)).to_have_count(0)
        assert not popups and page.url == address, (popups, page.url)
        note(ctx, kind=popup.get_attribute("data-attachment-kind"), ranges=files.ranges, player=player,
             viewer=base.assert_on_top(page))
    return state


def mouse_close(opener):
    def state(page, ctx):
        popups, link = opener(page, ctx, base.Files())
        link.click()
        expect(base.viewer(page).get_by_role("heading", name="대본 v3")).to_be_visible()
        base.viewer(page).get_by_role("button", name="닫기").click()
        expect(base.viewer(page)).to_have_count(0)
        expect(link).to_be_focused()
        page.mouse.move(5, 5)
        focus_visible = link.evaluate("element => element.matches(':focus-visible')")
        assert not focus_visible and not popups
        note(ctx, returned="누른 링크", focus_visible=focus_visible)
    return state


def loading_jump(page, ctx):
    files = base.Files(hold=True)
    popups, link = base.open_card(page, ctx, files)
    link.click()
    popup = base.viewer(page)
    expect(popup.get_by_role("status")).to_have_text("미리보기를 불러오는 중…")
    loading = popup.bounding_box()
    files.release()
    base.assert_document(page, popups, "/")
    ready = popup.bounding_box()
    assert abs(loading["width"] - ready["width"]) <= 1, (loading, ready)
    note(ctx, loading=loading, ready=ready, viewer=base.assert_on_top(page))


DETAIL_PATHS = {name: str(ARTIFACTS / name) for name in ("report_v3.md", "notes_v3.md", "handoff.md")}


def detail_route(route):
    card = next(card for card in desk_cards() if card["id"] == "desk-2120")
    data = detail_of(card)
    report, memo, brief = (f"[{name}](file://{path})" for name, path in DETAIL_PATHS.items())
    data["reports"][0]["body"] = f"{report}에 결과를 정리했습니다."
    data["notes"] = [{"id": "note-1", "cardId": card["id"], "authorKind": "agent", "authorId": "utonium", "sessionId": None,
                      "kind": "note", "body": f"작업 메모는 {memo}에 있습니다.", "createdAt": base.ago(0.2)}]
    data["card"]["brief"] = f"인계 요약은 {brief}에 있습니다."
    route.fulfill(json=data)


def detail_link(tab, name):
    def state(page, ctx):
        files = base.Files()
        popups = base.prepare_files(page, ctx, files)
        page.route("**/api/cards/desk-2120", detail_route)
        base.open_card_panel(page, ctx)
        if tab:
            detail(page).get_by_role("tab", name=tab).click()
        link = detail(page).get_by_role("link", name=name)
        link.click()
        base.assert_document(page, popups, "/")
        base.assert_request(files, base.CARD_SESSION, DETAIL_PATHS[name])
        note(ctx, requests=files.requests, viewer=base.assert_on_top(page))
    return state


def register_file_operations(state, closed_card):
    both = [1440, 360]
    gallery = ({"rule": "contrast", "selector": ".chat-image-viewer-count",
                "why": "대상 밖 기존 결함: 공용 첨부 갤러리의 파일 순번 대비"},)
    file_type = ({"rule": "contrast", "selector": ".chat-attachment-state > div:has(> svg) > span",
                   "why": "대상 밖 기존 결함: 공용 파일 형식 아이콘의 확장자 대비"},)
    state("x-save-card", save_state(base.open_card), both)
    state("x-save-chat", save_state(base.open_chat), both)
    state("x-save-chat-attach", save_state(base.open_chat, "/home/eias/incoming/notes.md", legacy=True), [1440])
    state("x-save-session-files", save_state(open_session_file), both, gallery)
    state("x-save-404", save_state(base.open_card, str(ARTIFACTS / MISSING_NAME), missing=True),
          [1440], base.REFUSED + base.VIEWER_STATE)
    state("x-mouse-close-card", mouse_close(base.open_card), [1440], behind=closed_card)
    state("x-mouse-close-chat", mouse_close(base.open_chat), [1440], behind=base.CHAT_LINK)
    state("x-video", media_state(VIDEO), both)
    state("x-video-404", media_state(VIDEO, missing=True), [1440], base.REFUSED + base.VIEWER_STATE)
    state("x-pdf", media_state(PDF), both, file_type)
    state("x-session-video", media_state(VIDEO, open_session_file), both, gallery)
    state("x-session-pdf", media_state(PDF, open_session_file), [360], gallery + file_type)
    state("x-loading-jump", loading_jump, both)
    state("x-report-link", detail_link(None, "report_v3.md"), [1440])
    state("x-note-link", detail_link("노트", "notes_v3.md"), [1440])
    state("x-brief-link", detail_link("노트", "handoff.md"), [1440])
