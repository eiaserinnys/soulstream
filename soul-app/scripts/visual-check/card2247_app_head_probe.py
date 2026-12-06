from pathlib import Path
import sys
from urllib.parse import quote

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2163_app_probe import ROOT, WIDTHS, THEMES, portrait, resize
from card2122_desk_probe import STATUS, PHONE_BACKGROUND, focus, tab_escape, list_error, open_scene
from ipad_parity import go_feed

HEIGHTS = {390: 844, 834: 1210, 1210: 834}
TITLES = {'short': '검수 제목', 'korean': '긴 제목을 안전하게 표시하는 화면 검수 '.join(['예시'] * 25), 'english': 'LongUnbrokenExample' * 12}
INACTIVE_ROUTES = tuple({'rule': rule, 'selector': '[aria-hidden="true"] *',
                         'why': '대상 밖 기존 결함: 네이티브 스택 뒤에 남은 비활성 화면이 감사에 잡힌다.'}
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
        assert style['overflow'] == 'hidden' and style['ellipsis'] == 'ellipsis', style
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1')


def card(page, ctx, case):
    title = TITLES[case]
    open_review(page, ctx, f'section=cardDesk&safeArea=fixture&scene=running&headerTitle={quote(title)}')
    check_header(page, ctx, 'card-detail-header', 'card-detail-title', case != 'short')


def entry(page, ctx, area, case):
    title = TITLES[case]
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
        page.get_by_text(title, exact=True).filter(visible=True).first.click()
        page.wait_for_timeout(1200)
        header_id = 'task-workspace-phone-header' if frame == 'phone' else ('tablet-main-header' if ctx['width'] == 1210 else 'task-workspace-tablet-header')
        title_id = 'task-workspace-phone-title' if frame == 'phone' else 'task-workspace-tablet-title-text'
        check_header(page, ctx, header_id, title_id, case != 'short')


def overlay(page, ctx):
    open_review(page, ctx, 'section=tabletPanes&overlay=session&safeArea=fixture')
    check_header(page, ctx, 'workspace-read-header', 'workspace-read-title')


def duo_empty(page, ctx):
    open_review(page, ctx, 'section=iphoneDuo&sample=main-layout&frame=outer-portrait&tab=FolderTab&view=folder-workspace')
    header = page.get_by_test_id('task-workspace-phone-header').filter(visible=True).first
    expect(header.get_by_test_id('task-workspace-phone-title')).to_be_visible()
    expect(header.get_by_test_id('panel-header-controls')).to_have_count(0)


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
        probe.state(f'card-{case}', lambda page, ctx, case=case: card(page, ctx, case), widths=WIDTHS, themes=THEMES, allow=STATUS)
        for area in ('chat', 'folder'):
            probe.state(f'{area}-{case}', lambda page, ctx, area=area, case=case: entry(page, ctx, area, case), widths=WIDTHS, themes=THEMES, allow=INACTIVE_ROUTES)
    probe.state('overlay', overlay, widths=[834, 1210], themes=THEMES)
    probe.state('duo-empty', duo_empty, widths=[834], themes=THEMES)
    probe.state('op14-focus', focus, widths=[390], themes=THEMES, allow=PHONE_BACKGROUND + STATUS)
    probe.state('op15-tab-escape', tab_escape, widths=[390], themes=THEMES, allow=PHONE_BACKGROUND + STATUS)
    probe.state('op16-overflow', lambda page, ctx: card(page, ctx, 'english'), widths=WIDTHS, themes=THEMES, allow=STATUS)
    probe.state('op17-error', list_error, widths=[390], themes=THEMES)
    probe.state('op18-resize', resize, widths=[1210], themes=THEMES, allow=PHONE_BACKGROUND + STATUS)
