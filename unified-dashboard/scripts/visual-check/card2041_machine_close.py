#!/usr/bin/env python3
"""기계 확인으로 닫는 카드의 발주 스위치, PAS 판의 모음 줄과 「볼 것」, 보고 창 목록, 확인 항목의 등급과 판정 칩을 검수한다.

실행: python3 -P unified-dashboard/scripts/visual-check/card2041_machine_close.py <출력 폴더> --serve
서버가 이미 있으면 --serve를 빼고 --base로 주소를 준다. --only capture는 캡처만, --only operate는 조작 확인만 돌린다.
--only unchanged는 등급과 판정이 없는 기존 표본(판, 보고 창, 확인 항목)과 발주 창을 찍는다. 이 갈래는 변경 전 코드에서도 돌아 두 출력의 화소를 비교할 수 있다.
시간이 걸리면 --scenes create,deck,items,window 와 --widths 1440,360 으로 나눠 돌린다.
부품 검수 창(/components)의 표본을 쓰며 API는 가로채 가짜 응답을 준다.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import time

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[3]
FIXED_TIME = '2026-11-30T06:00:00Z'
SPLIT_WORDS = '''() => { const out = []; for (const root of document.querySelectorAll('.pas-report, [data-testid=machine-close-items], [data-testid=card-close-when], [data-testid=pas-machine-closed], [data-testid=pas-rt-machine-closed]')) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); let node;
  while ((node = walker.nextNode())) { const style = getComputedStyle(node.parentElement);
    if (style.whiteSpace === 'nowrap' || node.parentElement.closest('[aria-hidden=true], .v3-card-now-text')) continue;
    const re = /[가-힣]+/g; let m; while ((m = re.exec(node.textContent))) { const range = document.createRange(); range.setStart(node, m.index); range.setEnd(node, m.index + m[0].length);
      if (new Set([...range.getClientRects()].filter(r => r.width > 0).map(r => Math.round(r.top))).size > 1) out.push(m[0]); } } } return out; }'''
FOCUS = '''() => { const el = document.activeElement; if (!el || el === document.body) return {tag: 'body'};
  return {tag: el.tagName, role: el.getAttribute('role'), label: el.getAttribute('aria-label'), text: (el.textContent || '').trim().slice(0, 60), testid: el.closest('[data-testid]')?.dataset.testid}; }'''


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('output', type=Path)
    parser.add_argument('--base', default='http://127.0.0.1:5191')
    parser.add_argument('--serve', action='store_true')
    parser.add_argument('--only', choices=['capture', 'operate', 'unchanged'])
    parser.add_argument('--scenes', default='create,deck,items,window')
    parser.add_argument('--widths', default='1440,360')
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    scenes = args.scenes.split(',')
    widths = [(int(width), 'wide' if int(width) >= 768 else 'narrow') for width in args.widths.split(',')]
    server = None
    if args.serve:
        server = subprocess.Popen([str(ROOT / 'unified-dashboard/node_modules/.bin/vite'), '--host', '127.0.0.1', '--port', args.base.rsplit(':', 1)[1], '--strictPort'],
                                  cwd=ROOT / 'unified-dashboard', env={**os.environ, 'VITE_API_BASE': 'http://127.0.0.1:9'}, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    problems: list[str] = []
    results: dict[str, object] = {}
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch()
            page_errors: list[str] = []

            def open_page(query: str, width: int, height: int = 900, theme: str = 'light'):
                context = browser.new_context(viewport={'width': width, 'height': height}, locale='ko-KR', color_scheme=theme)
                context.route('**/api/**', lambda route: route.fulfill(json={}))
                context.route('**/api/auth/status', lambda route: route.fulfill(json={'authenticated': False}))
                context.route('**/api/health', lambda route: route.fulfill(json={'healthy': True, 'ready': True, 'draining': False, 'build_id': 'dev'}))
                context.route('**/api/auth/config', lambda route: route.fulfill(json={'authEnabled': False, 'devModeEnabled': False}))
                context.route('**/api/nodes', lambda route: route.fulfill(json={'nodes': [{'nodeId': 'eiaserinnys', 'status': 'connected', 'host': 'localhost', 'port': 3105, 'capabilities': {}, 'connectedAt': 0, 'sessionCount': 1}]}))
                context.route('**/api/persistent-sessions', lambda route: route.fulfill(json={'sessions': [], 'total': 0, 'create_defaults': {'preferred_agent_id': None}}))
                context.route('**/api/folders', lambda route: route.fulfill(json={'folders': [], 'sessions': {}}))
                context.route('**/api/nodes/*/agents', lambda route: route.fulfill(json={'agents': []}))
                context.route('**/api/nodes/stream', lambda route: route.fulfill(content_type='text/event-stream', body='event: snapshot\ndata: []\n\n'))
                page = context.new_page()
                page.clock.set_fixed_time(FIXED_TIME)
                page.on('pageerror', lambda error: page_errors.append(str(error)))
                for attempt in range(60):
                    try:
                        page.goto(f'{args.base}/components{query}', wait_until='domcontentloaded', timeout=60000)
                        break
                    except Exception:
                        if attempt == 59:
                            raise
                        time.sleep(1)
                return page

            def shot(page, name: str, selector: str | None = None):
                page.wait_for_timeout(350)
                target = page.locator(selector).first if selector else page
                target.screenshot(path=str(args.output / f'{name}.png'), animations='disabled')
                print(f'shot {name}', flush=True)

            def check(name: str, ok: bool, detail: object = None):
                results[name] = {'ok': bool(ok), 'detail': detail}
                if not ok:
                    problems.append(f'{name}: {detail}')

            def layout(page, name: str):
                overflow = page.evaluate('() => document.documentElement.scrollWidth - document.documentElement.clientWidth')
                check(f'{name}-overflow', overflow <= 1, overflow)
                split = page.evaluate(SPLIT_WORDS)
                check(f'{name}-keep-all', not split, split)

            deck = '[data-testid=machine-close-deck]'
            fold = '[data-testid=pas-machine-closed] .v3-folded-toggle'

            def open_create(width):
                page = open_page('', width)
                page.get_by_role('button', name='새 카드 작성 검수').click()
                page.get_by_test_id('card-close-when').wait_for()
                return page

            if args.only == 'unchanged':
                for width, label in widths:
                    page = open_page('?sample=pas-card', width)
                    page.locator('.pas-report').first.wait_for()
                    page.wait_for_timeout(1500)
                    shot(page, f'unchanged-deck-{label}', '.pas-report')
                    page.context.close()
                    page = open_page('?sample=pas-report-thread', width)
                    page.get_by_test_id('pas-report-thread-dialog').wait_for()
                    page.wait_for_timeout(2500)
                    shot(page, f'unchanged-window-{label}', '[data-testid=pas-report-thread-dialog]')
                    page.context.close()
                    page = open_page('', width, 1200)
                    page.get_by_test_id('card-check-items-samples').wait_for()
                    page.get_by_test_id('card-check-items-samples').scroll_into_view_if_needed()
                    page.wait_for_timeout(1500)
                    shot(page, f'unchanged-items-{label}', '[data-testid=card-check-items-samples]')
                    page.context.close()
                    page = open_page('', width)
                    page.get_by_role('button', name='새 카드 작성 검수').click()
                    page.get_by_role('dialog').wait_for()
                    page.wait_for_timeout(1500)
                    shot(page, f'create-dialog-{label}')
                    page.context.close()

            if args.only in (None, 'capture'):
                for width, label in widths:
                    if 'create' in scenes:
                        page = open_create(width)
                        page.get_by_test_id('card-close-when').scroll_into_view_if_needed()
                        shot(page, f'create-off-{label}')
                        page.get_by_test_id('card-close-when').get_by_role('switch').click()
                        shot(page, f'create-on-{label}')
                        layout(page, f'create-{label}')
                        page.context.close()
                    for state in ['normal', 'marks', 'long', 'only', 'plain'] if 'deck' in scenes else []:
                        for theme in (['light', 'dark'] if state == 'marks' else ['light']):
                            suffix = f'{state}-{label}' + ('' if theme == 'light' else '-dark')
                            page = open_page(f'?sample=machine-close&state={state}', width, theme=theme)
                            page.locator(deck).wait_for()
                            page.wait_for_timeout(500)
                            shot(page, f'deck-{suffix}')
                            layout(page, f'deck-{suffix}')
                            if state == 'plain':
                                check(f'deck-{suffix}-no-fold', page.locator(fold).count() == 0, page.locator(fold).count())
                                check(f'deck-{suffix}-no-marks', page.get_by_text('볼 것').count() == 0, page.get_by_text('볼 것').count())
                            else:
                                page.locator(fold).click()
                                shot(page, f'deck-{suffix}-expanded')
                                layout(page, f'deck-{suffix}-expanded')
                                page.locator('.pas-machine-closed-row .pas-report-expand').first.click()
                                page.wait_for_timeout(500)
                                shot(page, f'deck-{suffix}-row')
                                layout(page, f'deck-{suffix}-row')
                            page.context.close()
                    for state in ['mixed', 'done', 'plain'] if 'items' in scenes else []:
                        page = open_page(f'?sample=machine-close&scene=items&state={state}', width, 1200)
                        page.get_by_test_id('machine-close-items').wait_for()
                        shot(page, f'items-{state}-{label}', '[data-testid=machine-close-items]')
                        layout(page, f'items-{state}-{label}')
                        if state == 'mixed':
                            page.locator('.v3-card-check-item-row[data-item-id="4"] button[data-slot="status-chip"]').click()
                            shot(page, f'items-chip-{label}', '[data-testid=machine-close-items]')
                            layout(page, f'items-chip-{label}')
                        if state == 'done':
                            check(f'items-done-{label}-no-all-checked', page.get_by_text('모두 확인함').count() == 0, page.get_by_text('모두 확인함').count())
                            check(f'items-done-{label}-no-capture-missing', page.get_by_text('캡처 없음').count() == 0, page.get_by_text('캡처 없음').count())
                        page.context.close()
                    if 'window' in scenes:
                        page = open_page('?sample=machine-close&scene=window', width)
                        section = page.get_by_test_id('pas-rt-machine-closed')
                        if width == 360:
                            page.get_by_test_id('pas-rt-rail').wait_for(state='attached')
                            if not section.is_visible():
                                page.locator('.pas-rt-rail-toggle button').click()
                        section.wait_for()
                        section.scroll_into_view_if_needed()
                        shot(page, f'window-{label}')
                        toggle = section.locator('.v3-folded-toggle')
                        toggle.click()
                        section.scroll_into_view_if_needed()
                        shot(page, f'window-{label}-expanded')
                        style = toggle.evaluate("el => { const s = getComputedStyle(el); const r = el.getBoundingClientRect(); return {display: s.display, border: s.borderTopWidth, background: s.backgroundColor, height: r.height}; }")
                        check(f'window-{label}-toggle-styled', style['display'] == 'grid' and style['border'] == '0px' and style['height'] >= 44, style)
                        section.locator('.pas-rt-rail-item').first.click()
                        page.wait_for_timeout(600)
                        shot(page, f'window-{label}-open')
                        layout(page, f'window-{label}-open')
                        page.context.close()

            if args.only in (None, 'operate'):
                for width, label in widths:
                    if 'create' in scenes:
                        page = open_create(width)
                        switch = page.get_by_test_id('card-close-when').get_by_role('switch')
                        switch.focus()
                        page.keyboard.press('Space')
                        check(f'create-{label}-space-toggles', switch.get_attribute('aria-checked') == 'true', switch.get_attribute('aria-checked'))
                        check(f'create-{label}-focus-stays', switch.evaluate('el => el === document.activeElement'), page.evaluate(FOCUS))
                        order = []
                        page.keyboard.press('Shift+Tab')
                        order.append(page.evaluate(FOCUS))
                        page.keyboard.press('Tab')
                        page.keyboard.press('Tab')
                        order.append(page.evaluate(FOCUS))
                        results[f'create-{label}-tab-around-switch'] = order
                        page.set_viewport_size({'width': 360 if width == 1440 else 1440, 'height': 900})
                        page.wait_for_timeout(300)
                        check(f'create-{label}-resize-keeps-on', switch.get_attribute('aria-checked') == 'true', switch.get_attribute('aria-checked'))
                        page.set_viewport_size({'width': width, 'height': 900})
                        switch.focus()
                        page.keyboard.press('Escape')
                        page.wait_for_timeout(500)
                        check(f'create-{label}-escape-closes', page.get_by_test_id('card-close-when').count() == 0, page.get_by_test_id('card-close-when').count())
                        results[f'create-{label}-focus-after-escape'] = page.evaluate(FOCUS)
                        page.context.close()
                    if 'deck' in scenes:
                        page = open_page('?sample=machine-close&state=normal', width)
                        toggle = page.locator(fold)
                        toggle.wait_for()
                        toggle.focus()
                        page.keyboard.press('Enter')
                        page.wait_for_timeout(400)
                        check(f'deck-{label}-enter-expands', toggle.get_attribute('aria-expanded') == 'true', toggle.get_attribute('aria-expanded'))
                        check(f'deck-{label}-focus-stays', toggle.evaluate('el => el === document.activeElement'), page.evaluate(FOCUS))
                        tabs = []
                        for _ in range(3):
                            page.keyboard.press('Tab')
                            tabs.append(page.evaluate(FOCUS))
                        results[f'deck-{label}-tab-after-fold'] = tabs
                        row = page.locator('.pas-machine-closed-row .pas-report-expand').first
                        row.focus()
                        page.keyboard.press('Enter')
                        page.wait_for_timeout(600)
                        results[f'deck-{label}-focus-after-row'] = page.evaluate(FOCUS)
                        check(f'deck-{label}-focus-after-row-kept', page.evaluate(FOCUS)['tag'] != 'body', page.evaluate(FOCUS))
                        page.set_viewport_size({'width': 360 if width == 1440 else 1440, 'height': 900})
                        page.wait_for_timeout(500)
                        layout(page, f'deck-resize-from-{label}')
                        check(f'deck-resize-from-{label}-keeps-open', toggle.get_attribute('aria-expanded') == 'true', toggle.get_attribute('aria-expanded'))
                        shot(page, f'deck-resize-from-{label}')
                        page.context.close()
                    if 'items' in scenes:
                        page = open_page('?sample=machine-close&scene=items&state=mixed', width, 1200)
                        chip = page.locator('.v3-card-check-item-row[data-item-id="4"] button[data-slot="status-chip"]')
                        chip.focus()
                        page.keyboard.press('Enter')
                        check(f'chip-{label}-enter-expands', chip.get_attribute('aria-expanded') == 'true', chip.get_attribute('aria-expanded'))
                        check(f'chip-{label}-focus-stays', chip.evaluate('el => el === document.activeElement'), page.evaluate(FOCUS))
                        page.keyboard.press('Tab')
                        results[f'chip-{label}-tab-next'] = page.evaluate(FOCUS)
                        page.keyboard.press('Shift+Tab')
                        page.keyboard.press('Space')
                        check(f'chip-{label}-space-collapses', chip.get_attribute('aria-expanded') == 'false', chip.get_attribute('aria-expanded'))
                        page.context.close()
                if 'deck' in scenes:
                    page = open_page('?sample=machine-close&scene=error', 1440)
                    page.locator(fold).click()
                    page.locator('.pas-machine-closed-row .pas-report-expand').first.click()
                    page.wait_for_timeout(1500)
                    shot(page, 'deck-row-load-error')
                    results['deck-row-load-error-text'] = page.locator('[data-testid=pas-machine-closed]').inner_text()
                    page.context.close()
                if 'window' in scenes:
                    page = open_page('?sample=machine-close&scene=window', 1440)
                    section = page.get_by_test_id('pas-rt-machine-closed')
                    toggle = section.locator('.v3-folded-toggle')
                    toggle.wait_for()
                    page.wait_for_function("() => document.activeElement?.closest('[role=dialog]')")
                    page.wait_for_timeout(600)
                    results['window-focus-on-open'] = page.evaluate(FOCUS)
                    toggle.focus()
                    page.keyboard.press('Enter')
                    check('window-enter-expands', toggle.get_attribute('aria-expanded') == 'true', toggle.get_attribute('aria-expanded'))
                    check('window-focus-stays', toggle.evaluate('el => el === document.activeElement'), page.evaluate(FOCUS))
                    page.keyboard.press('Tab')
                    results['window-tab-after-fold'] = page.evaluate(FOCUS)
                    page.keyboard.press('Enter')
                    page.wait_for_timeout(500)
                    results['window-focus-after-row'] = page.evaluate(FOCUS)
                    check('window-row-current', section.locator('.pas-rt-rail-item').first.get_attribute('aria-current') == 'true', section.locator('.pas-rt-rail-item').first.get_attribute('aria-current'))
                    page.set_viewport_size({'width': 360, 'height': 800})
                    page.wait_for_timeout(500)
                    layout(page, 'window-resize-360')
                    shot(page, 'window-resize-360')
                    page.set_viewport_size({'width': 1440, 'height': 900})
                    page.wait_for_timeout(500)
                    page.keyboard.press('Escape')
                    page.get_by_role('dialog').wait_for(state='detached', timeout=20000)
                    page.wait_for_timeout(300)
                    check('window-escape-closes', page.get_by_role('dialog').count() == 0, page.get_by_role('dialog').count())
                    results['window-focus-after-escape'] = page.evaluate(FOCUS)
                    page.context.close()
            browser.close()
            check('page-errors', not page_errors, page_errors[:5])
    finally:
        if server:
            server.terminate()
            server.wait(timeout=30)
    (args.output / f'report-{args.only or "all"}-{args.scenes.replace(",", "-")}-{args.widths.replace(",", "-")}.json').write_text(json.dumps({'problems': problems, 'results': results}, ensure_ascii=False, indent=2))
    print(json.dumps({'problems': problems, 'checks': len(results)}, ensure_ascii=False, indent=2))
    return 1 if problems else 0


if __name__ == '__main__':
    sys.exit(main())
