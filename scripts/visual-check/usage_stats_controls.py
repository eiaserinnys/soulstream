#!/usr/bin/env python3
"""Capture and measure session statistics controls in the component review bundle."""
import argparse
import functools
import http.server
import json
import threading
from pathlib import Path
from urllib.parse import urlencode

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
DIST = ROOT / 'unified-dashboard/dist'
WIDTHS = (320, 360, 390, 430, 820, 1180)


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        pass


MEASURE = r'''() => {
  const q = id => document.querySelector(`[data-testid="${id}"]`);
  const box = el => { const r = el.getBoundingClientRect(); return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width}; };
  const ids = ['usage-stats-view-measure-row', 'settings-segment-usage-stats-view-track',
    'settings-segment-usage-stats-measure-track', 'settings-segment-usage-stats-cache-read-track',
    'usage-stats-filters', 'usage-stats-model-chart-chart'];
  const els = ids.map(q);
  if (els.some(el => !el)) return {missing:ids.filter((_, i) => !els[i])};
  const labels = ['view-model','view-project','measure-tokens','measure-cost','cache-read-exclude','cache-read-include'].map(id => {
    const el = q(`settings-segment-usage-stats-${id}-label`);
    if (!el) return {id, missing:true};
    const range = document.createRange(); range.selectNodeContents(el);
    const glyph = range.getBoundingClientRect(), parent = el.getBoundingClientRect();
    return {id, lines:range.getClientRects().length, clipped:el.scrollWidth > el.clientWidth + 1 || glyph.left < parent.left - 1 || glyph.right > parent.right + 1};
  });
  return {row:box(els[0]), view:box(els[1]), measure:box(els[2]), cache:box(els[3]), filters:box(els[4]), chart:box(els[5]), labels,
    overflow:document.documentElement.scrollWidth > document.documentElement.clientWidth + 1};
}'''


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', type=Path, default=ROOT / '.local/shots')
    parser.add_argument('--dist', type=Path, default=DIST)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    handler = functools.partial(Handler, directory=str(args.dist))
    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f'http://127.0.0.1:{server.server_port}/assets/ios-components/index.html'
    results = []
    try:
        with sync_playwright() as p:
            shells = sorted(Path.home().glob('.cache/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell'))
            browser = p.chromium.launch(executable_path=str(shells[-1])) if shells else p.chromium.launch()
            for width in WIDTHS:
                for theme in ('light', 'dark'):
                    page = browser.new_page(viewport={'width':width, 'height':900}, reduced_motion='reduce')
                    def route_request(route):
                        if route.request.url.endswith('/api/auth/status'):
                            route.fulfill(json={'authenticated': True})
                        elif route.request.url.startswith(base.split('/assets/')[0]) or route.request.url.startswith(('data:', 'blob:')):
                            route.continue_()
                        else:
                            route.abort()
                    page.route('**/*', route_request)
                    try:
                        page.clock.set_fixed_time('2026-10-18T12:00:00+09:00')
                        query = urlencode({'section':'nativeSettings','entry':'modal','theme':theme,'state':'ready','usageStats':'fixture'})
                        page.goto(f'{base}?{query}', wait_until='domcontentloaded', timeout=30000)
                        page.get_by_test_id('settings-category-usage-stats').click(timeout=15000)
                        page.get_by_test_id('usage-stats-view-measure-row').wait_for(timeout=15000)
                        page.get_by_test_id('usage-stats-total-tokens').wait_for(timeout=15000)
                        page.evaluate('document.fonts.ready')
                        page.get_by_test_id('usage-stats-view-measure-row').scroll_into_view_if_needed()
                        m = page.evaluate(MEASURE)
                        errors = []
                        if 'missing' in m:
                            errors.append(f"missing {m['missing']}")
                        else:
                            row, view, measure, cache, filters, chart = (m[key] for key in ('row','view','measure','cache','filters','chart'))
                            same = abs(view['top'] - measure['top']) <= 1
                            lines = [(view, cache)] if same else [(view, view), (measure, cache)]
                            for left, right in lines:
                                if abs(left['left'] - row['left']) > 1 or abs(right['right'] - row['right']) > 1:
                                    errors.append('line does not fill control width')
                            if abs(measure['top'] - cache['top']) > 1 or cache['left'] - measure['right'] > 16:
                                errors.append('measure and cache are not adjacent')
                            if same and (measure['left'] - view['right'] > 16): errors.append('view gap exceeds 16px')
                            if not (view['top'] <= measure['top'] and measure['bottom'] <= filters['top'] + 1 and filters['bottom'] <= chart['top'] + 1):
                                errors.append('control order')
                            if m['overflow'] or any(label.get('missing') or label.get('lines') != 1 or label.get('clipped') for label in m['labels']):
                                errors.append('overflow or wrapped/clipped label')
                        page.screenshot(path=str(args.output / f'app-{width}-{theme}-model.png'), full_page=True, animations='disabled')
                        if width == 390 and theme == 'light':
                            page.get_by_role('button', name='프로젝트별', exact=True).click()
                            page.screenshot(path=str(args.output / 'app-390-light-project.png'), full_page=True, animations='disabled')
                            page.get_by_role('button', name='모델별', exact=True).click()
                            page.get_by_label('모델: 모든 모델', exact=True).click()
                            page.get_by_label('Claude', exact=True).click()
                            page.get_by_test_id('usage-stats-model-row-claude-fixture-model-11-track').wait_for(timeout=15000)
                            colors = page.evaluate('''() => Array.from({length:11}, (_, i) => {
                              const track = document.querySelector(`[data-testid="usage-stats-model-row-claude-fixture-model-${i + 1}-track"]`);
                              return track && getComputedStyle(track.firstElementChild).backgroundColor;
                            })''')
                            if len(set(colors)) != 11 or None in colors:
                                errors.append('eleven model colors are not distinct')
                            page.screenshot(path=str(args.output / 'app-390-light-model-colors.png'), full_page=True, animations='disabled')
                        results.append({'width':width,'theme':theme,'measurement':m,'errors':errors})
                    except Exception as error:
                        results.append({'width':width,'theme':theme,'errors':[str(error)]})
                    finally:
                        page.close()
                    print(json.dumps({'width':width, 'theme':theme, 'errors':results[-1]['errors']}, ensure_ascii=False), flush=True)
            browser.close()
    finally:
        server.shutdown()
    (args.output / 'measurements.json').write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding='utf-8')
    return int(any(result['errors'] for result in results))


if __name__ == '__main__':
    raise SystemExit(main())
