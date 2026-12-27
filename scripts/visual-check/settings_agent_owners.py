"""Exercise agent hand-over in the dashboard Settings modal."""

import argparse
import sys
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parent))
from settings_toolbar_fakes import DIST, Fake, new_page, open_settings, serve

TAB = "인계"
NAME = "고객 지원 운영 및 에이전트 작업 배정을 관리하는 프로젝트 프로필"
RECIPIENT = "enabled-user"
AGENTS = [{
    "kind": "profile", "id": "support", "version": 4, "name": NAME,
    "owner_display_name": "Former project owner", "owner_disabled_at": "2026-12-14T05:00:00Z",
}]
USERS = [{
    "id": RECIPIENT, "display_name": "새 프로젝트 담당자",
    "email": "customer-support-operations-and-routing@example.test",
}]


def open_records(page, base):
    page.goto(base, wait_until="domcontentloaded")
    open_settings(page)
    settings = page.locator(".config-dialog")
    nav = settings.get_by_test_id("config-category-nav")
    back = settings.get_by_role("button", name="모든 설정", exact=True)
    expect(settings.locator('[data-testid="config-category-nav"]:visible, .config-back:visible').first).to_be_visible()
    if back.is_visible():
        back.click()
    return settings, nav


def exercise(browser, base, output, width):
    context, page = new_page(browser, base, Fake(), width)
    loads, posts = [], []

    def save(route):
        posts.append(route.request.post_data_json)
        route.fulfill(status=503 if len(posts) == 1 else 204)

    page.route("**/api/admin/handovers", lambda route: route.fulfill(json={"handovers": [], "items": []}))
    page.route("**/api/admin/users", lambda route: route.fulfill(json={"users": []}))
    page.route("**/api/admin/agent-owners", lambda route: loads.append(route))
    page.route("**/api/admin/agent-owners/hand-over", save)
    settings, nav = open_records(page, base)
    tab = nav.get_by_role("button", name=TAB, exact=True)
    tab.press("Enter")
    detail = settings.get_by_role("region", name=TAB)

    def shot(state):
        page.screenshot(path=output / f"{state}-{width}.png", animations="disabled")

    expect(detail.locator('[data-slot="frame-loading"]')).to_be_visible()
    shot("loading")
    loads.pop().fulfill(status=503)
    expect(detail.get_by_role("alert")).to_be_visible()
    shot("load-error")
    detail.get_by_role("button", name="다시 시도").click()
    expect(detail.locator('[data-slot="frame-loading"]')).to_be_visible()
    page.wait_for_timeout(150)
    loads.pop().fulfill(json={"agents": AGENTS, "users": USERS})
    row = detail.get_by_role("listitem")
    expect(row).to_contain_text("Former project owner")
    expect(row).to_contain_text("비활성화")
    heading_x = detail.get_by_role("heading", name=TAB).bounding_box()["x"]
    row_x = row.bounding_box()["x"]
    assert abs(heading_x - row_x) <= 1, (heading_x, row_x)
    shot("list")

    hand = row.get_by_role("button", name="인계 대상 선택…")
    hand.press("Enter")
    dialog = page.get_by_role("dialog", name=NAME)
    picker = dialog.get_by_role("combobox", name="활성 사용자 선택")
    expect(picker).to_be_focused()
    picker.press("Escape")
    expect(dialog).to_have_count(0)
    expect(hand).to_be_focused()
    assert posts == []

    hand.press("Enter")
    picker.press("Enter")
    page.get_by_role("option", name="새 프로젝트 담당자", exact=False).click()
    page.set_viewport_size({"width": 360 if width == 1280 else 1280, "height": 900})
    expect(picker).to_contain_text("새 프로젝트 담당자")
    page.set_viewport_size({"width": width, "height": 900})
    picker.focus()
    page.keyboard.press("Tab")
    confirm = dialog.get_by_role("button", name="인계", exact=True)
    expect(confirm).to_be_focused()
    shot("confirm")

    for target, selector in [(settings.locator(".config-detail"), "li > div, li button"), (dialog, "h2, [role=combobox]")]:
        overflows = target.evaluate("""(container, selector) => {
          const outer = container.getBoundingClientRect();
          return [...container.querySelectorAll(selector)].flatMap(element => {
            const box = element.getBoundingClientRect();
            const text = element.querySelector('[data-slot="select-value"]');
            const range = document.createRange();
            range.selectNodeContents(element);
            const labelFits = text
              ? text.clientWidth >= 40 && getComputedStyle(text).textOverflow === 'ellipsis'
              : [...range.getClientRects()].every(rect =>
                  rect.left >= outer.left - 1 && rect.right <= outer.right + 1);
            return box.left >= outer.left - 1 && box.right <= outer.right + 1 && labelFits
              ? [] : [{ element: element.outerHTML.slice(0, 200), box, outer, labelFits, scrollWidth: element.scrollWidth,
                overflow: text && getComputedStyle(text).textOverflow, labelWidth: text?.clientWidth }];
          });
        }""", selector)
        assert not overflows, (width, overflows)

    confirm.press("Enter")
    expect(dialog.get_by_role("alert")).to_be_visible()
    shot("save-error")
    expect(confirm).to_be_focused()
    confirm.press("Enter")
    expect(dialog).to_have_count(0)
    empty = detail.get_by_text("인계할 항목이 없습니다.")
    expect(empty).to_be_visible()
    expect(empty.locator("..")).to_be_focused()
    shot("empty")
    assert posts == [{
        "id": "support", "kind": "profile", "owner_user_id": RECIPIENT, "expected_version": 4,
    }] * 2
    context.close()
    return f"{width}px: heading x={heading_x:.1f}, list x={row_x:.1f}"


def check_user_save_focus(browser, base, width, slow_reload, keyboard):
    context, page = new_page(browser, base, Fake(), width, theme="light" if width == 1280 else "dark")
    user = {"id": "member", "email": "member@example.test", "disabled": False, "isAdmin": False}
    pending = []

    def users(route):
        if user["disabled"] and slow_reload:
            pending.append(route)
        else:
            route.fulfill(json={"users": [user], "folders": []})

    def save(route):
        assert route.request.method == "PATCH"
        user["disabled"] = route.request.post_data_json["disabled"]
        route.fulfill(status=204)

    page.route("**/api/admin/users", users)
    page.route("**/api/admin/users/*", save)
    settings, nav = open_records(page, base)
    nav.get_by_role("button", name="사용자", exact=True).click()
    settings.get_by_title("Edit user").press("Enter")
    editor = page.get_by_role("dialog", name="사용자 편집")
    editor.locator('[aria-labelledby="user-disabled-label"]').press("Space")
    submit = editor.get_by_role("button", name="저장", exact=True)
    if keyboard:
        submit.press("Enter")
    else:
        submit.click()
    expect(editor).to_have_count(0)
    assert user["disabled"]
    expect(settings.locator(":focus")).to_have_count(1)
    page.keyboard.press("Tab")
    expect(settings.locator(":focus")).to_have_count(1)
    if slow_reload:
        pending.pop().fulfill(json={"users": [user], "folders": []})
    expect(settings.locator("tbody").get_by_role("button", name=TAB, exact=True)).to_be_visible()
    expect(settings.locator(":focus")).to_have_count(1)
    context.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--chromium")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    server, base = serve(DIST)
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(executable_path=args.chromium)
            for width in (1280, 390):
                for slow_reload in (False, True):
                    for keyboard in (True, False):
                        check_user_save_focus(browser, base, width, slow_reload, keyboard)
            alignments = [exercise(browser, base, args.output, width) for width in (1280, 360)]
            context, page = new_page(browser, base, Fake(admin=False), 1280)
            _, nav = open_records(page, base)
            expect(nav.get_by_role("button", name=TAB, exact=True)).to_have_count(0)
            context.close()
            browser.close()
    finally:
        server.shutdown()

    (args.output / "operations.md").write_text(
        "# Agent hand-over in Settings\n\n"
        "| Item | Result | Evidence |\n|---|---|---|\n"
        "| 14 Focus | Pass | Opens on the user picker. Escape returns to the row button and success focuses the list. |\n"
        "| 15 Tab and Escape | Pass | Tab reaches Hand over from the picker. Escape closes the dialog without posting. |\n"
        "| 16 Narrow width | Pass | Long agent and user names and both actions fit at 360 px. |\n"
        "| 17 Errors | Pass | List and save errors display inline and both retries work. |\n"
        "| 18 Resize | Pass | The selected user stays selected when resizing the open dialog. |\n\n"
        "| Dialog | Open | First focus | Enter | Escape | Focus after closing |\n"
        "|---|---|---|---|---|---|\n"
        "| Hand over | Row button | User picker | Opens picker or submits from Hand over | Dismisses | Row button or list |\n\n"
        + "\n".join(f"- {result}" for result in alignments)
        + "\n- The tab was absent for a signed-in non-Admin.\n\n"
        "Run with `uv run --no-project --python 3.11 --with playwright python -P scripts/visual-check/settings_agent_owners.py OUTPUT` "
        "after building the dashboard. Captures use intercepted API responses.\n",
        encoding="utf-8",
    )
    print("Agent hand-over visual checks passed at 1280 px and 360 px")


if __name__ == "__main__":
    main()
