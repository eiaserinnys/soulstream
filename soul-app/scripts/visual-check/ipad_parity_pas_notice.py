"""카드 #2296 장면: PAS 채팅의 알림 입력 한 줄을 세 폭에서 찍는다."""
from __future__ import annotations

from playwright.sync_api import Page

from parity_harness import FRAMES, Run, capture_area


def capture_pas_notice_input(run: Run, section: str) -> None:
    def check(page: Page, frame: str, width: int) -> None:
        lines = page.get_by_test_id("notice-input-line")
        lines.first.wait_for(state="visible")
        run.check(f"pas-notice/{frame} 알림 한 줄", lines.count() > 0 and page.get_by_test_id("notice-input-body").count() == 0, lines.count())
    capture_area(run, "pas-notice", FRAMES, check, query="&history=notice", section=section)
