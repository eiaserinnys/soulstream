"""Exercise the profile category controls in the dashboard Settings dialog."""
import argparse
import sys
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2294_agent_shell_pages import open_agents, open_agent, open_tab, shot
from settings_i18n import start_vite


def exercise(browser, base, output, width):
    page = browser.new_page(viewport={"width": width, "height": 880}, service_workers="block")
    category = {"id": "internal", "name": "내부 에이전트", "parentId": None}
    agent = {"agentId": "agent-q", "categoryId": None}
    reads = []
    writes = []

    def catalog(route):
        reads.append(route)
        if len(reads) == 1:
            route.fulfill(status=503, json={"detail": "Unavailable"})
        else:
            route.fulfill(json={"categories": [category], "agents": [agent]})

    def move(route):
        data = route.request.post_data_json
        writes.append(data)
        agent["categoryId"] = data["categoryId"]
        route.fulfill(json={"success": True})

    ctx = {"base_url": base, "out": output, "width": width, "theme": "light"}
    dialog = open_agent(page, ctx, query="&profileCategoriesVisual", extra_routes=[
        ("**/api/admin/agent-categories", catalog),
        ("**/api/admin/agent-profile-category", move),
    ])
    open_tab(page, dialog, "overview")
    panel = dialog.get_by_role("tabpanel")
    retry = panel.get_by_role("button", name="다시 시도")
    expect(retry).to_be_visible()
    shot(page, ctx, "category-error")
    retry.click()
    picker = panel.get_by_role("combobox", name="프로필 분류", exact=True)
    expect(picker).to_have_text("분류 없음")
    picker.press("Enter")
    expect(page.get_by_role("option", name=category["name"])).to_be_visible()
    page.keyboard.press("Escape")
    expect(picker).to_be_focused()
    page.keyboard.press("Tab")
    expect(panel.get_by_role("combobox", name="분류 편집")).to_be_focused()
    picker.click()
    page.get_by_role("option", name=category["name"]).click()
    expect(picker).to_have_text(category["name"])
    assert writes == [{"agentId": "agent-q", "categoryId": category["id"], "confirmContradictions": False}]
    field = panel.get_by_role("textbox", name="분류 이름")
    field.fill("새 분류")
    page.set_viewport_size({"width": 360 if width > 360 else 1440, "height": 880})
    expect(field).to_have_value("새 분류")
    page.set_viewport_size({"width": width, "height": 880})
    panel.get_by_role("button", name="분류 저장").scroll_into_view_if_needed()
    assert panel.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
    shot(page, ctx, "category-assigned")
    page.close()


def exercise_roles(browser, base, output, width):
    page = browser.new_page(viewport={"width": width, "height": 880}, service_workers="block")
    page.set_default_timeout(10000)
    ctx = {"base_url": base, "out": output, "width": width, "theme": "light"}
    data = {
        "users": [], "groups": [], "assignments": [], "folders": [{"id": "a", "name": "프로젝트"}],
        "roles": [{"id": "role", "name": "운영", "entries": []}],
        "agents": [{"id": "agent-principal", "agentId": "agent-q", "name": "검수 프로필",
                    "categoryId": "internal", "builtInAdmin": True}],
        "categories": [{"id": "internal", "name": "내부 에이전트", "parentId": None}],
    }
    writes = []

    def narrow(route):
        writes.append(route.request.post_data_json)
        if len(writes) == 1:
            route.fulfill(status=503, json={"detail": "Unavailable"})
        else:
            data["agents"][0]["builtInAdmin"] = False
            route.fulfill(json={"success": True})

    dialog = open_agents(page, ctx, query="&profileCategoriesVisual", nav="사용자", extra_routes=[
        ("**/api/admin/users", lambda route: route.fulfill(json=data)),
        ("**/api/admin/role-assignments", narrow),
    ])
    admin_picker = dialog.get_by_role("combobox", name="내장 관리자 권한이 있는 에이전트")
    admin_picker.scroll_into_view_if_needed()
    admin_picker.press("Enter")
    page.get_by_role("option", name="검수 프로필", exact=True).click()
    remove = dialog.get_by_role("button", name="내장 관리자 권한 제거")
    remove.scroll_into_view_if_needed()
    shot(page, ctx, "agent-narrowing")
    assert writes == []
    remove.click()
    expect(dialog.get_by_role("alert")).to_have_text("변경 사항을 저장하지 못했습니다")
    remove.click()
    expect(admin_picker).to_have_count(0)
    expect(dialog.get_by_role("heading", name="역할 및 그룹")).to_be_focused()
    assert writes == [{"principalKind": "agent_profile", "principalId": "agent-principal", "removeBuiltInAdmin": True}] * 2
    picker = dialog.get_by_role("combobox", name="모든 에이전트 프로필", exact=True)
    expect(picker).to_be_visible()
    picker.scroll_into_view_if_needed()
    picker.press("Enter")
    expect(page.get_by_role("option", name="보기", exact=True)).to_be_visible()
    expect(page.get_by_role("option", name="거부", exact=True)).to_have_count(0)
    page.keyboard.press("Escape")
    expect(picker).to_be_focused()
    category = dialog.get_by_role("combobox", name="분류: 내부 에이전트", exact=True)
    category.click()
    expect(page.get_by_role("option", name="거부", exact=True)).to_be_visible()
    page.get_by_role("option", name="거부", exact=True).scroll_into_view_if_needed()
    shot(page, ctx, "role-category-deny")
    page.keyboard.press("Escape")
    page.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    output = parser.parse_args().output
    output.mkdir(parents=True, exist_ok=True)
    process, base = start_vite()
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch()
            for width in (1440, 360):
                exercise(browser, base, output, width)
                exercise_roles(browser, base, output, width)
    finally:
        process.terminate()
        process.wait(timeout=20)
    (output / "operations.md").write_text(
        "At 1440px and 360px, recovered from a category load error, opened the picker by keyboard, "
        "verified Escape returns focus and Tab moves to the category editor, saved a profile's category, "
        "and checked that resizing preserved text and the panel fit its width.\n"
        "In Roles at both widths, selection leaves access alone, the explicit action retries after a failed save, "
        "focus returns to Roles and Groups, the profile root omits Deny, the category offers Deny, and Escape restores focus.\n",
        encoding="utf-8",
    )


if __name__ == "__main__":
    main()
