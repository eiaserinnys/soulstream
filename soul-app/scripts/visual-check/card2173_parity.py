from pathlib import Path
from playwright.sync_api import sync_playwright
from parity_harness import BundleServer, FRAMES, Run, compose

ROOT = Path(__file__).resolve().parents[3]
OUT = Path('/home/eias/haniel-root/workspace/.local/tmp/card2173/card2173-app-strip/shots')


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    with BundleServer(ROOT / 'unified-dashboard/dist/assets/ios-components') as server, sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        run = Run(browser, server.base, OUT, 'after')
        for theme in ('light', 'dark'):
            for frame in FRAMES:
                frame_id, width, _ = frame
                phone = '&phoneDetail=1' if width < 600 else ''
                page = run.open(frame, section='section=cardDesk&safeArea=fixture', query=f'&scene=review&evidence=10&theme={theme}{phone}')
                head = page.get_by_test_id('card-evidence-head')
                for folded in (True, False):
                    if (head.get_attribute('aria-label') == '펼치기') != folded:
                        head.click()
                    run.shot(page, f'evidence-{theme}-{"folded" if folded else "expanded"}', frame_id)
                page.context.close()
        for area, frames in run.shots.items():
            print(compose(run, area, frames))
        browser.close()


if __name__ == '__main__':
    main()
