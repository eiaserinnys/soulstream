"""Capture the PAS task list with read and unread cards at phone and iPad sizes."""
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parent))

from playwright.sync_api import sync_playwright
from parity_harness import BundleServer, FRAMES, Run

bundle = Path(sys.argv[1]).resolve()
out = Path(sys.argv[2]).resolve()
out.mkdir(parents=True, exist_ok=True)
with BundleServer(bundle) as server, sync_playwright() as playwright:
    browser = playwright.chromium.launch(headless=True)
    run = Run(browser, server.base, out, 'after')
    try:
        for frame in FRAMES:
            page = run.open(frame, section='section=persistent&sample=screen&safeArea=fixture')
            try:
                page.get_by_test_id('persistent-session-tasks').click()
                page.get_by_test_id('card-unread-public-persistent-412').wait_for()
                assert page.get_by_test_id('card-unread-public-persistent-415').is_visible()
                assert page.get_by_test_id('card-unread-public-persistent-409').count() == 0
                run.shot(page, 'pas-unread-list', frame[0])
                print(f"{frame[0]}: {run.shots['pas-unread-list'][frame[0]]}")
            finally:
                page.context.close()
    finally:
        browser.close()
