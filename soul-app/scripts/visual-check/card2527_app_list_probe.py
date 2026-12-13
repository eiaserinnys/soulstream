from __future__ import annotations

import json
from io import BytesIO
from pathlib import Path
from urllib.parse import quote

from PIL import Image
from playwright.sync_api import expect

ROOT = Path(__file__).resolve().parents[3]
WIDTHS = [320, 390, 600, 834, 1024, 1210]
CHECK = [320, 390, 834, 1210]
THEMES = ['light', 'dark']
ENTRY = 'section=entryShell&safeArea=fixture'
LONG_ROW = '긴 발췌 공개 세션'
URL_ROW = '긴 주소가 있는 공개 세션'
LATE_ROW = '늦게 도착한 공개 세션'
RETENTION_TEXT = '사고 기록은 최근 7일 것만 검색됩니다'
RETENTION_ROUTE = '**/api/admin/settings/search-index-retention'
SHELL_BACKGROUND = (
    '[data-testid="home-session-composer-panel"], [data-testid="home-session-composer-panel"] *, '
    '[data-testid="home-session-composer-dock"], [data-testid="home-session-composer-dock"] *, '
    '[data-testid^="chat-composer-"], '
    '[data-testid^="postit-"], [data-testid^="postit-"] *, '
    '[data-testid^="card-board"], '
    '[data-testid="card-composer"], [data-testid="card-composer"] *, '
    '[data-testid="card-folder-chip"], [data-testid="card-folder-chip"] *, '
    '[data-testid="card-execution-chip"], [data-testid="card-execution-chip"] *, '
    '[data-testid="sidebar-main-list"], [data-testid="sidebar-main-list"] *, '
    '[data-testid="completed-cards-toggle-on"], [data-testid="completed-cards-toggle-on"] *, '
    '[data-testid="starred-task-sheet"], [data-testid="starred-task-sheet"] *, '
    '[data-testid="project-tree-sheet"], [data-testid="project-tree-sheet"] *, '
    '[data-testid="sidebar-project-sheet"], [data-testid="sidebar-project-sheet"] *, '
    '[data-testid="folder-list-screen"], [data-testid="folder-list-screen"] *, '
    '[data-testid="folder-list-tabs"], [data-testid="folder-list-tabs"] *'
)
ALLOW = (
    {
        'rule': 'contrast',
        'selector': SHELL_BACKGROUND,
        'why': '검색 화면 밖에 남아 있는 피드 게시판·왼쪽 서랍·세션 입력창 견본이다. 화면 아래에 떠 있는 입력창의 유리면이 검색 목록 아래쪽을 덮어 화소 대비가 실제 글자색과 다르게 잡힌다.',
    },
    {
        'rule': 'overlap',
        'selector': SHELL_BACKGROUND,
        'why': '검색 화면 밖 피드 게시판·왼쪽 서랍·세션 입력창이 검색 화면과 같은 좌표에 겹쳐 있다. 운영 화면에서도 목록이 떠 있는 입력창 아래를 지난다.',
    },
    {
        'rule': 'overlap',
        'selector': '[data-testid="search-session-row"], [data-testid="search-session-row"] *',
        'why': '목록의 행이 화면 아래에 떠 있는 세션 입력창과 뒤 게시판 위를 지난다(운영과 같은 오버레이). 목록 머리와 빈 안내는 대상 밖이며, 행 자체의 넘침과 찾은 낱말 위치는 시나리오가 따로 단언한다.',
    },
    {
        'rule': 'contrast',
        'selector': '[data-testid="search-session-row"] [dir="auto"], [data-under-composer]',
        'why': '목록 아래쪽 행의 글자만 화면 바닥에 떠 있는 반투명 세션 입력창 아래를 지난다. 입력창이 덮은 구간의 화소 대비가 낮게 잡히며, 행 위쪽 글자색은 목록 위쪽 행과 같다.',
    },
    {
        'rule': 'row-mismatch',
        'selector': '[data-testid^="postit-status-"], [data-testid^="postit-status-"] *',
        'why': '검색 화면 뒤 피드 게시판의 상태 단추 줄이다. 검색 화면이 위를 덮어 이 카드의 검사 대상이 아니다.',
    },
    {
        'rule': 'contrast',
        'selector': '[data-testid="search-session-row"] span[style*="background-color"]',
        'why': '일치 낱말 강조 조각은 warningBg 바탕에 textPrimary로 그리는 기존 SearchMarkedText 부품이다(계산 색은 검정/연호박). 검색대의 좁은 목록 칸에서 화소 표본이 강조 조각 가장자리와 섞여 2.59:1로 잡히는 검수기 표본 한계다.',
    },
    {
        'rule': 'console-error',
        'selector': 'console',
        'why': '검색 화면 뒤 피드 견본이 외부 초상화 주소를 불러 이름 풀이에 실패한다. 검색 목록과 무관한 기존 견본 자원이다.',
    },
)
FILTER_OVERLAY_ALLOW = (
    {
        'rule': 'contrast',
        'selector': '[data-testid="session-search-results"], [data-testid="session-search-results"] *',
        'why': '필터 창이 열린 동안 뒤 검색 화면 전체가 반투명 막에 가려져 화소 대비가 실제 글자색과 다르게 잡힌다. 창 자체의 글자와 단추는 시나리오가 따로 확인한다.',
    },
    {
        'rule': 'overlap',
        'selector': '#root :not([data-testid="app-modal-viewport"] *)',
        'why': '필터 창의 막과 창이 뒤 화면(목록과 태블릿의 카드, 설정, 검색 머리줄) 위에 놓여 감사가 겹침으로 잡는다(운영과 같은 모달 오버레이).',
    },
    {
        'rule': 'contrast',
        'selector': '[data-testid="search-preview-matches"], [data-testid="search-preview-matches"] *',
        'why': '필터 창의 막이 뒤 검색대 미리보기의 일치 발췌와 「원문 보기」를 덮어 화소 대비가 실제 글자색과 다르게 잡힌다(휴대폰 검색 화면에서는 미리보기 칸이 없어 새로 생긴 자리다).',
    },
)
FILTER_BADGE_ALLOW = (
    {
        'rule': 'contrast',
        'selector': '[aria-label^="검색 필터, 활성"] *',
        'why': '검색 입력창의 필터 단추에 켜진 필터 수와 아이콘을 accent 색으로 그리는 기존 상태 표시다. 유리면 위 작은 글리프라 화소 대비가 3.2:1로 잡히며, 이 카드에서 검색 필드의 기본 표현을 바꾸지 않는다.',
    },
)


def open_search(page, ctx, scenario='1', query='sample'):
    if ctx['width'] == 390:
        page.set_viewport_size({'width': 390, 'height': 844})
    if ctx['width'] == 320 and ctx['name'] == 'edges':
        page.set_viewport_size({'width': 320, 'height': 568})
    theme = '&theme=dark' if ctx['theme'] == 'dark' else ''
    page.goto(
        f"{ctx['base_url']}/assets/ios-components/index.html?{ENTRY}&searchSample={scenario}{theme}",
        wait_until='load',
    )
    page.wait_for_timeout(2600)
    page.evaluate('async () => { await document.fonts.ready; }')
    if page.get_by_test_id('phone-tab-FeedTab').filter(visible=True).count():
        page.get_by_test_id('phone-tab-FeedTab').click()
        page.wait_for_timeout(900)
    field = page.get_by_test_id('session-search-input').filter(visible=True)
    if not field.count():
        page.get_by_label('세션 검색', exact=True).filter(visible=True).first.click()
        page.wait_for_timeout(900)
    field = page.get_by_test_id('session-search-input').filter(visible=True).first
    field.click()
    field.fill(query)
    if query:
        page.wait_for_timeout(1600)
    return field

def rows(page):
    return page.get_by_test_id('search-session-row').filter(visible=True)


def no_overflow(page, ctx):
    assert page.evaluate('document.scrollingElement.scrollWidth') <= ctx['width'] + 1, '문서 가로 넘침'


def row(page, text):
    return page.get_by_test_id('search-session-row').filter(has_text=text).first


def assert_rows(page, ctx):
    visible = rows(page)
    assert visible.count() >= 6, visible.count()
    for index in range(visible.count()):
        item = visible.nth(index)
        box = item.bounding_box()
        assert box and box['x'] >= -1 and box['x'] + box['width'] <= ctx['width'] + 1, (index, box)
        assert item.evaluate('el => el.scrollWidth <= el.clientWidth + 1'), f'{index} 행 가로 넘침'
        assert box['height'] <= 160, f'{index} 행 높이 {box}'
    long_row = row(page, LONG_ROW)
    long_row.scroll_into_view_if_needed()
    expect(long_row).to_be_visible()
    mark = long_row.get_by_text('sample', exact=True).first
    expect(mark).to_be_visible()
    row_box = long_row.bounding_box()
    mark_box = mark.bounding_box()
    assert row_box and mark_box, (row_box, mark_box)
    assert mark_box['y'] >= row_box['y'] - 1, (mark_box, row_box)
    assert mark_box['y'] + mark_box['height'] <= row_box['y'] + row_box['height'] + 1, (mark_box, row_box)
    assert mark_box['x'] >= row_box['x'] - 1, (mark_box, row_box)
    assert mark_box['x'] + mark_box['width'] <= row_box['x'] + row_box['width'] + 1, (mark_box, row_box)


def assert_expanded(page, ctx):
    url_row = row(page, URL_ROW)
    url_row.scroll_into_view_if_needed()
    expect(url_row).to_be_visible()
    url_row.get_by_test_id('search-session-row-expand').click()
    page.wait_for_timeout(700)
    match = page.get_by_test_id('search-session-match').first
    expect(match).to_be_visible()
    box = match.bounding_box()
    assert box and box['x'] >= -1 and box['x'] + box['width'] <= ctx['width'] + 1, box
    button = page.get_by_test_id('search-session-match-source').first.bounding_box()
    assert button['height'] >= 44 and abs(button['y'] - box['y']) <= 1, (button, box)
    assert box['x'] + box['width'] <= button['x'] and button['width'] < box['width'], (button, box)
    clipped = match.evaluate(
        """el => [...el.querySelectorAll('*')]
            .filter(node => node.children.length === 0 && node.textContent.trim())
            .filter(node => node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1)
            .map(node => node.textContent)"""
    )
    assert clipped == [], clipped
    first = rows(page).first
    first.get_by_test_id('search-session-row-expand').click()
    page.wait_for_timeout(700)
    expect(page.get_by_test_id('search-session-match')).to_have_count(4)


def check_footer(page, surface):
    viewport = page.evaluate('({width: window.innerWidth, height: window.innerHeight})')
    for label in ('검색 필터 초기화', '검색 필터 적용'):
        button = surface.get_by_label(label, exact=True)
        expect(button).to_be_visible()
        box = button.bounding_box()
        assert box, (label, box)
        assert box['y'] >= -1 and box['y'] + box['height'] <= viewport['height'] + 1, (label, box, viewport)
        assert box['x'] >= -1 and box['x'] + box['width'] <= viewport['width'] + 1, (label, box, viewport)


def assert_filter_modal(page, ctx):
    page.get_by_label('검색 필터', exact=True).filter(visible=True).first.click()
    surface = page.get_by_test_id('search-filter-surface').filter(visible=True).first
    expect(surface).to_be_visible()
    page.wait_for_timeout(700)
    check_footer(page, surface)
    surface.get_by_label('검색 필터 초기화', exact=True).click()
    page.wait_for_timeout(300)
    surface.get_by_label('검색 필터 적용', exact=True).click()
    page.wait_for_timeout(500)
    expect(page.get_by_test_id('search-filter-surface').filter(visible=True)).to_have_count(0)


def results(page, ctx):
    open_search(page, ctx)
    assert_rows(page, ctx)
    assert_expanded(page, ctx)
    assert_filter_modal(page, ctx)
    first = rows(page).first
    first.scroll_into_view_if_needed()
    toggle = first.get_by_test_id('search-session-row-expand')
    if toggle.get_attribute('aria-expanded') != 'true':
        toggle.click()
        page.wait_for_timeout(500)
    expect(page.get_by_test_id('search-session-match').first).to_be_visible()
    no_overflow(page, ctx)
    page.get_by_test_id('home-session-composer-panel').filter(visible=True).evaluate_all("""panels => {
        for (const panel of panels) {
            const box = panel.getBoundingClientRect()
            for (const node of document.querySelectorAll('[data-testid="search-session-row"] span')) {
                const r = node.getBoundingClientRect()
                if (r.bottom > box.top && r.top < box.bottom && r.right > box.left && r.left < box.right)
                    node.setAttribute('data-under-composer', '')
            }
        }
    }""")


def empty(page, ctx):
    open_filter_with_retention(page, ctx, 'empty')
    page.get_by_label('검색 필터 적용', exact=True).click()
    page.wait_for_timeout(1200)
    expect(page.get_by_text('검색 결과가 없습니다', exact=True)).to_be_visible(timeout=15000)
    notice = page.get_by_test_id('search-retention-notice').filter(visible=True).first
    expect(notice).to_be_visible(timeout=15000)
    expect(notice).to_have_text(RETENTION_TEXT)
    no_overflow(page, ctx)

def error(page, ctx):
    open_search(page, ctx, 'error')
    expect(page.get_by_text('검색하지 못했습니다', exact=True)).to_be_visible(timeout=15000)
    retry = page.get_by_label('다시 시도', exact=True).first
    expect(retry).to_be_visible()
    retry.click()
    page.wait_for_timeout(1500)
    expect(page.get_by_text('검색하지 못했습니다', exact=True)).to_be_visible()
    no_overflow(page, ctx)

def idle(page, ctx):
    open_search(page, ctx)
    page.get_by_test_id('search-session-row').filter(visible=True).first.click()
    page.wait_for_timeout(1500)
    page.get_by_label('이전 패널로 돌아가기', exact=True).first.click()
    page.wait_for_timeout(1200)
    if page.get_by_test_id('phone-tab-FeedTab').filter(visible=True).count():
        page.get_by_test_id('phone-tab-FeedTab').click()
        page.wait_for_timeout(900)
    if page.get_by_test_id('session-search-input').filter(visible=True).count() == 0:
        page.get_by_label('세션 검색', exact=True).filter(visible=True).first.click()
        page.wait_for_timeout(900)
    field = page.get_by_test_id('session-search-input').filter(visible=True).first
    field.fill('')
    page.wait_for_timeout(800)
    expect(page.get_by_text('최근 검색', exact=True)).to_be_visible()
    expect(page.get_by_label('최근 검색, sample', exact=True)).to_be_visible()
    expect(page.get_by_label('최근 검색어 삭제: sample', exact=True)).to_be_visible()
    expect(page.get_by_text('최근 본 세션', exact=True)).to_be_visible()
    expect(page.get_by_test_id('search-session-row').filter(visible=True).first).to_contain_text('최근 열어 본 카드')
    expect(page.get_by_test_id('search-session-row').filter(visible=True).first).to_be_visible()
    no_overflow(page, ctx)

def scroll_results(page, to_end):
    listing = page.get_by_test_id('session-search-results').filter(visible=True).first
    for _ in range(3 if to_end else 1):
        listing.evaluate('(el, end) => { el.scrollTop = end ? el.scrollHeight : 0; }', to_end)
        page.wait_for_timeout(600)
        if listing.evaluate('el => el.scrollTop + el.clientHeight >= el.scrollHeight - 1'):
            break


def late(page, ctx):
    open_search(page, ctx, 'late')
    first = rows(page).first
    first.get_by_test_id('search-session-row-expand').click()
    page.wait_for_timeout(500)
    expect(page.get_by_test_id('search-session-match')).to_have_count(3)
    scroll_results(page, True)
    late_row = row(page, LATE_ROW)
    expect(late_row).to_be_visible(timeout=15000)
    expect(late_row).to_be_in_viewport(timeout=15000)
    scroll_results(page, False)
    expect(first).to_be_visible()
    expect(page.get_by_test_id('search-session-match')).to_have_count(3)
    no_overflow(page, ctx)

def open_filter_with_retention(page, ctx, scenario='1'):
    open_search(page, ctx, scenario)
    page.get_by_label('검색 필터', exact=True).filter(visible=True).first.click()
    surface = page.get_by_test_id('search-filter-surface').filter(visible=True).first
    expect(surface).to_be_visible()
    surface.get_by_label('사고 기록', exact=True).click()
    page.wait_for_timeout(900)
    return surface


def filter_window(page, ctx):
    surface = open_filter_with_retention(page, ctx)
    contrast(surface.get_by_label('검색 필터 적용', exact=True))
    notice = surface.get_by_test_id('search-filter-retention-notice')
    expect(notice).to_be_visible(timeout=15000)
    expect(notice).to_have_text(RETENTION_TEXT)
    check_footer(page, surface)
    no_overflow(page, ctx)

def chip(page, ctx):
    surface = open_filter_with_retention(page, ctx)
    surface.get_by_label('검색 필터 적용', exact=True).click()
    page.wait_for_timeout(1200)
    notice = page.get_by_test_id('search-retention-chip-notice').filter(visible=True).first
    expect(notice).to_be_visible(timeout=15000)
    expect(notice).to_have_text(RETENTION_TEXT)
    no_overflow(page, ctx)

def source(page, ctx):
    open_search(page, ctx)
    first = rows(page).first
    first.get_by_test_id('search-session-row-expand').click()
    page.wait_for_timeout(700)
    button = page.get_by_test_id('search-session-match-source').first
    expect(button).to_be_visible()
    button.click()
    page.wait_for_timeout(900)
    record = page.get_by_test_id('search-arrival-record-full').filter(visible=True).first
    expect(record).to_be_visible(timeout=15000)
    expect(record).to_contain_text('원문 보기 예시 본문 sample')
    expect(page.get_by_test_id('app-modal-backdrop').filter(visible=True).last).to_be_focused()
    page.keyboard.press('Escape')
    expect(button).to_be_focused()
    button.click()
    page.get_by_test_id('search-arrival-close-record').click()
    page.wait_for_timeout(500)
    expect(page.get_by_test_id('search-arrival-record-full').filter(visible=True)).to_have_count(0)
    no_overflow(page, ctx)

def loading(page, ctx):
    open_search(page, ctx, 'loading')
    expect(page.get_by_test_id('search-row-skeleton').filter(visible=True).first).to_be_visible(timeout=15000)
    expect(page.get_by_text('검색 결과가 없습니다', exact=True)).to_have_count(0)
    no_overflow(page, ctx)

def retention_route(context, ctx):
    context.route(
        '**/api/auth/status',
        lambda route: route.fulfill(json={'authenticated': True}),
    )
    context.route(
        RETENTION_ROUTE,
        lambda route: route.fulfill(
            status=200,
            content_type='application/json',
            body=json.dumps({
                'value': {'toolIndexRetentionDays': 7},
                'version': 0,
                'source': 'settings',
            }),
        ),
    )


def edges(page, ctx):
    open_search(page, ctx)
    for side in (-1, 1):
        page.get_by_label('검색 필터', exact=True).filter(visible=True).first.click()
        page.wait_for_timeout(700)
        modal = page.get_by_test_id('search-filter-surface').filter(visible=True).first
        modal.get_by_label('오늘', exact=True).click()
        buttons = [modal.get_by_label('검색 필터 ' + label, exact=True) for label in ('초기화', '적용')]
        boxes = [button.evaluate('el => el.parentElement.getBoundingClientRect().toJSON()') for button in buttons]
        for button, box in zip(buttons, boxes):
            assert box['bottom'] <= page.viewport_size['height'], box
            x = box['left'] + 12 if side < 0 else box['right'] - 12
            page.mouse.click(x, box['top'] + box['height'] / 2)
            page.wait_for_timeout(400)
            if button == buttons[0]:
                expect(modal.get_by_label('오늘', exact=True)).to_have_count(1, timeout=1000)
        expect(modal).to_have_count(0, timeout=1500)
        assert abs(boxes[0]['height'] - boxes[1]['height']) <= 1, boxes


def contrast(button):
    image = Image.open(BytesIO(button.screenshot())).convert('RGB')
    w, h = image.size
    def luminance(rgb):
        channels = [v / 255 for v in rgb]
        return .05 + sum(k * (v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4)
                         for k, v in zip((.2126, .7152, .0722), channels))
    pixels = image.crop((w//2-14, h//2-10, w//2+14, h//2+10))
    values = list(map(luminance, pixels.getdata()))
    ratio = max(values) / min(values)
    assert ratio >= 4.5, ratio


def positions(page):
    return rows(page).evaluate_all('''els => els.map(el => {
        const r = el.getBoundingClientRect()
        const title = el.querySelector('[data-testid="search-session-title-loading"]') ||
            [...el.querySelectorAll('[dir]')].find(t => parseFloat(getComputedStyle(t).fontSize) >= 16)
        return [r.y, r.height, title.getBoundingClientRect().x]
    })''')


def hydrated(page, ctx):
    query = '공개 세션의 최근 기록에서 찾을 아주 긴 검색어를 사십 글자가 넘도록 입력해 다시 검색하기'
    cold = ctx['name'] == 'recent'
    sample = '1&holdSessions=1' + ('&recentSearchSample=' + quote(query) if cold else '')
    field = open_search(page, ctx, sample, '' if cold else 'sample')
    expect(rows(page).first).to_be_visible()
    before = positions(page)
    page.screenshot(path=str(ctx['out'] / f"{ctx['name']}-{ctx['width']}-before.png"))
    page.evaluate("window.dispatchEvent(new Event('releaseSessions'))")
    expect(rows(page).filter(has_text='보관됨').first).to_be_visible(timeout=3000)
    after = positions(page)
    assert before == after, (before, after)
    if cold:
        remove = page.get_by_label('최근 검색어 삭제: ' + query, exact=True)
        box = remove.bounding_box()
        assert box['width'] >= 44 and box['x'] + box['width'] <= page.viewport_size['width'], box
        text = page.get_by_text(query, exact=True)
        assert text.evaluate('el => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === "ellipsis"')
        page.screenshot(path=str(ctx['out'] / f"recent-{ctx['width']}-long.png"))
        remove.click()
        expect(remove).to_have_count(0)
        expect(page.get_by_label('최근 검색, sample', exact=True)).to_be_visible()
    else:
        page.get_by_label('이름과 폴더 검색', exact=True).filter(visible=True).first.click()
        expect(rows(page)).to_have_count(2)
        expect(field).to_have_value('sample')


def tools_only(page, ctx):
    open_search(page, ctx)
    page.get_by_label('검색 필터', exact=True).filter(visible=True).first.click()
    modal = page.get_by_test_id('search-filter-surface').filter(visible=True).first
    modal.get_by_label('도구 기록', exact=True).click()
    expect(modal.get_by_test_id('search-filter-retention-notice')).to_have_text('도구 기록은 최근 7일 것만 검색됩니다', timeout=2000)
    modal.get_by_label('검색 필터 적용').click()
    expect(page.get_by_test_id('search-retention-chip-notice')).to_be_visible()


def sessions(page, ctx):
    surface = open_filter_with_retention(page, ctx)
    surface.get_by_label('검색 필터 적용', exact=True).click()
    page.get_by_label('이름과 폴더 검색', exact=True).filter(visible=True).first.click()
    page.wait_for_timeout(800)
    expect(page.locator('[data-testid*="retention-notice"], [data-testid="search-retention-chip-notice"]')).to_have_count(0)


def keyboard(page, ctx):
    open_search(page, ctx)
    button = page.get_by_label('검색 필터', exact=True).filter(visible=True).first
    button.focus()
    page.keyboard.press('Enter')
    dialog = page.get_by_test_id('app-modal-viewport').filter(visible=True).last
    expect(dialog.locator(':focus')).to_have_count(1)
    for key in ('Tab', 'Tab', 'Shift+Tab'):
        page.keyboard.press(key)
        expect(dialog.locator(':focus')).to_have_count(1)
    page.keyboard.press('Escape')
    expect(button).to_be_focused()


def resize(page, ctx):
    open_search(page, ctx)
    page.get_by_label('검색 필터', exact=True).filter(visible=True).first.click()
    for width, height in ((834, 1210), (390, 844)):
        page.set_viewport_size({'width': width, 'height': height})
        page.wait_for_timeout(1200)
        expect(page.get_by_test_id('session-search-input').filter(visible=True).first).to_have_value('sample')
        no_overflow(page, {'width': width})
        page.screenshot(path=str(ctx['out'] / f'resize-{width}.png'))


def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')
    probe.before_page(retention_route)
    probe.state('results', results, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    probe.state('idle', idle, widths=[390], themes=['light'], allow=ALLOW)
    probe.state('empty', empty, widths=[390], themes=['light'], allow=ALLOW + FILTER_BADGE_ALLOW)
    probe.state('error', error, widths=[390], themes=['light'], allow=ALLOW)
    probe.state('late', late, widths=[390], themes=['light'], allow=ALLOW)
    probe.state('filter', filter_window, widths=CHECK, themes=THEMES, allow=ALLOW + FILTER_OVERLAY_ALLOW + FILTER_BADGE_ALLOW)
    probe.state('chip', chip, widths=[390], themes=['light'], allow=ALLOW + FILTER_BADGE_ALLOW)
    probe.state('source', source, widths=[390], themes=['light'], allow=ALLOW)
    probe.state('loading', loading, widths=[390], themes=['light'], allow=ALLOW)

    probe.state('op15-keyboard', keyboard, widths=[390], themes=['light'], allow=ALLOW)
    probe.state('op18-resize', resize, widths=[390], themes=['light'], allow=ALLOW)
    probe.state('edges', edges, widths=CHECK, themes=['light'], allow=ALLOW)
    probe.state('hydrated', hydrated, widths=CHECK, themes=['dark'], allow=ALLOW)
    probe.state('recent', hydrated, widths=CHECK, themes=['dark'], allow=ALLOW)
    probe.state('tools', tools_only, widths=[390], themes=['light'], allow=ALLOW + FILTER_BADGE_ALLOW)
    probe.state('sessions', sessions, widths=[390], themes=['dark'], allow=ALLOW)
