from pathlib import Path
import json
import sys
from urllib.parse import quote

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2163_app_probe import ROOT, WIDTHS, THEMES, portrait, resize
from card2122_desk_probe import STATUS, focus, tab_escape, list_error, open_scene
from ipad_parity import go_feed

HEIGHTS = {390: 844, 834: 1210, 1210: 834}
TITLES = {'short': '검수 제목', 'korean': '긴 제목을 안전하게 표시하는 화면 검수 '.join(['예시'] * 25), 'english': 'LongUnbrokenExample' * 12}
BASELINE = json.loads((Path(__file__).with_name('card2247_app_head_baseline.json')).read_text(encoding='utf-8'))
EXISTING = tuple({'rule': rule, 'selector': f'[data-card2247-existing-{rule}="true"]',
                  'why': '대상 밖 기존 결함: 같은 폭과 테마의 기준 번들에서 같은 요소와 감사 항목을 확인했다.'}
                 for rule in ('overlap', 'contrast'))


def open_review(page, ctx, query):
    page.set_viewport_size({'width': ctx['width'], 'height': HEIGHTS[ctx['width']]})
    open_scene(page, ctx, query)


def check_header(page, ctx, header_id, title_id, long_title=False):
    header = page.get_by_test_id(header_id).filter(visible=True).first
    title = header.get_by_test_id(title_id)
    row = header.get_by_test_id('panel-header-controls')
    title_row = header.get_by_test_id('panel-header-title')
    expect(title).to_be_visible()
    h, t, tr = header.bounding_box(), title.bounding_box(), title_row.bounding_box()
    assert h and t and tr
    if row.count():
        r = row.bounding_box()
        assert tr['y'] >= r['y'] + r['height'] - 1, (header_id, r, tr)
        for button in row.get_by_role('button').all():
            b = button.bounding_box()
            if not b:
                continue
            assert b['width'] >= 44 and b['height'] >= 44, (header_id, b)
            assert b['x'] >= h['x'] - 1 and b['x'] + b['width'] <= h['x'] + h['width'] + 1, (header_id, h, b)
    padding = header.evaluate('el => [parseFloat(getComputedStyle(el).paddingLeft), parseFloat(getComputedStyle(el).paddingRight)]')
    assert abs(tr['width'] - (h['width'] - sum(padding))) <= 2, (header_id, h, tr, padding)
    assert t['x'] >= tr['x'] - 1 and t['x'] + t['width'] <= tr['x'] + tr['width'] + 1
    style = title.evaluate("el => { const s = getComputedStyle(el); return {clamp:s.webkitLineClamp, line:parseFloat(s.lineHeight), overflow:s.overflow, ellipsis:s.textOverflow}; }")
    assert style['clamp'] == '3' and t['height'] <= style['line'] * 3 + 1, (header_id, t, style)
    if long_title:
        assert style['overflow'] in ('hidden', 'clip') and style['ellipsis'] == 'ellipsis', style
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1')


def mark_baseline(page, ctx, area):
    entries = BASELINE.get(f"{area}-{ctx['width']}-{ctx['theme']}", [])
    page.evaluate("""entries => {
      const stable = value => value.replace(/\\d+일 전/g, '#일 전');
      const candidates = [...document.querySelectorAll('*')].map(el => {
        const test = el.closest('[data-testid]')?.getAttribute('data-testid') || '';
        const label = el.closest('[aria-label]')?.getAttribute('aria-label') || '';
        const text = (el.textContent || '').trim().slice(0, 100);
        const hidden = !!el.closest('[aria-hidden="true"]');
        return {el, test, label, text, hidden};
      });
      for (const [rule, tag, expectedText, expectedTest, expectedLabel, expectedHidden] of entries) {
        const matches = candidates.filter(({el, test, label, text, hidden}) => {
          const movedChatButton = (expectedTest === 'tablet-chat-header' || !expectedTest) && test === 'panel-header-controls'
            && (label === '세션 파일' || label === '세션 메뉴');
          return el.tagName === tag && stable(text) === stable(expectedText) && stable(label) === stable(expectedLabel)
            && hidden === expectedHidden && (test === expectedTest || movedChatButton) && (test || label);
        });
        if (matches.length === 1) matches[0].el.setAttribute(`data-card2247-existing-${rule}`, 'true');
      }
    }""", entries)


def card(page, ctx, case):
    title = TITLES[case]
    open_review(page, ctx, f'section=cardDesk&safeArea=fixture&scene=running&headerTitle={quote(title)}')
    check_header(page, ctx, 'card-detail-header', 'card-detail-title', case != 'short')


def entry(page, ctx, area, case):
    title = '공개 예시 세션 10' if area == 'chat' and case == 'short' else TITLES[case]
    key = 'sessionTitle' if area == 'chat' else 'folderTitle'
    open_review(page, ctx, f'section=entryShell&safeArea=fixture&{key}={quote(title)}')
    frame = 'phone' if ctx['width'] == 390 else 'ipad'
    if area == 'chat':
        go_feed(page, frame)
        page.get_by_text(title, exact=True).filter(visible=True).first.click()
        page.wait_for_timeout(1500)
        check_header(page, ctx, 'phone-chat-header' if frame == 'phone' else 'tablet-chat-header', 'phone-chat-title' if frame == 'phone' else 'tablet-chat-title', case != 'short')
    else:
        if frame == 'phone':
            page.get_by_test_id('phone-tab-FolderTab').click()
            page.get_by_text('전체 폴더', exact=True).filter(visible=True).first.click()
        else:
            from parity_harness import ensure_sidebar
            ensure_sidebar(page, ctx['width'])
        scope = page if frame == 'phone' else page.get_by_test_id('sidebar-main-list').filter(visible=True).last
        scope.get_by_text(title, exact=True).filter(visible=True).first.click()
        page.wait_for_timeout(1200)
        header_id = 'task-workspace-phone-header' if frame == 'phone' else ('tablet-main-header' if ctx['width'] == 1210 else 'task-workspace-tablet-header')
        title_id = 'task-workspace-phone-title' if frame == 'phone' else 'task-workspace-tablet-title-text'
        check_header(page, ctx, header_id, title_id, case != 'short')
    mark_baseline(page, ctx, area)


def overlay(page, ctx):
    sample = 'empty' if ctx['width'] == 834 else 'session'
    open_review(page, ctx, f'section=tabletPanes&overlay={sample}&safeArea=fixture')
    check_header(page, ctx, 'workspace-read-header', 'workspace-read-title')
    mark_baseline(page, ctx, 'overlay')


def duo_empty(page, ctx):
    open_review(page, ctx, 'section=iphoneDuo&sample=main-layout&frame=outer-portrait&tab=FolderTab&view=folder-workspace')
    header = page.get_by_test_id('task-workspace-phone-header').filter(visible=True).first
    expect(header.get_by_test_id('task-workspace-phone-title')).to_be_visible()
    expect(header.get_by_test_id('panel-header-controls')).to_have_count(0)
    metrics = header.evaluate("""el => { const s = getComputedStyle(el), title = el.querySelector('[data-testid="panel-header-title"]');
      const box = el.getBoundingClientRect(), t = title.getBoundingClientRect();
      return { top: t.top - box.top, bottom: box.bottom - t.bottom, paddingTop: parseFloat(s.paddingTop),
        paddingBottom: parseFloat(s.paddingBottom), height: box.height, minHeight: parseFloat(s.minHeight), titleHeight: t.height }; }""")
    assert abs(metrics['top'] - metrics['paddingTop']) <= 1, metrics
    assert metrics['height'] <= max(metrics['minHeight'], metrics['titleHeight'] + metrics['paddingTop'] + metrics['paddingBottom']) + 1, metrics


def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')
    def setup(context, ctx):
        context.add_cookies([{'name': 'review', 'value': 'fixture', 'url': ctx['base_url']}])
        context.route('**/api/auth/status', lambda route: route.fulfill(json={'authenticated': True}))
        context.route('https://public-fixture.invalid/api/agents/*/portrait', portrait)
        context.route('https://example.com/**', lambda route: route.fulfill(status=204))
    probe.before_page(setup)
    for case in TITLES:
        probe.state(f'card-{case}', lambda page, ctx, case=case: card(page, ctx, case), widths=WIDTHS, themes=THEMES, allow=STATUS[:1])
        for area in ('chat', 'folder'):
            probe.state(f'{area}-{case}', lambda page, ctx, area=area, case=case: entry(page, ctx, area, case), widths=WIDTHS, themes=THEMES, allow=EXISTING)
    probe.state('overlay', overlay, widths=[834, 1210], themes=THEMES, allow=EXISTING)
    probe.state('duo-empty', duo_empty, widths=[834], themes=THEMES)
    probe.state('op14-focus', focus, widths=[390], themes=THEMES)
    probe.state('op15-tab-escape', tab_escape, widths=[390], themes=THEMES)
    probe.state('op16-overflow', lambda page, ctx: card(page, ctx, 'english'), widths=WIDTHS, themes=THEMES, allow=STATUS[:1])
    probe.state('op17-error', list_error, widths=[390], themes=THEMES)
    probe.state('op18-resize', resize, widths=[1210], themes=THEMES, allow=(
        {'rule': 'contrast', 'selector': '[data-testid="settings-segment-card-detail-items-count"]',
         'why': '대상 밖 기존 결함: 기준 번들의 같은 카드 확인 항목 배지에서 재현했다.'},))
