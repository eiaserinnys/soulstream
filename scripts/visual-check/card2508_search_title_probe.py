#!/usr/bin/env python3
from __future__ import annotations

import atexit
import json
import sys
from pathlib import Path

from playwright.sync_api import expect

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'soul-app/scripts/visual-check'))
from ipad_parity_sessions import SEARCH_TITLE, open_title_results
from parity_harness import BundleServer, PREFIX

HEIGHTS = {360: 844, 390: 844, 834: 1210, 1210: 834}
BASELINE_HEIGHTS = {360: (44, 70), 390: (44, 70), 834: (48, 82), 1210: (48, 82)}
LONG_TITLE = '검색 결과에서 한 줄 말줄임으로 표시해야 하는 아주 길고 자세한 세션 제목입니다'
EXCERPTS = (
    '검색어 sample이 들어간 긴 발췌입니다. 제목이 충분한 공간을 차지하는지 확인하기 위한 대화 내용입니다.',
    '검색어 sample이 들어간 다른 세션의 발췌입니다.',
)


def open_search(page, ctx):
    width = ctx['width']
    frame = 'phone' if width < 600 else 'ipad-portrait' if width < 1000 else 'ipad-landscape'
    page.set_viewport_size({'width': width, 'height': HEIGHTS[width]})
    page.context.add_cookies([{'name': 'review', 'value': 'fixture', 'url': ctx['base_url']}])
    unexpected = []
    page.on('console', lambda message: unexpected.append(message.text)
            if message.type == 'error' and message.text != '[GlassSurface] Nested GlassSurface role is not allowed: glassSoft' else None)
    page.on('pageerror', lambda error: unexpected.append(str(error)))
    page.unexpected_errors = unexpected
    page.route('https://public-fixture.invalid/api/agents/*/portrait',
               lambda route: route.fulfill(path=str(ROOT / 'soul-app/assets/icon.png'), content_type='image/png'))
    page.goto(f"{ctx['base_url']}{PREFIX}index.html?{SEARCH_TITLE}&theme={ctx['theme']}", wait_until='load')
    page.wait_for_timeout(2500)
    open_title_results(page, frame, width)
    expect(page.get_by_test_id('search-session-projection-result')).to_have_count(2)
    expect(page.get_by_test_id('search-message-result')).to_have_count(1)
    expect(page.get_by_test_id('search-navigation-result')).to_have_count(1)


def metrics(page):
    return page.evaluate("""() => {
      const read = el => {
        const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
        const range = document.createRange(); range.selectNodeContents(el);
        return { text: el.textContent, width: rect.width, height: rect.height,
          left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
          lineHeight: style.lineHeight, clamp: style.webkitLineClamp, textWidth: range.getBoundingClientRect().width,
          overflow: style.textOverflow, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth,
          scrollHeight: el.scrollHeight, clientHeight: el.clientHeight,
          rects: [...range.getClientRects()].map(r => ({top: r.top, bottom: r.bottom})) };
      };
      const projections = [...document.querySelectorAll('[data-testid="search-session-projection-result"]')];
      const text = (row, value) => [...row.querySelectorAll('*')].find(el => el.children.length === 0 && el.textContent === value);
      const titles = [text(projections[0], '제목 없음'), text(projections[1], '%s')];
      const excerpts = [text(projections[0], '%s'), text(projections[1], '%s')];
      const badges = projections.map(row => text(row, '세션'));
      return { titles: titles.map(read), excerpts: excerpts.map(read), badges: badges.map(read), projections: projections.map(read),
        folder: read(document.querySelector('[data-testid="search-navigation-result"]')),
        message: read(document.querySelector('[data-testid="search-message-result"]')) };
    }""" % (LONG_TITLE, *EXCERPTS))


def note(ctx, **values):
    folder = ctx['out'] / 'observations'
    folder.mkdir(parents=True, exist_ok=True)
    (folder / f"{ctx['name']}-{ctx['width']}-{ctx['theme']}.json").write_text(
        json.dumps(values, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


def assert_layout(page, width):
    values = metrics(page)
    for title, excerpt, badge, row in zip(values['titles'], values['excerpts'], values['badges'], values['projections']):
        assert abs(excerpt['left'] - title['left']) <= 1, f"제목 {title['left']}px, 발췌 {excerpt['left']}px, 차이 {abs(excerpt['left'] - title['left'])}px"
        assert abs(title['height'] - float(title['lineHeight'].removesuffix('px'))) <= 1, title
        assert title['overflow'] == 'ellipsis' and title['width'] >= values['titles'][0]['textWidth'], title
        assert excerpt['clamp'] == '2' and excerpt['overflow'] == 'ellipsis' and excerpt['height'] <= 2 * float(excerpt['lineHeight'].removesuffix('px')), excerpt
        assert row['height'] == (96 if width < 600 else 104), row
        assert excerpt['top'] - title['bottom'] == (11 if width < 600 else 13), (title, excerpt)
        assert row['bottom'] - excerpt['bottom'] == (8 if width < 600 else 12), (row, excerpt)
        assert badge['width'] == 64 and row['left'] >= 0 and row['right'] <= width, (badge, row)
    assert values['titles'][1]['scrollWidth'] > values['titles'][1]['clientWidth'], values['titles'][1]
    assert values['excerpts'][0]['scrollHeight'] > values['excerpts'][0]['clientHeight'], values['excerpts'][0]
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    assert not page.unexpected_errors, page.unexpected_errors
    return values


def layout(page, ctx):
    open_search(page, ctx)
    values = assert_layout(page, ctx['width'])
    folder, message = BASELINE_HEIGHTS[ctx['width']]
    assert values['folder']['height'] == folder and values['message']['height'] == message, values
    note(ctx, metrics=values, baselineHeights={'folder': folder, 'message': message})


def op14_focus(page, ctx):
    open_search(page, ctx)
    row = page.get_by_test_id('search-session-projection-result').first
    row.focus()
    expect(row).to_be_focused()
    row.click()
    page.wait_for_timeout(1000)
    focus = page.evaluate("""() => ({label: document.activeElement.getAttribute('aria-label'),
      body: document.activeElement === document.body})""")
    assert not focus['body'] and focus['label'] in ('세션 파일', '세션 패널 닫기'), focus
    assert not page.unexpected_errors, page.unexpected_errors
    note(ctx, selected='제목 없음', afterClick=focus)


def op15_tab(page, ctx):
    open_search(page, ctx)
    field = page.get_by_test_id('session-search-input').filter(visible=True).first
    field.focus()
    page.keyboard.press('Tab')
    focus = page.evaluate("document.activeElement.getAttribute('aria-label')")
    assert focus in ('검색 필터', '검색어 지우기'), focus
    assert not page.unexpected_errors, page.unexpected_errors
    note(ctx, fromField='세션 및 대화 검색', tabTo=focus, escape='결과 행에는 닫을 팝업이 없음')


def op16_narrow(page, ctx):
    open_search(page, ctx)
    note(ctx, metrics=assert_layout(page, ctx['width']))


def op18_resize(page, ctx):
    open_search(page, ctx)
    seen = []
    for width in (1210, 834):
        page.set_viewport_size({'width': width, 'height': HEIGHTS[width]})
        page.wait_for_timeout(1000)
        field = page.get_by_test_id('session-search-input').filter(visible=True).first
        expect(field).to_have_value('sample')
        expect(page.get_by_test_id('search-session-projection-result')).to_have_count(2)
        values = assert_layout(page, width)
        seen.append({'width': width, 'titleWidths': [title['width'] for title in values['titles']]})
    note(ctx, resized=seen, query='sample')


def scenario(probe):
    server = BundleServer(ROOT / 'unified-dashboard/dist/assets/ios-components')
    server.__enter__()
    atexit.register(server.__exit__, None, None, None)
    probe.base_url = server.base
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce', service_workers='block')
    outside = tuple({'rule': rule,
                     'selector': ':not([data-testid="search-session-projection-result"]):not([data-testid="search-session-projection-result"] *):not([data-testid="search-message-result"]):not([data-testid="search-message-result"] *):not([data-testid="search-navigation-result"]):not([data-testid="search-navigation-result"] *)',
                     'why': '대상 밖 기존 결함: 검색 결과 목록 뒤에 있는 앱 셸 화면'}
                    for rule in ('contrast', 'overlap', 'clipped-text', 'h-overflow'))
    outside += ({'rule': 'console-error', 'selector': 'console',
                 'why': '대상 밖 기존 결함: 아이패드 보드의 중첩 glassSoft 경고; 다른 콘솔 오류는 별도 단언'},)
    probe.state('layout', layout, widths=[360, 390, 834, 1210], themes=['light', 'dark'], allow=outside)
    probe.state('op14-focus', op14_focus, widths=[834], themes=['light'], allow=outside)
    probe.state('op15-tab', op15_tab, widths=[390, 834], themes=['light'], allow=outside)
    probe.state('op16-narrow', op16_narrow, widths=[360], themes=['light'], allow=outside)
    probe.state('op18-resize', op18_resize, widths=[834], themes=['light'], allow=outside)
