from pathlib import Path
import json
from playwright.sync_api import expect

ROOT = Path(__file__).resolve().parents[3]
WIDTHS = [360, 390, 834, 1210]
THEMES = ['light', 'dark']
PAS = 'section=persistent&sample=usage-parts'
SETTINGS = 'section=claudePool'
FILL = {
    'light': {'error': 'rgb(255, 59, 48)', 'warning': 'rgb(255, 159, 10)', 'accent': 'rgb(10, 132, 255)'},
    'dark': {'error': 'rgb(255, 82, 82)', 'warning': 'rgb(255, 179, 64)', 'accent': 'rgb(74, 158, 255)'},
}
SLOT_INDEX = {'claude': 0, 'scoped': 1, 'codex': 2, 'antigravity': 3}
TEXT = {
    'light': {'error': 'rgb(192, 30, 30)', 'warning': 'rgb(138, 79, 0)', 'accent': 'rgb(0, 0, 0)'},
    'dark': {'error': 'rgb(255, 107, 107)', 'warning': 'rgb(255, 202, 102)', 'accent': 'rgb(255, 255, 255)'},
}
NEXT = 'weekly-usage-review-next-state'
SAMPLE = 'weekly-usage-review-sample'
SCOPES = ('weekly-usage-review-landscape', 'weekly-usage-review-portrait')


def scopes(ctx):
    return SCOPES if ctx['width'] >= 834 else SCOPES[1:]


def open_scene(page, ctx, query):
    theme = '&theme=dark' if ctx['theme'] == 'dark' else ''
    page.goto(f"{ctx['base_url']}/assets/ios-components/index.html?{query}{theme}", wait_until='load')
    page.wait_for_timeout(2500)
    page.evaluate('async () => { await document.fonts.ready; }')


def open_pas(page, ctx, presses=0):
    open_scene(page, ctx, PAS)
    expect(page.get_by_test_id(SAMPLE)).to_be_visible()
    for _ in range(presses):
        page.get_by_test_id(NEXT).click()
    return page.get_by_test_id(SAMPLE)


def gauge(page, scope, gauge_id):
    root = page.get_by_test_id(scope)
    return {
        'bar': root.get_by_test_id(f'persistent-session-weekly-usage-bar-{gauge_id}'),
        'cursor': root.get_by_test_id(f'persistent-session-weekly-usage-cursor-{gauge_id}'),
        'track': root.get_by_test_id(f'persistent-session-weekly-usage-track-{gauge_id}'),
        'row': root.get_by_test_id(f'persistent-session-weekly-usage-row-{gauge_id}'),
        'slot': root.get_by_test_id(f'persistent-session-weekly-usage-slot-{SLOT_INDEX[gauge_id]}'),
    }


def segments(bar):
    return bar.locator(':scope > div')


def fill_colors(bar):
    return bar.evaluate("""el => [...el.children].map(seg => seg.firstElementChild
        ? getComputedStyle(seg.firstElementChild).backgroundColor : null)""")


def fill_widths(bar):
    return bar.evaluate("""el => [...el.children].map(seg => seg.firstElementChild
        ? seg.firstElementChild.getBoundingClientRect().width / seg.getBoundingClientRect().width * 100 : null)""")


def assert_bar(page, scope, gauge_id, theme, color, filled, cursor_range):
    parts = gauge(page, scope, gauge_id)
    bar = parts['bar']
    assert segments(bar).count() == 7, f'{scope} {gauge_id} 칸 수'
    colors = [value for value in fill_colors(bar)]
    painted = [c for c, w in zip(colors, fill_widths(bar)) if w > 0]
    assert painted and all(c == FILL[theme][color] for c in painted), f'{scope} {gauge_id} 색 {painted}'
    widths = fill_widths(bar)
    assert all(abs(w - e) <= 1.5 for w, e in zip(widths, filled)), f'{scope} {gauge_id} 채움 {widths}'
    percent = parts['row'].evaluate("""el => { const leaves = [...el.querySelectorAll('div')].filter(n => n.children.length === 0 && n.textContent.trim());
        return getComputedStyle(leaves[leaves.length - 1]).color; }""")
    assert percent == TEXT[theme][color], f'{scope} {gauge_id} 퍼센트 글자색 {percent}'
    box = bar.bounding_box()
    cursor = parts['cursor']
    if cursor_range is None:
        expect(cursor).to_have_count(0)
        return {'bar': box, 'cursor': None}
    expect(cursor).to_have_count(1)
    cbox = cursor.bounding_box()
    center = cbox['x'] + cbox['width'] / 2
    share = (center - box['x']) / box['width']
    low, high = cursor_range
    assert low <= share <= high, f'{scope} {gauge_id} 커서 위치 {share}'
    assert cbox['height'] > box['height'], f'커서가 트랙을 걸치지 않음 {cbox} {box}'
    row_box = parts['row'].bounding_box()
    assert cbox['y'] >= row_box['y'] + row_box['height'] - 0.01, f'커서가 이름표 줄에 닿음 {cbox} {row_box}'
    following = page.get_by_test_id(scope).get_by_test_id(
        f'persistent-session-weekly-usage-slot-{SLOT_INDEX[gauge_id] + 1}' if SLOT_INDEX[gauge_id] < 3
        else 'persistent-session-weekly-usage-node-row')
    following = following.first
    next_top = following.bounding_box()['y']
    assert cbox['y'] + cbox['height'] <= next_top + 0.01, f'커서가 다음 줄에 닿음 {cbox} {next_top}'
    assert cbox['y'] < box['y'] and cbox['y'] + cbox['height'] > box['y'] + box['height'], (cbox, box)
    assert abs((cbox['y'] + cbox['height'] / 2) - (box['y'] + box['height'] / 2)) <= 1, (cbox, box)
    assert box['x'] - 1 <= cbox['x'] and cbox['x'] + cbox['width'] <= box['x'] + box['width'] + 1, (cbox, box)
    return {'bar': box, 'cursor': cbox, 'share': share}


def no_horizontal_overflow(page, ctx):
    assert page.evaluate('document.documentElement.scrollWidth') <= ctx['width'] + 1, '문서 가로 넘침'


def save_metrics(ctx, metrics):
    (ctx['out'] / f"{ctx['name']}-{ctx['width']}-{ctx['theme']}.json").write_text(json.dumps(metrics, ensure_ascii=False, indent=2))


def pas_default(page, ctx):
    sample = open_pas(page, ctx)
    metrics = {}
    for scope in scopes(ctx):
        slot = gauge(page, scope, 'claude')
        track = slot['track'].bounding_box()
        assert abs(track['height'] - 4) <= 0.5, track
        assert slot['slot'].bounding_box()['height'] == 24
        assert slot['track'].get_attribute('role') == 'progressbar'
        metrics[scope] = assert_bar(page, scope, 'claude', ctx['theme'], 'accent',
                                    [100, 89, 0, 0, 0, 0, 0], (0.40, 0.44))
        metrics[f'{scope}-codex'] = assert_bar(page, scope, 'codex', ctx['theme'], 'warning',
                                                [100, 100, 100, 100, 100, 74, 0], (0.40, 0.44))
    no_horizontal_overflow(page, ctx)
    save_metrics(ctx, metrics)
    return sample


def pas_worst(page, ctx):
    sample = open_pas(page, ctx, presses=1)
    metrics = {}
    for scope in scopes(ctx):
        metrics[f'{scope}-claude'] = assert_bar(page, scope, 'claude', ctx['theme'], 'error',
                                                 [100, 100, 100, 100, 100, 100, 72], (0.40, 0.44))
        metrics[f'{scope}-scoped'] = assert_bar(page, scope, 'scoped', ctx['theme'], 'warning',
                                                 [100, 100, 100, 100, 100, 95, 0], (0.97, 1.0))
        metrics[f'{scope}-codex'] = assert_bar(page, scope, 'codex', ctx['theme'], 'accent',
                                                [100, 100, 100, 50, 0, 0, 0], None)
        metrics[f'{scope}-antigravity'] = assert_bar(page, scope, 'antigravity', ctx['theme'], 'accent',
                                                      [100, 100, 100, 100, 100, 4, 0], (0.46, 0.52))
        row = gauge(page, scope, 'scoped')['row']
        label = row.get_by_text('Model A with a very long', exact=False)
        assert label.evaluate("el => getComputedStyle(el).textOverflow === 'ellipsis' && el.scrollHeight <= el.clientHeight + 1")
        box = label.bounding_box()
        assert box['x'] >= 0 and box['x'] + box['width'] <= ctx['width'] + 1, box
    no_horizontal_overflow(page, ctx)
    save_metrics(ctx, metrics)
    return sample


def settings_grid(page, ctx):
    open_scene(page, ctx, SETTINGS)
    bars = page.locator('[data-testid^="provider-quota-claude-bar-"]')
    expect(bars.first).to_be_visible()
    metrics = {}
    for index in (1, 2):
        bar = page.get_by_test_id(f'provider-quota-claude-bar-{index}')
        cursor = page.get_by_test_id(f'provider-quota-claude-cursor-{index}')
        assert segments(bar).count() == 7
        box = bar.bounding_box()
        cbox = cursor.bounding_box()
        plain_height = page.get_by_test_id('provider-quota-claude-bar-0').bounding_box()['height']
        assert abs(box['height'] - plain_height) <= 0.5, (box, plain_height)
        assert cbox['height'] > box['height'] and abs(cbox['width'] - 2) <= 0.5, cbox
        assert abs((cbox['y'] + cbox['height'] / 2) - (box['y'] + box['height'] / 2)) <= 1, (cbox, box)
        assert box['x'] - 1 <= cbox['x'] and cbox['x'] + cbox['width'] <= box['x'] + box['width'] + 1
        metrics[f'cell-{index}'] = {'bar': box, 'cursor': cbox, 'colors': fill_colors(bar)}
    plain = page.get_by_test_id('provider-quota-claude-bar-0')
    assert plain.bounding_box()['height'] > 0
    no_horizontal_overflow(page, ctx)
    save_metrics(ctx, metrics)
    return page.get_by_test_id('provider-quota-claude-grid')


def focus_after_press(page, ctx):
    open_pas(page, ctx)
    button = page.get_by_test_id(NEXT)
    button.focus()
    button.click()
    active = page.evaluate("() => document.activeElement && (document.activeElement.dataset.testid || document.activeElement.closest('[data-testid]')?.dataset.testid)")
    assert active == NEXT, f'누른 뒤 초점 {active}'
    assert button.bounding_box()['width'] > 0
    save_metrics(ctx, {'active': active})


def tab_and_escape(page, ctx):
    open_pas(page, ctx, presses=1)
    page.get_by_test_id(NEXT).focus()
    visited = []
    for _ in range(4):
        page.keyboard.press('Tab')
        info = page.evaluate("""() => { const el = document.activeElement; if (!el || el === document.body) return null;
            const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
            return {id: el.dataset.testid || el.closest('[data-testid]')?.dataset.testid, y: r.y, w: r.width, h: r.height,
                visible: r.width > 0 && r.height > 0 && s.visibility !== 'hidden'}; }""")
        if info is None:
            break
        assert info['visible'], f'보이지 않는 요소에 초점 {info}'
        visited.append(info)
    ys = [item['y'] for item in visited]
    assert ys == sorted(ys) or len(ys) <= 1, f'Tab 순서가 화면 순서와 다름 {visited}'
    before = page.get_by_test_id(SAMPLE).screenshot()
    page.keyboard.press('Escape')
    assert page.get_by_test_id(SAMPLE).screenshot() == before, 'Esc가 화면을 바꿈'
    save_metrics(ctx, {'tab': visited})


def narrow_overflow(page, ctx):
    pas_worst(page, ctx)
    for scope in scopes(ctx):
        for gauge_id in ('claude', 'scoped', 'codex', 'antigravity'):
            slot = gauge(page, scope, gauge_id)['slot'].bounding_box()
            assert slot['x'] >= 0 and slot['x'] + slot['width'] <= ctx['width'] + 1, slot


def error_state(page, ctx):
    open_pas(page, ctx, presses=7)
    retry = page.get_by_test_id('persistent-session-weekly-usage-retry').first
    expect(retry).to_be_visible()
    expect(page.get_by_test_id('persistent-session-weekly-usage-status').first).to_be_visible()
    retry.click()
    expect(page.get_by_test_id('persistent-session-weekly-usage-bar-claude').first).to_be_visible()


def resize(page, ctx):
    open_pas(page, ctx, presses=1)
    for width in (360, 1210, 390):
        page.set_viewport_size({'width': width, 'height': 1000})
        page.wait_for_timeout(300)
        for scope in scopes({'width': width}):
            assert_bar(page, scope, 'claude', ctx['theme'], 'error', [100, 100, 100, 100, 100, 100, 72], (0.40, 0.44))
            assert_bar(page, scope, 'codex', ctx['theme'], 'accent', [100, 100, 100, 50, 0, 0, 0], None)
        no_horizontal_overflow(page, {'width': width})
    expect(page.get_by_text('최악 데이터 게이지')).to_be_visible()


def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')
    probe.before_page(lambda context, ctx: context.route(
        '**/api/auth/status', lambda route: route.fulfill(json={'authenticated': True})))
    probe.state('pas-default', pas_default, widths=WIDTHS, themes=THEMES)
    probe.state('pas-worst', pas_worst, widths=WIDTHS, themes=THEMES)
    probe.state('settings-grid-unchanged', settings_grid, widths=WIDTHS, themes=THEMES)
    probe.state('op14-focus', focus_after_press, widths=[390, 834], themes=THEMES)
    probe.state('op15-tab-escape', tab_and_escape, widths=[390, 834], themes=THEMES)
    probe.state('op16-narrow-overflow', narrow_overflow, widths=[360], themes=THEMES)
    probe.state('op17-error', error_state, widths=[390], themes=THEMES)
    probe.state('op18-resize', resize, widths=[1210], themes=THEMES)
