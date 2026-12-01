"""카드 #1961: 상주 세션 보고, 새 세션 시트, 검색 결과를 세 폭에서 같은 표본으로 찍고 화면이 섰는지 본다."""
from __future__ import annotations

from playwright.sync_api import Page

from parity_harness import FRAMES, Run, capture_area, visible

REPORT = "section=persistent&sample=report&safeArea=fixture"
NEW_SESSION = "section=dialogues&sample=session-create&reasonSample=model&effortSample=1&safeArea=fixture"
SEARCH = "section=entryShell&safeArea=fixture&searchSample=1"


def open_results(page: Page, frame: str, width: int) -> None:
    if frame == "phone":
        page.get_by_test_id("phone-tab-FeedTab").click()
        page.wait_for_timeout(900)
        page.get_by_label("세션 검색", exact=True).filter(visible=True).first.click()
    elif frame == "ipad-portrait":
        page.get_by_test_id("tablet-feed-header").get_by_label("세션 검색", exact=True).click()
    page.wait_for_timeout(900)
    page.get_by_test_id("session-search-input").filter(visible=True).first.fill("sample")
    page.wait_for_timeout(1500)


def open_new_session(page: Page, frame: str, width: int) -> None:
    page.get_by_test_id("succession-execution-disclosure").filter(visible=True).first.click()
    page.wait_for_timeout(900)


AREAS = (
    ("session-report", REPORT, lambda page, frame, width: page.wait_for_timeout(1500), "report-deck"),
    ("session-new", NEW_SESSION, open_new_session, "succession-selection-effort"),
    ("session-search-results", SEARCH, open_results, "search-message-result"),
)


def capture_all(run: Run) -> None:
    for area, section, action, ready in AREAS:
        def act(page: Page, frame: str, width: int, action=action, ready=ready, area=area) -> None:
            action(page, frame, width)
            run.check(f"{frame}: {area} shows {ready}", visible(page, page.get_by_test_id(ready)), ready)

        capture_area(run, area, FRAMES, act, section=section)
