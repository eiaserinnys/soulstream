from __future__ import annotations

from playwright.sync_api import Page

from parity_harness import FRAMES, Run, capture_area

SECTION = "section=nativeSettings&entry=modal&state=pas-operational"


def open_persistent(page: Page) -> None:
    page.get_by_test_id("settings-modal-header").wait_for()
    page.get_by_test_id("settings-category-persistent").click()


def go_edit(page: Page, frame: str, width: int) -> None:
    open_persistent(page)
    page.get_by_test_id("persistent-session-review-pas-1").click()
    account = page.get_by_test_id("persistent-editor-area-account")
    account.get_by_text("추론 강도", exact=True).wait_for()
    account.get_by_text("실행 노드", exact=True).evaluate("element => element.scrollIntoView({ block: 'center' })")


def go_create(page: Page, frame: str, width: int) -> None:
    open_persistent(page)
    page.get_by_test_id("persistent-session-create").click()
    editor = page.get_by_test_id("persistent-session-editor")
    editor.get_by_text("추론 강도", exact=True).wait_for()
    editor.get_by_text("기본 모델", exact=True).evaluate("element => element.scrollIntoView({ block: 'center' })")


def capture_all(run: Run) -> None:
    capture_area(run, "pm-edit", FRAMES, go_edit, section=SECTION)
    capture_area(run, "pm-create", FRAMES, go_create, section=SECTION)
