"""카드 #1961: 상주 세션 보고, 새 세션 시트, 검색 결과를 세 폭에서 같은 표본으로 찍고 화면이 섰는지 본다."""
from __future__ import annotations

import json

from playwright.sync_api import Page

from parity_harness import FRAMES, Run, capture_area, visible

NEW_SESSION = "section=dialogues&sample=session-create&reasonSample=model&effortSample=1&safeArea=fixture"
SEARCH = "section=entryShell&safeArea=fixture&searchSample=1"
SEARCH_TITLE = f"{SEARCH}&searchTitleSample=1"
ARCHIVED_ROW = "section=rows"
ARCHIVE_THAWING = "section=entryShell&safeArea=fixture&timelineSample=thawing"
ARCHIVE_UNAVAILABLE = "section=entryShell&safeArea=fixture&timelineSample=unavailable"
THAW_TEXT = "보관된 기록을 불러오는 중"
UNAVAILABLE_TEXT = "보관된 도구 기록을 불러오지 못했습니다. 대화는 그대로 보입니다."
RETENTION_TEXT = "생각은 최근 7일 것만 검색됩니다"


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


def open_title_results(page: Page, frame: str, width: int) -> None:
    open_results(page, frame, width)
    if frame == "ipad-landscape":
        page.get_by_test_id("session-search-results").evaluate("element => { element.scrollTop += 220; }")
        page.wait_for_timeout(500)


def open_new_session(page: Page, frame: str, width: int) -> None:
    page.get_by_test_id("succession-execution-disclosure").filter(visible=True).first.click()
    page.wait_for_timeout(900)


def open_archived_row(page: Page, frame: str, width: int) -> None:
    """완료와 오류 두 보관 세션 행의 칩이 한 화면에 함께 남게 가운데로 맞춘다."""
    chip = page.get_by_test_id("session-card-archived-chip").filter(visible=True).first
    chip.evaluate("""element => {
      const chips = [...document.querySelectorAll('[data-testid="session-card-archived-chip"]')];
      let node = element.parentElement;
      while (node && node !== document.body) {
        const style = getComputedStyle(node);
        if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 4) {
          const frame = node.getBoundingClientRect();
          const centers = chips.map((item) => {
            const rect = item.getBoundingClientRect();
            return rect.top + rect.height / 2;
          });
          const middle = centers.reduce((sum, value) => sum + value, 0) / centers.length;
          node.scrollTop += middle - (frame.top + frame.height / 2);
          return;
        }
        node = node.parentElement;
      }
      element.scrollIntoView({ block: 'center' });
    }""")
    page.wait_for_timeout(900)


def open_search_retention(page: Page, frame: str, width: int) -> None:
    page.route("**/api/admin/settings/search-index-retention", lambda route: route.fulfill(
        status=200, content_type="application/json",
        body=json.dumps({"value": {"toolIndexRetentionDays": 7}, "version": 0, "source": "settings"})))
    open_results(page, frame, width)
    page.get_by_label("검색 필터", exact=True).filter(visible=True).first.click()
    surface = page.get_by_test_id("search-filter-surface").filter(visible=True).first
    surface.get_by_label("생각", exact=True).click()
    surface.get_by_label("검색 필터 적용", exact=True).click()
    page.wait_for_timeout(1200)


def open_archive_chat(page: Page, frame: str) -> None:
    if frame == "phone":
        page.get_by_test_id("phone-tab-FeedTab").click()
        page.wait_for_timeout(900)
    page.get_by_text("공개 예시 세션 10", exact=True).first.click()
    page.wait_for_timeout(1500)


AREAS = (
    ("session-new", NEW_SESSION, open_new_session, "succession-selection-effort"),
    ("session-search-results", SEARCH, open_results, "search-message-result"),
    ("session-search-title", SEARCH_TITLE, open_title_results, "search-session-projection-result"),
    ("session-archived", ARCHIVED_ROW, open_archived_row, "session-card-archived-chip"),
    ("session-search-retention", SEARCH, open_search_retention, "search-retention-notice"),
)

ARCHIVE_AREAS = (
    ("session-chat-thawing", ARCHIVE_THAWING, THAW_TEXT),
    ("session-chat-unavailable", ARCHIVE_UNAVAILABLE, UNAVAILABLE_TEXT),
)


def capture_all(run: Run) -> None:
    for area, section, action, ready in AREAS:
        def act(page: Page, frame: str, width: int, action=action, ready=ready, area=area) -> None:
            action(page, frame, width)
            run.check(f"{frame}: {area} shows {ready}", visible(page, page.get_by_test_id(ready)), ready)
            if area == "session-search-results":
                excerpt = page.get_by_text("검색어 sample이 들어간 공개 예시 발췌", exact=True)
                placement = excerpt.evaluate("""element => {
                  const text = element.getBoundingClientRect();
                  const wrapper = element.parentElement.parentElement.getBoundingClientRect();
                  return {left: text.left, wrapperLeft: wrapper.left, inset: text.left - wrapper.left};
                }""")
                run.check(f"{frame}: SessionCard excerpt keeps its inset",
                          placement["inset"] == (12 if frame == "phone" else 17), placement)

        capture_area(run, area, FRAMES, act, section=section)
    for area, section, text in ARCHIVE_AREAS:
        def act(page: Page, frame: str, width: int, text=text, area=area) -> None:
            open_archive_chat(page, frame)
            run.check(f"{frame}: {area} shows the archive state",
                      visible(page, page.get_by_text(text, exact=True).filter(visible=True).first), text)

        capture_area(run, area, FRAMES, act, section=section)
