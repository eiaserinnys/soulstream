from pathlib import Path

from playwright.sync_api import expect

ROOT = Path(__file__).resolve().parents[3]
WIDTHS = [390, 834, 1210]
THEMES = ['light', 'dark']
PHONE_BACKGROUND = ({'rule': 'overlap', 'selector': '[data-testid="root-header-DailyTab"] *, [aria-label="드래프트 카드 추가"], [aria-label="드래프트 카드 추가"] *, [data-testid="completed-cards-toggle-on"], [data-testid="completed-cards-toggle-on"] *, [data-testid="home-session-composer-panel"] *', 'why': '대상 밖 기존 결함: 아이폰 PAS 아래 이전 카드 화면과 세션 입력 요소가 겹쳐 감사됨'},)
STATUS = ({'rule': 'contrast', 'selector': '[data-testid^="card-desk-status-blocked-"], [data-testid^="card-desk-status-running-"], [data-testid="card-detail-status"], [data-testid="card-detail-status"] *, [data-testid="card-timeline-kind-request"], [data-testid="card-timeline-kind-question"], [data-testid="settings-segment-card-detail-items-count"]', 'why': '대상 밖 기존 결함: 공용 상태 색과 작업 이력 라벨 및 탭 숫자 배지'},)
MEASUREMENT = ({'rule': 'contrast', 'selector': '[data-testid="card-detail-title"], [data-testid^="card-evidence-caption-"]', 'why': '측정 오류: 제목의 아이콘과 상태 칩 또는 증거 썸네일이 글자 화소 범위에 포함됨'},)


def open_scene(page, ctx, query):
    theme = '&theme=dark' if ctx['theme'] == 'dark' else ''
    page.goto(f"{ctx['base_url']}/assets/ios-components/index.html?{query}{theme}", wait_until='load')
    page.wait_for_timeout(2500)
    page.evaluate('async () => { await document.fonts.ready; }')


def open_desk(page, ctx):
    open_scene(page, ctx, 'section=persistent&sample=desk&safeArea=fixture')
    opener = page.get_by_test_id('card-row-desk-review-summary')
    opener.focus()
    opener.click()
    expect(page.get_by_test_id('card-detail-header')).to_be_visible()


def open_drawer(page):
    page.get_by_test_id('card-desk-drawer-button').click()
    expect(page.get_by_test_id('card-desk-drawer')).to_be_visible()
    page.wait_for_function("() => { const r = document.querySelector('[data-testid=card-desk-row-desk-review]')?.getBoundingClientRect(); return r && r.left >= 0; }")
    page.get_by_test_id('card-desk-scroll').evaluate('(el) => { el.scrollTop += 30; }')


def notice(page, ctx, state):
    query = f'section=persistent&sample=screen&safeArea=fixture&notice={state}'
    open_scene(page, ctx, query)
    expect(page.get_by_test_id('report-deck')).to_have_count(0)
    bubble = page.get_by_test_id('persistent-card-notice')
    if ctx['width'] == 1210:
        expect(bubble).to_contain_text('새 변경 2건' if state == 'unread' else '새 변경 없음')
        if state == 'unread':
            bubble.click()
            expect(page.get_by_test_id('persistent-card-overlay-sheet')).to_be_visible()
            expect(page.get_by_test_id('card-desk-unread-public-persistent-412')).to_be_visible()
    else:
        expect(bubble).to_be_hidden()


def empty_notice(page, ctx):
    open_scene(page, ctx, 'section=persistent&sample=screen&safeArea=fixture&notice=empty')
    bubble = page.get_by_test_id('persistent-card-notice')
    expect(bubble).to_contain_text('작업대에 카드가 없습니다')
    expect(bubble).to_be_disabled()


def desk(page, ctx):
    open_desk(page, ctx)
    if ctx['width'] < 1210:
        expect(page.get_by_test_id('card-desk-drawer-unread')).to_be_visible()
        open_drawer(page)
    else:
        expect(page.get_by_test_id('card-desk-rail')).to_be_visible()
    row = page.get_by_test_id('card-desk-row-desk-review')
    expect(row).to_have_attribute('aria-selected', 'true')
    row_box = row.bounding_box()
    view_box = page.get_by_test_id('card-desk-scroll').bounding_box()
    assert row_box['y'] >= view_box['y'] and row_box['y'] + row_box['height'] <= view_box['y'] + view_box['height'], (row_box, view_box)
    groups = page.locator('[data-testid^="card-desk-group-container-"]').evaluate_all("els => els.map(el => el.dataset.testid.replace('card-desk-group-container-', ''))")
    assert groups[:4] == ['running', 'blocked', 'awaiting_verification', 'review'], groups
    expect(page.get_by_test_id('card-desk-unread-desk-running')).to_be_attached()


def detail(page, ctx, scene):
    open_scene(page, ctx, f'section=cardDesk&safeArea=fixture&scene={scene}')
    bar = page.get_by_test_id('card-decide-bar')
    expect(bar).to_be_visible()
    if scene == 'review':
        buttons = [bar.get_by_label(label, exact=True).bounding_box() for label in ('지시 적기', '미루기', '보류', '완료')]
        assert all(buttons) and all(buttons[i]['x'] < buttons[i + 1]['x'] for i in range(3)), buttons
    elif scene == 'question':
        expect(bar.get_by_label('같은 순서로 적용 · 권함', exact=True)).to_be_visible()


def focus(page, ctx):
    open_desk(page, ctx)
    open_drawer(page)
    inside = page.evaluate("() => document.querySelector('[data-testid=card-desk-drawer]').contains(document.activeElement)")
    assert inside
    page.keyboard.press('Escape')
    expect(page.get_by_test_id('card-desk-drawer')).to_have_count(0)
    expect(page.get_by_test_id('card-desk-drawer-button')).to_be_focused()
    open_drawer(page)


def tab_escape(page, ctx):
    open_desk(page, ctx)
    open_drawer(page)
    page.keyboard.press('Tab')
    assert page.evaluate("() => document.querySelector('[data-testid=card-desk-drawer]').contains(document.activeElement)")
    page.keyboard.press('Escape')
    expect(page.get_by_test_id('card-desk-drawer-button')).to_be_focused()
    open_drawer(page)


def drawer_enter(page, ctx):
    open_desk(page, ctx)
    open_drawer(page)
    row = page.get_by_test_id('card-desk-row-desk-running')
    row.scroll_into_view_if_needed()
    row.focus()
    page.keyboard.press('Enter')
    expect(page.get_by_test_id('card-desk-drawer')).to_have_count(0)
    open_drawer(page)
    expect(page.get_by_test_id('card-desk-row-desk-running')).to_have_attribute('aria-selected', 'true')


def sheet_keyboard(page, ctx):
    open_desk(page, ctx)
    sheet = page.get_by_test_id('persistent-card-overlay-sheet')
    expect(sheet).to_have_attribute('role', 'dialog')
    expect(sheet).to_have_attribute('aria-modal', 'true')
    assert sheet.evaluate('(el) => el.contains(document.activeElement)')
    row = page.get_by_test_id('card-desk-row-desk-running')
    row.scroll_into_view_if_needed()
    row.focus()
    page.keyboard.press('Enter')
    expect(row).to_have_attribute('aria-selected', 'true')
    page.keyboard.press('Escape')
    expect(sheet).to_be_hidden()
    expect(page.get_by_test_id('card-row-desk-review-summary')).to_be_focused()


def narrow(page, ctx):
    open_desk(page, ctx)
    open_drawer(page)
    row = page.get_by_test_id('card-desk-row-desk-review')
    box = row.bounding_box()
    assert box['x'] >= 0 and box['x'] + box['width'] <= ctx['width'], box
    title = row.get_by_text('소울앱 카드 작업대에서 긴 제목과 현재 상황을 함께 확인합니다')
    metrics = title.evaluate("""el => { const r = el.getBoundingClientRect(), p = el.parentElement.getBoundingClientRect();
      return {left:r.left, right:r.right, width:r.width, parentLeft:p.left, parentRight:p.right,
        scroll:el.scrollWidth, client:el.clientWidth, overflow:getComputedStyle(el).textOverflow}; }""")
    assert metrics['left'] >= metrics['parentLeft'] and metrics['right'] <= metrics['parentRight'] + 1 and metrics['width'] >= 40, metrics
    assert metrics['scroll'] <= metrics['client'] + 1 or metrics['overflow'] == 'ellipsis', metrics
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1')


def list_error(page, ctx):
    open_scene(page, ctx, 'section=persistent&sample=list&state=list-error&safeArea=fixture')
    expect(page.get_by_test_id('persistent-task-list-error')).to_be_visible()
    retry = page.get_by_label('작업 목록 다시 조회', exact=True)
    expect(retry).to_be_visible()
    retry.click()
    expect(page.get_by_test_id('persistent-task-list-error')).to_be_visible()


def list_loading(page, ctx):
    open_scene(page, ctx, 'section=persistent&sample=list&state=list-loading&safeArea=fixture')
    expect(page.get_by_test_id('persistent-task-list-loading')).to_be_visible()


def resize(page, ctx):
    open_desk(page, ctx)
    expect(page.get_by_test_id('persistent-card-overlay-sheet')).to_be_visible()
    page.set_viewport_size({'width': 1210, 'height': 834})
    page.wait_for_timeout(700)
    expect(page.get_by_test_id('card-desk-drawer')).to_have_count(0)
    expect(page.get_by_test_id('card-desk-rail')).to_be_visible()
    expect(page.get_by_test_id('card-desk-row-desk-review')).to_have_attribute('aria-selected', 'true')
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1')
    page.set_viewport_size({'width': 834, 'height': 1210})
    expect(page.get_by_test_id('persistent-card-overlay-sheet')).to_be_visible()
    expect(page.get_by_test_id('card-desk-drawer-button')).to_be_visible()
    open_drawer(page)
    expect(page.get_by_test_id('card-desk-row-desk-review')).to_have_attribute('aria-selected', 'true')
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1')


def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')
    def setup(context, ctx):
        context.add_cookies([{'name': 'review', 'value': 'fixture', 'url': ctx['base_url']}])
        context.route('**/api/auth/status', lambda route: route.fulfill(json={'authenticated': True}))
        context.route('https://public-fixture.invalid/**', lambda route: route.fulfill(status=204))
    probe.before_page(setup)
    def state(name, fn, widths=WIDTHS):
        probe.state(name, fn, widths=widths, themes=THEMES, allow=PHONE_BACKGROUND + STATUS + MEASUREMENT)
    state('notice-unread', lambda page, ctx: notice(page, ctx, 'unread'))
    state('notice-none', lambda page, ctx: notice(page, ctx, 'none'))
    state('notice-empty', empty_notice, [1210])
    state('desk', desk)
    for scene in ('review', 'running', 'question'):
        state(f'detail-{scene}', lambda page, ctx, scene=scene: detail(page, ctx, scene))
    state('op14-focus', focus, [390])
    state('op15-tab-escape', tab_escape, [390])
    state('op15-drawer-enter', drawer_enter, [390])
    state('op14-op15-sheet', sheet_keyboard, [1210])
    state('op16-narrow', narrow, [390])
    state('op17-list-error', list_error, [390, 1210])
    state('loading', list_loading, [390, 1210])
    state('op18-resize', resize, [834])
