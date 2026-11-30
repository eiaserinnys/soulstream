from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import sync_playwright
from parity_harness import BundleServer, Run

bundle, out = (Path(value).resolve() for value in sys.argv[1:3])
out.mkdir(parents=True, exist_ok=True)
results = {}
with BundleServer(bundle) as server, sync_playwright() as playwright:
    browser = playwright.chromium.launch(headless=True)
    run = Run(browser, server.base, out, 'surface')
    for name, section in [('pas-report', 'section=pasReport&state=review'),
                          ('pas-expansion', 'section=pasCardExpand&singleCard=1'),
                          ('card-images', 'section=cardImages')]:
        page = run.open(('phone', 390, 844), section=section)
        try:
            rows = page.locator('[data-testid^="card-check-item-"][data-testid$="-title"]')
            if not rows.count() and name == 'pas-expansion':
                page.get_by_test_id('report-window-toggle').first.click()
                page.wait_for_timeout(800)
            rows = page.locator('[data-testid^="card-check-item-"][data-testid$="-title"]')
            if rows.count():
                rows.first.scroll_into_view_if_needed()
            run.shot(page, name, 'phone')
            results[name] = {'rows': rows.count(), 'titles': rows.all_text_contents()}
        except Exception as error:  # noqa: BLE001
            run.shot(page, name, 'phone')
            results[name] = {'error': str(error).splitlines()[0]}
        finally:
            page.context.close()
    browser.close()
(out / 'app-surfaces.json').write_text(json.dumps(results, ensure_ascii=False, indent=2))
print(json.dumps(results, ensure_ascii=False, indent=2))
