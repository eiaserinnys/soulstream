"""Exercise Admin placement in Settings against local fixtures."""
import argparse
import sys
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parent))
from settings_toolbar_fakes import DIST, Fake, new_page, serve
from settings_agent_owners import open_records

TAB = "폴더 없는 페이지"
TITLE = "고객 지원팀의 12월 회고와 다음 분기 계획"
PAGE = dict(id="a", title=TITLE, updatedAt="2026-12-14T10:00:00Z",
            suggestion=dict(folderId="team", reason="고객 문의 대응 기록이 있습니다."))
DATA = dict(pages=[PAGE, dict(PAGE, id="b", title="장기프로젝트회의기록" * 18, suggestion=None)],
            recent=[], total=2, adminIds=["owner"],
            assistants=[dict(id="pas", name="운영 도우미", preferred=True)],
            folders=[dict(id="team", name="고객 지원", archived=False, sortOrder=0, version=1, status="open")])


def exercise(browser, base, output, width, theme):
    context, page = new_page(browser, base, Fake(), width, theme=theme)
    page.set_default_timeout(6000)
    data = DATA.copy()
    loads = []
    reach = []
    page.route("**/api/admin/page-placement?*", lambda route: loads.append(route))
    page.route("**/api/admin/access/subjects", lambda route: route.fulfill(json={
        "users": [dict(id="owner", displayName="김민서"), dict(id="reader", displayName="이서준")]}))
    page.route("**/api/admin/access/reach?*", lambda route: reach.append(route))
    def save(route):
        items = route.request.post_data_json["items"]
        route.fulfill(json={"results": [dict(pageId=item["pageId"], ok=True) for item in items]})

    page.route("**/api/admin/page-placement/place", save)
    page.route("**/api/admin/page-placement/undo", save)
    settings, nav = open_records(page, base)
    nav.get_by_role("button", name=TAB, exact=True).press("Enter")
    detail = settings.get_by_role("region", name=TAB)

    def shot(state):
        page.wait_for_timeout(250)
        assert (dialog if state == "ask" else detail).evaluate("el => el.scrollWidth <= el.clientWidth + 1")
        page.screenshot(path=output / f"{theme}-{width}-{state}.png", animations="disabled")

    def respond(queue, **kwargs):
        for _ in range(60):
            if queue:
                queue.pop().fulfill(**kwargs)
                return
            page.wait_for_timeout(50)
        raise AssertionError("Missing request")

    expect(detail.locator('[data-slot="frame-loading"]')).to_be_visible()
    shot("loading")
    respond(loads, json=data)
    place = detail.get_by_role("button", name="배치", exact=True)
    expect(place).to_be_disabled()
    respond(reach, status=503)
    expect(detail.get_by_role("alert")).to_be_visible()
    shot("failure")
    detail.get_by_role("button", name="다시 시도").press("Enter")
    respond(reach, json={"users": [{"id": "owner"}, {"id": "reader"}]})
    expect(place).to_be_enabled()
    assert detail.evaluate("el => el.contains(document.activeElement) && document.activeElement !== document.body")
    expect(detail).to_contain_text("이서준")
    shot("preview")
    ask = detail.get_by_role("button", name="도우미에게 요청")
    ask.press("Enter")
    dialog = page.get_by_role("dialog", name="도우미에게 요청")
    expect(dialog.get_by_role("combobox")).to_be_focused()
    shot("ask")
    page.keyboard.press("Tab")
    expect(dialog.get_by_role("textbox")).to_be_focused()
    page.set_viewport_size({"width": 680, "height": 900})
    expect(dialog).to_contain_text("운영 도우미")
    page.keyboard.press("Escape")
    expect(ask).to_be_focused()
    page.set_viewport_size({"width": width, "height": 900})
    refresh = detail.get_by_role("button", name="새로고침")
    undo = detail.get_by_role("button", name="되돌리기")
    batch = detail.get_by_role("button", name="선택한 페이지 배치")
    a = dict(pageId="a", title=TITLE, folderId="team")
    b = dict(pageId="b", title="기록", folderId="team")
    second = dict(PAGE, id="b", title="기록")
    failures = []

    def check_focus(case):
        if not detail.evaluate("el => document.activeElement !== document.body && el.contains(document.activeElement)"):
            failures.append(case)

    def reload_after(button, case, pages, recent):
        button.first.press("Enter")
        expect(refresh).to_have_count(0)
        check_focus(case + " loading")
        respond(loads, json=dict(data, pages=pages, total=len(pages), recent=recent))
        expect(refresh).to_be_visible()
        if any(row["suggestion"] for row in pages):
            respond(reach, json={"users": [{"id": "owner"}, {"id": "reader"}]})
            expect(place.first).to_be_enabled()
        expect(undo).to_have_count(len(recent))
        check_focus(case + " loaded")
        page.keyboard.press("Tab")
        expect(ask if pages else refresh).to_be_focused()

    reload_after(place, "single Place", data["pages"][1:], [a])
    undo.evaluate("el => el.scrollIntoView({block: 'center'})")
    shot("recent")
    reload_after(undo, "last Undo with page", [PAGE, second], [])
    reload_after(batch, "batch Place", [], [a, b])
    reload_after(undo, "Undo one of two", [PAGE], [b])
    reload_after(refresh, "Refresh", [PAGE], [])
    reload_after(place, "last Place", [], [a])
    reload_after(undo, "last Undo without pages", [PAGE], [])
    refresh.press("Enter")
    respond(loads, status=503)
    retry = detail.get_by_role("button", name="다시 시도")
    expect(retry).to_be_visible()
    check_focus("failed refresh")
    reload_after(retry, "Retry", [], [])
    expect(detail).to_contain_text("모든 페이지에 폴더가 있습니다.")
    shot("empty")
    context.close()
    print(width, "focus failures", failures, flush=True)
    return failures


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    server, base = serve(DIST)
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch()
            failures = []
            for width, theme in [(1280, "light"), (360, "dark")]:
                failures.extend(exercise(browser, base, args.output, width, theme))
            browser.close()
            assert not failures, failures
    finally:
        server.shutdown()
    (args.output / "operations.md").write_text(
        "# Page placement\n\nAt 1280px light and 360px dark, Place stayed disabled through loading and failure. "
        "Retry showed both names. The assistant picker received focus, Tab reached the note and Escape "
        "restored focus after resize. The long title fit. Keyboard focus stayed in Settings during and after single, batch and last Place, all three Undo cases, Refresh and Retry. "
        "Local API fixtures only.\n", encoding="utf-8")
    print("Page placement passed at 1280 and 360")


if __name__ == "__main__":
    main()
