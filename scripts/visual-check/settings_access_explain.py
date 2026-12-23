"""Exercise the Admin access pickers against intercepted dashboard responses."""

import argparse
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from settings_agent_owners import open_records
from settings_toolbar_fakes import DIST, Fake, new_page, serve

TAB = "폴더 접근 권한 확인"


def exercise(browser, base, output):
    context, page = new_page(browser, base, Fake(), 1280)
    page.route("**/api/admin/users", lambda route: route.fulfill(json={
        "users": [],
        "folders": [{"id": "work", "name": "긴 이름을 사용하는 프로젝트 폴더" * 4}],
    }))
    page.route("**/api/admin/access/subjects", lambda route: route.fulfill(json={
        "agentProfiles": [{"id": "agent", "name": "긴 이름을 사용하는 에이전트 프로필" * 4}],
        "sessions": [
            {"id": "session", "name": "실행 중인 작업"},
            {"id": "delegate", "name": "위임받은 작업"},
        ],
    }))
    page.route("**/api/admin/access/reach?*", lambda route: route.fulfill(json={"users": []}))
    requests = []
    page.route("**/api/admin/access/explain?*", lambda route: requests.append(route))
    settings, nav = open_records(page, base)
    nav.get_by_role("button", name=TAB, exact=True).press("Enter")
    detail = settings.get_by_role("region", name=TAB)
    answer = detail.locator("section").filter(has_text="실제 접근 권한")
    agent = detail.get_by_role("combobox", name="에이전트 프로필", exact=True)
    session = detail.get_by_role("combobox", name="실행 중인 세션", exact=True)
    folder = detail.get_by_role("combobox", name="폴더", exact=True)
    expect(agent).to_be_enabled()
    agent.focus()
    page.keyboard.press("Tab")
    expect(session).to_be_focused()
    agent.select_option("agent")
    folder.select_option("work")
    expect(answer.get_by_role("status")).to_be_visible()
    page.screenshot(path=output / "loading.png", animations="disabled")
    requests.pop().fulfill(status=503)
    expect(detail.get_by_role("alert")).to_be_visible()
    page.screenshot(path=output / "error.png", animations="disabled")
    detail.get_by_role("button", name="다시 시도").press("Enter")
    expect(answer.get_by_role("status")).to_be_visible()
    requests.pop().fulfill(json={"level": "view", "decidingTerm": "owner", "terms": [
        {"kind": "owner", "level": "view", "email": "owner@example.test"},
        {"kind": "profile", "level": "manage"},
    ]})
    expect(detail.get_by_text("접근을 제한하는 항목 소유자")).to_be_visible()
    page.screenshot(path=output / "profile-1280.png", animations="disabled")
    page.set_viewport_size({"width": 360, "height": 900})
    expect(agent).to_have_value("agent")
    expect(folder).to_have_value("work")
    session.focus()
    session.select_option("session")
    expect(session).to_be_focused()
    expect(answer.get_by_role("status")).to_be_visible()
    requests.pop().fulfill(json={"level": "use", "decidingTerm": "starter", "invokerChain": [
        {"sessionId": "session"},
    ]})
    expect(detail.get_by_text("접근을 제한하는 항목 세션 시작자")).to_be_visible()
    assert detail.evaluate("(node) => node.scrollWidth <= node.clientWidth")
    page.screenshot(path=output / "session-360.png", animations="disabled")
    answer.scroll_into_view_if_needed()
    expect(detail.get_by_text("접근을 제한하는 항목 세션 시작자")).to_be_in_viewport()
    page.screenshot(path=output / "session-answer-360.png", animations="disabled")
    requests.clear()
    session.select_option("delegate")
    expect(answer.get_by_role("status")).to_be_visible()
    requests.pop().fulfill(json={
        "level": "view", "decidingTerm": "owner", "decidingSessionId": "session",
        "terms": [
            {"kind": "owner", "level": "manage", "sessionId": "delegate"},
            {"kind": "owner", "level": "view", "sessionId": "session"},
        ],
    })
    expect(answer.get_by_text("접근을 제한하는 항목 소유자 · 상위 세션 (실행 중인 작업)")).to_be_visible()
    expect(answer.get_by_text("소유자 · 선택한 세션 (위임받은 작업)", exact=False)).to_be_visible()
    assert detail.evaluate("(node) => node.scrollWidth <= node.clientWidth")
    answer.scroll_into_view_if_needed()
    page.screenshot(path=output / "delegated-answer-360.png", animations="disabled")
    page.set_viewport_size({"width": 1280, "height": 900})
    expect(session).to_have_value("delegate")
    page.screenshot(path=output / "delegated-answer-1280.png", animations="disabled")
    page.keyboard.press("Escape")
    expect(settings).not_to_be_visible()
    context.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    server, base = serve(DIST)
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch()
            exercise(browser, base, args.output)
            browser.close()
    finally:
        server.shutdown()
    (args.output / "operations.md").write_text(
        "# Admin access explanation\n\n"
        "- Selecting a session kept focus on its picker. Tab moved from the profile picker to the session picker. Escape closed Settings.\n"
        "- The settings panel fit the 360 px viewport with long profile and folder names.\n"
        "- An explanation error appeared in the results area and retry restored the answer.\n"
        "- The delegated answer identified the ancestor in the limit reason and the selected session in the list.\n"
        "- Resizing preserved the selected profile and folder.\n",
        encoding="utf-8",
    )


if __name__ == "__main__":
    main()
