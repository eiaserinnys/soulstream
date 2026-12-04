from pathlib import Path
from urllib.parse import unquote, urlsplit

from playwright.sync_api import expect

ROOT = Path(__file__).resolve().parents[3]
WIDTHS = [390, 834, 1210]
THEMES = ['light', 'dark']
PORTRAITS = ROOT / 'soul-app/assets'
LEGACY_DETAIL_CONTRAST = (
    {'rule': 'contrast', 'selector': '[data-testid="card-detail-title"]',
     'why': '기존 제목의 인라인 상태 칩과 제목은 색과 배경이 다르다. 화소 감사가 한 텍스트 범위로 측정한다.'},
    {'rule': 'contrast', 'selector': '[data-testid="settings-segment-card-detail-items-count"]',
     'why': '대상 밖 기존 확인 항목 탭의 개수 배지 색 조합이다.'},
    {'rule': 'contrast', 'selector': '[data-testid="card-timeline-kind-request"], [data-testid="card-timeline-kind-report"]',
     'why': '기존 지시·보고 말풍선 머리의 색 조합이다. 기준 커밋과 같은 테마 토큰이다.'},
    {'rule': 'contrast', 'selector': '[data-testid="card-evidence-caption-1"]',
     'why': '타임라인 아래 기존 증거 띠의 두 줄 제목이다. 캡처에서 배경과 기본 글자색이 읽힌다.'},
)
DESK_BACKGROUND = (
    '[data-testid="root-header-DailyTab"] > div, '
    'button[aria-label="드래프트 카드 추가"], button[aria-label="드래프트 카드 추가"] > div, '
    '[data-testid="completed-cards-toggle-on"], [data-testid="completed-cards-toggle-on"] > div, '
    '[data-testid="card-board-lane-heading-on_hold"], '
    '[data-testid="postit-title-desk-review"], [data-testid="postit-activity-chip-desk-review"], '
    '[data-testid="postit-body-desk-review"], [data-testid="postit-body-desk-hold"], '
    '[data-testid="postit-status-desk-review"] div, '
    '[data-testid="postit-complete-desk-review"], [data-testid="postit-complete-desk-review"] div, '
    '[data-testid="postit-footer-desk-review"] button[aria-label$="담당 상세"], '
    '[data-testid="postit-footer-desk-hold"] button[aria-label$="담당 상세"], '
    '[data-testid="postit-footer-desk-review"] button[aria-label$="담당 상세"] div, '
    '[data-testid="postit-footer-desk-hold"] button[aria-label$="담당 상세"] div, '
    '[data-testid="card-folder-chip"], [data-testid="card-execution-chip"], '
    '[data-testid="chat-composer-text-input"][aria-label="세션 첫 메시지"], '
    '[data-testid="home-session-composer-panel"] :is([data-testid="chat-composer-attach-button"], [data-testid="chat-composer-attach-visual"], [data-testid="chat-composer-send-button"], [data-testid="chat-composer-send-visual"]), '
    '[data-testid="home-session-composer-panel"] :is([data-testid="chat-composer-attach-visual"], [data-testid="chat-composer-send-visual"]) div'
)
DESK_BACKGROUND_ALLOW = tuple(
    {'rule': rule, 'selector': DESK_BACKGROUND,
     'why': '390 작업대 상세를 열면 기존 카드 보드와 세션 작성창을 화면 전체가 덮는다. 상세 뒤 요소가 감사에 잡힌다.'}
    for rule in ('overlap', 'contrast')
)


def open_detail(page, ctx, desk=False):
    theme = '&theme=dark' if ctx['theme'] == 'dark' else ''
    query = 'section=persistent&sample=desk' if desk else 'section=cardDesk&scene=running'
    page.goto(f"{ctx['base_url']}/assets/ios-components/index.html?{query}&safeArea=fixture&history=2163{theme}", wait_until='load')
    page.wait_for_timeout(2500)
    if desk:
        page.get_by_test_id('card-row-desk-review-summary').click()
    expect(page.get_by_test_id('card-timeline')).to_be_visible()
    page.evaluate('async () => { await document.fonts.ready; }')


def folded(page, ctx, desk=False):
    open_detail(page, ctx, desk)
    group = page.get_by_role('button', name='중간 작업 6건')
    expect(group).to_have_attribute('aria-expanded', 'false')
    expect(page.get_by_test_id('card-timeline-kind-comment')).to_have_count(0)
    expect(page.get_by_text('경과 3건')).to_have_count(0)
    lines = page.locator('[data-testid^="card-active-session-"]')
    assert lines.count() == 3
    assert lines.evaluate_all("els => els.map(el => el.dataset.testid)") == ['card-active-session-history-main', 'card-active-session-history-child', 'card-active-session-history-grandchild']
    row = page.get_by_role('button', name='서소영 세션 열기')
    row.scroll_into_view_if_needed()
    assert row.get_attribute('role') == 'button'
    if desk:
        portrait_image = row.locator('img').first
        expect(portrait_image).to_be_visible()
        page.wait_for_function('(image) => image.complete && image.naturalWidth > 0', arg=portrait_image.element_handle())
    box = row.bounding_box()
    activity = row.get_by_text('원문 대사와 화면을 다시 대조하고 있습니다.')
    assert activity.evaluate('(el) => el.getClientRects().length') == 1
    assert box['height'] <= 60
    if ctx['width'] == 390:
        expect(row.get_by_text('eiaserinnys')).to_have_count(0)
        expect(row.get_by_text('Codex - 6.2 Sol')).to_have_count(0)
    else:
        width = box['width']
        if width >= 448:
            expect(row.get_by_text('eiaserinnys')).to_be_visible()
            expect(row.get_by_text('Codex - 6.2 Sol')).to_be_visible()
    rail = page.get_by_test_id('card-timeline-rail').bounding_box()
    assert abs(rail['y'] + rail['height'] - (box['y'] + box['height'] / 2)) <= 1, (rail, box)


def expanded(page, ctx):
    open_detail(page, ctx)
    group = page.get_by_role('button', name='중간 작업 6건')
    group.scroll_into_view_if_needed()
    group.click()
    expect(group).to_have_attribute('aria-expanded', 'true')
    expect(page.get_by_role('button', name='독립 세션 세션 열기')).to_be_visible()
    progress = page.get_by_test_id('card-progress-row-1')
    progress.scroll_into_view_if_needed()
    expect(page.get_by_test_id('card-progress-preview-1')).to_be_visible()
    progress.click()
    expect(page.get_by_test_id('card-progress-preview-1')).to_have_count(0)
    expect(page.get_by_role('link', name='검수 자료')).to_be_visible()
    progress.click()
    expect(page.get_by_test_id('card-progress-preview-1')).to_be_visible()
    progress.click()
    page.get_by_role('link', name='검수 자료').click()
    expect(page.get_by_test_id('card-progress-preview-1')).to_have_count(0)


def alignment(page, ctx):
    open_detail(page, ctx)
    group = page.get_by_role('button', name='중간 작업 6건')
    group.scroll_into_view_if_needed()
    rail = page.get_by_test_id('card-timeline-rail').bounding_box()
    dot = group.locator('div').first.bounding_box()
    assert abs((dot['x'] + dot['width'] / 2) - (rail['x'] + rail['width'] / 2)) <= 1, (dot, rail)
    group.focus()
    page.keyboard.press('Enter')
    expect(group).to_have_attribute('aria-expanded', 'true')
    expect(group).to_be_focused()
    page.keyboard.press('Tab')
    expect(page.get_by_role('button', name='세라피엘 세션 열기', exact=True)).to_be_focused()
    progress = page.get_by_test_id('card-progress-row-1')
    progress.focus()
    page.keyboard.press('Enter')
    expect(progress).to_have_attribute('aria-expanded', 'true')
    expect(progress).to_be_focused()
    page.keyboard.press('Enter')
    expect(progress).to_have_attribute('aria-expanded', 'false')
    expect(progress).to_be_focused()
    page.keyboard.press('Enter')


def portrait(route):
    agent = unquote(urlsplit(route.request.url).path.split('/')[-2])
    asset = 'characters/seosoyoung/still.png' if agent == 'history-main' else 'favicon.png'
    route.fulfill(path=PORTRAITS / asset, headers={'access-control-allow-origin': '*'})


def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')
    def setup(context, ctx):
        context.add_cookies([{'name': 'review', 'value': 'fixture', 'url': ctx['base_url']}])
        context.route('**/api/auth/status', lambda route: route.fulfill(json={'authenticated': True}))
        context.route('https://public-fixture.invalid/api/agents/*/portrait', portrait)
        context.route('https://example.com/**', lambda route: route.fulfill(status=204))
    probe.before_page(setup)
    probe.state('detail-folded', folded, widths=WIDTHS, themes=THEMES, allow=LEGACY_DETAIL_CONTRAST)
    probe.state('phone-desk-folded', lambda page, ctx: folded(page, ctx, True), widths=[390], themes=THEMES,
                allow=LEGACY_DETAIL_CONTRAST + DESK_BACKGROUND_ALLOW)
    probe.state('desk-folded', lambda page, ctx: folded(page, ctx, True), widths=[834, 1210], themes=THEMES,
                allow=LEGACY_DETAIL_CONTRAST)
    probe.state('expanded-progress-link', expanded, widths=WIDTHS, themes=THEMES, allow=LEGACY_DETAIL_CONTRAST)
    probe.state('op14-op15-keyboard-alignment', alignment, widths=WIDTHS, themes=THEMES, allow=LEGACY_DETAIL_CONTRAST)
