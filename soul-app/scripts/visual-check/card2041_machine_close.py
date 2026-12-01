#!/usr/bin/env python3
"""카드 #2041 앱 화면(발주 스위치, PAS 판 모음 줄과 「볼 것」, 확인 항목 등급과 판정, 보고 창 목록)을 아이폰과 아이패드 세 폭에서 검수한다.

실행: node soul-app/scripts/export-components.mjs 로 번들을 만든 뒤
  python3 -P soul-app/scripts/visual-check/card2041_machine_close.py unified-dashboard/dist/assets/ios-components <출력 폴더>
--areas create,deck,items,window,states 로 나눠 돌릴 수 있다. 캡처는 <phase>-<area>-<폭>.png, 세 폭 비교 그림은 <phase>-<area>-compare.png다.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import sync_playwright
from parity_harness import BundleServer, FRAMES, Run, compose

OVERFLOW = '() => document.documentElement.scrollWidth - document.documentElement.clientWidth'
OUTSIDE = """() => {
  const neighbor = el => { const sheet = el.closest('[data-testid^="report-sheet-"]'); if (!sheet) return false;
    let clip = sheet.parentElement; while (clip && getComputedStyle(clip).overflowX === 'visible') clip = clip.parentElement;
    return Boolean(clip) && sheet.getBoundingClientRect().left >= clip.getBoundingClientRect().right - 1; };
  return [...document.querySelectorAll('[data-testid^="report-"], [data-testid^="card-check-item-"], [data-testid^="card-create-close-when"], [data-testid^="pas-report-rail"]')]
    .filter(el => !neighbor(el)).map(el => ({ id: el.dataset.testid, r: el.getBoundingClientRect() }))
    .filter(x => x.r.width > 0 && (x.r.left < -1 || x.r.right > innerWidth + 1)).map(x => x.id); }"""
MARK_LEFTS = """box => ['packages/soul-ui/src/lib/pas-report-thread-core.test.ts', '.local/card2041/after-web-1440.png', 'unified-dashboard/client/v3/CardVerdict.tsx']
  .map(path => [...box.querySelectorAll('div')].find(el => !el.childElementCount && el.textContent === path)?.getBoundingClientRect().left ?? null)"""
FOCUS = "() => { const el = document.activeElement; return !el || el === document.body ? 'body' : (el.getAttribute('data-testid') || el.getAttribute('aria-label') || el.tagName); }"


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('bundle', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--phase', default='after')
    parser.add_argument('--areas', default='create,deck,items,window,states')
    args = parser.parse_args()
    out = args.output.resolve()
    out.mkdir(parents=True, exist_ok=True)
    areas = args.areas.split(',')

    with BundleServer(args.bundle) as server, sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        run = Run(browser, server.base, out, args.phase)

        def visit(frame, section):
            page = run.open(frame, section=f'{section}&safeArea=fixture')
            return page

        def finish(page, area, frame_id):
            overflow = page.evaluate(OVERFLOW)
            outside = page.evaluate(OUTSIDE)
            run.check(f'{area}-{frame_id}-no-horizontal-overflow', overflow <= 1 and not outside, {'page': overflow, 'outside': outside})
            run.check(f'{area}-{frame_id}-no-page-errors', not page.errors, page.errors[:2])
            page.context.close()

        def capture(area, section, action):
            for frame in FRAMES:
                frame_id = frame[0]
                page = visit(frame, section)
                try:
                    action(page, frame_id, area)
                except Exception as error:  # noqa: BLE001
                    run.shot(page, f'{area}-error', frame_id)
                    run.check(f'{area}-{frame_id}-ran', False, str(error).splitlines()[0])
                finish(page, area, frame_id)
                print(f'done {area} {frame_id}', flush=True)

        def create(page, frame_id, area):
            switch = page.get_by_test_id('card-create-close-when').get_by_role('switch')
            switch.scroll_into_view_if_needed()
            run.shot(page, f'{area}-off', frame_id)
            run.check(f'{area}-{frame_id}-default-off', not switch.is_checked(), switch.is_checked())
            switch.focus()
            page.keyboard.press('Space')
            run.check(f'{area}-{frame_id}-space-toggles', switch.is_checked(), switch.is_checked())
            run.operations[f'{area}-{frame_id}-focus-after-toggle'] = page.evaluate(FOCUS)
            run.shot(page, f'{area}-on', frame_id)

        def deck(state):
            def action(page, frame_id, area):
                page.get_by_test_id('machine-close-deck').wait_for()
                page.wait_for_timeout(800)
                run.shot(page, area, frame_id)
                toggle = page.get_by_test_id('report-machine-closed-toggle')
                if state == 'plain':
                    run.check(f'{area}-{frame_id}-no-fold-line', toggle.count() == 0, toggle.count())
                    return
                toggle.first.focus()
                page.keyboard.press('Enter')
                page.get_by_test_id('report-machine-closed-list').wait_for()
                run.operations[f'{area}-{frame_id}-focus-after-fold'] = page.evaluate(FOCUS)
                run.shot(page, f'{area}-open', frame_id)
                row = page.locator('[data-testid="report-machine-closed-list"] [role="button"]').first
                run.operations[f'{area}-{frame_id}-first-row-control'] = row.get_attribute('aria-label') or row.inner_text()[:80]
                row.click()
                page.wait_for_timeout(1000)
                run.shot(page, f'{area}-row', frame_id)
            return action

        def items(state):
            def action(page, frame_id, area):
                tab = page.get_by_role('tab', name='확인 항목')
                if not tab.count():
                    tab = page.get_by_text('확인 항목', exact=True)
                tab.first.click()
                page.get_by_test_id('card-check-item-1').first.wait_for()
                page.wait_for_timeout(600)
                run.shot(page, area, frame_id)
                if state == 'mixed':
                    chip = page.get_by_test_id('card-check-item-4-verdict-chip').first
                    chip.scroll_into_view_if_needed()
                    chip.focus()
                    page.keyboard.press('Enter')
                    page.get_by_test_id('card-check-item-4-verdict-details').first.wait_for()
                    run.operations[f'{area}-{frame_id}-focus-after-chip'] = page.evaluate(FOCUS)
                    page.get_by_test_id('card-check-item-4-verdict-details').first.scroll_into_view_if_needed()
                    run.shot(page, f'{area}-chip', frame_id)
                    lefts = page.get_by_test_id('card-check-item-4-verdict-details').first.evaluate(MARK_LEFTS)
                    run.check(f'{area}-{frame_id}-marks-one-start-line', None not in lefts and max(lefts) - min(lefts) <= 1, lefts)
                if state == 'done':
                    for text in ('모두 확인함', '캡처 없음'):
                        count = page.get_by_text(text).count()
                        run.check(f'{area}-{frame_id}-no-{text}', count == 0, count)
                if state == 'plain':
                    count = page.locator('[data-testid$="-grade"], [data-testid$="-verdict"]').count()
                    run.check(f'{area}-{frame_id}-no-grade-or-chip', count == 0, count)
            return action

        def window(page, frame_id, area):
            page.get_by_test_id('pas-report-window').wait_for()
            page.wait_for_timeout(1200)
            if not page.get_by_test_id('pas-report-rail').count():
                page.get_by_role('button', name='안건', exact=False).first.click()
                page.get_by_test_id('pas-report-rail').wait_for()
                page.wait_for_timeout(600)
            toggle = page.get_by_test_id('pas-report-rail-machine-closed-toggle')
            toggle.scroll_into_view_if_needed()
            run.shot(page, area, frame_id)
            toggle.focus()
            page.keyboard.press('Enter')
            row = page.get_by_test_id('pas-report-row-c2523')
            row.wait_for()
            run.operations[f'{area}-{frame_id}-focus-after-fold'] = page.evaluate(FOCUS)
            row.scroll_into_view_if_needed()
            run.shot(page, f'{area}-open', frame_id)
            row.click()
            page.wait_for_timeout(1200)
            run.shot(page, f'{area}-card', frame_id)
            title = page.get_by_test_id('pas-report-title').inner_text()
            run.check(f'{area}-{frame_id}-row-opens-card', 'Gemini' in title, title)

        def states():
            page = visit(FRAMES[1], 'section=machineClose&scene=deck&state=normal')
            page.get_by_test_id('report-machine-closed-toggle').first.click()
            page.get_by_test_id('report-machine-closed-list').wait_for()
            for frame in (FRAMES[2], FRAMES[1]):
                page.set_viewport_size({'width': frame[1], 'height': frame[2]})
                page.wait_for_timeout(1000)
                visible = page.get_by_test_id('report-machine-closed-list').is_visible()
                run.check(f'resize-{frame[0]}-keeps-open', visible, visible)
                run.shot(page, 'machine-resize', frame[0])
            finish(page, 'resize', 'ipad')
            page = visit(FRAMES[1], 'section=machineClose&scene=deck&state=normal&fail=1')
            page.get_by_test_id('report-machine-closed-toggle').first.click()
            page.locator('[data-testid="report-machine-closed-list"] [role="button"]').first.click()
            page.wait_for_timeout(2000)
            run.operations['row-load-error-text'] = page.get_by_test_id('report-machine-closed').first.inner_text()[:600]
            run.shot(page, 'machine-row-error', 'ipad-portrait')
            finish(page, 'row-error', 'ipad-portrait')

        if 'states' in areas:
            states()
        if 'create' in areas:
            capture('machine-create', 'section=machineClose&scene=create', create)
        if 'deck' in areas:
            for state in ('normal', 'marks', 'long', 'only', 'plain'):
                capture(f'machine-deck-{state}', f'section=machineClose&scene=deck&state={state}', deck(state))
        if 'items' in areas:
            for state in ('mixed', 'done', 'plain'):
                capture(f'machine-items-{state}', f'section=machineClose&scene=items&state={state}', items(state))
        if 'window' in areas:
            capture('machine-window', 'section=pasReport&state=review&machineClosed=1', window)

        for area, frames in run.shots.items():
            if area not in ('machine-resize', 'machine-row-error'):
                compose(run, area, frames)
        browser.close()
    failed = [check for check in run.checks if not check['passed']]
    (out / f'{args.phase}-machine-close-{"-".join(areas)}.json').write_text(json.dumps(
        {'failed': failed, 'checks': run.checks, 'operations': run.operations, 'notes': run.notes}, ensure_ascii=False, indent=2))
    print(json.dumps({'failed': failed, 'checks': len(run.checks), 'notes': run.notes[:5]}, ensure_ascii=False, indent=2))
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
