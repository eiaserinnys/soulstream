from pathlib import Path
import json
import sys
from playwright.sync_api import expect
sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2163_app_probe import (ROOT, WIDTHS, THEMES, PORTRAITS, LEGACY_DETAIL_CONTRAST,
    DESK_BACKGROUND_ALLOW, open_detail, open_work_group, alignment, resize, portrait)
from card2122_desk_probe import open_scene, open_drawer, focus, tab_escape, surface_pixels, PHONE_BACKGROUND, STATUS

DETAIL_ALLOW = LEGACY_DETAIL_CONTRAST
LIST_ALLOW = PHONE_BACKGROUND + STATUS[:1] + ({'rule': 'contrast', 'selector': '[data-testid="card-fold-request"] [data-testid="card-timeline-body-preview"]',
    'why': '카드 지시 말풍선의 본문은 밝고 어두운 화면에서 읽힌다. 감사가 말풍선 밖의 바탕을 함께 샘플링한다.'},)


def typography(element):
    return element.evaluate("el => { const s = getComputedStyle(el); return [s.fontSize, s.lineHeight, s.fontWeight]; }")


def detail(page, ctx):
    open_detail(page, ctx)
    progress = page.get_by_test_id('card-progress-entry-5')
    paragraph = progress.get_by_role('paragraph').first
    row = page.get_by_test_id('card-session-line-history-main')
    row.scroll_into_view_if_needed()
    box = row.bounding_box()
    activity = row.get_by_text('원문 대사와 화면을 다시 대조하고 있습니다.')
    assert activity.evaluate('(el) => el.getClientRects().length') == 1
    assert box['height'] == (44 if ctx['width'] == 390 else 48), box
    rail = page.get_by_test_id('card-timeline-rail').bounding_box()
    assert abs(rail['x'] + rail['width'] / 2 - (box['x'] + 16)) <= 1
    assert abs(rail['y'] + rail['height'] - (box['y'] + box['height'] / 2)) <= 1
    measurement = {'row': box, 'activity': activity.bounding_box(), 'rail': rail}
    (ctx['out'] / f"activity-{ctx['width']}-{ctx['theme']}.json").write_text(json.dumps(measurement, ensure_ascii=False, indent=2))
    for label in ('eiaserinnys', 'Codex - 6.2 Sol'):
        chip = row.get_by_text(label, exact=True)
        if chip.count():
            assert typography(chip)[:2] == ['12px', '16px'], typography(chip)
            assert chip.evaluate('el => el.scrollWidth <= el.clientWidth + 1')
    assert typography(paragraph)[:2] == ['15px', '22px'], f"경과 본문 글자 {typography(paragraph)}"
    request = page.get_by_test_id('user-message-bubble').first.get_by_role('paragraph').first
    assert typography(request)[:2] == ['15px', '22px'], f"지시 본문 글자 {typography(request)}"
    open_scene(page, ctx, 'section=cardDesk&safeArea=fixture&scene=question')
    question = page.get_by_test_id('card-question-desk-question').get_by_role('paragraph').first
    expect(question).to_be_visible()
    assert typography(question)[:2] == ['15px', '22px'], f"질문 본문 글자 {typography(question)}"


def listing(page, ctx):
    open_scene(page, ctx, 'section=persistent&sample=desk&safeArea=fixture&panel=2234')
    page.get_by_test_id('card-row-desk-review-summary').click()
    expect(page.get_by_test_id('card-detail-header')).to_be_visible()
    page.get_by_test_id('card-detail-scroll').evaluate('(el) => { el.scrollTop = el.scrollHeight; }')
    if ctx['width'] < 1210:
        open_drawer(page)
    row = page.get_by_test_id('card-desk-row-desk-review')
    expect(row).to_have_attribute('aria-selected', 'true')
    assert row.evaluate("el => getComputedStyle(el).padding") == '12px 8px', row.evaluate("el => getComputedStyle(el).padding")
    assert row.evaluate("el => getComputedStyle(el).columnGap") == '12px'
    content = page.get_by_test_id('card-desk-content-desk-review')
    assert content.evaluate("el => getComputedStyle(el).rowGap") == '4px'
    situation = page.get_by_test_id('card-desk-situation-desk-review')
    assert typography(situation)[:2] == ['13px', '18px'], typography(situation)
    for kind in ('node', 'model'):
        chip = page.get_by_test_id(f'card-desk-{kind}-desk-review')
        assert typography(chip) == ['12px', '16px', '600'], typography(chip)
    avatar = row.locator(':scope > div').first.bounding_box()
    assert avatar['width'] == 32, avatar
    rows = page.locator('[data-testid="card-desk-group-container-running"] [data-testid^="card-desk-row-"]')
    first, second = rows.nth(0).bounding_box(), rows.nth(1).bounding_box()
    assert abs(second['y'] - first['y'] - first['height'] - 4) <= 1, (first, second)
    group = page.get_by_test_id('card-desk-group-review')
    title = group.get_by_text('검수 대기', exact=True)
    assert typography(title) == ['13px', '18px', '600'], typography(title)
    assert page.evaluate('document.documentElement.scrollWidth') == ctx['width']


def overflow(page, ctx):
    listing(page, ctx)
    row = page.get_by_test_id('card-desk-row-desk-review')
    assert row.bounding_box()['width'] > 200
    assert row.evaluate('el => el.getBoundingClientRect().left >= 0')


def list_error(page, ctx):
    surface_pixels(page, ctx, True)
    retry = page.get_by_label('다시 시도', exact=True)
    retry.click()
    expect(retry).to_be_visible()


def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')
    def setup(context, ctx):
        context.add_cookies([{'name': 'review', 'value': 'fixture', 'url': ctx['base_url']}])
        context.route('**/api/auth/status', lambda route: route.fulfill(json={'authenticated': True}))
        context.route('https://public-fixture.invalid/api/agents/*/portrait', portrait)
        context.route('https://example.com/**', lambda route: route.fulfill(status=204))
    probe.before_page(setup)
    probe.state('panel-detail', detail, widths=WIDTHS, themes=THEMES, allow=DETAIL_ALLOW)
    probe.state('panel-list', listing, widths=WIDTHS, themes=THEMES, allow=LIST_ALLOW)
    probe.state('op14-focus', focus, widths=[390, 834], themes=THEMES, allow=LIST_ALLOW)
    probe.state('op15-tab-escape', tab_escape, widths=[390, 834], themes=THEMES, allow=LIST_ALLOW)
    probe.state('op16-overflow', overflow, widths=WIDTHS, themes=THEMES, allow=LIST_ALLOW)
    probe.state('op17-list-error', list_error, widths=[390], themes=THEMES)
    probe.state('op18-resize', resize, widths=[1210], themes=THEMES, allow=DETAIL_ALLOW)
