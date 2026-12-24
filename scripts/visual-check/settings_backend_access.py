"""Exercise backend access decisions inside the real Settings dialog."""

import argparse
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
from settings_agent_owners import open_records
from settings_toolbar_fakes import DIST, Fake, new_page, serve

TAB = "폴더 접근 권한 확인"


def decision(allowed):
    rule = dict(role_name="Engineering", group_name="Contractors" if not allowed else None,
                backend_id="claude", account_key=None if allowed else "personal",
                account_label=None if allowed else "personal@example.test",
                level="use", effect="allow" if allowed else "deny")
    roles = [dict(**rule, rule=rule, decided=True, overridden=False)]
    if not allowed:
        roles.append(dict(role_name="Research", group_name=None, decided=False,
                          overridden=True, rule=decision(True)["deciding"]))
    return dict(allowed=allowed, deciding=rule, roles=roles,
                sandbox=dict(computers=["Studio"], adminOnly=False))


def exercise(browser, base, output, theme):
    context, page = new_page(browser, base, Fake(), 1280, theme=theme)
    page.route("**/api/admin/users", lambda r: r.fulfill(json={
        "users": [{"id": "person", "email": "alice@example.test"}], "folders": []}))
    page.route("**/api/admin/access/subjects", lambda r: r.fulfill(json={
        "agentProfiles": [], "sessions": [{"id": "s", "name": "공동 작업"}],
        "savedAccounts": [{"backend": "claude", "key": "personal", "label": "personal@example.test"}]}))
    page.route("**/api/admin/access/reach?*", lambda r: r.fulfill(json={"folders": []}))
    page.route("**/api/usage/summary", lambda r: r.fulfill(json={"nodes": []}))
    page.route("**/api/claude-auth/central/accounts", lambda r: r.fulfill(json={
        "accounts": [{"id": "team", "email": "team@example.test"}]}))
    pending = []
    page.route("**/api/admin/access/explain?*", lambda r: pending.append(r))
    settings, nav = open_records(page, base)
    nav.get_by_role("button", name=TAB, exact=True).press("Enter")
    detail = settings.get_by_role("region", name=TAB)
    answer = detail.locator("section").filter(has_text="실제 접근 권한")

    def picker(name):
        return detail.get_by_role("combobox", name=name, exact=True)

    def capture(state):
        for width in (1280, 360):
            page.set_viewport_size({"width": width, "height": 900})
            expect(picker("AI 백엔드")).to_have_value("claude")
            expect(account).to_have_value("team" if state == "allowed" else "personal")
            answer.scroll_into_view_if_needed()
            assert detail.evaluate("el => el.scrollWidth <= el.clientWidth")
            page.screenshot(path=output / f"{theme}-{width}-{state}.png", animations="disabled")

    def respond(payload=None):
        expect(answer.get_by_role("status")).to_be_visible()
        for _ in range(50):
            if pending:
                break
            page.wait_for_timeout(20)
        route = pending.pop()
        if payload is None:
            route.fulfill(status=503)
        else:
            route.fulfill(json=payload)
        expect(answer.get_by_role("status")).to_have_count(0)

    backend, account = picker("AI 백엔드"), picker("계정")
    backend.focus()
    backend.select_option("claude")
    expect(backend).to_be_focused()
    page.keyboard.press("Tab")
    expect(account).to_be_focused()
    account.select_option("personal")
    picker("사용자").select_option("person")
    expect(answer.get_by_role("status")).to_be_visible()
    capture("loading")
    respond()
    expect(answer.get_by_role("alert")).to_be_visible()
    capture("error")
    answer.get_by_role("button", name="다시 시도").press("Enter")
    respond(decision(False))
    expect(answer.get_by_text("거부 규칙이 우선함", exact=False)).to_be_visible()
    capture("denied")
    account.select_option("team")
    respond(decision(True))
    expect(answer.get_by_text("허용됨", exact=True)).to_be_visible()
    capture("allowed")
    account.select_option("personal")
    respond(decision(False))
    session = picker("실행 중인 세션")
    session.focus()
    session.select_option("s")
    expect(session).to_be_focused()
    respond(dict(allowed=False, deciding=decision(False)["deciding"],
                 sandbox=dict(computers=["Studio"], adminOnly=False), terms=[
                     dict(kind="owner", email="admin@example.test", allowed=True, admin=True),
                     dict(kind="steering", email="long-teammate-name" * 3 + "@example.test",
                          limits=True, **decision(False))]))
    expect(answer.get_by_text("접근 제한", exact=False)).to_be_visible()
    capture("session")
    page.keyboard.press("Escape")
    expect(settings).not_to_be_visible()
    context.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    output = parser.parse_args().output
    output.mkdir(parents=True, exist_ok=True)
    server, base = serve(DIST)
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch()
            for theme in ("light", "dark"):
                exercise(browser, base, output, theme)
            browser.close()
    finally:
        server.shutdown()
    (output / "operations.md").write_text(
        "# Backend access checks\n\n"
        "Playwright used intercepted responses in Settings in light and dark mode.\n\n"
        "14. Backend and session selection retained keyboard focus.\n"
        "15. Tab moved from backend to account. Escape closed Settings.\n"
        "16. At 360 px the long teammate address caused no horizontal overflow.\n"
        "17. A delayed answer showed a skeleton. HTTP 503 showed Retry, which restored the denied result.\n"
        "18. Resizing between 1280 and 360 px preserved the backend and account in all five states.\n",
        encoding="utf-8")


if __name__ == "__main__":
    main()
