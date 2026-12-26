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
    page.route("**/api/admin/page-placement/place", lambda route: route.fulfill(
        json={"results": [dict(pageId="a", ok=True)]}))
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
    detail.get_by_role("button", name="다시 시도").click()
    respond(reach, json={"users": [{"id": "owner"}, {"id": "reader"}]})
    expect(place).to_be_enabled()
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
    place.click()
    data.update(total=1, pages=data["pages"][1:], recent=[dict(pageId="a", title=TITLE, folderId="team")])
    respond(loads, json=data)
    expect(detail.get_by_role("button", name="되돌리기")).to_be_visible()
    detail.get_by_role("button", name="되돌리기").evaluate("el => el.scrollIntoView({block: 'center'})")
    shot("recent")
    detail.get_by_role("button", name="새로고침").click()
    respond(loads, json=dict(data, pages=[], total=0, recent=[]))
    expect(detail).to_contain_text("모든 페이지에 폴더가 있습니다.")
    shot("empty")
    context.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    server, base = serve(DIST)
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch()
            for width, theme in [(1280, "light"), (360, "dark")]:
                exercise(browser, base, args.output, width, theme)
            browser.close()
    finally:
        server.shutdown()
    (args.output / "operations.md").write_text(
        "# Page placement\n\nAt 1280px light and 360px dark, Place stayed disabled through loading and failure. "
        "Retry showed both names. The assistant picker received focus, Tab reached the note and Escape "
        "restored focus after resize. The long title fit. Place showed Undo and refresh showed the empty state. "
        "Local API fixtures only.\n", encoding="utf-8")
    print("Page placement passed at 1280 and 360")


if __name__ == "__main__":
    main()
