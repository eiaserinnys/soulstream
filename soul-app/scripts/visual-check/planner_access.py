"""Run from soul-app after node scripts/export-components.mjs."""
from pathlib import Path
import sys

from playwright.sync_api import sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parent))
from parity_harness import BundleServer, Run

output = Path(sys.argv[1])
output.mkdir(parents=True, exist_ok=True)
with BundleServer(Path('../unified-dashboard/dist/assets/ios-components')) as server, sync_playwright() as driver:
    browser = driver.chromium.launch()
    run = Run(browser, server.base, output, 'planner')
    for device, width, height in [('phone', 360, 800), ('tablet', 834, 1112)]:
        for theme in ['light', 'dark']:
            for sample in ['empty', 'full', 'closed', 'home', 'error', 'denied']:
                name = f'{device}-{theme}-{sample}'
                page = run.open((device, width, height), f'&theme={theme}&plannerSample={sample}',
                                section='section=folderWorkspace&safeArea=fixture')
                page.screenshot(path=output / f'{name}.png')
                text = page.locator('body').inner_text()
                print(name, repr(text[:65]), page.errors, flush=True)
                assert text and not page.errors
                assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
                if sample in ('home', 'closed'):
                    assert page.get_by_test_id('planner-section-header-description').is_visible() == (sample == 'home')
                if sample in ('error', 'denied'):
                    message = '목록을 불러올 수 없습니다.' if sample == 'error' else '이 내용을 볼 권한이 없습니다.'
                    assert message in text and '다시 시도' in text and 'HTTP' not in text
                    page.get_by_test_id('starred-load-more').click()
                    page.get_by_text(message).wait_for()
                if sample == 'empty':
                    assert '별을 눌러' in text
                if sample == 'full':
                    assert page.locator('[data-testid^=starred-draggable-task-row]').count()
                page.keyboard.press('Tab')
                page.keyboard.press('Escape')
                assert page.locator('body').inner_text() == text
                page.set_viewport_size({'width': 834 if width == 360 else 360, 'height': height})
                page.wait_for_timeout(350)
                assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
                assert page.locator('body').inner_text().strip()
                page.context.close()
    browser.close()
