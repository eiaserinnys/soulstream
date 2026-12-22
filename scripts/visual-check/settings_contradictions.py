"""Capture and exercise the Contradictions tab in the dashboard Settings modal."""

import argparse
import sys
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parent))
from settings_toolbar_fakes import Fake, new_page, open_settings

TAB = "권한 충돌"
AUDIT = "/api/admin/contradictions/audit/17"
PERSON = "platform.permissions.reviewer@example.test"
CONFLICTS = [
    {
        "key": "deny",
        "kind": "deny",
        "person": {"email": PERSON},
        "roleName": "서비스 운영 및 배포 담당 개발자",
        "winnerRoleName": "인사 및 급여 자료 보호 그룹",
        "folderName": "에이전트 자동화 작업과 운영 기록",
        "winnerFolderName": "급여와 인사 검토",
        "entry": {"level": "edit"},
    },
    {
        "key": "duplicate",
        "kind": "duplicate-assignment",
        "roleName": "프로젝트 문서 관리",
        "person": {"email": "project.editor@example.test"},
    },
]


def capture(browser, base, output, width):
    context, page = new_page(browser, base, Fake(atom=True), width)
    page.set_default_timeout(7000)
    pending = []
    saves = []
    page.route("**/api/admin/contradictions", lambda route: pending.append(route))
    page.route("**/api/admin/users", lambda route: route.fulfill(json={"users": [], "folders": []}))
    page.route("**/api/admin/invitations", lambda route: route.fulfill(json={"invitations": []}))

    def save_role(route):
        confirmed = route.request.post_data_json.get("confirmContradictions", False)
        saves.append(confirmed)
        if confirmed:
            route.fulfill(json={"id": "role"})
        else:
            route.fulfill(status=409, json={"contradictions": CONFLICTS[:1]})

    page.route("**/api/admin/roles", save_role)
    page.goto(base, wait_until="domcontentloaded")
    opener = page.get_by_test_id("config-button")
    open_settings(page)
    settings = page.locator(".config-dialog")
    nav = settings.get_by_test_id("config-category-nav")
    back = settings.get_by_role("button", name="모든 설정", exact=True)
    expect(settings.locator('[data-testid="config-category-nav"]:visible, .config-back:visible').first).to_be_visible()
    if back.is_visible():
        back.click()
    tab = nav.get_by_role("button", name=TAB, exact=True)
    tab.focus()
    expect(tab).to_be_focused()
    tab.press("Enter")
    detail = settings.get_by_role("region", name=TAB)
    expect(detail.get_by_role("heading", name=TAB)).to_be_visible()

    def shot(state):
        settings.screenshot(path=output / f"{state}-{width}.png", animations="disabled")

    expect(detail.locator('[data-slot="frame-loading"]')).to_be_visible()
    shot("loading")
    assert pending, f"No pending contradictions request at {width}px"
    while pending:
        pending.pop(0).fulfill(status=503, json={})
    expect(detail.get_by_role("alert")).to_contain_text("권한 충돌을 불러오지 못했습니다.")
    shot("error")
    detail.get_by_role("button", name="다시 시도").click()
    expect(detail.locator('[data-slot="frame-loading"]')).to_be_visible()
    assert pending, f"No pending contradictions request at {width}px"
    while pending:
        pending.pop(0).fulfill(json={"contradictions": [{**CONFLICTS[0], "auditLinks": [AUDIT]}, CONFLICTS[1]]})
    link = detail.get_by_role("link", name="감사 기록 17")
    expect(link).to_have_attribute("href", AUDIT)
    rows = detail.get_by_role("listitem")
    expect(rows).to_have_count(2)
    expect(rows.first).to_contain_text(PERSON)
    heading_x = detail.locator(".config-detail-heading h2").bounding_box()["x"]
    list_x = rows.first.bounding_box()["x"]
    assert abs(heading_x - list_x) <= 1, (heading_x, list_x)
    shot("list")

    resized_width = 360 if width > 360 else 1280
    page.set_viewport_size({"width": resized_width, "height": 900})
    expect(link).to_be_visible()
    bounds = detail.evaluate("""detail => {
      const right = detail.getBoundingClientRect().right;
      return [...detail.querySelectorAll('li, li div')].every(element => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const left = detail.getBoundingClientRect().left;
        return [...range.getClientRects()].every(rect =>
          rect.width > 0 && rect.left >= left - 1 && rect.right <= right + 1);
      });
    }""")
    assert bounds
    page.set_viewport_size({"width": width, "height": 900})

    def select(name):
        back = settings.get_by_role("button", name="모든 설정", exact=True)
        if back.is_visible():
            back.click()
        nav.get_by_role("button", name=name, exact=True).click()

    select("사용자")
    roles = settings.get_by_role("region", name="사용자")
    expect(roles.get_by_role("heading", name="역할 및 그룹", exact=True)).to_be_visible()
    reference_x = roles.locator(".config-detail-heading h2").bounding_box()["x"]
    assert abs(reference_x - heading_x) <= 1, (reference_x, heading_x)
    roles.get_by_role("textbox", name="이름", exact=True).fill("서비스 운영 개발자")
    save = roles.get_by_role("button", name="역할 저장")
    save.click()
    warning = page.get_by_role("dialog", name=TAB, exact=True)
    change = warning.get_by_role("button", name="수정", exact=True)
    confirm = warning.get_by_role("button", name="그래도 저장")
    expect(change).to_be_focused()
    page.keyboard.press("Tab")
    expect(confirm).to_be_focused()
    warning.screenshot(path=output / f"warning-{width}.png", animations="disabled")
    page.keyboard.press("Escape")
    expect(warning).to_have_count(0)
    expect(save).to_be_focused()
    assert saves == [False]
    save.press("Enter")
    expect(change).to_be_focused()
    page.keyboard.press("Tab")
    page.keyboard.press("Enter")
    expect(warning).to_have_count(0)
    assert saves == [False, False, True]

    select(TAB)
    expect(detail.locator('[data-slot="frame-loading"]')).to_be_visible()
    assert pending, f"No pending contradictions request at {width}px"
    while pending:
        pending.pop(0).fulfill(json={"contradictions": []})
    expect(detail.get_by_text("권한 충돌이 없습니다.")).to_be_visible()
    shot("empty")
    page.keyboard.press("Escape")
    expect(settings).to_have_count(0)
    expect(opener).to_be_focused()
    context.close()
    return f"{width}px: heading x={heading_x:.1f}, first row x={list_x:.1f}"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("base")
    parser.add_argument("output", type=Path)
    parser.add_argument("--chromium", help="Path to a locally installed Chromium executable")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=args.chromium)
        alignments = [capture(browser, args.base, args.output, width) for width in (1280, 360)]
        browser.close()

    (args.output / "operations.md").write_text(
        "# Contradictions in Settings\n\n"
        "| §0 item | Result | Evidence |\n|---|---|---|\n"
        "| 14 Focus | Pass | Keyboard reached the Settings tab; warning starts on Change and Esc returns to Save role. |\n"
        "| 15 Tab and Escape | Pass | Tab reached Save anyway; Esc closed the warning and Settings in their respective checks. |\n"
        "| 16 Narrow layout | Pass | At 360 px, long reason and email text stayed inside the detail pane. |\n"
        "| 17 Error and retry | Pass | A forced 503 rendered the inline error; Retry went through loading to the populated list. |\n"
        "| 18 Resize | Pass | The selected tab and audit link stayed visible across desktop and mobile widths. |\n\n"
        "| Dialog | Open | First focus | Enter | Esc | Focus after closing |\n|---|---|---|---|---|---|\n"
        "| Settings | Dashboard Settings button | Shared dialog focus target | Activates focused Contradictions tab | Closes Settings | Settings button |\n"
        "| Contradiction warning | Save role with a 409 fixture | Change | Save anyway repeats the save with confirmation | Dismisses without another save | Save role after Esc |\n\n"
        "## Alignment\n\n" + "\n".join(f"- {result}" for result in alignments)
        + "\n\nThe live Settings modal supplies the same detail heading, inset and responsive navigation as Users. "
        "The list, loading, error, empty and warning captures use intercepted API responses.\n\n"
        "## Reproduction\n\n"
        "Run `uv run --no-project --with playwright python -P scripts/visual-check/settings_contradictions.py BASE OUTPUT` "
        "from the worktree. Add `--chromium PATH` to reuse a local browser. "
        "Captures and this report are written to OUTPUT.\n",
        encoding="utf-8",
    )
    print("Contradictions Settings visual checks passed at 1280 px and 360 px")


if __name__ == "__main__":
    main()
