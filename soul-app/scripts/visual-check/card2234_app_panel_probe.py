from pathlib import Path
import json
import sys
from playwright.sync_api import expect
sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2163_app_probe import (ROOT, WIDTHS, THEMES, LEGACY_DETAIL_CONTRAST,
    open_detail, expand_progress, resize, portrait)
from card2122_desk_probe import open_scene, open_drawer, focus, tab_escape, surface_pixels, PHONE_BACKGROUND, STATUS

DETAIL_ALLOW = LEGACY_DETAIL_CONTRAST
LIST_ALLOW = PHONE_BACKGROUND + STATUS[:1] + ({'rule': 'contrast', 'selector': '[data-testid="card-fold-request"] [data-testid="card-timeline-body-preview"]',
    'why': '카드 지시 말풍선의 본문은 밝고 어두운 화면에서 읽힌다. 감사가 말풍선 밖의 바탕을 함께 샘플링한다.'},)


def typography(element):
    return element.evaluate("el => { const s = getComputedStyle(el); return [s.fontSize, s.lineHeight, s.fontWeight]; }")


def visible_text_bounds(element):
    return element.evaluate("""el => {
        const range = document.createRange();
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        const rects = [];
        for (let text = walker.nextNode(); text; text = walker.nextNode()) {
            if (!text.textContent.trim()) continue;
            range.selectNodeContents(text);
            for (const rect of range.getClientRects()) {
                if (rect.width > 0 && rect.height > 0) rects.push(rect);
            }
        }
        return {top: Math.min(...rects.map(rect => rect.top)), bottom: Math.max(...rects.map(rect => rect.bottom))};
    }""")


def progress_spacing(page, event_id, previous, first_text, last_text, following):
    row = page.get_by_test_id(f'card-progress-row-{event_id}')
    stamp = visible_text_bounds(row)
    gaps = [stamp['top'] - visible_text_bounds(previous)['bottom'],
            visible_text_bounds(first_text)['top'] - stamp['bottom'],
            visible_text_bounds(following)['top'] - visible_text_bounds(last_text)['bottom']]
    assert 0 <= gaps[1] * 2 <= gaps[2], f'시각→본문 {gaps[1]} × 2 > 본문→다음 항목 {gaps[2]}'
    assert gaps[0] > gaps[1], f'이전 항목→시각·시각→본문·본문→다음 항목 {gaps}'
    dot = row.locator(':scope > div:first-child > div').bounding_box()
    rail = page.get_by_test_id('card-timeline-rail').bounding_box()
    assert abs(dot['y'] + dot['height'] / 2 - (stamp['top'] + stamp['bottom']) / 2) <= 1, (dot, stamp)
    assert abs(dot['x'] + dot['width'] / 2 - (rail['x'] + rail['width'] / 2)) <= 1, (dot, rail)
    return gaps


def progress_layout(page, ctx):
    open_detail(page, ctx)
    short = page.get_by_test_id('card-progress-entry-5')
    short.scroll_into_view_if_needed()
    group = page.get_by_role('button', name='이전 작업 2건')
    paragraph = short.get_by_role('paragraph')
    gaps = progress_spacing(page, 5, group, paragraph, paragraph, page.get_by_text('마지막 작업 2', exact=False))
    save_metrics(ctx, {'short': gaps})


def expanded_progress_layout(page, ctx):
    open_detail(page, ctx)
    group = page.get_by_role('button', name='이전 작업 2건')
    group.click()
    entry = page.get_by_test_id('card-progress-entry-4')
    button = entry.get_by_test_id('card-progress-toggle-4')
    following = entry.locator('xpath=../following-sibling::*[1]').get_by_text('마지막 작업 1', exact=False)
    preview = entry.get_by_test_id('card-timeline-body-preview')
    label = button.get_by_text('더 보기', exact=True)
    expect(label).to_be_visible()
    collapsed = progress_spacing(page, 4, group, preview, label, following)
    touch = button.bounding_box()
    assert min(touch['width'], touch['height']) >= (44 if ctx['width'] == 390 else 48), touch
    _, body = expand_progress(page, 4)
    label = button.get_by_text('접기', exact=True)
    expanded = progress_spacing(page, 4, group, body.get_by_role('heading').first, label, following)
    touch = button.bounding_box()
    assert min(touch['width'], touch['height']) >= (44 if ctx['width'] == 390 else 48), touch
    entry.scroll_into_view_if_needed()
    save_metrics(ctx, {'collapsed': collapsed, 'expanded': expanded})


def session_chips(page, ctx):
    open_detail(page, ctx)
    measurements = {}
    for level in ('main', 'child', 'grandchild'):
        row = page.get_by_test_id(f'card-session-line-history-{level}')
        labels = [row.get_by_text(label, exact=True) for label in ('eiaserinnys', 'Codex - 6.2 Sol')]
        chips = [label.locator('xpath=..') for label in labels]
        chips.append(row.get_by_text('실행 중', exact=False))
        boxes = [chip.bounding_box() for chip in chips]
        heights = [box['height'] for box in boxes]
        measurements[level] = heights
        assert max(heights) - min(heights) <= 1, f'{level} 세션 칩 높이 {heights}'
        avatar = row.locator(':scope > div').first.bounding_box()
        assert all(abs(box['y'] + box['height'] / 2 - avatar['y'] - avatar['height'] / 2) <= 1 for box in boxes)
        assert all(label.evaluate("el => el.scrollWidth <= el.clientWidth + 1 && getComputedStyle(el).textOverflow !== 'ellipsis'") for label in labels)
    page.get_by_test_id('card-session-line-history-grandchild').scroll_into_view_if_needed()
    save_metrics(ctx, measurements)


def timeline_end(page, ctx, kind, with_session):
    scene = 'question' if kind == 'question' else 'review'
    open_scene(page, ctx, f'section=cardDesk&safeArea=fixture&scene={scene}&timelineTail={kind}&tailSession={int(with_session)}')
    timeline = page.get_by_test_id('card-timeline')
    last = timeline.locator(':scope > div:first-child > :last-child')
    marker = {'question': 'card-question-desk-question', 'message': 'user-message-bubble',
              'progress': 'card-progress-entry-1', 'milestone': 'pas-report-milestone-now'}[kind]
    expect(last.get_by_test_id(marker) if kind != 'milestone' else last).to_be_visible()
    if kind == 'milestone':
        expect(last).to_have_attribute('data-testid', marker)
    rail = timeline.get_by_test_id('card-timeline-rail').bounding_box()
    item = last.bounding_box()
    rail_end = rail['y'] + rail['height']
    item_end = item['y'] + item['height']
    metrics = {'rail_end': rail_end, 'item_end': item_end}
    if with_session:
        row = page.get_by_test_id('card-session-line-desk-session')
        avatar = row.locator(':scope > div').first.bounding_box()
        metrics['avatar_center'] = avatar['y'] + avatar['height'] / 2
        metrics['gap'] = row.bounding_box()['y'] - item_end
        assert abs(rail_end - metrics['avatar_center']) <= 1, metrics
        assert abs(metrics['gap'] - (0 if kind == 'milestone' else 16)) <= 1, metrics
        if kind == 'progress':
            paragraph = last.get_by_role('paragraph')
            metrics['progress_gaps'] = progress_spacing(page, 1, page.get_by_test_id('user-message-bubble'),
                                                        paragraph, paragraph, row)
    else:
        expect(timeline.locator('[data-testid^="card-session-line-"]')).to_have_count(0)
        assert abs(rail_end - item_end) <= 1, f'{kind} 아래 시간선 꼬리 {rail_end - item_end}px'
    save_metrics(ctx, metrics)


def save_metrics(ctx, metrics):
    (ctx['out'] / f"{ctx['name']}-{ctx['width']}-{ctx['theme']}.json").write_text(json.dumps(metrics, ensure_ascii=False, indent=2))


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
    if ctx['width'] in (834, 1210):
        assert measurement['activity']['width'] >= {834: 403.75, 1210: 779.75}[ctx['width']], measurement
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
    probe.state('panel-progress', progress_layout, widths=WIDTHS, themes=THEMES, allow=DETAIL_ALLOW)
    probe.state('panel-progress-expanded', expanded_progress_layout, widths=WIDTHS, themes=THEMES, allow=DETAIL_ALLOW)
    probe.state('panel-session-chips', session_chips, widths=[834, 1210], themes=THEMES, allow=DETAIL_ALLOW)
    for kind in ('question', 'progress', 'message', 'milestone'):
        for with_session in (False, True):
            probe.state(f"panel-{kind}-end{'-session' if with_session else ''}",
                        lambda page, ctx, kind=kind, with_session=with_session: timeline_end(page, ctx, kind, with_session),
                        widths=WIDTHS if kind == 'progress' and with_session else [834], themes=THEMES if kind == 'progress' and with_session else ['light'],
                        allow=DETAIL_ALLOW)
    probe.state('panel-detail', detail, widths=WIDTHS, themes=THEMES, allow=DETAIL_ALLOW)
    probe.state('panel-list', listing, widths=WIDTHS, themes=THEMES, allow=LIST_ALLOW)
    probe.state('op14-focus', focus, widths=[390, 834], themes=THEMES, allow=LIST_ALLOW)
    probe.state('op15-tab-escape', tab_escape, widths=[390, 834], themes=THEMES, allow=LIST_ALLOW)
    probe.state('op16-overflow', overflow, widths=WIDTHS, themes=THEMES, allow=LIST_ALLOW)
    probe.state('op17-list-error', list_error, widths=[390], themes=THEMES)
    probe.state('op18-resize', resize, widths=[1210], themes=THEMES, allow=DETAIL_ALLOW)
